import type { AuditEvent } from './types';

export interface EmitterMetrics {
  enqueued: number;
  written: number;
  droppedDebug: number;
  droppedAudit: number;
  serializationErrors: number;
  queueDepth: number;
}

export interface AuditEmitterOptions {
  write?: (line: string) => boolean | void;
  maxQueueSize?: number;
  now?: () => number;
  onDrop?: (event: AuditEvent, kind: 'debug' | 'audit') => void;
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

export function createAuditEmitter(
  options: AuditEmitterOptions = {}
): AuditEmitter {
  const maxQueueSize = options.maxQueueSize ?? 1000;
  const write =
    options.write ??
    ((line: string) => {
      if (typeof process === 'undefined' || !process.stdout) {
        throw new Error('process.stdout is unavailable');
      }
      return process.stdout.write(line);
    });
  const queue: QueueEntry[] = [];
  const waiters: Array<() => void> = [];
  let draining = false;
  let closed = false;
  let closing = false;
  const metrics: EmitterMetrics = {
    enqueued: 0,
    written: 0,
    droppedDebug: 0,
    droppedAudit: 0,
    serializationErrors: 0,
    queueDepth: 0,
  };

  const resolveWaiters = () => {
    if (queue.length === 0 && !draining) {
      while (waiters.length) waiters.shift()?.();
    }
  };

  const serialize = (event: AuditEvent): string | null => {
    try {
      return JSON.stringify(event) + '\n';
    } catch {
      metrics.serializationErrors++;
      return null;
    }
  };

  const scheduleDrain = () => {
    if (draining || queue.length === 0) return;
    draining = true;
    setImmediate(() => {
      drain();
    });
  };

  const drain = () => {
    while (queue.length > 0) {
      const entry = queue.shift() as QueueEntry;
      metrics.queueDepth = queue.length;
      let result: boolean | void;
      try {
        result = write(entry.line);
      } catch {
        metrics.droppedAudit++;
        options.onDrop?.(entry.event, 'audit');
        continue;
      }
      metrics.written++;
      if (result === false) {
        draining = false;
        if (queue.length > 0) scheduleDrain();
        else resolveWaiters();
        return;
      }
    }
    draining = false;
    resolveWaiters();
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
    if (queue.length === 0 && !draining) return Promise.resolve();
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
