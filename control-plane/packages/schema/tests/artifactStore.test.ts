import {
  createArtifactStore,
  createMemoryKeyValue,
} from '../src/artifactStore';

describe('artifact store', () => {
  it('round-trips versioned artifacts, manifests and deployment pointer', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putArtifact('rcfg', 'c1', 3, { routingConfigId: 'rcfg-1' });
    expect(await store.getArtifact('rcfg', 'c1', 3)).toEqual({
      routingConfigId: 'rcfg-1',
    });
    expect(await store.getArtifact('rcfg', 'c1', 2)).toBeNull();

    await store.putManifest('ws1', 3, {
      workspaceId: 'ws1',
      version: 3,
      routingConfigs: { c1: 3 },
      keys: {},
      gatewaySettings: null,
      prices: null,
    });
    expect((await store.getManifest('ws1', 3))?.routingConfigs).toEqual({
      c1: 3,
    });

    await store.setDeploymentVersion('ws1', 3);
    expect(await store.getDeploymentVersion('ws1')).toBe(3);
  });
});
