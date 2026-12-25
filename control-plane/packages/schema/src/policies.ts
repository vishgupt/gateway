import { z } from 'zod';

export const POLICY_RULE_PAIRS = [
  { metric: 'requests', window: 'minute' },
  { metric: 'tokens', window: 'minute' },
  { metric: 'cost_usd', window: 'day' },
  { metric: 'cost_usd', window: 'month' },
] as const;

export const policyRuleSchema = z
  .object({
    metric: z.enum(['requests', 'tokens', 'cost_usd']),
    window: z.enum(['minute', 'day', 'month']),
    limit_amount: z.number().positive(),
  })
  .refine(
    (r) =>
      POLICY_RULE_PAIRS.some(
        (p) => p.metric === r.metric && p.window === r.window
      ),
    { message: 'Unsupported metric/window combination' }
  );

const uniqueRules = z
  .array(policyRuleSchema)
  .min(1)
  .refine(
    (rules) => {
      const keys = rules.map((r) => `${r.metric}:${r.window}`);
      return new Set(keys).size === keys.length;
    },
    { message: 'Duplicate metric/window rules' }
  );

export const policyCreateSchema = z.object({
  name: z.string().min(1),
  rules: uniqueRules,
});

export const policyUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  rules: uniqueRules.optional(),
});

export const policyBindingSchema = z.object({
  entityType: z.enum(['api_key', 'workspace']),
  entityId: z.string().uuid(),
});

export const modelPriceUpsertSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  input_cost_per_million: z.number().min(0),
  output_cost_per_million: z.number().min(0),
});

export const modelPriceUpdateSchema = modelPriceUpsertSchema.partial();
