import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('releases route', () => {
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
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: wsId,
      role: 'org_admin',
    });
    await client.query(
      'INSERT INTO release_manifests (workspace_id, release, manifest) VALUES ($1,1,$2), ($1,2,$3)',
      [
        wsId,
        {
          workspaceId: wsId,
          release: 1,
          routingConfigs: { a: 1 },
          keys: {},
          enforcements: null,
          prices: null,
        },
        {
          workspaceId: wsId,
          release: 2,
          routingConfigs: { a: 2, b: 2 },
          keys: { k: 2 },
          enforcements: 2,
          prices: 2,
        },
      ]
    );
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('lists releases with manifest summaries ordered desc', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/releases', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.map((d: any) => d.release)).toEqual([2, 1]);
    expect(data[0]).toMatchObject({
      routingConfigCount: 2,
      keyCount: 1,
      hasEnforcements: true,
      hasPrices: true,
    });
    expect(data[1]).toMatchObject({
      routingConfigCount: 1,
      keyCount: 0,
      hasEnforcements: false,
      hasPrices: false,
    });
  });

  it('requires auth', async () => {
    const res = await app.request('/v1/admin/releases');
    expect(res.status).toBe(401);
  });
});
