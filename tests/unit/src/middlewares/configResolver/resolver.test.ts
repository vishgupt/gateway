import { Hono } from 'hono';
import { createHash } from 'crypto';
import { createConfigResolver } from '../../../../../src/middlewares/configResolver';
import { httpConfigSyncClient } from '../../../../../src/middlewares/configResolver/client';
import {
  artifactDescriptor,
  setupTestSigningEnv,
  signedTestManifest,
} from '../../../../helpers/signing';

jest.mock('../../../../../src/middlewares/configResolver/client', () => ({
  httpConfigSyncClient: {
    bootstrap: jest.fn(),
    fetchDeployments: jest.fn(),
    fetchManifest: jest.fn(),
    fetchArtifactsBatch: jest.fn(),
    reportSync: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockedClient = httpConfigSyncClient as unknown as {
  bootstrap: jest.Mock;
  fetchDeployments: jest.Mock;
  fetchManifest: jest.Mock;
  fetchArtifactsBatch: jest.Mock;
  reportSync: jest.Mock;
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
  (app as any).resolver = resolver;
  return app;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const ctx = { baseUrl: 'http://cs.local', token: 'tok' };

function manifestFor(
  workspaceId: string,
  version: number,
  artifacts: Record<string, any>
) {
  return {
    protocolVersion: 1 as const,
    workspaceId,
    version,
    routingConfigs: Object.fromEntries(
      Object.entries(artifacts)
        .filter(([key]) => key.startsWith('rcfg:'))
        .map(([key, artifact]) => [
          key.slice(5),
          artifactDescriptor(version, artifact),
        ])
    ),
    keys: Object.fromEntries(
      Object.entries(artifacts)
        .filter(([key]) => key.startsWith('key:'))
        .map(([key, artifact]) => [
          key.slice(4),
          artifactDescriptor(version, artifact),
        ])
    ),
    gatewaySettings: artifactDescriptor(
      version,
      artifacts['gs'] ?? { gatewaySettings: {}, policies: { rules: [] } }
    ),
    prices: artifactDescriptor(version, artifacts['price'] ?? { prices: [] }),
  };
}

describe('configResolver (version-based)', () => {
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

  it('bootstraps on cold miss and serves compiled config', async () => {
    const keyArtifact = {
      keyId: 'key-1',
      keyHash: sha('pk_test'),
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
    };
    const rcfg = {
      routingConfigId: 'cfg-1',
      config: { provider: 'openai', apiKey: 'sk' },
    };
    const price = {
      schemaVersion: 1,
      workspaceId: 'ws-1',
      artifactVersion: 1,
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 1,
          outputCostPerMillion: 2,
        },
      ],
    };
    const artifacts = {
      'key:key-1': keyArtifact,
      'rcfg:cfg-1': rcfg,
      price,
    };
    const manifest = manifestFor('ws-1', 1, artifacts);
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-1',
        version: 1,
        keyId: 'key-1',
        signedManifest: signedTestManifest(manifest),
        artifacts: {
          key: keyArtifact,
          keys: { 'key-1': keyArtifact },
          routingConfig: rcfg,
          prices: price,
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
    const rcfg = { routingConfigId: 'cfg-3', config: { provider: 'openai' } };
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
    const manifest = manifestFor('ws-3', 1, {
      'rcfg:cfg-3': rcfg,
      gs,
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-3',
        version: 1,
        signedManifest: signedTestManifest(manifest),
        artifacts: {
          routingConfig: rcfg,
          gatewaySettings: gs,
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
    expect(body.enforcements ?? body.gatewaySettings).toMatchObject({
      gateway_lockout: true,
      request_timeout_ms: 5000,
      cache_ttl_ms: 1000,
    });
    expect(body.debugLog).toBe(true);
  });

  it('rejects revoked key after deployment refresh', async () => {
    const activeKey = {
      keyId: 'key-2',
      keyHash: sha('pk_revoke'),
      status: 'active',
      defaultRoutingConfigId: 'cfg-2',
    };
    const rcfg = { routingConfigId: 'cfg-2', config: { provider: 'openai' } };
    const manifest1 = manifestFor('ws-2', 1, {
      'key:key-2': activeKey,
      'rcfg:cfg-2': rcfg,
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-2',
        version: 1,
        keyId: 'key-2',
        signedManifest: signedTestManifest(manifest1),
        artifacts: {
          key: activeKey,
          keys: { 'key-2': activeKey },
          routingConfig: rcfg,
        },
      },
    });
    const app = makeApp(0);
    const first = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(first.status).toBe(200);

    const revokedKey = { ...activeKey, status: 'revoked' };
    const gs = { gatewaySettings: {}, policies: { rules: [] } };
    const price = { prices: [] };
    const manifest2 = manifestFor('ws-2', 2, {
      'key:key-2': revokedKey,
      'rcfg:cfg-2': rcfg,
      gs,
      price,
    });
    mockedClient.fetchDeployments.mockResolvedValueOnce({ 'ws-2': 2 });
    mockedClient.fetchManifest.mockResolvedValueOnce(
      signedTestManifest(manifest2)
    );
    mockedClient.fetchArtifactsBatch.mockResolvedValueOnce({
      'key:key-2:2': revokedKey,
      'rcfg:cfg-2:2': rcfg,
      'gs:ws-2:2': gs,
      'price:ws-2:2': price,
    });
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

  it('serves a second key from synced artifacts without another bootstrap', async () => {
    const key1 = {
      keyId: 'key-1',
      keyHash: sha('pk_one'),
      status: 'active',
      defaultRoutingConfigId: 'cfg-1',
    };
    const key2 = {
      keyId: 'key-2',
      keyHash: sha('pk_two'),
      status: 'active',
      defaultRoutingConfigId: 'cfg-1',
    };
    const rcfg = {
      routingConfigId: 'cfg-1',
      config: { provider: 'openai', apiKey: 'sk' },
    };
    const manifest = manifestFor('ws-keys', 1, {
      'key:key-1': key1,
      'key:key-2': key2,
      'rcfg:cfg-1': rcfg,
    });
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-keys',
        version: 1,
        keyId: 'key-1',
        signedManifest: signedTestManifest(manifest),
        artifacts: {
          keys: { 'key-1': key1, 'key-2': key2 },
          routingConfig: rcfg,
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
