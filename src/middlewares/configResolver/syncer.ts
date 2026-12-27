import {
  ArtifactRef,
  BootstrapResponseData,
  ConfigSyncClient,
  SyncContext,
} from './client';
import { ArtifactStoreLike } from './store';
import { artifactKey, artifactRefId, manifestKey } from './keys';

export interface Snapshot {
  version: number;
  manifest: {
    workspaceId: string;
    version: number;
    routingConfigs: Record<string, number>;
    keys: Record<string, number>;
    gatewaySettings: number | null;
    prices?: number | null;
  };
  lastCheckedAt: number;
}

export interface SyncerOptions {
  client: ConfigSyncClient;
  store: ArtifactStoreLike;
  pollIntervalMs: number;
  now?: () => number;
}

export class WorkspaceSyncer {
  private snapshots = new Map<string, Snapshot>();
  private keyMap = new Map<string, { workspaceId: string; keyId: string }>();
  private now: () => number;

  constructor(private opts: SyncerOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  rememberKey(hash: string, info: { workspaceId: string; keyId: string }) {
    if (!hash) return;
    for (const [existingHash, existing] of Array.from(this.keyMap.entries())) {
      if (
        existing.workspaceId === info.workspaceId &&
        existing.keyId === info.keyId &&
        existingHash !== hash
      ) {
        this.keyMap.delete(existingHash);
      }
    }
    this.keyMap.set(hash, info);
  }

  private indexKeyArtifact(workspaceId: string, artifact: any) {
    if (!artifact?.keyId || !artifact?.keyHash) return;
    this.rememberKey(artifact.keyHash, {
      workspaceId,
      keyId: artifact.keyId,
    });
  }

  getKeyInfo(hash: string) {
    return this.keyMap.get(hash);
  }

  getSnapshot(workspaceId: string) {
    return this.snapshots.get(workspaceId) ?? null;
  }

  async seedFromBootstrap(
    data: BootstrapResponseData,
    keyHash?: string
  ): Promise<void> {
    await this.opts.store.set(
      manifestKey(data.workspaceId, data.version),
      data.manifest
    );
    const keyArtifacts: Record<string, any> = {
      ...(data.artifacts.keys ?? {}),
    };
    if (data.keyId && data.artifacts.key && !keyArtifacts[data.keyId]) {
      keyArtifacts[data.keyId] = data.artifacts.key;
    }
    for (const [keyId, artifact] of Object.entries(keyArtifacts)) {
      const kv = data.manifest.keys[keyId];
      if (kv === undefined) continue;
      await this.opts.store.set(artifactKey('key', keyId, kv), artifact);
      this.indexKeyArtifact(data.workspaceId, artifact);
    }
    if (data.artifacts.routingConfig) {
      const routingConfigId = data.artifacts.routingConfig.routingConfigId;
      const ver = data.manifest.routingConfigs[routingConfigId];
      if (ver !== undefined) {
        await this.opts.store.set(
          artifactKey('rcfg', routingConfigId, ver),
          data.artifacts.routingConfig
        );
      }
    }
    if (
      data.artifacts.gatewaySettings &&
      data.manifest.gatewaySettings !== null
    ) {
      await this.opts.store.set(
        artifactKey('gs', data.workspaceId, data.manifest.gatewaySettings),
        data.artifacts.gatewaySettings
      );
    }
    if (
      data.artifacts.prices &&
      data.manifest.prices !== null &&
      data.manifest.prices !== undefined
    ) {
      await this.opts.store.set(
        artifactKey('price', data.workspaceId, data.manifest.prices),
        data.artifacts.prices
      );
    }
    this.snapshots.set(data.workspaceId, {
      version: data.version,
      manifest: data.manifest,
      lastCheckedAt: this.now(),
    });
    if (keyHash && data.keyId) {
      this.rememberKey(keyHash, {
        workspaceId: data.workspaceId,
        keyId: data.keyId,
      });
    }
  }

  private collectRefs(manifest: Snapshot['manifest']): ArtifactRef[] {
    const refs: ArtifactRef[] = [];
    for (const [id, version] of Object.entries(manifest.routingConfigs)) {
      refs.push({ type: 'rcfg', id, version });
    }
    for (const [id, version] of Object.entries(manifest.keys)) {
      refs.push({ type: 'key', id, version });
    }
    if (manifest.gatewaySettings !== null) {
      refs.push({
        type: 'gs',
        id: manifest.workspaceId,
        version: manifest.gatewaySettings,
      });
    }
    if (manifest.prices !== null && manifest.prices !== undefined) {
      refs.push({
        type: 'price',
        id: manifest.workspaceId,
        version: manifest.prices,
      });
    }
    return refs;
  }

  private refsNeedingFetch(
    manifest: Snapshot['manifest'],
    previous: Snapshot['manifest'] | null
  ): ArtifactRef[] {
    const prevSet = new Set(
      previous ? this.collectRefs(previous).map(artifactRefId) : []
    );
    return this.collectRefs(manifest).filter(
      (ref) => !prevSet.has(artifactRefId(ref))
    );
  }

  async applyDeployment(
    workspaceId: string,
    version: number,
    ctx: SyncContext
  ): Promise<boolean> {
    const manifest = await this.opts.client.fetchManifest(
      ctx,
      workspaceId,
      version
    );
    if (!manifest) return false;
    const previous = this.snapshots.get(workspaceId) ?? null;
    const prevManifest = previous?.manifest ?? null;
    const refs = this.refsNeedingFetch(manifest, prevManifest);
    let fetched: Record<string, any> | null = {};
    if (refs.length > 0) {
      fetched = await this.opts.client.fetchArtifactsBatch(
        ctx,
        workspaceId,
        refs
      );
      if (!fetched) return false;
    }
    // Store all new artifacts before swapping.
    for (const ref of refs) {
      const key = artifactRefId(ref);
      const artifact = fetched![key];
      await this.opts.store.set(
        artifactKey(ref.type, ref.id, ref.version),
        artifact
      );
      if (ref.type === 'key' && artifact) {
        this.indexKeyArtifact(workspaceId, artifact);
      }
    }
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (
        info.workspaceId === workspaceId &&
        !(info.keyId in (manifest.keys ?? {}))
      ) {
        this.keyMap.delete(hash);
      }
    }
    await this.opts.store.set(manifestKey(workspaceId, version), manifest);
    const now = this.now();
    this.snapshots.set(workspaceId, {
      version,
      manifest,
      lastCheckedAt: now,
    });
    return true;
  }

