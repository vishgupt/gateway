import { createHash } from 'crypto';
import {
  DeploymentBundle,
  DeploymentStore,
  SignedDeployment,
  WorkspaceManifest,
  WorkspaceSnapshot,
  bundleSha256,
  compileDeploymentBundleFromSnapshot,
  loadManifestSigningKey,
  manifestSha256,
  signManifest,
} from '@gateway/control-schema';

export interface DeploymentDeps {
  pool: {
    query: (...args: any[]) => Promise<any>;
    connect: () => Promise<any>;
  };
  store?: DeploymentStore;
}

export interface DeploymentSummary {
  id: string;
  version: number;
  status: string;
  isActive: boolean;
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
    isActive: Boolean(row.is_active),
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
            (d.id = w.active_deployment_id) AS is_active,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'applied') AS applied_count,
            (SELECT COUNT(*)::int FROM deployment_sync_acks a
             WHERE a.workspace_id = d.workspace_id AND a.version = d.version
               AND a.status = 'failed') AS failed_count
     FROM workspace_deployments d
     JOIN workspaces w ON w.id = d.workspace_id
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
            (d.id = w.active_deployment_id) AS is_active,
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
  | {
      ok: true;
      deployment: DeploymentSummary;
      replayed?: boolean;
      inProgress?: boolean;
    }
  | {
      ok: false;
      status: 404 | 409 | 422 | 503;
      error: string;
      message?: string;
      currentDraftRevision?: number;
    };

type ReplayResult =
  | {
      ok: true;
      deployment: DeploymentSummary;
      inProgress: boolean;
    }
  | {
      ok: false;
      status: 409 | 422;
      error: string;
      message?: string;
    };

type SnapshotPhaseResult =
  | {
      ok: true;
      replayed: true;
      result: ReplayResult;
    }
  | {
      ok: true;
      replayed?: false;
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

function deployRequestHash(input: {
  expectedDraftRevision?: number;
  note?: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        expectedDraftRevision: input.expectedDraftRevision ?? null,
        note: input.note ?? null,
      })
    )
    .digest('hex');
}

function replayDeployment(row: any): ReplayResult {
  const deployment = toSummary(row);
  if (row.status === 'pending') {
    return { ok: true, deployment, inProgress: true };
  }
  if (row.status === 'created') {
    return { ok: true, deployment, inProgress: false };
  }
  if (row.error === 'superseded_by_newer_deployment') {
    return {
      ok: false,
      status: 409,
      error: 'deployment_superseded',
      ...(row.error ? { message: row.error } : {}),
    };
  }
  return {
    ok: false,
    status: 422,
    error: 'deploy_failed',
    message: row.error ?? 'deploy_failed',
  };
}

