import {
  ArtifactStore,
  ArtifactType,
  WorkspaceManifest,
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
): Promise<WorkspaceManifest | null> {
  const cached = await store.getManifest(workspaceId, version);
  if (cached) return cached;
  const res = await query(
    `SELECT manifest FROM workspace_deployments
     WHERE workspace_id = $1 AND version = $2 AND manifest IS NOT NULL`,
    [workspaceId, version]
  );
  const manifest = res.rows[0]?.manifest ?? null;
  if (!manifest) return null;
  await store.putManifest(workspaceId, version, manifest);
  return manifest;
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
