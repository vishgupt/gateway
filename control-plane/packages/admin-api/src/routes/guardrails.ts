import { Hono } from 'hono';
import {
  guardrailCreateSchema,
  guardrailUpdateSchema,
} from '@gateway/control-schema';
import type { GuardrailRepo } from '../repositories/guardrails';
import type { AdminEnv } from '../auth';

export function guardrailRoutes(repo: GuardrailRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list(c.get('auth').workspaceId) });
  });

  app.post('/', async (c) => {
    const parsed = guardrailCreateSchema.safeParse(await c.req.json());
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
    const parsed = guardrailUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const existing = await repo.get(
      c.get('auth').workspaceId,
      c.req.param('id')
    );
    if (!existing) return c.json({ error: 'not_found' }, 404);
    const merged = guardrailCreateSchema.safeParse({
      slug: parsed.data.slug ?? existing.slug,
      name: parsed.data.name ?? existing.name,
      description:
        parsed.data.description !== undefined
          ? parsed.data.description
          : existing.description,
      checks: parsed.data.checks ?? existing.checks,
      actions: parsed.data.actions ?? existing.actions,
      status: parsed.data.status ?? existing.status,
    });
    if (!merged.success) {
      return c.json(
        { error: 'invalid_input', issues: merged.error.issues },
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