async function createPendingDeployment(
  deps: DeploymentDeps,
  workspaceId: string,
  input: {
    expectedDraftRevision?: number;
    note?: string;
    idempotencyKey?: string;
  }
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
      if (input.idempotencyKey) {
        const existingRes = await client.query(
          `SELECT d.*,
                  (d.id = w.active_deployment_id) AS is_active,
                  (SELECT COUNT(*)::int FROM deployment_sync_acks a
                   WHERE a.workspace_id = d.workspace_id
                     AND a.version = d.version
                     AND a.status = 'applied') AS applied_count,
                  (SELECT COUNT(*)::int FROM deployment_sync_acks a
                   WHERE a.workspace_id = d.workspace_id
                     AND a.version = d.version
                     AND a.status = 'failed') AS failed_count
           FROM workspace_deployments d
           JOIN workspaces w ON w.id = d.workspace_id
           WHERE d.workspace_id = $1 AND d.idempotency_key = $2`,
          [workspaceId, input.idempotencyKey]
        );
        const existing = existingRes.rows[0];
        if (existing) {
          await client.query('ROLLBACK');
          if (existing.idempotency_request_hash !== deployRequestHash(input)) {
            return {
              ok: false,
              status: 409,
              error: 'idempotency_key_conflict',
            };
          }
          return {
            ok: true,
            replayed: true,
            result: replayDeployment(existing),
          };
        }
      }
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
      await client.query(
        `UPDATE workspace_deployments
         SET status = 'failed',
             error = 'superseded_by_newer_deployment'
         WHERE workspace_id = $1 AND status = 'pending'`,
        [workspaceId]
      );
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
            org_draft_revision, global_draft_revision, note, source_snapshot,
            idempotency_key, idempotency_request_hash)
         VALUES ($1,$2,'pending',$3,$4,$5,$6,$7::jsonb,$8,$9)
         RETURNING id`,
        [
          workspaceId,
          version,
          draftRevision,
          orgDraftRevision,
          globalDraftRevision,
          input.note ?? null,
          JSON.stringify(snapshot),
          input.idempotencyKey ?? null,
          input.idempotencyKey ? deployRequestHash(input) : null,
        ]
      );
      const deploymentId = depRes.rows[0].id;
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
      message?: string;
      currentDeploymentVersion?: number;
    }
> {
  return withPgRetry(async () => {
    const client = await deps.pool.connect();
    try {
      await client.query('BEGIN');
      const wsRes = await client.query(
        `SELECT id, active_deployment_id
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
        deployment.status === 'created'
      ) {
        await client.query('COMMIT');
        return { ok: true, row: { ...deployment, is_active: true } };
      }
      if (deployment.status !== 'pending') {
        await client.query('COMMIT');
        if (
          deployment.status === 'failed' &&
          deployment.error !== 'superseded_by_newer_deployment'
        ) {
          return {
            ok: false,
            status: 409,
            error: 'deployment_failed',
            message: deployment.error ?? 'deployment_failed',
          };
        }
        return {
          ok: false,
          status: 409,
          error: 'deployment_superseded',
          ...(deployment.error ? { message: deployment.error } : {}),
        };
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
      if (Number(deployment.version) <= activeVersion) {
        await client.query(
          `UPDATE workspace_deployments
           SET status = 'failed',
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

      const updated = await client.query(
        `UPDATE workspace_deployments
         SET status = 'created', activated_at = now(), error = NULL
         WHERE id = $2 AND workspace_id = $1 AND status = 'pending'
         RETURNING *`,
        [workspaceId, deploymentId]
      );
      if (!updated.rows[0]) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          error: 'deployment_superseded',
        };
      }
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
      return {
        ok: true,
        row: { ...updated.rows[0], is_active: true },
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  });
}

export async function forceFailPendingDeployment(
  pool: DeploymentDeps['pool'],
  workspaceId: string,
  deploymentId: string,
  reason?: string
): Promise<DeployResult> {
  return withPgRetry(async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const wsRes = await client.query(
        'SELECT id FROM workspaces WHERE id = $1 FOR UPDATE',
        [workspaceId]
      );
      if (!wsRes.rows[0]) {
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
      if (deployment.status === 'created') {
        await client.query('ROLLBACK');
        return { ok: false, status: 409, error: 'deployment_not_pending' };
      }
      if (deployment.status === 'failed') {
        await client.query('COMMIT');
        return {
          ok: true,
          deployment: toSummary({ ...deployment, is_active: false }),
        };
      }
      const error = reason?.trim().slice(0, 1000) || 'force_failed_by_user';
      const updated = await client.query(
        `UPDATE workspace_deployments
         SET status = 'failed', error = $3
         WHERE id = $1 AND workspace_id = $2 AND status = 'pending'
         RETURNING *`,
        [deploymentId, workspaceId, error]
      );
      await client.query('COMMIT');
      return {
        ok: true,
        deployment: toSummary({ ...updated.rows[0], is_active: false }),
      };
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
  input: {
    expectedDraftRevision?: number;
    note?: string;
    idempotencyKey?: string;
  } = {}
): Promise<DeployResult> {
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
  if (phase1.replayed) {
    if (!phase1.result.ok) return phase1.result;
    return {
      ok: true,
      deployment: phase1.result.deployment,
      replayed: true,
      ...(phase1.result.inProgress ? { inProgress: true } : {}),
    };
  }

  const { deploymentId, version, snapshot } = phase1;
  let signedDeployment: SignedDeployment | null = null;

  try {
    const bundle: DeploymentBundle =
      await compileDeploymentBundleFromSnapshot(snapshot);
    const manifest: WorkspaceManifest = {
      protocolVersion: 2,
      workspaceId,
      version,
      bundleSha256: bundleSha256(bundle),
    };
    const signature = signManifest(manifest, signing);
    signedDeployment = {
      manifest,
      bundle,
      signature,
    };
    const hash = manifestSha256(manifest);
    await deps.pool.query(
      `UPDATE workspace_deployments
       SET bundle = $2::jsonb,
           manifest = $3::jsonb,
           manifest_sha256 = $4,
           manifest_signature = $5,
           manifest_key_id = $6
       WHERE id = $1 AND status = 'pending'`,
      [
        deploymentId,
        JSON.stringify(bundle),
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
    if (deps.store) {
      try {
        await deps.store.putDeployment(workspaceId, version, signedDeployment);
        await deps.store.setDeploymentVersion(workspaceId, version);
      } catch (err) {
        console.error('post-commit deployment cache error', err);
      }
    }
    return { ok: true, deployment: toSummary(activation.row) };
  } catch (err: any) {
    const message = err?.message ?? 'deploy_failed';
    let row: any;
    try {
      const state = await deps.pool.query(
        `SELECT d.*,
                w.active_deployment_id,
                (d.id = w.active_deployment_id) AS is_active,
                (SELECT COUNT(*)::int FROM deployment_sync_acks a
                 WHERE a.workspace_id = d.workspace_id
                   AND a.version = d.version
                   AND a.status = 'applied') AS applied_count,
                (SELECT COUNT(*)::int FROM deployment_sync_acks a
                 WHERE a.workspace_id = d.workspace_id
                   AND a.version = d.version
                   AND a.status = 'failed') AS failed_count
         FROM workspace_deployments d
         JOIN workspaces w ON w.id = d.workspace_id
         WHERE d.id = $1 AND d.workspace_id = $2`,
        [deploymentId, workspaceId]
      );
      row = state.rows[0];
    } catch (stateErr: any) {
      return {
        ok: false,
        status: 503,
        error: 'deployment_state_unknown',
        message: stateErr?.message ?? message,
      };
    }

    if (row?.activated_at || row?.status === 'created') {
      const isCurrentActive = row.active_deployment_id === row.id;
      if (deps.store) {
        try {
          if (signedDeployment) {
            await deps.store.putDeployment(
              workspaceId,
              Number(row.version),
              signedDeployment
            );
          }
          if (isCurrentActive) {
            await deps.store.setDeploymentVersion(
              workspaceId,
              Number(row.version)
            );
          }
        } catch (cacheErr) {
          console.error('post-commit deployment cache error', cacheErr);
        }
      }
      return {
        ok: true,
        deployment: toSummary({ ...row, is_active: isCurrentActive }),
      };
    }

    if (row?.status === 'pending') {
      await deps.pool.query(
        `UPDATE workspace_deployments
         SET status = 'failed', error = $2
         WHERE id = $1 AND status = 'pending'`,
        [deploymentId, message]
      );
    }
    if (row?.error === 'superseded_by_newer_deployment') {
      return {
        ok: false,
        status: 409,
        error: 'deployment_superseded',
        ...(row.error ? { message: row.error } : {}),
      };
    }
    return {
      ok: false,
      status: 422,
      error: 'deploy_failed',
      message: row?.error ?? message,
    };
  }
}
