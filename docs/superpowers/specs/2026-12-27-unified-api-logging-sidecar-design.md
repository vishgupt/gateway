# Sidecar Logging For Unified API Logging Design

**Date:** 2026-12-27
**Status:** Approved (awaiting implementation plan)
**Scope:** Change the Docker Compose logging deployment from a Docker-socket/log-stream Vector collector to a Vector sidecar that reads a shared, rotating NDJSON file written by the data plane. Docker Compose only; no Kubernetes manifests and no changes to the audit/debug event contract.

**Builds on:** `2026-12-27-unified-api-logging-design.md`.

## Decisions

- **Transport:** shared log file volume between the data-plane container and the Vector sidecar; remove Docker socket/log-driver access.
- **Scope:** Docker Compose only. Kubernetes sidecar/DaemonSet manifests are out of scope.
- **Data-plane output:** when `AUDIT_LOG_FILE` is set, the data-plane emitter writes audit/debug NDJSON to that file only; stdout remains for non-event output. When `AUDIT_LOG_FILE` is unset, existing stdout emitter behavior remains for non-sidecar deployments and tests.
- **File retention:** size-based rotation with bounded retention; active `audit.ndjson` plus rotated files `audit.ndjson.1..N`.
- **Compose topology:** Vector sidecar runs in the base Compose stack paired with data-plane. Kafka, Kafka topic init, and ClickHouse remain optional under the `logging` profile.
- **No Docker socket:** remove `/var/run/docker.sock` mount and `docker_logs` source from Vector.
- **Metadata:** preserve collector metadata using environment/container values instead of Docker labels.
- **Event semantics unchanged:** audit/debug schema, sampling, redaction, validation, Kafka topics, ClickHouse tables, and `/health` behavior remain as designed in the unified logging spec.
- **File failures do not fail API requests:** write/rotation failures increment emitter drop metrics and emit rate-limited structured stderr warnings.
- **One sidecar pair per Compose project:** scaling multiple data-plane replicas against one shared file/vector pair is not supported; use separate sidecar volumes/collectors if scaling is needed (Kubernetes sidecar/DaemonSet is a separate future design).

## Non-goals

- Kubernetes manifests or Helm charts.
- Changing the canonical audit/debug event schema or ClickHouse/Kafka schemas.
- Using Docker log drivers or host `/var/log/containers` collection.
- Sidecar local HTTP/OTLP socket transport.
- Multiple data-plane replicas sharing a single sidecar file volume.
- Changing application console/error logging beyond keeping non-event stdout clean.

## Section 1 — Compose topology and data flow

```text
data-plane container
  │
  ├─ audit/debug emitter
  │    └─ rotating file writer
  │         /var/log/gateway/audit.ndjson
  │         /var/log/gateway/audit.ndjson.1..
  │
  └─ volume: data-plane-logs
          │
          ▼ (read-only mount)
vector sidecar container
  ├─ file source: /var/log/gateway/audit.ndjson*
  ├─ checkpoints/disk buffers: vector-data:/var/lib/vector
  ├─ parse → enrich → validate → route
  │    ├─ audit → gateway.api.audit
  │    ├─ debug → gateway.api.debug
  │    └─ malformed → gateway.api.dlq
  └─ Kafka sinks (acks=all, zstd, disk buffer)
          │
          ▼
Kafka + ClickHouse (logging profile, optional)
```

### Compose services

- `data-plane`:
  - mount `data-plane-logs:/var/log/gateway`.
  - set:
    ```text
    AUDIT_LOG_FILE=/var/log/gateway/audit.ndjson
    AUDIT_LOG_MAX_BYTES=104857600
    AUDIT_LOG_MAX_FILES=3
    ```
- `vector`:
  - normal base Compose service (no `logging` profile).
  - mount:
    - `data-plane-logs:/var/log/gateway:ro`
    - `vector-data:/var/lib/vector`
  - no `/var/run/docker.sock`.
  - no `docker_logs` source; use Vector `file` source.
  - keep `depends_on` ordering only where it does not require optional profile services; Vector must start and wait/read files even when Kafka is not running.
- `kafka`, `kafka-init`, `clickhouse`:
  - remain under `profiles: ['logging']`.
  - Vector Kafka sinks use disk buffering/retry when Kafka is temporarily unavailable.

## Section 2 — Data-plane rotating file writer

### Selection

`src/middlewares/audit/emitter.ts` remains the bounded queue/backpressure/serialization layer. A file-backed writer is selected for the default emitter when `AUDIT_LOG_FILE` is configured.

```text
AUDIT_LOG_FILE unset       → existing stdout writer
AUDIT_LOG_FILE set         → rotating file writer only (no event stdout)
```

File writer parameters:

```text
AUDIT_LOG_FILE             required path when enabled
AUDIT_LOG_MAX_BYTES        default 104857600 (100 MB)
AUDIT_LOG_MAX_FILES        default 3 rotated files (active + .1..N)
```

The file writer is created by `src/middlewares/audit/fileWriter.ts`, which exposes a writer compatible with the existing emitter `write(line, callback)` contract. No request path awaits file I/O; the emitter’s bounded queue and flush/close semantics remain the backpressure and shutdown mechanism.

