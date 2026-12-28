export interface Claims {
  orgId: string;
  workspaceId: string;
  role: 'org_admin' | 'workspace_manager' | 'member';
}

export interface Provider {
  id: string;
  workspace_id: string;
  slug: string;
  provider_type: string;
  credentials: Record<string, any>;
  model_access: Record<string, any>;
  status: string;
}

export interface RoutingConfigRecord {
  id: string;
  workspace_id: string;
  slug: string;
  name: string | null;
  config: Record<string, any>;
  is_default: boolean;
}

export interface Guardrail {
  id: string;
  workspace_id: string;
  slug: string;
  name: string;
  description: string | null;
  checks: any[];
  actions: Record<string, any>;
  status: 'active' | 'archived';
}

export interface DeploymentSummary {
  id: string;
  version: number;
  status: 'pending' | 'created' | 'failed' | string;
  isActive?: boolean;
  draftRevision: number;
  note: string | null;
  error: string | null;
  createdAt: string;
  syncApplied: number;
  syncFailed: number;
}

export interface DeploymentStatus {
  active: DeploymentSummary | null;
  draftRevision: number;
  pendingChanges: boolean;
}

export interface ApiKeyRecord {
  id: string;
  workspace_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  default_routing_config_id: string | null;
  status: string;
  expires_at: string | null;
  key?: string;
}

export type PolicyKind = 'rate_limit' | 'usage_limit';
export type PolicyMetric = 'requests' | 'tokens' | 'cost_usd';
export type PolicyWindow = 'minute' | 'day' | 'month';

export interface PolicyCondition {
  key: 'api_key';
  value: '*' | string[];
}

export interface Policy {
  id: string;
  workspace_id: string;
  name: string;
  kind: PolicyKind;
  metric: PolicyMetric;
  window: PolicyWindow;
  limit_amount: number;
  conditions: PolicyCondition[];
  status: 'active' | 'archived';
}

export interface ModelPrice {
  id: string;
  provider: string;
  model: string;
  input_cost_per_million: number;
  output_cost_per_million: number;
}

export interface GatewaySettings {
  gateway_lockout?: boolean;
  request_timeout_ms?: number;
  cache_ttl_ms?: number;
  debug_log?: boolean;
  debug_log_sample_rate?: number;
}

export interface GatewaySettingsContext {
  defaults: GatewaySettings;
  workspace: GatewaySettings;
  effective: GatewaySettings;
}

export interface OrgGatewaySettingsContext {
  defaults: GatewaySettings;
  workspaceCount: number;
  overrideCount: number;
}

export interface Organization {
  id: string;
  name: string;
  createdAt: string;
  workspaceCount: number;
}

export interface Workspace {
  id: string;
  organizationId: string;
  organizationName: string;
  name: string;
  createdAt: string;
}

export interface MeResponse {
  auth: Claims;
  organization: { id: string; name: string } | null;
  workspace: { id: string; name: string } | null;
}

export interface SwitchResult {
  token: string;
  auth: Claims;
  organization: { id: string; name: string };
  workspace: { id: string; name: string };
}
