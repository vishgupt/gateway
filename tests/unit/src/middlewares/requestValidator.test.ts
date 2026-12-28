import { Hono } from 'hono';
import { requestValidator } from '../../../../src/middlewares/requestValidator';

describe('requestValidator', () => {
  it('accepts JSON without legacy config headers', async () => {
    const app = new Hono();
    app.post('/v1/test', requestValidator, (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(200);
  });

  it('rejects unsupported content types', async () => {
    const app = new Hono();
    app.post('/v1/test', requestValidator, (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hi',
    });
    expect(res.status).toBe(400);
  });
});
