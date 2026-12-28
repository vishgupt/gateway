CREATE DATABASE IF NOT EXISTS gateway_audit;
CREATE DATABASE IF NOT EXISTS gateway_debug;

CREATE TABLE IF NOT EXISTS gateway_audit.api_requests (
  schema_version UInt16,
  event_id String,
  event_type LowCardinality(String),
  occurred_at DateTime64(3, 'UTC'),
  request_id String,
  trace_id Nullable(String),
  workspace_id Nullable(String),
  key_id Nullable(String),
  method LowCardinality(String),
  endpoint LowCardinality(String),
  provider Nullable(String),
  model Nullable(String),
  status_code UInt16,
  outcome LowCardinality(String),
  stream Bool,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available Bool,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Float64,
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String,
  collector_version LowCardinality(String),
  environment Nullable(String),
  region Nullable(String),
  node Nullable(String),
  pod Nullable(String),
  container Nullable(String),
  ingested_at DateTime64(3) DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (workspace_id, occurred_at, event_id)
TTL toDateTime(occurred_at) + INTERVAL 180 DAY
SETTINGS allow_nullable_key = 1;

CREATE TABLE IF NOT EXISTS gateway_audit.kafka_api_requests (
  schema_version UInt16,
  event_id String,
  event_type LowCardinality(String),
  occurred_at DateTime64(3, 'UTC'),
  request_id String,
  trace_id Nullable(String),
  workspace_id Nullable(String),
  key_id Nullable(String),
  method LowCardinality(String),
  endpoint LowCardinality(String),
  provider Nullable(String),
  model Nullable(String),
  status_code UInt16,
  outcome LowCardinality(String),
  stream Bool,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available Bool,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Float64,
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String,
  collector_version LowCardinality(String),
  environment Nullable(String),
  region Nullable(String),
  node Nullable(String),
  pod Nullable(String),
  container Nullable(String)
)
ENGINE = Kafka
SETTINGS kafka_broker_list = 'kafka:9092',
         kafka_topic_list = 'gateway.api.audit',
         kafka_group_name = 'clickhouse-audit',
         kafka_format = 'JSONEachRow',
         kafka_num_consumers = 1,
         date_time_input_format = 'best_effort',
         input_format_defaults_for_omitted_fields = 1,
         kafka_handle_error_mode = 'stream';

CREATE MATERIALIZED VIEW IF NOT EXISTS gateway_audit.api_requests_mv
TO gateway_audit.api_requests AS
SELECT schema_version, event_id, event_type, occurred_at, request_id, trace_id,
       workspace_id, key_id, method, endpoint, provider, model, status_code,
       outcome, stream, duration_ms, ttfb_ms, retry_count, cache_status,
       usage_available, prompt_tokens, completion_tokens, total_tokens,
       cost_usd, policy_decision, policy_rule_id, error_code, instance_id,
       collector_version, environment, region, node, pod, container
FROM gateway_audit.kafka_api_requests;

CREATE TABLE IF NOT EXISTS gateway_audit.kafka_ingest_errors (
  ingested_at DateTime64(3) DEFAULT now64(3),
  topic LowCardinality(String),
  error String,
  raw_message String
)
ENGINE = MergeTree
ORDER BY ingested_at
TTL toDateTime(ingested_at) + INTERVAL 30 DAY;

CREATE MATERIALIZED VIEW IF NOT EXISTS gateway_audit.kafka_ingest_errors_mv
TO gateway_audit.kafka_ingest_errors AS
SELECT 'gateway.api.audit' AS topic, _error AS error, _raw_message AS raw_message
FROM gateway_audit.kafka_api_requests
WHERE _error != '';

CREATE TABLE IF NOT EXISTS gateway_debug.api_requests (
  schema_version UInt16,
  event_id String,
  event_type LowCardinality(String),
  occurred_at DateTime64(3, 'UTC'),
  request_id String,
  trace_id Nullable(String),
  workspace_id Nullable(String),
  key_id Nullable(String),
  method LowCardinality(String),
  endpoint LowCardinality(String),
  provider Nullable(String),
  model Nullable(String),
  status_code UInt16,
  outcome LowCardinality(String),
  stream Bool,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available Bool,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Float64,
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String,
  collector_version LowCardinality(String),
  environment Nullable(String),
  region Nullable(String),
  node Nullable(String),
  pod Nullable(String),
  container Nullable(String),
  sampled Bool,
  sample_rate Float64,
  redaction_version UInt16,
  request_headers Nullable(String),
  request_body Nullable(String),
  transformed_request Nullable(String),
  provider_request_headers Nullable(String),
  provider_request_body Nullable(String),
  provider_response_body Nullable(String),
  mapped_response_body Nullable(String),
  hook_results Nullable(String),
  error_details Nullable(String),
  truncated Bool,
  ingested_at DateTime64(3) DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toDate(occurred_at)
ORDER BY (workspace_id, occurred_at, request_id, event_id)
TTL toDateTime(occurred_at) + INTERVAL 7 DAY
SETTINGS allow_nullable_key = 1;

CREATE TABLE IF NOT EXISTS gateway_debug.kafka_api_requests (
  schema_version UInt16,
  event_id String,
  event_type LowCardinality(String),
  occurred_at DateTime64(3, 'UTC'),
  request_id String,
  trace_id Nullable(String),
  workspace_id Nullable(String),
  key_id Nullable(String),
  method LowCardinality(String),
  endpoint LowCardinality(String),
  provider Nullable(String),
  model Nullable(String),
  status_code UInt16,
  outcome LowCardinality(String),
  stream Bool,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available Bool,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Float64,
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String,
  collector_version LowCardinality(String),
  environment Nullable(String),
  region Nullable(String),
  node Nullable(String),
  pod Nullable(String),
  container Nullable(String),
  sampled Bool,
  sample_rate Float64,
  redaction_version UInt16,
  request_headers Nullable(String),
  request_body Nullable(String),
  transformed_request Nullable(String),
  provider_request_headers Nullable(String),
  provider_request_body Nullable(String),
  provider_response_body Nullable(String),
  mapped_response_body Nullable(String),
  hook_results Nullable(String),
  error_details Nullable(String),
  truncated Bool
)
ENGINE = Kafka
SETTINGS kafka_broker_list = 'kafka:9092',
         kafka_topic_list = 'gateway.api.debug',
         kafka_group_name = 'clickhouse-debug',
         kafka_format = 'JSONEachRow',
         kafka_num_consumers = 1,
         date_time_input_format = 'best_effort',
         input_format_defaults_for_omitted_fields = 1,
         kafka_handle_error_mode = 'stream';

CREATE MATERIALIZED VIEW IF NOT EXISTS gateway_debug.api_requests_mv
TO gateway_debug.api_requests AS
SELECT schema_version, event_id, event_type, occurred_at, request_id, trace_id,
       workspace_id, key_id, method, endpoint, provider, model, status_code,
       outcome, stream, duration_ms, ttfb_ms, retry_count, cache_status,
       usage_available, prompt_tokens, completion_tokens, total_tokens,
       cost_usd, policy_decision, policy_rule_id, error_code, instance_id,
       collector_version, environment, region, node, pod, container,
       sampled, sample_rate, redaction_version,
       request_headers, request_body, transformed_request,
       provider_request_headers, provider_request_body,
       provider_response_body, mapped_response_body, hook_results,
       error_details, truncated
FROM gateway_debug.kafka_api_requests;

CREATE TABLE IF NOT EXISTS gateway_debug.kafka_ingest_errors (
  ingested_at DateTime64(3) DEFAULT now64(3),
  topic LowCardinality(String),
  error String,
  raw_message String
)
ENGINE = MergeTree
ORDER BY ingested_at
TTL toDateTime(ingested_at) + INTERVAL 30 DAY;

CREATE MATERIALIZED VIEW IF NOT EXISTS gateway_debug.kafka_ingest_errors_mv
TO gateway_debug.kafka_ingest_errors AS
SELECT 'gateway.api.debug' AS topic, _error AS error, _raw_message AS raw_message
FROM gateway_debug.kafka_api_requests
WHERE _error != '';
