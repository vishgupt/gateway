import { randomUUID } from 'crypto';
import { BootstrapResponseData, ConfigSyncClient, SyncContext } from './client';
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

  private async indexBundleKeys(
    workspaceId: string,
    bundle: DeploymentBundle,
    version: number
  ) {
    const nextKeyIds = new Set(Object.keys(bundle.keys ?? {}));
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (info.workspaceId === workspaceId && !nextKeyIds.has(info.keyId)) {
        this.keyMap.delete(hash);
        if (this.sharedCache) {
          try {
            await this.sharedCache.deleteKeyDirectory(hash);
          } catch {
            // best effort
          }
        }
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
          if (this.sharedCache) {
            try {
              await this.sharedCache.deleteKeyDirectory(hash);
            } catch {
              // best effort
            }
          }
        }
      }
      this.keyMap.set(key.keyHash, { workspaceId, keyId });
      if (this.sharedCache) {
        try {
          await this.sharedCache.setKeyDirectory(key.keyHash, {
            workspaceId,
            keyId,
            version,
          });
        } catch {
          // best effort
        }
      }
    }
  }

  private async syncSharedDirectories(
    workspaceId: string,
    bundle: DeploymentBundle,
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
      const nextConfigIds = new Set(Object.keys(bundle.routingConfigs ?? {}));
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

  private async applyVerifiedDeployment(
    workspaceId: string,
    deployment: SignedDeployment,
    version: number,
    ctx?: SyncContext,
    publish = true
  ): Promise<string> {
    const manifestSha256 = this.verifyDeployment(
      deployment,
      workspaceId,
      version
    );
    await this.opts.store.set(deploymentKey(workspaceId, version), deployment);
    await this.indexBundleKeys(workspaceId, deployment.bundle, version);
    await this.syncSharedDirectories(
      workspaceId,
      deployment.bundle,
      version,
      publish
    );
    this.snapshots.set(workspaceId, {
      version,
      signedManifest: {
        manifest: deployment.manifest,
        signature: deployment.signature,
      },
      bundle: deployment.bundle,
      lastCheckedAt: this.now(),
    });
    await this.reportSync(ctx, {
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
      const deployment = await this.opts.store.get<SignedDeployment>(
        deploymentKey(workspaceId, target)
      );
      if (!deployment) return false;
      await this.applyVerifiedDeployment(
        workspaceId,
        deployment,
        target,
        ctx,
        false
      );
      return true;
    } catch {
      return false;
    }
  }

  async seedFromBootstrap(
    data: BootstrapResponseData,
    keyHash?: string,
    ctx?: SyncContext
  ): Promise<void> {
    const deployment = data.deployment;
    if (!deployment) throw new Error('deployment_missing');
    const manifestSha256 = await this.applyVerifiedDeployment(
      data.workspaceId,
      deployment,
      data.version,
      ctx,
      true
    );
    if (keyHash && data.keyId) {
      this.rememberKey(keyHash, {
        workspaceId: data.workspaceId,
        keyId: data.keyId,
      });
      if (this.sharedCache) {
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
    }
    if (!manifestSha256) throw new Error('manifest_hash_missing');
  }

  async applyDeployment(
    workspaceId: string,
    version: number,
    ctx: SyncContext
  ): Promise<boolean> {
    try {
      const deployment = await this.opts.client.fetchDeployment(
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
        true
      );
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
