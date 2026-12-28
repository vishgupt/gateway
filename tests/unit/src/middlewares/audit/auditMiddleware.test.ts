import { Hono } from 'hono';
import { createAuditMiddleware } from '../../../../../src/middlewares/audit';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';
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
});
