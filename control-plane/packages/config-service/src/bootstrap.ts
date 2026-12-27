import { createHash } from 'crypto';
import { ArtifactStore } from '@gateway/control-schema';
import {
  getArtifactWithFallback,
  getManifestWithFallback,
} from './artifactFallback';

export interface BootstrapDeps {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
  store: ArtifactStore;
}

export interface BootstrapInput {
  apiKey?: string;
  routingConfigId?: string;
}

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export async function resolveBootstrap(
  deps: BootstrapDeps,
  input: BootstrapInput
): Promise<
  | {
      status: 200;
      data: {
        workspaceId: string;
        version: number;
        manifest: any;
        keyId?: string;
        artifacts: {
          key?: any;
          keys?: Record<string, any>;
          routingConfig?: any;
          gatewaySettings?: any;
          prices?: any;
        };
      };
    }
  | { status: 401 | 404; error: string }
> {
  let workspaceId: string | undefined;
  let version: number | undefined;
  let keyId: string | undefined;

  if (input.apiKey) {
    const res = await deps.query(
      `SELECT w.id AS workspace_id, d.version, k->>'id' AS key_id
       FROM workspaces w
       JOIN workspace_deployments d ON d.id = w.active_deployment_id
       CROSS JOIN LATERAL jsonb_array_elements(d.source_snapshot->'api_keys') k
       WHERE k->>'key_hash' = $1
       LIMIT 1`,
      [hashKey(input.apiKey)]
    );
    const row = res.rows[0];
    if (!row) return { status: 401, error: 'invalid_api_key' };
    workspaceId = row.workspace_id;
    version = Number(row.version);
    keyId = row.key_id;
  }

  if (input.routingConfigId) {
    const res = await deps.query(
      `SELECT w.id AS workspace_id, d.version
       FROM workspaces w
       JOIN workspace_deployments d ON d.id = w.active_deployment_id
       WHERE EXISTS (
         SELECT 1
         FROM jsonb_array_elements(d.source_snapshot->'routing_configs') rc
         WHERE rc->>'id' = $1
       )
       LIMIT 1`,
      [input.routingConfigId]
    );
    const row = res.rows[0];
    if (!row) return { status: 404, error: 'routing_config_not_found' };
    if (workspaceId && row.workspace_id !== workspaceId) {
      return { status: 404, error: 'routing_config_not_found' };
    }
    if (!workspaceId) {
      workspaceId = row.workspace_id;
      version = Number(row.version);
    }
  }

  if (!workspaceId) return { status: 401, error: 'invalid_api_key' };

  if (version === undefined) {
    const res = await deps.query(
      `SELECT w.id, d.version
       FROM workspaces w
       LEFT JOIN workspace_deployments d ON d.id = w.active_deployment_id
       WHERE w.id = $1`,
      [workspaceId]
    );
    if (!res.rows[0]) return { status: 404, error: 'workspace_not_found' };
    if (res.rows[0].version === null || res.rows[0].version === undefined) {
      return { status: 404, error: 'manifest_not_found' };
    }
    version = Number(res.rows[0].version);
  }

  const manifest = await getManifestWithFallback(
    deps.store,
    deps.query,
    workspaceId,
    version
  );
  if (!manifest) return { status: 404, error: 'manifest_not_found' };

  const artifacts: {
    key?: any;
    keys?: Record<string, any>;
    routingConfig?: any;
    gatewaySettings?: any;
    prices?: any;
  } = {};

  const keyArtifacts: Record<string, any> = {};
  for (const [kid, kv] of Object.entries<any>(manifest.keys ?? {})) {
    const artifact = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'key',
      kid,
      Number(kv)
    );
    if (artifact) keyArtifacts[kid] = artifact;
  }

  if (keyId) {
    const kv = manifest.keys[keyId];
    if (kv !== undefined) {
      artifacts.key = keyArtifacts[keyId];
      if (!artifacts.key) {
        return { status: 404, error: 'artifact_not_found' };
      }
      if (artifacts.key.status !== 'active') {
        return { status: 401, error: 'invalid_api_key' };
      }
    }
  }
  if (Object.keys(keyArtifacts).length > 0) artifacts.keys = keyArtifacts;

  const routingConfigId =
    input.routingConfigId ?? artifacts.key?.defaultRoutingConfigId ?? null;
  if (routingConfigId) {
    const cv = manifest.routingConfigs[routingConfigId];
    if (cv === undefined)
      return { status: 404, error: 'routing_config_not_found' };
    artifacts.routingConfig = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'rcfg',
      routingConfigId,
      cv
    );
    if (!artifacts.routingConfig)
      return { status: 404, error: 'artifact_not_found' };
  }

  if (
    manifest.gatewaySettings !== null &&
    manifest.gatewaySettings !== undefined
  ) {
    artifacts.gatewaySettings = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'gs',
      workspaceId,
      manifest.gatewaySettings
    );
  }

  if (manifest.prices !== null && manifest.prices !== undefined) {
    artifacts.prices = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'price',
      workspaceId,
      manifest.prices
    );
  }

  return {
    status: 200,
    data: {
      workspaceId,
      version,
      manifest,
      ...(keyId ? { keyId } : {}),
      artifacts,
    },
  };
}
