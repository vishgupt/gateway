import { Pool } from 'pg';
import { createPolicyRepo } from '../src/repositories/policies';
import { createModelPriceRepo } from '../src/repositories/modelPrices';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('policies and model price repositories', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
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

  it('creates, updates, binds policies and enqueues jobs', async () => {
    if (!DB_URL) return;
    const policies = createPolicyRepo(pool);
    const apiKeys = createApiKeyRepo(pool);
    const key = await apiKeys.create(wsId, { name: 'k1' });
    await pool.query('DELETE FROM publish_jobs');

    const created = await policies.create(wsId, {
      name: 'default',
      rules: [
        { metric: 'requests', window: 'minute', limit_amount: 10 },
        { metric: 'cost_usd', window: 'month', limit_amount: 100 },
      ],
    });
    expect(created.rules.length).toBe(2);

    await policies.bind(wsId, created.id, {
      entityType: 'api_key',
      entityId: key.record.id,
    });
    const apiKeyJobs = await pool.query(
      "SELECT * FROM publish_jobs WHERE entity_type = 'apikey' AND entity_id = $1",
      [key.record.id]
    );
    expect(apiKeyJobs.rows.length).toBe(1);

    await policies.bind(wsId, created.id, {
      entityType: 'workspace',
      entityId: wsId,
    });
    const enfJobs = await pool.query(
      "SELECT * FROM publish_jobs WHERE entity_type = 'enforcement'"
    );
    expect(enfJobs.rows.length).toBe(1);

    const updated = await policies.update(wsId, created.id, {
      rules: [{ metric: 'requests', window: 'minute', limit_amount: 5 }],
    });
    expect(updated?.rules.length).toBe(1);
    expect(updated?.rules[0].limit_amount).toBe(5);

    const bindings = await policies.listBindings(wsId, created.id);
    expect(bindings?.length).toBe(2);

    expect(
      await policies.unbind(wsId, created.id, {
        entityType: 'workspace',
        entityId: wsId,
      })
    ).toBe(true);
    expect(await policies.remove(wsId, created.id)).toBe(true);
  });

  it('rejects binding an api key from another workspace', async () => {
    if (!DB_URL) return;
    const policies = createPolicyRepo(pool);
    const created = await policies.create(wsId, {
      name: 'p2',
      rules: [{ metric: 'requests', window: 'minute', limit_amount: 5 }],
    });
    await expect(
      policies.bind(wsId, created.id, {
        entityType: 'api_key',
        entityId: '11111111-1111-1111-1111-111111111111',
      })
    ).rejects.toThrow('entity_not_in_workspace');
  });

  it('upserts, updates and deletes model prices', async () => {
    if (!DB_URL) return;
    const prices = createModelPriceRepo(pool);
    const p = await prices.upsert(wsId, {
      provider: 'openai',
      model: 'gpt-4o',
      input_cost_per_million: 2.5,
      output_cost_per_million: 10,
    });
    expect(p.input_cost_per_million).toBe(2.5);
    const updated = await prices.update(wsId, p.id, {
      input_cost_per_million: 3,
    });
    expect(updated?.input_cost_per_million).toBe(3);
    const list = await prices.list(wsId);
    expect(list.length).toBe(1);
    expect(await prices.remove(wsId, p.id)).toBe(true);
  });
});
