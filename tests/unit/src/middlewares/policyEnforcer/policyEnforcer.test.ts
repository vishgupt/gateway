import { Hono } from 'hono';
import { createPolicyEnforcer } from '../../../../../src/middlewares/policyEnforcer';
import { recordObservedUsage } from '../../../../../src/middlewares/audit/usageAccounting';
import { tapSseUsage } from '../../../../../src/middlewares/policyEnforcer/usage';
import { createAuditState } from '../../../../../src/middlewares/audit/context';

function makeStore(overrides: any = {}) {
  return {
    consumeRequest: jest.fn().mockResolvedValue({ allowed: true }),
    peekTokens: jest.fn().mockResolvedValue({ allowed: true }),
    addTokens: jest.fn().mockResolvedValue(undefined),
    getSpend: jest.fn().mockResolvedValue(0),
    addSpend: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeApp(store: any, opts: { now?: () => number } = {}) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    (c as any).set('policyContext', {
      workspaceId: 'ws-1',
      keyId: 'key-1',
      rules: [
        {
          ruleId: 'r-rpm',
          policyId: 'p1',
          scope: 'key',
          metric: 'requests',
          window: 'minute',
          limit: 2,
        },
        {
          ruleId: 'r-tpm',
          policyId: 'p1',
          scope: 'key',
          metric: 'tokens',
          window: 'minute',
          limit: 100,
        },
        {
          ruleId: 'r-cost',
          policyId: 'p2',
          scope: 'workspace',
          metric: 'cost_usd',
          window: 'day',
          limit: 1,
        },
      ],
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 2,
          outputCostPerMillion: 10,
        },
      ],
    });
    (c as any).set('policyUsageMeta', { provider: 'openai', model: 'gpt-4o' });
    await next();
  });
  app.use(
    '/v1/*',
    createPolicyEnforcer({ getStore: () => store, now: opts.now })
  );
  app.post('/v1/test', async (c) => {
    const response = c.json({
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    await recordObservedUsage(
      c,
      { promptTokens: 10, completionTokens: 5 },
      (c as any).get('policyUsageMeta')
    );
    return response;
  });
  return app;
}

describe('policyEnforcer', () => {
  it('serves and records token + cost usage', async () => {
    const store = makeStore();
    const app = makeApp(store);
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(store.consumeRequest).toHaveBeenCalledWith('ws-1:key:key-1:r-rpm', {
      limit: 2,
      windowMs: 60000,
    });
    expect(store.peekTokens).toHaveBeenCalledWith('ws-1:key:key-1:r-tpm', {
      limit: 100,
      windowMs: 60000,
    });
    expect(store.addTokens).toHaveBeenCalledWith('ws-1:key:key-1:r-tpm', 15, {
      limit: 100,
      windowMs: 60000,
    });
    const expectedCost = (10 * 2 + 5 * 10) / 1e6;
    expect(store.addSpend).toHaveBeenCalledWith(
      'ws-1:workspace:ws-1:r-cost',
      expectedCost,
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('rejects when RPM is exceeded with 429 OpenAI-style body', async () => {
    const store = makeStore({
      consumeRequest: jest
        .fn()
        .mockResolvedValue({ allowed: false, retryAfterMs: 5000 }),
    });
    const app = makeApp(store);
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('5');
    const body = (await res.json()) as any;
    expect(body.error.type).toBe('rate_limit_exceeded');
  });

  it('rejects when budget exceeded with budget_exceeded', async () => {
    const store = makeStore({
      getSpend: jest.fn().mockResolvedValue(1),
    });
    const app = makeApp(store);
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(429);
    const body = (await res.json()) as any;
    expect(body.error.type).toBe('budget_exceeded');
  });

  it('fails open on store errors', async () => {
    const store = makeStore({
      consumeRequest: jest.fn().mockRejectedValue(new Error('redis down')),
    });
    const app = makeApp(store);
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
  });

  it('does nothing when no store is configured', async () => {
    const app = new Hono();
    app.use('/v1/*', createPolicyEnforcer({ getStore: () => null }));
    app.post('/v1/test', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
  });

  it('marks policy allowed when rules exist but store is unavailable', async () => {
    let state: any;
    const app = new Hono();
    app.use('*', async (c, next) => {
      state = createAuditState(c, () => 1000);
      (c as any).set('policyContext', {
        workspaceId: 'ws-1',
        keyId: 'key-1',
        rules: [
          {
            ruleId: 'r-rpm',
            policyId: 'p1',
            scope: 'key',
            metric: 'requests',
            window: 'minute',
            limit: 2,
          },
        ],
        prices: [],
      });
      await next();
    });
    app.use('/v1/*', createPolicyEnforcer({ getStore: () => null }));
    app.post('/v1/test', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(state.policyDecision).toBe('allowed');
  });

  it('marks policy allowed when a store call throws', async () => {
    let state: any;
    const store = makeStore({
      consumeRequest: jest.fn().mockRejectedValue(new Error('redis down')),
    });
    const app = new Hono();
    app.use('*', async (c, next) => {
      state = createAuditState(c, () => 1000);
      (c as any).set('policyContext', {
        workspaceId: 'ws-1',
        keyId: 'key-1',
        rules: [
          {
            ruleId: 'r-rpm',
            policyId: 'p1',
            scope: 'key',
            metric: 'requests',
            window: 'minute',
            limit: 2,
          },
        ],
        prices: [],
      });
      await next();
    });
    app.use('/v1/*', createPolicyEnforcer({ getStore: () => store }));
    app.post('/v1/test', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(state.policyDecision).toBe('allowed');
  });

  it('taps SSE stream and records usage at stream end', async () => {
    const store = makeStore();
    const app = new Hono();
    app.use('*', async (c, next) => {
      (c as any).set('policyContext', {
        workspaceId: 'ws-2',
        keyId: 'k2',
        rules: [
          {
            ruleId: 'r-tpm',
            policyId: 'p1',
            scope: 'key',
            metric: 'tokens',
            window: 'minute',
            limit: 100,
          },
        ],
        prices: [],
      });
      (c as any).set('policyUsageMeta', { provider: 'openai', model: 'm' });
      await next();
    });
    app.use('/v1/*', createPolicyEnforcer({ getStore: () => store }));
    app.use('/v1/*', async (c, next) => {
      await next();
      if (
        (c.res.headers.get('content-type') ?? '').includes(
          'text/event-stream'
        ) &&
        c.res.body
      ) {
        const meta = (c as any).get('policyUsageMeta');
        const tapped = tapSseUsage(
          c.res.body,
          (usage) => {
            void recordObservedUsage(c, usage, meta).catch(() => {});
          },
          () => {}
        );
        c.res = new Response(tapped, {
          status: c.res.status,
          statusText: c.res.statusText,
          headers: c.res.headers,
        });
      }
    });
    app.post('/v1/stream', () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\n'
            )
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    const res = await app.request('/v1/stream', { method: 'POST' });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('[DONE]');
    await new Promise((r) => setTimeout(r, 10));
    expect(store.addTokens).toHaveBeenCalledWith('ws-2:key:k2:r-tpm', 5, {
      limit: 100,
      windowMs: 60000,
    });
  });
});
