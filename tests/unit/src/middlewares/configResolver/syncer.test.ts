import { WorkspaceSyncer } from '../../../../../src/middlewares/configResolver/syncer';
import { createArtifactStore } from '../../../../../src/middlewares/configResolver/store';
import {
  artifactDescriptor,
  setupTestSigningEnv,
  signedTestManifest,
} from '../../../../helpers/signing';

function makeClient(overrides: any = {}) {
  return {
    bootstrap: jest.fn(),
    fetchDeployments: jest.fn(),
    fetchManifest: jest.fn(),
    fetchArtifactsBatch: jest.fn(),
    ...overrides,
  } as any;
}

const ctx = { baseUrl: 'http://cs.local', token: 'tok' };

function manifest(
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

describe('WorkspaceSyncer', () => {
  beforeAll(() => setupTestSigningEnv());

  it('polls only when interval elapsed and swaps on deployment change', async () => {
    let now = 1000;
    const client = makeClient();
    const store = createArtifactStore();
    const syncer = new WorkspaceSyncer({
      client,
      store,
      pollIntervalMs: 1000,
      now: () => now,
    });
    const rcfg = {
      routingConfigId: 'cfg-1',
      config: { provider: 'openai' },
    };
    const m1 = manifest('ws-1', 1, { 'rcfg:cfg-1': rcfg });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      version: 1,
      signedManifest: signedTestManifest(m1),
      artifacts: { routingConfig: rcfg },
    });

    now = 1500;
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchDeployments).not.toHaveBeenCalled();

    now = 2500;
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-1': 1 });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchDeployments).toHaveBeenCalledWith(ctx, ['ws-1']);

    now = 4000;
    const rcfg2 = {
      routingConfigId: 'cfg-1',
      config: { provider: 'openai', apiKey: 'new' },
    };
    const price2 = {
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 1,
          outputCostPerMillion: 2,
        },
      ],
    };
    const m2 = manifest('ws-1', 2, {
      'rcfg:cfg-1': rcfg2,
      price: price2,
    });
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-1': 2 });
    client.fetchManifest.mockResolvedValueOnce(signedTestManifest(m2));
    const gs2 = { gatewaySettings: {}, policies: { rules: [] } };
    client.fetchArtifactsBatch.mockResolvedValueOnce({
      'rcfg:cfg-1:2': rcfg2,
      'gs:ws-1:2': gs2,
      'price:ws-1:2': price2,
    });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchArtifactsBatch).toHaveBeenCalledWith(ctx, 'ws-1', [
      expect.objectContaining({ type: 'rcfg', id: 'cfg-1', version: 2 }),
      expect.objectContaining({ type: 'gs', id: 'ws-1', version: 2 }),
      expect.objectContaining({ type: 'price', id: 'ws-1', version: 2 }),
    ]);
    const snap = syncer.getSnapshot('ws-1');
    expect(snap?.version).toBe(2);
  });

  it('keeps old snapshot when fetch fails', async () => {
    let now = 0;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createArtifactStore(),
      pollIntervalMs: 100,
      now: () => now,
    });
    const m1 = manifest('ws-1', 1, {});
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      version: 1,
      signedManifest: signedTestManifest(m1),
      artifacts: {},
    });
    now = 500;
    client.fetchDeployments.mockRejectedValueOnce(new Error('down'));
    await syncer.ensureFresh('ws-1', ctx);
    expect(syncer.getSnapshot('ws-1')?.version).toBe(1);
  });

  it('evicts snapshot and key mapping when workspace is deleted', async () => {
    let now = 0;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createArtifactStore(),
      pollIntervalMs: 100,
      now: () => now,
    });
    const m1 = {
      protocolVersion: 1 as const,
      workspaceId: 'ws-del',
      version: 1,
      routingConfigs: {},
      keys: { 'key-del': artifactDescriptor(1, { keyId: 'key-del' }) },
      gatewaySettings: artifactDescriptor(1, {
        gatewaySettings: {},
        policies: { rules: [] },
      }),
      prices: artifactDescriptor(1, { prices: [] }),
    };
    await syncer.seedFromBootstrap(
      {
        workspaceId: 'ws-del',
        version: 1,
        keyId: 'key-del',
        signedManifest: signedTestManifest(m1),
        artifacts: {},
      },
      'hash-del'
    );
    expect(syncer.getKeyInfo('hash-del')).toEqual({
      workspaceId: 'ws-del',
      keyId: 'key-del',
    });

    now = 500;
    client.fetchDeployments.mockResolvedValueOnce({});
    await syncer.ensureFresh('ws-del', ctx);
    expect(syncer.getSnapshot('ws-del')).toBeNull();
    expect(syncer.getKeyInfo('hash-del')).toBeUndefined();
  });

  it('indexes key hashes from bootstrap and updates them on deployment', async () => {
    let now = 0;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createArtifactStore(),
      pollIntervalMs: 100,
      now: () => now,
    });
    const k1 = { keyId: 'k1', keyHash: 'h1', status: 'active' };
    const k2 = { keyId: 'k2', keyHash: 'h2', status: 'active' };
    const m1 = manifest('ws-keys', 1, {
      'key:k1': k1,
      'key:k2': k2,
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-keys',
      version: 1,
      signedManifest: signedTestManifest(m1),
      artifacts: { keys: { k1, k2 } },
    });
    expect(syncer.getKeyInfo('h1')).toEqual({
      workspaceId: 'ws-keys',
      keyId: 'k1',
    });
    expect(syncer.getKeyInfo('h2')).toEqual({
      workspaceId: 'ws-keys',
      keyId: 'k2',
    });

    now = 500;
    const k1New = { keyId: 'k1', keyHash: 'h1-new', status: 'active' };
    const k3 = { keyId: 'k3', keyHash: 'h3', status: 'active' };
    const m2 = manifest('ws-keys', 2, {
      'key:k1': k1New,
      'key:k3': k3,
    });
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-keys': 2 });
    client.fetchManifest.mockResolvedValueOnce(signedTestManifest(m2));
    client.fetchArtifactsBatch.mockResolvedValueOnce({
      'key:k1:2': k1New,
      'key:k3:2': k3,
      'gs:ws-keys:2': { gatewaySettings: {}, policies: { rules: [] } },
      'price:ws-keys:2': { prices: [] },
    });
    await syncer.ensureFresh('ws-keys', ctx);

    expect(syncer.getKeyInfo('h1')).toBeUndefined();
    expect(syncer.getKeyInfo('h2')).toBeUndefined();
    expect(syncer.getKeyInfo('h1-new')).toEqual({
      workspaceId: 'ws-keys',
      keyId: 'k1',
    });
    expect(syncer.getKeyInfo('h3')).toEqual({
      workspaceId: 'ws-keys',
      keyId: 'k3',
    });
  });
});
