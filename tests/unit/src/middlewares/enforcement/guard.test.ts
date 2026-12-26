import { Hono } from 'hono';
import { enforcementGuard } from '../../../../../src/middlewares/enforcement';

function makeApp(gatewaySettings: Record<string, any>) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    (c as any).set('gatewaySettings', gatewaySettings);
    await next();
  });
  app.use('/v1/*', enforcementGuard);
  app.post('/v1/test', (c) => c.json({ ok: true }));
  return app;
}

describe('enforcementGuard', () => {
  it('rejects requests when workspace is locked', async () => {
    const app = makeApp({ gateway_lockout: true });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(503);
    const body = (await res.json()) as any;
    expect(body).toEqual({
      error: {
        message: 'Workspace is locked',
        type: 'workspace_locked',
        param: null,
        code: '503',
      },
    });
  });

  it('passes through when not locked', async () => {
    const app = makeApp({ gateway_lockout: false });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
  });
});
