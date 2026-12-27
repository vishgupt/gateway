import { effectivePolicyRules } from '@gateway/control-schema';
import { withWorkspaceDraft } from './draftRevision';

export interface PolicyRecord {
  id: string;
  workspace_id: string;
  name: string;
  kind: string;
  metric: string;
  window: string;
  limit_amount: number;
  conditions: Array<{ key: string; value: string | string[] }>;
  status: string;
  created_at?: string;
  updated_at?: string;
}

function toRecord(row: any): PolicyRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    kind: row.kind,
    metric: row.metric,
    window: row.window,
    limit_amount: Number(row.limit_amount),
    conditions: Array.isArray(row.conditions) ? row.conditions : [],
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function loadEffectivePolicyRules(
  client: { query: (sql: string, params?: any[]) => Promise<any> },
  workspaceId: string
): Promise<ReturnType<typeof effectivePolicyRules>> {
  const policiesRes = await client.query(
    `SELECT id, metric, "window", limit_amount, conditions, status
     FROM policies
     WHERE workspace_id = $1`,
    [workspaceId]
  );
  const keysRes = await client.query(
    'SELECT id FROM api_keys WHERE workspace_id = $1',
    [workspaceId]
  );
  return effectivePolicyRules(
    policiesRes.rows,
    keysRes.rows.map((r: any) => r.id)
  );
}

export function createPolicyRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async get(workspaceId: string, id: string): Promise<PolicyRecord | null> {
      const res = await pool.query(
        'SELECT * FROM policies WHERE workspace_id = $1 AND id = $2',
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async list(workspaceId: string): Promise<PolicyRecord[]> {
      const res = await pool.query(
        'SELECT * FROM policies WHERE workspace_id = $1 ORDER BY created_at',
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async create(
      workspaceId: string,
      input: {
        name: string;
        kind: string;
        metric: string;
        window: string;
        limit_amount: number;
        conditions?: Array<{ key: string; value: string | string[] }>;
        status?: string;
      }
    ): Promise<PolicyRecord> {
      const result = await withWorkspaceDraft<PolicyRecord>(
        pool,
        workspaceId,
        async (client) => {
          const res = await client.query(
            `INSERT INTO policies
               (workspace_id, name, kind, metric, "window", limit_amount, conditions, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
             RETURNING *`,
            [
              workspaceId,
              input.name,
              input.kind,
              input.metric,
              input.window,
              input.limit_amount,
              JSON.stringify(input.conditions ?? []),
              input.status ?? 'active',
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
      input: {
        name?: string;
        kind?: string;
        metric?: string;
        window?: string;
        limit_amount?: number;
        conditions?: Array<{ key: string; value: string | string[] }>;
        status?: string;
      }
    ): Promise<PolicyRecord | null> {
      return withWorkspaceDraft<PolicyRecord | null>(
        pool,
        workspaceId,
        async (client) => {
          const existingRes = await client.query(
            'SELECT * FROM policies WHERE workspace_id = $1 AND id = $2',
            [workspaceId, id]
          );
          const existing = existingRes.rows[0];
          if (!existing) {
            return { changed: false, value: null };
          }
          const updated = await client.query(
            `UPDATE policies SET
               name = $3,
               kind = $4,
               metric = $5,
               "window" = $6,
               limit_amount = $7,
               conditions = $8::jsonb,
               status = $9,
               updated_at = now()
             WHERE workspace_id = $1 AND id = $2
             RETURNING *`,
            [
              workspaceId,
              id,
              input.name ?? existing.name,
              input.kind ?? existing.kind,
              input.metric ?? existing.metric,
              input.window ?? existing.window,
              input.limit_amount ?? existing.limit_amount,
              JSON.stringify(input.conditions ?? existing.conditions ?? []),
              input.status ?? existing.status,
            ]
          );
          return { changed: true, value: toRecord(updated.rows[0]) };
        }
      );
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const result = await withWorkspaceDraft<boolean>(
        pool,
        workspaceId,
        async (client) => {
          const res = await client.query(
            'DELETE FROM policies WHERE workspace_id = $1 AND id = $2 RETURNING id',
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

export type PolicyRepo = ReturnType<typeof createPolicyRepo>;
