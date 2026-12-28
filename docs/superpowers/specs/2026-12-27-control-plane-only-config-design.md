# Control-Plane-Only Data-Plane Configuration Design

**Date:** 2026-12-27
**Status:** Approved (awaiting implementation plan)
**Scope:** Remove the standalone/header-based data-plane configuration contract. All routing, provider credentials, host/timeout/cache/retry/guardrail settings come from control-plane deployment bundles. Apply the contract to all `/v1/*` endpoints. Keep only minimal request-control headers needed for authentication, tracing, runtime metadata, and configured forwarded header values.

**Builds on:** `2026-12-27-unified-api-logging-design.md`, `2026-12-27-unified-api-logging-sidecar-design.md`, `2026-12-24-config-sync-design.md`.

## Decisions

- **Control-plane-only runtime:** data plane requires `CONFIG_SERVICE_URL` and valid `MANIFEST_PUBLIC_KEYS`; missing/invalid values fail startup.
- **Authentication:** `x-portkey-api-key` is the only data-plane API authentication header. Missing key → `401 missing_api_key`; invalid/revoked/expired key → `401 invalid_api_key`; config unavailable → `503 config_unavailable`.
- **No standalone fallback:** delete inline `x-portkey-config` parsing and all request-header provider/config fallback paths (@ `constructConfigFromRequestHeaders`, `getRequestConfig` fallback).
- **Removed headers are ignored silently:** legacy config/provider/credential/control headers do not affect configuration and do not produce an unsupported-header error (including `x-portkey-config`; it no longer returns `400 config_header_not_supported`).
- **Allowed client headers:** `x-portkey-api-key`, `x-portkey-metadata`, `x-portkey-trace-id`, `x-request-id`, `content-type`, and actual forwarded header names listed in control-plane target `forwardHeaders`.
- **Metadata remains a request input:** `x-portkey-metadata` is runtime request context for conditional routing and hook/guardrail contexts; it is not provider or routing configuration and is not forwarded to providers by default.
- **Forward headers:** `x-portkey-forward-headers` is removed. Control-plane target config defines the `forwardHeaders` allowlist; the gateway copies incoming values only for those names.
- **Provider credentials/config:** provider API keys, AWS/Azure/Vertex/Oracle/Anthropic/OpenAI/etc. fields, custom hosts, timeout, strict compliance, cache, retry, hooks, and guardrails come from control-plane routing/provider/gateway configuration compiled into the signed deployment bundle.
- **All `/v1/*` routes:** chat/completions/embeddings/messages/images/audio/files/batches/fine-tunes/responses/models/proxy/realtime use the same control-plane-only resolution path.
- **`/v1/models`:** requires `x-portkey-api-key`; remove standalone provider/config/virtual-key parsing; preserve configured control-plane model-list proxy behavior when available.
- **Cache refresh:** `x-portkey-cache-force-refresh` is removed; cache mode/TTL comes from control-plane config/gateway settings.
- **Validation ownership:** control-plane validates target config fields (forwardHeaders allowlist, customHost/SSRF, timeout, strict compliance, cache, retry, guardrails, provider credential/config fields). Data plane trusts signed bundles.
- **Breaking change by design:** no standalone compatibility flag; tests/local dev use resolved-config fixtures or the control-plane stack.

## Non-goals

- Removing control-plane admin APIs or changing control-plane authentication.
- Replacing `x-portkey-metadata` with a control-plane-only field; it remains per-request runtime context.
- Adding a new config file/env-based standalone runtime mode.
- Changing policy/audit/debug/usage behavior except for header/config resolution.
- Supporting `Authorization: Bearer` or provider API-key headers as data-plane auth.
- Redesigning provider request/response translation.

## Allowed and removed headers

### Allowed

```text
x-portkey-api-key       required data-plane API key
x-portkey-metadata      optional JSON object runtime metadata
x-portkey-trace-id      optional trace ID
x-request-id            optional request ID
content-type            standard request content type
<configured headers>    names listed in control-plane target forwardHeaders
```

### Removed and ignored

```text
x-portkey-config
x-portkey-provider
x-portkey-forward-headers
x-portkey-custom-host
x-portkey-request-timeout
x-portkey-strict-open-ai-compliance
x-portkey-cache-force-refresh
x-portkey-default-input-guardrails
x-portkey-default-output-guardrails
x-portkey-openai-*
x-portkey-anthropic-*
x-portkey-azure-*
x-portkey-aws-*
x-portkey-vertex-*
x-portkey-stability-*
x-portkey-fireworks-*
x-portkey-huggingface-*
x-portkey-workers-ai-*
x-portkey-snowflake-*
x-portkey-oracle-*
x-portkey-file-purpose
x-portkey-model-type
authorization / x-api-key provider credentials
x-trace-id / traceparent legacy audit fallbacks
```

