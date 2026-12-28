#!/usr/bin/env bash
set -euo pipefail

COMPOSE="${COMPOSE:-docker compose --env-file docker.env -f docker-compose.control-plane.yml --profile logging}"
WAIT_ATTEMPTS="${WAIT_ATTEMPTS:-60}"
WAIT_INTERVAL="${WAIT_INTERVAL:-2}"
OCCURRED_AT="${OCCURRED_AT:-$(date -u +%Y-%m-%dT%H:%M:%S.000Z)}"
RUN_ID="$(date +%s)-$$"

wait_for() {
  local description="$1"
  shift
  local attempt=1
  until "$@" >/dev/null 2>&1; do
    if [ "$attempt" -ge "$WAIT_ATTEMPTS" ]; then
      echo "Timed out waiting for ${description}" >&2
      return 1
    fi
    attempt=$((attempt + 1))
    sleep "$WAIT_INTERVAL"
  done
}

clickhouse_query() {
  $COMPOSE exec -T clickhouse clickhouse-client --query "$1"
}

kafka_produce() {
  local topic="$1"
  local message="$2"
  printf '%s\n' "$message" | $COMPOSE exec -T kafka \
    /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server kafka:9092 --topic "$topic"
}

wait_for_count() {
  local description="$1"
  local query="$2"
  wait_for "$description" $COMPOSE exec -T clickhouse clickhouse-client --query "$query"
}

if $COMPOSE config 2>/dev/null | grep -q '/var/run/docker.sock'; then
  echo "Docker socket must not be mounted" >&2
  exit 1
fi

$COMPOSE up -d kafka kafka-init clickhouse vector data-plane

wait_for "ClickHouse" $COMPOSE exec -T clickhouse clickhouse-client --query "SELECT 1"
wait_for "Kafka topic gateway.api.audit" $COMPOSE exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 \
  --describe --topic gateway.api.audit
wait_for "Kafka topic gateway.api.debug" $COMPOSE exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 \
  --describe --topic gateway.api.debug
wait_for "Kafka topic gateway.api.dlq" $COMPOSE exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 \
  --describe --topic gateway.api.dlq
wait_for "ClickHouse audit tables" $COMPOSE exec -T clickhouse clickhouse-client \
  --query "SELECT 1 FROM gateway_audit.api_requests LIMIT 1"
wait_for "ClickHouse audit error table" $COMPOSE exec -T clickhouse clickhouse-client \
  --query "SELECT 1 FROM gateway_audit.kafka_ingest_errors LIMIT 1"
wait_for "ClickHouse debug tables" $COMPOSE exec -T clickhouse clickhouse-client \
  --query "SELECT 1 FROM gateway_debug.api_requests LIMIT 1"
wait_for "ClickHouse debug error table" $COMPOSE exec -T clickhouse clickhouse-client \
  --query "SELECT 1 FROM gateway_debug.kafka_ingest_errors LIMIT 1"
wait_for "data-plane health" $COMPOSE exec -T data-plane node -e \
  "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

echo "Topics:"
$COMPOSE exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --list

echo "Tables:"
clickhouse_query "SHOW TABLES FROM gateway_audit"
clickhouse_query "SHOW TABLES FROM gateway_debug"

DP_REQUEST_ID="smoke-dp-${RUN_ID}"
echo "Exercising data-plane -> Vector -> Kafka -> ClickHouse with request ${DP_REQUEST_ID}..."
wait_for "data-plane audited rejection request" $COMPOSE exec -T data-plane node -e \
  "fetch('http://127.0.0.1:8787/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json','x-portkey-config':'{}','x-request-id':'${DP_REQUEST_ID}'},body:'{}'}).then(r=>process.exit(r.status===400?0:1)).catch(()=>process.exit(1))"
wait_for "data-plane audit log file" $COMPOSE exec -T data-plane \
  test -s /var/log/gateway/audit.ndjson
wait_for_count "data-plane audit row in ClickHouse" \
  "SELECT throwIf(count() = 0, 'data-plane audit event missing') FROM gateway_audit.api_requests WHERE request_id = '${DP_REQUEST_ID}' AND outcome = 'config_rejected' AND error_code = 'config_header_not_supported'"
wait_for_count "audit row has sidecar file metadata" \
  "SELECT throwIf(count() = 0, 'sidecar metadata missing') FROM gateway_audit.api_requests WHERE request_id = '${DP_REQUEST_ID}' AND container = 'data-plane' AND pod = 'data-plane'"

AUDIT_EVENT_ID="smoke-audit-${RUN_ID}"
echo "Publishing audit smoke event ${AUDIT_EVENT_ID}..."
kafka_produce gateway.api.audit "{\"schema_version\":1,\"event_id\":\"${AUDIT_EVENT_ID}\",\"event_type\":\"api_request\",\"occurred_at\":\"${OCCURRED_AT}\",\"request_id\":\"smoke-audit-request\",\"trace_id\":null,\"workspace_id\":\"ws-smoke\",\"key_id\":\"key-smoke\",\"method\":\"POST\",\"endpoint\":\"/v1/chat/completions\",\"provider\":\"openai\",\"model\":\"gpt-4o\",\"status_code\":200,\"outcome\":\"success\",\"stream\":true,\"duration_ms\":1,\"ttfb_ms\":1,\"retry_count\":0,\"cache_status\":\"MISS\",\"usage_available\":true,\"prompt_tokens\":4,\"completion_tokens\":6,\"total_tokens\":10,\"cost_usd\":1.5e-7,\"policy_decision\":\"not_applicable\",\"policy_rule_id\":null,\"error_code\":null,\"instance_id\":\"smoke\",\"collector_version\":\"smoke\",\"environment\":\"local\"}"
wait_for_count "audit smoke event in ClickHouse" \
  "SELECT throwIf(count() = 0, 'audit smoke event missing') FROM gateway_audit.api_requests WHERE event_id = '${AUDIT_EVENT_ID}' AND stream = true AND usage_available = true AND cost_usd > 0"

