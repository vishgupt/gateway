import {
  ArtifactType,
  artifactRedisKey,
  deploymentRedisKey,
  manifestRedisKey,
} from './artifacts';
import type { SignedManifest } from './signing';

export interface KeyValueClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  keys(pattern: string): Promise<string[]>;
}

export interface ArtifactStore {
  putArtifact(
    type: ArtifactType,
    id: string,
    version: number,
    artifact: any
  ): Promise<void>;
  getArtifact<T = any>(
    type: ArtifactType,
    id: string,
    version: number
  ): Promise<T | null>;
  putManifest(
    workspaceId: string,
    version: number,
    manifest: SignedManifest
  ): Promise<void>;
  getManifest(
    workspaceId: string,
    version: number
  ): Promise<SignedManifest | null>;
  setDeploymentVersion(workspaceId: string, version: number): Promise<void>;
  getDeploymentVersion(workspaceId: string): Promise<number | null>;
  delete(...keys: string[]): Promise<void>;
}

export function createArtifactStore(kv: KeyValueClient): ArtifactStore {
  return {
    async putArtifact(type, id, version, artifact) {
      await kv.set(
        artifactRedisKey(type, id, version),
        JSON.stringify(artifact)
      );
    },
    async getArtifact(type, id, version) {
      const raw = await kv.get(artifactRedisKey(type, id, version));
      return raw ? JSON.parse(raw) : null;
    },
    async putManifest(workspaceId, version, manifest) {
      await kv.set(
        manifestRedisKey(workspaceId, version),
        JSON.stringify(manifest)
      );
    },
    async getManifest(workspaceId, version) {
      const raw = await kv.get(manifestRedisKey(workspaceId, version));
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
