import { randomUUID } from 'crypto';
import {
  ArtifactRef,
  BootstrapResponseData,
  ConfigSyncClient,
  SyncContext,
} from './client';
import { ArtifactStoreLike } from './store';
import { getSharedConfigCache, SharedConfigCacheLike } from './sharedCache';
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
  sharedCache?: SharedConfigCacheLike | null;
}

export class WorkspaceSyncer {
  private snapshots = new Map<string, Snapshot>();
  private keyMap = new Map<string, { workspaceId: string; keyId: string }>();
  private now: () => number;
  private instanceId: string;
  private sharedCache: SharedConfigCacheLike | null;

  constructor(private opts: SyncerOptions) {
    this.now = opts.now ?? (() => Date.now());
    const envId = (globalThis as any)?.process?.env?.DATA_PLANE_INSTANCE_ID;
    this.instanceId = opts.instanceId ?? envId ?? randomUUID();
    this.sharedCache =
      opts.sharedCache !== undefined
        ? opts.sharedCache
        : getSharedConfigCache();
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

  private async indexKeyArtifact(
    workspaceId: string,
    artifact: any,
    version: number
  ) {
    if (!artifact?.keyId || !artifact?.keyHash) return;
    const oldHashes = Array.from(this.keyMap.entries())
      .filter(
        ([hash, info]) =>
          info.workspaceId === workspaceId &&
          info.keyId === artifact.keyId &&
          hash !== artifact.keyHash
      )
      .map(([hash]) => hash);
    for (const hash of oldHashes) {
      this.keyMap.delete(hash);
      if (this.sharedCache) {
        try {
          await this.sharedCache.deleteKeyDirectory(hash);
        } catch {
          // best effort
        }
      }
    }
    this.keyMap.set(artifact.keyHash, {
      workspaceId,
      keyId: artifact.keyId,
    });
    if (this.sharedCache) {
      try {
        await this.sharedCache.setKeyDirectory(artifact.keyHash, {
          workspaceId,
          keyId: artifact.keyId,
          version,
        });
      } catch {
        // best effort
      }
    }
  }

  private async syncSharedDirectories(
    workspaceId: string,
    manifest: WorkspaceManifest,
    version: number,
    publish: boolean
  ) {
    if (!this.sharedCache) return;
    try {
      const currentHashes = new Set(
        Array.from(this.keyMap.entries())
          .filter(([, info]) => info.workspaceId === workspaceId)
          .map(([hash]) => hash)
      );
      const storedHashes =
        await this.sharedCache.listKeyDirectoryHashes(workspaceId);
      for (const hash of storedHashes) {
        if (!currentHashes.has(hash)) {
          await this.sharedCache.deleteKeyDirectory(hash);
        }
      }
      const nextConfigIds = new Set(Object.keys(manifest.routingConfigs ?? {}));
      const storedConfigIds =
        await this.sharedCache.listConfigDirectoryIds(workspaceId);
      for (const id of storedConfigIds) {
        if (!nextConfigIds.has(id)) {
          await this.sharedCache.deleteConfigDirectory(id);
        }
      }
      for (const id of nextConfigIds) {
        await this.sharedCache.setConfigDirectory(id, {
          workspaceId,
          version,
        });
      }
      await this.sharedCache.setVersion(workspaceId, version);
      await this.sharedCache.addWorkspaces([workspaceId]);
      if (publish) {
        await this.sharedCache.publishInvalidation(workspaceId, version);
      }
    } catch {
      // shared cache is disposable; keep serving from local state
    }
  }

  private async reconcileWorkspaceState(
    workspaceId: string,
    manifest: WorkspaceManifest,
    version: number
  ) {
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (
        info.workspaceId === workspaceId &&
        !(info.keyId in (manifest.keys ?? {}))
      ) {
        this.keyMap.delete(hash);
      }
    }
    await this.syncSharedDirectories(workspaceId, manifest, version, true);
  }

  async resolveSharedDirectory(input: {
    keyHash?: string;
    routingConfigId?: string;
  }): Promise<{ workspaceId: string; keyId?: string; version: number } | null> {
    if (!this.sharedCache) return null;
    try {
      if (input.keyHash) {
        const entry = await this.sharedCache.getKeyDirectory(input.keyHash);
        if (entry) return entry;
      }
      if (input.routingConfigId) {
        const entry = await this.sharedCache.getConfigDirectory(
          input.routingConfigId
        );
        if (entry) {
          return {
            workspaceId: entry.workspaceId,
            version: entry.version,
          };
        }
      }
    } catch {
      // fall through to bootstrap
    }
    return null;
  }

