import { Hono } from 'hono';
import { createHash } from 'crypto';
import { createConfigResolver } from '../../../../../src/middlewares/configResolver';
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
    bootstrap: jest.fn(),
    fetchDeployments: jest.fn(),
    fetchDeployment: jest.fn(),
    reportSync: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockedClient = httpConfigSyncClient as unknown as {
  bootstrap: jest.Mock;
  fetchDeployments: jest.Mock;
  fetchDeployment: jest.Mock;
  reportSync: jest.Mock;
};

function makeApp(pollIntervalMs = 60000, sharedCache: any = null) {
  const app = new Hono();
  const resolver = createConfigResolver({ pollIntervalMs, sharedCache });
  app.use('/v1/*', resolver);
  app.post('/v1/test', (c) =>
    c.json({
      resolved: (c as any).get('resolvedConfig') ?? null,
      policy: (c as any).get('policyContext') ?? null,
      gatewaySettings: (c as any).get('gatewaySettings') ?? null,
      debugLog: (c as any).get('debugLog') ?? null,
    })
  );
  (app as any).resolver = resolver;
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

function bootstrapData(
  workspaceId: string,
  version: number,
  bundle: any,
  keyId?: string
) {
  return {
    workspaceId,
    version,
    ...(keyId ? { keyId } : {}),
    deployment: signedTestDeployment(workspaceId, version, bundle),
  };
}

describe('configResolver (bundle protocol)', () => {
  beforeAll(() => {
    process.env.CONFIG_SERVICE_URL = 'http://cs.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
    setupTestSigningEnv();
  });
  beforeEach(() => jest.resetAllMocks());

  it('passes through inline config without calling config service', async () => {
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': JSON.stringify({ provider: 'openai' }) },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toBeNull();
    expect(mockedClient.bootstrap).not.toHaveBeenCalled();
  });

  it('bootstraps on cold miss and serves compiled bundle', async () => {
    const keyArtifact = keyEntry('key-1', sha('pk_test'), {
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
    const rcfg = {
      'cfg-1': { config: { provider: 'openai', apiKey: 'sk' } },
    };
    const prices = [
      {
        provider: 'openai',
        model: 'gpt-4o',
        inputCostPerMillion: 1,
        outputCostPerMillion: 2,
      },
    ];
    const bundle = bundleFor('ws-1', {
      keys: { 'key-1': keyArtifact },
      routingConfigs: rcfg,
      prices,
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: bootstrapData('ws-1', 1, bundle, 'key-1'),
    });
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_test' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.resolved).toEqual({ provider: 'openai', apiKey: 'sk' });
    expect(body.policy.rules[0].ruleId).toBe('r1');
    expect(body.policy.prices[0].model).toBe('gpt-4o');
  });

  it('uses workspace policy rules for config-id-only requests', async () => {
    const rcfg = { 'cfg-3': { config: { provider: 'openai' } } };
    const gs = {
      gatewaySettings: {
        gateway_lockout: true,
        request_timeout_ms: 5000,
        cache_ttl_ms: 1000,
        debug_log: true,
      },
      policies: {
        rules: [
          {
            ruleId: 'r-ws',
            policyId: 'p-ws',
            scope: 'workspace',
            metric: 'cost_usd',
            window: 'day',
            limit: 10,
          },
        ],
      },
    };
    const bundle = bundleFor('ws-3', {
      routingConfigs: rcfg,
      gatewaySettings: gs,
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: bootstrapData('ws-3', 1, bundle),
    });
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': 'cfg-3' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.policy.rules[0].scope).toBe('workspace');
    expect(body.enforcements ?? body.gatewaySettings).toMatchObject({
      gateway_lockout: true,
      request_timeout_ms: 5000,
      cache_ttl_ms: 1000,
    });
    expect(body.debugLog).toBe(true);
  });

  it('rejects revoked key after deployment refresh', async () => {
    const activeKey = keyEntry('key-2', sha('pk_revoke'), {
      defaultRoutingConfigId: 'cfg-2',
    });
    const rcfg = { 'cfg-2': { config: { provider: 'openai' } } };
    const b1 = bundleFor('ws-2', {
      keys: { 'key-2': activeKey },
      routingConfigs: rcfg,
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: bootstrapData('ws-2', 1, b1, 'key-2'),
    });
    const app = makeApp(0);
    const first = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(first.status).toBe(200);

    const revokedKey = { ...activeKey, status: 'revoked' };
    const b2 = bundleFor('ws-2', {
      keys: { 'key-2': revokedKey },
      routingConfigs: rcfg,
    });
    mockedClient.fetchDeployments.mockResolvedValueOnce({ 'ws-2': 2 });
    mockedClient.fetchDeployment.mockResolvedValueOnce(
      signedTestDeployment('ws-2', 2, b2)
    );
    await (app as any).resolver.syncer.pollDue(ctx);
    expect(mockedClient.reportSync).toHaveBeenCalled();

    const second = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(second.status).toBe(401);
  });

  it('returns 503 when cold miss and config service unavailable', async () => {
    mockedClient.bootstrap.mockRejectedValueOnce(new Error('down'));
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_offline' },
    });
    expect(res.status).toBe(503);
  });

  it('serves a second key from the same bundle without another bootstrap', async () => {
    const key1 = keyEntry('key-1', sha('pk_one'));
    const key2 = keyEntry('key-2', sha('pk_two'));
    const b = bundleFor('ws-keys', {
      keys: { 'key-1': key1, 'key-2': key2 },
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'sk' } },
      },
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: bootstrapData('ws-keys', 1, b, 'key-1'),
    });
    const app = makeApp();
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
    expect(mockedClient.bootstrap).toHaveBeenCalledTimes(1);
  });

  async function seedSharedCache(workspaceId: string, version: number) {
    const shared = createMemorySharedConfigCache();
    const keyArtifact = keyEntry('key-1', sha('pk_shared'), {
      defaultRoutingConfigId: 'cfg-1',
      policies: {
        rules: [
          {
            ruleId: 'r-shared',
            policyId: 'p-shared',
            scope: 'key',
            metric: 'requests',
            window: 'minute',
            limit: 5,
          },
        ],
      },
    });
    const bundle = bundleFor(workspaceId, {
      keys: { 'key-1': keyArtifact },
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'sk-shared' } },
      },
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 1,
          outputCostPerMillion: 2,
        },
      ],
    });
    const deployment = signedTestDeployment(workspaceId, version, bundle);
    const store = createDeploymentStore(shared);
    await store.set(deploymentKey(workspaceId, version), deployment);
    await shared.setKeyDirectory(keyArtifact.keyHash, {
      workspaceId,
      keyId: keyArtifact.keyId,
    });
    await shared.setConfigDirectory('cfg-1', { workspaceId });
    await shared.setVersion(workspaceId, version);
    await shared.addWorkspaces([workspaceId]);
    return shared;
  }

  it('resolves a cold pod from shared cache without bootstrap', async () => {
    const shared = await seedSharedCache('ws-shared', 1);
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_shared' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.resolved).toEqual({ provider: 'openai', apiKey: 'sk-shared' });
    expect(body.policy.workspaceId).toBe('ws-shared');
    expect(body.policy.rules[0].ruleId).toBe('r-shared');
    expect(mockedClient.bootstrap).not.toHaveBeenCalled();
  });

  it('resolves config-id-only cold requests from shared directory', async () => {
    const shared = await seedSharedCache('ws-shared-cfg', 1);
    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': 'cfg-1' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toEqual({
      provider: 'openai',
      apiKey: 'sk-shared',
    });
    expect(mockedClient.bootstrap).not.toHaveBeenCalled();
  });

  it('falls back to bootstrap when shared cache is unavailable', async () => {
    const failing: any = {};
    for (const method of [
      'getJson',
      'setJson',
      'delete',
      'addWorkspaces',
      'removeWorkspace',
      'listWorkspaces',
      'setVersion',
      'getVersion',
      'deleteVersion',
      'setKeyDirectory',
      'getKeyDirectory',
      'deleteKeyDirectory',
      'listKeyDirectoryHashes',
      'setConfigDirectory',
      'getConfigDirectory',
      'deleteConfigDirectory',
      'listConfigDirectoryIds',
      'deleteWorkspace',
      'acquireLeader',
      'publishInvalidation',
      'close',
    ]) {
      failing[method] = jest.fn().mockRejectedValue(new Error('redis down'));
    }
    const keyArtifact = keyEntry('key-down', sha('pk_down'), {
      defaultRoutingConfigId: 'cfg-down',
    });
    const bundle = bundleFor('ws-down', {
      keys: { 'key-down': keyArtifact },
      routingConfigs: { 'cfg-down': { config: { provider: 'openai' } } },
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: bootstrapData('ws-down', 1, bundle, 'key-down'),
    });
    const app = makeApp(60000, failing);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_down' },
    });
    expect(res.status).toBe(200);
    expect(mockedClient.bootstrap).toHaveBeenCalledTimes(1);
  });

  it('treats a key missing from the current cached version as inactive even with a stale keydir', async () => {
    const shared = createMemorySharedConfigCache();
    const oldKey = keyEntry('key-1', sha('pk_removed'), {
      defaultRoutingConfigId: 'cfg-1',
    });
    const v1Bundle = bundleFor('ws-removed-key', {
      keys: { 'key-1': oldKey },
      routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
    });
    const v2Bundle = bundleFor('ws-removed-key', {
      keys: {},
      routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
    });
    const store = createDeploymentStore(shared);
    await store.set(
      deploymentKey('ws-removed-key', 1),
      signedTestDeployment('ws-removed-key', 1, v1Bundle)
    );
    await store.set(
      deploymentKey('ws-removed-key', 2),
      signedTestDeployment('ws-removed-key', 2, v2Bundle)
    );
    // Simulate a stale directory entry left behind after key removal.
    await shared.setKeyDirectory(oldKey.keyHash, {
      workspaceId: 'ws-removed-key',
      keyId: 'key-1',
    });
    await shared.setConfigDirectory('cfg-1', { workspaceId: 'ws-removed-key' });
    await shared.setVersion('ws-removed-key', 2);
    await shared.addWorkspaces(['ws-removed-key']);

    const app = makeApp(60000, shared);
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_removed' },
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).error).toBe('invalid_api_key');
    expect(mockedClient.bootstrap).not.toHaveBeenCalled();
  });
});
