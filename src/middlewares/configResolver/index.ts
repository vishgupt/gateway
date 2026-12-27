import { Context } from 'hono';
import { env } from 'hono/adapter';
import { createHash } from 'crypto';
import { HEADER_KEYS } from '../../globals';
import { ConfigSyncClient, SyncContext, httpConfigSyncClient } from './client';
import {
  ArtifactStoreLike,
  createArtifactStore,
  defaultArtifactStore,
} from './store';
import { WorkspaceSyncer } from './syncer';
import { getSharedConfigCache, SharedConfigCacheLike } from './sharedCache';
import { artifactKey } from './keys';

function parseInlineConfig(configHeader?: string): boolean {
  if (!configHeader) return false;
  try {
    const parsed = JSON.parse(configHeader);
    return parsed !== null && typeof parsed === 'object';
  } catch {
    return false;
  }
}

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
  store?: ArtifactStoreLike;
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
      ? createArtifactStore(sharedCache)
      : defaultArtifactStore);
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

    if (parseInlineConfig(configHeader)) return next();

    const routingConfigId =
      configHeader && !parseInlineConfig(configHeader)
        ? configHeader.trim()
        : undefined;
    if (!routingConfigId && !apiKey) return next();

    const baseUrl = getEnv(c, 'CONFIG_SERVICE_URL');
    if (!baseUrl) return next();
    const ctx: SyncContext = {
      baseUrl,
      token: getEnv(c, 'CONFIG_SERVICE_TOKEN'),
    };

    try {
      const keyHash = apiKey
        ? createHash('sha256').update(apiKey).digest('hex')
        : undefined;

      let keyInfo = keyHash ? syncer.getKeyInfo(keyHash) : undefined;
      let workspaceId = keyInfo?.workspaceId;
      if (!workspaceId) {
        const directory = await syncer.resolveSharedDirectory({
          keyHash,
          routingConfigId,
        });
        if (directory) {
          const hydrated = await syncer.hydrateWorkspaceFromCache(
            directory.workspaceId,
            directory.version,
            ctx
          );
          if (hydrated) {
            workspaceId = directory.workspaceId;
            if (directory.keyId && keyHash) {
              keyInfo = { workspaceId, keyId: directory.keyId };
            }
          }
        }
      }
      if (!workspaceId) {
        const boot = await client.bootstrap(ctx, {
          apiKey,
          routingConfigId,
        });
        if (boot.status !== 200 || !boot.data) {
          const status = boot.status === 401 ? 401 : 404;
          return c.json(
            {
              status: 'failure',
              error: boot.error ?? 'config_resolution_failed',
            },
            status as any
          );
        }
        await syncer.seedFromBootstrap(boot.data, keyHash, ctx);
        workspaceId = boot.data.workspaceId;
        if (boot.data.keyId) {
          keyInfo = { workspaceId, keyId: boot.data.keyId };
        }
      }
      if (!workspaceId) {
        return c.json({ status: 'failure', error: 'workspace_not_found' }, 404);
      }

      let snapshot = syncer.getSnapshot(workspaceId);
      if (!snapshot) {
        const hydrated = await syncer.hydrateWorkspaceFromCache(
          workspaceId,
          undefined,
          ctx
        );
        snapshot = hydrated ? syncer.getSnapshot(workspaceId) : null;
      }
      if (!snapshot) {
        return c.json({ status: 'failure', error: 'manifest_not_found' }, 503);
      }

      let keyArtifact: any = null;
      if (keyInfo?.keyId) {
        const descriptor = snapshot.manifest.keys[keyInfo.keyId];
        if (descriptor === undefined) {
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        keyArtifact = await store.get(
          artifactKey('key', keyInfo.keyId, descriptor.version)
        );
        if (!keyArtifact || keyArtifact.status !== 'active') {
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        if (keyHash && keyArtifact.keyHash && keyArtifact.keyHash !== keyHash) {
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        if (
          keyArtifact.expiresAt &&
          new Date(keyArtifact.expiresAt) < new Date()
        ) {
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
      }

      const resolvedRoutingConfigId =
        routingConfigId ?? keyArtifact?.defaultRoutingConfigId;
      if (!resolvedRoutingConfigId) {
        return c.json({ status: 'failure', error: 'no_routing_config' }, 404);
      }
      const configDescriptor =
        snapshot.manifest.routingConfigs[resolvedRoutingConfigId];
      if (configDescriptor === undefined) {
        return c.json(
          { status: 'failure', error: 'routing_config_not_found' },
          404
        );
      }
      const routingConfigArtifact = await store.get(
        artifactKey('rcfg', resolvedRoutingConfigId, configDescriptor.version)
      );
      if (!routingConfigArtifact) {
        return c.json({ status: 'failure', error: 'artifact_not_found' }, 503);
      }

      let settingsArtifact: any = null;
      if (snapshot.manifest.gatewaySettings) {
        settingsArtifact = await store.get(
          artifactKey(
            'gs',
            workspaceId,
            snapshot.manifest.gatewaySettings.version
          )
        );
      }
      const gatewaySettings = settingsArtifact?.gatewaySettings ?? {};

      let rules: any[] = [];
      if (keyArtifact?.policies?.rules) {
        rules = keyArtifact.policies.rules;
      } else {
        rules = settingsArtifact?.policies?.rules ?? [];
      }

      let prices: any[] = [];
      if (snapshot.manifest.prices) {
        const priceArtifact = await store.get(
          artifactKey('price', workspaceId, snapshot.manifest.prices.version)
        );
        prices = priceArtifact?.prices ?? [];
      }

      c.set('policyContext', {
        workspaceId,
        ...(keyInfo?.keyId ? { keyId: keyInfo.keyId } : {}),
        rules,
        prices,
      });
      c.set('gatewaySettings', gatewaySettings);
      c.set('debugLog', Boolean(gatewaySettings.debug_log));

      c.set('resolvedConfig', routingConfigArtifact.config);
      c.set('configEnvelope', routingConfigArtifact);
      return next();
    } catch {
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
  store: defaultArtifactStore,
  pollIntervalMs: Number(globalEnv('CONFIG_SYNC_POLL_MS') || 45000),
  sharedCache: getSharedConfigCache(),
});

export const configResolver = createConfigResolver({ syncer: defaultSyncer });
