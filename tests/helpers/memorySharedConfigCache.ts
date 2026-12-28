import {
  KeyDirectoryEntry,
  SharedConfigCacheLike,
} from '../../src/middlewares/configResolver/sharedCache';

export function createMemorySharedConfigCache(): SharedConfigCacheLike & {
  store: Map<string, any>;
  keyDirs: Map<string, KeyDirectoryEntry>;
  versions: Map<string, number>;
  workspaces: Set<string>;
  leader: string | null;
} {
  const store = new Map<string, any>();
  const keyDirs = new Map<string, KeyDirectoryEntry>();
  const versions = new Map<string, number>();
  const workspaces = new Set<string>();
  const cache: any = {
    store,
    keyDirs,
    versions,
    workspaces,
    leader: null as string | null,
    leaderCounter: 0,
    directoryReady: null as {
      syncedAt: number;
      workspaceCount: number;
    } | null,
    async getJson<T>(key: string): Promise<T | null> {
      return store.has(key)
        ? (JSON.parse(JSON.stringify(store.get(key))) as T)
        : null;
    },
    async setJson<T>(key: string, value: T): Promise<void> {
      store.set(key, JSON.parse(JSON.stringify(value)));
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
    async addWorkspaces(workspaceIds: string[]) {
      for (const id of workspaceIds) workspaces.add(id);
    },
    async removeWorkspace(workspaceId: string) {
      workspaces.delete(workspaceId);
    },
    async listWorkspaces() {
      return Array.from(workspaces);
    },
    async setVersion(workspaceId: string, version: number) {
      const current = versions.get(workspaceId);
      if (current !== undefined && version < current) return false;
      versions.set(workspaceId, version);
      return true;
    },
    async getVersion(workspaceId: string) {
      return versions.has(workspaceId) ? versions.get(workspaceId)! : null;
    },
    async deleteVersion(workspaceId: string) {
      versions.delete(workspaceId);
    },
    async setKeyDirectory(hash: string, entry: KeyDirectoryEntry) {
      keyDirs.set(hash, { ...entry });
    },
    async getKeyDirectory(hash: string) {
      return keyDirs.has(hash) ? { ...keyDirs.get(hash)! } : null;
    },
    async deleteKeyDirectory(hash: string) {
      keyDirs.delete(hash);
    },
    async listKeyDirectoryHashes(workspaceId: string) {
      return Array.from(keyDirs.entries())
        .filter(([, entry]) => entry.workspaceId === workspaceId)
        .map(([hash]) => hash);
    },
    async deleteWorkspace(workspaceId: string, leaderToken?: string) {
      if (leaderToken && cache.leader !== leaderToken) return;
      for (const [hash, entry] of Array.from(keyDirs.entries())) {
        if (entry.workspaceId === workspaceId) keyDirs.delete(hash);
      }
      versions.set(workspaceId, 0);
      workspaces.delete(workspaceId);
    },
    async acquireLeader(instanceId: string, _ttlMs?: number) {
      if (!cache.leader || String(cache.leader).startsWith(`${instanceId}:`)) {
        cache.leaderCounter += 1;
        cache.leader = `${instanceId}:${cache.leaderCounter}`;
        return cache.leader;
      }
      return null;
    },
    async applyWorkspaceDirectories(input: {
      workspaceId: string;
      version: number;
      leaderToken?: string;
      keyEntries: Array<[string, string]>;
    }) {
      if (input.leaderToken && cache.leader !== input.leaderToken) {
        return false;
      }
      const current = versions.get(input.workspaceId);
      if (current !== undefined && input.version < current) return false;
      versions.set(input.workspaceId, input.version);
      const nextKeys = new Map(
        input.keyEntries.map(([hash, keyId]) => [
          hash,
          { workspaceId: input.workspaceId, keyId },
        ])
      );
      for (const [hash, entry] of Array.from(keyDirs.entries())) {
        if (entry.workspaceId === input.workspaceId && !nextKeys.has(hash)) {
          keyDirs.delete(hash);
        }
      }
      for (const [hash, entry] of nextKeys) keyDirs.set(hash, entry);
      workspaces.add(input.workspaceId);
      return true;
    },
    async setDirectoryReadiness(input: {
      leaderToken: string;
      ttlMs: number;
      syncedAt: number;
      workspaceCount: number;
    }) {
      if (cache.leader !== input.leaderToken) return false;
      cache.directoryReady = {
        syncedAt: input.syncedAt,
        workspaceCount: input.workspaceCount,
      };
      return true;
    },
    async clearDirectoryReadiness(leaderToken: string) {
      if (cache.leader === leaderToken) cache.directoryReady = null;
    },
    async getDirectoryReadiness() {
      return cache.directoryReady ? { ...cache.directoryReady } : null;
    },
    async publishInvalidation() {},
    async close() {},
  };
  return cache;
}
