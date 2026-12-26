import {
  CompiledPolicies,
  CompiledPolicyRule,
  RoutingConfigArtifact,
  EnforcementsArtifact,
  KeyArtifact,
  PriceArtifact,
} from './artifacts';
import { convertKeysToCamelCase, CONFIG_KEYS_TO_PRESERVE } from './config';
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

export async function compileRoutingConfigArtifact(input: {
  workspaceId: string;
  routingConfigId: string;
  artifactVersion: number;
  config: Record<string, any>;
  providerLookup: ProviderLookup;
}): Promise<RoutingConfigArtifact> {
  const resolved = await resolveProviderSlugs(
    input.config,
    input.providerLookup
  );
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    routingConfigId: input.routingConfigId,
    artifactVersion: input.artifactVersion,
    config: convertKeysToCamelCase(resolved, CONFIG_KEYS_TO_PRESERVE),
  };
}

export function compileKeyArtifact(input: {
  workspaceId: string;
  keyId: string;
  artifactVersion: number;
  status: 'active' | 'revoked';
  scopes?: string[];
  defaultRoutingConfigId?: string | null;
  expiresAt?: string | null;
  policies?: CompiledPolicies;
}): KeyArtifact {
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    keyId: input.keyId,
    artifactVersion: input.artifactVersion,
    status: input.status,
    scopes: input.scopes ?? [],
    defaultRoutingConfigId: input.defaultRoutingConfigId ?? null,
    expiresAt: input.expiresAt ?? null,
    policies: input.policies ?? { rules: [] },
  };
}

export function compileEnforcementsArtifact(input: {
  workspaceId: string;
  artifactVersion: number;
  enforcements?: Record<string, any>;
  policies?: CompiledPolicies;
}): EnforcementsArtifact {
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    artifactVersion: input.artifactVersion,
    enforcements: input.enforcements ?? {},
    policies: input.policies ?? { rules: [] },
  };
}

export function compilePriceArtifact(input: {
  workspaceId: string;
  artifactVersion: number;
  prices: Array<{
    provider: string;
    model: string;
    input_cost_per_million: number | string;
    output_cost_per_million: number | string;
  }>;
}): PriceArtifact {
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    artifactVersion: input.artifactVersion,
    prices: input.prices.map((p) => ({
      provider: p.provider,
      model: p.model,
      inputCostPerMillion: Number(p.input_cost_per_million),
      outputCostPerMillion: Number(p.output_cost_per_million),
    })),
  };
}

export function toCompiledPolicyRule(
  row: {
    id: string;
    policy_id: string;
    metric: string;
    window: string;
    limit_amount: number | string;
  },
  scope: 'key' | 'workspace'
): CompiledPolicyRule {
  return {
    ruleId: row.id,
    policyId: row.policy_id,
    scope,
    metric: row.metric as CompiledPolicyRule['metric'],
    window: row.window as CompiledPolicyRule['window'],
    limit: Number(row.limit_amount),
  };
}