  async hydrateWorkspaceFromCache(
    workspaceId: string,
    version?: number,
    ctx?: SyncContext
  ): Promise<boolean> {
    if (!this.sharedCache) return false;
    try {
      const target =
        version ?? (await this.sharedCache.getVersion(workspaceId));
      if (!target) return false;
      const existing = this.snapshots.get(workspaceId);
      if (existing && existing.version >= target) return true;

      const signedManifest = await this.opts.store.get<SignedManifest>(
        manifestKey(workspaceId, target)
      );
      if (!signedManifest) return false;
      const manifestSha256 = this.verifyManifest(
        signedManifest,
        workspaceId,
        target
      );
      const manifest = signedManifest.manifest;
      const refs = this.collectRefs(manifest);
      const artifacts: Record<string, any> = {};
      for (const ref of refs) {
        const key = artifactRefId(ref);
        const artifact = await this.opts.store.get(
          artifactKey(ref.type, ref.id, ref.version)
        );
        if (artifact === null || artifact === undefined) return false;
        const descriptor = this.descriptorForRef(manifest, ref);
        if (!descriptor || !verifyArtifactHash(artifact, descriptor)) {
          return false;
        }
        artifacts[key] = artifact;
      }

      for (const ref of refs) {
        if (ref.type !== 'key') continue;
        const artifact = artifacts[artifactRefId(ref)];
        await this.indexKeyArtifact(workspaceId, artifact, target);
      }
      for (const [hash, info] of Array.from(this.keyMap.entries())) {
        if (
          info.workspaceId === workspaceId &&
          !(info.keyId in (manifest.keys ?? {}))
        ) {
          this.keyMap.delete(hash);
        }
      }
      await this.syncSharedDirectories(workspaceId, manifest, target, false);

      this.snapshots.set(workspaceId, {
        version: target,
        signedManifest,
        manifest,
        lastCheckedAt: this.now(),
      });
      await this.reportSync(ctx, {
        workspaceId,
        version: target,
        manifestSha256,
        status: 'applied',
      });
      return true;
    } catch {
      return false;
    }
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
      await this.indexKeyArtifact(data.workspaceId, artifact, data.version);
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

    if (keyHash && data.keyId) {
      this.rememberKey(keyHash, {
        workspaceId: data.workspaceId,
        keyId: data.keyId,
      });
    }
    await this.reconcileWorkspaceState(
      data.workspaceId,
      manifest,
      data.version
    );
    if (keyHash && data.keyId && this.sharedCache) {
      try {
        await this.sharedCache.setKeyDirectory(keyHash, {
          workspaceId: data.workspaceId,
          keyId: data.keyId,
          version: data.version,
        });
      } catch {
        // best effort
      }
    }
    this.snapshots.set(data.workspaceId, {
      version: data.version,
      signedManifest: data.signedManifest,
      manifest,
      lastCheckedAt: this.now(),
    });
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
          await this.indexKeyArtifact(workspaceId, artifact, version);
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
      await this.reconcileWorkspaceState(workspaceId, manifest, version);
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

  private async evictWorkspace(workspaceId: string) {
    this.snapshots.delete(workspaceId);
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (info.workspaceId === workspaceId) this.keyMap.delete(hash);
    }
    if (!this.sharedCache) return;
    try {
      await this.sharedCache.deleteWorkspace(workspaceId);
    } catch {
      // shared cache is disposable
    }
  }

  async refreshLocalFromSharedCache(ctx?: SyncContext): Promise<void> {
    if (!this.sharedCache) return;
    for (const [workspaceId, snapshot] of Array.from(
      this.snapshots.entries()
    )) {
      try {
        const target = await this.sharedCache.getVersion(workspaceId);
        if (target !== null && target > snapshot.version) {
          await this.hydrateWorkspaceFromCache(workspaceId, target, ctx);
        }
      } catch {
        // keep local snapshot; retry next tick
      }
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
        await this.evictWorkspace(workspaceId);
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
    let leader = true;
    if (this.sharedCache) {
      try {
        leader = await this.sharedCache.acquireLeader(
          this.instanceId,
          Math.max(this.opts.pollIntervalMs * 3, 15000)
        );
      } catch {
        // Redis is unavailable; fall back to local pulling so config stays fresh
        leader = true;
      }
    }
    if (!leader) {
      await this.refreshLocalFromSharedCache(ctx);
      return;
    }

    const workspaces = new Set(this.snapshots.keys());
    if (this.sharedCache) {
      try {
        for (const ws of await this.sharedCache.listWorkspaces()) {
          workspaces.add(ws);
        }
      } catch {
        // use locally known workspaces
      }
    }
    const due = Array.from(workspaces).filter((ws) => {
      const snap = this.snapshots.get(ws);
      return (
        !snap || this.now() - snap.lastCheckedAt >= this.opts.pollIntervalMs
      );
    });
    if (!due.length) return;

    try {
      const versions = await this.opts.client.fetchDeployments(ctx, due);
      for (const ws of due) {
        const snap = this.snapshots.get(ws);
        const remote = versions[ws] as number | undefined;
        if (remote === undefined || remote === null) {
          if (snap) {
            await this.evictWorkspace(ws);
          } else if (this.sharedCache) {
            try {
              await this.sharedCache.deleteWorkspace(ws);
            } catch {
              // best effort
            }
          }
          continue;
        }
        if (snap && remote <= snap.version) {
          snap.lastCheckedAt = this.now();
          continue;
        }
        if (!snap) {
          if (this.sharedCache) {
            try {
              const cachedVersion = await this.sharedCache.getVersion(ws);
              if (
                cachedVersion === remote &&
                (await this.hydrateWorkspaceFromCache(ws, remote, ctx))
              ) {
                continue;
              }
            } catch {
              // fall through to control-plane apply
            }
          }
          try {
            await this.applyDeployment(ws, remote, ctx);
          } catch {
            // NACK already reported; keep shared/local state untouched
          }
          continue;
        }
        try {
          await this.applyDeployment(ws, remote, ctx);
        } catch {
          // NACK already reported; keep last-known-good snapshot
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
