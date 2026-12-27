import {
  ArtifactStore,
  ArtifactType,
  SignedManifest,
  WorkspaceSnapshot,
  compileGatewaySettingsFromSnapshot,
  compileKeyFromSnapshot,
  compilePriceFromSnapshot,
  compileRoutingConfigFromSnapshot,
} from '@gateway/control-schema';

type Query = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;

export async function getManifestWithFallback(
  store: ArtifactStore,
  query: Query,
  workspaceId: string,
  version: number
): Promise<SignedManifest | null> {
  const cached = await store.getManifest(workspaceId, version);
  if (cached) return cached;
  const res = await query(
    `SELECT manifest, manifest_key_id, manifest_signature
     FROM workspace_deployments
     WHERE workspace_id = $1 AND version = $2 AND manifest IS NOT NULL`,
    [workspaceId, version]
  );
  const row = res.rows[0];
  if (!row?.manifest || !row.manifest_key_id || !row.manifest_signature) {
    return null;
  }
  const signed: SignedManifest = {
    manifest: row.manifest,
    signature: {
      alg: 'ed25519',
      keyId: row.manifest_key_id,
      value: row.manifest_signature,
    },
  };
  await store.putManifest(workspaceId, version, signed);
  return signed;
}

async function getDeploymentSnapshot(
  query: Query,
  workspaceId: string,
  version: number
): Promise<WorkspaceSnapshot | null> {
  const res = await query(
    `SELECT source_snapshot FROM workspace_deployments
     WHERE workspace_id = $1 AND version = $2`,
    [workspaceId, version]
  );
  return res.rows[0]?.source_snapshot ?? null;
}

export async function rebuildArtifact(
  query: Query,
  store: ArtifactStore,
  workspaceId: string,
  type: ArtifactType,
  id: string,
  version: number
): Promise<any | null> {
  const snapshot = await getDeploymentSnapshot(query, workspaceId, version);
  if (!snapshot) return null;

  if (type === 'rcfg') {
    const artifact = await compileRoutingConfigFromSnapshot(
      snapshot,
      id,
      version
    );
    if (!artifact) return null;
    await store.putArtifact('rcfg', id, version, artifact);
    return artifact;
  }

  if (type === 'key') {
    const artifact = compileKeyFromSnapshot(snapshot, id, version);
    if (!artifact) return null;
    await store.putArtifact('key', id, version, artifact);
    return artifact;
  }

  if (type === 'gs') {
    const artifact = compileGatewaySettingsFromSnapshot(snapshot, version);
    await store.putArtifact('gs', workspaceId, version, artifact);
    return artifact;
  }

  if (type === 'price') {
    const artifact = compilePriceFromSnapshot(snapshot, version);
    await store.putArtifact('price', workspaceId, version, artifact);
    return artifact;
  }

  return null;
}

export async function getArtifactWithFallback(
  store: ArtifactStore,
  query: Query,
  workspaceId: string,
  type: ArtifactType,
  id: string,
  version: number
): Promise<any | null> {
  const cached = await store.getArtifact(type, id, version);
  if (cached) return cached;
  return rebuildArtifact(query, store, workspaceId, type, id, version);
}
