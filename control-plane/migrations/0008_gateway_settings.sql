ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS gateway_settings JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE workspaces
  RENAME COLUMN enforcements TO gateway_settings;

UPDATE publish_jobs
SET entity_type = 'gateway_settings'
WHERE entity_type = 'enforcement';

UPDATE release_manifests
SET manifest = (manifest - 'enforcements') || jsonb_build_object(
  'gatewaySettings',
  manifest -> 'enforcements'
)
WHERE manifest ? 'enforcements';
