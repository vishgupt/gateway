import {
  ArtifactStore,
  SignedManifest,
  WorkspaceManifest,
  WorkspaceSnapshot,
  canonicalJson,
  compileGatewaySettingsFromSnapshot,
  compileKeyFromSnapshot,
  compilePriceFromSnapshot,
  compileRoutingConfigFromSnapshot,
  loadManifestSigningKey,
  manifestSha256,
  sha256Hex,
  signManifest,
} from '@gateway/control-schema';

export interface DeploymentDeps {
  pool: {
    query: (...args: any[]) => Promise<any>;
    connect: () => Promise<any>;
  };
  store?: ArtifactStore;
}

export interface DeploymentSummary {
  id: string;
  version: number;
  status: string;
  draftRevision: number;
  note: string | null;
  error: string | null;
  createdAt: string;
  activatedAt: string | null;
  syncApplied: number;
  syncFailed: number;
}

function toSummary(row: any): DeploymentSummary {
  return {
    id: row.id,
    version: Number(row.version),
    status: row.status,
    draftRevision: Number(row.draft_revision),
    note: row.note ?? null,
    error: row.error ?? null,
    createdAt: row.created_at,
    activatedAt: row.activated_at ?? null,
    syncApplied: Number(row.applied_count ?? 0),
    syncFailed: Number(row.failed_count ?? 0),
  };
}

async function buildSnapshot(
  client: { query: (...a: any[]) => Promise<any> },
  workspaceId: string
): Promise<WorkspaceSnapshot | null> {
  const wsRes = await client.query(
    `SELECT w.id, w.draft_revision,
            w.gateway_settings AS workspace_gateway_settings,
            o.gateway_settings AS org_gateway_settings
     FROM workspaces w
     JOIN organizations o ON o.id = w.org_id
     WHERE w.id = $1`,
    [workspaceId]
  );
  const ws = wsRes.rows[0];
  if (!ws) return null;
  const providers = await client.query(
    `SELECT id, slug, provider_type, credentials_ciphertext, status
     FROM providers WHERE workspace_id = $1 ORDER BY created_at`,
    [workspaceId]
  );
  const routingConfigs = await client.query(
    `SELECT id, slug, name, config, is_default
     FROM routing_configs
     WHERE workspace_id = $1 AND deleted_at IS NULL
     ORDER BY created_at`,
    [workspaceId]
  );
  const guardrails = await client.query(
    `SELECT id, slug, name, description, checks, actions, status
     FROM guardrails WHERE workspace_id = $1 ORDER BY created_at`,
    [workspaceId]
  );
  const policies = await client.query(
    `SELECT id, name, kind, metric, "window", limit_amount, conditions, status
     FROM policies WHERE workspace_id = $1 ORDER BY created_at`,
    [workspaceId]
  );
  const apiKeys = await client.query(
    `SELECT id, name, key_hash, key_prefix, scopes,
            default_routing_config_id, status, expires_at
     FROM api_keys WHERE workspace_id = $1 ORDER BY created_at`,
    [workspaceId]
  );
  const prices = await client.query(
    `SELECT provider, model, input_cost_per_million, output_cost_per_million
     FROM model_prices ORDER BY provider, model`
  );
  return {
    workspace_id: workspaceId,
    draft_revision: Number(ws.draft_revision),
    org_gateway_settings: ws.org_gateway_settings ?? {},
    workspace_gateway_settings: ws.workspace_gateway_settings ?? {},
    providers: providers.rows,
    routing_configs: routingConfigs.rows,
    guardrails: guardrails.rows,
    policies: policies.rows,
    api_keys: apiKeys.rows,
    model_prices: prices.rows,
  };
}

export async function listDeployments(
  pool: DeploymentDeps['pool'],
  workspaceId: string
): Promise<DeploymentSummary[]> {
  const res = await pool.query(
    `SELECT d.id, d.version, d.status, d.draft_revision, d.note, d.error,
            d.created_at, d.activated_at,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'applied') AS applied_count,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'failed') AS failed_count
     FROM workspace_deployments d
     WHERE d.workspace_id = $1
     ORDER BY d.version DESC`,
    [workspaceId]
  );
  return res.rows.map(toSummary);
}

