import { serve } from '@hono/node-server';
import Redis from 'ioredis';
import { createDeploymentStore } from '@gateway/control-schema';
import { createPool } from './db';
import { createConfigServiceApp } from './app';

function main() {
  const pool = createPool();
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required');
  const kv = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 1000,
    commandTimeout: 1000,
    retryStrategy: (times: number) =>
      Math.min(1000 * 2 ** Math.min(times, 5), 30000),
  });
  kv.on('error', () => {});
  const store = createDeploymentStore(kv as any);
  const app = createConfigServiceApp({ pool, store });
  const port = Number(process.env.PORT || 8791);
  serve({ fetch: app.fetch, port });
  console.log(`config-service listening on :${port}`);
}

main();
