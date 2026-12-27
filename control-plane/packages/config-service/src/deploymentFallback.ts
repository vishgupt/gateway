import {
  DeploymentStore,
  SignedDeployment,
  WorkspaceManifest,
  bundleSha256,
  compileDeploymentBundleFromSnapshot,
} from '@gateway/control-schema';

type Query = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;

export async function getDeploymentWithFallback(
  store: DeploymentStore | undefined,
  query: Query,
  workspaceId: string,
  version: number
): Promise<SignedDeployment | null> {
  if (store) {
    try {
      const cached = await store.getDeployment(workspaceId, version);
      if (cached) return cached;
    } catch {
      // cache is optional; fall through to the deployment row
    }
  }
  const res = await query(
    `SELECT manifest, bundle, source_snapshot,
            manifest_key_id, manifest_signature
     FROM workspace_deployments
     WHERE workspace_id = $1 AND version = $2
       AND status IN ('active', 'superseded')`,
    [workspaceId, version]
  );
  const row = res.rows[0];
  if (!row?.manifest || !row.manifest_key_id || !row.manifest_signature) {
    return null;
  }
  const manifest = row.manifest as WorkspaceManifest;
  let bundle = row.bundle;
  if (!bundle && row.source_snapshot) {
    bundle = await compileDeploymentBundleFromSnapshot(row.source_snapshot);
  }
  if (!bundle) return null;
  if (
    bundle.workspaceId !== workspaceId ||
    bundleSha256(bundle) !== manifest.bundleSha256
  ) {
    throw new Error('deployment_bundle_hash_mismatch');
  }
  const signed: SignedDeployment = {
    manifest,
    bundle,
    signature: {
      alg: 'ed25519',
      keyId: row.manifest_key_id,
      value: row.manifest_signature,
    },
  };
  if (store) {
    try {
      await store.putDeployment(workspaceId, version, signed);
    } catch {
      // best effort cache populate
    }
  }
  return signed;
}
