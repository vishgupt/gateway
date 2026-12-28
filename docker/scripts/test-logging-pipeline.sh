#!/usr/bin/env bash
set -euo pipefail

COMPOSE="${COMPOSE:-docker compose --env-file docker.env -f docker-compose.control-plane.yml --profile logging}"
WAIT_ATTEMPTS="${WAIT_ATTEMPTS:-60}"
WAIT_INTERVAL="${WAIT_INTERVAL:-2}"

$COMPOSE up -d kafka kafka-init clickhouse vector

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

wait_for "ClickHouse" $COMPOSE exec -T clickhouse clickhouse-client --query "SELECT 1"
wait_for "Kafka topic gateway.api.audit" $COMPOSE exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 \
  --describe --topic gateway.api.audit
wait_for "Kafka topic gateway.api.debug" $COMPOSE exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 \
  --describe --topic gateway.api.debug
wait_for "ClickHouse audit tables" $COMPOSE exec -T clickhouse clickhouse-client \
  --query "SELECT 1 FROM gateway_audit.api_requests LIMIT 1"
wait_for "ClickHouse debug tables" $COMPOSE exec -T clickhouse clickhouse-client \
  --query "SELECT 1 FROM gateway_debug.api_requests LIMIT 1"

echo "Topics:"
$COMPOSE exec -T kafka \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --list

echo "Tables:"
$COMPOSE exec -T clickhouse clickhouse-client --query "SHOW TABLES FROM gateway_audit"
$COMPOSE exec -T clickhouse clickhouse-client --query "SHOW TABLES FROM gateway_debug"

EVENT_ID="smoke-$(date +%s)"
echo "Publishing audit smoke event ${EVENT_ID}..."
printf '%s\n' "{\"schema_version\":1,\"event_id\":\"${EVENT_ID}\",\"event_type\":\"api_request\",\"occurred_at\":\"2026-01-01T00:00:00.000Z\",\"request_id\":\"smoke-request\",\"workspace_id\":null,\"method\":\"POST\",\"endpoint\":\"/v1/chat/completions\",\"status_code\":200,\"outcome\":\"success\",\"stream\":0,\"duration_ms\":1,\"retry_count\":0,\"cache_status\":\"miss\",\"usage_available\":0,\"prompt_tokens\":0,\"completion_tokens\":0,\"total_tokens\":0,\"cost_usd\":0,\"policy_decision\":\"allow\",\"instance_id\":\"smoke\"}" \
  | $COMPOSE exec -T kafka \
    /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server kafka:9092 --topic gateway.api.audit

wait_for "audit smoke event in ClickHouse" $COMPOSE exec -T clickhouse clickhouse-client \
  --query "SELECT count() FROM gateway_audit.api_requests WHERE event_id = '${EVENT_ID}'"

echo "Logging profile smoke check passed."
