import Redis from 'ioredis';
import { randomUUID } from 'crypto';

const PREFIX = 'config:sync:';

const keys = {
  store: (key: string) => `${PREFIX}${key}`,
  keyDir: (hash: string) => `${PREFIX}keydir:${hash}`,
  workspaceKeyDir: (workspaceId: string) => `${PREFIX}dir:keys:${workspaceId}`,
  workspaces: `${PREFIX}workspaces`,
  version: (workspaceId: string) => `${PREFIX}version:${workspaceId}`,
  leader: `${PREFIX}leader`,
  directoryReadiness: `${PREFIX}directories:ready`,
};

export interface KeyDirectoryEntry {
  workspaceId: string;
  keyId: string;
}

export interface WorkspaceDirectoryUpdate {
  workspaceId: string;
  version: number;
  leaderToken?: string;
  keyEntries: Array<[string, string]>;
}

export interface SharedConfigCacheLike {
  getJson<T = any>(key: string): Promise<T | null>;
  setJson<T = any>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  addWorkspaces(workspaceIds: string[]): Promise<void>;
  removeWorkspace(workspaceId: string): Promise<void>;
  listWorkspaces(): Promise<string[]>;
  setVersion(workspaceId: string, version: number): Promise<boolean>;
  getVersion(workspaceId: string): Promise<number | null>;
  deleteVersion(workspaceId: string): Promise<void>;
  setKeyDirectory(hash: string, entry: KeyDirectoryEntry): Promise<void>;
  getKeyDirectory(hash: string): Promise<KeyDirectoryEntry | null>;
  deleteKeyDirectory(hash: string): Promise<void>;
  listKeyDirectoryHashes(workspaceId: string): Promise<string[]>;
  deleteWorkspace(workspaceId: string, leaderToken?: string): Promise<void>;
  acquireLeader(instanceId: string, ttlMs: number): Promise<string | null>;
  setDirectoryReadiness(input: {
    leaderToken: string;
    ttlMs: number;
    syncedAt: number;
    workspaceCount: number;
  }): Promise<boolean>;
  clearDirectoryReadiness(leaderToken: string): Promise<void>;
  getDirectoryReadiness(): Promise<{
    syncedAt: number;
    workspaceCount: number;
  } | null>;
  applyWorkspaceDirectories(input: WorkspaceDirectoryUpdate): Promise<boolean>;
  publishInvalidation(workspaceId: string, version: number): Promise<void>;
  close(): Promise<void>;
}

const VERSION_LUA = `
local current = redis.call('GET', KEYS[1])
if not current or tonumber(ARGV[1]) >= tonumber(current) then
  redis.call('SET', KEYS[1], ARGV[1])
  return 1
end
return 0
`;

const LEADER_LUA = `
local current = redis.call('GET', KEYS[1])
local instanceId = ARGV[1]
local token = ARGV[2]
local ttl = tonumber(ARGV[3])
if not current or string.sub(current, 1, #instanceId + 1) == instanceId .. ':' then
  redis.call('SET', KEYS[1], token, 'PX', ttl)
  return token
end
return nil
`;

const DELETE_WORKSPACE_LUA = `
local prefix = ARGV[1]
local workspaceId = ARGV[2]
local leaderToken = ARGV[3]
if leaderToken ~= '' then
  local leader = redis.call('GET', prefix .. 'leader')
  if leader ~= leaderToken then
    return 0
  end
end

local keySetKey = prefix .. 'dir:keys:' .. workspaceId
local keyHashes = redis.call('SMEMBERS', keySetKey)
for _, hash in ipairs(keyHashes) do
  redis.call('DEL', prefix .. 'keydir:' .. hash)
end
redis.call('DEL', keySetKey)
redis.call('SET', prefix .. 'version:' .. workspaceId, '0', 'PX', tonumber(ARGV[4]))
redis.call('SREM', prefix .. 'workspaces', workspaceId)
return 1
`;

const READINESS_SET_LUA = `
local prefix = ARGV[1]
local token = ARGV[2]
local payload = ARGV[3]
local ttlMs = tonumber(ARGV[4])
local leader = redis.call('GET', prefix .. 'leader')
if leader ~= token then
  return 0
end
redis.call('SET', prefix .. 'directories:ready', payload, 'PX', ttlMs)
return 1
`;

