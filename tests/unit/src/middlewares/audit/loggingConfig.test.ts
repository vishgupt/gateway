import { readFileSync } from 'fs';
import { join } from 'path';

function read(path: string): string {
  return readFileSync(join(process.cwd(), path), 'utf8');
}

describe('logging pipeline deployment contract', () => {
  it('keeps ClickHouse schema compatible with emitted booleans and numeric costs', () => {
    const sql = read('docker/logging/clickhouse/init.sql');
    expect(sql).toContain('stream Bool');
    expect(sql).toContain('usage_available Bool');
    expect(sql).toContain('truncated Bool');
    expect(sql).toContain('cost_usd Float64');
    expect(sql).not.toMatch(/stream UInt8/);
    expect(sql).not.toMatch(/cost_usd Decimal/);
    expect(sql).toContain('gateway_audit.kafka_ingest_errors');
    expect(sql).toContain('gateway_debug.kafka_ingest_errors');
    expect(sql).toContain('redaction_version UInt16');
  });

  it('configures the Vector collector for routing, validation, redaction, metadata and durable Kafka delivery', () => {
    const vector = read('docker/logging/vector/vector.yaml');
    const sourcesBlock = vector.slice(
      vector.indexOf('sources:'),
      vector.indexOf('transforms:')
    );
    expect(sourcesBlock).toContain('type: file');
    expect(sourcesBlock).toContain('/var/log/gateway/audit.ndjson*');
    expect(sourcesBlock).toContain('read_from: beginning');
    const maxLineBytes = Number(
      sourcesBlock.match(/max_line_bytes:\s*(\d+)/)?.[1]
    );
    expect(maxLineBytes).toBeGreaterThanOrEqual(300000);
    expect(vector).not.toContain('type: docker_logs');
    expect(vector).not.toContain('com.docker.compose.service=data-plane');
    expect(vector).toContain('DATA_PLANE_CONTAINER');
    expect(vector).toContain('DATA_PLANE_POD');
    expect(vector).toContain('VECTOR_NODE');
    expect(vector).toContain('validate_event');
    expect(vector).toContain('missing_required_fields');
    expect(vector).toContain('audit_projection');
    expect(vector).toContain('debug_projection');
    expect(vector).toContain('malformed_projection');
    expect(vector).toContain('collector_version');
    expect(vector).toContain('key_field: event_id');
    expect(vector).toContain('librdkafka_options:');
    expect(vector).toContain('acks: all');
    expect(vector).toContain('type: disk');
    expect(vector).toContain('gateway.api.dlq');
    expect(vector).toContain('tests:');
  });

  it('uses a failing smoke assertion and exercises audit, debug, data-plane and malformed paths', () => {
    const script = read('docker/scripts/test-logging-pipeline.sh');
    expect(script).toContain('throwIf(count() = 0');
    expect(script).toContain('gateway.api.audit');
    expect(script).toContain('gateway.api.debug');
    expect(script).toContain('gateway_audit.kafka_ingest_errors');
    expect(script).toContain('gateway_debug.kafka_ingest_errors');
    expect(script).toContain('/v1/chat/completions');
    expect(script).not.toContain('2026-01-01T00:00:00.000Z');
  });

  it('waits for Kafka topic initialization before starting ClickHouse', () => {
    const compose = read('docker-compose.control-plane.yml');
    const clickhouse = compose.slice(compose.indexOf('  clickhouse:'));
    expect(clickhouse).toContain('kafka-init:');
    expect(clickhouse).toContain('condition: service_completed_successfully');
  });

  it('configures a shared-file Vector sidecar without Docker socket access', () => {
    const compose = read('docker-compose.control-plane.yml');
    expect(compose).not.toContain('/var/run/docker.sock');
    const dataPlaneIndex = compose.indexOf('\n  data-plane:');
    const dataPlaneBlock = compose.slice(
      dataPlaneIndex,
      compose.indexOf('\n  kafka:')
    );
    expect(dataPlaneBlock).toContain('- data-plane-logs:/var/log/gateway\n');
    expect(dataPlaneBlock).not.toContain('data-plane-logs:/var/log/gateway:ro');
    expect(dataPlaneBlock).toContain(
      'AUDIT_LOG_FILE: /var/log/gateway/audit.ndjson'
    );
    expect(dataPlaneBlock).toContain(
      "AUDIT_LOG_MAX_BYTES: '${AUDIT_LOG_MAX_BYTES:-104857600}'"
    );
    expect(dataPlaneBlock).toContain(
      "AUDIT_LOG_MAX_FILES: '${AUDIT_LOG_MAX_FILES:-3}'"
    );
    const vectorIndex = compose.indexOf('\n  vector:');
    const vectorBlock = compose.slice(
      vectorIndex,
      compose.indexOf('\nvolumes:')
    );
    expect(vectorBlock).toContain('data-plane-logs:/var/log/gateway:ro');
    expect(vectorBlock).toContain('restart: unless-stopped');
    expect(vectorBlock).not.toContain("profiles: ['logging']");
  });

  it('has smoke coverage for shared-file readiness, rotation, file-source malformed DLQ, sidecar metadata and no Docker socket', () => {
    const script = read('docker/scripts/test-logging-pipeline.sh');
    expect(script).toContain('test -s /var/log/gateway/audit.ndjson');
    expect(script).toContain('audit.ndjson.*');
    expect(script).toContain('SMOKE_AUDIT_LOG_MAX_BYTES');
    expect(script).toContain('gateway.api.dlq');
    expect(script).toContain('not-json-file-');
    expect(script).toContain("container = 'data-plane' AND pod = 'data-plane'");
    expect(script).toContain('/var/run/docker.sock');
    expect(script).toContain('docker compose config failed');
  });
});
