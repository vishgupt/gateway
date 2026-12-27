import {
  createDeploymentStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { getDeploymentWithFallback } from '../src/deploymentFallback';
import {
  signedTestDeployment,
  testBundle,
} from '../../../../tests/helpers/signing';

describe('config service postgres fallback', () => {
  it('loads a signed deployment from the deployment row and caches it', async () => {
    const store = createDeploymentStore(createMemoryKeyValue());
    const bundle = testBundle({
      workspaceId: 'ws-1',
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'sk' } },
      },
      keys: {
        'key-1': {
          keyId: 'key-1',
          keyHash: 'hash-1',
          status: 'active',
          scopes: [],
          defaultRoutingConfigId: 'cfg-1',
          expiresAt: null,
          policies: { rules: [] },
        },
      },
    });
    const deployment = signedTestDeployment('ws-1', 2, bundle);
    const query = async (sql: string) => {
      if (sql.includes('FROM workspace_deployments')) {
        return {
          rows: [
            {
              manifest: deployment.manifest,
              bundle: deployment.bundle,
              source_snapshot: null,
              manifest_key_id: deployment.signature.keyId,
              manifest_signature: deployment.signature.value,
            },
          ],
        };
      }
      return { rows: [] };
    };

    const out = await getDeploymentWithFallback(store, query, 'ws-1', 2);
    expect(out).toEqual(deployment);
    expect(await store.getDeployment('ws-1', 2)).toEqual(deployment);
    expect(
      await getDeploymentWithFallback(
        store,
        async () => ({ rows: [] }),
        'ws-missing',
        1
      )
    ).toBeNull();
  });

  it('rejects a stored bundle that does not match the manifest hash', async () => {
    const bundle = testBundle({ workspaceId: 'ws-bad' });
    const deployment = signedTestDeployment('ws-bad', 1, bundle);
    const query = async () => ({
      rows: [
        {
          manifest: deployment.manifest,
          bundle: { ...bundle, workspaceId: 'ws-other' },
          source_snapshot: null,
          manifest_key_id: deployment.signature.keyId,
          manifest_signature: deployment.signature.value,
        },
      ],
    });
    await expect(
      getDeploymentWithFallback(undefined, query, 'ws-bad', 1)
    ).rejects.toThrow('deployment_bundle_hash_mismatch');
  });

  it('queries only finalized deployments for DB fallback', async () => {
    let seenSql = '';
    const query = async (sql: string) => {
      seenSql = sql;
      return { rows: [] };
    };
    expect(
      await getDeploymentWithFallback(undefined, query, 'ws-pending', 1)
    ).toBeNull();
    expect(seenSql).toContain("status IN ('active', 'superseded')");
  });

  it('discards a corrupt cached deployment and rebuilds from the DB row', async () => {
    const store = createDeploymentStore(createMemoryKeyValue());
    const bundle = testBundle({
      workspaceId: 'ws-corrupt',
      routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
    });
    const valid = signedTestDeployment('ws-corrupt', 2, bundle);
    const corrupt = {
      ...valid,
      bundle: { ...bundle, workspaceId: 'ws-other' },
    };
    await store.putDeployment('ws-corrupt', 2, corrupt as any);
    const query = async () => ({
      rows: [
        {
          manifest: valid.manifest,
          bundle: valid.bundle,
          source_snapshot: null,
          manifest_key_id: valid.signature.keyId,
          manifest_signature: valid.signature.value,
        },
      ],
    });

    const result = await getDeploymentWithFallback(
      store,
      query,
      'ws-corrupt',
      2
    );
    expect(result).toEqual(valid);
    expect(await store.getDeployment('ws-corrupt', 2)).toEqual(valid);
  });

  it('returns null when the cache is corrupt and the DB row is missing', async () => {
    const store = createDeploymentStore(createMemoryKeyValue());
    const bundle = testBundle({ workspaceId: 'ws-corrupt-missing' });
    const valid = signedTestDeployment('ws-corrupt-missing', 1, bundle);
    const corrupt = { ...valid, manifest: { ...valid.manifest, version: 9 } };
    await store.putDeployment('ws-corrupt-missing', 1, corrupt as any);
    const result = await getDeploymentWithFallback(
      store,
      async () => ({ rows: [] }),
      'ws-corrupt-missing',
      1
    );
    expect(result).toBeNull();
    expect(await store.getDeployment('ws-corrupt-missing', 1)).toBeNull();
  });
});
