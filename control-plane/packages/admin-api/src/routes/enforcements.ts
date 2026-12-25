import { Hono } from 'hono';
import { enforcementsSchema } from '@gateway/control-schema';
import type { WorkspaceRepo } from '../repositories/workspaces';
import type { AdminEnv } from '../auth';

export function enforcementRoutes(repo: WorkspaceRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    const enforcements = await repo.getEnforcements(c.get('auth').workspaceId);
    if (enforcements === null) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: enforcements });
  });

  app.put('/', async (c) => {
    const parsed = enforcementsSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const ok = await repo.setEnforcements(
      c.get('auth').workspaceId,
      parsed.data
    );
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: parsed.data });
  });

  return app;
}
