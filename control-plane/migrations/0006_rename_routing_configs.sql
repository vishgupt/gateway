ALTER TABLE configs RENAME TO routing_configs;

ALTER TABLE config_versions RENAME TO routing_config_versions;

ALTER TABLE routing_config_versions
  RENAME COLUMN config_id TO routing_config_id;

ALTER TABLE api_keys
  RENAME COLUMN default_config_id TO default_routing_config_id;

UPDATE publish_jobs
SET entity_type = 'routing_config'
WHERE entity_type = 'config';

UPDATE release_manifests
SET manifest = (manifest - 'configs') || jsonb_build_object(
  'routingConfigs',
  COALESCE(manifest -> 'configs', '{}'::jsonb)
)
WHERE manifest ? 'configs';