## Section 1 — Runtime and error contract

### Startup

Node startup validates before serving:

- `CONFIG_SERVICE_URL` is non-empty and valid;
- `MANIFEST_PUBLIC_KEYS` is present, valid JSON/non-empty, and loads verification keys;
- config syncer/leader polling starts only after validation.

Missing/invalid startup configuration exits non-zero with a clear error. Tests importing the Hono app do not trigger process exit; startup validation is performed by the Node server entrypoint.

### Request flow

```text
/v1/*
  → auditMiddleware
  → require x-portkey-api-key
       missing      → 401 missing_api_key
  → configResolver:
       hash key → local key map/snapshot → shared key directory/hydrate
       invalid/revoked/expired → 401 invalid_api_key
       unavailable → 503 config_unavailable
  → enforcementGuard / policyEnforcer
  → request validation (content-type)
  → handler with resolvedConfig/provider options from signed bundle
```

- `x-portkey-config` and all legacy headers are ignored; missing `x-portkey-api-key` returns 401 even when legacy headers are present.
- `CONFIG_SERVICE_URL` missing at runtime (defensive check) → `503 config_unavailable` in `configResolver`; Node startup fails fast.
- `/v1/models` is covered by the same API-key resolution; no standalone provider/config/virtual-key parsing.

## Section 2 — Control-plane configuration ownership

### Routing/provider target config

All formerly request-controlled or inline settings are represented in control-plane routing config (camel-cased/compiled into bundle):

```text
provider / provider reference
apiKey / provider credential fields (Azure/AWS/Vertex/Oracle/Anthropic/OpenAI/etc.)
overrideParams
customHost
requestTimeout
strictOpenAiCompliance
forwardHeaders          (allowlist)
retry
cache
strategy / targets / weights / conditions
beforeRequestHooks / afterRequestHooks
input_guardrails / output_guardrails / default_* guardrails
```

### Gateway settings

```text
request_timeout_ms      (cap on target request timeout)
cache_ttl_ms            (cache TTL cap)
debug_log / debug_log_sample_rate
gateway_lockout
organization/workspace defaults
```

### Validation

Add/ensure control-plane validation for moved fields:

- `forwardHeaders`: array of non-empty header names, normalized lowercase; reject sensitive/connection headers:
  - `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-portkey-*`, `connection`, `keep-alive`, `transfer-encoding`, `upgrade`, `content-length`.
- `customHost`: validated with shared SSRF/host rules (HTTP(S), no credentials/control chars/private/local/metadata hosts, valid port); supports trusted host configuration as needed.
- `requestTimeout`: positive number (gateway cap still applies).
- `strictOpenAiCompliance`: boolean.
- `cache`: valid mode/maxAge.
- `retry`: valid attempts/status codes/retry-after option.
- guardrails/hooks: existing snapshot resolution/validation remains.
- provider-specific credential/config fields: accepted on control-plane target/provider configuration and compiled into signed bundle.

### Forward headers behavior

```text
control-plane config:
  forwardHeaders: ["x-tenant-id", "x-correlation-id"]

client request:
  x-tenant-id: tenant-123
  x-correlation-id: corr-1
  x-other: value

provider request:
  x-tenant-id: tenant-123
  x-correlation-id: corr-1
```

Only names in the configured allowlist are copied. Provider credentials/auth headers are injected from control-plane config, not forwarded from client requests.

## Section 3 — Request context and code changes

### `src/handlers/handlerUtils.ts`

- Delete `constructConfigFromRequestHeaders()` and its provider/header field mapping.
- `getRequestConfig()` returns `resolvedConfig` only; throw/error if absent.
- Remove standalone config parsing branches.
- `tryTargetsRecursively()` continues using resolved config/strategy/provider options.

### `src/middlewares/configResolver/index.ts`

- Require `CONFIG_SERVICE_URL`; no standalone `return next()` path.
- Missing `x-portkey-api-key` → `401 { status:'failure', error:'missing_api_key' }`.
- Remove `x-portkey-config` rejection; ignore the header.
- Keep audit failure marks for 401/503 paths.

