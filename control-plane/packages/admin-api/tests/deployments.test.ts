import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createAdminApp } from '../src/app';
import { deployWorkspace } from '../src/deployments';
import { createProviderRepo } from '../src/repositories/providers';
import { createRoutingConfigRepo } from '../src/repositories/routingConfigs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { signAdminToken } from '../src/auth';
import { hashApiKey } from '../src/repositories/apiKeys';
import { createTestDb, truncateAll } from './helpers/db';
import { setupTestSigningEnv } from '../../../../tests/helpers/signing';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('workspace deployments', () => {
  let pool: Pool;
  let store: ReturnType<typeof createArtifactStore>;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let wsId: string;
  let orgId: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    setupTestSigningEnv();
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    store = createArtifactStore(createMemoryKeyValue());
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    orgId = org.rows[0].id;
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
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
  const json = async (res: Response) => ((await res.json()) as any).data;

  it('deploys draft with guardrails, inline webhooks, resolved org/global values, and handles conflicts/failures', async () => {
    if (!DB_URL) return;

    expect(
      (
        await app.request('/v1/admin/providers', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            slug: '@openai-prod',
            provider_type: 'openai',
            credentials: { api_key: 'sk-1' },
          }),
        })
      ).status
    ).toBe(201);

    const guardrail = await json(
      await app.request('/v1/admin/guardrails', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          slug: 'no-secrets',
          name: 'No secrets',
          checks: [
            {
              id: 'default.contains',
              parameters: { operator: 'any', words: ['secret'] },
            },
          ],
          actions: {
            deny: true,
            async: false,
            on_fail: { feedback: { value: -1, weight: 1 } },
          },
        }),
      })
    );
    expect(guardrail.slug).toBe('no-secrets');

    const cfg = await json(
      await app.request('/v1/admin/routing-configs', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          slug: 'pc-main',
          config: {
            provider: '@openai-prod',
            input_guardrails: ['no-secrets'],
            before_request_hooks: [
              {
                id: 'audit',
                async: true,
                checks: [
                  {
                    id: 'default.webhook',
                    parameters: {
                      webhookURL: 'https://hooks.example.com/pre',
                      timeout: 1000,
                      failOnError: true,
                    },
                  },
                ],
              },
            ],
          },
        }),
      })
    );

    const key = await json(
      await app.request('/v1/admin/api-keys', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          name: 'app',
          default_routing_config_id: cfg.id,
        }),
      })
    );

    expect(
      (
        await app.request('/v1/admin/policies', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            name: 'ws rpm',
            kind: 'rate_limit',
            metric: 'requests',
            window: 'minute',
            limit_amount: 100,
            conditions: [],
          }),
        })
      ).status
    ).toBe(201);

    expect(
      (
        await app.request(`/v1/admin/organizations/${orgId}/gateway-settings`, {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify({
            gateway_lockout: false,
            debug_log: true,
            request_timeout_ms: 30000,
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await app.request('/v1/admin/gateway-settings/workspace', {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify({ cache_ttl_ms: 60000 }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await app.request('/v1/admin/model-prices', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            provider: 'openai',
            model: 'gpt-4o',
            input_cost_per_million: 2.5,
            output_cost_per_million: 10,
          }),
        })
      ).status
    ).toBe(201);

    const status1 = await json(
      await app.request('/v1/admin/deployments/status', {
        headers: headers(),
      })
    );
    expect(status1.active).toBeNull();
    expect(status1.pendingChanges).toBe(true);
    expect(status1.draftRevision).toBeGreaterThan(1);

    const deploy1 = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        expectedDraftRevision: status1.draftRevision,
        note: 'first',
      }),
    });
    expect(deploy1.status).toBe(201);
    const d1 = await json(deploy1);
    expect(d1.version).toBe(1);
    expect(d1.status).toBe('active');

    const manifest = await store.getManifest(wsId, 1);
    expect(manifest).not.toBeNull();
    expect(manifest?.signature.keyId).toBe('test-key');
    expect(manifest?.manifest.routingConfigs[cfg.id].version).toBe(1);
    expect(manifest?.manifest.keys[key.id].version).toBe(1);

    const rcfg = await store.getArtifact('rcfg', cfg.id, 1);
    expect(rcfg.config.provider).toBe('openai');
    expect(rcfg.config.input_guardrails).toBeUndefined();
    const guardrailHook = rcfg.config.beforeRequestHooks.find(
      (h: any) => h.id === 'no-secrets'
    );
    expect(guardrailHook).toMatchObject({
      type: 'guardrail',
      deny: true,
      async: false,
      checks: [
        {
          id: 'default.contains',
          parameters: { operator: 'any', words: ['secret'] },
        },
      ],
    });
    expect(guardrailHook.onFail).toEqual({
      feedback: { value: -1, weight: 1 },
    });
    const webhookHook = rcfg.config.beforeRequestHooks.find(
      (h: any) => h.id === 'audit'
    );
    expect(webhookHook.checks[0].id).toBe('default.webhook');
    expect(webhookHook.checks[0].parameters.webhookURL).toBe(
      'https://hooks.example.com/pre'
    );

    const keyArtifact = await store.getArtifact('key', key.id, 1);
    expect(keyArtifact.keyHash).toBe(hashApiKey(key.key));
    expect(manifest?.manifest.protocolVersion).toBe(1);
    expect(manifest?.manifest.routingConfigs[cfg.id].sha256).toHaveLength(64);
    const activeKeys = await pool.query(
      'SELECT * FROM active_api_keys WHERE workspace_id = $1',
      [wsId]
    );
    expect(activeKeys.rows.length).toBe(1);
    expect(activeKeys.rows[0].key_id).toBe(key.id);
    const activeConfigs = await pool.query(
      'SELECT * FROM active_routing_configs WHERE workspace_id = $1',
      [wsId]
    );
    expect(activeConfigs.rows.length).toBe(1);
    expect(keyArtifact.defaultRoutingConfigId).toBe(cfg.id);
    expect(keyArtifact.policies.rules[0]).toMatchObject({
      scope: 'workspace',
      metric: 'requests',
      limit: 100,
    });

    const gs = await store.getArtifact('gs', wsId, 1);
    expect(gs.gatewaySettings).toEqual({
      gateway_lockout: false,
      debug_log: true,
      request_timeout_ms: 30000,
      cache_ttl_ms: 60000,
    });

    const price = await store.getArtifact('price', wsId, 1);
    expect(price.prices[0]).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o',
      inputCostPerMillion: 2.5,
      outputCostPerMillion: 10,
    });

    const statusAfter1 = await json(
      await app.request('/v1/admin/deployments/status', {
        headers: headers(),
      })
    );
    expect(statusAfter1.active.version).toBe(1);
    expect(statusAfter1.pendingChanges).toBe(false);

    // Draft edit invalidates expected revision for a stale deploy.
    await app.request(`/v1/admin/routing-configs/${cfg.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ name: 'Primary' }),
    });
    const stale = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        expectedDraftRevision: statusAfter1.draftRevision,
      }),
    });
    expect(stale.status).toBe(409);

    const status2 = await json(
      await app.request('/v1/admin/deployments/status', {
        headers: headers(),
      })
    );
    expect(status2.pendingChanges).toBe(true);
    const deploy2 = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ expectedDraftRevision: status2.draftRevision }),
    });
    expect(deploy2.status).toBe(201);
    expect((await json(deploy2)).version).toBe(2);

    // Org/global changes are resolved on the next manual deploy.
    await app.request(`/v1/admin/organizations/${orgId}/gateway-settings`, {
      method: 'PUT',
      headers: headers(),
      body: JSON.stringify({ gateway_lockout: true, debug_log: true }),
    });
    await app.request('/v1/admin/model-prices', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-4o',
        input_cost_per_million: 3,
        output_cost_per_million: 12,
      }),
    });
    const status3 = await json(
      await app.request('/v1/admin/deployments/status', {
        headers: headers(),
      })
    );
    expect(status3.draftRevision).toBe(status2.draftRevision);
    expect(status3.pendingChanges).toBe(true);
    expect(status3.orgDraftRevision).toBeGreaterThan(status2.orgDraftRevision);
    expect(status3.globalDraftRevision).toBeGreaterThan(
      status2.globalDraftRevision
    );
    const deploy3 = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ expectedDraftRevision: status3.draftRevision }),
    });
    expect(deploy3.status).toBe(201);
    expect((await json(deploy3)).version).toBe(3);
    const gs3 = await store.getArtifact('gs', wsId, 3);
    expect(gs3.gatewaySettings).toMatchObject({
      gateway_lockout: true,
      debug_log: true,
      cache_ttl_ms: 60000,
    });
    const price3 = await store.getArtifact('price', wsId, 3);
    expect(price3.prices[0].inputCostPerMillion).toBe(3);

    // Invalid guardrail reference fails deployment and keeps v3 live.
    await app.request(`/v1/admin/routing-configs/${cfg.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({
        config: {
          provider: '@openai-prod',
          input_guardrails: ['missing-guardrail'],
        },
      }),
    });
    const status4 = await json(
      await app.request('/v1/admin/deployments/status', {
        headers: headers(),
      })
    );
    const failed = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ expectedDraftRevision: status4.draftRevision }),
    });
    expect(failed.status).toBe(422);
    expect(((await failed.json()) as any).error).toBe('deploy_failed');
    const statusAfterFail = await json(
      await app.request('/v1/admin/deployments/status', {
        headers: headers(),
      })
    );
    expect(statusAfterFail.active.version).toBe(3);
    const list = await json(
      await app.request('/v1/admin/deployments', { headers: headers() })
    );
    expect(list.map((d: any) => `${d.version}:${d.status}`)).toEqual([
      '4:failed',
      '3:active',
      '2:superseded',
      '1:superseded',
    ]);
  });
  it('rejects a stale activation when a newer deployment is requested', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('concurrent-org') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'concurrent-ws') RETURNING id",
      [org.rows[0].id]
    );
    const workspaceId = ws.rows[0].id;
    const providers = createProviderRepo(pool);
    const routingConfigs = createRoutingConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);
    await providers.create(workspaceId, {
      slug: '@openai',
      provider_type: 'openai',
      credentials: { api_key: 'sk-concurrent' },
    });
    const cfg = await routingConfigs.create(workspaceId, {
      slug: 'cfg',
      config: { provider: '@openai' },
    });
    await apiKeys.create(workspaceId, {
      name: 'key',
      default_routing_config_id: cfg.id,
    });

    const baseStore = createArtifactStore(createMemoryKeyValue());
    let releaseFirstManifest: () => void = () => {};
    const firstManifestGate = new Promise<void>((resolve) => {
      releaseFirstManifest = resolve;
    });
    let signalFirstManifest: () => void = () => {};
    const firstManifestStarted = new Promise<void>((resolve) => {
      signalFirstManifest = resolve;
    });
    const slowStore = {
      ...baseStore,
      async putManifest(workspaceId: string, version: number, manifest: any) {
        if (version === 1) {
          signalFirstManifest();
          await firstManifestGate;
        }
        return baseStore.putManifest(workspaceId, version, manifest);
      },
    };

    const firstDeploy = deployWorkspace(
      { pool, store: slowStore },
      workspaceId
    );
    await firstManifestStarted;
    const second = await deployWorkspace(
      { pool, store: baseStore },
      workspaceId
    );
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.deployment.version).toBe(2);

    releaseFirstManifest();
    const first = await firstDeploy;
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.status).toBe(409);
      expect(first.error).toBe('deployment_superseded');
    }

    const active = await pool.query(
      `SELECT d.version
       FROM workspaces w
       JOIN workspace_deployments d ON d.id = w.active_deployment_id
       WHERE w.id = $1`,
      [workspaceId]
    );
    expect(Number(active.rows[0].version)).toBe(2);
    const activeCount = await pool.query(
      `SELECT COUNT(*)::int AS c FROM workspace_deployments
       WHERE workspace_id = $1 AND status = 'active'`,
      [workspaceId]
    );
    expect(activeCount.rows[0].c).toBe(1);
    const firstStatus = await pool.query(
      `SELECT status FROM workspace_deployments
       WHERE workspace_id = $1 AND version = 1`,
      [workspaceId]
    );
    expect(firstStatus.rows[0].status).toBe('superseded');
  });
});
