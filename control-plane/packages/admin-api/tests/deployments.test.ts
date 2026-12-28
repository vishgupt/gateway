import { Pool } from 'pg';
import {
  createDeploymentStore,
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
  let store: ReturnType<typeof createDeploymentStore>;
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
    store = createDeploymentStore(createMemoryKeyValue());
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
    expect(d1.status).toBe('created');
    expect(d1.isActive).toBe(true);

    const deployment = await store.getDeployment(wsId, 1);
    expect(deployment).not.toBeNull();
    expect(deployment?.signature.keyId).toBe('test-key');
    expect(deployment?.manifest.protocolVersion).toBe(2);
    expect(deployment?.manifest.bundleSha256).toHaveLength(64);
    expect(deployment?.bundle.workspaceId).toBe(wsId);

    const rcfgEntry = deployment!.bundle.routingConfigs[cfg.id];
    expect(rcfgEntry.config.provider).toBe('openai');
    expect(rcfgEntry.config.input_guardrails).toBeUndefined();
    const guardrailHook = rcfgEntry.config.beforeRequestHooks.find(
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
    const webhookHook = rcfgEntry.config.beforeRequestHooks.find(
      (h: any) => h.id === 'audit'
    );
    expect(webhookHook.checks[0].id).toBe('default.webhook');
    expect(webhookHook.checks[0].parameters.webhookURL).toBe(
      'https://hooks.example.com/pre'
    );

    const keyArtifact = deployment!.bundle.keys[key.id];
    expect(keyArtifact.keyHash).toBe(hashApiKey(key.key));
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

    const gs = deployment!.bundle.gatewaySettings;
    expect(gs.gatewaySettings).toEqual({
      gateway_lockout: false,
      debug_log: true,
      request_timeout_ms: 30000,
      cache_ttl_ms: 60000,
    });

    const price = deployment!.bundle.prices;
    expect(price[0]).toMatchObject({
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
    const deployment3 = await store.getDeployment(wsId, 3);
    expect(deployment3!.bundle.gatewaySettings.gatewaySettings).toMatchObject({
      gateway_lockout: true,
      debug_log: true,
      cache_ttl_ms: 60000,
    });
    expect(deployment3!.bundle.prices[0].inputCostPerMillion).toBe(3);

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
      '3:created',
      '2:created',
      '1:created',
    ]);
    expect(list.find((d: any) => d.version === 3)?.isActive).toBe(true);
    expect(list.find((d: any) => d.version === 2)?.isActive).toBe(false);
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

    const baseStore = createDeploymentStore(createMemoryKeyValue());
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalFirst: () => void = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    let firstConnects = 0;
    const gatedPool: any = {
      query: (...args: any[]) => (pool as any).query(...args),
      connect: async () => {
        const client = await pool.connect();
        firstConnects += 1;
        if (firstConnects === 2) {
          signalFirst();
          await firstGate;
        }
        return client;
      },
    };
    const firstDeploy = deployWorkspace(
      { pool: gatedPool, store: baseStore },
      workspaceId
    );
    await firstStarted;
    const second = await deployWorkspace(
      { pool, store: baseStore },
      workspaceId
    );
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.deployment.version).toBe(2);

    releaseFirst();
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
    const pendingCount = await pool.query(
      `SELECT COUNT(*)::int AS c FROM workspace_deployments
       WHERE workspace_id = $1 AND status = 'pending'`,
      [workspaceId]
    );
    expect(pendingCount.rows[0].c).toBe(0);
    const firstStatus = await pool.query(
      `SELECT status, error FROM workspace_deployments
       WHERE workspace_id = $1 AND version = 1`,
      [workspaceId]
    );
    expect(firstStatus.rows[0].status).toBe('failed');
    expect(firstStatus.rows[0].error).toBe('superseded_by_newer_deployment');
  });
  it('replays idempotent deploy requests without creating duplicate versions', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('idem-org') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'idem-ws') RETURNING id",
      [org.rows[0].id]
    );
    const workspaceId = ws.rows[0].id;
    await createProviderRepo(pool).create(workspaceId, {
      slug: '@openai',
      provider_type: 'openai',
      credentials: { api_key: 'sk-idem' },
    });
    const cfg = await createRoutingConfigRepo(pool).create(workspaceId, {
      slug: 'cfg',
      config: { provider: '@openai' },
    });
    await createApiKeyRepo(pool).create(workspaceId, {
      name: 'key',
      default_routing_config_id: cfg.id,
    });
    const idemToken = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId,
      role: 'org_admin',
    });
    const reqHeaders = {
      authorization: `Bearer ${idemToken}`,
      'content-type': 'application/json',
      'idempotency-key': 'deploy-attempt-1',
    };
    const body = JSON.stringify({ note: 'same request' });
    const first = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: reqHeaders,
      body,
    });
    expect(first.status).toBe(201);
    const firstData = ((await first.json()) as any).data;
    expect(firstData.version).toBe(1);

    const replay = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: reqHeaders,
      body,
    });
    expect(replay.status).toBe(200);
    const replayData = ((await replay.json()) as any).data;
    expect(replayData.id).toBe(firstData.id);
    expect(replayData.version).toBe(1);

    const conflict = await app.request('/v1/admin/deployments', {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({ note: 'different request' }),
    });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as any).error).toBe(
      'idempotency_key_conflict'
    );

    const rows = await pool.query(
      'SELECT id, version FROM workspace_deployments WHERE workspace_id = $1',
      [workspaceId]
    );
    expect(rows.rows).toHaveLength(1);
    expect(Number(rows.rows[0].version)).toBe(1);
  });

  it('returns the same pending deployment for concurrent retries with the same key', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('idem-concurrent-org') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'idem-concurrent-ws') RETURNING id",
      [org.rows[0].id]
    );
    const workspaceId = ws.rows[0].id;
    await createProviderRepo(pool).create(workspaceId, {
      slug: '@openai',
      provider_type: 'openai',
      credentials: { api_key: 'sk-idem-2' },
    });
    const cfg = await createRoutingConfigRepo(pool).create(workspaceId, {
      slug: 'cfg',
      config: { provider: '@openai' },
    });
    await createApiKeyRepo(pool).create(workspaceId, {
      name: 'key',
      default_routing_config_id: cfg.id,
    });

    const baseStore = createDeploymentStore(createMemoryKeyValue());
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalFirst: () => void = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    let firstConnects = 0;
    const gatedPool: any = {
      query: (...args: any[]) => (pool as any).query(...args),
      connect: async () => {
        const client = await pool.connect();
        firstConnects += 1;
        if (firstConnects === 2) {
          signalFirst();
          await firstGate;
        }
        return client;
      },
    };
    const input = { idempotencyKey: 'same-key', note: 'concurrent' };
    const firstDeploy = deployWorkspace(
      { pool: gatedPool, store: baseStore },
      workspaceId,
      input
    );
    await firstStarted;
    const replayPending = await deployWorkspace(
      { pool, store: baseStore },
      workspaceId,
      input
    );
    expect(replayPending.ok).toBe(true);
    if (replayPending.ok) {
      expect(replayPending.replayed).toBe(true);
      expect(replayPending.inProgress).toBe(true);
      expect(replayPending.deployment.version).toBe(1);
    }
    expect(await baseStore.getDeployment(workspaceId, 1)).toBeNull();
    releaseFirst();
    const first = await firstDeploy;
    expect(first.ok).toBe(true);
    const replayFinal = await deployWorkspace(
      { pool, store: baseStore },
      workspaceId,
      input
    );
    expect(replayFinal.ok).toBe(true);
    if (replayFinal.ok) {
      expect(replayFinal.replayed).toBe(true);
      expect(replayFinal.inProgress).toBeUndefined();
      expect(replayFinal.deployment.version).toBe(1);
    }
    const rows = await pool.query(
      'SELECT id FROM workspace_deployments WHERE workspace_id = $1',
      [workspaceId]
    );
    expect(rows.rows).toHaveLength(1);
  });
  it('reconciles success when activation commit acknowledgement is lost', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('ambiguous-org') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ambiguous-ws') RETURNING id",
      [org.rows[0].id]
    );
    const workspaceId = ws.rows[0].id;
    await createProviderRepo(pool).create(workspaceId, {
      slug: '@openai',
      provider_type: 'openai',
      credentials: { api_key: 'sk-ambiguous' },
    });
    const cfg = await createRoutingConfigRepo(pool).create(workspaceId, {
      slug: 'cfg',
      config: { provider: '@openai' },
    });
    await createApiKeyRepo(pool).create(workspaceId, {
      name: 'key',
      default_routing_config_id: cfg.id,
    });

    let connects = 0;
    const flakyPool: any = {
      query: (...args: any[]) => (pool as any).query(...args),
      connect: async () => {
        const client = await pool.connect();
        const index = ++connects;
        if (index === 2) {
          return {
            query: async (sql: string, params?: any[]) => {
              const res = await client.query(sql, params);
              if (String(sql).trim().toUpperCase() === 'COMMIT') {
                throw new Error('connection lost after commit');
              }
              return res;
            },
            release: () => client.release(),
          };
        }
        return client;
      },
    };
    const baseStore = createDeploymentStore(createMemoryKeyValue());
    const result = await deployWorkspace(
      { pool: flakyPool, store: baseStore },
      workspaceId,
      { idempotencyKey: 'ambiguous-key' }
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.deployment.version).toBe(1);
      expect(result.deployment.status).toBe('created');
      expect(result.deployment.isActive).toBe(true);
    }

    const row = await pool.query(
      `SELECT d.id, d.version, d.status, d.error, d.activated_at,
              w.active_deployment_id
       FROM workspace_deployments d
       JOIN workspaces w ON w.id = d.workspace_id
       WHERE d.workspace_id = $1`,
      [workspaceId]
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0].status).toBe('created');
    expect(row.rows[0].error).toBeNull();
    expect(row.rows[0].activated_at).not.toBeNull();
    expect(row.rows[0].active_deployment_id).toBe(row.rows[0].id);
    expect(await baseStore.getDeploymentVersion(workspaceId)).toBe(1);

    const replay = await deployWorkspace(
      { pool, store: baseStore },
      workspaceId,
      { idempotencyKey: 'ambiguous-key' }
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.deployment.version).toBe(1);
  });
  it('force-fails a stuck pending deployment and unblocks future deploys', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('force-fail-org') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'force-fail-ws') RETURNING id",
      [org.rows[0].id]
    );
    const workspaceId = ws.rows[0].id;
    await createProviderRepo(pool).create(workspaceId, {
      slug: '@openai',
      provider_type: 'openai',
      credentials: { api_key: 'sk-force' },
    });
    const cfg = await createRoutingConfigRepo(pool).create(workspaceId, {
      slug: 'cfg',
      config: { provider: '@openai' },
    });
    await createApiKeyRepo(pool).create(workspaceId, {
      name: 'key',
      default_routing_config_id: cfg.id,
    });
    const idemToken = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId,
      role: 'org_admin',
    });
    const baseStore = createDeploymentStore(createMemoryKeyValue());
    let releaseFirst: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalFirst: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    let connects = 0;
    const gatedPool: any = {
      query: (...args: any[]) => (pool as any).query(...args),
      connect: async () => {
        const client = await pool.connect();
        connects += 1;
        if (connects === 2) {
          signalFirst();
          await gate;
        }
        return client;
      },
    };
    const pendingDeploy = deployWorkspace(
      { pool: gatedPool, store: baseStore },
      workspaceId,
      { idempotencyKey: 'stuck-key' }
    );
    await started;
    const pending = await pool.query(
      `SELECT id FROM workspace_deployments
       WHERE workspace_id = $1 AND status = 'pending'`,
      [workspaceId]
    );
    expect(pending.rows).toHaveLength(1);
    const pendingId = pending.rows[0].id;

    const failRes = await app.request(
      `/v1/admin/deployments/${pendingId}/fail`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${idemToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      }
    );
    expect(failRes.status).toBe(200);
    const failed = ((await failRes.json()) as any).data;
    expect(failed.status).toBe('failed');
    expect(failed.isActive).toBe(false);
    expect(failed.error).toBe('force_failed_by_user');

    releaseFirst();
    const firstResult = await pendingDeploy;
    expect(firstResult.ok).toBe(false);
    if (!firstResult.ok) {
      expect(firstResult.status).toBe(409);
    }

    const state = await pool.query(
      `SELECT w.active_deployment_id,
              (SELECT COUNT(*)::int FROM workspace_deployments d
               WHERE d.workspace_id = w.id AND d.status = 'pending') AS pending_count
       FROM workspaces w WHERE w.id = $1`,
      [workspaceId]
    );
    expect(state.rows[0].active_deployment_id).toBeNull();
    expect(state.rows[0].pending_count).toBe(0);

    const next = await deployWorkspace(
      { pool, store: baseStore },
      workspaceId,
      { idempotencyKey: 'next-key' }
    );
    expect(next.ok).toBe(true);
    if (next.ok) {
      expect(next.deployment.version).toBe(2);
      expect(next.deployment.status).toBe('created');
      expect(next.deployment.isActive).toBe(true);
    }
  });

  it('enforces at most one pending deployment per workspace in the database', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('pending-index-org') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'pending-index-ws') RETURNING id",
      [org.rows[0].id]
    );
    const workspaceId = ws.rows[0].id;
    await pool.query(
      `INSERT INTO workspace_deployments
         (workspace_id, version, status, draft_revision,
          org_draft_revision, global_draft_revision, source_snapshot)
       VALUES ($1, 1, 'pending', 1, 1, 1, '{}'::jsonb)`,
      [workspaceId]
    );
    await expect(
      pool.query(
        `INSERT INTO workspace_deployments
           (workspace_id, version, status, draft_revision,
            org_draft_revision, global_draft_revision, source_snapshot)
         VALUES ($1, 2, 'pending', 1, 1, 1, '{}'::jsonb)`,
        [workspaceId]
      )
    ).rejects.toMatchObject({ code: '23505' });
  });
});
