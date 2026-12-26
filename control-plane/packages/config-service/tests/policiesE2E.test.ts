import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createConfigServiceApp } from '../src/app';
import { createProviderRepo } from '../../admin-api/src/repositories/providers';
import { createRoutingConfigRepo } from '../../admin-api/src/repositories/routingConfigs';
import { createApiKeyRepo } from '../../admin-api/src/repositories/apiKeys';
import { createPolicyRepo } from '../../admin-api/src/repositories/policies';
import { createModelPriceRepo } from '../../admin-api/src/repositories/modelPrices';
import { publishPendingOnce } from '../../admin-api/src/publisher';
import { createTestDb, truncateAll } from '../../admin-api/tests/helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('policies end-to-end', () => {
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

  it('publishes policies and prices and serves them via bootstrap', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const providers = createProviderRepo(pool);
    const routingConfigs = createRoutingConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);
    const policies = createPolicyRepo(pool);
    const modelPrices = createModelPriceRepo(pool);

    await providers.create(wsId, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const config = await routingConfigs.create(wsId, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    const { record: keyRecord, plaintextKey } = await apiKeys.create(wsId, {
      name: 'default',
      default_routing_config_id: config.id,
    });
    const policy = await policies.create(wsId, {
      name: 'usage',
      rules: [{ metric: 'cost_usd', window: 'month', limit_amount: 50 }],
    });
    await policies.bind(wsId, policy.id, {
      entityType: 'api_key',
      entityId: keyRecord.id,
    });
    await modelPrices.upsert(wsId, {
      provider: 'openai',
      model: 'gpt-4o',
      input_cost_per_million: 2.5,
      output_cost_per_million: 10,
    });
    await publishPendingOnce({ pool, store });

    const app = createConfigServiceApp({ pool, store, token: 'secret' });
    const res = await app.request('/internal/bootstrap', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-config-service-token': 'secret',
      },
      body: JSON.stringify({ apiKey: plaintextKey }),
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.artifacts.key.policies.rules[0]).toMatchObject({
      scope: 'key',
      metric: 'cost_usd',
      window: 'month',
      limit: 50,
    });
    expect(data.artifacts.prices.prices[0]).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o',
      inputCostPerMillion: 2.5,
      outputCostPerMillion: 10,
    });
  });
});
