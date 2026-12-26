import { createTestDb } from './helpers/db';

describe('migrations', () => {
  it('creates the clean baseline schema', async () => {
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
      for (const legacy of [
        'configs',
        'config_versions',
        'policy_rules',
        'policy_bindings',
        'outbox_events',
      ]) {
        expect(names).not.toContain(legacy);
      }

      const wsCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'workspaces'"
      );
      const wsColNames = wsCols.rows.map((r) => r.column_name);
      expect(wsColNames).toEqual(
        expect.arrayContaining(['release', 'gateway_settings'])
      );
      expect(wsColNames).not.toContain('enforcements');

      const orgCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations'"
      );
      expect(orgCols.rows.map((r) => r.column_name)).toContain(
        'gateway_settings'
      );

      const keyCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'api_keys'"
      );
      const keyColNames = keyCols.rows.map((r) => r.column_name);
      expect(keyColNames).toContain('default_routing_config_id');
      expect(keyColNames).not.toContain('default_config_id');

      const priceCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'model_prices'"
      );
      expect(priceCols.rows.map((r) => r.column_name)).not.toContain(
        'workspace_id'
      );
    } finally {
      await client.end();
    }
  });
});
