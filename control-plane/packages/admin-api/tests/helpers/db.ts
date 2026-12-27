import { Client } from 'pg';
import { resolve } from 'path';
import { runMigrations } from '@gateway/control-schema/src/db/migrate';

const MIGRATIONS_DIR = resolve(process.cwd(), 'control-plane/migrations');

export async function createTestDb(): Promise<Client> {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('TEST_DATABASE_URL is required for DB tests');
  }
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  await runMigrations(client, MIGRATIONS_DIR);
  return client;
}

export async function truncateAll(client: Client): Promise<void> {
  await client.query(
    'TRUNCATE organizations, workspaces, providers, routing_configs, guardrails, api_keys, workspace_deployments, policies, model_prices, global_config_state RESTART IDENTITY CASCADE'
  );
  await client.query(
    `INSERT INTO global_config_state (id) VALUES ('global')
     ON CONFLICT (id) DO NOTHING`
  );
}
