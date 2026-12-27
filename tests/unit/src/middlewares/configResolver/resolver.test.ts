import { Hono } from 'hono';
import { createConfigResolver } from '../../../../../src/middlewares/configResolver';
import { httpConfigSyncClient } from '../../../../../src/middlewares/configResolver/client';
import { createHash } from 'crypto';

jest.mock('../../../../../src/middlewares/configResolver/client', () => ({
  httpConfigSyncClient: {
    bootstrap: jest.fn(),
    fetchDeployments: jest.fn(),
    fetchManifest: jest.fn(),
    fetchArtifactsBatch: jest.fn(),
  },
}));

const mockedClient = httpConfigSyncClient as unknown as {
  bootstrap: jest.Mock;
  fetchDeployments: jest.Mock;
  fetchManifest: jest.Mock;
  fetchArtifactsBatch: jest.Mock;
};

function makeApp(pollIntervalMs = 60000) {
  const app = new Hono();
  const resolver = createConfigResolver({ pollIntervalMs });
  app.use('/v1/*', resolver);
  app.post('/v1/test', (c) =>
    c.json({
      resolved: (c as any).get('resolvedConfig') ?? null,
      policy: (c as any).get('policyContext') ?? null,
      gatewaySettings: (c as any).get('gatewaySettings') ?? null,
      debugLog: (c as any).get('debugLog') ?? null,
    })
  );
  return app;
}

describe('configResolver (version-based)', () => {
  beforeAll(() => {
    process.env.CONFIG_SERVICE_URL = 'http://cs.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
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

  it('bootstraps on cold miss and serves compiled config', async () => {
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-1',
        version: 1,
        keyId: 'key-1',
        manifest: {
          workspaceId: 'ws-1',
          version: 1,
          routingConfigs: { 'cfg-1': 1 },
          keys: { 'key-1': 1 },
          gatewaySettings: null,
          prices: 1,
        },
        artifacts: {
          key: {
            keyId: 'key-1',
            status: 'active',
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
          },
          routingConfig: {
            routingConfigId: 'cfg-1',
            config: { provider: 'openai', apiKey: 'sk' },
          },
          prices: {
            prices: [
              {
                provider: 'openai',
                model: 'gpt-4o',
                inputCostPerMillion: 1,
                outputCostPerMillion: 2,
              },
            ],
          },
        },
      },
    });
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_test' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.resolved).toEqual({
      provider: 'openai',
      apiKey: 'sk',
    });
    expect(body.policy.rules[0].ruleId).toBe('r1');
    expect(body.policy.prices[0].model).toBe('gpt-4o');
  });

  it('uses workspace policy rules for config-id-only requests', async () => {
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-3',
        version: 1,
        manifest: {
          workspaceId: 'ws-3',
          version: 1,
          routingConfigs: { 'cfg-3': 1 },
          keys: {},
          gatewaySettings: 1,
          prices: null,
        },
        artifacts: {
          routingConfig: {
            routingConfigId: 'cfg-3',
            config: { provider: 'openai' },
          },
          gatewaySettings: {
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
          },
        },
      },
    });
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': 'cfg-3' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.policy.rules[0].scope).toBe('workspace');
    expect(body.gatewaySettings.gateway_lockout).toBe(true);
    expect(body.gatewaySettings.request_timeout_ms).toBe(5000);
    expect(body.gatewaySettings.cache_ttl_ms).toBe(1000);
    expect(body.debugLog).toBe(true);
  });

  it('rejects revoked key after deployment refresh', async () => {
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-2',
        version: 1,
        keyId: 'key-2',
        manifest: {
          workspaceId: 'ws-2',
          version: 1,
          routingConfigs: { 'cfg-2': 1 },
          keys: { 'key-2': 1 },
          gatewaySettings: null,
        },
        artifacts: {
          key: {
            keyId: 'key-2',
            status: 'active',
            defaultRoutingConfigId: 'cfg-2',
          },
          routingConfig: {
            routingConfigId: 'cfg-2',
            config: { provider: 'openai' },
          },
        },
      },
    });
    const app = makeApp(0);
    const first = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(first.status).toBe(200);

    mockedClient.fetchDeployments.mockResolvedValueOnce({ 'ws-2': 2 });
    mockedClient.fetchManifest.mockResolvedValueOnce({
      workspaceId: 'ws-2',
      version: 2,
      routingConfigs: { 'cfg-2': 1 },
      keys: { 'key-2': 2 },
      gatewaySettings: null,
    });
    mockedClient.fetchArtifactsBatch.mockResolvedValueOnce({
      'key:key-2:2': {
        keyId: 'key-2',
        status: 'revoked',
        defaultRoutingConfigId: 'cfg-2',
      },
    });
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

  it('serves a second key from synced artifacts without another bootstrap', async () => {
    const sha = (value: string) =>
      createHash('sha256').update(value).digest('hex');
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-keys',
        version: 1,
        keyId: 'key-1',
        manifest: {
          workspaceId: 'ws-keys',
          version: 1,
          routingConfigs: { 'cfg-1': 1 },
          keys: { 'key-1': 1, 'key-2': 1 },
          gatewaySettings: null,
          prices: null,
        },
        artifacts: {
          keys: {
            'key-1': {
              keyId: 'key-1',
              keyHash: sha('pk_one'),
              status: 'active',
              defaultRoutingConfigId: 'cfg-1',
            },
            'key-2': {
              keyId: 'key-2',
              keyHash: sha('pk_two'),
              status: 'active',
              defaultRoutingConfigId: 'cfg-1',
            },
          },
          routingConfig: {
            routingConfigId: 'cfg-1',
            config: { provider: 'openai', apiKey: 'sk' },
          },
        },
      },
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
});
