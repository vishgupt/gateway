import { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createAuditState, markAuditFailure } from './context';
import { buildAuditEvent } from './eventBuilder';
import {
  AuditEmitter,
  EmitterMetrics,
  createDefaultAuditEmitter,
} from './emitter';
import { recordObservedUsage } from './usageAccounting';
import { tapSseUsage } from '../policyEnforcer/usage';
import {
  captureAuditDebugError,
  captureAuditDebugStream,
} from './debugCapture';

interface DropErrorDetails {
  message?: string;
  code?: string;
  path?: string;
  syscall?: string;
}

function describeDropError(error: unknown): DropErrorDetails | undefined {
  if (error === undefined || error === null) return undefined;
  if (typeof error === 'object') {
    const source = error as Record<string, unknown>;
    const details: DropErrorDetails = {};
    if (typeof source.message === 'string') details.message = source.message;
    if (typeof source.code === 'string') details.code = source.code;
    if (typeof source.path === 'string') details.path = source.path;
    if (typeof source.syscall === 'string') details.syscall = source.syscall;
    if (Object.keys(details).length > 0) return details;
  }
  return { message: String(error) };
}

export function createEmitterDropReporter(
  options: {
    warn?: (message: string) => void;
    now?: () => number;
    rateLimitMs?: number;
  } = {}
): (
  event: ReturnType<typeof buildAuditEvent>,
  kind: 'debug' | 'audit',
  error?: unknown
) => void {
  const warn = options.warn ?? ((message: string) => console.error(message));
  const now = options.now ?? (() => Date.now());
  const rateLimitMs = options.rateLimitMs ?? 1000;
  let lastDropLogAt = 0;
  let droppedSinceLog = 0;
  let lastError: DropErrorDetails | undefined;

  return (event, kind, error) => {
    droppedSinceLog++;
    if (error !== undefined && error !== null) {
      lastError = describeDropError(error);
    }
    const current = now();
    if (lastDropLogAt !== 0 && current - lastDropLogAt < rateLimitMs) return;
    lastDropLogAt = current;
    const count = droppedSinceLog;
    droppedSinceLog = 0;
    const errorDetails = lastError;
    lastError = undefined;
    try {
      const payload: Record<string, unknown> = {
        level: 'warn',
        component: 'audit_emitter',
        event: 'event_dropped',
        kind,
        dropped: count,
        event_id: event.event_id,
        event_type: event.event_type,
      };
      if (errorDetails) payload.error = errorDetails;
      warn(JSON.stringify(payload));
    } catch {}
  };
}

const reportEmitterDrop = createEmitterDropReporter();

let defaultEmitter: AuditEmitter = createDefaultAuditEmitter({
  onDrop: reportEmitterDrop,
});

export function setDefaultAuditEmitter(emitter: AuditEmitter): void {
  defaultEmitter = emitter;
}

export function getDefaultAuditEmitter(): AuditEmitter {
  return defaultEmitter;
}

export interface LoggingPipelineHealth {
  ok: boolean;
  status: 'ok' | 'degraded';
  metrics: EmitterMetrics;
}

export function getLoggingPipelineHealth(): LoggingPipelineHealth {
  const metrics = getDefaultAuditEmitter().getMetrics();
  const degraded =
    metrics.droppedAudit > 0 ||
    metrics.droppedDebug > 0 ||
    metrics.serializationErrors > 0;
  return {
    ok: !degraded,
    status: degraded ? 'degraded' : 'ok',
    metrics,
  };
}

