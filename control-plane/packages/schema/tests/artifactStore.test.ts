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

    const signedManifest = {
      manifest: {
        protocolVersion: 1 as const,
        workspaceId: 'ws1',
        version: 3,
        routingConfigs: { c1: { version: 3, sha256: 'x' } },
        keys: {},
        gatewaySettings: { version: 3, sha256: 'y' },
        prices: { version: 3, sha256: 'z' },
      },
      signature: { alg: 'ed25519' as const, keyId: 'k1', value: 'sig' },
    };
    await store.putManifest('ws1', 3, signedManifest);
    expect(
      (await store.getManifest('ws1', 3))?.manifest.routingConfigs
    ).toEqual({ c1: { version: 3, sha256: 'x' } });

    await store.setDeploymentVersion('ws1', 3);
    expect(await store.getDeploymentVersion('ws1')).toBe(3);
  });
});
