import { getSharedConfigCache, SharedConfigCacheLike } from './sharedCache';

export interface DeploymentStoreLike {
  get<T = any>(key: string): Promise<T | null>;
  set<T = any>(key: string, value: T): Promise<void>;
  delete?(key: string): Promise<void>;
}

export function createDeploymentStore(
  cache: SharedConfigCacheLike | null = getSharedConfigCache()
): DeploymentStoreLike {
  const memory = new Map<string, any>();
  return {
    async get<T = any>(key: string): Promise<T | null> {
      if (memory.has(key)) return memory.get(key) as T;
      if (!cache) return null;
      try {
        const value = await cache.getJson<T>(key);
        if (value !== null && value !== undefined) {
          memory.set(key, value);
          return value;
        }
        return null;
      } catch {
        return null;
      }
    },
    async set<T = any>(key: string, value: T): Promise<void> {
      memory.set(key, value);
      if (!cache) return;
      try {
        await cache.setJson(key, value);
      } catch {
        // shared cache unavailable; memory cache suffices
      }
    },
    async delete(key: string): Promise<void> {
      memory.delete(key);
      if (!cache) return;
      try {
        await cache.delete(key);
      } catch {
        // best effort; stale immutable keys are not rewritten
      }
    },
  };
}

export const defaultDeploymentStore = createDeploymentStore();
