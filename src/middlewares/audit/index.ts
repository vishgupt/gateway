import { Context } from 'hono';
import { createAuditState, markAuditFailure } from './context';
import { buildAuditEvent } from './eventBuilder';
import { AuditEmitter, createAuditEmitter } from './emitter';
import { recordObservedUsage } from './usageAccounting';
import { tapSseUsage } from '../policyEnforcer/usage';
import {
  captureAuditDebugError,
  captureAuditDebugStream,
} from './debugCapture';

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
      markAuditFailure(
        c,
        'provider_error',
        state.errorCode ?? 'provider_error'
      );
      state.statusCode = 500;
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
