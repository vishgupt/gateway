import {
  ConfigDirectoryEntry,
  KeyDirectoryEntry,
  SharedConfigCacheLike,
} from '../../src/middlewares/configResolver/sharedCache';

export function createMemorySharedConfigCache(): SharedConfigCacheLike & {
  store: Map<string, any>;
  keyDirs: Map<string, KeyDirectoryEntry>;
  cfgDirs: Map<string, ConfigDirectoryEntry>;
  versions: Map<string, number>;
  workspaces: Set<string>;
  leader: string | null;
} {
  const store = new Map<string, any>();
  const keyDirs = new Map<string, KeyDirectoryEntry>();
  const cfgDirs = new Map<string, ConfigDirectoryEntry>();
  const versions = new Map<string, number>();
  const workspaces = new Set<string>();
  const cache: any = {
    store,
    keyDirs,
    cfgDirs,
    versions,
    workspaces,
    leader: null as string | null,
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
      versions.set(workspaceId, version);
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
    async setConfigDirectory(id: string, entry: ConfigDirectoryEntry) {
      cfgDirs.set(id, { ...entry });
    },
    async getConfigDirectory(id: string) {
      return cfgDirs.has(id) ? { ...cfgDirs.get(id)! } : null;
    },
    async deleteConfigDirectory(id: string) {
      cfgDirs.delete(id);
    },
    async listConfigDirectoryIds(workspaceId: string) {
      return Array.from(cfgDirs.entries())
        .filter(([, entry]) => entry.workspaceId === workspaceId)
        .map(([id]) => id);
    },
    async deleteWorkspace(workspaceId: string) {
      for (const [hash, entry] of Array.from(keyDirs.entries())) {
        if (entry.workspaceId === workspaceId) keyDirs.delete(hash);
      }
      for (const [id, entry] of Array.from(cfgDirs.entries())) {
        if (entry.workspaceId === workspaceId) cfgDirs.delete(id);
      }
      versions.delete(workspaceId);
      workspaces.delete(workspaceId);
    },
    async acquireLeader(instanceId: string) {
      if (!cache.leader || cache.leader === instanceId) {
        cache.leader = instanceId;
        return true;
      }
      return false;
    },
    async publishInvalidation() {},
    async close() {},
  };
  return cache;
}
