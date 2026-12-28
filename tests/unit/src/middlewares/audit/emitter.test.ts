import { createAuditEmitter } from '../../../../../src/middlewares/audit/emitter';
import { createEmitterDropReporter } from '../../../../../src/middlewares/audit/index';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    schema_version: 1,
    event_id: 'evt-1',
    event_type: 'api_request',
    occurred_at: '2026-12-28T00:00:00.000Z',
    request_id: 'req-1',
    trace_id: null,
    workspace_id: 'ws-1',
    key_id: 'key-1',
    method: 'POST',
    endpoint: '/v1/chat/completions',
    provider: 'openai',
    model: 'gpt-4o',
    status_code: 200,
    outcome: 'success',
    stream: false,
    duration_ms: 10,
    ttfb_ms: 5,
    retry_count: 0,
    cache_status: 'DISABLED',
    usage_available: true,
    prompt_tokens: 10,
    completion_tokens: 5,
    total_tokens: 15,
    cost_usd: 0.0001,
    policy_decision: 'not_applicable',
    policy_rule_id: null,
    error_code: null,
    instance_id: 'instance-1',
    ...overrides,
  };
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('createAuditEmitter', () => {
  it('writes one NDJSON line and flushes', async () => {
    const lines: string[] = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return true;
      },
    });
    emitter.emit(event());
    await emitter.flush();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).event_id).toBe('evt-1');
  });

  it('drops debug payload before audit when queue is full', async () => {
    const dropped: Array<{ id: string; kind: 'debug' | 'audit' }> = [];
    const lines: string[] = [];
    const emitter = createAuditEmitter({
      maxQueueSize: 2,
      write: (line) => {
        lines.push(line);
        return true;
      },
      onDrop: (evt, kind) => dropped.push({ id: evt.event_id, kind }),
    });

    emitter.emit(event({ event_id: 'a' }));
    emitter.emit(
      event({
        event_id: 'b',
        debug: {
          sampled: true,
          sample_rate: 1,
          redaction_version: 1,
          truncated: false,
        },
      })
    );
    emitter.emit(event({ event_id: 'c' }));
    await emitter.flush();

    expect(dropped).toContainEqual({ id: 'b', kind: 'debug' });
    expect(dropped).not.toContainEqual({ id: 'c', kind: 'audit' });
    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a', 'c']);
    expect(emitter.getMetrics()).toMatchObject({
      enqueued: 3,
      written: 2,
      droppedDebug: 1,
      droppedAudit: 0,
      queueDepth: 0,
    });
  });

  it('strips debug payload when a debug event arrives at a full queue', async () => {
    const dropped: Array<{ id: string; kind: 'debug' | 'audit' }> = [];
    const lines: string[] = [];
    const emitter = createAuditEmitter({
      maxQueueSize: 2,
      write: (line) => {
        lines.push(line);
        return true;
      },
      onDrop: (evt, kind) => dropped.push({ id: evt.event_id, kind }),
    });

    emitter.emit(event({ event_id: 'a' }));
    emitter.emit(
      event({
        event_id: 'b',
        debug: {
          sampled: true,
          sample_rate: 1,
          redaction_version: 1,
          truncated: false,
        },
      })
    );
    emitter.emit(
      event({
        event_id: 'c',
        debug: {
          sampled: true,
          sample_rate: 1,
          redaction_version: 1,
          truncated: false,
        },
      })
    );
    await emitter.flush();

    expect(dropped).toContainEqual({ id: 'b', kind: 'debug' });
    expect(dropped).toContainEqual({ id: 'c', kind: 'debug' });
    expect(dropped).not.toContainEqual({ id: 'c', kind: 'audit' });
    const parsed = lines.map((line) => JSON.parse(line));
    expect(parsed.map((line) => line.event_id)).toEqual(['a', 'c']);
    expect(parsed[1].debug).toBeUndefined();
  });

  it('waits for a blocked write callback before draining further and bounds the queue', async () => {
    const dropped: Array<{ id: string; kind: 'debug' | 'audit' }> = [];
    const calls: Array<{ line: string; cb: (err?: unknown) => void }> = [];
    const emitter = createAuditEmitter({
      maxQueueSize: 2,
      write: (line, cb) => {
        calls.push({ line, cb: cb! });
        return false;
      },
      onDrop: (evt, kind) => dropped.push({ id: evt.event_id, kind }),
    });

    emitter.emit(event({ event_id: 'a' }));
    await tick();
    expect(calls.map((call) => JSON.parse(call.line).event_id)).toEqual(['a']);

    emitter.emit(event({ event_id: 'b' }));
    emitter.emit(event({ event_id: 'c' }));
    emitter.emit(event({ event_id: 'd' }));
    const flushPromise = emitter.flush();
    let flushed = false;
    void flushPromise.then(() => {
      flushed = true;
    });
    await tick();

    expect(calls).toHaveLength(1);
    expect(dropped).toContainEqual({ id: 'd', kind: 'audit' });
    expect(flushed).toBe(false);
    expect(emitter.getMetrics()).toMatchObject({
      droppedAudit: 1,
      queueDepth: 2,
    });

    calls[0].cb();
    await tick();
    expect(calls.map((call) => JSON.parse(call.line).event_id)).toEqual([
      'a',
      'b',
    ]);
    expect(flushed).toBe(false);

    calls[1].cb();
    await tick();
    expect(calls.map((call) => JSON.parse(call.line).event_id)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(flushed).toBe(false);

    calls[2].cb();
    await flushPromise;
    expect(flushed).toBe(true);
    expect(emitter.getMetrics()).toMatchObject({
      written: 3,
      droppedAudit: 1,
      queueDepth: 0,
    });
  });

  it('waits for writable drain events before writing next line', async () => {
    const lines: string[] = [];
    const drainCallbacks: Array<() => void> = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return false;
      },
      waitForDrain: (cb) => {
        drainCallbacks.push(cb);
        return () => {
          const index = drainCallbacks.indexOf(cb);
          if (index >= 0) drainCallbacks.splice(index, 1);
        };
      },
    });

    emitter.emit(event({ event_id: 'a' }));
    emitter.emit(event({ event_id: 'b' }));
    await tick();
    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a']);
    expect(drainCallbacks).toHaveLength(1);

    const flushPromise = emitter.flush();
    let flushed = false;
    void flushPromise.then(() => {
      flushed = true;
    });
    await tick();
    expect(flushed).toBe(false);

    drainCallbacks.shift()!();
    await tick();
    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a', 'b']);
    expect(flushed).toBe(false);

    drainCallbacks.shift()!();
    await flushPromise;
    expect(flushed).toBe(true);
    expect(emitter.getMetrics().written).toBe(2);
  });

  it('flush and close wait for actual writer completion callbacks', async () => {
    const lines: string[] = [];
    const callbacks: Array<(err?: unknown) => void> = [];
    const emitter = createAuditEmitter({
      write: (line, cb) => {
        lines.push(line);
        callbacks.push(cb!);
        return true;
      },
    });

    emitter.emit(event({ event_id: 'a' }));
    await tick();
    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a']);

    let flushed = false;
    const flushPromise = emitter.flush().then(() => {
      flushed = true;
    });
    await tick();
    expect(flushed).toBe(false);

    callbacks.shift()!();
    await flushPromise;
    expect(flushed).toBe(true);
    expect(emitter.getMetrics().written).toBe(1);

    emitter.emit(event({ event_id: 'b' }));
    await tick();
    let closed = false;
    const closePromise = emitter.close().then(() => {
      closed = true;
    });
    await tick();
    expect(closed).toBe(false);
    callbacks.shift()!();
    await closePromise;
    expect(closed).toBe(true);
    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a', 'b']);
    expect(emitter.getMetrics().written).toBe(2);
  });

  it('counts write callback failures as dropped events', async () => {
    const lines: string[] = [];
    const dropped: string[] = [];
    const callbacks: Array<(err?: unknown) => void> = [];
    const emitter = createAuditEmitter({
      write: (line, cb) => {
        lines.push(line);
        callbacks.push(cb!);
        return true;
      },
      onDrop: (_evt, kind) => dropped.push(kind),
    });

    emitter.emit(event({ event_id: 'a' }));
    await tick();
    callbacks.shift()!(new Error('EPIPE'));
    await emitter.flush();

    expect(lines).toHaveLength(1);
    expect(dropped).toEqual(['audit']);
    expect(emitter.getMetrics()).toMatchObject({
      written: 0,
      droppedAudit: 1,
    });
  });

  it('counts serialization errors and drops the event', async () => {
    const lines: string[] = [];
    const dropped: string[] = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return true;
      },
      onDrop: (_evt, kind) => dropped.push(kind),
    });
    const bad = event() as AuditEvent & { bad?: bigint };
    bad.bad = 1n;

    emitter.emit(bad);
    await emitter.flush();

    expect(lines).toHaveLength(0);
    expect(dropped).toEqual(['audit']);
    expect(emitter.getMetrics()).toMatchObject({
      serializationErrors: 1,
      droppedAudit: 1,
      written: 0,
    });
  });

  it('accounts for events emitted after close as audit drops', async () => {
    const lines: string[] = [];
    const dropped: string[] = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return true;
      },
      onDrop: (_evt, kind) => dropped.push(kind),
    });
    await emitter.close();
    emitter.emit(event());

    expect(lines).toHaveLength(0);
    expect(dropped).toEqual(['audit']);
    expect(emitter.getMetrics().droppedAudit).toBe(1);
  });

  it('close flushes queued events', async () => {
    const lines: string[] = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return true;
      },
    });
    emitter.emit(event());
    await emitter.close();
    expect(lines).toHaveLength(1);
    expect(emitter.getMetrics().written).toBe(1);
  });

  it('passes write errors to onDrop', async () => {
    const dropped: Array<{ id: string; kind: string; error: any }> = [];
    const callbacks: Array<(err?: unknown) => void> = [];
    const emitter = createAuditEmitter({
      write: (line, cb) => {
        callbacks.push(cb!);
        return true;
      },
      onDrop: (evt, kind, error) =>
        dropped.push({ id: evt.event_id, kind, error }),
    });

    emitter.emit(event({ event_id: 'a' }));
    await tick();
    const failure = Object.assign(new Error('ENOSPC'), {
      code: 'ENOSPC',
      path: '/var/log/gateway/audit.ndjson',
    });
    callbacks.shift()!(failure);
    await emitter.flush();

    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toMatchObject({ id: 'a', kind: 'audit' });
    expect(dropped[0].error).toBe(failure);
    expect(emitter.getMetrics()).toMatchObject({
      written: 0,
      droppedAudit: 1,
    });
  });

  it('returns a deterministic disabled emitter when process stdout is unavailable', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      process,
      'stdout'
    );
    const dropped: string[] = [];
    Object.defineProperty(process, 'stdout', {
      value: undefined,
      configurable: true,
    });
    try {
      const emitter = createAuditEmitter({
        onDrop: (_evt, kind) => dropped.push(kind),
      });
      emitter.emit(event({ event_id: 'edge-1' }));
      await emitter.flush();
      await emitter.close();
      expect(dropped).toEqual(['audit']);
      expect(emitter.getMetrics()).toMatchObject({
        droppedAudit: 1,
        written: 0,
        queueDepth: 0,
      });
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(process, 'stdout', originalDescriptor);
      } else {
        delete (process as any).stdout;
      }
    }
  });
});

