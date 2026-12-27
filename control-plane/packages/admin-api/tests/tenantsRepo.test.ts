import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createOrganizationRepo } from '../src/repositories/organizations';
import { createWorkspaceRepo } from '../src/repositories/workspaces';
import { createProviderRepo } from '../src/repositories/providers';
import { createRoutingConfigRepo } from '../src/repositories/routingConfigs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { deployWorkspace } from '../src/deployments';
import { createTestDb, truncateAll } from './helpers/db';
import { setupTestSigningEnv } from '../../../../tests/helpers/signing';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('tenant repositories', () => {
  let pool: Pool;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    setupTestSigningEnv();
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('creates orgs/workspaces, renames, deploys, and cascades deletes with cleanup', async () => {
    if (!DB_URL) return;
    const orgs = createOrganizationRepo(pool);
    const workspaces = createWorkspaceRepo(pool);
    const store = createArtifactStore(createMemoryKeyValue());

    await pool.query('TRUNCATE organizations RESTART IDENTITY CASCADE');
    const created = await orgs.create({
      name: 'Acme',
      initialWorkspaceName: 'Prod',
    });
    expect(created.organization.workspaceCount).toBe(1);
    expect(created.workspace?.organizationName).toBe('Acme');

    const org = created.organization;
    const ws = created.workspace!;
    const renamed = await orgs.update(org.id, { name: 'Acme Inc' });
    expect(renamed?.name).toBe('Acme Inc');

    const ws2 = await workspaces.create(org.id, 'Staging');
    expect(ws2?.organizationName).toBe('Acme Inc');
    expect(
      await workspaces.create('11111111-1111-1111-1111-111111111111', 'X')
    ).toBeNull();

    const listAll = await workspaces.list();
    expect(listAll.length).toBe(2);
    const listOrg = await workspaces.list(org.id);
    expect(listOrg.length).toBe(2);
    expect((await workspaces.update(ws2!.id, 'Staging-2'))?.name).toBe(
      'Staging-2'
    );

    const providers = createProviderRepo(pool);
    const routingConfigs = createRoutingConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);
    await providers.create(ws.id, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const cfg = await routingConfigs.create(ws.id, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    await apiKeys.create(ws.id, {
      name: 'default',
      default_routing_config_id: cfg.id,
    });
    const deployed = await deployWorkspace({ pool, store }, ws.id);
    expect(deployed.ok).toBe(true);
    expect(await store.getManifest(ws.id, 1)).not.toBeNull();
    expect(await store.getDeploymentVersion(ws.id)).toBe(1);

    expect(await workspaces.remove(ws.id, store)).toBe(true);
    expect(await store.getManifest(ws.id, 1)).toBeNull();
    expect(await store.getDeploymentVersion(ws.id)).toBeNull();
    expect(await store.getArtifact('rcfg', cfg.id, 1)).toBeNull();
    expect(await workspaces.get(ws.id)).toBeNull();

    expect(await orgs.remove(org.id, store)).toBe(true);
    expect(await orgs.list()).toEqual([]);
    expect(await workspaces.list()).toEqual([]);
  });
});
