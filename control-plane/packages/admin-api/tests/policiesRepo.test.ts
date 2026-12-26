import { Pool } from 'pg';
import { createPolicyRepo } from '../src/repositories/policies';
import { createModelPriceRepo } from '../src/repositories/modelPrices';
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

  it('creates, updates and deletes flat policies and enqueues jobs', async () => {
    if (!DB_URL) return;
    const policies = createPolicyRepo(pool);
    await pool.query('DELETE FROM publish_jobs');

    const created = await policies.create(wsId, {
      name: 'default',
      kind: 'rate_limit',
      metric: 'requests',
      window: 'minute',
      limit_amount: 10,
      conditions: [],
    });
    expect(created.kind).toBe('rate_limit');
    expect(created.limit_amount).toBe(10);
    expect(created.conditions).toEqual([]);
    expect(created.status).toBe('active');

    const jobs = await pool.query(
      "SELECT * FROM publish_jobs WHERE entity_type = 'policy'"
    );
    expect(jobs.rows.length).toBe(1);

    const updated = await policies.update(wsId, created.id, {
      limit_amount: 5,
      status: 'archived',
      conditions: [{ key: 'api_key', value: [created.id] }],
    });
    expect(updated?.limit_amount).toBe(5);
    expect(updated?.status).toBe('archived');
    expect(updated?.conditions).toEqual([
      { key: 'api_key', value: [created.id] },
    ]);

    expect(await policies.remove(wsId, created.id)).toBe(true);
    expect(await policies.get(wsId, created.id)).toBeNull();
  });

  it('manages global model prices and fans out price publish jobs', async () => {
    if (!DB_URL) return;
    const prices = createModelPriceRepo(pool);
    const orgId = (
      await pool.query('SELECT org_id FROM workspaces WHERE id = $1', [wsId])
    ).rows[0].org_id;
    await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1, 'w2')",
      [orgId]
    );
    await pool.query('DELETE FROM publish_jobs');

    const p = await prices.upsert({
      provider: 'openai',
      model: 'gpt-4o',
      input_cost_per_million: 2.5,
      output_cost_per_million: 10,
    });
    expect(p.provider).toBe('openai');
    expect(p.input_cost_per_million).toBe(2.5);

    const jobs = await pool.query(
      "SELECT * FROM publish_jobs WHERE entity_type = 'price'"
    );
    expect(jobs.rows.length).toBe(2);

    const updated = await prices.update(p.id, {
      input_cost_per_million: 3,
    });
    expect(updated?.input_cost_per_million).toBe(3);
    const list = await prices.list();
    expect(list.length).toBe(1);
    expect(await prices.remove(p.id)).toBe(true);
  });
});
