import { Hono } from 'hono';
import {
  ArtifactStore,
  artifactRefId,
  syncReportSchema,
} from '@gateway/control-schema';
import { resolveBootstrap } from './bootstrap';
import {
  getArtifactWithFallback,
  getManifestWithFallback,
} from './artifactFallback';

export interface ConfigServiceDeps {
  pool: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };
  store: ArtifactStore;
  token?: string;
}

export function createConfigServiceApp(deps: ConfigServiceDeps): Hono {
  const app = new Hono();
  const token = deps.token ?? process.env.CONFIG_SERVICE_TOKEN;

  const authorized = (c: any) =>
    !token || c.req.header('x-config-service-token') === token;

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/internal/bootstrap', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const result = await resolveBootstrap(
      {
        query: (sql, params) => deps.pool.query(sql, params),
        store: deps.store,
      },
      { apiKey: body.apiKey, routingConfigId: body.routingConfigId }
    );
    if (result.status !== 200)
      return c.json({ error: result.error }, result.status);
    return c.json({ data: result.data });
  });

  app.post('/internal/deployments', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const ids: string[] = body.workspaceIds ?? [];
    const res = await deps.pool.query(
      `SELECT w.id, COALESCE(d.version, 0) AS version
       FROM workspaces w
       LEFT JOIN workspace_deployments d ON d.id = w.active_deployment_id
       WHERE w.id = ANY($1::uuid[])`,
      [ids]
    );
    const data: Record<string, number> = {};
    for (const row of res.rows) data[row.id] = Number(row.version);
    return c.json({ data });
  });

  app.get('/internal/manifests/:ws/:version', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const ws = c.req.param('ws');
    const version = Number(c.req.param('version'));
    const manifest = await getManifestWithFallback(
      deps.store,
      (sql, params) => deps.pool.query(sql, params),
      ws,
      version
    );
    if (!manifest) return c.json({ error: 'manifest_not_found' }, 404);
    return c.json({ data: manifest });
  });

  app.post('/internal/artifacts/batch', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const refs: Array<{ type: string; id: string; version: number }> =
      body.refs ?? [];
    const data: Record<string, any> = {};
    for (const ref of refs) {
      const artifact = await getArtifactWithFallback(
        deps.store,
        (sql, params) => deps.pool.query(sql, params),
        body.workspaceId,
        ref.type as any,
        ref.id,
        ref.version
      );
      if (!artifact) return c.json({ error: 'artifact_not_found' }, 404);
      data[artifactRefId(ref as any)] = artifact;
    }
    return c.json({ data });
  });

  app.post('/internal/sync/report', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const parsed = syncReportSchema.safeParse(
      await c.req.json().catch(() => ({}))
    );
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const { instanceId, protocolVersion, reports } = parsed.data;
    await deps.pool.query(
      `INSERT INTO data_plane_instances (id, protocol_version, last_seen_at)
       VALUES ($1,$2,now())
       ON CONFLICT (id) DO UPDATE SET
         protocol_version = EXCLUDED.protocol_version,
         last_seen_at = now()`,
      [instanceId, protocolVersion]
    );
    for (const report of reports) {
      const exists = await deps.pool.query(
        'SELECT 1 FROM workspace_deployments WHERE workspace_id = $1 AND version = $2',
        [report.workspaceId, report.version]
      );
      if (!exists.rows[0]) continue;
      await deps.pool.query(
        `INSERT INTO deployment_sync_acks
           (workspace_id, version, instance_id, status, error,
            manifest_sha256, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (workspace_id, version, instance_id) DO UPDATE SET
           status = EXCLUDED.status,
           error = EXCLUDED.error,
           manifest_sha256 = EXCLUDED.manifest_sha256,
           updated_at = now()`,
        [
          report.workspaceId,
          report.version,
          instanceId,
          report.status,
          report.error ?? null,
          report.manifestSha256 ?? null,
        ]
      );
    }
    return c.body(null, 204);
  });

  return app;
}
