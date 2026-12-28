import { serve } from '@hono/node-server';
import { Pool } from 'pg';
import { loadManifestSigningKey } from '@gateway/control-schema';
import { createAdminApp } from './app';

async function main() {
  loadManifestSigningKey();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const app = createAdminApp({ pool });
  const port = Number(process.env.PORT || 8790);

  serve({ fetch: app.fetch, port });
  console.log(`admin-api listening on :${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
