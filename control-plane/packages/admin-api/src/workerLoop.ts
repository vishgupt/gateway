export interface PublishWorkerOptions {
  run: () => Promise<unknown>;
  intervalMs?: number;
  onError?: (err: unknown) => void;
}

export function startPublishWorker(options: PublishWorkerOptions): () => void {
  const intervalMs = options.intervalMs ?? 1000;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await options.run();
    } catch (err) {
      options.onError?.(err);
    } finally {
      running = false;
    }
  }, intervalMs);
  if (typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }
  return () => clearInterval(timer);
}
