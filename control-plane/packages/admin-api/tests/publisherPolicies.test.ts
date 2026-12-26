import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { publishPendingOnce } from '../src/publisher';
import { createProviderRepo } from '../src/repositories/providers';
import { createRoutingConfigRepo } from '../src/repositories/routingConfigs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { createPolicyRepo } from '../src/repositories/policies';
import { createModelPriceRepo } from '../src/repositories/modelPrices';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('publisher policies and prices', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    wsId = ws.rows[0].id;
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('compiles effective key/workspace rules and price artifact with cascade', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const providers = createProviderRepo(pool);
    const routingConfigs = createRoutingConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);
    const policies = createPolicyRepo(pool);
    const prices = createModelPriceRepo(pool);

    await providers.create(wsId, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const config = await routingConfigs.create(wsId, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    const key = await apiKeys.create(wsId, {
      name: 'default',
      default_routing_config_id: config.id,
    });
    await publishPendingOnce({ pool, store });

    await policies.create(wsId, {
      name: 'ws',
      kind: 'rate_limit',
      metric: 'requests',
      window: 'minute',
      limit_amount: 100,
      conditions: [],
    });
    const keyPolicy = await policies.create(wsId, {
      name: 'key',
      kind: 'usage_limit',
      metric: 'cost_usd',
      window: 'day',
      limit_amount: 5,
      conditions: [{ key: 'api_key', value: [key.record.id] }],
    });
    await publishPendingOnce({ pool, store });

    const latestRelease = await pool.query(
      'SELECT release FROM workspaces WHERE id = $1',
      [wsId]
    );
    const rel = Number(latestRelease.rows[0].release);
    const manifest = (await store.getManifest(wsId, rel))!;
    const keyArtifact = await store.getArtifact(
      'key',
      key.record.id,
      manifest.keys[key.record.id]
    );
    const rules = keyArtifact.policies.rules;
    expect(rules.map((r: any) => `${r.scope}:${r.metric}`)).toEqual(
      expect.arrayContaining(['workspace:requests', 'key:cost_usd'])
    );

    const enfArtifact = await store.getArtifact(
      'gs',
      wsId,
      manifest.gatewaySettings!
    );
    expect(enfArtifact.policies.rules.length).toBe(1);
    expect(enfArtifact.policies.rules[0].scope).toBe('workspace');

    const updated = await policies.update(wsId, keyPolicy.id, {
      limit_amount: 99,
    });
    expect(updated?.limit_amount).toBe(99);
    await publishPendingOnce({ pool, store });
    const rel2 = Number(
      (await pool.query('SELECT release FROM workspaces WHERE id = $1', [wsId]))
        .rows[0].release
    );
    const manifest2 = (await store.getManifest(wsId, rel2))!;
    const keyArtifact2 = await store.getArtifact(
      'key',
      key.record.id,
      manifest2.keys[key.record.id]
    );
    const costRule = keyArtifact2.policies.rules.find(
      (r: any) => r.metric === 'cost_usd'
    );
    expect(costRule.limit).toBe(99);

    await prices.upsert({
      provider: 'openai',
      model: 'gpt-4o',
      input_cost_per_million: 2.5,
      output_cost_per_million: 10,
    });
    await publishPendingOnce({ pool, store });
    const rel3 = Number(
      (await pool.query('SELECT release FROM workspaces WHERE id = $1', [wsId]))
        .rows[0].release
    );
    const manifest3 = (await store.getManifest(wsId, rel3))!;
    expect(manifest3.prices).toBe(rel3);
    const priceArtifact = await store.getArtifact('price', wsId, rel3);
    expect(priceArtifact.prices[0].model).toBe('gpt-4o');
  });

  it('includes global price catalog on first publish of a new workspace', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const prices = createModelPriceRepo(pool);
    const providers = createProviderRepo(pool);
    const routingConfigs = createRoutingConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);

    await prices.upsert({
      provider: 'openai',
      model: 'gpt-4o',
      input_cost_per_million: 2.5,
      output_cost_per_million: 10,
    });

    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('o2') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w2') RETURNING id",
      [org.rows[0].id]
    );
    const ws2 = ws.rows[0].id;
    await providers.create(ws2, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const config = await routingConfigs.create(ws2, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    await apiKeys.create(ws2, {
      name: 'default',
      default_routing_config_id: config.id,
    });
    await publishPendingOnce({ pool, store });

    const manifest = await store.getManifest(ws2, 1);
    expect(manifest?.prices).toBe(1);
    const priceArtifact = await store.getArtifact('price', ws2, 1);
    expect(priceArtifact.prices[0]).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o',
      inputCostPerMillion: 2.5,
      outputCostPerMillion: 10,
    });
  });
});
