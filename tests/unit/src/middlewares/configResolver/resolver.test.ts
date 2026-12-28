import { Hono } from 'hono';
import { createHash } from 'crypto';
import { createConfigResolver } from '../../../../../src/middlewares/configResolver';
import { createAuditMiddleware } from '../../../../../src/middlewares/audit';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';
import { getAuditContext } from '../../../../../src/middlewares/audit/context';
import { httpConfigSyncClient } from '../../../../../src/middlewares/configResolver/client';
import { deploymentKey } from '../../../../../src/middlewares/configResolver/keys';
import { createDeploymentStore } from '../../../../../src/middlewares/configResolver/store';
import { createMemorySharedConfigCache } from '../../../../helpers/memorySharedConfigCache';
import {
  setupTestSigningEnv,
  signedTestDeployment,
  testBundle,
} from '../../../../helpers/signing';

jest.mock('../../../../../src/middlewares/configResolver/client', () => ({
  httpConfigSyncClient: {
    fetchActiveDeployments: jest.fn(),
    fetchDeployment: jest.fn(),
    reportSync: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockedClient = httpConfigSyncClient as unknown as {
  fetchActiveDeployments: jest.Mock;
  fetchDeployment: jest.Mock;
  reportSync: jest.Mock;
};

function makeEmitter(events: AuditEvent[]) {
  return {
    emit: (event: AuditEvent) => events.push(event),
    flush: async () => {},
    close: async () => {},
    getMetrics: () => ({
      enqueued: 0,
      written: 0,
      droppedDebug: 0,
      droppedAudit: 0,
      serializationErrors: 0,
      queueDepth: 0,
    }),
  };
}

function makeApp(pollIntervalMs = 60000, sharedCache: any = null) {
  const app = new Hono();
  const events: AuditEvent[] = [];
  const resolver = createConfigResolver({ pollIntervalMs, sharedCache });
  app.use('/v1/*', createAuditMiddleware({ emitter: makeEmitter(events) }));
  app.use('/v1/*', resolver);
  app.post('/v1/test', (c) => {
    const audit = getAuditContext(c);
    return c.json({
      resolved: (c as any).get('resolvedConfig') ?? null,
      policy: (c as any).get('policyContext') ?? null,
      gatewaySettings: (c as any).get('gatewaySettings') ?? null,
      debugLog: (c as any).get('debugLog') ?? null,
      audit: audit
        ? {
            workspaceId: audit.workspaceId,
            keyId: audit.keyId,
          }
        : null,
    });
  });
  (app as any).resolver = resolver;
  (app as any).events = events;
  return app;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const ctx = { baseUrl: 'http://cs.local', token: 'tok' };

function keyEntry(
  keyId: string,
  keyHash: string,
  overrides: Record<string, any> = {}
) {
  return {
    keyId,
    keyHash,
    status: 'active',
    scopes: [],
    defaultRoutingConfigId: 'cfg-1',
    expiresAt: null,
    policies: { rules: [] },
    ...overrides,
  };
}

function bundleFor(workspaceId: string, overrides: Record<string, any> = {}) {
  return testBundle({ workspaceId, ...overrides });
}

async function seedSharedDeployment(
  shared: ReturnType<typeof createMemorySharedConfigCache>,
  workspaceId: string,
  version: number,
  bundle: any
) {
  const deployment = signedTestDeployment(workspaceId, version, bundle);
  const store = createDeploymentStore(shared);
  await store.set(deploymentKey(workspaceId, version), deployment);
  const keyEntries: Array<[string, string]> = [];
  for (const [keyId, key] of Object.entries<any>(bundle.keys ?? {})) {
    if (key?.keyHash) keyEntries.push([key.keyHash, keyId]);
  }
  await shared.applyWorkspaceDirectories({
    workspaceId,
    version,
    keyEntries,
  });
  return deployment;
}

describe('configResolver (shared Redis directory protocol)', () => {
  beforeAll(() => {
    process.env.CONFIG_SERVICE_URL = 'http://cs.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
    setupTestSigningEnv();
  });
  beforeEach(() => jest.clearAllMocks());

  it('ignores legacy config/provider headers and resolves via API key', async () => {
    const shared = createMemorySharedConfigCache();
    const key = keyEntry('key-1', sha('pk_test'), {
      defaultRoutingConfigId: 'cfg-1',
    });
    await seedSharedDeployment(
      shared,
      'ws-1',
      1,
      bundleFor('ws-1', {
        keys: { 'key-1': key },
        routingConfigs: {
          'cfg-1': { config: { provider: 'openai', apiKey: 'sk-config' } },
        },
      })
    );
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: {
        'x-portkey-api-key': 'pk_test',
        'x-portkey-config': JSON.stringify({ provider: 'anthropic' }),
        'x-portkey-metadata': JSON.stringify({ customer_tier: 'enterprise' }),
        'x-portkey-provider': 'anthropic',
        'x-portkey-custom-host': 'https://evil.example.com',
        'x-portkey-forward-headers': 'authorization',
        'x-portkey-request-timeout': '1',
        'x-portkey-strict-open-ai-compliance': 'false',
        'x-portkey-cache-force-refresh': 'true',
        authorization: 'Bearer sk-client',
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.resolved).toEqual({ provider: 'openai', apiKey: 'sk-config' });
  });

  it('requires x-portkey-api-key in control-plane mode', async () => {
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: {
        'x-portkey-config': JSON.stringify({ provider: 'openai' }),
        'x-portkey-provider': 'openai',
      },
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).error).toBe('missing_api_key');
  });

  it('returns 503 when control-plane configuration is absent', async () => {
    const previous = process.env.CONFIG_SERVICE_URL;
    delete process.env.CONFIG_SERVICE_URL;
    try {
      const app = makeApp();
      const res = await app.request('/v1/test', {
        method: 'POST',
        headers: { 'x-portkey-api-key': 'pk_test' },
      });
      expect(res.status).toBe(503);
      expect(((await res.json()) as any).error).toBe('config_unavailable');
    } finally {
      process.env.CONFIG_SERVICE_URL = previous;
    }
  });

  it('resolves a cold pod from shared bundle and serves key policies/prices', async () => {
    const shared = createMemorySharedConfigCache();
    const key = keyEntry('key-1', sha('pk_test'), {
      defaultRoutingConfigId: 'cfg-1',
      policies: {
        rules: [
          {
            ruleId: 'r1',
            policyId: 'p1',
            scope: 'key',
            metric: 'requests',
            window: 'minute',
            limit: 5,
          },
        ],
      },
    });
    await seedSharedDeployment(
      shared,
      'ws-1',
      1,
      bundleFor('ws-1', {
        keys: { 'key-1': key },
        routingConfigs: {
          'cfg-1': { config: { provider: 'openai', apiKey: 'sk' } },
        },
        prices: [
          {
            provider: 'openai',
            model: 'gpt-4o',
            inputCostPerMillion: 1,
            outputCostPerMillion: 2,
          },
        ],
      })
    );
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_test' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.resolved).toEqual({ provider: 'openai', apiKey: 'sk' });
    expect(body.policy.rules[0].ruleId).toBe('r1');
    expect(body.policy.prices[0].model).toBe('gpt-4o');
    expect(body.audit).toEqual({ workspaceId: 'ws-1', keyId: 'key-1' });
    const events = (app as any).events as AuditEvent[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      workspace_id: 'ws-1',
      key_id: 'key-1',
      status_code: 200,
      outcome: 'success',
    });
    expect(mockedClient.fetchDeployment).not.toHaveBeenCalled();
  });

  it('uses workspace policy rules from the key artifact and gateway settings', async () => {
    const shared = createMemorySharedConfigCache();
    const workspaceRule = {
      ruleId: 'r-ws',
      policyId: 'p-ws',
      scope: 'workspace',
      metric: 'cost_usd',
      window: 'day',
      limit: 10,
    };
    const key = keyEntry('key-1', sha('pk_ws'), {
      defaultRoutingConfigId: 'cfg-3',
      policies: { rules: [workspaceRule] },
    });
    const gs = {
      gatewaySettings: {
        gateway_lockout: true,
        request_timeout_ms: 5000,
        cache_ttl_ms: 1000,
        debug_log: true,
      },
      policies: { rules: [] },
    };
    await seedSharedDeployment(
      shared,
      'ws-3',
      1,
      bundleFor('ws-3', {
        keys: { 'key-1': key },
        routingConfigs: { 'cfg-3': { config: { provider: 'openai' } } },
        gatewaySettings: gs,
      })
    );
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_ws' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.policy.rules[0].scope).toBe('workspace');
    expect(body.gatewaySettings).toMatchObject({
      gateway_lockout: true,
      request_timeout_ms: 5000,
      cache_ttl_ms: 1000,
    });
    expect(body.debugLog).toBe(true);
    expect(body.audit).toEqual({ workspaceId: 'ws-3', keyId: 'key-1' });
  });

  it('serves a second key from the same bundle', async () => {
    const shared = createMemorySharedConfigCache();
    const b = bundleFor('ws-keys', {
      keys: {
        'key-1': keyEntry('key-1', sha('pk_one')),
        'key-2': keyEntry('key-2', sha('pk_two')),
      },
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'sk' } },
      },
    });
    await seedSharedDeployment(shared, 'ws-keys', 1, b);
    const app = makeApp(60000, shared);
    const first = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_one' },
    });
    expect(first.status).toBe(200);
    const second = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_two' },
    });
    expect(second.status).toBe(200);
  });

  it('rejects revoked key after leader poll refresh', async () => {
    const shared = createMemorySharedConfigCache();
    const activeKey = keyEntry('key-2', sha('pk_revoke'), {
      defaultRoutingConfigId: 'cfg-2',
    });
    const rcfg = { 'cfg-2': { config: { provider: 'openai' } } };
    await seedSharedDeployment(
      shared,
      'ws-2',
      1,
      bundleFor('ws-2', { keys: { 'key-2': activeKey }, routingConfigs: rcfg })
    );
    const app = makeApp(0, shared);
    const first = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(first.status).toBe(200);

    const revokedKey = { ...activeKey, status: 'revoked' };
    const v2 = signedTestDeployment(
      'ws-2',
      2,
      bundleFor('ws-2', {
        keys: { 'key-2': revokedKey },
        routingConfigs: rcfg,
      })
    );
    mockedClient.fetchActiveDeployments.mockResolvedValueOnce({ 'ws-2': 2 });
    mockedClient.fetchDeployment.mockResolvedValueOnce(v2);
    await (app as any).resolver.syncer.pollDue(ctx);
    expect(mockedClient.reportSync).toHaveBeenCalled();

    const second = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(second.status).toBe(401);
  });

  it('returns 503 when directory is unavailable', async () => {
    const shared = createMemorySharedConfigCache();
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_offline' },
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error).toBe('config_unavailable');
    expect(mockedClient.fetchDeployment).not.toHaveBeenCalled();
  });

  it('fetches deployment content by workspace/version when L2 bundle is missing', async () => {
    const shared = createMemorySharedConfigCache();
    const key = keyEntry('key-1', sha('pk_missing_l2'));
    const b = bundleFor('ws-missing-l2', {
      keys: { 'key-1': key },
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'sk' } },
      },
    });
    const deployment = signedTestDeployment('ws-missing-l2', 1, b);
    await shared.applyWorkspaceDirectories({
      workspaceId: 'ws-missing-l2',
      version: 1,
      keyEntries: [[key.keyHash, 'key-1']],
    });
    mockedClient.fetchDeployment.mockResolvedValueOnce(deployment);
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_missing_l2' },
    });
    expect(res.status).toBe(200);
    expect(mockedClient.fetchDeployment).toHaveBeenCalledWith(
      ctx,
      'ws-missing-l2',
      1
    );
  });

  it('treats a key missing from the current cached version as inactive even with a stale keydir', async () => {
    const shared = createMemorySharedConfigCache();
    const oldKey = keyEntry('key-1', sha('pk_removed'), {
      defaultRoutingConfigId: 'cfg-1',
    });
    await seedSharedDeployment(
      shared,
      'ws-removed-key',
      1,
      bundleFor('ws-removed-key', {
        keys: { 'key-1': oldKey },
        routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
      })
    );
    await seedSharedDeployment(
      shared,
      'ws-removed-key',
      2,
      bundleFor('ws-removed-key', {
        keys: {},
        routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
      })
    );
    await shared.setKeyDirectory(oldKey.keyHash, {
      workspaceId: 'ws-removed-key',
      keyId: 'key-1',
    });
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_removed' },
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).error).toBe('invalid_api_key');
  });

  it('returns 401 for an absent api key once directories are ready', async () => {
    const shared = createMemorySharedConfigCache();
    const token = await shared.acquireLeader('leader', 1000);
    expect(token).toBeTruthy();
    await shared.setDirectoryReadiness({
      leaderToken: token!,
      ttlMs: 5000,
      syncedAt: 1,
      workspaceCount: 0,
    });
    const app = makeApp(60000, shared);
    const keyRes = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_unknown' },
    });
    expect(keyRes.status).toBe(401);
    expect(((await keyRes.json()) as any).error).toBe('invalid_api_key');
  });

  it('records auth rejection in audit context for invalid api key', async () => {
    const shared = createMemorySharedConfigCache();
    const token = await shared.acquireLeader('leader', 1000);
    expect(token).toBeTruthy();
    await shared.setDirectoryReadiness({
      leaderToken: token!,
      ttlMs: 5000,
      syncedAt: 1,
      workspaceCount: 0,
    });
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_unknown' },
    });
    expect(res.status).toBe(401);
    const events = (app as any).events as AuditEvent[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status_code: 401,
      outcome: 'auth_rejected',
      error_code: 'invalid_api_key',
      workspace_id: null,
      key_id: null,
    });
  });
});