  private evictWorkspace(workspaceId: string) {
    this.snapshots.delete(workspaceId);
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (info.workspaceId === workspaceId) this.keyMap.delete(hash);
    }
  }

  async ensureFresh(workspaceId: string, ctx: SyncContext): Promise<void> {
    const snapshot = this.snapshots.get(workspaceId);
    if (!snapshot) return;
    if (this.now() - snapshot.lastCheckedAt < this.opts.pollIntervalMs) return;
    try {
      const versions = await this.opts.client.fetchDeployments(ctx, [
        workspaceId,
      ]);
      const remote = versions[workspaceId] as number | undefined;
      if (remote === undefined || remote === null) {
        this.evictWorkspace(workspaceId);
        return;
      }
      if (remote > snapshot.version) {
        await this.applyDeployment(workspaceId, remote, ctx);
      } else {
        snapshot.lastCheckedAt = this.now();
      }
    } catch {
      // keep stale snapshot; retry next tick
      snapshot.lastCheckedAt = this.now();
    }
  }

  async pollDue(ctx: SyncContext): Promise<void> {
    const due = Array.from(this.snapshots.entries())
      .filter(
        ([, snap]) =>
          this.now() - snap.lastCheckedAt >= this.opts.pollIntervalMs
      )
      .map(([ws]) => ws);
    if (!due.length) return;
    try {
      const versions = await this.opts.client.fetchDeployments(ctx, due);
      for (const ws of due) {
        const snap = this.snapshots.get(ws);
        if (!snap) continue;
        const remote = versions[ws] as number | undefined;
        if (remote === undefined || remote === null) {
          this.evictWorkspace(ws);
          continue;
        }
        if (remote > snap.version) {
          await this.applyDeployment(ws, remote, ctx);
        } else {
          snap.lastCheckedAt = this.now();
        }
      }
    } catch {
      for (const ws of due) {
        const snap = this.snapshots.get(ws);
        if (snap) snap.lastCheckedAt = this.now();
      }
    }
  }
}
