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

function serializeFullField(value: unknown, headers: boolean): string {
  const prepared = headers
    ? redactHeaders(value as Record<string, string | undefined>)
    : value;
  return serializeDebugValue(prepared, Number.POSITIVE_INFINITY).value;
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

function buildTruncatedFieldValue(
  key: string,
  fullValue: string,
  remainingContribution: number
): string | undefined {
  const maxEscapedValueBytes = remainingContribution - fieldKeyOverhead(key);
  if (maxEscapedValueBytes <= 0) return undefined;
  const wrap = (preview: string) =>
    JSON.stringify({ truncated: true, preview });
  const fits = (candidate: string) =>
    Buffer.byteLength(JSON.stringify(candidate)) <= maxEscapedValueBytes;
  if (!fits(wrap(''))) return undefined;

  let low = 0;
  let high = fullValue.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(wrap(fullValue.slice(0, mid)))) low = mid;
    else high = mid - 1;
  }
  return wrap(fullValue.slice(0, low));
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
  const fullValue = serializeFullField(value, headers);
  const baseBytes = basePayloadBytesWithoutField(debug, key, debug.truncated);
  const remaining = MAX_DEBUG_BYTES - baseBytes;
  if (fieldContributionBytes(key, fullValue) <= remaining) {
    debug[key] = fullValue;
    return;
  }

  debug.truncated = true;
  const truncatedBaseBytes = basePayloadBytesWithoutField(debug, key, true);
  const truncatedRemaining = MAX_DEBUG_BYTES - truncatedBaseBytes;
  const truncatedValue = buildTruncatedFieldValue(
    key,
    fullValue,
    truncatedRemaining
  );
  if (truncatedValue === undefined) {
    delete debug[key];
    return;
  }
  debug[key] = truncatedValue;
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
