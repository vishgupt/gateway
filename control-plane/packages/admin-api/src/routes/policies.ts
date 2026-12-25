import { Hono } from 'hono';
import {
  policyCreateSchema,
  policyUpdateSchema,
  policyBindingSchema,
} from '@gateway/control-schema';
import type { PolicyRepo } from '../repositories/policies';
import type { AdminEnv } from '../auth';

export function policyRoutes(repo: PolicyRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list(c.get('auth').workspaceId) });
  });

  app.post('/', async (c) => {
    const parsed = policyCreateSchema.safeParse(await c.req.json());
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

  app.patch('/:id', async (c) => {
    const parsed = policyUpdateSchema.safeParse(await c.req.json());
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

  app.get('/:id/bindings', async (c) => {
    const bindings = await repo.listBindings(
      c.get('auth').workspaceId,
      c.req.param('id')
    );
    if (!bindings) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: bindings });
  });

  app.post('/:id/bindings', async (c) => {
    const parsed = policyBindingSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    try {
      const ok = await repo.bind(
        c.get('auth').workspaceId,
        c.req.param('id'),
        parsed.data
      );
      if (!ok) return c.json({ error: 'not_found' }, 404);
      return c.json({ data: { bound: true } }, 201);
    } catch (err: any) {
      if (err.message === 'entity_not_in_workspace') {
        return c.json({ error: 'entity_not_in_workspace' }, 400);
      }
      throw err;
    }
  });

  app.delete('/:id/bindings', async (c) => {
    const parsed = policyBindingSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const ok = await repo.unbind(
      c.get('auth').workspaceId,
      c.req.param('id'),
      parsed.data
    );
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { unbound: true } });
  });

  return app;
}
