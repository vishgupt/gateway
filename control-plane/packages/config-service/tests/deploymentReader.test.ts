import { getDeployment } from '../src/deploymentReader';
import {
  signedTestDeployment,
  testBundle,
} from '../../../../tests/helpers/signing';

function deploymentRow(deployment: any) {
  return {
    manifest: deployment.manifest,
    bundle: deployment.bundle,
    manifest_key_id: deployment.signature.keyId,
    manifest_signature: deployment.signature.value,
  };
}

describe('config service deployment reader', () => {
  it('reads finalized signed deployments directly from Postgres', async () => {
    const bundle = testBundle({
      workspaceId: 'ws-1',
      routingConfigs: { 'cfg-1': { config: { provider: 'openai' } } },
    });
    const deployment = signedTestDeployment('ws-1', 2, bundle);
    let sqlSeen = '';
    const query = async (sql: string) => {
      sqlSeen = sql;
      return { rows: [deploymentRow(deployment)] };
    };
    const out = await getDeployment(query, 'ws-1', 2);
    expect(out).toEqual(deployment);
    expect(sqlSeen).toContain("status = 'created'");
  });

  it('returns null when no finalized deployment row exists', async () => {
    expect(
      await getDeployment(async () => ({ rows: [] }), 'ws-missing', 1)
    ).toBeNull();
  });

  it('rejects a stored bundle that does not match the manifest hash', async () => {
    const bundle = testBundle({ workspaceId: 'ws-bad' });
    const deployment = signedTestDeployment('ws-bad', 1, bundle);
    const query = async () => ({
      rows: [
        deploymentRow({
          ...deployment,
          bundle: { ...bundle, workspaceId: 'ws-other' },
        }),
      ],
    });
    await expect(getDeployment(query, 'ws-bad', 1)).rejects.toThrow(
      'deployment_bundle_hash_mismatch'
    );
  });

  it('rejects an invalid stored manifest identity or protocol', async () => {
    const bundle = testBundle({ workspaceId: 'ws-invalid' });
    const deployment = signedTestDeployment('ws-invalid', 1, bundle);
    const query = async () => ({
      rows: [
        deploymentRow({
          ...deployment,
          manifest: { ...deployment.manifest, protocolVersion: 1 },
        }),
      ],
    });
    await expect(getDeployment(query, 'ws-invalid', 1)).rejects.toThrow(
      'deployment_invalid'
    );
  });
});
