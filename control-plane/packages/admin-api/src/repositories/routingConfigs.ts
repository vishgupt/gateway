import { enqueuePublishJob } from './publishJobs';

export interface RoutingConfigVersionRecord {
  id: string;
  routing_config_id: string;
  version_no: number;
  config: Record<string, any>;
  published_at: string;
}

export interface RoutingConfigRecord {
  id: string;
  workspace_id: string;
  slug: string;
  name: string | null;
  current_version_id: string | null;
  current_version_no: number | null;
  config: Record<string, any> | null;
  is_default: boolean;
}

function toRecord(row: any): RoutingConfigRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    slug: row.slug,
    name: row.name,
    current_version_id: row.current_version_id,
    current_version_no:
      row.current_version_no === null || row.current_version_no === undefined
        ? null
        : Number(row.current_version_no),
    config: row.config ?? null,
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
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const cfg = await client.query(
          `INSERT INTO routing_configs (workspace_id, slug, name, is_default)
           VALUES ($1,$2,$3,$4) RETURNING *`,
          [
            workspaceId,
            input.slug,
            input.name ?? null,
            input.is_default ?? false,
          ]
        );
        const routingConfigId = cfg.rows[0].id;
        const ver = await client.query(
          `INSERT INTO routing_config_versions (routing_config_id, version_no, config)
           VALUES ($1, 1, $2) RETURNING *`,
          [routingConfigId, input.config]
        );
        await client.query(
          'UPDATE routing_configs SET current_version_id = $2 WHERE id = $1',
          [routingConfigId, ver.rows[0].id]
        );
        await enqueuePublishJob(client, {
          workspaceId,
          entityType: 'routing_config',
          entityId: routingConfigId,
        });
        await client.query('COMMIT');
        return toRecord({
          ...cfg.rows[0],
          current_version_id: ver.rows[0].id,
          current_version_no: 1,
          config: ver.rows[0].config,
        });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async update(
      workspaceId: string,
      id: string,
      input: any
    ): Promise<RoutingConfigRecord | null> {
      const current = await this.get(workspaceId, id);
      if (!current) return null;
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        let versionId = current.current_version_id;
        let versionNo = current.current_version_no;
        let config = current.config;
        if (input.config !== undefined) {
          const maxRes = await client.query(
            'SELECT COALESCE(MAX(version_no), 0) AS max FROM routing_config_versions WHERE routing_config_id = $1',
            [id]
          );
          const nextNo = Number(maxRes.rows[0].max) + 1;
          const ver = await client.query(
            `INSERT INTO routing_config_versions (routing_config_id, version_no, config)
             VALUES ($1,$2,$3) RETURNING *`,
            [id, nextNo, input.config]
          );
          versionId = ver.rows[0].id;
          versionNo = nextNo;
          config = ver.rows[0].config;
        }
        const updated = await client.query(
          `UPDATE routing_configs SET
             name = COALESCE($3, name),
             is_default = COALESCE($4, is_default),
             current_version_id = $5,
             updated_at = now()
           WHERE workspace_id = $1 AND id = $2
           RETURNING *`,
          [
            workspaceId,
            id,
            input.name ?? null,
            input.is_default ?? null,
            versionId,
          ]
        );
        if (input.config !== undefined) {
          await enqueuePublishJob(client, {
            workspaceId,
            entityType: 'routing_config',
            entityId: id,
          });
        }
        await client.query('COMMIT');
        return toRecord({
          ...updated.rows[0],
          current_version_no: versionNo,
          config,
        });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async activateVersion(
      workspaceId: string,
      id: string,
      versionId: string
    ): Promise<RoutingConfigRecord | null> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const cfgRes = await client.query(
          `SELECT * FROM routing_configs
           WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL
           FOR UPDATE`,
          [workspaceId, id]
        );
        if (!cfgRes.rows[0]) {
          await client.query('ROLLBACK');
          return null;
        }
        const verRes = await client.query(
          `SELECT * FROM routing_config_versions
           WHERE id = $1 AND routing_config_id = $2`,
          [versionId, id]
        );
        if (!verRes.rows[0]) {
          await client.query('ROLLBACK');
          return null;
        }
        const updated = await client.query(
          `UPDATE routing_configs
           SET current_version_id = $3, updated_at = now()
           WHERE workspace_id = $1 AND id = $2
           RETURNING *`,
          [workspaceId, id, versionId]
        );
        await enqueuePublishJob(client, {
          workspaceId,
          entityType: 'routing_config',
          entityId: id,
        });
        await client.query('COMMIT');
        return toRecord({
          ...updated.rows[0],
          current_version_no: Number(verRes.rows[0].version_no),
          config: verRes.rows[0].config,
        });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async list(workspaceId: string): Promise<RoutingConfigRecord[]> {
      const res = await pool.query(
        `SELECT c.*, cv.version_no AS current_version_no, cv.config
         FROM routing_configs c
         LEFT JOIN routing_config_versions cv ON cv.id = c.current_version_id
         WHERE c.workspace_id = $1 AND c.deleted_at IS NULL
         ORDER BY c.created_at`,
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async get(
      workspaceId: string,
      id: string
    ): Promise<RoutingConfigRecord | null> {
      const res = await pool.query(
        `SELECT c.*, cv.version_no AS current_version_no, cv.config
         FROM routing_configs c
         LEFT JOIN routing_config_versions cv ON cv.id = c.current_version_id
         WHERE c.workspace_id = $1 AND c.id = $2 AND c.deleted_at IS NULL`,
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async findById(id: string): Promise<RoutingConfigRecord | null> {
      const res = await pool.query(
        `SELECT c.*, cv.version_no AS current_version_no, cv.config
         FROM routing_configs c
         LEFT JOIN routing_config_versions cv ON cv.id = c.current_version_id
         WHERE c.id = $1 AND c.deleted_at IS NULL`,
        [id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async listVersions(
      workspaceId: string,
      id: string
    ): Promise<RoutingConfigVersionRecord[]> {
      const res = await pool.query(
        `SELECT cv.* FROM routing_config_versions cv
         JOIN routing_configs c ON c.id = cv.routing_config_id
         WHERE c.workspace_id = $1 AND cv.routing_config_id = $2
         ORDER BY cv.version_no DESC`,
        [workspaceId, id]
      );
      return res.rows;
    },

    async listCurrentByWorkspace(workspaceId: string): Promise<
      Array<{
        id: string;
        workspace_id: string;
        config: Record<string, any>;
        routing_config_version_no: number;
      }>
    > {
      const res = await pool.query(
        `SELECT c.id, c.workspace_id, cv.config, cv.version_no AS routing_config_version_no
         FROM routing_configs c
         JOIN routing_config_versions cv ON cv.id = c.current_version_id
         WHERE c.workspace_id = $1 AND c.deleted_at IS NULL`,
        [workspaceId]
      );
      return res.rows.map((r: any) => ({
        id: r.id,
        workspace_id: r.workspace_id,
        config: r.config,
        routing_config_version_no: Number(r.routing_config_version_no),
      }));
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const res = await pool.query(
        `UPDATE routing_configs SET deleted_at = now()
         WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
        [workspaceId, id]
      );
      return res.rowCount > 0;
    },
  };
}

export type RoutingConfigRepo = ReturnType<typeof createRoutingConfigRepo>;
