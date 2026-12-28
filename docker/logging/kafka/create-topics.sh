#!/usr/bin/env bash
set -euo pipefail

BROKER="${KAFKA_BOOTSTRAP_SERVER:-kafka:9092}"
KAFKA_BIN="${KAFKA_BIN:-/opt/kafka/bin}"

"$KAFKA_BIN/kafka-topics.sh" --bootstrap-server "$BROKER" \
  --create --if-not-exists --topic gateway.api.audit \
  --partitions "${AUDIT_PARTITIONS:-6}" --replication-factor "${AUDIT_REPLICATION:-1}" \
  --config retention.ms=604800000 --config compression.type=zstd

"$KAFKA_BIN/kafka-topics.sh" --bootstrap-server "$BROKER" \
  --create --if-not-exists --topic gateway.api.debug \
  --partitions "${DEBUG_PARTITIONS:-3}" --replication-factor "${DEBUG_REPLICATION:-1}" \
  --config retention.ms=259200000 --config compression.type=zstd

"$KAFKA_BIN/kafka-topics.sh" --bootstrap-server "$BROKER" \
  --create --if-not-exists --topic gateway.api.dlq \
  --partitions "${DLQ_PARTITIONS:-1}" --replication-factor "${DLQ_REPLICATION:-1}" \
  --config retention.ms=604800000 --config compression.type=zstd
