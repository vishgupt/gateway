import { WorkspaceSyncer } from '../../../../../src/middlewares/configResolver/syncer';
import { createArtifactStore } from '../../../../../src/middlewares/configResolver/store';
import { createMemorySharedConfigCache } from '../../../../helpers/memorySharedConfigCache';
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
  it('elects one leader and updates followers from shared Redis cache', async () => {
    let now = 1000;
    const shared = createMemorySharedConfigCache();
    const leaderClient = makeClient();
    const followerClient = makeClient();
    const leader = new WorkspaceSyncer({
      client: leaderClient,
      store: createArtifactStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'leader-1',
    });
    const follower = new WorkspaceSyncer({
      client: followerClient,
      store: createArtifactStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'follower-1',
    });
    const key1 = { keyId: 'k1', keyHash: 'h1', status: 'active' };
    const rcfg1 = { routingConfigId: 'cfg-1', config: { provider: 'openai' } };
    const m1 = manifest('ws-shared', 1, {
      'key:k1': key1,
      'rcfg:cfg-1': rcfg1,
    });
    const boot = {
      workspaceId: 'ws-shared',
      version: 1,
      signedManifest: signedTestManifest(m1),
      artifacts: { keys: { k1: key1 }, routingConfig: rcfg1 },
    };
    await leader.seedFromBootstrap(boot);
    await follower.seedFromBootstrap(boot);

    now = 2000;
    const rcfg2 = {
      routingConfigId: 'cfg-1',
      config: { provider: 'openai', apiKey: 'new' },
    };
    const gs2 = { gatewaySettings: {}, policies: { rules: [] } };
    const price2 = { prices: [] };
    const m2 = manifest('ws-shared', 2, {
      'key:k1': key1,
      'rcfg:cfg-1': rcfg2,
      gs: gs2,
      'price:price2': price2,
    });
    leaderClient.fetchDeployments.mockResolvedValueOnce({ 'ws-shared': 2 });
    leaderClient.fetchManifest.mockResolvedValueOnce(signedTestManifest(m2));
    leaderClient.fetchArtifactsBatch.mockResolvedValueOnce({
      'key:k1:2': key1,
      'rcfg:cfg-1:2': rcfg2,
      'gs:ws-shared:2': gs2,
      'price:ws-shared:2': price2,
    });
    await leader.pollDue(ctx);
    expect(leader.getSnapshot('ws-shared')?.version).toBe(2);
    expect(shared.versions.get('ws-shared')).toBe(2);
    expect(shared.keyDirs.get('h1')).toEqual({
      workspaceId: 'ws-shared',
      keyId: 'k1',
      version: 2,
    });

    await follower.pollDue(ctx);
    expect(follower.getSnapshot('ws-shared')?.version).toBe(2);
    expect(followerClient.fetchDeployments).not.toHaveBeenCalled();
  });

  it('hydrates a cold pod from shared cache directories without control plane', async () => {
    let now = 1000;
    const shared = createMemorySharedConfigCache();
    const writerClient = makeClient();
    const writer = new WorkspaceSyncer({
      client: writerClient,
      store: createArtifactStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'writer',
    });
    const key1 = { keyId: 'k1', keyHash: 'h1', status: 'active' };
    const rcfg1 = { routingConfigId: 'cfg-1', config: { provider: 'openai' } };
    const gs1 = { gatewaySettings: {}, policies: { rules: [] } };
    const price1 = { prices: [] };
    const m1 = manifest('ws-cold', 1, {
      'key:k1': key1,
      'rcfg:cfg-1': rcfg1,
      gs: gs1,
      price: price1,
    });
    await writer.seedFromBootstrap({
      workspaceId: 'ws-cold',
      version: 1,
      signedManifest: signedTestManifest(m1),
      artifacts: {
        keys: { k1: key1 },
        routingConfig: rcfg1,
        gatewaySettings: gs1,
        prices: price1,
      },
    });

    const coldClient = makeClient();
    const cold = new WorkspaceSyncer({
      client: coldClient,
      store: createArtifactStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'cold',
    });
    const directory = await cold.resolveSharedDirectory({ keyHash: 'h1' });
    expect(directory).toEqual({
      workspaceId: 'ws-cold',
      keyId: 'k1',
      version: 1,
    });
    expect(
      await cold.hydrateWorkspaceFromCache(
        directory!.workspaceId,
        directory!.version,
        ctx
      )
    ).toBe(true);
    expect(cold.getKeyInfo('h1')).toEqual({
      workspaceId: 'ws-cold',
      keyId: 'k1',
    });
    expect(cold.getSnapshot('ws-cold')?.version).toBe(1);
    expect(coldClient.fetchDeployments).not.toHaveBeenCalled();
    expect(coldClient.fetchManifest).not.toHaveBeenCalled();
    expect(coldClient.bootstrap).not.toHaveBeenCalled();
  });
});
