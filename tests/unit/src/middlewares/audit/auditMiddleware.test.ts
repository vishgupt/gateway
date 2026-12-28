import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

jest.mock('jose', () => ({
  jwtVerify: jest.fn(),
  importJWK: jest.fn(),
}));

import app from '../../../../../src/index';
import { modelsHandler } from '../../../../../src/handlers/modelsHandler';
import {
  createAuditMiddleware,
  getDefaultAuditEmitter,
  setDefaultAuditEmitter,
} from '../../../../../src/middlewares/audit';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';
import { enforcementGuard } from '../../../../../src/middlewares/enforcement';
import {
  markAuditFailure,
  markAuditPolicy,
  markAuditProviderMeta,
} from '../../../../../src/middlewares/audit/context';
import {
  recordObservedUsage,
  registerUsageRecorder,
} from '../../../../../src/middlewares/audit/usageAccounting';

function makeEmitter(events: AuditEvent[]) {
  return {
    emit: (event: AuditEvent) => events.push(event),
    flush: async () => {},
    close: async () => {},
    getMetrics: () => ({
      enqueued: 0,
      written: 0,
      droppedDebug: 0,
      droppedAudit: 0,
      serializationErrors: 0,
      queueDepth: 0,
    }),
  };
}

function sseStream() {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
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
}

