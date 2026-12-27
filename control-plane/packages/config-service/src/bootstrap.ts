import { createHash } from 'crypto';
import { ArtifactStore, SignedManifest } from '@gateway/control-schema';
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
        signedManifest: SignedManifest;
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
      `SELECT workspace_id, key_id, version, status, expires_at
       FROM active_api_keys
       WHERE key_hash = $1`,
      [hashKey(input.apiKey)]
    );
    const row = res.rows[0];
    if (!row || row.status !== 'active') {
      return { status: 401, error: 'invalid_api_key' };
    }
    if (row.expires_at && new Date(row.expires_at) < new Date()) {
      return { status: 401, error: 'invalid_api_key' };
    }
    workspaceId = row.workspace_id;
    version = Number(row.version);
    keyId = row.key_id;
  }

  if (input.routingConfigId) {
    const res = await deps.query(
      `SELECT workspace_id, version
       FROM active_routing_configs
       WHERE routing_config_id = $1`,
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

  const signedManifest = await getManifestWithFallback(
    deps.store,
    deps.query,
    workspaceId,
    version
  );
  if (!signedManifest) return { status: 404, error: 'manifest_not_found' };
  const manifest = signedManifest.manifest;

  const artifacts: {
    key?: any;
    keys?: Record<string, any>;
    routingConfig?: any;
    gatewaySettings?: any;
    prices?: any;
  } = {};

  const keyArtifacts: Record<string, any> = {};
  for (const [kid, descriptor] of Object.entries(manifest.keys ?? {})) {
    const artifact = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'key',
      kid,
      Number((descriptor as any).version)
    );
    if (artifact) keyArtifacts[kid] = artifact;
  }

  if (keyId) {
    artifacts.key = keyArtifacts[keyId];
    if (!artifacts.key) {
      return { status: 404, error: 'artifact_not_found' };
    }
  }
  if (Object.keys(keyArtifacts).length > 0) artifacts.keys = keyArtifacts;

  const routingConfigId =
    input.routingConfigId ?? artifacts.key?.defaultRoutingConfigId ?? null;
  if (routingConfigId) {
    const descriptor = manifest.routingConfigs[routingConfigId];
    if (descriptor === undefined) {
      return { status: 404, error: 'routing_config_not_found' };
    }
    artifacts.routingConfig = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'rcfg',
      routingConfigId,
      Number((descriptor as any).version)
    );
    if (!artifacts.routingConfig) {
      return { status: 404, error: 'artifact_not_found' };
    }
  }

  if (manifest.gatewaySettings) {
    artifacts.gatewaySettings = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'gs',
      workspaceId,
      Number(manifest.gatewaySettings.version)
    );
  }

  if (manifest.prices) {
    artifacts.prices = await getArtifactWithFallback(
      deps.store,
      deps.query,
      workspaceId,
      'price',
      workspaceId,
      Number(manifest.prices.version)
    );
  }

  return {
    status: 200,
    data: {
      workspaceId,
      version,
      signedManifest,
      ...(keyId ? { keyId } : {}),
      artifacts,
    },
  };
}
