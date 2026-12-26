import { z } from 'zod';

export const guardrailCheckSchema = z
  .object({
    id: z.string().min(1),
    parameters: z.record(z.any()).default({}),
    is_enabled: z.boolean().optional(),
    name: z.string().optional(),
  })
  .passthrough();

export const guardrailActionsSchema = z
  .object({
    deny: z.boolean().optional(),
    async: z.boolean().optional(),
    on_fail: z.record(z.any()).optional(),
    on_success: z.record(z.any()).optional(),
    soft_deny_200: z.boolean().optional(),
    sequential: z.boolean().optional(),
  })
  .passthrough();

export const guardrailCreateSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional().nullable(),
  checks: z.array(guardrailCheckSchema).min(1),
  actions: guardrailActionsSchema.default({ deny: true, async: false }),
  status: z.enum(['active', 'archived']).default('active'),
});

export const guardrailUpdateSchema = z.object({
  slug: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional().nullable(),
  checks: z.array(guardrailCheckSchema).min(1).optional(),
  actions: guardrailActionsSchema.optional(),
  status: z.enum(['active', 'archived']).optional(),
});
