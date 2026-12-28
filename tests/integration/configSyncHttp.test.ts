import { Pool } from 'pg';
import { Hono } from 'hono';
import { createConfigResolver } from '../../src/middlewares/configResolver';
import { createConfigServiceApp } from '../../control-plane/packages/config-service/src/app';
import { createProviderRepo } from '../../control-plane/packages/admin-api/src/repositories/providers';
import { createRoutingConfigRepo } from '../../control-plane/packages/admin-api/src/repositories/routingConfigs';
import { createApiKeyRepo } from '../../control-plane/packages/admin-api/src/repositories/apiKeys';
import { deployWorkspace } from '../../control-plane/packages/admin-api/src/deployments';
import {
  createTestDb,
  truncateAll,
} from '../../control-plane/packages/admin-api/tests/helpers/db';
import { setupTestSigningEnv } from '../helpers/signing';
import { createMemorySharedConfigCache } from '../helpers/memorySharedConfigCache';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('config sync over HTTP', () => {
  let pool: Pool;
  let wsId: string;
  const originalFetch = (globalThis as any).fetch;

  beforeAll(async () => {
    if (!DB_URL) return;
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    setupTestSigningEnv();
    process.env.CONFIG_SERVICE_URL = 'http://cs.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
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
  });

  afterAll(async () => {
    (globalThis as any).fetch = originalFetch;
    if (pool) await pool.end();
  });

  it('polls deployments and serves updated compiled config through the real config service', async () => {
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
    const { plaintextKey } = await apiKeys.create(wsId, {
      name: 'default',
      default_routing_config_id: config.id,
    });
    expect((await deployWorkspace({ pool }, wsId)).ok).toBe(true);

    const configServiceApp = createConfigServiceApp({
      pool,
      token: 'tok',
    });

    (globalThis as any).fetch = async (input: any, init?: any) => {
      const url = new URL(String(input));
      if (url.origin === 'http://cs.local') {
        return configServiceApp.request(url.pathname + url.search, {
          method: init?.method,
          headers: init?.headers,
          body: init?.body,
        });
      }
      return originalFetch(input, init);
    };

    const shared = createMemorySharedConfigCache();
    const gatewayApp = new Hono();
    const resolver = createConfigResolver({
      pollIntervalMs: 0,
      sharedCache: shared,
    });
    gatewayApp.use('/v1/*', resolver);
    gatewayApp.post('/v1/test', (c) =>
      c.json({
        resolved: (c as any).get('resolvedConfig') ?? null,
        policy: (c as any).get('policyContext') ?? null,
      })
    );
    const ctx = { baseUrl: 'http://cs.local', token: 'tok' };
    await resolver.syncer.pollDue(ctx);

    const first = await gatewayApp.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': plaintextKey },
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as any;
    expect(firstBody.resolved).toEqual({ provider: 'openai', apiKey: 'sk-1' });
    expect(firstBody.policy.workspaceId).toBe(wsId);

    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    expect((await deployWorkspace({ pool }, wsId)).ok).toBe(true);
    await resolver.syncer.pollDue(ctx);

    const second = await gatewayApp.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': plaintextKey },
    });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as any;
    expect(secondBody.resolved).toEqual({ provider: 'openai', apiKey: 'sk-2' });
  });
});
