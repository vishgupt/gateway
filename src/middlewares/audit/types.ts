export type AuditOutcome =
  | 'success'
  | 'client_error'
  | 'provider_error'
  | 'policy_rejected'
  | 'auth_rejected'
  | 'config_rejected'
  | 'aborted';

export type PolicyDecision = 'allowed' | 'rejected' | 'not_applicable';

export interface AuditDebugPayload {
  sampled: true;
  sample_rate: number;
  redaction_version: number;
  request_headers?: string;
  request_body?: string;
  transformed_request?: string;
  provider_request_headers?: string;
  provider_request_body?: string;
  provider_response_body?: string;
  mapped_response_body?: string;
  hook_results?: string;
  error_details?: string;
  truncated: boolean;
}

export interface AuditEvent {
  schema_version: 1;
  event_id: string;
  event_type: 'api_request';
  occurred_at: string;
  request_id: string;
  trace_id: string | null;
  workspace_id: string | null;
  key_id: string | null;
  method: string;
  endpoint: string;
  provider: string | null;
  model: string | null;
  status_code: number;
  outcome: AuditOutcome;
  stream: boolean;
  duration_ms: number;
  ttfb_ms: number | null;
  retry_count: number;
  cache_status: string;
  usage_available: boolean;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  policy_decision: PolicyDecision;
  policy_rule_id: string | null;
  error_code: string | null;
  instance_id: string;
  debug?: AuditDebugPayload;
}
