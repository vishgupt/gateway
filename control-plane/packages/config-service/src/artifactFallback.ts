import {
  ArtifactStore,
  ArtifactType,
  CompiledPolicyRule,
  WorkspaceManifest,
  compileRoutingConfigArtifact,
  compileEnforcementsArtifact,
  compileKeyArtifact,
  compilePriceArtifact,
  decryptJson,
  toCompiledPolicyRule,
} from '@gateway/control-schema';

type Query = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;

export async function getManifestWithFallback(
  store: ArtifactStore,
  query: Query,
  workspaceId: string,
  release: number
): Promise<WorkspaceManifest | null> {
  const cached = await store.getManifest(workspaceId, release);
  if (cached) return cached;
  const res = await query(
    'SELECT manifest FROM release_manifests WHERE workspace_id = $1 AND release = $2',
    [workspaceId, release]
  );
  const manifest = res.rows[0]?.manifest ?? null;
  if (!manifest) return null;
  await store.putManifest(workspaceId, release, manifest);
  return manifest;
}

async function loadWorkspaceRules(
  query: Query,
  workspaceId: string
): Promise<CompiledPolicyRule[]> {
  const res = await query(
    `SELECT r.id, r.policy_id, r.metric, r."window", r.limit_amount
     FROM policy_rules r
     JOIN policy_bindings b ON b.policy_id = r.policy_id
     WHERE b.entity_type = 'workspace' AND b.entity_id = $1`,
    [workspaceId]
  );
  return res.rows.map((r: any) => toCompiledPolicyRule(r, 'workspace'));
}

async function loadKeyRules(
  query: Query,
  workspaceId: string,
  keyId: string
): Promise<CompiledPolicyRule[]> {
  const res = await query(
    `SELECT r.id, r.policy_id, r.metric, r."window", r.limit_amount
     FROM policy_rules r
     JOIN policy_bindings b ON b.policy_id = r.policy_id
     WHERE b.entity_type = 'api_key' AND b.entity_id = $2
       AND b.entity_id IN (SELECT id FROM api_keys WHERE workspace_id = $1)`,
    [workspaceId, keyId]
  );
  return res.rows.map((r: any) => toCompiledPolicyRule(r, 'key'));
}

export async function rebuildArtifact(
  query: Query,
  store: ArtifactStore,
  workspaceId: string,
  type: ArtifactType,
  id: string,
  version: number
): Promise<any | null> {
  if (type === 'rcfg') {
    const cfgRes = await query(
      `SELECT c.id, cv.config
       FROM routing_configs c
       JOIN routing_config_versions cv ON cv.id = c.current_version_id
       WHERE c.workspace_id = $1 AND c.id = $2 AND c.deleted_at IS NULL`,
      [workspaceId, id]
    );
    const row = cfgRes.rows[0];
    if (!row) return null;
    const providerLookup = async (slug: string) => {
      const pRes = await query(
        "SELECT provider_type, credentials_ciphertext FROM providers WHERE workspace_id = $1 AND slug = $2 AND status = 'active'",
        [workspaceId, slug.startsWith('@') ? slug : `@${slug}`]
      );
      const p = pRes.rows[0];
      if (!p) return null;
      return {
        providerType: p.provider_type as string,
        credentials: decryptJson<Record<string, any>>(p.credentials_ciphertext),
      };
    };
    const artifact = await compileRoutingConfigArtifact({
      workspaceId,
      routingConfigId: id,
      artifactVersion: version,
      config: row.config,
      providerLookup,
    });
    await store.putArtifact('rcfg', id, version, artifact);
    return artifact;
  }

  if (type === 'key') {
    const kRes = await query(
      'SELECT * FROM api_keys WHERE workspace_id = $1 AND id = $2',
      [workspaceId, id]
    );
    const keyRow = kRes.rows[0];
    if (!keyRow) return null;
    const [keyRules, workspaceRules] = await Promise.all([
      loadKeyRules(query, workspaceId, id),
      loadWorkspaceRules(query, workspaceId),
    ]);
    const artifact = compileKeyArtifact({
      workspaceId,
      keyId: keyRow.id,
      artifactVersion: version,
      status: keyRow.status === 'active' ? 'active' : 'revoked',
      scopes: keyRow.scopes ?? [],
      defaultRoutingConfigId: keyRow.default_routing_config_id,
      expiresAt: keyRow.expires_at
        ? new Date(keyRow.expires_at).toISOString()
        : null,
      policies: { rules: [...keyRules, ...workspaceRules] },
    });
    await store.putArtifact('key', id, version, artifact);
    return artifact;
  }

  if (type === 'enf') {
    const wsRes = await query(
      'SELECT enforcements FROM workspaces WHERE id = $1',
      [workspaceId]
    );
    if (!wsRes.rows[0]) return null;
    const workspaceRules = await loadWorkspaceRules(query, workspaceId);
    const artifact = compileEnforcementsArtifact({
      workspaceId,
      artifactVersion: version,
      enforcements: wsRes.rows[0].enforcements ?? {},
      policies: { rules: workspaceRules },
    });
    await store.putArtifact('enf', workspaceId, version, artifact);
    return artifact;
  }

  if (type === 'price') {
    const pRes = await query(
      'SELECT provider, model, input_cost_per_million, output_cost_per_million FROM model_prices WHERE workspace_id = $1',
      [workspaceId]
    );
    const artifact = compilePriceArtifact({
      workspaceId,
      artifactVersion: version,
      prices: pRes.rows,
    });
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
