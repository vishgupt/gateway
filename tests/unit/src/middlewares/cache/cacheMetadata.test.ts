import { Hono } from 'hono';
import {
  getFromCache,
  memoryCache,
} from '../../../../../src/middlewares/cache';

describe('memoryCache metadata path', () => {
  it('uses cacheWriteMeta without requestOptions logging data', async () => {
    const transformedBody = {
      model: 'm',
      messages: [{ role: 'user', content: 'cache-meta-test' }],
    };
    const providerUrl = 'https://provider/v1/chat/metadata-test';
    const app = new Hono();
    app.use('*', memoryCache());
    app.post('/v1/test', (c) => {
      (c as any).set('cacheWriteMeta', {
        requestParams: { model: 'm', messages: [] },
        transformedBody,
        providerUrl,
        cacheMode: 'simple',
        cacheMaxAge: 60000,
        responseJson: { choices: [{ message: { content: 'cached' } }] },
      });
      return c.json({ choices: [{ message: { content: 'fresh' } }] });
    });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toEqual({
      choices: [{ message: { content: 'fresh' } }],
    });

    const [cached, status] = await getFromCache(
      null,
      {},
      transformedBody,
      providerUrl,
      '',
      'simple',
      null
    );
    expect(status).toBe('HIT');
    expect(JSON.parse(cached)).toEqual({
      choices: [{ message: { content: 'cached' } }],
    });
  });
});
