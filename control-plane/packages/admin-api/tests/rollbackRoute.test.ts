import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { publishPendingOnce } from '../src/publisher';
import { createProviderRepo } from '../src/repositories/providers';
import { createRoutingConfigRepo } from '../src/repositories/routingConfigs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('rollback route', () => {
  let pool: Pool;
  let store: ReturnType<typeof createArtifactStore>;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let wsId: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    store = createArtifactStore(createMemoryKeyValue());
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
    app = createAdminApp({ pool, store });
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

  it('rolls back, validates input and handles missing releases', async () => {
    if (!DB_URL) return;
    const providers = createProviderRepo(pool);
    const routingConfigs = createRoutingConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);
    const provider = await providers.create(wsId, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const config = await routingConfigs.create(wsId, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    await apiKeys.create(wsId, {
      name: 'default',
      default_routing_config_id: config.id,
    });
    await publishPendingOnce({ pool, store });
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    await publishPendingOnce({ pool, store });

    const bad = await app.request('/v1/admin/rollback', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ release: 'one' }),
    });
    expect(bad.status).toBe(400);

    const ok = await app.request('/v1/admin/rollback', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ release: 1 }),
    });
    expect(ok.status).toBe(200);
    const body = ((await ok.json()) as any).data;
    expect(body.release).toBe(3);
    expect(body.manifest.routingConfigs[config.id]).toBe(1);

    const missing = await app.request('/v1/admin/rollback', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ release: 99 }),
    });
    expect(missing.status).toBe(404);
  });
});
