import { createAuditEmitter } from '../../../../../src/middlewares/audit/emitter';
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

  it('does not duplicate lines when the writer reports backpressure', async () => {
    const lines: string[] = [];
    let call = 0;
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        call++;
        return call > 1;
      },
    });

    emitter.emit(event({ event_id: 'a' }));
    emitter.emit(event({ event_id: 'b' }));
    await emitter.flush();

    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a', 'b']);
    expect(emitter.getMetrics().written).toBe(2);
    expect(emitter.getMetrics().queueDepth).toBe(0);
  });

  it('flush and close resolve when the writer stays backpressured', async () => {
    const lines: string[] = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return false;
      },
    });

    emitter.emit(event({ event_id: 'a' }));
    await emitter.flush();
    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a']);

    emitter.emit(event({ event_id: 'b' }));
    await emitter.close();
    expect(lines.map((line) => JSON.parse(line).event_id)).toEqual(['a', 'b']);
    expect(emitter.getMetrics().written).toBe(2);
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
});
