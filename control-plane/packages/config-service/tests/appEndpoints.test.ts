import { createConfigServiceApp } from '../src/app';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { signedTestManifest } from '../../../../tests/helpers/signing';

describe('config service endpoints', () => {
  const token = 'secret';
  const headers = {
    'content-type': 'application/json',
    'x-config-service-token': token,
  };

  it('enforces token auth', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      store,
      token,
    });
    const res = await app.request('/internal/deployments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
  });

  it('returns releases map', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const pool = {
      query: async () => ({ rows: [{ id: 'ws-1', version: '4' }] }),
    };
    const app = createConfigServiceApp({ pool, store, token });
    const res = await app.request('/internal/deployments', {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceIds: ['ws-1'] }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data).toEqual({ 'ws-1': 4 });
  });

  it('serves manifests and artifacts batch, 404 when missing', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putManifest(
      'ws-1',
      2,
      signedTestManifest({
        protocolVersion: 1,
        workspaceId: 'ws-1',
        version: 2,
        routingConfigs: {},
        keys: {},
        gatewaySettings: { version: 2, sha256: 'x' },
        prices: { version: 2, sha256: 'x' },
      })
    );
    await store.putArtifact('rcfg', 'cfg-1', 2, {
      routingConfigId: 'cfg-1',
      config: {},
    });
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      store,
      token,
    });

    const manifest = await app.request('/internal/manifests/ws-1/2', {
      headers,
    });
    expect(manifest.status).toBe(200);
    expect(((await manifest.json()) as any).data.manifest.version).toBe(2);

    const missing = await app.request('/internal/manifests/ws-1/9', {
      headers,
    });
    expect(missing.status).toBe(404);

    const batch = await app.request('/internal/artifacts/batch', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: 'ws-1',
        refs: [{ type: 'rcfg', id: 'cfg-1', version: 2 }],
      }),
    });
    expect(batch.status).toBe(200);
    expect(((await batch.json()) as any).data['rcfg:cfg-1:2']).toEqual({
      routingConfigId: 'cfg-1',
      config: {},
    });
  });

  it('records data-plane sync reports', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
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
    const app = createConfigServiceApp({ pool, store, token });
    const res = await app.request('/internal/sync/report', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        instanceId: '11111111-1111-1111-1111-111111111111',
        protocolVersion: 1,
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
