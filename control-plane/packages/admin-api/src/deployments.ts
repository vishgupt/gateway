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
  orgDraftRevision: number;
  globalDraftRevision: number;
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
    orgDraftRevision: Number(row.org_draft_revision ?? 0),
    globalDraftRevision: Number(row.global_draft_revision ?? 0),
    note: row.note ?? null,
    error: row.error ?? null,
    createdAt: row.created_at,
    activatedAt: row.activated_at ?? null,
    syncApplied: Number(row.applied_count ?? 0),
    syncFailed: Number(row.failed_count ?? 0),
  };
}

function isRetryablePgError(err: any): boolean {
  return err?.code === '40001' || err?.code === '40P01';
}

async function withPgRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  let lastError: any;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isRetryablePgError(err) || attempt === maxAttempts) throw err;
    }
  }
  throw lastError;
}

async function buildSnapshot(
  client: { query: (...a: any[]) => Promise<any> },
  workspaceId: string
): Promise<WorkspaceSnapshot | null> {
  const wsRes = await client.query(
    `SELECT w.id, w.draft_revision,
            o.draft_revision AS org_draft_revision,
            g.draft_revision AS global_draft_revision,
            w.gateway_settings AS workspace_gateway_settings,
            o.gateway_settings AS org_gateway_settings
     FROM workspaces w
     JOIN organizations o ON o.id = w.org_id
     LEFT JOIN global_config_state g ON g.id = 'global'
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
    org_draft_revision: Number(ws.org_draft_revision ?? 1),
    global_draft_revision: Number(ws.global_draft_revision ?? 1),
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
    `SELECT d.id, d.version, d.status, d.draft_revision,
            d.org_draft_revision, d.global_draft_revision, d.note, d.error,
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
  orgDraftRevision: number;
  globalDraftRevision: number;
  pendingChanges: boolean;
} | null> {
  const res = await pool.query(
    `SELECT w.draft_revision AS workspace_draft_revision,
            o.draft_revision AS org_current_draft_revision,
            g.draft_revision AS global_current_draft_revision,
            d.id, d.version, d.status, d.draft_revision,
            d.org_draft_revision, d.global_draft_revision, d.note, d.error,
            d.created_at, d.activated_at,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'applied') AS applied_count,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'failed') AS failed_count
     FROM workspaces w
     JOIN organizations o ON o.id = w.org_id
     LEFT JOIN global_config_state g ON g.id = 'global'
     LEFT JOIN workspace_deployments d ON d.id = w.active_deployment_id
     WHERE w.id = $1`,
    [workspaceId]
  );
  const row = res.rows[0];
  if (!row) return null;
  const draftRevision = Number(row.workspace_draft_revision);
  const orgDraftRevision = Number(row.org_current_draft_revision ?? 1);
  const globalDraftRevision = Number(row.global_current_draft_revision ?? 1);
  const active = row.id ? toSummary(row) : null;
  return {
    active,
    draftRevision,
    orgDraftRevision,
    globalDraftRevision,
    pendingChanges:
      !active ||
      active.draftRevision !== draftRevision ||
      active.orgDraftRevision !== orgDraftRevision ||
      active.globalDraftRevision !== globalDraftRevision,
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

type SnapshotPhaseResult =
  | {
      ok: true;
      deploymentId: string;
      version: number;
      snapshot: WorkspaceSnapshot;
      draftRevision: number;
      orgDraftRevision: number;
      globalDraftRevision: number;
    }
  | {
      ok: false;
      status: 404 | 409;
      error: string;
      currentDraftRevision?: number;
    };

async function createPendingDeployment(
  deps: DeploymentDeps,
  workspaceId: string,
  input: { expectedDraftRevision?: number; note?: string }
): Promise<SnapshotPhaseResult> {
  return withPgRetry(async () => {
    const client = await deps.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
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
      const snapshot = await buildSnapshot(client, workspaceId);
      if (!snapshot) {
        await client.query('ROLLBACK');
        return { ok: false, status: 404, error: 'workspace_not_found' };
      }
      const maxRes = await client.query(
        'SELECT COALESCE(MAX(version), 0) AS max FROM workspace_deployments WHERE workspace_id = $1',
        [workspaceId]
      );
      const version = Number(maxRes.rows[0].max) + 1;
      const orgDraftRevision = Number(snapshot.org_draft_revision ?? 1);
      const globalDraftRevision = Number(snapshot.global_draft_revision ?? 1);
      const depRes = await client.query(
        `INSERT INTO workspace_deployments
           (workspace_id, version, status, draft_revision,
            org_draft_revision, global_draft_revision, note, source_snapshot)
         VALUES ($1,$2,'pending',$3,$4,$5,$6,$7::jsonb)
         RETURNING id`,
        [
          workspaceId,
          version,
          draftRevision,
          orgDraftRevision,
          globalDraftRevision,
          input.note ?? null,
          JSON.stringify(snapshot),
        ]
      );
      const deploymentId = depRes.rows[0].id;
      await client.query(
        `UPDATE workspaces
         SET desired_deployment_id = $2, updated_at = now()
         WHERE id = $1`,
        [workspaceId, deploymentId]
      );
      await client.query('COMMIT');
      return {
        ok: true,
        deploymentId,
        version,
        snapshot,
        draftRevision,
        orgDraftRevision,
        globalDraftRevision,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  });
}

async function activatePendingDeployment(
  deps: DeploymentDeps,
  workspaceId: string,
  deploymentId: string
): Promise<
  | { ok: true; row: any }
  | {
      ok: false;
      status: 404 | 409;
      error: string;
      currentDeploymentVersion?: number;
    }
> {
  return withPgRetry(async () => {
    const client = await deps.pool.connect();
    try {
      await client.query('BEGIN');
      const wsRes = await client.query(
        `SELECT id, active_deployment_id, desired_deployment_id
         FROM workspaces
         WHERE id = $1
         FOR UPDATE`,
        [workspaceId]
      );
      const ws = wsRes.rows[0];
      if (!ws) {
        await client.query('ROLLBACK');
        return { ok: false, status: 404, error: 'workspace_not_found' };
      }
      const depRes = await client.query(
        `SELECT * FROM workspace_deployments
         WHERE id = $1 AND workspace_id = $2
         FOR UPDATE`,
        [deploymentId, workspaceId]
      );
      const deployment = depRes.rows[0];
      if (!deployment) {
        await client.query('ROLLBACK');
        return { ok: false, status: 404, error: 'deployment_not_found' };
      }
      if (
        ws.active_deployment_id === deploymentId &&
        deployment.status === 'active'
      ) {
        await client.query('COMMIT');
        return { ok: true, row: deployment };
      }

      let activeVersion = 0;
      if (ws.active_deployment_id) {
        const activeRes = await client.query(
          `SELECT version FROM workspace_deployments
           WHERE id = $1 AND workspace_id = $2`,
          [ws.active_deployment_id, workspaceId]
        );
        if (activeRes.rows[0]) {
          activeVersion = Number(activeRes.rows[0].version);
        }
      }

      if (
        ws.desired_deployment_id !== deploymentId ||
        Number(deployment.version) <= activeVersion
      ) {
        await client.query(
          `UPDATE workspace_deployments
           SET status = 'superseded',
               error = 'superseded_by_newer_deployment'
           WHERE id = $1 AND workspace_id = $2 AND status = 'pending'`,
          [deploymentId, workspaceId]
        );
        await client.query('COMMIT');
        return {
          ok: false,
          status: 409,
          error: 'deployment_superseded',
          ...(activeVersion ? { currentDeploymentVersion: activeVersion } : {}),
        };
      }

      await client.query(
        `UPDATE workspace_deployments
         SET status = 'superseded'
         WHERE workspace_id = $1 AND status = 'active' AND id <> $2`,
        [workspaceId, deploymentId]
      );
      const updated = await client.query(
        `UPDATE workspace_deployments
         SET status = 'active', activated_at = now(), error = NULL
         WHERE id = $2 AND workspace_id = $1
         RETURNING *`,
        [workspaceId, deploymentId]
      );
      await client.query(
        `UPDATE workspaces
         SET active_deployment_id = $2, updated_at = now()
         WHERE id = $1`,
        [workspaceId, deploymentId]
      );

      const snapshot = deployment.source_snapshot as WorkspaceSnapshot;
      const version = Number(deployment.version);
      await client.query(
        'DELETE FROM active_api_keys WHERE workspace_id = $1',
        [workspaceId]
      );
      await client.query(
        'DELETE FROM active_routing_configs WHERE workspace_id = $1',
        [workspaceId]
      );
      for (const key of snapshot.api_keys ?? []) {
        await client.query(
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
      for (const cfg of snapshot.routing_configs ?? []) {
        await client.query(
          `INSERT INTO active_routing_configs
             (routing_config_id, workspace_id, version)
           VALUES ($1,$2,$3)`,
          [cfg.id, workspaceId, version]
        );
      }
      await client.query('COMMIT');
      return { ok: true, row: updated.rows[0] };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  });
}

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

  const phase1 = await createPendingDeployment(deps, workspaceId, input);
  if (!phase1.ok) return phase1;

  const { deploymentId, version, snapshot } = phase1;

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
    await deps.pool.query(
      `UPDATE workspace_deployments
       SET manifest = $2::jsonb,
           manifest_sha256 = $3,
           manifest_signature = $4,
           manifest_key_id = $5
       WHERE id = $1 AND status = 'pending'`,
      [
        deploymentId,
        JSON.stringify(manifest),
        hash,
        signature.value,
        signature.keyId,
      ]
    );

    const activation = await activatePendingDeployment(
      deps,
      workspaceId,
      deploymentId
    );
    if (!activation.ok) {
      return activation;
    }
    try {
      await deps.store.setDeploymentVersion(workspaceId, version);
    } catch (err) {
      console.error('post-commit deployment pointer error', err);
    }
    return { ok: true, deployment: toSummary(activation.row) };
  } catch (err: any) {
    const message = err?.message ?? 'deploy_failed';
    await deps.pool.query(
      `UPDATE workspace_deployments
       SET status = 'failed', error = $2
       WHERE id = $1`,
      [deploymentId, message]
    );
    await deps.pool
      .query(
        `UPDATE workspaces
         SET desired_deployment_id = NULL
         WHERE id = $1 AND desired_deployment_id = $2`,
        [workspaceId, deploymentId]
      )
      .catch(() => {});
    return {
      ok: false,
      status: 422,
      error: 'deploy_failed',
      message,
    };
  }
}