export async function getDeploymentStatus(
  pool: DeploymentDeps['pool'],
  workspaceId: string
): Promise<{
  active: DeploymentSummary | null;
  draftRevision: number;
  pendingChanges: boolean;
} | null> {
  const res = await pool.query(
    `SELECT w.draft_revision AS workspace_draft_revision,
            d.id, d.version, d.status, d.draft_revision, d.note, d.error,
            d.created_at, d.activated_at,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'applied') AS applied_count,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'failed') AS failed_count
     FROM workspaces w
     LEFT JOIN workspace_deployments d ON d.id = w.active_deployment_id
     WHERE w.id = $1`,
    [workspaceId]
  );
  const row = res.rows[0];
  if (!row) return null;
  const draftRevision = Number(row.workspace_draft_revision);
  const active = row.id ? toSummary(row) : null;
  return {
    active,
    draftRevision,
    pendingChanges: !active || active.draftRevision !== draftRevision,
  };
}

export type DeployResult =
  | { ok: true; deployment: DeploymentSummary }
  | {
      ok: false;
      status: 404 | 409 | 422 | 503;
      error: string;
      message?: string;
      currentDraftRevision?: number;
    };

export async function deployWorkspace(
  deps: DeploymentDeps,
  workspaceId: string,
  input: { expectedDraftRevision?: number; note?: string } = {}
): Promise<DeployResult> {
  if (!deps.store) {
    return { ok: false, status: 503, error: 'artifact_store_unavailable' };
  }
  let signing;
  try {
    signing = loadManifestSigningKey();
  } catch (err: any) {
    return {
      ok: false,
      status: 503,
      error: err?.message ?? 'manifest_signing_unavailable',
    };
  }
  const client = await deps.pool.connect();
  let deploymentId: string;
  let version: number;
  let snapshot: WorkspaceSnapshot;
  try {
    await client.query('BEGIN');
    const wsRes = await client.query(
      `SELECT w.id, w.draft_revision
       FROM workspaces w
       WHERE w.id = $1
       FOR UPDATE`,
      [workspaceId]
    );
    const ws = wsRes.rows[0];
    if (!ws) {
      await client.query('ROLLBACK');
      return { ok: false, status: 404, error: 'workspace_not_found' };
    }
    const draftRevision = Number(ws.draft_revision);
    if (
      input.expectedDraftRevision !== undefined &&
      Number(input.expectedDraftRevision) !== draftRevision
    ) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        status: 409,
        error: 'draft_revision_conflict',
        currentDraftRevision: draftRevision,
      };
    }
    const built = await buildSnapshot(client, workspaceId);
    if (!built) {
      await client.query('ROLLBACK');
      return { ok: false, status: 404, error: 'workspace_not_found' };
    }
    snapshot = built;
    const maxRes = await client.query(
      'SELECT COALESCE(MAX(version), 0) AS max FROM workspace_deployments WHERE workspace_id = $1',
      [workspaceId]
    );
    version = Number(maxRes.rows[0].max) + 1;
    const depRes = await client.query(
      `INSERT INTO workspace_deployments
         (workspace_id, version, status, draft_revision, note, source_snapshot)
       VALUES ($1,$2,'pending',$3,$4,$5::jsonb)
       RETURNING id`,
      [
        workspaceId,
        version,
        draftRevision,
        input.note ?? null,
        JSON.stringify(snapshot),
      ]
    );
    deploymentId = depRes.rows[0].id;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  try {
    const storeArtifact = async (
      type: 'rcfg' | 'key' | 'gs' | 'price',
      id: string,
      artifact: any
    ) => {
      const descriptor = {
        version,
        sha256: sha256Hex(canonicalJson(artifact)),
      };
      await deps.store!.putArtifact(type, id, version, artifact);
      return descriptor;
    };

    const manifest: WorkspaceManifest = {
      protocolVersion: 1,
      workspaceId,
      version,
      routingConfigs: {},
      keys: {},
      gatewaySettings: { version, sha256: '' },
      prices: { version, sha256: '' },
    };
    for (const cfg of snapshot.routing_configs) {
      const artifact = await compileRoutingConfigFromSnapshot(
        snapshot,
        cfg.id,
        version
      );
      if (!artifact) throw new Error(`routing_config_not_found:${cfg.id}`);
      manifest.routingConfigs[cfg.id] = await storeArtifact(
        'rcfg',
        cfg.id,
        artifact
      );
    }
    for (const key of snapshot.api_keys) {
      const artifact = compileKeyFromSnapshot(snapshot, key.id, version);
      if (!artifact) throw new Error(`api_key_not_found:${key.id}`);
      manifest.keys[key.id] = await storeArtifact('key', key.id, artifact);
    }
    manifest.gatewaySettings = await storeArtifact(
      'gs',
      workspaceId,
      compileGatewaySettingsFromSnapshot(snapshot, version)
    );
    manifest.prices = await storeArtifact(
      'price',
      workspaceId,
      compilePriceFromSnapshot(snapshot, version)
    );
    const signature = signManifest(manifest, signing);
    const signedManifest: SignedManifest = { manifest, signature };
    const hash = manifestSha256(manifest);
    await deps.store.putManifest(workspaceId, version, signedManifest);

    const activateClient = await deps.pool.connect();
    let activatedRow: any;
    try {
      await activateClient.query('BEGIN');
      await activateClient.query(
        `UPDATE workspace_deployments
         SET status = 'superseded'
         WHERE workspace_id = $1 AND status = 'active' AND id <> $2`,
        [workspaceId, deploymentId]
      );
      const updated = await activateClient.query(
        `UPDATE workspace_deployments
         SET status = 'active', manifest = $3::jsonb,
             manifest_sha256 = $4, manifest_signature = $5,
             manifest_key_id = $6,
             activated_at = now(), error = NULL
         WHERE id = $2 AND workspace_id = $1
         RETURNING *`,
        [
          workspaceId,
          deploymentId,
          JSON.stringify(manifest),
          hash,
          signature.value,
          signature.keyId,
        ]
      );
      activatedRow = updated.rows[0];
      await activateClient.query(
        `UPDATE workspaces
         SET active_deployment_id = $2, updated_at = now()
         WHERE id = $1`,
        [workspaceId, deploymentId]
      );
      await activateClient.query(
        'DELETE FROM active_api_keys WHERE workspace_id = $1',
        [workspaceId]
      );
      await activateClient.query(
        'DELETE FROM active_routing_configs WHERE workspace_id = $1',
        [workspaceId]
      );
      for (const key of snapshot.api_keys) {
        await activateClient.query(
          `INSERT INTO active_api_keys
             (key_hash, workspace_id, key_id, version, status, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            key.key_hash,
            workspaceId,
            key.id,
            version,
            key.status ?? 'active',
            key.expires_at ?? null,
          ]
        );
      }
      for (const cfg of snapshot.routing_configs) {
        await activateClient.query(
          `INSERT INTO active_routing_configs
             (routing_config_id, workspace_id, version)
           VALUES ($1,$2,$3)`,
          [cfg.id, workspaceId, version]
        );
      }
      await activateClient.query('COMMIT');
    } catch (err) {
      await activateClient.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      activateClient.release();
    }
    try {
      await deps.store.setDeploymentVersion(workspaceId, version);
    } catch (err) {
      console.error('post-commit deployment pointer error', err);
    }
    return { ok: true, deployment: toSummary(activatedRow) };
  } catch (err: any) {
    const message = err?.message ?? 'deploy_failed';
    await deps.pool.query(
      `UPDATE workspace_deployments
       SET status = 'failed', error = $2
       WHERE id = $1`,
      [deploymentId, message]
    );
    return {
      ok: false,
      status: 422,
      error: 'deploy_failed',
      message,
    };
  }
}
