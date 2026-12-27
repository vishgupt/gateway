import {
  DeploymentStore,
  MANIFEST_PROTOCOL_VERSION,
  SignedDeployment,
  WorkspaceManifest,
  bundleSha256,
  compileDeploymentBundleFromSnapshot,
  deploymentBundleRedisKey,
} from '@gateway/control-schema';

type Query = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;

function isValidSignedDeployment(
  value: any,
  workspaceId: string,
  version: number
): value is SignedDeployment {
  if (!value || typeof value !== 'object') return false;
  const { manifest, bundle, signature } = value;
  if (!manifest || !bundle || !signature) return false;
  if (manifest.protocolVersion !== MANIFEST_PROTOCOL_VERSION) return false;
  if (
    manifest.workspaceId !== workspaceId ||
    Number(manifest.version) !== version
  ) {
    return false;
  }
  if (bundle.workspaceId !== workspaceId) return false;
  if (signature.alg !== 'ed25519') return false;
  if (typeof signature.keyId !== 'string' || !signature.keyId) return false;
  if (typeof signature.value !== 'string' || !signature.value) return false;
  try {
    if (bundleSha256(bundle) !== manifest.bundleSha256) return false;
  } catch {
    return false;
  }
  return true;
}

export async function getDeploymentWithFallback(
  store: DeploymentStore | undefined,
  query: Query,
  workspaceId: string,
  version: number
): Promise<SignedDeployment | null> {
  if (store) {
    try {
      const cached = await store.getDeployment(workspaceId, version);
      if (cached) {
        if (isValidSignedDeployment(cached, workspaceId, version)) {
          return cached;
        }
        await store
          .delete(deploymentBundleRedisKey(workspaceId, version))
          .catch(() => {});
      }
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
  if (!isValidSignedDeployment(signed, workspaceId, version)) {
    throw new Error('deployment_invalid');
  }
  if (store) {
    try {
      await store.putDeployment(workspaceId, version, signed);
    } catch {
      // best effort cache populate
    }
  }
  return signed;
}
