import {
  CompiledPolicyRule,
  toCompiledPolicyRule,
} from '@gateway/control-schema';
import { enqueuePublishJob } from './publishJobs';

export interface PolicyRecord {
  id: string;
  workspace_id: string;
  name: string;
  rules: Array<{
    id: string;
    metric: string;
    window: string;
    limit_amount: number;
  }>;
  bindings: Array<{ entity_type: string; entity_id: string }>;
}

export async function loadEffectivePolicyRules(
  client: { query: (sql: string, params?: any[]) => Promise<any> },
  workspaceId: string
): Promise<{
  workspaceRules: CompiledPolicyRule[];
  keyRules: Record<string, CompiledPolicyRule[]>;
}> {
  const wsRes = await client.query(
    `SELECT r.id, r.policy_id, r.metric, r."window", r.limit_amount
     FROM policy_rules r
     JOIN policy_bindings b ON b.policy_id = r.policy_id
     WHERE b.entity_type = 'workspace' AND b.entity_id = $1`,
    [workspaceId]
  );
  const workspaceRules = wsRes.rows.map((r: any) =>
    toCompiledPolicyRule(r, 'workspace')
  );

  const keyRes = await client.query(
    `SELECT b.entity_id AS key_id, r.id, r.policy_id, r.metric, r."window", r.limit_amount
     FROM policy_bindings b
     JOIN policy_rules r ON r.policy_id = b.policy_id
     WHERE b.entity_type = 'api_key'
       AND b.entity_id IN (SELECT id FROM api_keys WHERE workspace_id = $1)`,
    [workspaceId]
  );
  const keyRules: Record<string, CompiledPolicyRule[]> = {};
  for (const row of keyRes.rows) {
    if (!keyRules[row.key_id]) keyRules[row.key_id] = [];
    keyRules[row.key_id].push(toCompiledPolicyRule(row, 'key'));
  }
  return { workspaceRules, keyRules };
}

async function enqueueForBinding(
  client: { query: (sql: string, params?: any[]) => Promise<any> },
  workspaceId: string,
  binding: { entity_type: string; entity_id: string }
) {
  if (binding.entity_type === 'api_key') {
    await enqueuePublishJob(client, {
      workspaceId,
      entityType: 'apikey',
      entityId: binding.entity_id,
    });
  } else if (binding.entity_type === 'workspace') {
    await enqueuePublishJob(client, {
      workspaceId,
      entityType: 'enforcement',
      entityId: workspaceId,
    });
    const keys = await client.query(
      'SELECT id FROM api_keys WHERE workspace_id = $1',
      [workspaceId]
    );
    for (const k of keys.rows) {
      await enqueuePublishJob(client, {
        workspaceId,
        entityType: 'apikey',
        entityId: k.id,
      });
    }
  }
}

