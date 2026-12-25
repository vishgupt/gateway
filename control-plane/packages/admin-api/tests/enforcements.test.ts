import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('enforcements routes', () => {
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

  it('gets and updates workspace enforcements, validating input', async () => {
    if (!DB_URL) return;
    const initial = await app.request('/v1/admin/enforcements', {
      headers: headers(),
    });
    expect(initial.status).toBe(200);
    expect(((await initial.json()) as any).data).toEqual({});

    const bad = await app.request('/v1/admin/enforcements', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify({ request_timeout_ms: -5 }),
    });
    expect(bad.status).toBe(400);

    const put = await app.request('/v1/admin/enforcements', {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify({
        gateway_lockout: true,
        request_timeout_ms: 5000,
        cache_ttl_ms: 1000,
        debug_log: true,
      }),
    });
    expect(put.status).toBe(200);
    const got = await app.request('/v1/admin/enforcements', {
      headers: headers(),
    });
    expect(((await got.json()) as any).data).toEqual({
      gateway_lockout: true,
      request_timeout_ms: 5000,
      cache_ttl_ms: 1000,
      debug_log: true,
    });
    const job = await pool.query(
      "SELECT * FROM publish_jobs WHERE entity_type = 'enforcement'"
    );
    expect(job.rows.length).toBe(1);
  });
});