const READINESS_CLEAR_LUA = `
local prefix = ARGV[1]
local token = ARGV[2]
local leader = redis.call('GET', prefix .. 'leader')
if leader ~= token then
  return 0
end
redis.call('DEL', prefix .. 'directories:ready')
return 1
`;

const WORKSPACE_TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const APPLY_DIRECTORY_LUA = `
local prefix = ARGV[1]
local workspaceId = ARGV[2]
local version = tonumber(ARGV[3])
local leaderToken = ARGV[4]
local keyEntries = cjson.decode(ARGV[5])

if leaderToken ~= '' then
  local leader = redis.call('GET', prefix .. 'leader')
  if leader ~= leaderToken then
    return 0
  end
end

local versionKey = prefix .. 'version:' .. workspaceId
local current = redis.call('GET', versionKey)
if current and version < tonumber(current) then
  return 0
end
redis.call('SET', versionKey, tostring(version))

local keySetKey = prefix .. 'dir:keys:' .. workspaceId
local oldKeys = redis.call('SMEMBERS', keySetKey)
local newKeys = {}
for i, entry in ipairs(keyEntries) do
  local hash = entry[1]
  local keyId = entry[2]
  newKeys[hash] = true
  redis.call(
    'SET',
    prefix .. 'keydir:' .. hash,
    cjson.encode({ workspaceId = workspaceId, keyId = keyId })
  )
end
for _, hash in ipairs(oldKeys) do
  if not newKeys[hash] then
    redis.call('DEL', prefix .. 'keydir:' .. hash)
  end
end
redis.call('DEL', keySetKey)
for hash, _ in pairs(newKeys) do
  redis.call('SADD', keySetKey, hash)
end

redis.call('SADD', prefix .. 'workspaces', workspaceId)
return 1
`;

export class SharedConfigCache implements SharedConfigCacheLike {
  private client: Redis;

