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
    fetchActiveDeployments: jest.fn(),
    fetchDeployment: jest.fn(),
    reportSync: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as any;
}

const ctx = { baseUrl: 'http://cs.local', token: 'tok' };

function bundle(workspaceId: string, overrides: Record<string, any> = {}) {
  return testBundle({ workspaceId, ...overrides });
}

async function applySeed(
  syncer: WorkspaceSyncer,
  client: any,
  workspaceId: string,
  version: number,
  b: any
) {
  const deployment = signedTestDeployment(workspaceId, version, b);
  client.fetchDeployment.mockResolvedValueOnce(deployment);
  await syncer.applyDeployment(workspaceId, version, ctx);
}

describe('WorkspaceSyncer', () => {
  beforeAll(() => setupTestSigningEnv());

  it('applies deployments and keeps old snapshot when fetch fails', async () => {
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(),
      pollIntervalMs: 1000,
      sharedCache: null,
    });
    await applySeed(
      syncer,
      client,
      'ws-1',
      1,
      bundle('ws-1', {
        routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
      })
    );
    expect(syncer.getSnapshot('ws-1')?.version).toBe(1);

    client.fetchDeployment.mockRejectedValueOnce(new Error('down'));
    await expect(syncer.applyDeployment('ws-1', 2, ctx)).rejects.toThrow(
      'down'
    );
    expect(syncer.getSnapshot('ws-1')?.version).toBe(1);
  });

  it('discovers all active deployments and evicts removed workspaces', async () => {
    const client = makeClient();
    const shared = createMemorySharedConfigCache();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(shared),
      pollIntervalMs: 1000,
      sharedCache: shared,
      instanceId: 'leader',
    });
    client.fetchActiveDeployments.mockResolvedValueOnce({
      'ws-a': 1,
      'ws-b': 2,
    });
    client.fetchDeployment
      .mockResolvedValueOnce(
        signedTestDeployment(
          'ws-a',
          1,
          bundle('ws-a', {
            keys: {
              ka: {
                keyId: 'ka',
                keyHash: 'hash-a',
                status: 'active',
                scopes: [],
                defaultRoutingConfigId: null,
                expiresAt: null,
                policies: { rules: [] },
              },
            },
            routingConfigs: { 'cfg-a': { config: { provider: 'openai' } } },
          })
        )
      )
      .mockResolvedValueOnce(
        signedTestDeployment(
          'ws-b',
          2,
          bundle('ws-b', {
            keys: {
              kb: {
                keyId: 'kb',
                keyHash: 'hash-b',
                status: 'active',
                scopes: [],
                defaultRoutingConfigId: null,
                expiresAt: null,
                policies: { rules: [] },
              },
            },
            routingConfigs: { 'cfg-b': { config: { provider: 'openai' } } },
          })
        )
      );
    await syncer.pollDue(ctx);
    expect(syncer.getSnapshot('ws-a')?.version).toBe(1);
    expect(syncer.getSnapshot('ws-b')?.version).toBe(2);
    expect(await shared.getKeyDirectory('hash-a')).toEqual({
      workspaceId: 'ws-a',
      keyId: 'ka',
    });
    expect(await shared.getConfigDirectory('cfg-b')).toEqual({
      workspaceId: 'ws-b',
    });
    expect(await shared.getDirectoryReadiness()).toEqual({
      syncedAt: expect.any(Number),
      workspaceCount: 2,
    });

    client.fetchActiveDeployments.mockResolvedValueOnce({ 'ws-b': 2 });
    await syncer.pollDue(ctx);
    expect(syncer.getSnapshot('ws-a')).toBeNull();
    expect(syncer.getSnapshot('ws-b')?.version).toBe(2);
    expect(await shared.getKeyDirectory('hash-a')).toBeNull();
    expect(await shared.getVersion('ws-a')).toBe(0);
  });

  it('rehydrates shared cache from local snapshot when Redis lost directories', async () => {
    const client = makeClient();
    const shared = createMemorySharedConfigCache();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(shared),
      pollIntervalMs: 1000,
      sharedCache: shared,
      instanceId: 'leader',
    });
    const b = bundle('ws-repair', {
      keys: {
        kr: {
          keyId: 'kr',
          keyHash: 'hash-r',
          status: 'active',
          scopes: [],
          defaultRoutingConfigId: null,
          expiresAt: null,
          policies: { rules: [] },
        },
      },
    });
    await applySeed(syncer, client, 'ws-repair', 1, b);
    await shared.deleteWorkspace('ws-repair');
    expect(await shared.getVersion('ws-repair')).toBe(0);
    client.fetchActiveDeployments.mockResolvedValueOnce({ 'ws-repair': 1 });
    await syncer.pollDue(ctx);
    expect(await shared.getVersion('ws-repair')).toBe(1);
    expect(await shared.getKeyDirectory('hash-r')).toEqual({
      workspaceId: 'ws-repair',
      keyId: 'kr',
    });
    expect(client.fetchDeployment).toHaveBeenCalledTimes(1);
  });

  it('elects one leader and updates followers from shared Redis cache', async () => {
    const shared = createMemorySharedConfigCache();
    const leaderClient = makeClient();
    const followerClient = makeClient();
    const leader = new WorkspaceSyncer({
      client: leaderClient,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      sharedCache: shared,
      instanceId: 'leader-1',
    });
    const follower = new WorkspaceSyncer({
      client: followerClient,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      sharedCache: shared,
      instanceId: 'follower-1',
    });
    const key = {
      keyId: 'k1',
      keyHash: 'h1',
      status: 'active',
      scopes: [],
      defaultRoutingConfigId: 'cfg-1',
      expiresAt: null,
      policies: { rules: [] },
    };
    const b1 = bundle('ws-shared', {
      keys: { k1: key },
      routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
    });
    await applySeed(leader, leaderClient, 'ws-shared', 1, b1);
    await applySeed(follower, followerClient, 'ws-shared', 1, b1);

    const b2 = bundle('ws-shared', {
      keys: { k1: key },
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'new' } },
      },
    });
    const deployment2 = signedTestDeployment('ws-shared', 2, b2);
    leaderClient.fetchActiveDeployments.mockResolvedValueOnce({
      'ws-shared': 2,
    });
    leaderClient.fetchDeployment.mockResolvedValueOnce(deployment2);
    await leader.pollDue(ctx);
    expect(leader.getSnapshot('ws-shared')?.version).toBe(2);
    expect(shared.versions.get('ws-shared')).toBe(2);

    await follower.pollDue(ctx);
    expect(follower.getSnapshot('ws-shared')?.version).toBe(2);
    expect(followerClient.fetchActiveDeployments).not.toHaveBeenCalled();
  });

  it('hydrates a cold pod from shared cache and fetches content when L2 bundle is missing', async () => {
    const shared = createMemorySharedConfigCache();
    const writerClient = makeClient();
    const writer = new WorkspaceSyncer({
      client: writerClient,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      sharedCache: shared,
      instanceId: 'writer',
    });
    const key = {
      keyId: 'k1',
      keyHash: 'h1',
      status: 'active',
      scopes: [],
      defaultRoutingConfigId: 'cfg-1',
      expiresAt: null,
      policies: { rules: [] },
    };
    await applySeed(
      writer,
      writerClient,
      'ws-cold',
      1,
      bundle('ws-cold', {
        keys: { k1: key },
        routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
      })
    );

    const coldClient = makeClient();
    const cold = new WorkspaceSyncer({
      client: coldClient,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      sharedCache: shared,
      instanceId: 'cold',
    });
    expect(await cold.resolveSharedDirectory({ keyHash: 'h1' })).toEqual({
      workspaceId: 'ws-cold',
      keyId: 'k1',
    });
    expect(await cold.hydrateWorkspaceFromCache('ws-cold')).toBe(true);
    expect(cold.getKeyInfo('h1')).toEqual({
      workspaceId: 'ws-cold',
      keyId: 'k1',
    });
    expect(cold.getSnapshot('ws-cold')?.version).toBe(1);

    const cleanupStore = createDeploymentStore(shared);
    await cleanupStore.delete?.('deployment:ws-cold:1');
    const cold2Client = makeClient();
    const cold2 = new WorkspaceSyncer({
      client: cold2Client,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      sharedCache: shared,
      instanceId: 'cold-2',
    });
    const deployment = signedTestDeployment(
      'ws-cold',
      1,
      bundle('ws-cold', {
        keys: { k1: key },
        routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
      })
    );
    cold2Client.fetchDeployment.mockResolvedValueOnce(deployment);
    expect(await cold2.hydrateWorkspaceWithFallback('ws-cold', ctx)).toBe(true);
    expect(cold2.getSnapshot('ws-cold')?.version).toBe(1);
    expect(cold2Client.fetchDeployment).toHaveBeenCalledWith(ctx, 'ws-cold', 1);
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

  it('evicts local snapshots when a follower observes a workspace tombstone', async () => {
    const shared = createMemorySharedConfigCache();
    const client = makeClient();
    const follower = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(shared),
      pollIntervalMs: 100,
      sharedCache: shared,
      instanceId: 'follower',
    });
    const key = {
      keyId: 'k1',
      keyHash: 'h1',
      status: 'active',
      scopes: [],
      defaultRoutingConfigId: null,
      expiresAt: null,
      policies: { rules: [] },
    };
    await applySeed(
      follower,
      client,
      'ws-tombstone',
      1,
      bundle('ws-tombstone', { keys: { k1: key } })
    );
    expect(follower.getKeyInfo('h1')).toBeDefined();

    shared.leader = 'leader:1';
    await shared.deleteWorkspace('ws-tombstone', 'leader:1');
    shared.leader = 'other-leader:2';
    await follower.pollDue(ctx);
    expect(follower.getSnapshot('ws-tombstone')).toBeNull();
    expect(follower.getKeyInfo('h1')).toBeUndefined();
    expect(await shared.getVersion('ws-tombstone')).toBe(0);
  });

  it('does not allow shared workspace version to move backward', async () => {
    const shared = createMemorySharedConfigCache();
    expect(await shared.setVersion('ws-version', 3)).toBe(true);
    expect(await shared.setVersion('ws-version', 2)).toBe(false);
    expect(shared.versions.get('ws-version')).toBe(3);
    expect(await shared.setVersion('ws-version', 4)).toBe(true);
    expect(shared.versions.get('ws-version')).toBe(4);
  });

  it('deduplicates concurrent content fetches for the same workspace/version', async () => {
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(),
      pollIntervalMs: 1000,
      sharedCache: null,
    });
    const b = bundle('ws-sf', {
      routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
    });
    const dep = signedTestDeployment('ws-sf', 1, b);
    let calls = 0;
    client.fetchDeployment.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            calls += 1;
            resolve(dep);
          }, 10);
        })
    );
    await Promise.all([
      syncer.applyDeployment('ws-sf', 1, ctx),
      syncer.applyDeployment('ws-sf', 1, ctx),
    ]);
    expect(calls).toBe(1);
    expect(syncer.getSnapshot('ws-sf')?.version).toBe(1);
  });

  it('does not mark directories ready when a shared write fails', async () => {
    const shared = createMemorySharedConfigCache();
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(shared),
      pollIntervalMs: 1000,
      sharedCache: shared,
      instanceId: 'leader',
    });
    const b = bundle('ws-fail', {
      keys: {
        k1: {
          keyId: 'k1',
          keyHash: 'h1',
          status: 'active',
          scopes: [],
          defaultRoutingConfigId: null,
          expiresAt: null,
          policies: { rules: [] },
        },
      },
    });
    (shared as any).applyWorkspaceDirectories = jest
      .fn()
      .mockRejectedValue(new Error('redis down'));
    client.fetchActiveDeployments.mockResolvedValueOnce({ 'ws-fail': 1 });
    client.fetchDeployment.mockResolvedValueOnce(
      signedTestDeployment('ws-fail', 1, b)
    );
    await syncer.pollDue(ctx);
    expect(syncer.getSnapshot('ws-fail')?.version).toBe(1);
    expect(await shared.getDirectoryReadiness()).toBeNull();
  });

  it('does not block deployment apply on a slow sync report', async () => {
    const client = makeClient();
    client.reportSync.mockImplementation(() => new Promise(() => {}));
    const syncer = new WorkspaceSyncer({
      client,
      store: createDeploymentStore(),
      pollIntervalMs: 1000,
      sharedCache: null,
    });
    client.fetchDeployment.mockResolvedValueOnce(
      signedTestDeployment('ws-report', 1, bundle('ws-report'))
    );
    await expect(syncer.applyDeployment('ws-report', 1, ctx)).resolves.toBe(
      true
    );
    expect(syncer.getSnapshot('ws-report')?.version).toBe(1);
  });
});