describe('auditMiddleware', () => {
  it('emits one successful non-stream event with metadata', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/test', async (c) => {
      markAuditPolicy(c, 'allowed');
      markAuditProviderMeta(c, 'openai', 'gpt-4o');
      await recordObservedUsage(
        c,
        { promptTokens: 10, completionTokens: 5 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      return c.json({ ok: true });
    });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: 'api_request',
      workspace_id: null,
      key_id: null,
      provider: 'openai',
      model: 'gpt-4o',
      status_code: 200,
      outcome: 'success',
      usage_available: true,
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
      policy_decision: 'allowed',
    });
    expect(events[0].debug).toBeUndefined();
  });

  it('emits an auth/config failure outcome from marked context', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/test', (c) => {
      markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
      return c.json({ error: 'invalid_api_key' }, 401);
    });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(401);
    expect(events[0]).toMatchObject({
      status_code: 401,
      outcome: 'auth_rejected',
      error_code: 'invalid_api_key',
    });
  });

  it('does not emit for non-/v1 routes', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.get('/health', (c) => c.json({ ok: true }));
    await app.request('/health');
    expect(events).toHaveLength(0);
  });

  it('emits once when a stream ends and records stream usage', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/stream', (c) => {
      markAuditProviderMeta(c, 'openai', 'gpt-4o');
      return new Response(sseStream(), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const res = await app.request('/v1/stream', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(0);
    const text = await res.text();
    expect(text).toContain('[DONE]');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      stream: true,
      outcome: 'success',
      usage_available: true,
      prompt_tokens: 2,
      completion_tokens: 3,
      total_tokens: 5,
    });
  });

  it('does not record stream usage for cache hits or error statuses', async () => {
    const scenarios: Array<{
      status: number;
      headers: Record<string, string>;
    }> = [
      { status: 200, headers: { 'x-portkey-cache-status': 'HIT' } },
      { status: 246, headers: {} },
      { status: 500, headers: {} },
    ];
    for (const scenario of scenarios) {
      const events: AuditEvent[] = [];
      const emitter = makeEmitter(events);
      const recorder = jest.fn();
      const app = new Hono();
      app.use('/v1/*', createAuditMiddleware({ emitter }));
      app.post('/v1/stream', (c) => {
        registerUsageRecorder(c, recorder);
        return new Response(sseStream(), {
          status: scenario.status,
          headers: {
            'content-type': 'text/event-stream',
            ...scenario.headers,
          },
        });
      });
      const res = await app.request('/v1/stream', { method: 'POST' });
      await res.text();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(recorder).not.toHaveBeenCalled();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        stream: true,
        usage_available: false,
      });
    }
  });

  it('emits one aborted event when an SSE stream is cancelled', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/stream', (c) => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[]}\n\n'));
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const res = await app.request('/v1/stream', { method: 'POST' });
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      stream: true,
      outcome: 'aborted',
      error_code: 'client_aborted',
      status_code: 200,
    });
  });

  it('classifies hook failure status 246 as policy_rejected with hooks_failed', async () => {
    for (const status of [246, 446]) {
      const events: AuditEvent[] = [];
      const emitter = makeEmitter(events);
      const app = new Hono();
      app.use('/v1/*', createAuditMiddleware({ emitter }));
      app.post(
        '/v1/hooks',
        (c) =>
          new Response(JSON.stringify({ error: 'hooks_failed' }), { status })
      );
      const res = await app.request('/v1/hooks', { method: 'POST' });
      expect(res.status).toBe(status);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        status_code: status,
        outcome: 'policy_rejected',
        error_code: 'hooks_failed',
      });
    }
  });

  it('classifies enforcement workspace lockout as config_rejected', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.use('/v1/*', async (c, next) => {
      (c as any).set('gatewaySettings', { gateway_lockout: true });
      await next();
    });
    app.use('/v1/*', enforcementGuard);
    app.post('/v1/test', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(503);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status_code: 503,
      outcome: 'config_rejected',
      error_code: 'workspace_locked',
    });
  });

  it('uses HTTPException status and classification instead of 500/provider_error', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.onError((err, c) =>
      err instanceof HTTPException ? err.getResponse() : c.text('error', 500)
    );
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/http-error', () => {
      throw new HTTPException(400, { message: 'bad request' });
    });
    const res = await app.request('/v1/http-error', { method: 'POST' });
    expect(res.status).toBe(400);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status_code: 400,
      outcome: 'client_error',
      error_code: 'request_invalid',
    });
  });

  it('emits provider_error and rethrows when a handler throws', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    const app = new Hono();
    app.onError((err, c) => c.text(err.message, 500));
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/throw', () => {
      throw new Error('boom');
    });
    const res = await app.request('/v1/throw', { method: 'POST' });
    expect(res.status).toBe(500);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status_code: 500,
      outcome: 'provider_error',
      error_code: 'provider_error',
    });
  });

  it('uses a consistent completion timestamp for duration and occurred_at', async () => {
    const events: AuditEvent[] = [];
    const emitter = makeEmitter(events);
    let tick = 0;
    const now = () => 1000 + tick++ * 1000;
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter, now }));
    app.post('/v1/test', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      occurred_at: new Date(3000).toISOString(),
      duration_ms: 2000,
      ttfb_ms: 1000,
    });
  });

  it('audits /v1/models requests with the control-plane model handler', async () => {
    const events: AuditEvent[] = [];
    const originalFetch = global.fetch;
    const originalAlb = process.env.ALBUS_BASEPATH;
    process.env.ALBUS_BASEPATH = 'http://alb.local';
    global.fetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    ) as any;
    const modelApp = new Hono();
    modelApp.use(
      '/v1/*',
      createAuditMiddleware({ emitter: makeEmitter(events) })
    );
    modelApp.get('/v1/models', modelsHandler);
    try {
      const res = await modelApp.request('/v1/models', {
        headers: { 'x-portkey-api-key': 'pk_test' },
      });
      expect(res.status).toBe(200);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        endpoint: '/v1/models',
        method: 'GET',
        status_code: 200,
        outcome: 'success',
      });
    } finally {
      global.fetch = originalFetch;
      if (originalAlb === undefined) delete process.env.ALBUS_BASEPATH;
      else process.env.ALBUS_BASEPATH = originalAlb;
    }
  });
  it('exposes logging pipeline metrics separately from main health', async () => {
    const previousEmitter = getDefaultAuditEmitter();
    setDefaultAuditEmitter({
      emit: () => {},
      flush: async () => {},
      close: async () => {},
      getMetrics: () => ({
        enqueued: 3,
        written: 2,
        droppedDebug: 1,
        droppedAudit: 0,
        serializationErrors: 0,
        queueDepth: 1,
      }),
    });
    try {
      const health = await app.request('/health');
      expect(health.status).toBe(200);
      const res = await app.request('/health/logging');
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        ok: false,
        status: 'degraded',
        metrics: {
          enqueued: 3,
          written: 2,
          droppedDebug: 1,
          droppedAudit: 0,
          queueDepth: 1,
        },
      });
    } finally {
      setDefaultAuditEmitter(previousEmitter);
    }
  });
});
