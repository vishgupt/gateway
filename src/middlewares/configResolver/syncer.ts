import { randomUUID } from 'crypto';
import {
  ArtifactRef,
  BootstrapResponseData,
  ConfigSyncClient,
  SyncContext,
} from './client';
import { ArtifactStoreLike } from './store';
import { artifactKey, artifactRefId, manifestKey } from './keys';
import {
  ManifestArtifactDescriptor,
  PROTOCOL_VERSION,
  SignedManifest,
  WorkspaceManifest,
  verifyArtifactHash,
  verifySignedManifest,
} from './protocol';

export interface Snapshot {
  version: number;
  signedManifest: SignedManifest;
  manifest: WorkspaceManifest;
  lastCheckedAt: number;
}

export interface SyncerOptions {
  client: ConfigSyncClient;
  store: ArtifactStoreLike;
  pollIntervalMs: number;
  now?: () => number;
  instanceId?: string;
}

export class WorkspaceSyncer {
  private snapshots = new Map<string, Snapshot>();
  private keyMap = new Map<string, { workspaceId: string; keyId: string }>();
  private now: () => number;
  private instanceId: string;

  constructor(private opts: SyncerOptions) {
    this.now = opts.now ?? (() => Date.now());
    const envId = (globalThis as any)?.process?.env?.DATA_PLANE_INSTANCE_ID;
    this.instanceId = opts.instanceId ?? envId ?? randomUUID();
  }

