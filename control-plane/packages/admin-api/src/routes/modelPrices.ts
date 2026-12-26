import { Hono } from 'hono';
import {
  modelPriceUpsertSchema,
  modelPriceUpdateSchema,
} from '@gateway/control-schema';
import type { ModelPriceRepo } from '../repositories/modelPrices';
import type { AdminEnv } from '../auth';

export function modelPriceRoutes(repo: ModelPriceRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list() });
  });

  app.get('/:id', async (c) => {
    const rec = await repo.get(c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.post('/', async (c) => {
    const parsed = modelPriceUpsertSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    return c.json({ data: await repo.upsert(parsed.data) }, 201);
  });

  app.patch('/:id', async (c) => {
    const parsed = modelPriceUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.update(c.req.param('id'), parsed.data);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.req.param('id'));
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
