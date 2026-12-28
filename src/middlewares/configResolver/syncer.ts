import { randomUUID } from 'crypto';
import { ConfigSyncClient, SyncContext } from './client';
import { DeploymentStoreLike } from './store';
import { deploymentKey } from './keys';
import {
  DeploymentBundle,
  PROTOCOL_VERSION,
  SignedDeployment,
  SignedManifest,
  verifyDeploymentBundle,
  verifySignedManifest,
} from './protocol';
import { getSharedConfigCache, SharedConfigCacheLike } from './sharedCache';

export interface Snapshot {
  version: number;
  signedManifest: SignedManifest;
  bundle: DeploymentBundle;
  lastCheckedAt: number;
}

export interface SyncerOptions {
  client: ConfigSyncClient;
  store: DeploymentStoreLike;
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
  private inflightFetches = new Map<string, Promise<SignedDeployment | null>>();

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

  getKeyInfo(hash: string) {
    return this.keyMap.get(hash);
  }

  getSnapshot(workspaceId: string) {
    return this.snapshots.get(workspaceId) ?? null;
  }

  private verifyDeployment(
    deployment: SignedDeployment,
    workspaceId: string,
    version: number
  ): string {
    const result = verifySignedManifest(
      {
        manifest: deployment.manifest,
        signature: deployment.signature,
      },
      { workspaceId, version }
    );
    if (!result.ok) throw new Error(result.error);
    if (
      !verifyDeploymentBundle({
        manifest: deployment.manifest,
        bundle: deployment.bundle,
      })
    ) {
      throw new Error('bundle_hash_mismatch');
    }
    return result.manifestSha256;
  }

  private reportSync(
    ctx: SyncContext | undefined,
    report: {
      workspaceId: string;
      version: number;
      manifestSha256?: string;
      status: 'applied' | 'failed';
      error?: string | null;
    }
  ): void {
    if (!ctx || typeof this.opts.client.reportSync !== 'function') return;
    try {
      const pending = this.opts.client.reportSync(ctx, {
        instanceId: this.instanceId,
        protocolVersion: PROTOCOL_VERSION,
        reports: [report],
      });
      if (pending && typeof (pending as any).catch === 'function') {
        void (pending as Promise<void>).catch(() => {});
      }
    } catch {
      // best effort; never block serving or config apply
    }
  }

