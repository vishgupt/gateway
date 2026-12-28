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
          'guardrails',
          'api_keys',
          'workspace_deployments',
          'policies',
          'model_prices',
          'active_api_keys',
          'active_routing_configs',
          'data_plane_instances',
          'deployment_sync_acks',
          'global_config_state',
        ])
      );
      for (const legacy of [
        'configs',
        'config_versions',
        'routing_config_versions',
        'release_manifests',
        'publish_jobs',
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
        expect.arrayContaining([
          'draft_revision',
          'active_deployment_id',
          'gateway_settings',
        ])
      );
      expect(wsColNames).not.toContain('desired_deployment_id');
      const indexes = await client.query(
        "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'workspace_deployments'"
      );
      const indexNames = indexes.rows.map((r) => r.indexname);
      expect(indexNames).toContain('workspace_deployments_one_pending_idx');
      expect(indexNames).not.toContain('workspace_deployments_one_active_idx');
      expect(wsColNames).not.toContain('release');
      expect(wsColNames).not.toContain('enforcements');

      const rcCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'routing_configs'"
      );
      const rcColNames = rcCols.rows.map((r) => r.column_name);
      expect(rcColNames).toContain('config');
      expect(rcColNames).not.toContain('current_version_id');

      const keyCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'api_keys'"
      );
      const keyColNames = keyCols.rows.map((r) => r.column_name);
      expect(keyColNames).toContain('default_routing_config_id');
      expect(keyColNames).not.toContain('default_config_id');

      const orgCols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations'"
      );
      expect(orgCols.rows.map((r) => r.column_name)).toEqual(
        expect.arrayContaining(['gateway_settings', 'draft_revision'])
      );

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
