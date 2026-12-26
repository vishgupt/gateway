import { createTestDb } from './helpers/db';

describe('migrations', () => {
  it('creates core tables', async () => {
    const client = await createTestDb();
    try {
      const res = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'`
      );
      const names = res.rows.map((r) => r.table_name);
      expect(names).toEqual(
        expect.arrayContaining([
          'organizations',
          'workspaces',
          'providers',
          'routing_configs',
          'routing_config_versions',
          'api_keys',
          'release_manifests',
          'publish_jobs',
          'policies',
          'model_prices',
        ])
      );
      const cols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'workspaces'"
      );
      const wsCols = cols.rows.map((r) => r.column_name);
      expect(wsCols).toContain('release');
      expect(wsCols).toContain('gateway_settings');
      expect(wsCols).not.toContain('enforcements');
      const orgCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations'"
      );
      expect(orgCols.rows.map((r) => r.column_name)).toContain(
        'gateway_settings'
      );
    } finally {
      await client.end();
    }
  });
});
