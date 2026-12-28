import { Context } from 'hono';
import { getAuditContext } from './context';
import { shouldSampleDebug } from './sampling';
import { redactHeaders, serializeDebugValue } from './redact';
import type { AuditDebugPayload } from './types';

export interface DebugCapturePatch {
  request_headers?: Record<string, string | undefined>;
  request_body?: unknown;
  transformed_request?: unknown;
  provider_request_headers?: Record<string, string | undefined>;
  provider_request_body?: unknown;
  provider_response_body?: unknown;
  mapped_response_body?: unknown;
  hook_results?: unknown;
  error_details?: unknown;
}

const MAX_DEBUG_BYTES = 256 * 1024;

function clampSampleRate(rate: number): number {
  if (!Number.isFinite(rate)) return 0;
  return Math.min(1, Math.max(0, rate));
}

export function configureAuditDebug(
  c: Context,
  settings: { debug_log?: boolean; debug_log_sample_rate?: number }
): void {
  const state = getAuditContext(c);
  if (!state) return;
  const enabled = Boolean(settings.debug_log);
  const rate =
    settings.debug_log_sample_rate === undefined
      ? enabled
        ? 1
        : 0
      : clampSampleRate(settings.debug_log_sample_rate);
  state.debugSampleRate = rate;
  state.debugEnabled = shouldSampleDebug(state.requestId, rate, enabled);
}

function ensureDebug(
  state: NonNullable<ReturnType<typeof getAuditContext>>
): AuditDebugPayload {
  if (!state.debug) {
    state.debug = {
      sampled: true,
      sample_rate: state.debugSampleRate,
      redaction_version: state.debugRedactionVersion,
      truncated: false,
    };
  }
  return state.debug;
}

function fieldKeyOverhead(key: string): number {
  return 1 + Buffer.byteLength(JSON.stringify(key)) + 1;
}

function fieldContributionBytes(key: string, value: string): number {
  return fieldKeyOverhead(key) + Buffer.byteLength(JSON.stringify(value));
}

function basePayloadBytesWithoutField(
  debug: AuditDebugPayload,
  key: keyof AuditDebugPayload,
  truncated: boolean
): number {
  const clone: Record<string, unknown> = { ...debug, truncated };
  delete clone[key];
  return Buffer.byteLength(JSON.stringify(clone));
}

function setField(
  debug: AuditDebugPayload,
  key: keyof Omit<
    AuditDebugPayload,
    'sampled' | 'sample_rate' | 'redaction_version' | 'truncated'
  >,
  value: unknown,
  headers = false
): void {
  if (value === undefined) return;
  const prepared = headers
    ? redactHeaders(value as Record<string, string | undefined>)
    : value;
  const baseBytes = basePayloadBytesWithoutField(debug, key, debug.truncated);
  const remainingContribution = MAX_DEBUG_BYTES - baseBytes;
  const minimumContribution = fieldContributionBytes(
    key,
    JSON.stringify({ truncated: true })
  );
  if (remainingContribution < minimumContribution) {
    debug.truncated = true;
    delete debug[key];
    return;
  }

  let budget = Math.max(1, remainingContribution);
  let result = serializeDebugValue(prepared, budget);
  let contribution = fieldContributionBytes(key, result.value);
  let attempts = 0;
  while (contribution > remainingContribution && attempts < 8) {
    const ratio = remainingContribution / contribution;
    const nextBudget = Math.max(1, Math.floor(budget * Math.min(0.9, ratio)));
    if (nextBudget >= budget) break;
    budget = nextBudget;
    result = serializeDebugValue(prepared, budget);
    contribution = fieldContributionBytes(key, result.value);
    attempts++;
  }

  if (contribution > remainingContribution) {
    debug.truncated = true;
    delete debug[key];
    return;
  }

  if (result.truncated) debug.truncated = true;
  debug[key] = result.value;
}

export function captureAuditDebug(c: Context, patch: DebugCapturePatch): void {
  const state = getAuditContext(c);
  if (!state?.debugEnabled) return;
  const debug = ensureDebug(state);
  setField(debug, 'request_headers', patch.request_headers, true);
  setField(debug, 'request_body', patch.request_body);
  setField(debug, 'transformed_request', patch.transformed_request);
  setField(
    debug,
    'provider_request_headers',
    patch.provider_request_headers,
    true
  );
  setField(debug, 'provider_request_body', patch.provider_request_body);
  setField(debug, 'provider_response_body', patch.provider_response_body);
  setField(debug, 'mapped_response_body', patch.mapped_response_body);
  setField(debug, 'hook_results', patch.hook_results);
  setField(debug, 'error_details', patch.error_details);
}

export function captureAuditDebugError(c: Context, err: unknown): void {
  const state = getAuditContext(c);
  if (!state?.debugEnabled) return;
  const error =
    err && typeof err === 'object'
      ? {
          name: (err as any).name,
          message: (err as any).message,
          stack: (err as any).stack,
        }
      : { message: String(err) };
  captureAuditDebug(c, { error_details: error });
}

export function captureAuditDebugStream(c: Context, text: string): void {
  captureAuditDebug(c, { provider_response_body: { stream: text } });
}
