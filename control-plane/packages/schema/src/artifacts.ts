export interface CompiledPolicyRule {
  ruleId: string;
  policyId: string;
  scope: 'key' | 'workspace';
  metric: 'requests' | 'tokens' | 'cost_usd';
  window: 'minute' | 'day' | 'month';
  limit: number;
}

export interface CompiledPolicies {
  rules: CompiledPolicyRule[];
}

export interface RoutingConfigBundleEntry {
  config: Record<string, any>;
}

export interface KeyBundleEntry {
  keyId: string;
  keyHash: string;
  status: 'active' | 'revoked';
  scopes: string[];
  defaultRoutingConfigId: string | null;
  expiresAt: string | null;
  policies: CompiledPolicies;
}

export interface GatewaySettingsBundleEntry {
  gatewaySettings: Record<string, any>;
  policies: CompiledPolicies;
}

export interface PriceBundleEntry {
  provider: string;
  model: string;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
}

export interface DeploymentBundle {
  schemaVersion: 1;
  workspaceId: string;
  routingConfigs: Record<string, RoutingConfigBundleEntry>;
  keys: Record<string, KeyBundleEntry>;
  gatewaySettings: GatewaySettingsBundleEntry;
  prices: PriceBundleEntry[];
}

export interface WorkspaceManifest {
  protocolVersion: 2;
  workspaceId: string;
  version: number;
  bundleSha256: string;
}

export function deploymentBundleRedisKey(
  workspaceId: string,
  version: number
): string {
  return `deployment:${workspaceId}:${version}`;
}

export function deploymentRedisKey(workspaceId: string): string {
  return `deployment:${workspaceId}`;
}
