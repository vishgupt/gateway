import { ArtifactStore } from '@gateway/control-schema';
import { enqueuePublishJob } from './publishJobs';
import { deleteWorkspaceWithCleanup } from './cleanup';
import { mapWorkspace, type WorkspaceRecord } from './organizations';

export function createWorkspaceRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async list(orgId?: string): Promise<WorkspaceRecord[]> {
      const base = `SELECT w.id, w.org_id, w.name, w.created_at, o.name AS organization_name
        FROM workspaces w JOIN organizations o ON o.id = w.org_id`;
      const res = await pool.query(
        orgId
          ? `${base} WHERE w.org_id = $1 ORDER BY w.created_at`
          : `${base} ORDER BY w.created_at`,
        orgId ? [orgId] : []
      );
      return res.rows.map(mapWorkspace);
    },

    async get(id: string): Promise<WorkspaceRecord | null> {
      const res = await pool.query(
        `SELECT w.id, w.org_id, w.name, w.created_at, o.name AS organization_name
         FROM workspaces w JOIN organizations o ON o.id = w.org_id
         WHERE w.id = $1`,
        [id]
      );
      return res.rows[0] ? mapWorkspace(res.rows[0]) : null;
    },

    async create(orgId: string, name: string): Promise<WorkspaceRecord | null> {
      const orgRes = await pool.query(
        'SELECT id, name FROM organizations WHERE id = $1',
        [orgId]
      );
      if (!orgRes.rows[0]) return null;
      const res = await pool.query(
        'INSERT INTO workspaces (org_id, name) VALUES ($1,$2) RETURNING *',
        [orgId, name]
      );
      return mapWorkspace({
        ...res.rows[0],
        organization_name: orgRes.rows[0].name,
      });
    },

    async update(id: string, name: string): Promise<WorkspaceRecord | null> {
      const res = await pool.query(
        `UPDATE workspaces w SET name = $2, updated_at = now()
         FROM organizations o
         WHERE w.id = $1 AND o.id = w.org_id
         RETURNING w.id, w.org_id, w.name, w.created_at, o.name AS organization_name`,
        [id, name]
      );
      return res.rows[0] ? mapWorkspace(res.rows[0]) : null;
    },

    async remove(id: string, store?: ArtifactStore): Promise<boolean> {
      return deleteWorkspaceWithCleanup(pool, store, id);
    },

    async getEnforcements(
      workspaceId: string
    ): Promise<Record<string, any> | null> {
      const res = await pool.query(
        'SELECT enforcements FROM workspaces WHERE id = $1',
        [workspaceId]
      );
      if (!res.rows[0]) return null;
      return res.rows[0].enforcements ?? {};
    },

    async setEnforcements(
      workspaceId: string,
      enforcements: Record<string, any>
    ): Promise<boolean> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const res = await client.query(
          'UPDATE workspaces SET enforcements = $2, updated_at = now() WHERE id = $1 RETURNING id',
          [workspaceId, enforcements]
        );
        if (!res.rows[0]) {
          await client.query('ROLLBACK');
          return false;
        }
        await enqueuePublishJob(client, {
          workspaceId,
          entityType: 'enforcement',
          entityId: workspaceId,
        });
        await client.query('COMMIT');
        return true;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

export type WorkspaceRepo = ReturnType<typeof createWorkspaceRepo>;