describe('createEmitterDropReporter', () => {
  it('includes file error details in rate-limited structured warnings', () => {
    const warnings: any[] = [];
    let now = 1000;
    const report = createEmitterDropReporter({
      warn: (message) => warnings.push(JSON.parse(message)),
      now: () => now,
      rateLimitMs: 1000,
    });
    const error = Object.assign(new Error('disk full'), {
      code: 'ENOSPC',
      path: '/var/log/gateway/audit.ndjson',
      syscall: 'write',
    });

    report(event({ event_id: 'a' }), 'audit', error);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      level: 'warn',
      component: 'audit_emitter',
      event: 'event_dropped',
      kind: 'audit',
      dropped: 1,
      event_id: 'a',
      error: {
        message: 'disk full',
        code: 'ENOSPC',
        path: '/var/log/gateway/audit.ndjson',
        syscall: 'write',
      },
    });

    now = 1500;
    report(event({ event_id: 'b' }), 'audit', error);
    expect(warnings).toHaveLength(1);

    now = 2500;
    report(event({ event_id: 'c' }), 'audit');
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toMatchObject({
      dropped: 2,
      event_id: 'c',
      error: { code: 'ENOSPC', message: 'disk full' },
    });

    now = 4000;
    report(event({ event_id: 'd' }), 'audit');
    expect(warnings).toHaveLength(3);
    expect(warnings[2]).toMatchObject({ dropped: 1, event_id: 'd' });
    expect(warnings[2].error).toBeUndefined();
  });
});
