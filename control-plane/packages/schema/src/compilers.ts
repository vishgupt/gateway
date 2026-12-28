import {
  CompiledPolicies,
  RoutingConfigBundleEntry,
  KeyBundleEntry,
  GatewaySettingsBundleEntry,
  PriceBundleEntry,
} from './artifacts';
import { convertKeysToCamelCase, CONFIG_KEYS_TO_PRESERVE } from './config';
import { validateRoutingConfig } from './routingConfigValidation';
import { resolveProviderSlugs, type ProviderLookup } from './envelope';

export function collectProviderSlugs(config: Record<string, any>): string[] {
  const out: string[] = [];
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.provider === 'string' && node.provider.startsWith('@')) {
      out.push(node.provider.slice(1));
    }
    if (Array.isArray(node.targets)) {
      node.targets.forEach(visit);
    }
  };
  visit(config);
  return out;
}

export async function compileRoutingConfig(input: {
  config: Record<string, any>;
  providerLookup: ProviderLookup;
}): Promise<RoutingConfigBundleEntry> {
  const resolved = await resolveProviderSlugs(
    input.config,
    input.providerLookup
  );
  const config = convertKeysToCamelCase(resolved, CONFIG_KEYS_TO_PRESERVE);
  validateRoutingConfig(config);
  return { config };
}

export function compileKey(input: {
  keyId: string;
  keyHash?: string;
  status: 'active' | 'revoked';
  scopes?: string[];
  defaultRoutingConfigId?: string | null;
  expiresAt?: string | null;
  policies?: CompiledPolicies;
}): KeyBundleEntry {
  return {
    keyId: input.keyId,
    keyHash: input.keyHash ?? '',
    status: input.status,
    scopes: input.scopes ?? [],
    defaultRoutingConfigId: input.defaultRoutingConfigId ?? null,
    expiresAt: input.expiresAt ?? null,
    policies: input.policies ?? { rules: [] },
  };
}

export function compileGatewaySettings(input: {
  gatewaySettings?: Record<string, any>;
  policies?: CompiledPolicies;
}): GatewaySettingsBundleEntry {
  return {
    gatewaySettings: input.gatewaySettings ?? {},
    policies: input.policies ?? { rules: [] },
  };
}

export function compilePrices(input: {
  prices: Array<{
    provider: string;
    model: string;
    input_cost_per_million: number | string;
    output_cost_per_million: number | string;
  }>;
}): PriceBundleEntry[] {
  return input.prices.map((p) => ({
    provider: p.provider,
    model: p.model,
    inputCostPerMillion: Number(p.input_cost_per_million),
    outputCostPerMillion: Number(p.output_cost_per_million),
  }));
}
