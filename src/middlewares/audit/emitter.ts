import type { AuditEvent } from './types';
import { createRotatingFileWriter } from './fileWriter';

export interface EmitterMetrics {
  enqueued: number;
  written: number;
  droppedDebug: number;
  droppedAudit: number;
  serializationErrors: number;
  queueDepth: number;
}

export type AuditWriteCallback = (error?: unknown) => void;

export interface AuditEmitterOptions {
  write?: (line: string, callback?: AuditWriteCallback) => boolean | void;
  waitForDrain?: (callback: () => void) => void | (() => void);
  maxQueueSize?: number;
  now?: () => number;
  onDrop?: (
    event: AuditEvent,
    kind: 'debug' | 'audit',
    error?: unknown
  ) => void;
}

export interface AuditEmitter {
  emit(event: AuditEvent): void;
  flush(): Promise<void>;
  close(): Promise<void>;
  getMetrics(): EmitterMetrics;
}

interface QueueEntry {
  line: string;
  eventId: string;
  event: AuditEvent;
  hasDebug: boolean;
}

interface ProcessStdoutLike {
  write(line: string, callback?: (error?: Error | null) => void): boolean;
  once?: (event: string, listener: () => void) => void;
  removeListener?: (event: string, listener: () => void) => void;
}

function getProcessStdout(): ProcessStdoutLike | null {
  const proc = (globalThis as any)?.process;
  const stdout = proc?.stdout as ProcessStdoutLike | undefined;
  if (!stdout || typeof stdout.write !== 'function') return null;
  return stdout;
}

function scheduleTick(callback: () => void): void {
  const setImmediateFn = (globalThis as any)?.setImmediate;
  if (typeof setImmediateFn === 'function') {
    setImmediateFn(callback);
    return;
  }
  setTimeout(callback, 0);
}

function createDisabledEmitter(
  options: AuditEmitterOptions,
  metrics: EmitterMetrics
): AuditEmitter {
  return {
    emit(event) {
      metrics.droppedAudit++;
      options.onDrop?.(event, 'audit');
    },
    flush() {
      return Promise.resolve();
    },
    close() {
      return Promise.resolve();
    },
    getMetrics() {
      return { ...metrics, queueDepth: 0 };
    },
  };
}

