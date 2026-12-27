export type ArtifactType = 'rcfg' | 'key' | 'gs' | 'price';

export interface ArtifactRef {
  type: ArtifactType;
  id: string;
  version: number;
}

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

export interface RoutingConfigArtifact {
  schemaVersion: 1;
  workspaceId: string;
  routingConfigId: string;
  artifactVersion: number;
  config: Record<string, any>;
}

export interface KeyArtifact {
  schemaVersion: 1;
  workspaceId: string;
  keyId: string;
  keyHash: string;
  artifactVersion: number;
  status: 'active' | 'revoked';
  scopes: string[];
  defaultRoutingConfigId: string | null;
  expiresAt: string | null;
  policies: CompiledPolicies;
}

export interface GatewaySettingsArtifact {
  schemaVersion: 1;
  workspaceId: string;
  artifactVersion: number;
  gatewaySettings: Record<string, any>;
  policies: CompiledPolicies;
}

export interface PriceArtifact {
  schemaVersion: 1;
  workspaceId: string;
  artifactVersion: number;
  prices: Array<{
    provider: string;
    model: string;
    inputCostPerMillion: number;
    outputCostPerMillion: number;
  }>;
}

export interface WorkspaceManifest {
  workspaceId: string;
  version: number;
  routingConfigs: Record<string, number>;
  keys: Record<string, number>;
  gatewaySettings: number | null;
  prices: number | null;
}

export function artifactRedisKey(
  type: ArtifactType,
  id: string,
  version: number
): string {
  return `artifact:${type}:${id}@${version}`;
}

export function manifestRedisKey(workspaceId: string, version: number): string {
  return `manifest:${workspaceId}:${version}`;
}

export function deploymentRedisKey(workspaceId: string): string {
  return `deployment:${workspaceId}`;
}

export function artifactRefId(ref: ArtifactRef): string {
  return `${ref.type}:${ref.id}:${ref.version}`;
}
