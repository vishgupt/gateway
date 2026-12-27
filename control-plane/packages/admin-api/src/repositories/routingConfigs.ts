import { withWorkspaceDraft } from './draftRevision';

export interface RoutingConfigRecord {
  id: string;
  workspace_id: string;
  slug: string;
  name: string | null;
  config: Record<string, any>;
  is_default: boolean;
}

function toRecord(row: any): RoutingConfigRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    slug: row.slug,
    name: row.name,
    config: row.config ?? {},
    is_default: row.is_default,
  };
}

export function createRoutingConfigRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async create(
      workspaceId: string,
      input: any
    ): Promise<RoutingConfigRecord> {
      const result = await withWorkspaceDraft<RoutingConfigRecord>(
        pool,
        workspaceId,
        async (client) => {
          const res = await client.query(
            `INSERT INTO routing_configs (workspace_id, slug, name, config, is_default)
             VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING *`,
            [
              workspaceId,
              input.slug,
              input.name ?? null,
              JSON.stringify(input.config ?? {}),
              input.is_default ?? false,
            ]
          );
          return { changed: true, value: toRecord(res.rows[0]) };
        }
      );
      if (!result) throw new Error('workspace_not_found');
      return result;
    },

    async update(
      workspaceId: string,
      id: string,
      input: any
    ): Promise<RoutingConfigRecord | null> {
      return withWorkspaceDraft<RoutingConfigRecord | null>(
        pool,
        workspaceId,
        async (client) => {
          const existingRes = await client.query(
            `SELECT * FROM routing_configs
             WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL`,
            [workspaceId, id]
          );
          if (!existingRes.rows[0]) {
            return { changed: false, value: null };
          }
          const existing = toRecord(existingRes.rows[0]);
          const res = await client.query(
            `UPDATE routing_configs SET
               name = $3,
               config = $4::jsonb,
               is_default = $5,
               updated_at = now()
             WHERE workspace_id = $1 AND id = $2
             RETURNING *`,
            [
              workspaceId,
              id,
              input.name ?? existing.name,
              JSON.stringify(input.config ?? existing.config),
              input.is_default ?? existing.is_default,
            ]
          );
          if (!res.rows[0]) return { changed: false, value: null };
          return { changed: true, value: toRecord(res.rows[0]) };
        }
      );
    },

    async list(workspaceId: string): Promise<RoutingConfigRecord[]> {
      const res = await pool.query(
        `SELECT * FROM routing_configs
         WHERE workspace_id = $1 AND deleted_at IS NULL
         ORDER BY created_at`,
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async get(
      workspaceId: string,
      id: string
    ): Promise<RoutingConfigRecord | null> {
      const res = await pool.query(
        `SELECT * FROM routing_configs
         WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async findById(id: string): Promise<RoutingConfigRecord | null> {
      const res = await pool.query(
        `SELECT * FROM routing_configs WHERE id = $1 AND deleted_at IS NULL`,
        [id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const result = await withWorkspaceDraft<boolean>(
        pool,
        workspaceId,
        async (client) => {
          const res = await client.query(
            `UPDATE routing_configs SET deleted_at = now(), updated_at = now()
             WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
            [workspaceId, id]
          );
          const changed = (res.rowCount ?? 0) > 0;
          return { changed, value: changed };
        }
      );
      return result ?? false;
    },
  };
}

export type RoutingConfigRepo = ReturnType<typeof createRoutingConfigRepo>;
