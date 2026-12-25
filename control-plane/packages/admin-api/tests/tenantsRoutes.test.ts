import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('organizations and workspaces routes', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;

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
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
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

  it('CRUDs organizations and workspaces with validation', async () => {
    if (!DB_URL) return;
    const bad = await app.request('/v1/admin/organizations', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: '  ' }),
    });
    expect(bad.status).toBe(400);

    const createOrg = await app.request('/v1/admin/organizations', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: 'Acme', initialWorkspaceName: 'Prod' }),
    });
    expect(createOrg.status).toBe(201);
    const created = ((await createOrg.json()) as any).data;
    const orgId = created.organization.id;
    expect(created.workspace.organizationId).toBe(orgId);

    const orgs = await app.request('/v1/admin/organizations', {
      headers: headers(),
    });
    const orgList = ((await orgs.json()) as any).data;
    expect(orgList.find((o: any) => o.id === orgId).workspaceCount).toBe(1);

    const createWs = await app.request('/v1/admin/workspaces', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ orgId, name: 'Staging' }),
    });
    expect(createWs.status).toBe(201);
    const ws = ((await createWs.json()) as any).data;
    expect(ws.organizationName).toBe('Acme');

    const missingOrg = await app.request('/v1/admin/workspaces', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        orgId: '11111111-1111-1111-1111-111111111111',
        name: 'X',
      }),
    });
    expect(missingOrg.status).toBe(404);

    const filtered = await app.request(`/v1/admin/workspaces?orgId=${orgId}`, {
      headers: headers(),
    });
    expect(((await filtered.json()) as any).data.length).toBe(2);

    const rename = await app.request(`/v1/admin/workspaces/${ws.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ name: 'Staging-2' }),
    });
    expect(((await rename.json()) as any).data.name).toBe('Staging-2');

    const delWs = await app.request(`/v1/admin/workspaces/${ws.id}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(delWs.status).toBe(200);

    const delOrg = await app.request(`/v1/admin/organizations/${orgId}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(delOrg.status).toBe(200);
  });
});
