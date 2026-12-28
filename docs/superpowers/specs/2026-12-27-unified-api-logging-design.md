# Unified API Logging + Audit Pipeline Design

**Date:** 2026-12-27
**Status:** Approved (awaiting implementation plan)
**Scope:** Replace the local UI `/log/stream` request-log viewer with a unified asynchronous data-plane API event pipeline producing durable audit records and opt-in, sampled debug records. Kafka is the transport/buffer; ClickHouse stores separate audit and debug tables; a collector/agent sits between the data plane and Kafka. Data-plane `/v1/*` requests are in scope. Control-plane admin audit and a new audit UI are out of scope.

**Builds on:** `2026-12-24-config-sync-design.md`, `2026-12-24-policies-design.md`, `2026-12-24-control-plane-design.md`, `2026-12-24-control-plane-ui-design.md`.

## Decisions

- **Unified pipeline, separate projections:** one canonical request event is captured once at the data plane; the collector routes it to separate audit and debug Kafka topics and ClickHouse tables.
- **Audit is always emitted** for `/v1/*` requests and contains metadata only. No prompt/response bodies, raw headers, API keys, or provider credentials.
- **Debug is opt-in per workspace** via the existing `gatewaySettings.debug_log` setting plus a new `debug_log_sample_rate` setting (`0..1`). Debug payloads contain redacted request/response details and use a separate topic/table with short retention.
- **Removed UI stream:** delete `/log/stream`, `/public/logs`, the public UI logs tab/page, `logHandler`, and the UI log-capture path (`LogsService` / `LogObjectBuilder` request log cloning). No audit UI is added in this change.
- **Ingestion path:** data plane writes structured NDJSON events to stdout only; a collector/agent batches, disk-buffers, enriches, retries, and produces to Kafka. The data plane does not hold Kafka credentials or call Kafka directly.
- **Transport:** Kafka topics `gateway.api.audit` and `gateway.api.debug`; separate topics isolate audit durability/retention/ACL from debug volume.
- **Storage:** ClickHouse databases/tables `gateway_audit.api_requests` and `gateway_debug.api_requests`; separate TTLs and access controls. ClickHouse Kafka engine + materialized views perform ingestion, with error handling for malformed messages.
- **Audit requirement level:** operational/security audit, not compliance-grade WORM. Delivery is at-least-once from collector/Kafka/ClickHouse with dedupe by `event_id`; no object-lock/tamper-evident archive in this scope.
- **No hot-path cloning:** response bodies are not cloned for audit or logging. Usage is captured once from the existing response mapping/stream tap and shared with policy accounting and audit emission.
- **Never block request handling on logging:** bounded in-memory event queue, non-blocking stdout emission, debug dropped before audit under pressure, metrics for drops/failures.
- **Local packaging:** Kafka, ClickHouse, and a reference Vector collector are added under a Docker Compose `logging` profile; data-plane service remains functional without logging infrastructure.
- **Sampling default:** when `debug_log` is true and `debug_log_sample_rate` is omitted, effective rate is `1.0`; recommended production values are much lower (for example `0.01`–`0.1`).

## Non-goals

- Control-plane admin/audit events (login, key/policy/config/deployment changes).
- Audit/debug query API or UI.
- Compliance-grade tamper-evident/WORM storage.
- ClickHouse-based restoration of rate-limit spend counters.
- Full prompt/response content logging in audit records.
- Reworking application console logging into a structured logger as part of this spec; existing console error logs remain outside this pipeline.

## Section 1 — Current state and target architecture

### Current state

- `src/middlewares/log/index.ts` captures per-request UI logs and broadcasts them in-memory over SSE to clients connected to `/log/stream`.
- `src/handlers/services/logsService.ts` builds `LogObjectBuilder` request logs and clones every response via `response.clone()`.
- `src/start-server.ts` registers `/log/stream` and `/public/logs` only in non-headless mode; Docker data-plane runs `--headless`, so log clients are empty while capture/cloning still occurs.
- `src/public/index.html` contains the public UI logs tab/page and `/log/stream` `EventSource`.
- Application/error logs are unstructured `console.log`/`console.error` calls; no Kafka, ClickHouse, or durable request log exists.
- `gatewaySettings.debug_log` exists in the schema and UI but is not used by the data plane.

