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
      const res = await pool.query(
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
      return toRecord(res.rows[0]);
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
      const existing = await this.get(id);
      if (!existing) return null;
      const res = await pool.query(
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
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async remove(id: string): Promise<boolean> {
      const res = await pool.query(
        'DELETE FROM model_prices WHERE id = $1 RETURNING id',
        [id]
      );
      return res.rowCount > 0;
    },
  };
}

export type ModelPriceRepo = ReturnType<typeof createModelPriceRepo>;
