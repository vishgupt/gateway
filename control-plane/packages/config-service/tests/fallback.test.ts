import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { resolveBootstrap } from '../src/bootstrap';
import {
  getArtifactWithFallback,
  getManifestWithFallback,
} from '../src/artifactFallback';

describe('config service postgres fallback', () => {
  beforeAll(() => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
  });

  it('rebuilds manifest and artifacts from postgres when redis is empty', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const manifest = {
      workspaceId: 'ws-1',
      release: 2,
      routingConfigs: { 'cfg-1': 2 },
      keys: { 'key-1': 2 },
      gatewaySettings: 2,
      prices: 2,
    };
    const keyRow = {
      id: 'key-1',
      workspace_id: 'ws-1',
      default_routing_config_id: 'cfg-1',
      status: 'active',
      scopes: [],
      expires_at: null,
    };
    const query = async (sql: string) => {
      if (sql.includes('key_hash')) return { rows: [keyRow] };
      if (sql.includes('SELECT release')) return { rows: [{ release: 2 }] };
      if (sql.includes('FROM release_manifests')) {
        return { rows: [{ manifest }] };
      }
      if (sql.includes('FROM routing_configs')) {
        return {
          rows: [
            {
              id: 'cfg-1',
              config: { provider: 'openai', api_key: 'sk' },
            },
          ],
        };
      }
      if (sql.includes('FROM policies')) {
        return {
          rows: [
            {
              id: 'p-ws',
              metric: 'requests',
              window: 'minute',
              limit_amount: '100',
              conditions: [],
              status: 'active',
            },
            {
              id: 'p-key',
              metric: 'cost_usd',
              window: 'month',
              limit_amount: '50',
              conditions: [{ key: 'api_key', value: ['key-1'] }],
              status: 'active',
            },
          ],
        };
      }
      if (sql.includes('FROM api_keys')) return { rows: [keyRow] };
      if (sql.includes('o.gateway_settings')) {
        return {
          rows: [
            {
              org_settings: { debug_log: true, gateway_lockout: true },
              workspace_settings: { cache_ttl_ms: 1000 },
            },
          ],
        };
      }
      if (sql.includes('FROM model_prices')) {
        return {
          rows: [
            {
              provider: 'openai',
              model: 'gpt-4o',
              input_cost_per_million: '2.5',
              output_cost_per_million: '10',
            },
          ],
        };
      }
      return { rows: [] };
    };

    const out = await resolveBootstrap({ query, store }, { apiKey: 'pk_test' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.data.artifacts.key.policies.rules.length).toBe(2);
      expect(out.data.artifacts.routingConfig.config.apiKey).toBe('sk');
      expect(out.data.artifacts.gatewaySettings.gatewaySettings.debug_log).toBe(
        true
      );
      expect(
        out.data.artifacts.gatewaySettings.gatewaySettings.cache_ttl_ms
      ).toBe(1000);
      expect(out.data.artifacts.prices.prices[0].inputCostPerMillion).toBe(2.5);
    }
    expect(await store.getManifest('ws-1', 2)).not.toBeNull();
  });

  it('caches manifest fallback and returns null when source is missing', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const manifest = {
      workspaceId: 'ws-9',
      release: 1,
      routingConfigs: {},
      keys: {},
      gatewaySettings: null,
      prices: null,
    };
    const query = async (sql: string) => {
      if (sql.includes('FROM release_manifests')) {
        return { rows: [{ manifest }] };
      }
      return { rows: [] };
    };
    expect(await getManifestWithFallback(store, query, 'ws-9', 1)).toEqual(
      manifest
    );
    expect(await store.getManifest('ws-9', 1)).not.toBeNull();

    const missing = await getArtifactWithFallback(
      store,
      async () => ({ rows: [] }),
      'ws-missing',
      'rcfg',
      'cfg-x',
      1
    );
    expect(missing).toBeNull();
  });
});