### Target architecture

```text
                         data-plane Node process
┌───────────────────────────────────────────────────────────────┐
│ Request                                                       │
│  → config resolution / policy / handler                       │
│  → response + usage available                                 │
│  → emit ONE canonical RequestEvent                            │
│      (no response clone, no second JSON parse)                │
│  → bounded non-blocking event buffer                          │
│  → structured JSON event to stdout                            │
└──────────────────────────────┬────────────────────────────────┘
                               │ stdout
                               ▼
                 Collector/agent (reference: Vector)
                 - reads container stdout/log stream
                 - adds pod/node/environment metadata
                 - disk buffering / retry / batching
                 - routes audit vs debug
                               │
                 ┌─────────────┴─────────────┐
                 ▼                           ▼
       Kafka topic: gateway.api.audit     Kafka topic: gateway.api.debug
       always enabled                     only when debug block exists
       metadata only                      opt-in + sampled content
                 │                           │
                 ▼                           ▼
      ClickHouse gateway_audit.api_requests   ClickHouse gateway_debug.api_requests
      long retention                           short retention
      strict access controls                   strict access controls
```

### Component responsibilities

**Data plane**

- Emit one canonical event per terminal request outcome.
- Capture metadata and usage once from existing request/response structures.
- Apply audit allowlist and debug redaction before serialization.
- Decide debug sampling locally from compiled gateway settings.
- Never call Kafka or ClickHouse; never await logging in the request path.
- Never clone response bodies for logging.

**Collector/agent**

- Reads NDJSON events from container stdout/log files.
- Adds runtime metadata (pod, container, node, environment/region, collector version).
- Splits canonical events into:
  - audit projection (always; strips `debug` block),
  - debug projection (only if `debug` block exists).
- Owns batching, disk buffering, retry, ordering to Kafka, backpressure, and dead-letter handling.
- Routes malformed events to a collector error/metrics path without blocking audit.

**Kafka**

- `gateway.api.audit`: audit metadata, higher durability, longer retention.
- `gateway.api.debug`: debug payloads, shorter retention, sampled traffic.
- Separate topics prevent debug backlog/volume from starving audit and allow different ACLs/retention/replication.

**ClickHouse**

- `gateway_audit.api_requests`: metadata-only audit queries with long TTL.
- `gateway_debug.api_requests`: rich debug requests with short TTL and restricted access.
- Ingestion via ClickHouse Kafka engine tables and materialized views; dedupe by `event_id` using `ReplacingMergeTree`.

## Section 2 — Canonical event schema

The data plane writes one JSON object per line (NDJSON) to stdout. The event has a common envelope plus an optional `debug` block.

```json
{
  "schema_version": 1,
  "event_id": "uuid",
  "event_type": "api_request",
  "occurred_at": "2026-12-28T05:00:00.123Z",
  "request_id": "uuid",
  "trace_id": "optional",
  "workspace_id": "ws_...",
  "key_id": "key_...",
  "method": "POST",
  "endpoint": "/v1/chat/completions",
  "provider": "openai",
  "model": "gpt-4.1",
  "status_code": 200,
  "outcome": "success",
  "stream": false,
  "duration_ms": 842,
  "ttfb_ms": 310,
  "retry_count": 0,
  "cache_status": "DISABLED",
  "usage_available": true,
  "prompt_tokens": 120,
  "completion_tokens": 80,
  "total_tokens": 200,
  "cost_usd": 0.00123,
  "policy_decision": "allowed",
  "policy_rule_id": null,
  "error_code": null,
  "instance_id": "pod-instance-id",
  "debug": {
    "sampled": true,
    "sample_rate": 0.1,
    "redaction_version": 1,
    "request_headers": "{...}",
    "request_body": "{...}",
    "transformed_request": "{...}",
    "provider_request_headers": "{...}",
    "provider_request_body": "{...}",
    "provider_response_body": "{...}",
    "mapped_response_body": "{...}",
    "hook_results": "{...}",
    "error_details": "{...}",
    "truncated": false
  }
}
```

When debug is disabled or not sampled, the `debug` property is omitted entirely. Audit records never include the `debug` block, even if the collector receives it.

