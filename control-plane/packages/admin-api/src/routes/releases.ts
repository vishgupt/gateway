import { Hono } from 'hono';
import type { AdminEnv } from '../auth';

export function releaseRoutes(pool: {
  query: (sql: string, params?: any[]) => Promise<any>;
}): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  app.get('/', async (c) => {
    const res = await pool.query(
      'SELECT release, manifest, created_at FROM release_manifests WHERE workspace_id = $1 ORDER BY release DESC',
      [c.get('auth').workspaceId]
    );
    return c.json({
      data: res.rows.map((row: any) => ({
        release: Number(row.release),
        createdAt: row.created_at,
        routingConfigCount: Object.keys(row.manifest?.routingConfigs ?? {})
          .length,
        keyCount: Object.keys(row.manifest?.keys ?? {}).length,
        hasEnforcements:
          row.manifest?.enforcements !== null &&
          row.manifest?.enforcements !== undefined,
        hasPrices:
          row.manifest?.prices !== null && row.manifest?.prices !== undefined,
      })),
    });
  });
  return app;
}
