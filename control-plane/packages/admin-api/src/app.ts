import { Hono } from 'hono';
import { adminAuthMiddleware, type AdminEnv } from './auth';
import { createProviderRepo } from './repositories/providers';
import { providerRoutes } from './routes/providers';
import { createRoutingConfigRepo } from './repositories/routingConfigs';
import { routingConfigRoutes } from './routes/routingConfigs';
import { createApiKeyRepo } from './repositories/apiKeys';
import { apiKeyRoutes } from './routes/apiKeys';
import { createPolicyRepo } from './repositories/policies';
import { policyRoutes } from './routes/policies';
import { createModelPriceRepo } from './repositories/modelPrices';
import { modelPriceRoutes } from './routes/modelPrices';
import { createWorkspaceRepo } from './repositories/workspaces';
import { enforcementRoutes } from './routes/enforcements';
import { rollbackRoutes } from './routes/rollback';
import { ArtifactStore } from '@gateway/control-schema';
import { loginHandler, meHandler, switchHandler } from './routes/auth';
import { releaseRoutes } from './routes/releases';
import { mountUi } from './uiStatic';
import { createOrganizationRepo } from './repositories/organizations';
import { organizationRoutes } from './routes/organizations';
import { workspaceRoutes } from './routes/workspaces';

export interface AdminAppDeps {
  pool: {
    query: (...args: any[]) => Promise<any>;
    connect?: (...args: any[]) => Promise<any>;
  };
  store?: ArtifactStore;
}

export function createAdminApp(deps: AdminAppDeps): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  const providers = createProviderRepo(deps.pool);
  const routingConfigs = createRoutingConfigRepo(deps.pool);

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/v1/admin/auth/login', loginHandler(deps.pool));

  app.use('/v1/admin/*', adminAuthMiddleware);

  app.post('/v1/admin/auth/switch', switchHandler(deps.pool));
  app.get('/v1/admin/me', meHandler(deps.pool));
  app.route('/v1/admin/providers', providerRoutes(providers));
  app.route('/v1/admin/routing-configs', routingConfigRoutes(routingConfigs));
  app.route('/v1/admin/api-keys', apiKeyRoutes(createApiKeyRepo(deps.pool)));
  app.route('/v1/admin/policies', policyRoutes(createPolicyRepo(deps.pool)));
  app.route(
    '/v1/admin/model-prices',
    modelPriceRoutes(createModelPriceRepo(deps.pool))
  );
  app.route(
    '/v1/admin/enforcements',
    enforcementRoutes(createWorkspaceRepo(deps.pool))
  );
  app.route('/v1/admin/rollback', rollbackRoutes(deps.pool, deps.store));
  app.route('/v1/admin/releases', releaseRoutes(deps.pool));
  app.route(
    '/v1/admin/organizations',
    organizationRoutes(createOrganizationRepo(deps.pool), deps.store)
  );
  app.route(
    '/v1/admin/workspaces',
    workspaceRoutes(createWorkspaceRepo(deps.pool), deps.store)
  );

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  mountUi(app);

  return app;
}