### Field definitions

| Field | Type | Notes |
|---|---|---|
| `schema_version` | integer | Starts at `1`; increment on incompatible schema changes. |
| `event_id` | UUID string | Generated once per terminal event; used for dedupe and Kafka key. |
| `event_type` | string | `api_request` in this version. |
| `occurred_at` | RFC3339 UTC | Terminal outcome timestamp. |
| `request_id` | string | Generated UUID; optionally sanitized incoming `x-request-id` if valid. |
| `trace_id` | string/null | Existing trace header if present. |
| `workspace_id` | string/null | From resolved config; null if resolution failed before workspace lookup. |
| `key_id` | string/null | Internal key ID, never raw API key or full key hash. |
| `method` | string | HTTP method. |
| `endpoint` | string | Normalized route path (e.g. `/v1/chat/completions`). |
| `provider` | string/null | Provider used; null for pre-provider failures. |
| `model` | string/null | Effective model/provider override; null when unresolved. |
| `status_code` | integer | HTTP status returned; `499` for client abort if no status exists. |
| `outcome` | string | `success`, `client_error`, `provider_error`, `policy_rejected`, `auth_rejected`, `config_rejected`, `aborted`. |
| `stream` | boolean | Whether the request was streaming. |
| `duration_ms` | integer | Request start to terminal outcome; for streams, until stream end/abort. |
| `ttfb_ms` | integer/null | Request start to response headers/first response available. |
| `retry_count` | integer | Provider retry attempts executed. |
| `cache_status` | string | Existing cache status value (`DISABLED`, `HIT`, `MISS`, etc.). |
| `usage_available` | boolean | Whether provider usage was found/extracted. |
| `prompt_tokens` | integer | `0` if unavailable. |
| `completion_tokens` | integer | `0` if unavailable. |
| `total_tokens` | integer | `prompt_tokens + completion_tokens`. |
| `cost_usd` | decimal/number | Computed once from price artifact/usage; `0` if no matching price. |
| `policy_decision` | string | `allowed`, `rejected`, or `not_applicable`. |
| `policy_rule_id` | string/null | Compiled rule ID when a policy rejected or when a specific rule applies. |
| `error_code` | string/null | Stable normalized error code; no raw provider message or secrets. |
| `instance_id` | string | Data-plane process instance ID. |
| `debug` | object/omitted | Present only for sampled debug-enabled requests. |

### Outcome/error mapping

- `success`: provider response succeeded and was returned.
- `client_error`: invalid request/validation failure.
- `provider_error`: provider/network/retry failure/timeout.
- `policy_rejected`: policy `rate_limit_exceeded` / `budget_exceeded`.
- `auth_rejected`: missing/invalid API key or auth/config rejection such as invalid API key.
- `config_rejected`: config unavailable/invalid routing config/config header rejected.
- `aborted`: client disconnect/stream abort (status `499` if no response status).

`error_code` uses stable existing codes where possible (`invalid_api_key`, `config_unavailable`, `no_routing_config`, `routing_config_not_found`, `rate_limit_exceeded`, `budget_exceeded`, `config_header_not_supported`) and normalized new codes (`request_invalid`, `provider_error`, `client_aborted`) when no API error code exists.

### Usage extraction once

- Non-streaming: capture usage from the already-parsed/mapped provider response; do not call `response.clone().json()` in the logging/audit path.
- Streaming: use a single bounded SSE/content tap only while the response is being forwarded; capture usage and bounded debug content; emit at stream completion/error/abort.
- Policy accounting and audit share the extracted usage/cost result via request context. Cost is computed once using the bundle price artifact; missing price yields `cost_usd: 0`.
- If usage is unavailable, `usage_available=false`, tokens are `0`, and cost is `0`.

## Section 3 — Debug capture, sampling, and redaction

### Settings

Extend existing `gatewaySettings` compiled into deployment bundles:

```text
debug_log: boolean
debug_log_sample_rate: number   // 0..1, optional
```

- `debug_log` is the existing workspace/org-overridable setting; it becomes active for debug event capture.
- `debug_log` false or missing: no debug block, no debug payload assembly.
- `debug_log` true:
  - if `debug_log_sample_rate` is set, use it;
  - if omitted, default effective rate is `1.0`.
