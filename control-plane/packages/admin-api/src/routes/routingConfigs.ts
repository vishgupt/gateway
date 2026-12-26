import { Hono } from 'hono';
import {
  routingConfigCreateSchema,
  routingConfigUpdateSchema,
} from '@gateway/control-schema';
import type { RoutingConfigRepo } from '../repositories/routingConfigs';
import type { AdminEnv } from '../auth';

export function routingConfigRoutes(repo: RoutingConfigRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list(c.get('auth').workspaceId) });
  });

  app.post('/', async (c) => {
    const parsed = routingConfigCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    return c.json(
      { data: await repo.create(c.get('auth').workspaceId, parsed.data) },
      201
    );
  });

  app.get('/:id', async (c) => {
    const rec = await repo.get(c.get('auth').workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.get('/:id/versions', async (c) => {
    const rec = await repo.get(c.get('auth').workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({
      data: await repo.listVersions(
        c.get('auth').workspaceId,
        c.req.param('id')
      ),
    });
  });

  app.post('/:id/versions/:versionId/activate', async (c) => {
    const rec = await repo.activateVersion(
      c.get('auth').workspaceId,
      c.req.param('id'),
      c.req.param('versionId')
    );
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.patch('/:id', async (c) => {
    const parsed = routingConfigUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.update(
      c.get('auth').workspaceId,
      c.req.param('id'),
      parsed.data
    );
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.get('auth').workspaceId, c.req.param('id'));
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
