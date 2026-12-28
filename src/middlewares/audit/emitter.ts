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
      if (typeof process === 'undefined' || !process.stdout) return true;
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

  const drain = () => {
    while (queue.length > 0) {
      const entry = queue[0];
      const result = write(entry.line);
      if (result === false) {
        draining = false;
        return;
      }
      queue.shift();
      metrics.written++;
      metrics.queueDepth = queue.length;
    }
    draining = false;
    resolveWaiters();
  };

  const scheduleDrain = () => {
    if (draining || queue.length === 0) return;
    draining = true;
    setImmediate(() => {
      drain();
    });
  };

  const enqueue = (event: AuditEvent, line: string): boolean => {
    if (queue.length >= maxQueueSize) return false;
    queue.push({
      line,
      eventId: event.event_id,
      event,
      hasDebug: Boolean(event.debug),
    });
    metrics.enqueued++;
    metrics.queueDepth = queue.length;
    scheduleDrain();
    return true;
  };

  const evictDebugEntry = (): boolean => {
    const index = queue.findIndex((entry) => entry.hasDebug);
    if (index === -1) return false;
    const [evicted] = queue.splice(index, 1);
    metrics.droppedDebug++;
    metrics.queueDepth = queue.length;
    options.onDrop?.(evicted.event, 'debug');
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
      if (closed || closing) return;

      const line = serialize(event);
      if (line === null) return;

      if (enqueue(event, line)) return;

      if (event.debug) {
        metrics.droppedDebug++;
        options.onDrop?.(event, 'debug');
        const auditOnly: AuditEvent = { ...event };
        delete auditOnly.debug;
        const auditLine = serialize(auditOnly);
        if (auditLine === null) return;
        if (evictDebugEntry() && enqueue(auditOnly, auditLine)) return;
        metrics.droppedAudit++;
        options.onDrop?.(event, 'audit');
        return;
      }

      if (evictDebugEntry() && enqueue(event, line)) return;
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
