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
    const dropped: string[] = [];
    const lines: string[] = [];
    let allowWrite = false;
    const emitter = createAuditEmitter({
      maxQueueSize: 2,
      write: (line) => {
        if (!allowWrite) return false;
        lines.push(line);
        return true;
      },
      onDrop: (_evt, kind) => dropped.push(kind),
    });

    emitter.emit(event({ event_id: 'a' }));
    await new Promise((resolve) => setImmediate(resolve));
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
    await new Promise((resolve) => setImmediate(resolve));
    allowWrite = true;
    await emitter.flush();

    expect(dropped).toContain('debug');
    expect(lines.some((line) => JSON.parse(line).event_id === 'c')).toBe(true);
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
