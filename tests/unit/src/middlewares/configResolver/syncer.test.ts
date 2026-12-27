import { WorkspaceSyncer } from '../../../../../src/middlewares/configResolver/syncer';
import { createDeploymentStore } from '../../../../../src/middlewares/configResolver/store';
import { createMemorySharedConfigCache } from '../../../../helpers/memorySharedConfigCache';
import {
  setupTestSigningEnv,
  signedTestDeployment,
  testBundle,
} from '../../../../helpers/signing';

function makeClient(overrides: any = {}) {
  return {
    bootstrap: jest.fn(),
    fetchDeployments: jest.fn(),
    fetchDeployment: jest.fn(),
    reportSync: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as any;
}

const ctx = { baseUrl: 'http://cs.local', token: 'tok' };

function bundle(workspaceId: string, overrides: Record<string, any> = {}) {
  return testBundle({ workspaceId, ...overrides });
}

describe('WorkspaceSyncer', () => {
  beforeAll(() => setupTestSigningEnv());

  it('polls only when interval elapsed and swaps on deployment change', async () => {
    let now = 1000;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(),
      pollIntervalMs: 1000,
      now: () => now,
      sharedCache: null,
    });
    const b1 = bundle('ws-1', {
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai' } },
      },
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      version: 1,
      deployment: signedTestDeployment('ws-1', 1, b1),
    });

    now = 1500;
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchDeployments).not.toHaveBeenCalled();

    now = 2500;
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-1': 1 });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchDeployments).toHaveBeenCalledWith(ctx, ['ws-1']);

    now = 4000;
    const b2 = bundle('ws-1', {
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'new' } },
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
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-1': 2 });
    client.fetchDeployment.mockResolvedValueOnce(
      signedTestDeployment('ws-1', 2, b2)
    );
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchDeployment).toHaveBeenCalledWith(ctx, 'ws-1', 2);
    expect(syncer.getSnapshot('ws-1')?.version).toBe(2);
    expect(
      syncer.getSnapshot('ws-1')?.bundle.routingConfigs['cfg-1'].config
    ).toEqual({ provider: 'openai', apiKey: 'new' });
  });

  it('keeps old snapshot when fetch fails', async () => {
    let now = 0;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: null,
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      version: 1,
      deployment: signedTestDeployment('ws-1', 1, bundle('ws-1')),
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
      store: createDeploymentStore(),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: null,
    });
    const b1 = bundle('ws-del', {
      keys: {
        'key-del': {
          keyId: 'key-del',
          keyHash: 'hash-del',
          status: 'active',
          scopes: [],
          defaultRoutingConfigId: null,
          expiresAt: null,
          policies: { rules: [] },
        },
      },
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-del',
      version: 1,
      keyId: 'key-del',
      deployment: signedTestDeployment('ws-del', 1, b1),
    });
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

  it('indexes key hashes from bundles and updates them on deployment', async () => {
    let now = 0;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: null,
    });
    const key = (keyId: string, keyHash: string) => ({
      keyId,
      keyHash,
      status: 'active',
      scopes: [],
      defaultRoutingConfigId: null,
      expiresAt: null,
      policies: { rules: [] },
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-keys',
      version: 1,
      deployment: signedTestDeployment(
        'ws-keys',
        1,
        bundle('ws-keys', {
          keys: {
            k1: key('k1', 'h1'),
            k2: key('k2', 'h2'),
          },
        })
      ),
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
    const b2 = bundle('ws-keys', {
      keys: {
        k1: key('k1', 'h1-new'),
        k3: key('k3', 'h3'),
      },
    });
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-keys': 2 });
    client.fetchDeployment.mockResolvedValueOnce(
      signedTestDeployment('ws-keys', 2, b2)
    );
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
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'leader-1',
    });
    const follower = new WorkspaceSyncer({
      client: followerClient,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'follower-1',
    });
    const key1 = {
      keyId: 'k1',
      keyHash: 'h1',
      status: 'active',
      scopes: [],
      defaultRoutingConfigId: 'cfg-1',
      expiresAt: null,
      policies: { rules: [] },
    };
    const m1 = signedTestDeployment(
      'ws-shared',
      1,
      bundle('ws-shared', {
        keys: { k1: key1 },
        routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
      })
    );
    const boot = {
      workspaceId: 'ws-shared',
      version: 1,
      deployment: m1,
    };
    await leader.seedFromBootstrap(boot);
    await follower.seedFromBootstrap(boot);

    now = 2000;
    const key2 = {
      keyId: 'k1',
      keyHash: 'h1',
      status: 'active',
      scopes: [],
      defaultRoutingConfigId: 'cfg-1',
      expiresAt: null,
      policies: { rules: [] },
    };
    const deployment2 = signedTestDeployment(
      'ws-shared',
      2,
      bundle('ws-shared', {
        keys: { k1: key2 },
        routingConfigs: {
          'cfg-1': { config: { provider: 'openai', apiKey: 'new' } },
        },
      })
    );
    leaderClient.fetchDeployments.mockResolvedValueOnce({ 'ws-shared': 2 });
    leaderClient.fetchDeployment.mockResolvedValueOnce(deployment2);
    await leader.pollDue(ctx);
    expect(leader.getSnapshot('ws-shared')?.version).toBe(2);
    expect(shared.versions.get('ws-shared')).toBe(2);
    expect(shared.keyDirs.get('h1')).toEqual({
      workspaceId: 'ws-shared',
      keyId: 'k1',
    });

    await follower.pollDue(ctx);
    expect(follower.getSnapshot('ws-shared')?.version).toBe(2);
    expect(followerClient.fetchDeployments).not.toHaveBeenCalled();
  });

  it('hydrates a cold pod from shared cache without control plane', async () => {
    let now = 1000;
    const shared = createMemorySharedConfigCache();
    const writerClient = makeClient();
    const writer = new WorkspaceSyncer({
      client: writerClient,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'writer',
    });
    const key1 = {
      keyId: 'k1',
      keyHash: 'h1',
      status: 'active',
      scopes: [],
      defaultRoutingConfigId: 'cfg-1',
      expiresAt: null,
      policies: { rules: [] },
    };
    const deployment = signedTestDeployment(
      'ws-cold',
      1,
      bundle('ws-cold', {
        keys: { k1: key1 },
        routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
      })
    );
    await writer.seedFromBootstrap({
      workspaceId: 'ws-cold',
      version: 1,
      deployment,
    });

    const coldClient = makeClient();
    const cold = new WorkspaceSyncer({
      client: coldClient,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      now: () => now,
      sharedCache: shared,
      instanceId: 'cold',
    });
    const directory = await cold.resolveSharedDirectory({ keyHash: 'h1' });
    expect(directory).toEqual({
      workspaceId: 'ws-cold',
      keyId: 'k1',
    });
    expect(
      await cold.hydrateWorkspaceFromCache(
        directory!.workspaceId,
        undefined,
        ctx
      )
    ).toBe(true);
    expect(cold.getKeyInfo('h1')).toEqual({
      workspaceId: 'ws-cold',
      keyId: 'k1',
    });
    expect(cold.getSnapshot('ws-cold')?.version).toBe(1);
    expect(coldClient.fetchDeployments).not.toHaveBeenCalled();
    expect(coldClient.fetchDeployment).not.toHaveBeenCalled();
    expect(coldClient.bootstrap).not.toHaveBeenCalled();
  });

  it('does not allow shared workspace version to move backward', async () => {
    const shared = createMemorySharedConfigCache();
    expect(await shared.setVersion('ws-version', 3)).toBe(true);
    expect(await shared.setVersion('ws-version', 2)).toBe(false);
    expect(shared.versions.get('ws-version')).toBe(3);
    expect(await shared.setVersion('ws-version', 3)).toBe(true);
    expect(await shared.setVersion('ws-version', 4)).toBe(true);
    expect(shared.versions.get('ws-version')).toBe(4);
  });

  it('rejects stale leader tokens and stale version directory writes', async () => {
    const shared = createMemorySharedConfigCache();
    const staleToken = await shared.acquireLeader('leader-a', 1000);
    expect(staleToken).toBeTruthy();
    shared.leader = null;
    const currentToken = await shared.acquireLeader('leader-b', 1000);
    expect(currentToken).toBeTruthy();
    expect(
      await shared.applyWorkspaceDirectories({
        workspaceId: 'ws-fence',
        version: 3,
        leaderToken: currentToken!,
        keyEntries: [['h-new', 'k1']],
        configIds: ['cfg-new'],
      })
    ).toBe(true);
    expect(shared.versions.get('ws-fence')).toBe(3);
    expect(shared.keyDirs.get('h-new')).toEqual({
      workspaceId: 'ws-fence',
      keyId: 'k1',
    });
    expect(
      await shared.applyWorkspaceDirectories({
        workspaceId: 'ws-fence',
        version: 4,
        leaderToken: staleToken!,
        keyEntries: [['h-stale', 'k-stale']],
        configIds: [],
      })
    ).toBe(false);
    expect(
      await shared.applyWorkspaceDirectories({
        workspaceId: 'ws-fence',
        version: 2,
        leaderToken: currentToken!,
        keyEntries: [],
        configIds: [],
      })
    ).toBe(false);
    expect(shared.versions.get('ws-fence')).toBe(3);
    expect(shared.keyDirs.has('h-new')).toBe(true);
    expect(shared.keyDirs.has('h-stale')).toBe(false);
  });
});
