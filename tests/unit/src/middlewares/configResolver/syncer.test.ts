import { WorkspaceSyncer } from '../../../../../src/middlewares/configResolver/syncer';
import { createArtifactStore } from '../../../../../src/middlewares/configResolver/store';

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

describe('WorkspaceSyncer', () => {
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
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      version: 1,
      manifest: {
        workspaceId: 'ws-1',
        version: 1,
        routingConfigs: { 'cfg-1': 1 },
        keys: {},
        gatewaySettings: null,
      },
      artifacts: {
        routingConfig: {
          routingConfigId: 'cfg-1',
          config: { provider: 'openai' },
        },
      },
    });

    // Within interval: no poll.
    now = 1500;
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchDeployments).not.toHaveBeenCalled();

    // After interval: version unchanged -> just updates timestamp.
    now = 2500;
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-1': 1 });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchDeployments).toHaveBeenCalledWith(ctx, ['ws-1']);

    // Next interval: version 2 -> manifest fetched, diff pulls only rcfg-1@2.
    now = 4000;
    client.fetchDeployments.mockResolvedValueOnce({ 'ws-1': 2 });
    client.fetchManifest.mockResolvedValueOnce({
      workspaceId: 'ws-1',
      version: 2,
      routingConfigs: { 'cfg-1': 2 },
      keys: {},
      gatewaySettings: null,
      prices: 2,
    });
    client.fetchArtifactsBatch.mockResolvedValueOnce({
      'rcfg:cfg-1:2': {
        routingConfigId: 'cfg-1',
        config: { provider: 'openai', apiKey: 'new' },
      },
      'price:ws-1:2': {
        prices: [
          {
            provider: 'openai',
            model: 'gpt-4o',
            inputCostPerMillion: 1,
            outputCostPerMillion: 2,
          },
        ],
      },
    });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchArtifactsBatch).toHaveBeenCalledWith(ctx, 'ws-1', [
      { type: 'rcfg', id: 'cfg-1', version: 2 },
      { type: 'price', id: 'ws-1', version: 2 },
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
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      version: 1,
      manifest: {
        workspaceId: 'ws-1',
        version: 1,
        routingConfigs: {},
        keys: {},
        gatewaySettings: null,
      },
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
    await syncer.seedFromBootstrap(
      {
        workspaceId: 'ws-del',
        version: 1,
        keyId: 'key-del',
        manifest: {
          workspaceId: 'ws-del',
          version: 1,
          routingConfigs: {},
          keys: { 'key-del': 1 },
          gatewaySettings: null,
        },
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
});
