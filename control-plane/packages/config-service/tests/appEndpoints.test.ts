import { createConfigServiceApp } from '../src/app';
import {
  signedTestDeployment,
  testBundle,
} from '../../../../tests/helpers/signing';

function deploymentRow(deployment: any) {
  return {
    manifest: deployment.manifest,
    bundle: deployment.bundle,
    manifest_key_id: deployment.signature.keyId,
    manifest_signature: deployment.signature.value,
  };
}

describe('config service endpoints', () => {
  const token = 'secret';
  const headers = {
    'content-type': 'application/json',
    'x-config-service-token': token,
  };

  it('enforces token auth', async () => {
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      token,
    });
    const res = await app.request('/internal/deployments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
  });

  it('returns deployment versions map', async () => {
    const pool = {
      query: async () => ({ rows: [{ id: 'ws-1', version: '4' }] }),
    };
    const app = createConfigServiceApp({ pool, token });
    const res = await app.request('/internal/deployments', {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceIds: ['ws-1'] }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data).toEqual({ 'ws-1': 4 });
  });

  it('serves a signed deployment bundle, 404 when missing', async () => {
    const bundle = testBundle({
      workspaceId: 'ws-1',
      routingConfigs: { 'cfg-1': { config: {} } },
    });
    const deployment = signedTestDeployment('ws-1', 2, bundle);
    const foundPool = {
      query: async (sql: string) => {
        if (sql.includes('FROM workspace_deployments')) {
          return { rows: [deploymentRow(deployment)] };
        }
        return { rows: [] };
      },
    };
    const foundApp = createConfigServiceApp({ pool: foundPool, token });
    const res = await foundApp.request('/internal/deployments/ws-1/2', {
      headers,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data).toEqual(deployment);

    const missingApp = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      token,
    });
    const missing = await missingApp.request('/internal/deployments/ws-1/9', {
      headers,
    });
    expect(missing.status).toBe(404);
  });

  it('records data-plane sync reports', async () => {
    const queries: Array<{ sql: string; params?: any[] }> = [];
    const pool = {
      query: async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        if (sql.includes('SELECT 1 FROM workspace_deployments')) {
          return { rows: [{ '?column?': 1 }] };
        }
        return { rows: [] };
      },
    };
    const app = createConfigServiceApp({ pool, token });
    const res = await app.request('/internal/sync/report', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        instanceId: '11111111-1111-1111-1111-111111111111',
        protocolVersion: 2,
        reports: [
          {
            workspaceId: '22222222-2222-2222-2222-222222222222',
            version: 3,
            manifestSha256: 'abc',
            status: 'applied',
          },
        ],
      }),
    });
    expect(res.status).toBe(204);
    expect(
      queries.some((q) => q.sql.includes('INSERT INTO data_plane_instances'))
    ).toBe(true);
    expect(
      queries.some((q) => q.sql.includes('INSERT INTO deployment_sync_acks'))
    ).toBe(true);
  });
});
