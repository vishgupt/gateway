type QueryClient = {
  query: (sql: string, params?: any[]) => Promise<any>;
};

type ConnectablePool = QueryClient & {
  connect?: (...args: any[]) => Promise<any>;
};

export async function bumpDraftRevision(
  client: QueryClient,
  workspaceId: string
) {
  await client.query(
    'UPDATE workspaces SET draft_revision = draft_revision + 1, updated_at = now() WHERE id = $1',
    [workspaceId]
  );
}

export async function withWorkspaceDraft<T>(
  pool: ConnectablePool,
  workspaceId: string,
  fn: (
    client: any,
    workspace: { id: string; draft_revision: number }
  ) => Promise<{ changed: boolean; value: T }>
): Promise<T | null> {
  if (!pool.connect) throw new Error('db_pool_connect_required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const wsRes = await client.query(
      'SELECT id, draft_revision FROM workspaces WHERE id = $1 FOR UPDATE',
      [workspaceId]
    );
    const ws = wsRes.rows[0];
    if (!ws) {
      await client.query('ROLLBACK');
      return null;
    }
    const out = await fn(client, {
      id: ws.id,
      draft_revision: Number(ws.draft_revision),
    });
    if (out.changed) {
      await bumpDraftRevision(client, workspaceId);
    }
    await client.query('COMMIT');
    return out.value;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function withOrgConfigTransaction<T>(
  pool: ConnectablePool,
  orgId: string,
  fn: (
    client: any,
    org: { id: string; config_revision: number }
  ) => Promise<{ changed: boolean; value: T }>
): Promise<T | null> {
  if (!pool.connect) throw new Error('db_pool_connect_required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orgRes = await client.query(
      'SELECT id, config_revision FROM organizations WHERE id = $1 FOR UPDATE',
      [orgId]
    );
    const org = orgRes.rows[0];
    if (!org) {
      await client.query('ROLLBACK');
      return null;
    }
    const out = await fn(client, {
      id: org.id,
      config_revision: Number(org.config_revision),
    });
    if (out.changed) {
      await client.query(
        `UPDATE organizations
         SET config_revision = config_revision + 1
         WHERE id = $1`,
        [orgId]
      );
    }
    await client.query('COMMIT');
    return out.value;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function withGlobalConfigTransaction<T>(
  pool: ConnectablePool,
  fn: (
    client: any,
    state: { id: string; prices_revision: number }
  ) => Promise<{ changed: boolean; value: T }>
): Promise<T> {
  if (!pool.connect) throw new Error('db_pool_connect_required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO global_config_state (id) VALUES ('global')
       ON CONFLICT (id) DO NOTHING`
    );
    const stateRes = await client.query(
      `SELECT id, prices_revision
       FROM global_config_state
       WHERE id = 'global'
       FOR UPDATE`
    );
    const state = stateRes.rows[0];
    const out = await fn(client, {
      id: state.id,
      prices_revision: Number(state.prices_revision),
    });
    if (out.changed) {
      await client.query(
        `UPDATE global_config_state
         SET prices_revision = prices_revision + 1,
             updated_at = now()
         WHERE id = 'global'`
      );
    }
    await client.query('COMMIT');
    return out.value;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
