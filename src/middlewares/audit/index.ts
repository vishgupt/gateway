import { Context } from 'hono';
import { createAuditState, markAuditFailure } from './context';
import { buildAuditEvent } from './eventBuilder';
import { AuditEmitter, createAuditEmitter } from './emitter';
import { recordObservedUsage } from './usageAccounting';
import { tapSseUsage } from '../policyEnforcer/usage';

let defaultEmitter: AuditEmitter = createAuditEmitter();

export function setDefaultAuditEmitter(emitter: AuditEmitter): void {
  defaultEmitter = emitter;
}

export function getDefaultAuditEmitter(): AuditEmitter {
  return defaultEmitter;
}

function isEventStream(res: Response): boolean {
  return (res.headers.get('content-type') ?? '').includes('text/event-stream');
}

function emitOnce(c: Context, emitter: AuditEmitter, now: () => number): void {
  const state = (c as any).get('auditContext') as
    | ReturnType<typeof createAuditState>
    | undefined;
  if (!state || state.emitted) return;
  state.emitted = true;
  const completedAt = now();
  state.durationMs =
    state.durationMs ?? Math.max(0, completedAt - state.startedAt);
  emitter.emit(buildAuditEvent(state, now));
}

function shouldRecordStreamUsage(res: Response): boolean {
  return (
    res.status < 400 &&
    res.status !== 246 &&
    res.headers.get('x-portkey-cache-status') !== 'HIT'
  );
}

export function createAuditMiddleware(
  options: {
    emitter?: AuditEmitter;
    now?: () => number;
  } = {}
) {
  const now = options.now ?? (() => Date.now());

  return async (c: Context, next: any) => {
    if (!new URL(c.req.url).pathname.startsWith('/v1/')) {
      return next();
    }
    const emitter = options.emitter ?? defaultEmitter;
    const state = createAuditState(c, now);
    let thrown: unknown;
    try {
      await next();
    } catch (err) {
      thrown = err;
      const message =
        err && typeof err === 'object' && 'message' in err
          ? String((err as any).message)
          : 'request_failed';
      markAuditFailure(
        c,
        'provider_error',
        state.errorCode ?? 'provider_error'
      );
      state.statusCode = 500;
      if (state.debugEnabled) {
        state.debug = {
          ...(state.debug ?? {
            sampled: true,
            sample_rate: state.debugSampleRate,
            redaction_version: state.debugRedactionVersion,
            truncated: false,
          }),
          error_details: message,
        };
      }
      emitOnce(c, emitter, now);
      throw thrown;
    }

    if (!state.statusCode) {
      state.statusCode = c.res.status;
    }
    if (!state.outcome) {
      if (state.statusCode >= 200 && state.statusCode < 400) {
        state.outcome = 'success';
      } else if (state.statusCode === 401 || state.statusCode === 403) {
        state.outcome = 'auth_rejected';
      } else if (state.statusCode >= 500) {
        state.outcome = 'provider_error';
      } else {
        state.outcome = 'client_error';
      }
    }
    if (!state.errorCode && state.statusCode >= 400) {
      state.errorCode =
        state.outcome === 'auth_rejected'
          ? 'invalid_api_key'
          : state.outcome === 'policy_rejected'
            ? 'rate_limit_exceeded'
            : state.outcome === 'config_rejected'
              ? 'config_unavailable'
              : state.outcome === 'provider_error'
                ? 'provider_error'
                : 'request_invalid';
    }

    state.ttfbMs = state.ttfbMs ?? Math.max(0, now() - state.startedAt);

    const res = c.res;
    if (isEventStream(res) && res.body) {
      state.stream = true;
      const meta = (c as any).get('policyUsageMeta') as
        | { provider?: string; model?: string }
        | undefined;
      const recordUsage = shouldRecordStreamUsage(res);
      let usageDone = Promise.resolve();
      const tapped = tapSseUsage(
        res.body,
        (usage) => {
          if (!recordUsage) return;
          usageDone = recordObservedUsage(c, usage, meta).catch(() => {});
        },
        () => {
          void usageDone.finally(() => emitOnce(c, emitter, now));
        }
      );
      c.res = new Response(tapped, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
      return;
    }

    emitOnce(c, emitter, now);
  };
}

export const auditMiddleware = createAuditMiddleware();
