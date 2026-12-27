import { serve } from '@hono/node-server';
import { Pool } from 'pg';
import Redis from 'ioredis';
import {
  createDeploymentStore,
  loadManifestSigningKey,
} from '@gateway/control-schema';
import { createAdminApp } from './app';

async function main() {
  loadManifestSigningKey();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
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

  const app = createAdminApp({ pool, store });
  const port = Number(process.env.PORT || 8790);

  serve({ fetch: app.fetch, port });
  console.log(`admin-api listening on :${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