- Invalid rates outside `0..1` fail schema validation in the control plane.
- Sampling is deterministic per request (hash of `request_id` into `[0,1)`), so a request's retry/re-emission decision is stable.
- UI settings pages expose the debug toggle and sample rate where workspace/org gateway defaults are edited.

### Debug payload fields

When sampled, the canonical event includes:

```text
sampled: boolean
sample_rate: number
redaction_version: integer
request_headers: sanitized JSON string
request_body: bounded/redacted JSON string
transformed_request: bounded/redacted JSON string
provider_request_headers: sanitized JSON string
provider_request_body: bounded/redacted JSON string
provider_response_body: bounded/redacted JSON string
mapped_response_body: bounded/redacted JSON string
hook_results: redacted JSON string
error_details: sanitized error/stack JSON string
truncated: boolean
```

- Bound debug payload to 256 KB per event by default; truncate oversized fields and set `truncated: true`.
- For streaming debug, capture at most the bounded prefix of content; do not buffer the entire stream or keep an unread response clone.
- Debug capture uses already available request/response objects where possible; if response body is not parsed in a path, capture only metadata or bounded stream tap if debug enabled.

### Redaction rules

Audit:

- Strict allowlist of fields; no bodies, headers, API keys, provider credentials, or raw error messages.
- Never log raw API key value; `key_id` is used for identity.
- Error information is limited to stable `error_code` and `status_code`.

Debug:

- Header denylist includes `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-portkey-api-key`, provider auth headers (for example `api-key`, `x-goog-api-key`), and any configured credential headers.
- Recursively redact known credential fields in bodies/hook results (API keys, tokens, passwords, service account JSON).
- Apply redaction in the data plane before stdout serialization; the collector applies a second defense-in-depth redaction pass before producing to Kafka.
- Emit `redaction_version` so stored debug records identify the redaction policy used.
- Prompt/response content is captured only because a workspace explicitly enabled `debug_log`; sampling limits exposure and volume.

## Section 4 — Request lifecycle, emission, and backpressure

### Lifecycle

1. `/v1/*` pipeline entry creates a request audit context:
   - `event_id`, `request_id`, `started_at`, method, normalized endpoint;
   - no bodies or response clones.
2. `configResolver` populates:
   - `workspace_id`, `key_id`;
   - effective `debug_log`, `debug_log_sample_rate`;
   - default outcome `config_rejected` on failure.
3. `enforcementGuard`/`policyEnforcer` update policy decision:
   - `not_applicable` when no rules;
   - `rejected` + rule ID on limit rejection;
   - `allowed` when rules pass.
4. Provider/response layer populates:
   - `provider`, `model`, `status_code`, `retry_count`, `cache_status`;
   - `prompt_tokens`, `completion_tokens`, `usage_available`, `cost_usd`;
   - `ttfb_ms` and `stream`.
5. Terminal event builder:
   - non-streaming: emit after mapped response/usage ready;
   - streaming: tap original stream once for usage/bounded debug; emit on stream end/error/abort;
   - early rejections/errors: emit with whatever context exists;
   - always exactly one terminal `api_request` event.
6. Serialize one NDJSON line to stdout through the bounded emitter.

### Emitter and backpressure

```text
request path
  → event builder
  → bounded in-memory queue
  → non-blocking stdout writer (NDJSON)
  → collector
  → Kafka
  → ClickHouse
```

- Request handling never awaits stdout, Kafka, or ClickHouse.
- Queue is bounded; audit and debug are prioritized so debug is dropped first.
- If the queue remains full, drop with an explicit counter/metric; do not grow memory unbounded.
- Collector owns disk buffering and retry; Kafka/ClickHouse outages should not propagate to request handling.
- Emit pipeline metrics: enqueued, written, dropped audit/debug, serialization errors, queue depth, collector lag.
- `/health` does not depend on Kafka or ClickHouse; logging pipeline health is reported separately.
- On `SIGTERM`/`SIGINT`: stop accepting requests, drain in-flight requests within bounded timeout, flush event queue within bounded timeout, close resources, exit.

## Section 5 — Removing the UI log stream

Remove the existing local UI request log path entirely:

