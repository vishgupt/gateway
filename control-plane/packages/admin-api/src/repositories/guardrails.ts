import { withWorkspaceDraft } from './draftRevision';

export interface GuardrailRecord {
  id: string;
  workspace_id: string;
  slug: string;
  name: string;
  description: string | null;
  checks: any[];
  actions: Record<string, any>;
  status: string;
}

function toRecord(row: any): GuardrailRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? null,
    checks: Array.isArray(row.checks) ? row.checks : [],
    actions: row.actions ?? {},
    status: row.status,
  };
}

export function createGuardrailRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async list(workspaceId: string): Promise<GuardrailRecord[]> {
      const res = await pool.query(
        'SELECT * FROM guardrails WHERE workspace_id = $1 ORDER BY created_at',
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async get(
      workspaceId: string,
      id: string
    ): Promise<GuardrailRecord | null> {
      const res = await pool.query(
        'SELECT * FROM guardrails WHERE workspace_id = $1 AND id = $2',
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async create(workspaceId: string, input: any): Promise<GuardrailRecord> {
      const result = await withWorkspaceDraft<GuardrailRecord>(
        pool,
        workspaceId,
        async (client) => {
          const res = await client.query(
            `INSERT INTO guardrails
               (workspace_id, slug, name, description, checks, actions, status)
             VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)
             RETURNING *`,
            [
              workspaceId,
              input.slug,
              input.name,
              input.description ?? null,
              JSON.stringify(input.checks ?? []),
              JSON.stringify(input.actions ?? { deny: true, async: false }),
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
      input: any
    ): Promise<GuardrailRecord | null> {
      return withWorkspaceDraft<GuardrailRecord | null>(
        pool,
        workspaceId,
        async (client) => {
          const existingRes = await client.query(
            'SELECT * FROM guardrails WHERE workspace_id = $1 AND id = $2',
            [workspaceId, id]
          );
          if (!existingRes.rows[0]) {
            return { changed: false, value: null };
          }
          const existing = toRecord(existingRes.rows[0]);
          const res = await client.query(
            `UPDATE guardrails SET
               slug = $3,
               name = $4,
               description = $5,
               checks = $6::jsonb,
               actions = $7::jsonb,
               status = $8,
               updated_at = now()
             WHERE workspace_id = $1 AND id = $2
             RETURNING *`,
            [
              workspaceId,
              id,
              input.slug ?? existing.slug,
              input.name ?? existing.name,
              input.description !== undefined
                ? input.description
                : existing.description,
              JSON.stringify(input.checks ?? existing.checks),
              JSON.stringify(input.actions ?? existing.actions),
              input.status ?? existing.status,
            ]
          );
          if (!res.rows[0]) return { changed: false, value: null };
          return { changed: true, value: toRecord(res.rows[0]) };
        }
      );
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const result = await withWorkspaceDraft<boolean>(
        pool,
        workspaceId,
        async (client) => {
          const res = await client.query(
            'DELETE FROM guardrails WHERE workspace_id = $1 AND id = $2 RETURNING id',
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

export type GuardrailRepo = ReturnType<typeof createGuardrailRepo>;