export function createAuditEmitter(
  options: AuditEmitterOptions = {}
): AuditEmitter {
  const maxQueueSize = options.maxQueueSize ?? 1000;
  const metrics: EmitterMetrics = {
    enqueued: 0,
    written: 0,
    droppedDebug: 0,
    droppedAudit: 0,
    serializationErrors: 0,
    queueDepth: 0,
  };

  const stdout = options.write ? null : getProcessStdout();
  if (!options.write && !stdout) {
    return createDisabledEmitter(options, metrics);
  }

  const write: (line: string, callback?: AuditWriteCallback) => boolean | void =
    options.write ??
    ((line, callback) =>
      stdout!.write(line, (error) => callback?.(error ?? undefined)));
  const usesCallback = write.length >= 2;
  const waitForDrain =
    options.waitForDrain ??
    (stdout
      ? (callback: () => void) => {
          if (stdout.once) {
            const listener = () => callback();
            stdout.once('drain', listener);
            return () => stdout.removeListener?.('drain', listener);
          }
          const timer = setTimeout(callback, 0);
          return () => clearTimeout(timer);
        }
      : undefined);

  const queue: QueueEntry[] = [];
  const waiters: Array<() => void> = [];
  let draining = false;
  let blocked = false;
  let blockedEntry: QueueEntry | null = null;
  let cancelDrain: (() => void) | null = null;
  let pendingWrites = 0;
  let closed = false;
  let closing = false;

  const isIdle = () =>
    queue.length === 0 && !draining && !blocked && pendingWrites === 0;

  const resolveWaiters = () => {
    if (!isIdle()) return;
    while (waiters.length) waiters.shift()?.();
  };

  const serialize = (event: AuditEvent): string | null => {
    try {
      return JSON.stringify(event) + '\n';
    } catch {
      metrics.serializationErrors++;
      return null;
    }
  };

  const armDrain = (onDrain: () => void): (() => void) => {
    if (!waitForDrain) return () => {};
    let active = true;
    let unsubscribe: void | (() => void);
    const handler = () => {
      if (!active) return;
      active = false;
      if (typeof unsubscribe === 'function') unsubscribe();
      onDrain();
    };
    try {
      unsubscribe = waitForDrain(handler);
    } catch {
      unsubscribe = undefined;
      handler();
    }
    if (!active && typeof unsubscribe === 'function') unsubscribe();
    return () => {
      if (!active) return;
      active = false;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  };

  const scheduleDrain = () => {
    if (draining || blocked || queue.length === 0) return;
    draining = true;
    scheduleTick(() => {
      if (closed) {
        draining = false;
        resolveWaiters();
        return;
      }
      drain();
    });
  };

  const drain = () => {
    while (!blocked && queue.length > 0) {
      const entry = queue.shift() as QueueEntry;
      metrics.queueDepth = queue.length;
      let done = false;
      let unblock: (() => void) | null = null;
      const finish = (error?: unknown) => {
        if (done) return;
        done = true;
        if (usesCallback) pendingWrites = Math.max(0, pendingWrites - 1);
        if (error) {
          metrics.droppedAudit++;
          options.onDrop?.(entry.event, 'audit', error);
        } else {
          metrics.written++;
        }
        if (blocked && blockedEntry === entry) unblock?.();
        if (!blocked && queue.length > 0) scheduleDrain();
        resolveWaiters();
      };

      let result: boolean | void;
      if (usesCallback) {
        pendingWrites++;
        try {
          result = write(entry.line, (error?: unknown) =>
            finish(error ?? undefined)
          );
        } catch (error) {
          finish(error);
          result = true;
        }
        if (done) result = true;
      } else {
        try {
          result = write(entry.line);
        } catch (error) {
          finish(error);
          result = true;
        }
        if (result !== false) finish();
      }

      if (result === false && !done) {
        blocked = true;
        blockedEntry = entry;
        unblock = () => {
          if (!blocked || blockedEntry !== entry) return;
          blocked = false;
          blockedEntry = null;
          const cleanup = cancelDrain;
          cancelDrain = null;
          cleanup?.();
          if (!usesCallback && !done) finish();
          scheduleDrain();
        };
        if (waitForDrain) {
          cancelDrain = armDrain(unblock);
        } else if (!usesCallback) {
          const timer = setTimeout(() => unblock?.(), 0);
          cancelDrain = () => clearTimeout(timer);
        }
        draining = false;
        return;
      }
    }
    draining = false;
    resolveWaiters();
    if (!blocked && queue.length > 0) scheduleDrain();
  };

  const pushEntry = (event: AuditEvent, line: string) => {
    queue.push({
      line,
      eventId: event.event_id,
      event,
      hasDebug: Boolean(event.debug),
    });
    metrics.enqueued++;
    metrics.queueDepth = queue.length;
    scheduleDrain();
  };

  const admit = (event: AuditEvent, line: string): boolean => {
    if (queue.length < maxQueueSize) {
      pushEntry(event, line);
      return true;
    }
    const index = queue.findIndex((entry) => entry.hasDebug);
    if (index === -1) return false;
    const [evicted] = queue.splice(index, 1);
    metrics.droppedDebug++;
    metrics.queueDepth = queue.length;
    options.onDrop?.(evicted.event, 'debug');
    pushEntry(event, line);
    return true;
  };

  const flush = (): Promise<void> => {
    if (isIdle()) return Promise.resolve();
    return new Promise((resolve) => {
      waiters.push(resolve);
      scheduleDrain();
    });
  };

  return {
    emit(event) {
      if (closed || closing) {
        metrics.droppedAudit++;
        options.onDrop?.(event, 'audit');
        return;
      }

      const line = serialize(event);
      if (line === null) {
        metrics.droppedAudit++;
        options.onDrop?.(event, 'audit');
        return;
      }

      if (queue.length < maxQueueSize) {
        pushEntry(event, line);
        return;
      }

      if (event.debug) {
        metrics.droppedDebug++;
        options.onDrop?.(event, 'debug');
        const auditOnly: AuditEvent = { ...event };
        delete auditOnly.debug;
        const auditLine = serialize(auditOnly);
        if (auditLine === null) {
          metrics.droppedAudit++;
          options.onDrop?.(event, 'audit');
          return;
        }
        if (admit(auditOnly, auditLine)) return;
        metrics.droppedAudit++;
        options.onDrop?.(event, 'audit');
        return;
      }

      if (admit(event, line)) return;
      metrics.droppedAudit++;
      options.onDrop?.(event, 'audit');
    },
    flush,
    async close() {
      if (closed) return;
      closing = true;
      await flush();
      closed = true;
      closing = false;
    },
    getMetrics() {
      return { ...metrics, queueDepth: queue.length };
    },
  };
}

function envPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function createDefaultAuditEmitter(
  options: AuditEmitterOptions = {},
  env: Record<string, string | undefined> = (globalThis as any)?.process?.env ??
    {}
): AuditEmitter {
  const filePath = env.AUDIT_LOG_FILE?.trim();
  if (!filePath) return createAuditEmitter(options);
  const write = createRotatingFileWriter({
    filePath,
    maxBytes: envPositiveInt(env.AUDIT_LOG_MAX_BYTES, 104857600),
    maxFiles: envPositiveInt(env.AUDIT_LOG_MAX_FILES, 3),
  });
  return createAuditEmitter({ ...options, write });
}