  constructor(client: Redis) {
    this.client = client;
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(keys.store(key));
    if (raw === null || raw === undefined) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson<T>(key: string, value: T): Promise<void> {
    await this.client.set(keys.store(key), JSON.stringify(value));
  }

  async delete(key: string): Promise<void> {
    await this.client.del(keys.store(key));
  }

  async addWorkspaces(workspaceIds: string[]): Promise<void> {
    if (!workspaceIds.length) return;
    await this.client.sadd(keys.workspaces, ...workspaceIds);
  }

  async removeWorkspace(workspaceId: string): Promise<void> {
    await this.client.srem(keys.workspaces, workspaceId);
  }

  async listWorkspaces(): Promise<string[]> {
    return (await this.client.smembers(keys.workspaces)) ?? [];
  }

  async setVersion(workspaceId: string, version: number): Promise<boolean> {
    const result: any = await this.client.eval(
      VERSION_LUA,
      1,
      keys.version(workspaceId),
      version
    );
    return Number(result) === 1;
  }

  async getVersion(workspaceId: string): Promise<number | null> {
    const raw = await this.client.get(keys.version(workspaceId));
    if (raw === null || raw === undefined) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  async deleteVersion(workspaceId: string): Promise<void> {
    await this.client.del(keys.version(workspaceId));
  }

  async setKeyDirectory(hash: string, entry: KeyDirectoryEntry): Promise<void> {
    const tx = this.client.multi();
    tx.set(keys.keyDir(hash), JSON.stringify(entry));
    tx.sadd(keys.workspaceKeyDir(entry.workspaceId), hash);
    await tx.exec();
  }

  async getKeyDirectory(hash: string): Promise<KeyDirectoryEntry | null> {
    const raw = await this.client.get(keys.keyDir(hash));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as KeyDirectoryEntry;
    } catch {
      return null;
    }
  }

  async deleteKeyDirectory(hash: string): Promise<void> {
    const raw = await this.client.get(keys.keyDir(hash));
    if (raw) {
      try {
        const entry = JSON.parse(raw) as KeyDirectoryEntry;
        await this.client.srem(keys.workspaceKeyDir(entry.workspaceId), hash);
      } catch {
        // still delete the directory key
      }
    }
    await this.client.del(keys.keyDir(hash));
  }

  async listKeyDirectoryHashes(workspaceId: string): Promise<string[]> {
    return (
      (await this.client.smembers(keys.workspaceKeyDir(workspaceId))) ?? []
    );
  }

  async deleteWorkspace(
    workspaceId: string,
    leaderToken?: string
  ): Promise<void> {
    await this.client.eval(
      DELETE_WORKSPACE_LUA,
      0,
      PREFIX,
      workspaceId,
      leaderToken ?? '',
      WORKSPACE_TOMBSTONE_TTL_MS
    );
  }

  async acquireLeader(
    instanceId: string,
    ttlMs: number
  ): Promise<string | null> {
    const token = `${instanceId}:${randomUUID()}`;
    const result: any = await this.client.eval(
      LEADER_LUA,
      1,
      keys.leader,
      instanceId,
      token,
      Math.max(1000, Math.floor(ttlMs))
    );
    return typeof result === 'string' && result.length ? result : null;
  }

  async applyWorkspaceDirectories(
    input: WorkspaceDirectoryUpdate
  ): Promise<boolean> {
    const result: any = await this.client.eval(
      APPLY_DIRECTORY_LUA,
      0,
      PREFIX,
      input.workspaceId,
      input.version,
      input.leaderToken ?? '',
      JSON.stringify(input.keyEntries)
    );
    return Number(result) === 1;
  }

  async setDirectoryReadiness(input: {
    leaderToken: string;
    ttlMs: number;
    syncedAt: number;
    workspaceCount: number;
  }): Promise<boolean> {
    const payload = JSON.stringify({
      ready: true,
      syncedAt: input.syncedAt,
      workspaceCount: input.workspaceCount,
    });
    const result: any = await this.client.eval(
      READINESS_SET_LUA,
      0,
      PREFIX,
      input.leaderToken,
      payload,
      Math.max(1000, Math.floor(input.ttlMs))
    );
    return Number(result) === 1;
  }

  async clearDirectoryReadiness(leaderToken: string): Promise<void> {
    await this.client.eval(READINESS_CLEAR_LUA, 0, PREFIX, leaderToken);
  }

  async getDirectoryReadiness(): Promise<{
    syncedAt: number;
    workspaceCount: number;
  } | null> {
    const raw = await this.client.get(keys.directoryReadiness);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.ready !== true) return null;
      return {
        syncedAt: Number(parsed.syncedAt) || 0,
        workspaceCount: Number(parsed.workspaceCount) || 0,
      };
    } catch {
      return null;
    }
  }

  async publishInvalidation(workspaceId: string, version: number) {
    await this.client.publish(
      `${PREFIX}invalidate`,
      JSON.stringify({ workspaceId, version })
    );
  }

  async close(): Promise<void> {
    await this.client.quit().catch(() => {
      this.client.disconnect();
    });
  }
}

export function createSharedConfigCache(redisUrl: string): SharedConfigCache {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 500,
    commandTimeout: 250,
    retryStrategy: (times: number) =>
      Math.min(1000 * 2 ** Math.min(times, 5), 30000),
  });
  client.on('error', () => {});
  return new SharedConfigCache(client);
}

let defaultSharedCache: SharedConfigCacheLike | null | undefined;

export function getSharedConfigCache(): SharedConfigCacheLike | null {
  if (defaultSharedCache !== undefined) return defaultSharedCache;
  const redisUrl = (globalThis as any)?.process?.env?.REDIS_CONNECTION_STRING;
  defaultSharedCache = redisUrl ? createSharedConfigCache(redisUrl) : null;
  return defaultSharedCache;
}

export function resetSharedConfigCacheForTests(): void {
  defaultSharedCache = undefined;
}

export async function closeSharedConfigCache(): Promise<void> {
  const cache = defaultSharedCache;
  defaultSharedCache = undefined;
  if (cache) {
    await cache.close();
  }
}

export const CONFIG_CACHE_NAMESPACE = 'config:sync:';
