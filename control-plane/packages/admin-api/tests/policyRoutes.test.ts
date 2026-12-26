import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('policy routes', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let wsId: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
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
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: wsId,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  const headers = () => ({
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  });

  it('creates, validates, updates and deletes flat policies; upserts prices', async () => {
    if (!DB_URL) return;
    const bad = await app.request('/v1/admin/policies', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        name: 'bad',
        kind: 'rate_limit',
        metric: 'requests',
        window: 'day',
        limit_amount: 1,
      }),
    });
    expect(bad.status).toBe(400);

    const create = await app.request('/v1/admin/policies', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        name: 'main',
        kind: 'rate_limit',
        metric: 'requests',
        window: 'minute',
        limit_amount: 60,
        conditions: [{ key: 'api_key', value: '*' }],
      }),
    });
    expect(create.status).toBe(201);
    const policy = ((await create.json()) as any).data;
    expect(policy.conditions).toEqual([{ key: 'api_key', value: '*' }]);
    expect(policy.status).toBe('active');

    const list = await app.request('/v1/admin/policies', {
      headers: headers(),
    });
    expect(((await list.json()) as any).data.length).toBe(1);

    const update = await app.request(`/v1/admin/policies/${policy.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ limit_amount: 120 }),
    });
    expect(update.status).toBe(200);
    expect(((await update.json()) as any).data.limit_amount).toBe(120);

    const invalidCombo = await app.request(`/v1/admin/policies/${policy.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ kind: 'usage_limit' }),
    });
    expect(invalidCombo.status).toBe(400);

    const del = await app.request(`/v1/admin/policies/${policy.id}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(del.status).toBe(200);

    const price = await app.request('/v1/admin/model-prices', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-4o',
        input_cost_per_million: 2.5,
        output_cost_per_million: 10,
      }),
    });
    expect(price.status).toBe(201);
  });
});
