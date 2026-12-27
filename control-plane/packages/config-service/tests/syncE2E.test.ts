import { Pool } from 'pg';
import {
  createDeploymentStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createConfigServiceApp } from '../src/app';
import { createProviderRepo } from '../../admin-api/src/repositories/providers';
import { createRoutingConfigRepo } from '../../admin-api/src/repositories/routingConfigs';
import { createApiKeyRepo } from '../../admin-api/src/repositories/apiKeys';
import { deployWorkspace } from '../../admin-api/src/deployments';
import { createTestDb, truncateAll } from '../../admin-api/tests/helpers/db';
import { setupTestSigningEnv } from '../../../../tests/helpers/signing';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('config sync end-to-end', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    setupTestSigningEnv();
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
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('publishes, bootstraps, and reflects provider credential change via deployments', async () => {
    if (!DB_URL) return;
    const store = createDeploymentStore(createMemoryKeyValue());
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
    expect((await deployWorkspace({ pool, store }, wsId)).ok).toBe(true);

    const app = createConfigServiceApp({ pool, store, token: 'secret' });
    const authHeaders = {
      'content-type': 'application/json',
      'x-config-service-token': 'secret',
    };

    const boot = await app.request('/internal/bootstrap', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ apiKey: plaintextKey }),
    });
    expect(boot.status).toBe(200);
    const bootData = ((await boot.json()) as any).data;
    expect(bootData.version).toBe(1);
    expect(
      bootData.deployment.bundle.routingConfigs[config.id].config.apiKey
    ).toBe('sk-1');

    // Provider credential rotation -> new deployment + new config artifact.
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    expect((await deployWorkspace({ pool, store }, wsId)).ok).toBe(true);

    const rel = await app.request('/internal/deployments', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ workspaceIds: [wsId] }),
    });
    const relData = ((await rel.json()) as any).data;
    expect(relData[wsId]).toBe(2);

    const deploymentRes = await app.request(`/internal/deployments/${wsId}/2`, {
      headers: authHeaders,
    });
    const deployment = ((await deploymentRes.json()) as any).data;
    expect(deployment.signature.keyId).toBe('test-key');
    expect(deployment.manifest.version).toBe(2);
    expect(deployment.manifest.protocolVersion).toBe(2);
    expect(deployment.bundle.routingConfigs[config.id].config.apiKey).toBe(
      'sk-2'
    );
  });
});
