#!/usr/bin/env bash
set -euo pipefail

COMPOSE="docker compose --env-file docker.env -f docker-compose.control-plane.yml --profile logging"

$COMPOSE up -d kafka kafka-init clickhouse vector

echo "Waiting for ClickHouse..."
until docker exec control-plane-vertical-slice-clickhouse-1 \
  clickhouse-client --query "SELECT 1" >/dev/null 2>&1; do
  sleep 2
done

echo "Topics:"
docker exec control-plane-vertical-slice-kafka-1 \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --list

echo "Tables:"
docker exec control-plane-vertical-slice-clickhouse-1 \
  clickhouse-client --query "SHOW TABLES FROM gateway_audit"
docker exec control-plane-vertical-slice-clickhouse-1 \
  clickhouse-client --query "SHOW TABLES FROM gateway_debug"

echo "Logging profile smoke check passed."
