import { createHash } from 'crypto';
import {
  DeploymentStore,
  SignedDeployment,
  WorkspaceManifest,
} from '@gateway/control-schema';
import { getDeploymentWithFallback } from './deploymentFallback';

export interface BootstrapDeps {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
  store?: DeploymentStore;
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
        keyId?: string;
        deployment: SignedDeployment;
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

  const deployment = await getDeploymentWithFallback(
    deps.store,
    deps.query,
    workspaceId,
    version
  );
  if (!deployment) return { status: 404, error: 'manifest_not_found' };
  const bundle = deployment.bundle;
  if (keyId && !bundle.keys[keyId]) {
    return { status: 404, error: 'artifact_not_found' };
  }
  const routingConfigId =
    input.routingConfigId ??
    (keyId ? bundle.keys[keyId]?.defaultRoutingConfigId : null);
  if (routingConfigId && !bundle.routingConfigs[routingConfigId]) {
    return { status: 404, error: 'routing_config_not_found' };
  }

  return {
    status: 200,
    data: {
      workspaceId,
      version,
      ...(keyId ? { keyId } : {}),
      deployment,
    },
  };
}
