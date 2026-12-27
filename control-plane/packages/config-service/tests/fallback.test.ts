import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { resolveBootstrap } from '../src/bootstrap';
import { getManifestWithFallback } from '../src/artifactFallback';

const desc = (version: number) => ({ version, sha256: 'x' });

describe('config service postgres fallback', () => {
  beforeAll(() => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
  });

  it('rebuilds manifest and artifacts from deployment snapshot when redis is empty', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const manifest = {
      protocolVersion: 1,
      workspaceId: 'ws-1',
      version: 2,
      routingConfigs: { 'cfg-1': desc(2) },
      keys: { 'key-1': desc(2) },
      gatewaySettings: desc(2),
      prices: desc(2),
    };
    const snapshot = {
      workspace_id: 'ws-1',
      draft_revision: 3,
      org_gateway_settings: { debug_log: true, gateway_lockout: true },
      workspace_gateway_settings: { cache_ttl_ms: 1000 },
      providers: [],
      routing_configs: [
        {
          id: 'cfg-1',
          slug: 'main',
          name: 'Main',
          config: { provider: 'openai', api_key: 'sk' },
          is_default: true,
        },
      ],
      guardrails: [],
      policies: [
        {
          id: 'p-ws',
          name: 'ws',
          kind: 'rate_limit',
          metric: 'requests',
          window: 'minute',
          limit_amount: '100',
          conditions: [],
          status: 'active',
        },
        {
          id: 'p-key',
          name: 'key',
          kind: 'usage_limit',
          metric: 'cost_usd',
          window: 'month',
          limit_amount: '50',
          conditions: [{ key: 'api_key', value: ['key-1'] }],
          status: 'active',
        },
      ],
      api_keys: [
        {
          id: 'key-1',
          name: 'app',
          key_hash: 'hash-1',
          key_prefix: 'pk_1',
          scopes: [],
          default_routing_config_id: 'cfg-1',
          status: 'active',
          expires_at: null,
        },
      ],
      model_prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          input_cost_per_million: '2.5',
          output_cost_per_million: '10',
        },
      ],
    };
    const query = async (sql: string) => {
      if (sql.includes('FROM active_api_keys')) {
        return {
          rows: [
            {
              workspace_id: 'ws-1',
              version: 2,
              key_id: 'key-1',
              status: 'active',
              expires_at: null,
            },
          ],
        };
      }
      if (sql.includes('SELECT source_snapshot')) {
        return { rows: [{ source_snapshot: snapshot }] };
      }
      if (sql.includes('SELECT manifest')) {
        return {
          rows: [
            {
              manifest,
              manifest_key_id: 'test-key',
              manifest_signature: 'sig',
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
      expect(out.data.artifacts.gatewaySettings.gatewaySettings).toMatchObject({
        debug_log: true,
        gateway_lockout: true,
        cache_ttl_ms: 1000,
      });
      expect(out.data.artifacts.prices.prices[0].inputCostPerMillion).toBe(2.5);
    }
    expect(await store.getManifest('ws-1', 2)).not.toBeNull();
  });

  it('caches manifest fallback and returns null when missing', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const manifest = {
      protocolVersion: 1,
      workspaceId: 'ws-9',
      version: 1,
      routingConfigs: {},
      keys: {},
      gatewaySettings: desc(1),
      prices: desc(1),
    };
    const query = async () => ({
      rows: [
        {
          manifest,
          manifest_key_id: 'test-key',
          manifest_signature: 'sig',
        },
      ],
    });
    const expected = {
      manifest,
      signature: { alg: 'ed25519', keyId: 'test-key', value: 'sig' },
    };
    expect(await getManifestWithFallback(store, query, 'ws-9', 1)).toEqual(
      expected
    );
    expect(await store.getManifest('ws-9', 1)).not.toBeNull();
    expect(
      await getManifestWithFallback(
        store,
        async () => ({ rows: [] }),
        'ws-missing',
        1
      )
    ).toBeNull();
  });
});
