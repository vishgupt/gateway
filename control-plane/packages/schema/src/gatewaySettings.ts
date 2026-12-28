import { z } from 'zod';

export const gatewaySettingsSchema = z.object({
  gateway_lockout: z.boolean().optional(),
  request_timeout_ms: z.number().positive().optional(),
  cache_ttl_ms: z.number().positive().optional(),
  debug_log: z.boolean().optional(),
  debug_log_sample_rate: z.number().min(0).max(1).optional(),
});

export type GatewaySettings = z.infer<typeof gatewaySettingsSchema>;

export function resolveGatewaySettings(
  defaults: GatewaySettings | null | undefined,
  overrides: GatewaySettings | null | undefined
): GatewaySettings {
  return { ...(defaults ?? {}), ...(overrides ?? {}) };
}
