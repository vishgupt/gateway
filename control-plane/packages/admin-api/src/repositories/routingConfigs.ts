import { bumpDraftRevision } from './draftRevision';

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
      const res = await pool.query(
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
      await bumpDraftRevision(pool, workspaceId);
      return toRecord(res.rows[0]);
    },

    async update(
      workspaceId: string,
      id: string,
      input: any
    ): Promise<RoutingConfigRecord | null> {
      const existing = await this.get(workspaceId, id);
      if (!existing) return null;
      const res = await pool.query(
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
      if (!res.rows[0]) return null;
      await bumpDraftRevision(pool, workspaceId);
      return toRecord(res.rows[0]);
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
      const res = await pool.query(
        `UPDATE routing_configs SET deleted_at = now(), updated_at = now()
         WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
        [workspaceId, id]
      );
      if (res.rowCount > 0) await bumpDraftRevision(pool, workspaceId);
      return res.rowCount > 0;
    },
  };
}

export type RoutingConfigRepo = ReturnType<typeof createRoutingConfigRepo>;
