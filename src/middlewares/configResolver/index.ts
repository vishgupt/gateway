import { Context } from 'hono';
import { env } from 'hono/adapter';
import { createHash } from 'crypto';
import { HEADER_KEYS } from '../../globals';
import { ConfigSyncClient, SyncContext, httpConfigSyncClient } from './client';
import {
  DeploymentStoreLike,
  createDeploymentStore,
  defaultDeploymentStore,
} from './store';
import { WorkspaceSyncer } from './syncer';
import { getSharedConfigCache, SharedConfigCacheLike } from './sharedCache';
import { getAuditContext, markAuditFailure } from '../audit/context';
import { configureAuditDebug } from '../audit/debugCapture';

function getEnv(c: Context, key: string): string | undefined {
  try {
    const fromAdapter = (env(c) as any)?.[key];
    if (fromAdapter) return fromAdapter;
  } catch {
    // fall through
  }
  return (globalThis as any)?.process?.env?.[key];
}

function globalEnv(key: string): string | undefined {
  return (globalThis as any)?.process?.env?.[key];
}

export interface ResolverOptions {
  client?: ConfigSyncClient;
  store?: DeploymentStoreLike;
  syncer?: WorkspaceSyncer;
  now?: () => number;
  pollIntervalMs?: number;
  sharedCache?: SharedConfigCacheLike | null;
}

export function createConfigResolver(options: ResolverOptions = {}) {
  const client = options.client ?? httpConfigSyncClient;
  const sharedCache =
    options.sharedCache !== undefined
      ? options.sharedCache
      : getSharedConfigCache();
  const store =
    options.store ??
    (options.sharedCache !== undefined
      ? createDeploymentStore(sharedCache)
      : defaultDeploymentStore);
  const pollIntervalMs =
    options.pollIntervalMs ?? Number(globalEnv('CONFIG_SYNC_POLL_MS') || 45000);
  const syncer =
    options.syncer ??
    new WorkspaceSyncer({
      client,
      store,
      pollIntervalMs,
      now: options.now,
      sharedCache,
    });

  const middleware = async (c: Context, next: any) => {
    const headers = Object.fromEntries(c.req.raw.headers);
    const configHeader = headers[HEADER_KEYS.CONFIG];
    const apiKey = headers[HEADER_KEYS.API_KEY];

    const baseUrl = getEnv(c, 'CONFIG_SERVICE_URL');
    if (!baseUrl) return next();
    if (configHeader) {
      markAuditFailure(c, 'config_rejected', 'config_header_not_supported');
      return c.json(
        { status: 'failure', error: 'config_header_not_supported' },
        400
      );
    }
    if (!apiKey) return next();

    const ctx: SyncContext = {
      baseUrl,
      token: getEnv(c, 'CONFIG_SERVICE_TOKEN'),
    };

    try {
      const keyHash = createHash('sha256').update(apiKey).digest('hex');

      let keyInfo = syncer.getKeyInfo(keyHash);
      let workspaceId = keyInfo?.workspaceId;
      if (!workspaceId) {
        const directory = await syncer.resolveSharedDirectory({ keyHash });
        if (directory) {
          const hydrated = await syncer.hydrateWorkspaceWithFallback(
            directory.workspaceId,
            ctx
          );
          if (hydrated) {
            workspaceId = directory.workspaceId;
            if (directory.keyId) {
              keyInfo = { workspaceId, keyId: directory.keyId };
            }
          }
        }
      }
      if (!workspaceId) {
        if (await syncer.isDirectoryReady()) {
          markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        markAuditFailure(c, 'config_rejected', 'config_unavailable');
        return c.json({ status: 'failure', error: 'config_unavailable' }, 503);
      }

      let snapshot = syncer.getSnapshot(workspaceId);
      if (!snapshot) {
        const hydrated = await syncer.hydrateWorkspaceWithFallback(
          workspaceId,
          ctx
        );
        snapshot = hydrated ? syncer.getSnapshot(workspaceId) : null;
      }
      if (!snapshot) {
        markAuditFailure(c, 'config_rejected', 'config_unavailable');
        return c.json({ status: 'failure', error: 'config_unavailable' }, 503);
      }
      const bundle = snapshot.bundle;

      let keyArtifact: any = null;
      if (keyInfo?.keyId) {
        const keyEntry = bundle.keys?.[keyInfo.keyId];
        if (keyEntry === undefined) {
          markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        keyArtifact = keyEntry;
        if (keyArtifact.status !== 'active') {
          markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        if (keyArtifact.keyHash && keyArtifact.keyHash !== keyHash) {
          markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        if (
          keyArtifact.expiresAt &&
          new Date(keyArtifact.expiresAt) < new Date()
        ) {
          markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
      }

      const resolvedRoutingConfigId = keyArtifact?.defaultRoutingConfigId;
      if (!resolvedRoutingConfigId) {
        markAuditFailure(c, 'config_rejected', 'no_routing_config');
        return c.json({ status: 'failure', error: 'no_routing_config' }, 404);
      }
      const routingConfigEntry =
        bundle.routingConfigs?.[resolvedRoutingConfigId];
      if (routingConfigEntry === undefined) {
        markAuditFailure(c, 'config_rejected', 'routing_config_not_found');
        return c.json(
          { status: 'failure', error: 'routing_config_not_found' },
          404
        );
      }
      const routingConfigArtifact = {
        routingConfigId: resolvedRoutingConfigId,
        config: routingConfigEntry.config,
      };

      const gatewaySettingsEntry = bundle.gatewaySettings ?? {
        gatewaySettings: {},
        policies: { rules: [] },
      };
      const gatewaySettings = gatewaySettingsEntry.gatewaySettings ?? {};

      const rules: any[] =
        keyArtifact?.policies?.rules ??
        gatewaySettingsEntry.policies?.rules ??
        [];
      const prices = bundle.prices ?? [];

      c.set('policyContext', {
        workspaceId,
        ...(keyInfo?.keyId ? { keyId: keyInfo.keyId } : {}),
        rules,
        prices,
      });
      c.set('gatewaySettings', gatewaySettings);
      c.set('debugLog', Boolean(gatewaySettings.debug_log));
      c.set('debugLogSampleRate', gatewaySettings.debug_log_sample_rate);
      configureAuditDebug(c, {
        debug_log: Boolean(gatewaySettings.debug_log),
        debug_log_sample_rate: gatewaySettings.debug_log_sample_rate,
      });
      const audit = getAuditContext(c);
      if (audit) {
        audit.workspaceId = workspaceId;
        audit.keyId = keyInfo?.keyId ?? null;
        audit.cacheStatus = 'DISABLED';
      }

      c.set('resolvedConfig', routingConfigArtifact.config);
      c.set('configEnvelope', routingConfigArtifact);
      return next();
    } catch {
      markAuditFailure(c, 'config_rejected', 'config_resolution_failed');
      return c.json(
        { status: 'failure', error: 'config_resolution_failed' },
        503
      );
    }
  };

  return Object.assign(middleware, { syncer });
}

export const defaultSyncer = new WorkspaceSyncer({
  client: httpConfigSyncClient,
  store: defaultDeploymentStore,
  pollIntervalMs: Number(globalEnv('CONFIG_SYNC_POLL_MS') || 45000),
  sharedCache: getSharedConfigCache(),
});

export const configResolver = createConfigResolver({ syncer: defaultSyncer });