- `src/middlewares/log/index.ts`: remove `logHandler`, `broadcastLog`, `logClients`, `processLog`, request sanitization/log helpers.
- `src/handlers/services/logsService.ts`: remove `LogsService`/`LogObjectBuilder` UI log capture and response cloning.
- `src/index.ts`: remove `logHandler` import and registration on Node routes.
- `src/start-server.ts`: remove `/log/stream` and `/public/logs` routes.
- `src/public/index.html`: remove logs tab/page, `/log/stream` `EventSource`, log detail rendering.
- Remove `requestOptions` log storage from request context; preserve or extract `memoryCache` metadata into a dedicated context object so cache behavior does not depend on UI logging. `conf.cache` is currently false, so verify behavior in tests if cache is enabled.

Keep:

- `/public/auth` and existing local admin auth routes/helpers unrelated to `/log/stream`.
- Existing error handling and console application logs; structured application logging can be a separate follow-up.
- Existing `debug_log` setting, now used by the debug path.

## Section 6 — Kafka, collector, and ClickHouse

### Kafka topics

| Property | `gateway.api.audit` | `gateway.api.debug` |
|---|---|---|
| Contents | Audit envelope only | Common envelope + `debug` block |
| Producer | Collector only | Collector only |
| Retention | 7 days default | 3 days default |
| Replication | 1 local / 3 production target | 1 local / 3 production target |
| Partitions | 6 default | 3 default |
| Message key | `event_id` | `event_id` |
| Compression | zstd or lz4 | zstd or lz4 |

- Audit topic uses stronger durability settings (`acks=all`, appropriate `min.insync.replicas` in production).
- Debug topic may use standard durability but remains isolated from audit.
- Topic creation is explicit via initialization script/config; do not rely on auto-create in production.
- Malformed collector events go to collector error metrics/DLQ; malformed Kafka records are captured through ClickHouse Kafka error handling rather than blocking ingestion.

### Collector/agent

Reference implementation: Vector (Fluent Bit/OTel Collector are equivalent as long as the contract holds).

- Reads structured NDJSON events from container stdout/log stream.
- Adds metadata: pod/container/node/environment/region, collector version.
- Parses common envelope, validates required audit fields, builds:
  - audit message: common envelope only;
  - debug message: common envelope + `debug` block when present and valid.
- Routes to `gateway.api.audit` / `gateway.api.debug`.
- Provides batching, Kafka retry, disk buffering, bounded queues, and backpressure.
- Debug parse/route failure cannot block audit routing.

### ClickHouse schema

#### Audit table

```text
database: gateway_audit
table:    api_requests
engine:   ReplacingMergeTree(ingested_at)
partition: toYYYYMM(occurred_at)
order by: (workspace_id, occurred_at, event_id)
TTL:      occurred_at + INTERVAL 180 DAY  -- configurable
```

Columns correspond to common envelope audit fields; `event_id` supports at-least-once deduplication. `ingested_at DateTime64(3)` defaults to ingestion time. No body/header/debug columns exist.

#### Debug table

```text
database: gateway_debug
table:    api_requests
engine:   ReplacingMergeTree(ingested_at)
partition: toDate(occurred_at)
order by: (workspace_id, occurred_at, request_id, event_id)
TTL:      occurred_at + INTERVAL 7 DAY    -- configurable
```

Columns include the common envelope plus debug payload columns (`request_headers`, `request_body`, `transformed_request`, `provider_request_headers`, `provider_request_body`, `provider_response_body`, `mapped_response_body`, `hook_results`, `error_details`, `truncated`). Keep debug access restricted and retention short.

#### Ingestion

- ClickHouse Kafka engine tables consume `gateway.api.audit` and `gateway.api.debug` using `JSONEachRow`.
- Materialized views project into the target `ReplacingMergeTree` tables.
- Configure Kafka error handling/DLQ so malformed records are observable and do not stall the consumer group.
- Duplicate delivery is expected at-least-once; `event_id` is the dedupe key.
- ClickHouse audit data is operational/security audit, not tamper-evident WORM storage; backups/access controls are deployment requirements.

## Section 7 — Deployment and configuration

### Docker Compose

Add an optional `logging` profile containing:

