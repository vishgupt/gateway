import { z } from 'zod';
import type { CompiledPolicyRule } from './artifacts';

export const POLICY_PAIRS = [
  { kind: 'rate_limit', metric: 'requests', window: 'minute' },
  { kind: 'rate_limit', metric: 'tokens', window: 'minute' },
  { kind: 'usage_limit', metric: 'cost_usd', window: 'day' },
  { kind: 'usage_limit', metric: 'cost_usd', window: 'month' },
] as const;

export const policyConditionSchema = z.object({
  key: z.literal('api_key'),
  value: z.union([z.literal('*'), z.array(z.string().uuid()).min(1)]),
});

export const policyConditionsSchema = z.array(policyConditionSchema).max(1);

const policyFields = z.object({
  name: z.string().min(1),
  kind: z.enum(['rate_limit', 'usage_limit']),
  metric: z.enum(['requests', 'tokens', 'cost_usd']),
  window: z.enum(['minute', 'day', 'month']),
  limit_amount: z.number().positive(),
  conditions: policyConditionsSchema.default([]),
  status: z.enum(['active', 'archived']).default('active'),
});

export const policyCreateSchema = policyFields.refine(
  (p) =>
    POLICY_PAIRS.some(
      (pair) =>
        pair.kind === p.kind &&
        pair.metric === p.metric &&
        pair.window === p.window
    ),
  { message: 'Unsupported kind/metric/window combination' }
);

export const policyUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  kind: z.enum(['rate_limit', 'usage_limit']).optional(),
  metric: z.enum(['requests', 'tokens', 'cost_usd']).optional(),
  window: z.enum(['minute', 'day', 'month']).optional(),
  limit_amount: z.number().positive().optional(),
  conditions: policyConditionsSchema.optional(),
  status: z.enum(['active', 'archived']).optional(),
});

export const modelPriceUpsertSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  input_cost_per_million: z.number().min(0),
  output_cost_per_million: z.number().min(0),
});

export const modelPriceUpdateSchema = modelPriceUpsertSchema.partial();

export interface CompilablePolicyRow {
  id: string;
  metric: string;
  window: string;
  limit_amount: number | string;
  conditions?: unknown;
  status?: string;
}

export function effectivePolicyRules(
  policies: CompilablePolicyRow[],
  keyIds: string[]
): {
  workspaceRules: CompiledPolicyRule[];
  keyRules: Record<string, CompiledPolicyRule[]>;
} {
  const workspaceRules: CompiledPolicyRule[] = [];
  const keyRules: Record<string, CompiledPolicyRule[]> = {};

  for (const policy of policies) {
    if (policy.status && policy.status !== 'active') continue;
    const base = {
      ruleId: policy.id,
      policyId: policy.id,
      metric: policy.metric as CompiledPolicyRule['metric'],
      window: policy.window as CompiledPolicyRule['window'],
      limit: Number(policy.limit_amount),
    };
    const conditions = Array.isArray(policy.conditions)
      ? policy.conditions
      : [];
    if (conditions.length === 0) {
      workspaceRules.push({ ...base, scope: 'workspace' });
      continue;
    }
    for (const condition of conditions as Array<any>) {
      if (!condition || condition.key !== 'api_key') continue;
      const matched =
        condition.value === '*'
          ? keyIds
          : Array.isArray(condition.value)
            ? keyIds.filter((id) => condition.value.includes(id))
            : [];
      for (const keyId of matched) {
        if (!keyRules[keyId]) keyRules[keyId] = [];
        keyRules[keyId].push({ ...base, scope: 'key' });
      }
    }
  }

  return { workspaceRules, keyRules };
}
