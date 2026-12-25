import { Hono } from 'hono';
import { z } from 'zod';
import { ArtifactStore } from '@gateway/control-schema';
import { publishRollback } from '../publisher';
import type { AdminEnv } from '../auth';

const rollbackSchema = z.object({
  release: z.number().int().positive(),
});

export function rollbackRoutes(
  pool: {
    query: (...args: any[]) => Promise<any>;
    connect?: (...args: any[]) => Promise<any>;
  },
  store?: ArtifactStore
): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.post('/', async (c) => {
    if (!store) return c.json({ error: 'artifact_store_unavailable' }, 503);
    const parsed = rollbackSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const result = await publishRollback(
      { pool: pool as any, store },
      c.get('auth').workspaceId,
      parsed.data.release
    );
    if (!result.ok) {
      return c.json({ error: result.error }, 404);
    }
    return c.json({
      data: { release: result.release, manifest: result.manifest },
    });
  });

  return app;
}
