import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('guardrail routes', () => {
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

  it('creates, validates, updates and deletes guardrails', async () => {
    if (!DB_URL) return;
    const bad = await app.request('/v1/admin/guardrails', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ slug: 'bad', name: 'Bad', checks: [] }),
    });
    expect(bad.status).toBe(400);

    const create = await app.request('/v1/admin/guardrails', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        slug: 'no-secrets',
        name: 'No secrets',
        checks: [
          {
            id: 'default.contains',
            parameters: { operator: 'any', words: ['secret'] },
          },
        ],
        actions: { deny: true, async: false },
      }),
    });
    expect(create.status).toBe(201);
    const created = ((await create.json()) as any).data;
    expect(created.slug).toBe('no-secrets');
    expect(created.checks.length).toBe(1);

    const update = await app.request(`/v1/admin/guardrails/${created.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ status: 'archived', actions: { deny: false } }),
    });
    expect(update.status).toBe(200);
    expect(((await update.json()) as any).data.status).toBe('archived');

    const list = await app.request('/v1/admin/guardrails', {
      headers: headers(),
    });
    expect(((await list.json()) as any).data.length).toBe(1);

    const del = await app.request(`/v1/admin/guardrails/${created.id}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(del.status).toBe(200);
  });
});
