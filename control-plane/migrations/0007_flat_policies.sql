ALTER TABLE policies RENAME TO policies_legacy;

CREATE TABLE IF NOT EXISTS policies (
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

CREATE INDEX IF NOT EXISTS policies_workspace_idx
  ON policies (workspace_id);

-- Backfill workspace-bound legacy rules as workspace-wide flat policies.
INSERT INTO policies (
  workspace_id,
  name,
  kind,
  metric,
  "window",
  limit_amount,
  conditions,
  status,
  created_at,
  updated_at
)
SELECT
  p.workspace_id,
  p.name,
  CASE WHEN pr.metric = 'cost_usd' THEN 'usage_limit' ELSE 'rate_limit' END,
  pr.metric,
  pr."window",
  pr.limit_amount,
  '[]'::jsonb,
  'active',
  p.created_at,
  p.updated_at
FROM policy_rules pr
JOIN policies_legacy p ON p.id = pr.policy_id
WHERE EXISTS (
  SELECT 1 FROM policy_bindings b
  WHERE b.policy_id = p.id AND b.entity_type = 'workspace'
);

-- Backfill api_key-bound legacy rules as api_key-conditioned flat policies.
INSERT INTO policies (
  workspace_id,
  name,
  kind,
  metric,
  "window",
  limit_amount,
  conditions,
  status,
  created_at,
  updated_at
)
SELECT
  p.workspace_id,
  p.name,
  CASE WHEN pr.metric = 'cost_usd' THEN 'usage_limit' ELSE 'rate_limit' END,
  pr.metric,
  pr."window",
  pr.limit_amount,
  jsonb_build_array(
    jsonb_build_object(
      'key',
      'api_key',
      'value',
      jsonb_agg(DISTINCT b.entity_id::text)
    )
  ),
  'active',
  p.created_at,
  p.updated_at
FROM policy_rules pr
JOIN policies_legacy p ON p.id = pr.policy_id
JOIN policy_bindings b
  ON b.policy_id = p.id AND b.entity_type = 'api_key'
GROUP BY
  p.workspace_id,
  p.name,
  pr.id,
  pr.metric,
  pr."window",
  pr.limit_amount,
  p.created_at,
  p.updated_at;

-- Preserve legacy policies that had no bindings as archived rows.
INSERT INTO policies (
  workspace_id,
  name,
  kind,
  metric,
  "window",
  limit_amount,
  conditions,
  status,
  created_at,
  updated_at
)
SELECT
  p.workspace_id,
  p.name,
  CASE WHEN pr.metric = 'cost_usd' THEN 'usage_limit' ELSE 'rate_limit' END,
  pr.metric,
  pr."window",
  pr.limit_amount,
  '[]'::jsonb,
  'archived',
  p.created_at,
  p.updated_at
FROM policy_rules pr
JOIN policies_legacy p ON p.id = pr.policy_id
WHERE NOT EXISTS (
  SELECT 1 FROM policy_bindings b WHERE b.policy_id = p.id
);

DROP TABLE policy_bindings;

DROP TABLE policy_rules;

DROP TABLE policies_legacy;
