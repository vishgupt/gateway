import { Context } from 'hono';
import { randomUUID } from 'crypto';
import type { AuditDebugPayload, AuditOutcome, PolicyDecision } from './types';

export interface AuditContextState {
  eventId: string;
  requestId: string;
  traceId: string | null;
  startedAt: number;
  method: string;
  endpoint: string;
  workspaceId: string | null;
  keyId: string | null;
  provider: string | null;
  model: string | null;
  statusCode: number | null;
  outcome: AuditOutcome | null;
  errorCode: string | null;
  stream: boolean;
  ttfbMs: number | null;
  durationMs: number | null;
  retryCount: number;
  cacheStatus: string;
  usageAvailable: boolean;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  usageRecorded: boolean;
  policyDecision: PolicyDecision;
  policyRuleId: string | null;
  debugEnabled: boolean;
  debugSampleRate: number;
  debugRedactionVersion: number;
  debug?: AuditDebugPayload;
  emitted: boolean;
}

export function getAuditContext(c: Context): AuditContextState | null {
  return (
    ((c as any).get('auditContext') as AuditContextState | undefined) ?? null
  );
}

export function setAuditContext(c: Context, state: AuditContextState): void {
  (c as any).set('auditContext', state);
}

function sanitizeRequestId(value: string | undefined): string {
  if (value && value.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(value)) {
    return value;
  }
  return randomUUID();
}

function sanitizeTraceId(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (trimmed && trimmed.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function createAuditState(
  c: Context,
  now: () => number
): AuditContextState {
  const url = new URL(c.req.url);
  const headers = c.req.raw.headers;
  const state: AuditContextState = {
    eventId: randomUUID(),
    requestId: sanitizeRequestId(headers.get('x-request-id') ?? undefined),
    traceId: sanitizeTraceId(
      headers.get('x-portkey-trace-id') ??
        headers.get('x-trace-id') ??
        headers.get('traceparent') ??
        undefined
    ),
    startedAt: now(),
    method: c.req.method,
    endpoint: url.pathname,
    workspaceId: null,
    keyId: null,
    provider: null,
    model: null,
    statusCode: null,
    outcome: null,
    errorCode: null,
    stream: false,
    ttfbMs: null,
    durationMs: null,
    retryCount: 0,
    cacheStatus: 'DISABLED',
    usageAvailable: false,
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0,
    usageRecorded: false,
    policyDecision: 'not_applicable',
    policyRuleId: null,
    debugEnabled: false,
    debugSampleRate: 0,
    debugRedactionVersion: 1,
    emitted: false,
  };
  setAuditContext(c, state);
  return state;
}

export function markAuditFailure(
  c: Context,
  outcome: AuditOutcome,
  errorCode: string
): void {
  const state = getAuditContext(c);
  if (!state) return;
  state.outcome = outcome;
  state.errorCode = errorCode;
}

export function markAuditPolicy(
  c: Context,
  decision: PolicyDecision,
  ruleId: string | null = null
): void {
  const state = getAuditContext(c);
  if (!state) return;
  state.policyDecision = decision;
  state.policyRuleId = ruleId;
}

export function markAuditProviderMeta(
  c: Context,
  provider: string | null,
  model: string | null
): void {
  const state = getAuditContext(c);
  if (!state) return;
  state.provider = provider;
  state.model = model;
}

export function markAuditResponseMeta(
  c: Context,
  meta: {
    stream?: boolean;
    retryCount?: number;
    cacheStatus?: string;
    statusCode?: number;
  }
): void {
  const state = getAuditContext(c);
  if (!state) return;
  if (meta.stream !== undefined) state.stream = meta.stream;
  if (meta.retryCount !== undefined) state.retryCount = meta.retryCount;
  if (meta.cacheStatus !== undefined) state.cacheStatus = meta.cacheStatus;
  if (meta.statusCode !== undefined) state.statusCode = meta.statusCode;
}