### Rotation behavior

- Active file path: `AUDIT_LOG_FILE` (for example `/var/log/gateway/audit.ndjson`).
- Before appending a line, if `currentBytes + lineBytes > AUDIT_LOG_MAX_BYTES`:
  1. close/flush the active file handle,
  2. delete the oldest retained rotated file,
  3. rename retained rotated files in descending order (`.N-1` → `.N`),
  4. rename active → `.1`,
  5. open a new active file.
- Retained files use `.1`..`.N` suffix (default N=3); rotated files beyond retention are removed.
- Rotation happens only at complete NDJSON line boundaries.
- File writes use async Node `fs` callbacks; the callback signals completion to the emitter for flush/backpressure accounting.
- File open/write/rotation/rename failures:
  - invoke the emitter write callback with an error,
  - increment emitted drop metrics (`droppedAudit`/`onDrop`),
  - emit a rate-limited structured stderr warning,
  - never throw into the Hono request path.
- The file writer ensures the parent directory exists if needed and appends UTF-8 NDJSON with `\n`.

### Shutdown

Existing graceful shutdown in `src/start-server.ts` continues to:

1. stop accepting requests,
2. close in-flight server connections with a bounded timeout,
3. flush/close the default audit emitter (now waiting for file write callbacks),
4. close runtime resources,
5. exit.

No pending file line should be left unwritten under normal shutdown; rotation/write errors are counted and reported.

## Section 3 — Vector file source and sidecar config

`docker/logging/vector/vector.yaml` changes source from Docker logs to shared files:

```yaml
sources:
  data_plane_logs:
    type: file
    include:
      - /var/log/gateway/audit.ndjson*
    read_from: beginning
```

- Checkpoints and Kafka disk buffers live under `data_dir: /var/lib/vector`, mounted from `vector-data`.
- Vector reads active and rotated files matching the glob.
- Events already written before Vector starts are read from the beginning.
- Rotation files are consumed and checkpointed; retention deletion bounds total shared volume usage.

### Metadata without Docker labels

The file source has no Docker label metadata. Vector derives/populates:

```text
collector_version = "0.39.0"
environment       = env ENVIRONMENT or "local"
region            = env REGION or null
node              = file source host or container hostname
pod               = env DATA_PLANE_POD or "data-plane"
container         = env DATA_PLANE_CONTAINER or "data-plane"
```

Compose sets sidecar identity env vars for a stable local identity. The rest of the Vector transforms remain unchanged:

- `parse_event` parses NDJSON; malformed JSON → malformed record.
- `validate_event` checks required fields/types.
- `route_events` routes malformed/audit/debug.
- `audit_projection` strict allowlist; no debug content.
- `debug_projection` collector-side redaction + debug allowlist.
- `malformed_projection` routes to `gateway.api.dlq`.
- Kafka sinks keep `key_field: event_id`, `acks: all`, zstd compression, and disk buffers.

## Section 4 — Failure behavior and boundaries

- `AUDIT_LOG_FILE` write/rotation failure: request unaffected; drops counted; stderr warning.
- Vector sidecar down: data plane continues writing bounded rotating file; events beyond retained files are lost.
- Kafka/ClickHouse down: Vector retries/disk-buffers; data plane unaffected; `/health` remains unaffected.
- Logging health: `/health/logging` reflects data-plane emitter metrics (including drops/errors); retention/disk usage is deployment monitoring.
- One Vector sidecar reads one Compose data-plane log volume. Scaling data-plane replicas requires separate sidecar/log volumes or a future node-level/Kubernetes collector design.

## Section 5 — Testing

### Unit tests

- File writer appends NDJSON lines to a temp file.
- Rotation at max bytes creates `.1`, increments old files, removes oldest, respects max files.
- File write/rotation errors call callback with error, increment drop metrics, do not throw.
- Default emitter selects file writer when `AUDIT_LOG_FILE` set and stdout when unset.
- Existing emitter queue/drop/flush/backpressure tests remain green.
- Shutdown flush waits for pending file writes.

### Vector tests

- `docker/scripts/test-vector-collector.sh` updated for file-source events.
- Valid audit/debug projection, collector redaction, metadata enrichment, malformed → DLQ still pass.

### Compose/smoke tests

- Compose config asserts:
  - no `/var/run/docker.sock` mount;
  - data-plane and vector share `data-plane-logs`;
  - data-plane has AUDIT_LOG_FILE/max envs;
  - vector is not under logging profile;
  - Kafka/ClickHouse remain under logging profile.
- Live smoke:
  - data-plane writes audit/debug NDJSON to shared file;
  - sidecar Vector reads file → Kafka → ClickHouse;
  - rotation produces rotated file consumed by Vector;
  - malformed event reaches DLQ/error table;
  - no Docker socket dependency.

## Section 6 — Out of scope / future

- Kubernetes sidecar/DaemonSet manifests and Helm chart.
- Alternative local HTTP/OTLP socket sidecar transport.
- Multi-replica data-plane sharing one sidecar volume.
- File encryption/at-rest controls or external logrotate integration.
- Changes to event schema, Kafka/ClickHouse schemas, or UI.
