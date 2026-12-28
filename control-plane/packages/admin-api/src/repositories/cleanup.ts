export async function deleteWorkspaceWithCleanup(
  pool: { connect?: (...a: any[]) => Promise<any> },
  workspaceId: string
): Promise<boolean> {
  const client = await (pool as any).connect();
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
    await client.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteOrganizationWithCleanup(
  pool: { connect?: (...a: any[]) => Promise<any> },
  orgId: string
): Promise<boolean> {
  const client = await (pool as any).connect();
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
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
