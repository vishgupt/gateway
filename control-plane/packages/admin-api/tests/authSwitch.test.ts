import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('auth switch', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let org1Id: string;
  let ws1Id: string;
  let org2Id: string;
  let ws2Id: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org1 = await client.query(
      "INSERT INTO organizations (name) VALUES ('Org One') RETURNING id"
    );
    const ws1 = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'WS One') RETURNING id",
      [org1.rows[0].id]
    );
    const org2 = await client.query(
      "INSERT INTO organizations (name) VALUES ('Org Two') RETURNING id"
    );
    const ws2 = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'WS Two') RETURNING id",
      [org2.rows[0].id]
    );
    org1Id = org1.rows[0].id;
    ws1Id = ws1.rows[0].id;
    org2Id = org2.rows[0].id;
    ws2Id = ws2.rows[0].id;
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org1Id,
      workspaceId: ws1Id,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('re-mints token scoped to another workspace and exposes names on /me', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/auth/switch', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ workspaceId: ws2Id }),
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.auth).toEqual({
      orgId: org2Id,
      workspaceId: ws2Id,
      role: 'org_admin',
    });
    expect(data.organization).toEqual({ id: org2Id, name: 'Org Two' });
    expect(data.workspace).toEqual({ id: ws2Id, name: 'WS Two' });

    const me = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${data.token}` },
    });
    const meBody = (await me.json()) as any;
    expect(meBody.auth.workspaceId).toBe(ws2Id);
    expect(meBody.organization.name).toBe('Org Two');
    expect(meBody.workspace.name).toBe('WS Two');
  });

  it('validates input and missing workspace', async () => {
    if (!DB_URL) return;
    const headers = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    };
    const bad = await app.request('/v1/admin/auth/switch', {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId: 'nope' }),
    });
    expect(bad.status).toBe(400);
    const missing = await app.request('/v1/admin/auth/switch', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: '11111111-1111-1111-1111-111111111111',
      }),
    });
    expect(missing.status).toBe(404);
  });
});