DEBUG_EVENT_ID="smoke-debug-${RUN_ID}"
echo "Publishing debug smoke event ${DEBUG_EVENT_ID}..."
kafka_produce gateway.api.debug "{\"schema_version\":1,\"event_id\":\"${DEBUG_EVENT_ID}\",\"event_type\":\"api_request\",\"occurred_at\":\"${OCCURRED_AT}\",\"request_id\":\"smoke-debug-request\",\"trace_id\":null,\"workspace_id\":\"ws-smoke\",\"key_id\":\"key-smoke\",\"method\":\"POST\",\"endpoint\":\"/v1/chat/completions\",\"provider\":\"openai\",\"model\":\"gpt-4o\",\"status_code\":200,\"outcome\":\"success\",\"stream\":false,\"duration_ms\":1,\"ttfb_ms\":1,\"retry_count\":0,\"cache_status\":\"MISS\",\"usage_available\":true,\"prompt_tokens\":4,\"completion_tokens\":6,\"total_tokens\":10,\"cost_usd\":1.5e-7,\"policy_decision\":\"not_applicable\",\"policy_rule_id\":null,\"error_code\":null,\"instance_id\":\"smoke\",\"collector_version\":\"smoke\",\"environment\":\"local\",\"sampled\":true,\"sample_rate\":1,\"redaction_version\":1,\"request_headers\":\"{\\\"authorization\\\":\\\"[REDACTED]\\\"}\",\"request_body\":\"{\\\"model\\\":\\\"gpt-4o\\\",\\\"max_tokens\\\":10}\",\"truncated\":false}"
wait_for_count "debug smoke event in ClickHouse" \
  "SELECT throwIf(count() = 0, 'debug smoke event missing') FROM gateway_debug.api_requests WHERE event_id = '${DEBUG_EVENT_ID}' AND stream = false AND usage_available = true AND truncated = false AND request_body LIKE '%max_tokens%'"

MALFORMED_MARKER="not-json-${RUN_ID}"
echo "Publishing malformed audit record ${MALFORMED_MARKER}..."
kafka_produce gateway.api.audit "$MALFORMED_MARKER"
wait_for_count "malformed audit record in error table" \
  "SELECT throwIf(count() = 0, 'malformed audit record not captured') FROM gateway_audit.kafka_ingest_errors WHERE raw_message = '${MALFORMED_MARKER}'"

AFTER_MALFORMED_EVENT_ID="smoke-after-malformed-${RUN_ID}"
echo "Publishing valid audit event ${AFTER_MALFORMED_EVENT_ID} after malformed record..."
kafka_produce gateway.api.audit "{\"schema_version\":1,\"event_id\":\"${AFTER_MALFORMED_EVENT_ID}\",\"event_type\":\"api_request\",\"occurred_at\":\"${OCCURRED_AT}\",\"request_id\":\"smoke-after-malformed-request\",\"trace_id\":null,\"workspace_id\":\"ws-smoke\",\"key_id\":\"key-smoke\",\"method\":\"POST\",\"endpoint\":\"/v1/chat/completions\",\"provider\":null,\"model\":null,\"status_code\":400,\"outcome\":\"client_error\",\"stream\":false,\"duration_ms\":1,\"ttfb_ms\":1,\"retry_count\":0,\"cache_status\":\"DISABLED\",\"usage_available\":false,\"prompt_tokens\":0,\"completion_tokens\":0,\"total_tokens\":0,\"cost_usd\":0,\"policy_decision\":\"not_applicable\",\"policy_rule_id\":null,\"error_code\":\"request_invalid\",\"instance_id\":\"smoke\",\"collector_version\":\"smoke\",\"environment\":\"local\"}"
wait_for_count "audit event after malformed record in ClickHouse" \
  "SELECT throwIf(count() = 0, 'audit ingestion stalled after malformed record') FROM gateway_audit.api_requests WHERE event_id = '${AFTER_MALFORMED_EVENT_ID}'"

MALFORMED_DEBUG_MARKER="not-json-debug-${RUN_ID}"
echo "Publishing malformed debug record ${MALFORMED_DEBUG_MARKER}..."
kafka_produce gateway.api.debug "$MALFORMED_DEBUG_MARKER"
wait_for_count "malformed debug record in error table" \
  "SELECT throwIf(count() = 0, 'malformed debug record not captured') FROM gateway_debug.kafka_ingest_errors WHERE raw_message = '${MALFORMED_DEBUG_MARKER}'"

echo "Logging profile smoke check passed."
