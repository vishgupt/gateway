import { deploymentBundleRedisKey, deploymentRedisKey } from './artifacts';
import type { SignedDeployment } from './signing';

export interface KeyValueClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  keys(pattern: string): Promise<string[]>;
}

export interface DeploymentStore {
  putDeployment(
    workspaceId: string,
    version: number,
    deployment: SignedDeployment
  ): Promise<void>;
  getDeployment(
    workspaceId: string,
    version: number
  ): Promise<SignedDeployment | null>;
  setDeploymentVersion(workspaceId: string, version: number): Promise<void>;
  getDeploymentVersion(workspaceId: string): Promise<number | null>;
  delete(...keys: string[]): Promise<void>;
}

export function createDeploymentStore(kv: KeyValueClient): DeploymentStore {
  return {
    async putDeployment(workspaceId, version, deployment) {
      await kv.set(
        deploymentBundleRedisKey(workspaceId, version),
        JSON.stringify(deployment)
      );
    },
    async getDeployment(workspaceId, version) {
      const raw = await kv.get(deploymentBundleRedisKey(workspaceId, version));
      return raw ? JSON.parse(raw) : null;
    },
    async setDeploymentVersion(workspaceId, version) {
      await kv.set(deploymentRedisKey(workspaceId), String(version));
    },
    async getDeploymentVersion(workspaceId) {
      const raw = await kv.get(deploymentRedisKey(workspaceId));
      return raw === null ? null : Number(raw);
    },
    async delete(...keys) {
      if (keys.length) await kv.del(...keys);
    },
  };
}

export function createMemoryKeyValue(): KeyValueClient {
  const map = new Map<string, string>();
  return {
    async get(key) {
      return map.has(key) ? (map.get(key) as string) : null;
    },
    async set(key, value) {
      map.set(key, value);
    },
    async del(...keys) {
      let count = 0;
      for (const k of keys) if (map.delete(k)) count += 1;
      return count;
    },
    async keys(pattern) {
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      return Array.from(map.keys()).filter((k) => k.startsWith(prefix));
    },
  };
}
