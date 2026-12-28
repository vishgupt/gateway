import { Hono } from 'hono';
import {
  captureAuditDebug,
  captureAuditDebugError,
  captureAuditDebugStream,
  configureAuditDebug,
} from '../../../../../src/middlewares/audit/debugCapture';
import {
  createAuditState,
  getAuditContext,
} from '../../../../../src/middlewares/audit/context';
import { createAuditMiddleware } from '../../../../../src/middlewares/audit';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';

describe('audit debug capture', () => {
  it('does nothing when debug_log is disabled', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: false });
      await next();
      expect(getAuditContext(c)?.debug).toBeUndefined();
      expect(getAuditContext(c)?.debugEnabled).toBe(false);
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { secret: 'x' } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('captures redacted bounded debug when enabled and sampled', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
      await next();
      const debug = getAuditContext(c)?.debug;
      expect(debug).toBeDefined();
      expect(debug?.sampled).toBe(true);
      expect(debug?.request_headers).toContain('[REDACTED]');
      expect(debug?.request_headers).not.toContain('Bearer secret');
      expect(debug?.request_body).toContain('[REDACTED]');
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, {
        request_headers: {
          authorization: 'Bearer secret',
          'content-type': 'application/json',
        },
        request_body: { apiKey: 'sk-secret', model: 'gpt-4o' },
      });
      return c.text('ok');
    });
    expect(
      (
        await app.request('/v1/test', {
          headers: { authorization: 'Bearer secret' },
        })
      ).status
    ).toBe(200);
  });

  it('does nothing when debug_log is omitted', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, {});
      await next();
      expect(getAuditContext(c)?.debug).toBeUndefined();
      expect(getAuditContext(c)?.debugEnabled).toBe(false);
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { secret: 'x' } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('defaults omitted sample rate to 1 when debug is enabled', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true });
      await next();
      const state = getAuditContext(c)!;
      expect(state.debugEnabled).toBe(true);
      expect(state.debugSampleRate).toBe(1);
      expect(state.debug?.sampled).toBe(true);
      expect(state.debug?.sample_rate).toBe(1);
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { ok: true } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('clamps out-of-range sample rates in effective metadata', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 2 });
      await next();
      const state = getAuditContext(c)!;
      expect(state.debugEnabled).toBe(true);
      expect(state.debugSampleRate).toBe(1);
      expect(state.debug?.sample_rate).toBe(1);
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { ok: true } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('does not capture when sampling rate is zero', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 0 });
      await next();
      expect(getAuditContext(c)?.debug).toBeUndefined();
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { hi: 'there' } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('captures serialized error details', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
      await next();
      const errorDetails = JSON.parse(
        getAuditContext(c)!.debug!.error_details!
      );
      expect(errorDetails).toMatchObject({ name: 'Error', message: 'boom' });
      expect(typeof errorDetails.stack).toBe('string');
    });
    app.get('/v1/test', (c) => {
      captureAuditDebugError(c, new Error('boom'));
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('truncates debug payloads over the byte limit and marks them truncated', async () => {
    const app = new Hono();
    const big = 'x'.repeat(300 * 1024);
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
      await next();
      const debug = getAuditContext(c)!.debug!;
      expect(debug.truncated).toBe(true);
      expect(debug.request_body).toContain('"truncated":true');
      expect(Buffer.byteLength(debug.request_body!)).toBeLessThan(300 * 1024);
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { big } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('bounds the aggregate debug payload to 256 KB across multiple fields', async () => {
    const app = new Hono();
    const big = 'y'.repeat(300 * 1024);
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
      await next();
      const debug = getAuditContext(c)!.debug!;
      expect(debug.truncated).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(debug))).toBeLessThanOrEqual(
        256 * 1024
      );
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, {
        request_body: { big },
        provider_request_body: { big },
        provider_response_body: { big },
        mapped_response_body: { big },
        hook_results: { big },
        error_details: { big },
      });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('captures stream debug content as provider response body', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
      await next();
      expect(getAuditContext(c)!.debug!.provider_response_body).toContain(
        'data: chunk'
      );
    });
    app.get('/v1/test', (c) => {
      captureAuditDebugStream(c, 'data: chunk\n\n');
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });
});

describe('audit middleware debug capture', () => {
  it('captures bounded stream debug prefix before emitting', async () => {
    const events: AuditEvent[] = [];
    const emitter = {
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
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/stream', (c) => {
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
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
    await res.text();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toHaveLength(1);
    const streamBody = JSON.parse(events[0].debug!.provider_response_body!);
    expect(streamBody.stream).toContain('[DONE]');
    expect(events[0].debug!.truncated).toBe(false);
  });

  it('captures thrown handler errors in debug details', async () => {
    const events: AuditEvent[] = [];
    const emitter = {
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
    const app = new Hono();
    app.onError((err, c) => c.text(err.message, 500));
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/throw', (c) => {
      configureAuditDebug(c, { debug_log: true });
      throw new Error('boom');
    });
    const res = await app.request('/v1/throw', { method: 'POST' });
    expect(res.status).toBe(500);
    expect(events).toHaveLength(1);
    const details = JSON.parse(events[0].debug!.error_details!);
    expect(details.message).toBe('boom');
  });
});

describe('audit middleware debug bounds', () => {
  it('bounds oversized stream debug payloads and marks them truncated', async () => {
    const events: AuditEvent[] = [];
    const emitter = {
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
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/stream', (c) => {
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
      const encoder = new TextEncoder();
      const payload = 'z'.repeat(300 * 1024);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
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
    await res.text();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toHaveLength(1);
    const debug = events[0].debug!;
    expect(debug.truncated).toBe(true);
    expect(debug.provider_response_body).toContain('"truncated":true');
    expect(Buffer.byteLength(JSON.stringify(debug))).toBeLessThanOrEqual(
      256 * 1024
    );
  });
});
