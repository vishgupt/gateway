import {
  DeploymentStore,
  deploymentBundleRedisKey,
  deploymentRedisKey,
} from '@gateway/control-schema';

type Queryable = { query: (sql: string, params?: any[]) => Promise<any> };

export async function collectWorkspaceDeploymentCacheKeys(
  client: Queryable,
  workspaceIds: string[]
): Promise<string[]> {
  if (!workspaceIds.length) return [];
  const res = await client.query(
    `SELECT workspace_id, version
     FROM workspace_deployments
     WHERE workspace_id = ANY($1::uuid[])`,
    [workspaceIds]
  );
  const keys = new Set<string>();
  for (const wsId of workspaceIds) keys.add(deploymentRedisKey(wsId));
  for (const row of res.rows) {
    keys.add(deploymentBundleRedisKey(row.workspace_id, Number(row.version)));
  }
  return Array.from(keys);
}

async function cleanupKeys(store: DeploymentStore | undefined, keys: string[]) {
  if (!store || !keys.length) return;
  try {
    await store.delete(...keys);
  } catch (err) {
    console.error('deployment cache cleanup error', err);
  }
}

export async function deleteWorkspaceWithCleanup(
  pool: { connect?: (...a: any[]) => Promise<any> },
  store: DeploymentStore | undefined,
  workspaceId: string
): Promise<boolean> {
  const client = await (pool as any).connect();
  let keys: string[] = [];
  try {
    await client.query('BEGIN');
    const ws = await client.query(
      'SELECT id FROM workspaces WHERE id = $1 FOR UPDATE',
      [workspaceId]
    );
    if (!ws.rows[0]) {
      await client.query('ROLLBACK');
      return false;
    }
    keys = await collectWorkspaceDeploymentCacheKeys(client, [workspaceId]);
    await client.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await cleanupKeys(store, keys);
  return true;
}

export async function deleteOrganizationWithCleanup(
  pool: { connect?: (...a: any[]) => Promise<any> },
  store: DeploymentStore | undefined,
  orgId: string
): Promise<boolean> {
  const client = await (pool as any).connect();
  let keys: string[] = [];
  try {
    await client.query('BEGIN');
    const org = await client.query(
      'SELECT id FROM organizations WHERE id = $1 FOR UPDATE',
      [orgId]
    );
    if (!org.rows[0]) {
      await client.query('ROLLBACK');
      return false;
    }
    const wsRes = await client.query(
      'SELECT id FROM workspaces WHERE org_id = $1',
      [orgId]
    );
    const workspaceIds = wsRes.rows.map((r: any) => r.id);
    keys = await collectWorkspaceDeploymentCacheKeys(client, workspaceIds);
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await cleanupKeys(store, keys);
  return true;
}
