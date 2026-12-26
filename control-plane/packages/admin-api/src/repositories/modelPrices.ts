import { enqueuePublishJob } from './publishJobs';

export interface ModelPriceRecord {
  id: string;
  provider: string;
  model: string;
  input_cost_per_million: number;
  output_cost_per_million: number;
}

function toRecord(row: any): ModelPriceRecord {
  return {
    id: row.id,
    provider: row.provider,
    model: row.model,
    input_cost_per_million: Number(row.input_cost_per_million),
    output_cost_per_million: Number(row.output_cost_per_million),
  };
}

async function enqueuePriceJobs(
  client: { query: (...a: any[]) => Promise<any> },
  workspaces: Array<{ id: string }>
) {
  for (const row of workspaces) {
    await enqueuePublishJob(client, {
      workspaceId: row.id,
      entityType: 'price',
      entityId: row.id,
    });
  }
}

export function createModelPriceRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async list(): Promise<ModelPriceRecord[]> {
      const res = await pool.query(
        'SELECT * FROM model_prices ORDER BY provider, model'
      );
      return res.rows.map(toRecord);
    },

    async get(id: string): Promise<ModelPriceRecord | null> {
      const res = await pool.query('SELECT * FROM model_prices WHERE id = $1', [
        id,
      ]);
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async upsert(input: {
      provider: string;
      model: string;
      input_cost_per_million: number;
      output_cost_per_million: number;
    }): Promise<ModelPriceRecord> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const res = await client.query(
          `INSERT INTO model_prices
             (provider, model, input_cost_per_million, output_cost_per_million)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (provider, model)
           DO UPDATE SET
             input_cost_per_million = EXCLUDED.input_cost_per_million,
             output_cost_per_million = EXCLUDED.output_cost_per_million,
             updated_at = now()
           RETURNING *`,
          [
            input.provider,
            input.model,
            input.input_cost_per_million,
            input.output_cost_per_million,
          ]
        );
        const workspaces = await client.query('SELECT id FROM workspaces');
        await enqueuePriceJobs(client, workspaces.rows);
        await client.query('COMMIT');
        return toRecord(res.rows[0]);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async update(
      id: string,
      input: {
        provider?: string;
        model?: string;
        input_cost_per_million?: number;
        output_cost_per_million?: number;
      }
    ): Promise<ModelPriceRecord | null> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const existingRes = await client.query(
          'SELECT * FROM model_prices WHERE id = $1 FOR UPDATE',
          [id]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          await client.query('ROLLBACK');
          return null;
        }
        const res = await client.query(
          `UPDATE model_prices SET
             provider = $2, model = $3,
             input_cost_per_million = $4, output_cost_per_million = $5,
             updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [
            id,
            input.provider ?? existing.provider,
            input.model ?? existing.model,
            input.input_cost_per_million ?? existing.input_cost_per_million,
            input.output_cost_per_million ?? existing.output_cost_per_million,
          ]
        );
        const workspaces = await client.query('SELECT id FROM workspaces');
        await enqueuePriceJobs(client, workspaces.rows);
        await client.query('COMMIT');
        return toRecord(res.rows[0]);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async remove(id: string): Promise<boolean> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const res = await client.query(
          'DELETE FROM model_prices WHERE id = $1 RETURNING id',
          [id]
        );
        if (!res.rowCount) {
          await client.query('ROLLBACK');
          return false;
        }
        const workspaces = await client.query('SELECT id FROM workspaces');
        await enqueuePriceJobs(client, workspaces.rows);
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

export type ModelPriceRepo = ReturnType<typeof createModelPriceRepo>;
