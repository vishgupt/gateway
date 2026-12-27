import { Hono } from 'hono';
import {
  organizationCreateSchema,
  organizationUpdateSchema,
  gatewaySettingsSchema,
  DeploymentStore,
} from '@gateway/control-schema';
import type { OrganizationRepo } from '../repositories/organizations';
import type { WorkspaceRepo } from '../repositories/workspaces';
import type { AdminEnv } from '../auth';

export function organizationRoutes(
  repo: OrganizationRepo,
  store?: DeploymentStore,
  workspaces?: WorkspaceRepo
): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list() });
  });

  app.post('/', async (c) => {
    const parsed = organizationCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    return c.json({ data: await repo.create(parsed.data) }, 201);
  });

  app.get('/:orgId/gateway-settings', async (c) => {
    if (!workspaces) return c.json({ error: 'not_found' }, 404);
    const settings = await workspaces.getOrgGatewaySettings(
      c.req.param('orgId')
    );
    if (!settings) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: settings });
  });

  app.put('/:orgId/gateway-settings', async (c) => {
    if (!workspaces) return c.json({ error: 'not_found' }, 404);
    const parsed = gatewaySettingsSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const ok = await workspaces.setOrgGatewaySettings(
      c.req.param('orgId'),
      parsed.data
    );
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({
      data: await workspaces.getOrgGatewaySettings(c.req.param('orgId')),
    });
  });

  app.patch('/:id', async (c) => {
    const parsed = organizationUpdateSchema.safeParse(await c.req.json());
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
    const ok = await repo.remove(c.req.param('id'), store);
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
