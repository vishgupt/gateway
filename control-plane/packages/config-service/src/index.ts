import { serve } from '@hono/node-server';
import { createPool } from './db';
import { createConfigServiceApp } from './app';

function main() {
  const pool = createPool();
  const app = createConfigServiceApp({ pool });
  const port = Number(process.env.PORT || 8791);
  serve({ fetch: app.fetch, port });
  console.log(`config-service listening on :${port}`);
}

main();
