import { Hono } from 'hono';
import { z } from 'zod';
import type { AdminEnv } from '../auth';
import {
  deployWorkspace,
  forceFailPendingDeployment,
  getDeploymentStatus,
  listDeployments,
  type DeploymentDeps,
} from '../deployments';

const deploySchema = z.object({
  expectedDraftRevision: z.number().int().nonnegative().optional(),
  note: z.string().max(1000).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const forceFailSchema = z.object({
  reason: z.string().trim().max(1000).optional(),
});

export function deploymentRoutes(deps: DeploymentDeps): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({
      data: await listDeployments(deps.pool, c.get('auth').workspaceId),
    });
  });

  app.get('/status', async (c) => {
    const status = await getDeploymentStatus(
      deps.pool,
      c.get('auth').workspaceId
    );
    if (!status) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: status });
  });

  app.post('/', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = deploySchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const headerKey = c.req.header('idempotency-key')?.trim() || undefined;
    const bodyKey = parsed.data.idempotencyKey;
    if (headerKey && bodyKey && headerKey !== bodyKey) {
      return c.json({ error: 'idempotency_key_mismatch' }, 400);
    }
    const idempotencyKey = headerKey ?? bodyKey;
    if (idempotencyKey && idempotencyKey.length > 200) {
      return c.json({ error: 'idempotency_key_invalid' }, 400);
    }
    const result = await deployWorkspace(deps, c.get('auth').workspaceId, {
      ...parsed.data,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.message ? { message: result.message } : {}),
          ...(result.currentDraftRevision !== undefined
            ? { currentDraftRevision: result.currentDraftRevision }
            : {}),
        },
        result.status as any
      );
    }
    return c.json(
      { data: result.deployment },
      result.inProgress ? 202 : result.replayed ? 200 : 201
    );
  });

  app.post('/:id/fail', async (c) => {
    const parsed = forceFailSchema.safeParse(
      await c.req.json().catch(() => ({}))
    );
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const result = await forceFailPendingDeployment(
      deps.pool,
      c.get('auth').workspaceId,
      c.req.param('id'),
      parsed.data.reason
    );
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.message ? { message: result.message } : {}),
        },
        result.status as any
      );
    }
    return c.json({ data: result.deployment });
  });

  return app;
}
