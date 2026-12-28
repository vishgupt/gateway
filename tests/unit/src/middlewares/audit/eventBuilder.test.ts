import type { Context } from 'hono';
import {
  createAuditState,
  markAuditFailure,
  markAuditPolicy,
  markAuditProviderMeta,
} from '../../../../../src/middlewares/audit/context';
import { buildAuditEvent } from '../../../../../src/middlewares/audit/eventBuilder';

function context(
  url = 'http://localhost/v1/chat/completions',
  headers: Record<string, string> = {}
): Context {
  const store = new Map<string, unknown>();
  return {
    req: {
      url,
      method: 'POST',
      raw: { headers: new Headers(headers) },
    },
    get: jest.fn((key: string) => store.get(key)),
    set: jest.fn((key: string, value: unknown) => {
      store.set(key, value);
    }),
  } as unknown as Context;
}

describe('audit event builder', () => {
  it('builds a metadata-only success event', () => {
    const c = context('http://localhost/v1/chat/completions', {
      'x-request-id': 'req-123',
      authorization: 'Bearer secret',
    });
    const state = createAuditState(c, () => 1000);
    state.workspaceId = 'ws-1';
    state.keyId = 'key-1';
    state.statusCode = 200;
    state.outcome = 'success';
    state.ttfbMs = 25;
    state.durationMs = 50;
    state.promptTokens = 12;
    state.completionTokens = 4;
    state.costUsd = 0.0002;
    state.usageAvailable = true;
    markAuditPolicy(c, 'allowed', 'r1');
    markAuditProviderMeta(c, 'openai', 'gpt-4o');

    const event = buildAuditEvent(state, () => 1050);

    expect(event).toMatchObject({
      schema_version: 1,
      event_type: 'api_request',
      request_id: 'req-123',
      workspace_id: 'ws-1',
      key_id: 'key-1',
      endpoint: '/v1/chat/completions',
      provider: 'openai',
      model: 'gpt-4o',
      status_code: 200,
      outcome: 'success',
      duration_ms: 50,
      ttfb_ms: 25,
      usage_available: true,
      prompt_tokens: 12,
      completion_tokens: 4,
      total_tokens: 16,
      cost_usd: 0.0002,
      policy_decision: 'allowed',
      policy_rule_id: 'r1',
      error_code: null,
    });
    expect(event.debug).toBeUndefined();
  });

  it('marks policy and config failures through helpers', () => {
    const c = context();
    const state = createAuditState(c, () => 1000);
    markAuditPolicy(c, 'rejected', 'r-rpm');
    markAuditFailure(c, 'policy_rejected', 'rate_limit_exceeded');

    expect(state.policyDecision).toBe('rejected');
    expect(state.policyRuleId).toBe('r-rpm');
    expect(state.outcome).toBe('policy_rejected');
    expect(state.errorCode).toBe('rate_limit_exceeded');
  });

  it('prefers and sanitizes the gateway trace header', () => {
    const preferred = createAuditState(
      context('http://localhost/v1/chat/completions', {
        'x-portkey-trace-id': 'gateway-trace.1:2',
        'x-trace-id': 'legacy-trace',
      }),
      () => 1000
    );
    expect(preferred.traceId).toBe('gateway-trace.1:2');

    const fallback = createAuditState(
      context('http://localhost/v1/chat/completions', {
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      }),
      () => 1000
    );
    expect(fallback.traceId).toBe(
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
    );

    const invalid = createAuditState(
      context('http://localhost/v1/chat/completions', {
        'x-portkey-trace-id': 'bad trace <script>',
      }),
      () => 1000
    );
    expect(invalid.traceId).toBeNull();

    const tooLong = createAuditState(
      context('http://localhost/v1/chat/completions', {
        'x-portkey-trace-id': 't'.repeat(129),
      }),
      () => 1000
    );
    expect(tooLong.traceId).toBeNull();
  });

  it('generates a valid request id when the header is absent or invalid', () => {
    const missing = createAuditState(context(), () => 1000);
    expect(missing.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    const invalid = createAuditState(
      context('http://localhost/v1/chat/completions', {
        'x-request-id': 'bad id <script>',
      }),
      () => 1000
    );
    expect(invalid.requestId).not.toBe('bad id <script>');
  });
});
