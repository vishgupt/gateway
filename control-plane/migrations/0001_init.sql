CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  gateway_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  draft_revision BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  gateway_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  draft_revision BIGINT NOT NULL DEFAULT 1,
  active_deployment_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  provider_type TEXT NOT NULL,
  credentials_ciphertext TEXT NOT NULL,
  model_access JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE routing_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_default BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE guardrails (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  checks JSONB NOT NULL DEFAULT '[]'::jsonb,
  actions JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  default_routing_config_id UUID REFERENCES routing_configs(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX api_keys_workspace_idx ON api_keys (workspace_id);

CREATE TABLE workspace_deployments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  version BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'created', 'failed')),
  draft_revision BIGINT NOT NULL DEFAULT 0,
  org_draft_revision BIGINT NOT NULL DEFAULT 1,
  global_draft_revision BIGINT NOT NULL DEFAULT 1,
  note TEXT,
  error TEXT,
  source_snapshot JSONB NOT NULL,
  idempotency_key TEXT,
  idempotency_request_hash TEXT,
  bundle JSONB,
  manifest JSONB,
  manifest_sha256 TEXT,
  manifest_signature TEXT,
  manifest_key_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at TIMESTAMPTZ,
  UNIQUE (workspace_id, version)
);

CREATE INDEX workspace_deployments_workspace_idx
  ON workspace_deployments (workspace_id, version DESC);

CREATE UNIQUE INDEX workspace_deployments_one_pending_idx
  ON workspace_deployments (workspace_id)
  WHERE status = 'pending';

CREATE UNIQUE INDEX workspace_deployments_idempotency_idx
  ON workspace_deployments (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE workspaces
  ADD CONSTRAINT fk_workspaces_active_deployment
  FOREIGN KEY (active_deployment_id) REFERENCES workspace_deployments(id)
  ON DELETE SET NULL;

CREATE FUNCTION validate_workspace_active_deployment()
RETURNS trigger AS $$
DECLARE
  deployment workspace_deployments%ROWTYPE;
BEGIN
  IF NEW.active_deployment_id IS NOT NULL THEN
    SELECT * INTO deployment
    FROM workspace_deployments
    WHERE id = NEW.active_deployment_id;
    IF NOT FOUND
       OR deployment.workspace_id <> NEW.id
       OR deployment.status <> 'created' THEN
      RAISE EXCEPTION 'invalid_active_deployment'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workspaces_validate_active_deployment
  BEFORE UPDATE OF active_deployment_id ON workspaces
  FOR EACH ROW
  EXECUTE FUNCTION validate_workspace_active_deployment();


CREATE TABLE active_api_keys (
  key_hash TEXT PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key_id UUID NOT NULL,
  version BIGINT NOT NULL,
  status TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX active_api_keys_workspace_idx ON active_api_keys (workspace_id);

CREATE TABLE active_routing_configs (
  routing_config_id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  version BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX active_routing_configs_workspace_idx
  ON active_routing_configs (workspace_id);

CREATE TABLE data_plane_instances (
  id UUID PRIMARY KEY,
  protocol_version INTEGER NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE deployment_sync_acks (
  workspace_id UUID NOT NULL,
  version BIGINT NOT NULL,
  instance_id UUID NOT NULL REFERENCES data_plane_instances(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  error TEXT,
  manifest_sha256 TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, version, instance_id),
  FOREIGN KEY (workspace_id, version)
    REFERENCES workspace_deployments(workspace_id, version) ON DELETE CASCADE
);

CREATE INDEX deployment_sync_acks_deployment_idx
  ON deployment_sync_acks (workspace_id, version);

CREATE TABLE policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  metric TEXT NOT NULL,
  "window" TEXT NOT NULL,
  limit_amount NUMERIC(18,6) NOT NULL,
  conditions JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX policies_workspace_idx ON policies (workspace_id);

CREATE TABLE model_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_cost_per_million NUMERIC(18,6) NOT NULL DEFAULT 0,
  output_cost_per_million NUMERIC(18,6) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, model)
);

CREATE TABLE global_config_state (
  id TEXT PRIMARY KEY CHECK (id = 'global'),
  draft_revision BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO global_config_state (id) VALUES ('global');
