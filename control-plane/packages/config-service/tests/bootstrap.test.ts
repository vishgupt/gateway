import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { resolveBootstrap } from '../src/bootstrap';
import { createHash } from 'crypto';

const hash = (k: string) => createHash('sha256').update(k).digest('hex');

describe('resolveBootstrap', () => {
  it('returns key + default routing config artifacts from deployment', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putManifest('ws-1', 2, {
      workspaceId: 'ws-1',
      version: 2,
      routingConfigs: { 'cfg-1': 2 },
      keys: { 'key-1': 2 },
      gatewaySettings: null,
      prices: null,
    });
    await store.putArtifact('key', 'key-1', 2, {
      keyId: 'key-1',
      status: 'active',
      defaultRoutingConfigId: 'cfg-1',
    });
    await store.putArtifact('rcfg', 'cfg-1', 2, {
      routingConfigId: 'cfg-1',
      config: { provider: 'openai', apiKey: 'sk-1' },
    });

    const query = async (sql: string, params?: any[]) => {
      if (sql.includes("source_snapshot->'api_keys'")) {
        expect(params?.[0]).toBe(hash('pk_test'));
        return {
          rows: [{ workspace_id: 'ws-1', version: 2, key_id: 'key-1' }],
        };
      }
      return { rows: [] };
    };

    const out = await resolveBootstrap({ query, store }, { apiKey: 'pk_test' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.data.workspaceId).toBe('ws-1');
      expect(out.data.version).toBe(2);
      expect(out.data.keyId).toBe('key-1');
      expect(out.data.artifacts.routingConfig.config.apiKey).toBe('sk-1');
      expect(out.data.artifacts.key.status).toBe('active');
      expect(out.data.artifacts.keys?.['key-1']).toBeDefined();
    }
  });

  it('rejects unknown api key', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const out = await resolveBootstrap(
      { query: async () => ({ rows: [] }), store },
      { apiKey: 'pk_bad' }
    );
    expect(out.status).toBe(401);
  });

  it('returns price artifact when manifest includes prices', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putManifest('ws-1', 3, {
      workspaceId: 'ws-1',
      version: 3,
      routingConfigs: { 'cfg-1': 3 },
      keys: {},
      gatewaySettings: null,
      prices: 3,
    });
    await store.putArtifact('rcfg', 'cfg-1', 3, {
      routingConfigId: 'cfg-1',
      config: {},
    });
    await store.putArtifact('price', 'ws-1', 3, {
      schemaVersion: 1,
      workspaceId: 'ws-1',
      artifactVersion: 3,
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 1,
          outputCostPerMillion: 2,
        },
      ],
    });
    const query = async (sql: string) => {
      if (sql.includes("source_snapshot->'routing_configs'")) {
        return { rows: [{ workspace_id: 'ws-1', version: 3 }] };
      }
      return { rows: [] };
    };
    const out = await resolveBootstrap(
      { query, store },
      { routingConfigId: 'cfg-1' }
    );
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.data.artifacts.prices.prices[0].model).toBe('gpt-4o');
    }
  });
});