  private async indexBundleKeys(workspaceId: string, bundle: DeploymentBundle) {
    const nextKeyIds = new Set(Object.keys(bundle.keys ?? {}));
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (info.workspaceId === workspaceId && !nextKeyIds.has(info.keyId)) {
        this.keyMap.delete(hash);
      }
    }
    for (const [keyId, key] of Object.entries(bundle.keys ?? {})) {
      if (!key?.keyHash) continue;
      for (const [hash, info] of Array.from(this.keyMap.entries())) {
        if (
          info.workspaceId === workspaceId &&
          info.keyId === keyId &&
          hash !== key.keyHash
        ) {
          this.keyMap.delete(hash);
        }
      }
      this.keyMap.set(key.keyHash, { workspaceId, keyId });
    }
  }

  private async syncSharedDirectories(
    workspaceId: string,
    bundle: DeploymentBundle,
    version: number,
    shared?: { write: boolean; token?: string | null; publish?: boolean }
  ): Promise<boolean> {
    if (!this.sharedCache || !shared?.write) return true;
    const keyEntries: Array<[string, string]> = [];
    for (const [keyId, key] of Object.entries(bundle.keys ?? {})) {
      if (key?.keyHash) keyEntries.push([key.keyHash, keyId]);
    }
    try {
      const applied = await this.sharedCache.applyWorkspaceDirectories({
        workspaceId,
        version,
        ...(shared.token ? { leaderToken: shared.token } : {}),
        keyEntries,
        configIds: Object.keys(bundle.routingConfigs ?? {}),
      });
      if (!applied) return false;
      if (shared.publish) {
        await this.sharedCache.publishInvalidation(workspaceId, version);
      }
      return true;
    } catch {
      return false;
    }
  }

  private async applyVerifiedDeployment(
    workspaceId: string,
    deployment: SignedDeployment,
    version: number,
    ctx?: SyncContext,
    shared: {
      write: boolean;
      token?: string | null;
      publish?: boolean;
    } = { write: true, publish: true }
  ): Promise<string> {
    const manifestSha256 = this.verifyDeployment(
      deployment,
      workspaceId,
      version
    );
    await this.opts.store.set(deploymentKey(workspaceId, version), deployment);
    await this.indexBundleKeys(workspaceId, deployment.bundle);
    this.snapshots.set(workspaceId, {
      version,
      signedManifest: {
        manifest: deployment.manifest,
        signature: deployment.signature,
      },
      bundle: deployment.bundle,
      lastCheckedAt: this.now(),
    });
    const sharedOk = await this.syncSharedDirectories(
      workspaceId,
      deployment.bundle,
      version,
      shared
    );
    if (shared.write && !sharedOk) {
      throw new Error('shared_directory_write_failed');
    }
    this.reportSync(ctx, {
      workspaceId,
      version,
      manifestSha256,
      status: 'applied',
    });
    return manifestSha256;
  }

  async resolveSharedDirectory(input: {
    keyHash?: string;
    routingConfigId?: string;
  }): Promise<{ workspaceId: string; keyId?: string } | null> {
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
          return { workspaceId: entry.workspaceId };
        }
      }
    } catch {
      // directory miss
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
      const deployment = await this.opts.store.get<SignedDeployment>(
        deploymentKey(workspaceId, target)
      );
      if (!deployment) return false;
      await this.applyVerifiedDeployment(workspaceId, deployment, target, ctx, {
        write: false,
        publish: false,
      });
      return true;
    } catch {
      return false;
    }
  }

  async hydrateWorkspaceWithFallback(
    workspaceId: string,
    ctx?: SyncContext
  ): Promise<boolean> {
    if (!this.sharedCache) return false;
    let target: number | null;
    try {
      target = await this.sharedCache.getVersion(workspaceId);
    } catch {
      return false;
    }
    if (!target) return false;
    if (await this.hydrateWorkspaceFromCache(workspaceId, target, ctx)) {
      return true;
    }
    if (!ctx) return false;
    try {
      await this.applyDeployment(workspaceId, target, ctx, {
        write: false,
        publish: false,
      });
      return true;
    } catch {
      return false;
    }
  }

  private fetchDeploymentWithSingleflight(
    ctx: SyncContext,
    workspaceId: string,
    version: number
  ): Promise<SignedDeployment | null> {
    const key = `${workspaceId}@${version}`;
    const existing = this.inflightFetches.get(key);
    if (existing) return existing;
    const promise = this.opts.client.fetchDeployment(ctx, workspaceId, version);
    this.inflightFetches.set(key, promise);
    promise
      .finally(() => {
        if (this.inflightFetches.get(key) === promise) {
          this.inflightFetches.delete(key);
        }
      })
      .catch(() => {});
    return promise;
  }

  private snapshotToDeployment(snapshot: Snapshot): SignedDeployment {
    return {
      manifest: snapshot.signedManifest.manifest,
      bundle: snapshot.bundle,
      signature: snapshot.signedManifest.signature,
    };
  }

  async applyDeployment(
    workspaceId: string,
    version: number,
    ctx: SyncContext,
    shared?: {
      write: boolean;
      token?: string | null;
      publish?: boolean;
    }
  ): Promise<boolean> {
    try {
      const deployment = await this.fetchDeploymentWithSingleflight(
        ctx,
        workspaceId,
        version
      );
      if (!deployment) throw new Error('deployment_not_found');
      await this.applyVerifiedDeployment(
        workspaceId,
        deployment,
        version,
        ctx,
        shared ?? { write: true, publish: true }
      );
      return true;
    } catch (err: any) {
      this.reportSync(ctx, {
        workspaceId,
        version,
        status: 'failed',
        error: err?.message ?? 'sync_failed',
      });
      throw err;
    }
  }

  private async evictWorkspace(
    workspaceId: string,
    sharedToken?: string | null
  ) {
    this.snapshots.delete(workspaceId);
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (info.workspaceId === workspaceId) this.keyMap.delete(hash);
    }
    if (!this.sharedCache) return;
    if (sharedToken === null) return;
    try {
      await this.sharedCache.deleteWorkspace(
        workspaceId,
        sharedToken ?? undefined
      );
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
        if (target === 0) {
          await this.evictWorkspace(workspaceId, null);
          continue;
        }
        if (target !== null && target > snapshot.version) {
          await this.hydrateWorkspaceFromCache(workspaceId, target, ctx);
        }
      } catch {
        // keep local snapshot; retry next tick
      }
    }
  }

  async isDirectoryReady(): Promise<boolean> {
    if (!this.sharedCache) return false;
    try {
      const state = await this.sharedCache.getDirectoryReadiness();
      return Boolean(state);
    } catch {
      return false;
    }
  }

  async pollDue(ctx: SyncContext): Promise<void> {
    let leaderToken: string | null = null;
    let canWriteShared = false;
    if (this.sharedCache) {
      try {
        const token = await this.sharedCache.acquireLeader(
          this.instanceId,
          Math.max(this.opts.pollIntervalMs * 3, 15000)
        );
        if (!token) {
          await this.refreshLocalFromSharedCache(ctx);
          return;
        }
        leaderToken = token;
        canWriteShared = true;
      } catch {
        // Redis unavailable; pull locally but do not mutate shared state
        canWriteShared = false;
      }
    }

    const sharedOptions = {
      write: canWriteShared,
      token: leaderToken,
      publish: canWriteShared,
    };
    const evictSharedToken = canWriteShared
      ? leaderToken
      : this.sharedCache
        ? null
        : undefined;

    let active: Record<string, number>;
    try {
      active = await this.opts.client.fetchActiveDeployments(ctx);
    } catch {
      for (const snap of this.snapshots.values()) {
        snap.lastCheckedAt = this.now();
      }
      if (canWriteShared && this.sharedCache && leaderToken) {
        await this.sharedCache
          .clearDirectoryReadiness(leaderToken)
          .catch(() => {});
      }
      return;
    }
    let hadFailure = false;

    const known = new Set(this.snapshots.keys());
    if (this.sharedCache) {
      try {
        for (const ws of await this.sharedCache.listWorkspaces()) {
          known.add(ws);
        }
      } catch {
        // use locally known workspaces
      }
    }
    for (const ws of known) {
      if (!(ws in active)) {
        await this.evictWorkspace(ws, evictSharedToken);
      }
    }

    for (const [ws, remoteRaw] of Object.entries(active)) {
      const remote = Number(remoteRaw);
      if (!Number.isFinite(remote) || remote <= 0) {
        await this.evictWorkspace(ws, evictSharedToken);
        continue;
      }
      const snap = this.snapshots.get(ws);
      if (snap && snap.version > remote) {
        snap.lastCheckedAt = this.now();
        continue;
      }
      if (snap && snap.version === remote) {
        let sharedVersion: number | null = null;
        if (canWriteShared && this.sharedCache) {
          try {
            sharedVersion = await this.sharedCache.getVersion(ws);
          } catch {
            sharedVersion = null;
          }
        }
        if (canWriteShared && sharedVersion !== remote) {
          try {
            await this.applyVerifiedDeployment(
              ws,
              this.snapshotToDeployment(snap),
              snap.version,
              ctx,
              sharedOptions
            );
          } catch {
            hadFailure = true;
          }
        } else {
          snap.lastCheckedAt = this.now();
        }
        continue;
      }
      try {
        await this.applyDeployment(ws, remote, ctx, sharedOptions);
      } catch {
        hadFailure = true;
      }
    }

    if (canWriteShared && this.sharedCache && leaderToken) {
      if (hadFailure) {
        await this.sharedCache
          .clearDirectoryReadiness(leaderToken)
          .catch(() => {});
      } else {
        await this.sharedCache
          .setDirectoryReadiness({
            leaderToken,
            ttlMs: Math.max(this.opts.pollIntervalMs * 2, 15000),
            syncedAt: this.now(),
            workspaceCount: Object.keys(active).length,
          })
          .catch(() => {});
      }
    }
  }
}
