import { z } from 'zod';

export const providerCreateSchema = z.object({
  slug: z.string().min(1),
  provider_type: z.string().min(1),
  credentials: z.record(z.any()).default({}),
  model_access: z.record(z.any()).default({}),
  status: z.enum(['active', 'disabled']).default('active'),
});

export const providerUpdateSchema = providerCreateSchema.partial();

export const routingConfigCreateSchema = z.object({
  slug: z.string().min(1),
  name: z.string().optional(),
  config: z.record(z.any()),
  is_default: z.boolean().optional(),
});

export const routingConfigUpdateSchema = z.object({
  name: z.string().optional(),
  config: z.record(z.any()).optional(),
  is_default: z.boolean().optional(),
});

export const apiKeyCreateSchema = z.object({
  name: z.string().min(1),
  scopes: z.array(z.string()).default([]),
  default_routing_config_id: z.string().uuid().optional(),
  expires_at: z.string().datetime().optional(),
});

export const apiKeyUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  scopes: z.array(z.string()).optional(),
  default_routing_config_id: z.string().uuid().nullable().optional(),
  status: z.enum(['active', 'revoked']).optional(),
  expires_at: z.string().datetime().nullable().optional(),
});

export const syncReportSchema = z.object({
  instanceId: z.string().uuid(),
  protocolVersion: z.literal(2),
  reports: z
    .array(
      z.object({
        workspaceId: z.string().uuid(),
        version: z.number().int().nonnegative(),
        manifestSha256: z.string().optional(),
        status: z.enum(['applied', 'failed']),
        error: z.string().optional().nullable(),
        completedAt: z.string().optional(),
      })
    )
    .max(500),
});
