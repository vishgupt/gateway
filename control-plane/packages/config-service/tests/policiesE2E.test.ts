import { Pool } from 'pg';
import {
  createDeploymentStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createConfigServiceApp } from '../src/app';
import { createProviderRepo } from '../../admin-api/src/repositories/providers';
import { createRoutingConfigRepo } from '../../admin-api/src/repositories/routingConfigs';
import { createApiKeyRepo } from '../../admin-api/src/repositories/apiKeys';
import { createPolicyRepo } from '../../admin-api/src/repositories/policies';
import { createModelPriceRepo } from '../../admin-api/src/repositories/modelPrices';
import { deployWorkspace } from '../../admin-api/src/deployments';
import { createTestDb, truncateAll } from '../../admin-api/tests/helpers/db';
import { setupTestSigningEnv } from '../../../../tests/helpers/signing';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('policies end-to-end', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    setupTestSigningEnv();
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
    const store = createDeploymentStore(createMemoryKeyValue());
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
    await policies.create(wsId, {
      name: 'usage',
      kind: 'usage_limit',
      metric: 'cost_usd',
      window: 'month',
      limit_amount: 50,
      conditions: [{ key: 'api_key', value: [keyRecord.id] }],
    });
    await modelPrices.upsert({
      provider: 'openai',
      model: 'gpt-4o',
      input_cost_per_million: 2.5,
      output_cost_per_million: 10,
    });
    expect((await deployWorkspace({ pool, store }, wsId)).ok).toBe(true);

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
    expect(
      data.deployment.bundle.keys[keyRecord.id].policies.rules[0]
    ).toMatchObject({
      scope: 'key',
      metric: 'cost_usd',
      window: 'month',
      limit: 50,
    });
    expect(data.deployment.bundle.prices[0]).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o',
      inputCostPerMillion: 2.5,
      outputCostPerMillion: 10,
    });
  });
});
