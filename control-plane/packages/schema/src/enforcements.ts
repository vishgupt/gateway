import { z } from 'zod';

export const enforcementsSchema = z.object({
  gateway_lockout: z.boolean().optional(),
  request_timeout_ms: z.number().positive().optional(),
  cache_ttl_ms: z.number().positive().optional(),
  debug_log: z.boolean().optional(),
});

export type Enforcements = z.infer<typeof enforcementsSchema>;
