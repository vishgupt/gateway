import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('routing configs versioning', () => {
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
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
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

  it('creates v1 then increments version on config update', async () => {
    if (!DB_URL) return;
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
    expect(created.current_version_no).toBe(1);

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
    const updated = ((await update.json()) as any).data;
    expect(updated.current_version_no).toBe(2);

    const versions = await app.request(
      `/v1/admin/routing-configs/${created.id}/versions`,
      { headers: headers() }
    );
    const versionsBody = ((await versions.json()) as any).data;
    expect(versionsBody.map((v: any) => v.version_no)).toEqual([2, 1]);
  });

  it('activates any saved version and continues numbering from max', async () => {
    if (!DB_URL) return;
    const create = await app.request('/v1/admin/routing-configs', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        slug: 'pc-activate',
        config: { provider: '@openai-prod' },
      }),
    });
    expect(create.status).toBe(201);
    const created = ((await create.json()) as any).data;

    const update = await app.request(
      `/v1/admin/routing-configs/${created.id}`,
      {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({
          config: { strategy: { mode: 'fallback' }, targets: [] },
        }),
      }
    );
    expect(update.status).toBe(200);

    const versionsRes = await app.request(
      `/v1/admin/routing-configs/${created.id}/versions`,
      { headers: headers() }
    );
    const versions = ((await versionsRes.json()) as any).data;
    expect(versions.map((v: any) => v.version_no)).toEqual([2, 1]);
    const v1 = versions.find((v: any) => v.version_no === 1);

    const activate = await app.request(
      `/v1/admin/routing-configs/${created.id}/versions/${v1.id}/activate`,
      { method: 'POST', headers: headers() }
    );
    expect(activate.status).toBe(200);
    const activated = ((await activate.json()) as any).data;
    expect(activated.current_version_id).toBe(v1.id);
    expect(activated.current_version_no).toBe(1);
    expect(activated.config).toEqual({ provider: '@openai-prod' });

    const afterActivate = await app.request(
      `/v1/admin/routing-configs/${created.id}`,
      { headers: headers() }
    );
    expect(((await afterActivate.json()) as any).data.current_version_id).toBe(
      v1.id
    );

    const editAfter = await app.request(
      `/v1/admin/routing-configs/${created.id}`,
      {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({
          config: { provider: '@openai-prod', retry: { attempts: 2 } },
        }),
      }
    );
    expect(editAfter.status).toBe(200);
    expect(((await editAfter.json()) as any).data.current_version_no).toBe(3);

    const badVersion = await app.request(
      `/v1/admin/routing-configs/${created.id}/versions/11111111-1111-1111-1111-111111111111/activate`,
      { method: 'POST', headers: headers() }
    );
    expect(badVersion.status).toBe(404);
  });
});
