import { Hono } from 'hono';
import {
  workspaceCreateSchema,
  workspaceUpdateSchema,
  DeploymentStore,
} from '@gateway/control-schema';
import type { WorkspaceRepo } from '../repositories/workspaces';
import type { AdminEnv } from '../auth';

export function workspaceRoutes(
  repo: WorkspaceRepo,
  store?: DeploymentStore
): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    const orgId = c.req.query('orgId');
    return c.json({ data: await repo.list(orgId) });
  });

  app.post('/', async (c) => {
    const parsed = workspaceCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.create(parsed.data.orgId, parsed.data.name);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec }, 201);
  });

  app.patch('/:id', async (c) => {
    const parsed = workspaceUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.update(c.req.param('id'), parsed.data.name);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.req.param('id'), store);
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
