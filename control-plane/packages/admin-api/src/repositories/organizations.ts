import { DeploymentStore } from '@gateway/control-schema';
import { deleteOrganizationWithCleanup } from './cleanup';

export interface OrganizationRecord {
  id: string;
  name: string;
  createdAt: string;
  workspaceCount: number;
}

export interface WorkspaceRecord {
  id: string;
  organizationId: string;
  organizationName: string;
  name: string;
  createdAt: string;
}

function mapOrg(row: any): OrganizationRecord {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    workspaceCount: Number(row.workspace_count ?? 0),
  };
}

export function mapWorkspace(row: any): WorkspaceRecord {
  return {
    id: row.id,
    organizationId: row.org_id,
    organizationName: row.organization_name,
    name: row.name,
    createdAt: row.created_at,
  };
}

export function createOrganizationRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async list(): Promise<OrganizationRecord[]> {
      const res = await pool.query(
        `SELECT o.id, o.name, o.created_at, COUNT(w.id)::int AS workspace_count
         FROM organizations o
         LEFT JOIN workspaces w ON w.org_id = o.id
         GROUP BY o.id
         ORDER BY o.created_at`
      );
      return res.rows.map(mapOrg);
    },

    async get(id: string): Promise<OrganizationRecord | null> {
      const res = await pool.query(
        `SELECT o.id, o.name, o.created_at, COUNT(w.id)::int AS workspace_count
         FROM organizations o
         LEFT JOIN workspaces w ON w.org_id = o.id
         WHERE o.id = $1
         GROUP BY o.id`,
        [id]
      );
      return res.rows[0] ? mapOrg(res.rows[0]) : null;
    },

    async create(input: {
      name: string;
      initialWorkspaceName?: string;
    }): Promise<{
      organization: OrganizationRecord;
      workspace?: WorkspaceRecord;
    }> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const orgRes = await client.query(
          'INSERT INTO organizations (name) VALUES ($1) RETURNING *',
          [input.name]
        );
        const org = orgRes.rows[0];
        let workspace: WorkspaceRecord | undefined;
        const wsName = input.initialWorkspaceName?.trim();
        if (wsName) {
          const wsRes = await client.query(
            'INSERT INTO workspaces (org_id, name) VALUES ($1,$2) RETURNING *',
            [org.id, wsName]
          );
          workspace = mapWorkspace({
            ...wsRes.rows[0],
            organization_name: org.name,
          });
        }
        await client.query('COMMIT');
        return {
          organization: {
            id: org.id,
            name: org.name,
            createdAt: org.created_at,
            workspaceCount: workspace ? 1 : 0,
          },
          ...(workspace ? { workspace } : {}),
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async update(
      id: string,
      input: { name: string }
    ): Promise<OrganizationRecord | null> {
      const res = await pool.query(
        'UPDATE organizations SET name = $2 WHERE id = $1 RETURNING *',
        [id, input.name]
      );
      if (!res.rows[0]) return null;
      const row = res.rows[0];
      const count = await pool.query(
        'SELECT COUNT(*)::int AS c FROM workspaces WHERE org_id = $1',
        [id]
      );
      return {
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        workspaceCount: Number(count.rows[0]?.c ?? 0),
      };
    },

    async remove(id: string, store?: DeploymentStore): Promise<boolean> {
      return deleteOrganizationWithCleanup(pool, store, id);
    },
  };
}

export type OrganizationRepo = ReturnType<typeof createOrganizationRepo>;
