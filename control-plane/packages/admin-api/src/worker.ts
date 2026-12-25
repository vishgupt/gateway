import { Pool } from 'pg';
import Redis from 'ioredis';
import { createArtifactStore } from '@gateway/control-schema';
import { publishPendingOnce } from './publisher';
import { startPublishWorker } from './workerLoop';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required');
  const kv = new Redis(redisUrl);
  const store = createArtifactStore(kv as any);
  const intervalMs = Number(process.env.PUBLISH_POLL_MS || 1000);

  const stop = startPublishWorker({
    run: () => publishPendingOnce({ pool, store }),
    intervalMs,
    onError: (err) => console.error('publish error', err),
  });
  console.log(`publish worker running (interval ${intervalMs}ms)`);

  const shutdown = async () => {
    stop();
    await pool.end().catch(() => {});
    kv.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
