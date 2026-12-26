import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { publishPendingOnce, publishRollback } from '../src/publisher';
import { createProviderRepo } from '../src/repositories/providers';
import { createRoutingConfigRepo } from '../src/repositories/routingConfigs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('publisher hardening', () => {
  let pool: Pool;
  let wsId: string;

  async function resetWorkspace() {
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
  }

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
  });

  beforeEach(async () => {
    delete process.env.RELEASE_RETENTION;
    if (!DB_URL) return;
    await resetWorkspace();
  });

  afterAll(async () => {
    delete process.env.RELEASE_RETENTION;
    if (pool) await pool.end();
  });

  async function seedProviderConfigKey() {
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
    const key = await apiKeys.create(wsId, {
      name: 'default',
      default_routing_config_id: config.id,
    });
    return { providers, routingConfigs, apiKeys, provider, config, key };
  }

  it('prunes releases beyond RELEASE_RETENTION and keeps retained artifacts', async () => {
    if (!DB_URL) return;
    process.env.RELEASE_RETENTION = '2';
    const store = createArtifactStore(createMemoryKeyValue());
    const { providers, provider, config, key } = await seedProviderConfigKey();

    await publishPendingOnce({ pool, store }); // release 1
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    await publishPendingOnce({ pool, store }); // release 2
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-3' },
    });
    await publishPendingOnce({ pool, store }); // release 3
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-4' },
    });
    await publishPendingOnce({ pool, store }); // release 4

    expect(await store.getRelease(wsId)).toBe(4);
    const manifests = await pool.query(
      'SELECT release FROM release_manifests WHERE workspace_id = $1 ORDER BY release',
      [wsId]
    );
    expect(manifests.rows.map((r) => Number(r.release))).toEqual([3, 4]);

    expect(await store.getManifest(wsId, 1)).toBeNull();
    expect(await store.getManifest(wsId, 2)).toBeNull();
    expect(await store.getManifest(wsId, 3)).not.toBeNull();
    expect(await store.getManifest(wsId, 4)).not.toBeNull();

    expect(await store.getArtifact('rcfg', config.id, 1)).toBeNull();
    expect(await store.getArtifact('rcfg', config.id, 2)).toBeNull();
    expect(await store.getArtifact('rcfg', config.id, 3)).not.toBeNull();
    const cfg4 = await store.getArtifact('rcfg', config.id, 4);
    expect(cfg4.config.apiKey).toBe('sk-4');

    // The key artifact is referenced by retained manifests, so it survives.
    expect(await store.getArtifact('key', key.record.id, 1)).not.toBeNull();
  });

  it('rolls back to a retained release by creating a new release', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const { providers, provider, config } = await seedProviderConfigKey();
    await publishPendingOnce({ pool, store }); // release 1 (sk-1)
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    await publishPendingOnce({ pool, store }); // release 2 (sk-2)

    const result = await publishRollback({ pool, store }, wsId, 1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.release).toBe(3);
      expect(result.manifest.routingConfigs[config.id]).toBe(1);
    }
    const ws = await pool.query(
      'SELECT release FROM workspaces WHERE id = $1',
      [wsId]
    );
    expect(Number(ws.rows[0].release)).toBe(3);
    expect(await store.getManifest(wsId, 3)).not.toBeNull();
    const cfg1 = await store.getArtifact('rcfg', config.id, 1);
    expect(cfg1.config.apiKey).toBe('sk-1');

    const missing = await publishRollback({ pool, store }, wsId, 99);
    expect(missing).toEqual({ ok: false, error: 'release_not_found' });
  });
});
