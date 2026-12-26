import { Hono } from 'hono';
import { gatewaySettingsSchema } from '@gateway/control-schema';
import type { WorkspaceRepo } from '../repositories/workspaces';
import type { AdminEnv } from '../auth';

export function gatewaySettingsRoutes(repo: WorkspaceRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    const settings = await repo.getGatewaySettings(c.get('auth').workspaceId);
    if (!settings) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: settings });
  });

  app.put('/defaults', async (c) => {
    const parsed = gatewaySettingsSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const ok = await repo.setOrgGatewaySettings(
      c.get('auth').orgId,
      parsed.data
    );
    if (!ok) return c.json({ error: 'not_found' }, 404);
    const settings = await repo.getGatewaySettings(c.get('auth').workspaceId);
    return c.json({ data: settings });
  });

  app.put('/workspace', async (c) => {
    const parsed = gatewaySettingsSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const ok = await repo.setWorkspaceGatewaySettings(
      c.get('auth').workspaceId,
      parsed.data
    );
    if (!ok) return c.json({ error: 'not_found' }, 404);
    const settings = await repo.getGatewaySettings(c.get('auth').workspaceId);
    return c.json({ data: settings });
  });

  return app;
}
