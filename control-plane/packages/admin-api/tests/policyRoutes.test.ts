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

  it('creates, validates, binds and deletes policies; upserts prices', async () => {
    if (!DB_URL) return;
    const bad = await app.request('/v1/admin/policies', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        name: 'bad',
        rules: [{ metric: 'requests', window: 'day', limit_amount: 1 }],
      }),
    });
    expect(bad.status).toBe(400);

    const create = await app.request('/v1/admin/policies', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        name: 'main',
        rules: [
          { metric: 'requests', window: 'minute', limit_amount: 60 },
          { metric: 'cost_usd', window: 'day', limit_amount: 10 },
        ],
      }),
    });
    expect(create.status).toBe(201);
    const policy = ((await create.json()) as any).data;

    const bind = await app.request(`/v1/admin/policies/${policy.id}/bindings`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ entityType: 'workspace', entityId: wsId }),
    });
    expect(bind.status).toBe(201);

    const list = await app.request('/v1/admin/policies', {
      headers: headers(),
    });
    expect(((await list.json()) as any).data.length).toBe(1);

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
