import { DeploymentStore } from '@gateway/control-schema';
import { withOrgConfigTransaction, withWorkspaceDraft } from './draftRevision';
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

    async remove(id: string, store?: DeploymentStore): Promise<boolean> {
      return deleteWorkspaceWithCleanup(pool, store, id);
    },

    async getGatewaySettings(workspaceId: string): Promise<{
      defaults: Record<string, any>;
      workspace: Record<string, any>;
      effective: Record<string, any>;
    } | null> {
      const res = await pool.query(
        `SELECT w.gateway_settings AS workspace_settings,
                o.gateway_settings AS default_settings
         FROM workspaces w
         JOIN organizations o ON o.id = w.org_id
         WHERE w.id = $1`,
        [workspaceId]
      );
      if (!res.rows[0]) return null;
      const defaults = res.rows[0].default_settings ?? {};
      const workspace = res.rows[0].workspace_settings ?? {};
      return {
        defaults,
        workspace,
        effective: { ...defaults, ...workspace },
      };
    },

    async setWorkspaceGatewaySettings(
      workspaceId: string,
      settings: Record<string, any>
    ): Promise<boolean> {
      const result = await withWorkspaceDraft<boolean>(
        pool,
        workspaceId,
        async (client) => {
          const res = await client.query(
            `UPDATE workspaces
             SET gateway_settings = $2::jsonb, updated_at = now()
             WHERE id = $1 RETURNING id`,
            [workspaceId, JSON.stringify(settings)]
          );
          const changed = Boolean(res.rows[0]);
          return { changed, value: changed };
        }
      );
      return result ?? false;
    },

    async getOrgGatewaySettings(orgId: string): Promise<{
      defaults: Record<string, any>;
      workspaceCount: number;
      overrideCount: number;
    } | null> {
      const res = await pool.query(
        `SELECT o.id, o.gateway_settings AS defaults,
                (SELECT COUNT(*)::int FROM workspaces w WHERE w.org_id = o.id) AS workspace_count,
                (SELECT COUNT(*)::int FROM workspaces w
                 WHERE w.org_id = o.id AND w.gateway_settings <> '{}'::jsonb) AS override_count
         FROM organizations o
         WHERE o.id = $1`,
        [orgId]
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        defaults: row.defaults ?? {},
        workspaceCount: Number(row.workspace_count ?? 0),
        overrideCount: Number(row.override_count ?? 0),
      };
    },

    async setOrgGatewaySettings(
      orgId: string,
      settings: Record<string, any>
    ): Promise<boolean> {
      const result = await withOrgConfigTransaction<boolean>(
        pool,
        orgId,
        async (client) => {
          const orgRes = await client.query(
            `UPDATE organizations
             SET gateway_settings = $2::jsonb
             WHERE id = $1 RETURNING id`,
            [orgId, JSON.stringify(settings)]
          );
          const changed = Boolean(orgRes.rows[0]);
          return { changed, value: changed };
        }
      );
      return result ?? false;
    },
  };
}

export type WorkspaceRepo = ReturnType<typeof createWorkspaceRepo>;
