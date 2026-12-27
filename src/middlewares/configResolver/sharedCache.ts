import Redis from 'ioredis';

const PREFIX = 'config:sync:';

const keys = {
  store: (key: string) => `${PREFIX}${key}`,
  keyDir: (hash: string) => `${PREFIX}keydir:${hash}`,
  cfgDir: (id: string) => `${PREFIX}cfgdir:${id}`,
  workspaceKeyDir: (workspaceId: string) => `${PREFIX}dir:keys:${workspaceId}`,
  workspaceCfgDir: (workspaceId: string) => `${PREFIX}dir:cfgs:${workspaceId}`,
  workspaces: `${PREFIX}workspaces`,
  version: (workspaceId: string) => `${PREFIX}version:${workspaceId}`,
  leader: `${PREFIX}leader`,
};

export interface KeyDirectoryEntry {
  workspaceId: string;
  keyId: string;
  version: number;
}

export interface ConfigDirectoryEntry {
  workspaceId: string;
  version: number;
}

export interface SharedConfigCacheLike {
  getJson<T = any>(key: string): Promise<T | null>;
  setJson<T = any>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  addWorkspaces(workspaceIds: string[]): Promise<void>;
  removeWorkspace(workspaceId: string): Promise<void>;
  listWorkspaces(): Promise<string[]>;
  setVersion(workspaceId: string, version: number): Promise<void>;
  getVersion(workspaceId: string): Promise<number | null>;
  deleteVersion(workspaceId: string): Promise<void>;
  setKeyDirectory(hash: string, entry: KeyDirectoryEntry): Promise<void>;
  getKeyDirectory(hash: string): Promise<KeyDirectoryEntry | null>;
  deleteKeyDirectory(hash: string): Promise<void>;
  listKeyDirectoryHashes(workspaceId: string): Promise<string[]>;
  setConfigDirectory(
    routingConfigId: string,
    entry: ConfigDirectoryEntry
  ): Promise<void>;
  getConfigDirectory(
    routingConfigId: string
  ): Promise<ConfigDirectoryEntry | null>;
  deleteConfigDirectory(routingConfigId: string): Promise<void>;
  listConfigDirectoryIds(workspaceId: string): Promise<string[]>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  acquireLeader(instanceId: string, ttlMs: number): Promise<boolean>;
  publishInvalidation(workspaceId: string, version: number): Promise<void>;
  close(): Promise<void>;
}

const LEADER_LUA = `
local current = redis.call('GET', KEYS[1])
if not current or current == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
return 0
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

  async setVersion(workspaceId: string, version: number): Promise<void> {
    await this.client.set(keys.version(workspaceId), String(version));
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

  async setConfigDirectory(
    routingConfigId: string,
    entry: ConfigDirectoryEntry
  ): Promise<void> {
    const tx = this.client.multi();
    tx.set(keys.cfgDir(routingConfigId), JSON.stringify(entry));
    tx.sadd(keys.workspaceCfgDir(entry.workspaceId), routingConfigId);
    await tx.exec();
  }

  async getConfigDirectory(
    routingConfigId: string
  ): Promise<ConfigDirectoryEntry | null> {
    const raw = await this.client.get(keys.cfgDir(routingConfigId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as ConfigDirectoryEntry;
    } catch {
      return null;
    }
  }

  async deleteConfigDirectory(routingConfigId: string): Promise<void> {
    const raw = await this.client.get(keys.cfgDir(routingConfigId));
    if (raw) {
      try {
        const entry = JSON.parse(raw) as ConfigDirectoryEntry;
        await this.client.srem(
          keys.workspaceCfgDir(entry.workspaceId),
          routingConfigId
        );
      } catch {
        // still delete the directory key
      }
    }
    await this.client.del(keys.cfgDir(routingConfigId));
  }

  async listConfigDirectoryIds(workspaceId: string): Promise<string[]> {
    return (
      (await this.client.smembers(keys.workspaceCfgDir(workspaceId))) ?? []
    );
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    const hashes = await this.listKeyDirectoryHashes(workspaceId);
    const configIds = await this.listConfigDirectoryIds(workspaceId);
    const delKeys = [
      ...hashes.map(keys.keyDir),
      ...configIds.map(keys.cfgDir),
      keys.workspaceKeyDir(workspaceId),
      keys.workspaceCfgDir(workspaceId),
      keys.version(workspaceId),
    ];
    const tx = this.client.multi();
    if (delKeys.length) tx.del(...delKeys);
    tx.srem(keys.workspaces, workspaceId);
    await tx.exec();
  }

  async acquireLeader(instanceId: string, ttlMs: number): Promise<boolean> {
    const result: any = await this.client.eval(
      LEADER_LUA,
      1,
      keys.leader,
      instanceId,
      Math.max(1000, Math.floor(ttlMs))
    );
    return Number(result) === 1;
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
    enableOfflineQueue: false,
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

export const CONFIG_CACHE_NAMESPACE = 'config:sync:';
