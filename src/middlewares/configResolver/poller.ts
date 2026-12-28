import { SyncContext } from './client';
import { WorkspaceSyncer } from './syncer';

export function startWorkspacePoller(options: {
  syncer: WorkspaceSyncer;
  ctx: SyncContext;
  intervalMs: number;
}): () => void {
  const intervalMs = Math.max(1, options.intervalMs);
  const initialRetryMs = Math.min(1000, intervalMs);
  let retryDelayMs = initialRetryMs;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const run = async () => {
    if (stopped) return;
    try {
      await options.syncer.pollDue(options.ctx);
    } catch {
      // readiness below decides whether to retry quickly
    }
    let ready = false;
    try {
      ready =
        typeof options.syncer.isDirectoryReady === 'function'
          ? await options.syncer.isDirectoryReady()
          : true;
    } catch {
      ready = false;
    }
    if (stopped) return;

    let nextDelay: number;
    if (ready) {
      retryDelayMs = initialRetryMs;
      nextDelay = intervalMs;
    } else {
      nextDelay = retryDelayMs;
      retryDelayMs = Math.min(retryDelayMs * 2, intervalMs);
    }
    timer = setTimeout(() => {
      void run();
    }, nextDelay);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
  };

  void run();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
