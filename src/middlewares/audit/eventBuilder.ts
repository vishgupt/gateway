import { randomUUID } from 'crypto';
import type { AuditEvent } from './types';
import type { AuditContextState } from './context';

const INSTANCE_ID =
  (globalThis as any)?.process?.env?.DATA_PLANE_INSTANCE_ID || randomUUID();

export function buildAuditEvent(
  state: AuditContextState,
  now: () => number,
  completedAt: number = now()
): AuditEvent {
  const durationMs = Math.max(
    0,
    Math.trunc(state.durationMs ?? Math.max(0, completedAt - state.startedAt))
  );
  const statusCode = Math.max(0, Math.trunc(state.statusCode ?? 0));
  const retryCount = Math.max(0, Math.trunc(state.retryCount));
  const promptTokens = Math.max(0, Math.trunc(state.promptTokens));
  const completionTokens = Math.max(0, Math.trunc(state.completionTokens));
  const costUsd =
    Number.isFinite(state.costUsd) && state.costUsd >= 0 ? state.costUsd : 0;
  const outcome =
    state.outcome ??
    (statusCode >= 200 && statusCode < 400 ? 'success' : 'provider_error');

  return {
    schema_version: 1,
    event_id: state.eventId,
    event_type: 'api_request',
    occurred_at: new Date(completedAt).toISOString(),
    request_id: state.requestId,
    trace_id: state.traceId,
    workspace_id: state.workspaceId,
    key_id: state.keyId,
    method: state.method,
    endpoint: state.endpoint,
    provider: state.provider,
    model: state.model,
    status_code: statusCode,
    outcome,
    stream: state.stream,
    duration_ms: durationMs,
    ttfb_ms:
      state.ttfbMs === null ? null : Math.max(0, Math.trunc(state.ttfbMs)),
    retry_count: retryCount,
    cache_status: state.cacheStatus,
    usage_available: state.usageAvailable,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    cost_usd: costUsd,
    policy_decision: state.policyDecision,
    policy_rule_id: state.policyRuleId,
    error_code: state.errorCode,
    instance_id: INSTANCE_ID,
    ...(state.debug ? { debug: state.debug } : {}),
  };
}