- Kafka (KRaft mode or compatible broker) with topic init configuration.
- ClickHouse with init SQL creating `gateway_audit`, `gateway_debug`, Kafka engine tables, materialized views, and target tables.
- Vector collector service reading Docker container logs (or a shared log file) and producing JSON to Kafka.
- Separate collector configuration for audit/debug routing and redaction/validation.
- No Kafka/ClickHouse credentials or endpoints are injected into the data-plane service; it only writes NDJSON stdout.

Existing base app services continue to start without the logging profile. Logging infrastructure is required only to persist/query events.

### Kubernetes/production

- Collector runs as a DaemonSet or sidecar reading container stdout logs.
- Data-plane pods do not need Kafka/ClickHouse network access.
- Kafka/ClickHouse storage, replication, backups, ACLs, and retention are managed infrastructure.
- ClickHouse schema initialization is an explicit migration/init step; no runtime table creation from data-plane pods.
- Gateway settings: add `debug_log_sample_rate` to schema, compiled settings, organization defaults, and workspace overrides in control plane/UI. Effective values travel in the deployment bundle; no data-plane DB access.

### Compatibility/rollout

- Removing `/log/stream` and the UI logs page is intentional; no backward-compatible UI stream is retained.
- `debug_log` existing value now activates debug capture only if collector/logging infrastructure is deployed; audit capture is always emitted to stdout.
- Existing tests and UIs that mention `debug_log` must reflect its activation and sampling behavior.
- Standard gateway settings compile/deploy flow remains the only way to change debug sampling.

## Section 8 — Testing and verification

### Unit tests

- Event builder:
  - audit fields for success, client error, provider error, policy rejection, auth/config rejection, abort;
  - exactly one terminal event per request;
  - no event for `/health` or non-`/v1` routes.
- Usage/cost extraction:
  - non-stream usage captured once from mapped response;
  - streaming usage captured at stream end/abort;
  - missing usage yields `usage_available=false`, zero tokens/cost;
  - cost uses price artifact lookup and matches policy calculation.
- Sampling:
  - `debug_log=false` omits debug block;
  - `debug_log=true` with rate 0/0.5/1 behaves deterministically;
  - omitted sample rate defaults to 1.0 when enabled;
  - invalid sample rate rejected by settings schema.
- Redaction:
  - credential headers and body secrets removed/redacted;
  - audit contains no body/header/secret fields.
- Streaming:
  - bounded debug capture/truncation;
  - no unbounded buffering or response clone;
  - completion/error/abort emits once.
- Emitter:
  - bounded queue, debug-drop-first policy, metrics, non-blocking behavior;
  - flush on shutdown.

### Integration tests

- Middleware pipeline emits valid NDJSON to mocked stdout.
- `logHandler` path removed: `/log/stream` returns 404; `/public/logs` not served; public UI has no logs tab/EventSource.
- `memoryCache` behavior remains functional after removing log `requestOptions` dependency.
- Collector transform:
  - canonical input yields one audit message;
  - only sampled debug input yields one debug message;
  - audit message excludes debug payload.
- End-to-end Compose `logging` profile smoke test:
  - request → collector → Kafka → ClickHouse;
  - audit row has metadata and no prompt/response content;
  - debug row appears only when enabled/sampled and contains redacted content;
  - malformed event handling/DLQ does not stop consumers.

### Regression/performance checks

- Verify no `response.clone()` in logging/audit normal path.
- Verify logging disabled/non-sampled path adds minimal CPU/memory and no body parsing.
- Verify streaming high-concurrency memory remains bounded with debug on/off.
- Verify request latency does not await logging sink.
- Run existing Jest suites, UI tests, builds, and format checks.

## Section 9 — Implementation boundaries

Expected touched areas:

- Data-plane request middleware/context: new audit context/event builder/emitter; remove `logHandler` and UI log services.
- `src/start-server.ts` and `src/public/index.html`: remove UI log routes/page.
- Policy/response/usage paths: expose shared usage/policy decision metadata without cloning.
- Gateway settings schema/UI: `debug_log_sample_rate` and debug toggle behavior.
- Docker Compose/config/init SQL: optional logging profile with Kafka, ClickHouse, collector; topic/table initialization.
- Documentation/tests: event contract, redaction/sampling behavior, removal of UI stream.
