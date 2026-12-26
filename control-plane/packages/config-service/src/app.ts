import { Hono } from 'hono';
import { ArtifactStore, artifactRefId } from '@gateway/control-schema';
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

  return app;
}
