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
  current_version_id: string | null;
  current_version_no: number | null;
  config: Record<string, any> | null;
  is_default: boolean;
}

export interface RoutingConfigVersion {
  id: string;
  routing_config_id: string;
  version_no: number;
  config: Record<string, any>;
  published_at: string;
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

export interface PolicyRuleInput {
  metric: 'requests' | 'tokens' | 'cost_usd';
  window: 'minute' | 'day' | 'month';
  limit_amount: number;
}

export interface Policy {
  id: string;
  workspace_id: string;
  name: string;
  rules: Array<PolicyRuleInput & { id: string }>;
  bindings: Array<{ entity_type: string; entity_id: string }>;
}

export interface ModelPrice {
  id: string;
  workspace_id: string;
  provider: string;
  model: string;
  input_cost_per_million: number;
  output_cost_per_million: number;
}

export interface Enforcements {
  gateway_lockout?: boolean;
  request_timeout_ms?: number;
  cache_ttl_ms?: number;
  debug_log?: boolean;
}

export interface ReleaseSummary {
  release: number;
  createdAt: string;
  routingConfigCount: number;
  keyCount: number;
  hasEnforcements: boolean;
  hasPrices: boolean;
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
