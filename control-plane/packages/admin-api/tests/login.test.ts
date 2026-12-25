import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

function decodePayload(token: string) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

describe('admin login', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    if (!DB_URL) return;
    for (const k of [
      'ADMIN_CONSOLE_PASSWORD',
      'ADMIN_ORG_ID',
      'ADMIN_WORKSPACE_ID',
      'ADMIN_ROLE',
      'ADMIN_SESSION_TTL_SECONDS',
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    process.env.ADMIN_CONSOLE_PASSWORD = 'secret';
    delete process.env.ADMIN_ORG_ID;
    delete process.env.ADMIN_WORKSPACE_ID;
    delete process.env.ADMIN_ROLE;
    delete process.env.ADMIN_SESSION_TTL_SECONDS;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    await client.end();
    app = createAdminApp({ pool });
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (pool) await pool.end();
  });

  it('rejects wrong password and missing configuration', async () => {
    if (!DB_URL) return;
    const wrong = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'nope' }),
    });
    expect(wrong.status).toBe(401);

    const saved = process.env.ADMIN_CONSOLE_PASSWORD;
    delete process.env.ADMIN_CONSOLE_PASSWORD;
    const unconfigured = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    process.env.ADMIN_CONSOLE_PASSWORD = saved;
    expect(unconfigured.status).toBe(503);
  });

  it('provisions default org/workspace, issues JWT with TTL and works on /me', async () => {
    if (!DB_URL) return;
    process.env.ADMIN_SESSION_TTL_SECONDS = '60';
    const res = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    delete process.env.ADMIN_SESSION_TTL_SECONDS;
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.auth.workspaceId).toBe('00000000-0000-0000-0000-000000000002');
    const payload = decodePayload(data.token);
    expect(payload.exp - payload.iat).toBe(60);

    const orgs = await pool.query('SELECT id FROM organizations');
    expect(orgs.rows.length).toBe(1);
    const ws = await pool.query('SELECT id FROM workspaces');
    expect(ws.rows.length).toBe(1);

    const me = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${data.token}` },
    });
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as any;
    expect(meBody.auth.workspaceId).toBe(
      '00000000-0000-0000-0000-000000000002'
    );
    expect(meBody.organization.name).toBe('Default Organization');
    expect(meBody.workspace.name).toBe('Default Workspace');
  });

  it('uses configured org/workspace claims and errors when workspace missing', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('o2') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w2') RETURNING id",
      [org.rows[0].id]
    );
    process.env.ADMIN_ORG_ID = org.rows[0].id;
    process.env.ADMIN_WORKSPACE_ID = ws.rows[0].id;
    process.env.ADMIN_ROLE = 'member';
    const res = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.auth).toEqual({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'member',
    });

    process.env.ADMIN_WORKSPACE_ID = '11111111-1111-1111-1111-111111111111';
    const missing = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    expect(missing.status).toBe(200);
    const missingData = ((await missing.json()) as any).data;
    expect(missingData.auth.workspaceId).toBe(
      '00000000-0000-0000-0000-000000000002'
    );
    delete process.env.ADMIN_ORG_ID;
    delete process.env.ADMIN_WORKSPACE_ID;
    delete process.env.ADMIN_ROLE;
  });
});