export function createPolicyRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  const repo = {
    async get(workspaceId: string, id: string): Promise<PolicyRecord | null> {
      const pRes = await pool.query(
        'SELECT * FROM policies WHERE workspace_id = $1 AND id = $2',
        [workspaceId, id]
      );
      const p = pRes.rows[0];
      if (!p) return null;
      const rRes = await pool.query(
        'SELECT id, metric, "window", limit_amount FROM policy_rules WHERE policy_id = $1 ORDER BY metric, "window"',
        [id]
      );
      const bRes = await pool.query(
        'SELECT entity_type, entity_id FROM policy_bindings WHERE policy_id = $1',
        [id]
      );
      return {
        ...p,
        rules: rRes.rows.map((r: any) => ({
          ...r,
          limit_amount: Number(r.limit_amount),
        })),
        bindings: bRes.rows,
      };
    },

    async list(workspaceId: string): Promise<PolicyRecord[]> {
      const res = await pool.query(
        'SELECT id FROM policies WHERE workspace_id = $1 ORDER BY created_at',
        [workspaceId]
      );
      const out: PolicyRecord[] = [];
      for (const row of res.rows) {
        const rec = await repo.get(workspaceId, row.id);
        if (rec) out.push(rec);
      }
      return out;
    },

    async create(
      workspaceId: string,
      input: {
        name: string;
        rules: Array<{ metric: string; window: string; limit_amount: number }>;
      }
    ): Promise<PolicyRecord> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const pRes = await client.query(
          'INSERT INTO policies (workspace_id, name) VALUES ($1,$2) RETURNING id',
          [workspaceId, input.name]
        );
        const policyId = pRes.rows[0].id;
        for (const r of input.rules) {
          await client.query(
            'INSERT INTO policy_rules (policy_id, metric, "window", limit_amount) VALUES ($1,$2,$3,$4)',
            [policyId, r.metric, r.window, r.limit_amount]
          );
        }
        await enqueuePublishJob(client, {
          workspaceId,
          entityType: 'policy',
          entityId: policyId,
        });
        await client.query('COMMIT');
        return (await repo.get(workspaceId, policyId)) as PolicyRecord;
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
      input: {
        name?: string;
        rules?: Array<{
          metric: string;
          window: string;
          limit_amount: number;
        }>;
      }
    ): Promise<PolicyRecord | null> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const existing = await client.query(
          'SELECT id FROM policies WHERE workspace_id = $1 AND id = $2 FOR UPDATE',
          [workspaceId, id]
        );
        if (!existing.rows[0]) {
          await client.query('ROLLBACK');
          return null;
        }
        if (input.name !== undefined) {
          await client.query(
            'UPDATE policies SET name = $2, updated_at = now() WHERE id = $1',
            [id, input.name]
          );
        }
        if (input.rules !== undefined) {
          await client.query('DELETE FROM policy_rules WHERE policy_id = $1', [
            id,
          ]);
          for (const r of input.rules) {
            await client.query(
              'INSERT INTO policy_rules (policy_id, metric, "window", limit_amount) VALUES ($1,$2,$3,$4)',
              [id, r.metric, r.window, r.limit_amount]
            );
          }
        }
        await enqueuePublishJob(client, {
          workspaceId,
          entityType: 'policy',
          entityId: id,
        });
        await client.query('COMMIT');
        return repo.get(workspaceId, id);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const pRes = await client.query(
          'SELECT id FROM policies WHERE workspace_id = $1 AND id = $2 FOR UPDATE',
          [workspaceId, id]
        );
        if (!pRes.rows[0]) {
          await client.query('ROLLBACK');
          return false;
        }
        const bRes = await client.query(
          'SELECT entity_type, entity_id FROM policy_bindings WHERE policy_id = $1',
          [id]
        );
        await client.query('DELETE FROM policies WHERE id = $1', [id]);
        for (const b of bRes.rows) {
          await enqueueForBinding(client, workspaceId, b);
        }
        await client.query('COMMIT');
        return true;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async listBindings(workspaceId: string, id: string) {
      const pRes = await pool.query(
        'SELECT id FROM policies WHERE workspace_id = $1 AND id = $2',
        [workspaceId, id]
      );
      if (!pRes.rows[0]) return null;
      const bRes = await pool.query(
        'SELECT entity_type, entity_id FROM policy_bindings WHERE policy_id = $1',
        [id]
      );
      return bRes.rows;
    },

    async bind(
      workspaceId: string,
      policyId: string,
      binding: { entityType: 'api_key' | 'workspace'; entityId: string }
    ): Promise<boolean> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const pRes = await client.query(
          'SELECT id FROM policies WHERE workspace_id = $1 AND id = $2',
          [workspaceId, policyId]
        );
        if (!pRes.rows[0]) {
          await client.query('ROLLBACK');
          return false;
        }
        if (binding.entityType === 'api_key') {
          const kRes = await client.query(
            'SELECT id FROM api_keys WHERE workspace_id = $1 AND id = $2',
            [workspaceId, binding.entityId]
          );
          if (!kRes.rows[0]) {
            await client.query('ROLLBACK');
            throw new Error('entity_not_in_workspace');
          }
        } else if (binding.entityId !== workspaceId) {
          await client.query('ROLLBACK');
          throw new Error('entity_not_in_workspace');
        }
        await client.query(
          'INSERT INTO policy_bindings (policy_id, entity_type, entity_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
          [policyId, binding.entityType, binding.entityId]
        );
        await enqueueForBinding(client, workspaceId, {
          entity_type: binding.entityType,
          entity_id: binding.entityId,
        });
        await client.query('COMMIT');
        return true;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async unbind(
      workspaceId: string,
      policyId: string,
      binding: { entityType: 'api_key' | 'workspace'; entityId: string }
    ): Promise<boolean> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const pRes = await client.query(
          'SELECT id FROM policies WHERE workspace_id = $1 AND id = $2',
          [workspaceId, policyId]
        );
        if (!pRes.rows[0]) {
          await client.query('ROLLBACK');
          return false;
        }
        const del = await client.query(
          'DELETE FROM policy_bindings WHERE policy_id = $1 AND entity_type = $2 AND entity_id = $3 RETURNING policy_id',
          [policyId, binding.entityType, binding.entityId]
        );
        if (del.rowCount > 0) {
          await enqueueForBinding(client, workspaceId, {
            entity_type: binding.entityType,
            entity_id: binding.entityId,
          });
        }
        await client.query('COMMIT');
        return del.rowCount > 0;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };
  return repo;
}

export type PolicyRepo = ReturnType<typeof createPolicyRepo>;