  getInstanceId() {
    return this.instanceId;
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

  private verifyManifest(
    signed: SignedManifest,
    workspaceId: string,
    version: number
  ): string {
    const result = verifySignedManifest(signed, { workspaceId, version });
    if (!result.ok) throw new Error(result.error);
    return result.manifestSha256;
  }

  private descriptorForRef(
    manifest: WorkspaceManifest,
    ref: ArtifactRef
  ): ManifestArtifactDescriptor | undefined {
    if (ref.type === 'rcfg') return manifest.routingConfigs[ref.id];
    if (ref.type === 'key') return manifest.keys[ref.id];
    if (ref.type === 'gs') return manifest.gatewaySettings;
    if (ref.type === 'price') return manifest.prices;
    return undefined;
  }

  private async reportSync(
    ctx: SyncContext | undefined,
    report: {
      workspaceId: string;
      version: number;
      manifestSha256?: string;
      status: 'applied' | 'failed';
      error?: string | null;
    }
  ) {
    if (!ctx || typeof this.opts.client.reportSync !== 'function') return;
    try {
      await this.opts.client.reportSync(ctx, {
        instanceId: this.instanceId,
        protocolVersion: PROTOCOL_VERSION,
        reports: [report],
      });
    } catch {
      // best effort; never block serving or config apply
    }
  }

  async seedFromBootstrap(
    data: BootstrapResponseData,
    keyHash?: string,
    ctx?: SyncContext
  ): Promise<void> {
    const manifestSha256 = this.verifyManifest(
      data.signedManifest,
      data.workspaceId,
      data.version
    );
    const manifest = data.signedManifest.manifest;

    const keyArtifacts: Record<string, any> = {
      ...(data.artifacts.keys ?? {}),
    };
    if (data.keyId && data.artifacts.key && !keyArtifacts[data.keyId]) {
      keyArtifacts[data.keyId] = data.artifacts.key;
    }
    for (const [keyId, artifact] of Object.entries(keyArtifacts)) {
      const descriptor = manifest.keys[keyId];
      if (!descriptor)
        throw new Error(`artifact_descriptor_missing:key:${keyId}`);
      if (!verifyArtifactHash(artifact, descriptor)) {
        throw new Error(`artifact_hash_mismatch:key:${keyId}`);
      }
    }
    if (data.artifacts.routingConfig) {
      const routingConfigId = data.artifacts.routingConfig.routingConfigId;
      const descriptor = manifest.routingConfigs[routingConfigId];
      if (!descriptor)
        throw new Error(`artifact_descriptor_missing:rcfg:${routingConfigId}`);
      if (!verifyArtifactHash(data.artifacts.routingConfig, descriptor)) {
        throw new Error(`artifact_hash_mismatch:rcfg:${routingConfigId}`);
      }
    }
    if (data.artifacts.gatewaySettings) {
      if (
        !verifyArtifactHash(
          data.artifacts.gatewaySettings,
          manifest.gatewaySettings
        )
      ) {
        throw new Error('artifact_hash_mismatch:gs');
      }
    }
    if (data.artifacts.prices) {
      if (!verifyArtifactHash(data.artifacts.prices, manifest.prices)) {
        throw new Error('artifact_hash_mismatch:price');
      }
    }

    await this.opts.store.set(
      manifestKey(data.workspaceId, data.version),
      data.signedManifest
    );
    for (const [keyId, artifact] of Object.entries(keyArtifacts)) {
      const descriptor = manifest.keys[keyId];
      await this.opts.store.set(
        artifactKey('key', keyId, descriptor.version),
        artifact
      );
      this.indexKeyArtifact(data.workspaceId, artifact);
    }
    if (data.artifacts.routingConfig) {
      const routingConfigId = data.artifacts.routingConfig.routingConfigId;
      const descriptor = manifest.routingConfigs[routingConfigId];
      await this.opts.store.set(
        artifactKey('rcfg', routingConfigId, descriptor.version),
        data.artifacts.routingConfig
      );
    }
    if (data.artifacts.gatewaySettings) {
      await this.opts.store.set(
        artifactKey('gs', data.workspaceId, manifest.gatewaySettings.version),
        data.artifacts.gatewaySettings
      );
    }
    if (data.artifacts.prices) {
      await this.opts.store.set(
        artifactKey('price', data.workspaceId, manifest.prices.version),
        data.artifacts.prices
      );
    }

    this.snapshots.set(data.workspaceId, {
      version: data.version,
      signedManifest: data.signedManifest,
      manifest,
      lastCheckedAt: this.now(),
    });
    if (keyHash && data.keyId) {
      this.rememberKey(keyHash, {
        workspaceId: data.workspaceId,
        keyId: data.keyId,
      });
    }
    await this.reportSync(ctx, {
      workspaceId: data.workspaceId,
      version: data.version,
      manifestSha256,
      status: 'applied',
    });
  }

  private collectRefs(manifest: WorkspaceManifest): ArtifactRef[] {
    const refs: ArtifactRef[] = [];
    for (const [id, descriptor] of Object.entries(
      manifest.routingConfigs ?? {}
    )) {
      refs.push({
        type: 'rcfg',
        id,
        version: descriptor.version,
        sha256: descriptor.sha256,
      });
    }
    for (const [id, descriptor] of Object.entries(manifest.keys ?? {})) {
      refs.push({
        type: 'key',
        id,
        version: descriptor.version,
        sha256: descriptor.sha256,
      });
    }
    if (manifest.gatewaySettings) {
      refs.push({
        type: 'gs',
        id: manifest.workspaceId,
        version: manifest.gatewaySettings.version,
        sha256: manifest.gatewaySettings.sha256,
      });
    }
    if (manifest.prices) {
      refs.push({
        type: 'price',
        id: manifest.workspaceId,
        version: manifest.prices.version,
        sha256: manifest.prices.sha256,
      });
    }
    return refs;
  }

  private refsNeedingFetch(
    manifest: WorkspaceManifest,
    previous: WorkspaceManifest | null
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
    try {
      const signedManifest = await this.opts.client.fetchManifest(
        ctx,
        workspaceId,
        version
      );
      if (!signedManifest) throw new Error('manifest_not_found');
      const manifestSha256 = this.verifyManifest(
        signedManifest,
        workspaceId,
        version
      );
      const manifest = signedManifest.manifest;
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
        if (!fetched) throw new Error('artifacts_fetch_failed');
        for (const ref of refs) {
          const key = artifactRefId(ref);
          const artifact = fetched[key];
          if (artifact === undefined || artifact === null) {
            throw new Error(`artifact_missing:${key}`);
          }
          const descriptor = this.descriptorForRef(manifest, ref);
          if (!descriptor || !verifyArtifactHash(artifact, descriptor)) {
            throw new Error(`artifact_hash_mismatch:${key}`);
          }
        }
      }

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
      await this.opts.store.set(
        manifestKey(workspaceId, version),
        signedManifest
      );
      const now = this.now();
      this.snapshots.set(workspaceId, {
        version,
        signedManifest,
        manifest,
        lastCheckedAt: now,
      });
      await this.reportSync(ctx, {
        workspaceId,
        version,
        manifestSha256,
        status: 'applied',
      });
      return true;
    } catch (err: any) {
      await this.reportSync(ctx, {
        workspaceId,
        version,
        status: 'failed',
        error: err?.message ?? 'sync_failed',
      });
      throw err;
    }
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
      // keep last-known-good snapshot; retry next tick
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
          try {
            await this.applyDeployment(ws, remote, ctx);
          } catch {
            // NACK already reported; keep last-known-good snapshot
          }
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
