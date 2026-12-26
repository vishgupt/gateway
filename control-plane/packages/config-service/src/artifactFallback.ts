import {
  ArtifactStore,
  ArtifactType,
  WorkspaceManifest,
  compileRoutingConfigArtifact,
  compileGatewaySettingsArtifact,
  compileKeyArtifact,
  compilePriceArtifact,
  decryptJson,
  effectivePolicyRules,
  resolveGatewaySettings,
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

async function loadEffectiveRules(
  query: Query,
  workspaceId: string
): Promise<ReturnType<typeof effectivePolicyRules>> {
  const policiesRes = await query(
    `SELECT id, metric, "window", limit_amount, conditions, status
     FROM policies
     WHERE workspace_id = $1`,
    [workspaceId]
  );
  const keysRes = await query(
    'SELECT id FROM api_keys WHERE workspace_id = $1',
    [workspaceId]
  );
  return effectivePolicyRules(
    policiesRes.rows,
    keysRes.rows.map((r: any) => r.id)
  );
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
    const { workspaceRules, keyRules } = await loadEffectiveRules(
      query,
      workspaceId
    );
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
      policies: { rules: [...(keyRules[id] ?? []), ...workspaceRules] },
    });
    await store.putArtifact('key', id, version, artifact);
    return artifact;
  }

  if (type === 'gs') {
    const wsRes = await query(
      `SELECT w.gateway_settings AS workspace_settings,
              o.gateway_settings AS org_settings
       FROM workspaces w
       JOIN organizations o ON o.id = w.org_id
       WHERE w.id = $1`,
      [workspaceId]
    );
    if (!wsRes.rows[0]) return null;
    const { workspaceRules } = await loadEffectiveRules(query, workspaceId);
    const artifact = compileGatewaySettingsArtifact({
      workspaceId,
      artifactVersion: version,
      gatewaySettings: resolveGatewaySettings(
        wsRes.rows[0].org_settings,
        wsRes.rows[0].workspace_settings
      ),
      policies: { rules: workspaceRules },
    });
    await store.putArtifact('gs', workspaceId, version, artifact);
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
