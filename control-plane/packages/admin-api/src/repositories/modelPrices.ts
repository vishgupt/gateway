import { enqueuePublishJob } from './publishJobs';

export interface ModelPriceRecord {
  id: string;
  workspace_id: string;
  provider: string;
  model: string;
  input_cost_per_million: number;
  output_cost_per_million: number;
}

function toRecord(row: any): ModelPriceRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    provider: row.provider,
    model: row.model,
    input_cost_per_million: Number(row.input_cost_per_million),
    output_cost_per_million: Number(row.output_cost_per_million),
  };
}

export function createModelPriceRepo(pool: {
  query: (...a: any[]) => Promise<any>;
}) {
  return {
    async list(workspaceId: string): Promise<ModelPriceRecord[]> {
      const res = await pool.query(
        'SELECT * FROM model_prices WHERE workspace_id = $1 ORDER BY provider, model',
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async get(
      workspaceId: string,
      id: string
    ): Promise<ModelPriceRecord | null> {
      const res = await pool.query(
        'SELECT * FROM model_prices WHERE workspace_id = $1 AND id = $2',
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async upsert(
      workspaceId: string,
      input: {
        provider: string;
        model: string;
        input_cost_per_million: number;
        output_cost_per_million: number;
      }
    ): Promise<ModelPriceRecord> {
      const res = await pool.query(
        `INSERT INTO model_prices
           (workspace_id, provider, model, input_cost_per_million, output_cost_per_million)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (workspace_id, provider, model)
         DO UPDATE SET
           input_cost_per_million = EXCLUDED.input_cost_per_million,
           output_cost_per_million = EXCLUDED.output_cost_per_million,
           updated_at = now()
         RETURNING *`,
        [
          workspaceId,
          input.provider,
          input.model,
          input.input_cost_per_million,
          input.output_cost_per_million,
        ]
      );
      await enqueuePublishJob(pool, {
        workspaceId,
        entityType: 'price',
        entityId: workspaceId,
      });
      return toRecord(res.rows[0]);
    },

    async update(
      workspaceId: string,
      id: string,
      input: {
        provider?: string;
        model?: string;
        input_cost_per_million?: number;
        output_cost_per_million?: number;
      }
    ): Promise<ModelPriceRecord | null> {
      const existing = await this.get(workspaceId, id);
      if (!existing) return null;
      const merged = {
        provider: input.provider ?? existing.provider,
        model: input.model ?? existing.model,
        input_cost_per_million:
          input.input_cost_per_million ?? existing.input_cost_per_million,
        output_cost_per_million:
          input.output_cost_per_million ?? existing.output_cost_per_million,
      };
      const res = await pool.query(
        `UPDATE model_prices SET
           provider = $3, model = $4,
           input_cost_per_million = $5, output_cost_per_million = $6,
           updated_at = now()
         WHERE workspace_id = $1 AND id = $2
         RETURNING *`,
        [
          workspaceId,
          id,
          merged.provider,
          merged.model,
          merged.input_cost_per_million,
          merged.output_cost_per_million,
        ]
      );
      await enqueuePublishJob(pool, {
        workspaceId,
        entityType: 'price',
        entityId: workspaceId,
      });
      return toRecord(res.rows[0]);
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const res = await pool.query(
        'DELETE FROM model_prices WHERE workspace_id = $1 AND id = $2 RETURNING id',
        [workspaceId, id]
      );
      if (res.rowCount > 0) {
        await enqueuePublishJob(pool, {
          workspaceId,
          entityType: 'price',
          entityId: workspaceId,
        });
      }
      return res.rowCount > 0;
    },
  };
}

export type ModelPriceRepo = ReturnType<typeof createModelPriceRepo>;
