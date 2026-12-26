import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('routing configs draft CRUD', () => {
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
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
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

  it('creates, updates, lists and deletes draft routing configs', async () => {
    if (!DB_URL) return;
    const before = await pool.query(
      'SELECT draft_revision FROM workspaces WHERE id = $1',
      [wsId]
    );
    const create = await app.request('/v1/admin/routing-configs', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        slug: 'pc-main',
        config: { provider: '@openai-prod' },
      }),
    });
    expect(create.status).toBe(201);
    const created = ((await create.json()) as any).data;
    expect(created.config).toEqual({ provider: '@openai-prod' });

    const update = await app.request(
      `/v1/admin/routing-configs/${created.id}`,
      {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({
          config: { provider: '@openai-prod', cache: { mode: 'simple' } },
        }),
      }
    );
    expect(update.status).toBe(200);
    expect(((await update.json()) as any).data.config).toEqual({
      provider: '@openai-prod',
      cache: { mode: 'simple' },
    });

    const after = await pool.query(
      'SELECT draft_revision FROM workspaces WHERE id = $1',
      [wsId]
    );
    expect(Number(after.rows[0].draft_revision)).toBeGreaterThan(
      Number(before.rows[0].draft_revision)
    );

    const list = await app.request('/v1/admin/routing-configs', {
      headers: headers(),
    });
    expect(((await list.json()) as any).data.length).toBe(1);

    const del = await app.request(`/v1/admin/routing-configs/${created.id}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(del.status).toBe(200);
  });
});