function classifyDefaultOutcome(state: {
  statusCode: number | null;
  outcome: ReturnType<typeof createAuditState>['outcome'];
  errorCode: string | null;
}): void {
  const status = state.statusCode ?? 0;
  if (!state.outcome) {
    if (status === 246 || status === 446) {
      state.outcome = 'policy_rejected';
    } else if (status >= 200 && status < 400) {
      state.outcome = 'success';
    } else if (status === 401 || status === 403) {
      state.outcome = 'auth_rejected';
    } else if (status >= 500) {
      state.outcome = 'provider_error';
    } else {
      state.outcome = 'client_error';
    }
  }
  if (state.errorCode) return;
  if (status === 246 || status === 446) {
    state.errorCode = 'hooks_failed';
    return;
  }
  if (status < 400) return;
  if (state.outcome === 'auth_rejected') {
    state.errorCode = 'invalid_api_key';
  } else if (state.outcome === 'policy_rejected') {
    state.errorCode = 'rate_limit_exceeded';
  } else if (state.outcome === 'config_rejected') {
    state.errorCode = 'config_unavailable';
  } else if (state.outcome === 'aborted') {
    state.errorCode = 'client_aborted';
  } else if (state.outcome === 'provider_error') {
    state.errorCode = 'provider_error';
  } else {
    state.errorCode = 'request_invalid';
  }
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
  emitter.emit(buildAuditEvent(state, now, completedAt));
}

function wrapStreamForAbort(
  stream: ReadableStream<Uint8Array>,
  onAbort: () => void
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        onAbort();
        controller.error(error);
      }
    },
    cancel(reason) {
      onAbort();
      return reader.cancel(reason);
    },
  });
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
      if (err instanceof HTTPException) {
        state.statusCode = err.getResponse().status;
      } else {
        state.statusCode = 500;
        if (!state.outcome) {
          markAuditFailure(
            c,
            'provider_error',
            state.errorCode ?? 'provider_error'
          );
        }
      }
      classifyDefaultOutcome(state);
      captureAuditDebugError(c, err);
      emitOnce(c, emitter, now);
      throw thrown;
    }

    if (state.debugEnabled && !state.debug?.error_details) {
      const handlerError = (c as any).error;
      if (handlerError) captureAuditDebugError(c, handlerError);
    }

    if (!state.statusCode) {
      state.statusCode = c.res.status;
    }
    classifyDefaultOutcome(state);

    state.ttfbMs = state.ttfbMs ?? Math.max(0, now() - state.startedAt);

    const res = c.res;
    if (isEventStream(res) && res.body) {
      state.stream = true;
      const meta = (c as any).get('policyUsageMeta') as
        | { provider?: string; model?: string }
        | undefined;
      const recordUsage = shouldRecordStreamUsage(res);
      let usageDone = Promise.resolve();
      let completed = false;
      let aborted = false;
      const STREAM_DEBUG_BYTE_LIMIT = 256 * 1024;
      let streamDebug = '';
      let streamDebugBytes = 0;
      let debugDecoder: TextDecoder | null = null;
      let streamBody = res.body;
      if (state.debugEnabled) {
        debugDecoder = new TextDecoder();
        const debugTap = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk);
            if (streamDebugBytes < STREAM_DEBUG_BYTE_LIMIT) {
              const remaining = STREAM_DEBUG_BYTE_LIMIT - streamDebugBytes;
              const piece =
                chunk.byteLength > remaining
                  ? chunk.subarray(0, remaining)
                  : chunk;
              streamDebug += debugDecoder!.decode(piece, { stream: true });
              streamDebugBytes += piece.byteLength;
            }
          },
          flush() {
            if (streamDebugBytes < STREAM_DEBUG_BYTE_LIMIT) {
              streamDebug += debugDecoder!.decode();
            }
          },
        });
        streamBody = res.body.pipeThrough(debugTap);
      }
      const tapped = tapSseUsage(
        streamBody,
        (usage) => {
          if (!recordUsage) return;
          usageDone = recordObservedUsage(c, usage, meta).catch(() => {});
        },
        () => {
          completed = true;
          if (state.debugEnabled) captureAuditDebugStream(c, streamDebug);
          void usageDone.finally(() => emitOnce(c, emitter, now));
        }
      );
      const abortable = wrapStreamForAbort(tapped, () => {
        if (completed || aborted) return;
        aborted = true;
        if (state.debugEnabled) captureAuditDebugStream(c, streamDebug);
        state.outcome = 'aborted';
        state.errorCode = state.errorCode ?? 'client_aborted';
        if (!state.statusCode) state.statusCode = 499;
        void usageDone.finally(() => emitOnce(c, emitter, now));
      });
      c.res = new Response(abortable, {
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