### `src/middlewares/requestValidator/index.ts`

- Keep content-type validation.
- Remove requirements for `x-portkey-config` or `x-portkey-provider`.
- Remove standalone schema validation, custom-host header validation, forward-header header checks.
- No header-based config validation; config validation happens in control plane.

### `src/handlers/services/requestContext.ts`

- Read only from `providerOption`/resolved config:
  - `forwardHeaders`
  - `customHost`
  - `requestTimeout`
  - `strictOpenAiCompliance`
  - `cacheConfig`
  - `retryConfig`
- Keep `metadata` parsed from `x-portkey-metadata`.
- Keep trace ID from `x-portkey-trace-id`.
- Remove header fallbacks for custom host/timeout/strict compliance/forward headers/cache refresh.

### Provider custom handlers

Remove `constructConfigFromRequestHeaders` usage and pass resolved provider options through the transform/request path in:

```text
src/providers/azure-openai/createBatch.ts
src/providers/google-vertex-ai/createBatch.ts
src/providers/fireworks-ai/createFinetune.ts
src/providers/google-vertex-ai/uploadFile.ts
```

Provider transforms that need credentials/config receive the resolved `providerOption`/target config instead of reading request headers.

### `src/handlers/modelsHandler.ts`

- Remove `x-portkey-provider`, `x-portkey-config`, `x-portkey-virtual-key`, `authorization` provider fallback parsing.
- Require control-plane API key resolution.
- Preserve configured control-plane model-list proxy (`ALBUS_BASEPATH`) when set; no standalone provider path.

### Cache

- Remove `x-portkey-cache-force-refresh` handling from `getFromCache`.
- Cache behavior is controlled by target config and gateway settings.

### Audit/tracing

- Audit trace ID uses `x-portkey-trace-id` and `x-request-id`; remove `x-trace-id`/`traceparent` fallbacks.
- Retain defensive redaction entries for legacy headers even though they are ignored.

## Section 4 — Testing and rollout

### Unit tests

- Startup validation:
  - missing `CONFIG_SERVICE_URL` fails startup;
  - missing/invalid `MANIFEST_PUBLIC_KEYS` fails startup;
  - app import without env does not call `process.exit`.
- Auth:
  - missing API key → `401 missing_api_key`;
  - invalid/revoked/expired key → `401 invalid_api_key`;
  - legacy headers present without API key → still 401;
  - `x-portkey-config` present alongside valid API key is ignored and resolves via control plane.
- Ignored headers test matrix:
  - `x-portkey-provider`, `x-portkey-forward-headers`, `x-portkey-custom-host`, `x-portkey-request-timeout`, `x-portkey-strict-open-ai-compliance`, `x-portkey-cache-force-refresh`, default guardrail headers, provider credential headers, `authorization`, `x-api-key` do not change resolved provider/config.
- Control-plane config behavior:
  - forwardHeaders allowlist forwards only configured incoming header names;
  - customHost/requestTimeout/strictOpenAiCompliance/cache/retry/guardrails/provider credentials from resolved target work;
  - gateway timeout/cache caps still apply.
- Metadata:
  - `x-portkey-metadata` still drives conditional routing and hook/guardrail metadata;
  - malformed JSON remains `{}`.
- Provider custom handlers use resolved provider options, not request headers.
- Update all tests constructing standalone config/header fixtures (`requestContext`, request builder, resolver standalone inline test, integration helpers) to resolved-config fixtures; delete obsolete standalone assertions.

### Control-plane tests

- Routing config validation accepts moved fields and compiles them into bundle.
- Rejects invalid `forwardHeaders` entries and invalid `customHost`.
- Provider credentials/config fields remain compiled/decrypted appropriately.
- UI hints/docs updated if they mention removed request headers.

### Verification

- Unit/UI/build/format checks pass.
- Control-plane-backed request integration:
  - missing API key 401;
  - valid key resolves provider config;
  - configured forward headers appear in provider request;
  - removed headers have no effect;
  - guardrail metadata works;
  - audit/policy/cache/debug behavior unchanged.
- Existing Compose stack uses config-service; data-plane startup validation passes with current env.

### Documentation

Update README/CLAUDE and query/header docs to describe:

- control-plane-only data-plane configuration;
- allowed request headers;
- removal/ignore semantics for legacy headers;
- forwardHeaders configured in control plane;
- metadata/tracing headers;
- no standalone mode.
