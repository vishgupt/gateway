import { Hono } from 'hono';
import { createAuditMiddleware } from '../../../../../src/middlewares/audit';
import {
  captureAuditDebug,
  configureAuditDebug,
} from '../../../../../src/middlewares/audit/debugCapture';
import { recordObservedUsage } from '../../../../../src/middlewares/audit/usageAccounting';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';

function makeEmitter() {
  const events: AuditEvent[] = [];
  return {
    events,
    emitter: {
      emit: (event: AuditEvent) => events.push(event),
      flush: async () => {},
      close: async () => {},
      getMetrics: () => ({
        enqueued: events.length,
        written: events.length,
        droppedDebug: 0,
        droppedAudit: 0,
        serializationErrors: 0,
        queueDepth: 0,
      }),
    },
  };
}

describe('audit pipeline integration', () => {
  it('emits audit-only by default and emits redacted debug when enabled', async () => {
    const { events, emitter } = makeEmitter();
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/chat/completions', async (c) => {
      (c as any).set('policyContext', { workspaceId: 'ws-1', prices: [] });
      const state = (c as any).get('auditContext') as any;
      state.workspaceId = 'ws-1';
      state.keyId = 'key-1';
      configureAuditDebug(c, {
        debug_log: true,
        debug_log_sample_rate: 1,
      });
      captureAuditDebug(c, {
        request_headers: { authorization: 'Bearer secret' },
        request_body: { model: 'gpt-4o', messages: [] },
        provider_response_body: { choices: [] },
      });
      await recordObservedUsage(
        c,
        { promptTokens: 4, completionTokens: 6 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      return c.json({ choices: [{ message: { content: 'hello' } }] });
    });

    const res = await app.request('/v1/chat/completions', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0].debug).toBeDefined();
    expect(events[0].debug?.request_headers).toContain('[REDACTED]');
    expect(events[0].debug?.request_headers).not.toContain('Bearer secret');
    expect(events[0]).toMatchObject({
      outcome: 'success',
      usage_available: true,
      total_tokens: 10,
      workspace_id: 'ws-1',
      key_id: 'key-1',
    });
  });

  it('emits audit-only when debug sampling is zero', async () => {
    const { events, emitter } = makeEmitter();
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/chat/completions', (c) => {
      const state = (c as any).get('auditContext') as any;
      state.workspaceId = 'ws-1';
      configureAuditDebug(c, {
        debug_log: true,
        debug_log_sample_rate: 0,
      });
      return c.json({ ok: true });
    });

    await app.request('/v1/chat/completions', { method: 'POST' });
    expect(events).toHaveLength(1);
    expect(events[0].debug).toBeUndefined();
  });
});
