# Policies (Rate Limits + Budgets) + Model Pricing Design

**Date:** 2026-12-24
**Status:** Approved (awaiting implementation plan)
**Scope:** Phase 3 of the control-plane roadmap — reusable rate-limit and budget policies, workspace model pricing, control-plane CRUD + artifact sync + cascade, and Node-first data-plane enforcement.

**Builds on:** `2026-12-24-control-plane-design.md`, `2026-12-24-config-sync-design.md`.

## Decisions

- **Attachment:** policies are reusable entities bound to **API keys and workspaces** (many-to-many via bindings).
- **Limit types (v1 fixed set):** requests/minute (RPM), tokens/minute (TPM), USD cost per day, USD cost per month. Multiple rules per policy; binding enforces all; exceeding any rule rejects the request. Metric/window stored explicitly so more windows/metrics can be added later.
- **Pricing:** workspace-scoped model price catalog managed in the control plane and synced to the data plane.
- **Durability:** Redis holds hot counters. Restoring spend from ClickHouse logs is **deferred**; counters keyed by window so a future restore can rebuild them.
- **Runtime:** Node-first enforcement behind a pluggable `PolicyStateStore`. On Workers (or Node without a store) enforcement **fails open**.
- **Timing:** pre-check (read-only budget/TPM checks, then atomic RPM consume) + post-record actual usage; no pre-reservation (in-flight requests may slightly overshoot).
- **Streaming usage:** generic pass-through SSE tap parses usage from stream events.
- **Rejection response:** HTTP 429 with OpenAI-style error body `{ error: { message, type, param, code } }`, `type` = `rate_limit_exceeded` or `budget_exceeded`, plus `Retry-After` seconds when a wait/reset is known.
- **Circuit breaker:** deferred (not part of this phase).
- **Deferred:** ClickHouse usage ingestion + spend restore, soft alerts/thresholds, Workers state store, quota headers, per-provider/model policies.

## Section 1 — Policy model (control plane)

**Migration `0005_policies.sql`:**

```sql
CREATE TABLE IF NOT EXISTS policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS policy_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE CASCADE,
  metric TEXT NOT NULL,   -- requests | tokens | cost_usd
  window TEXT NOT NULL,   -- minute | day | month
  limit_amount NUMERIC(18,6) NOT NULL,
  UNIQUE (policy_id, metric, window)
);

CREATE TABLE IF NOT EXISTS policy_bindings (
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL, -- api_key | workspace
  entity_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_id, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS model_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_cost_per_million NUMERIC(18,6) NOT NULL DEFAULT 0,
  output_cost_per_million NUMERIC(18,6) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, model)
);
```

- Valid v1 rule pairs: `(requests, minute)`, `(tokens, minute)`, `(cost_usd, day)`, `(cost_usd, month)`; enforced by Zod input validation.
- Bindings validate that the entity belongs to the policy's workspace.
- All mutations enqueue a `publish_jobs` row in the same transaction: `entity_type: 'policy'` or `'price'`.

**Admin API (JWT, workspace-scoped):**

- `GET/POST /v1/admin/policies`
- `GET/PATCH/DELETE /v1/admin/policies/:id` (PATCH with `rules` replaces the rule set)
- `POST /v1/admin/policies/:id/bindings` `{ entityType, entityId }`
- `DELETE /v1/admin/policies/:id/bindings` `{ entityType, entityId }`
- `GET /v1/admin/policies/:id/bindings`
- `GET/POST/PATCH/DELETE /v1/admin/model-prices` (upsert by `provider+model`)

**Effective rules & cascade:**

- A key's effective rules = rules of policies bound to that key + rules of policies bound to its workspace.
- `policy` publish job: api-key bindings → recompile those key artifacts; workspace bindings → recompile workspace enforcements artifact **and all key artifacts in the workspace**; policy delete/update/detach uses the same recompilation so removed rules disappear.
- `price` publish job: recompile the workspace price artifact only.
- `key` publish job: compile effective rules into the key artifact.

## Section 2 — Synced artifacts (extending config sync)

**Compiled rule shape:**

```ts
export interface CompiledPolicyRule {
  ruleId: string;
  policyId: string;
  scope: 'key' | 'workspace';
  metric: 'requests' | 'tokens' | 'cost_usd';
  window: 'minute' | 'day' | 'month';
  limit: number;
}
```

- **`KeyArtifact.policies`** becomes `{ rules: CompiledPolicyRule[] }` (replacing placeholder `{ rateLimits: [], usageLimits: [] }`). Contains key-scope rules + workspace-scope rules for that key.
- **`EnforcementsArtifact`** adds `policies: { rules: CompiledPolicyRule[] }` containing workspace-scope rules only (used when no API key is present).
- **New `PriceArtifact`**:
  ```ts
  export interface PriceArtifact {
    schemaVersion: 1;
    workspaceId: string;
    artifactVersion: number;
    prices: Array<{
      provider: string;
      model: string;
      inputCostPerMillion: number;
      outputCostPerMillion: number;
    }>;
  }
  ```
  - `ArtifactType` adds `'price'`; Redis key `artifact:price:{ws}@{v}`.
  - `WorkspaceManifest` adds `prices: number | null`.
- Config Service `bootstrap` returns the price artifact in `artifacts.prices`; syncer stores it and includes price refs in manifest diffing.
- Data-plane resolver sets `policyContext` on the request context:
  ```ts
  c.set('policyContext', {
    workspaceId,
    keyId?: string,
    rules: CompiledPolicyRule[],   // key artifact rules if key present; else workspace enforcements rules
    prices: PriceArtifact['prices'],
  });
  ```
- Publishing order unchanged (artifacts → manifest → release pointer last).

## Section 3 — Data-plane enforcement flow (Node-first)

**`PolicyStateStore` interface** (pluggable; no store → fail-open):

```ts
export interface PolicyStateStore {
  consumeRequest(
    key: string,
    opts: { limit: number; windowMs: number }
  ): Promise<{ allowed: boolean; retryAfterMs?: number }>;
  peekTokens(
    key: string,
    opts: { limit: number; windowMs: number }
  ): Promise<{ allowed: boolean; retryAfterMs?: number }>;
  addTokens(
    key: string,
    tokens: number,
    opts: { limit: number; windowMs: number }
  ): Promise<void>;
  getSpend(key: string, windowStartMs: number): Promise<number>;
  addSpend(
    key: string,
    amount: number,
    windowStartMs: number,
    ttlMs: number
  ): Promise<void>;
}
```

**Redis implementation** (`createRedisPolicyStateStore(redisUrl)`):

- ioredis + Lua: token bucket (capacity = limit, window = 60s) for RPM (consume 1) / TPM (peek pre-check; add actual tokens post-response, allowing negative balance), fixed-window UTC counters with TTL to window end for USD day/month.
- Uses existing `REDIS_CONNECTION_STRING` env; Node-only (dynamic import so Workers bundles stay clean).

**`policyEnforcer` middleware** (registered after `configResolver` on `/v1/*`):

1. **Pre-check** — skip if no `policyContext` or no store:
   - Non-mutating checks first: budgets (`getSpend >= limit`), TPM (`peekTokens`); then atomic RPM `consumeRequest`.
   - Counter key per rule:
     - rate: `rate:{workspaceId}:{scope}:{entityId}:{ruleId}` where `entityId = scope==='key' ? keyId : workspaceId`
     - spend: `spend:{workspaceId}:{scope}:{entityId}:{ruleId}:{windowStartMs}`
   - Reject → 429 with OpenAI-style error body; `Retry-After` = ceil(wait or window-reset seconds). Rejected requests do not consume RPM.
2. **`await next()`**, then **post-record**:
   - Provider/model meta set by `tryPost` on context (`c.set('policyUsageMeta', { provider, model })`).
   - Skip token/cost recording when response status >= 400 or cache HIT (`x-portkey-cache-status: HIT`); RPM already counted.
   - Non-stream: clone response, parse JSON, extract usage (`usage.prompt_tokens/completion_tokens`, Anthropic `input_tokens/output_tokens`, total-token fallback).
   - Stream (`content-type: text/event-stream`): pass-through `TransformStream` taps `data:` SSE lines for usage, forwards bytes unmodified, records when the stream ends.
   - Cost = `promptTokens * inputCostPerMillion / 1e6 + completionTokens * outputCostPerMillion / 1e6`, lookup by `provider+model` in `policyContext.prices` (fallback model-only, else 0).
   - Post: `addTokens` for TPM rules; `addSpend` for each USD day/month rule (same counter keys as pre-check).
3. **Edge cases / guarantees:**
   - Store/Redis errors: catch, allow request, skip counting (fail-open), log a warning.
   - Streaming abort: usage may be undercounted (accepted).
   - Retries/fallbacks: middleware wraps the whole request → one request counted per client request; usage from the final response.
   - Cache HIT: counted for RPM, not for tokens/cost.
   - Inline-config requests (no `policyContext`): no enforcement/accounting (backwards compatible).
   - Workers / Node without `REDIS_CONNECTION_STRING`: store is `null` → fail-open.

**Error body on rejection:**

```json
{
  "error": {
    "message": "Rate limit exceeded for requests per minute",
    "type": "rate_limit_exceeded",
    "param": null,
    "code": "429"
  }
}
```

`type` is `budget_exceeded` for cost rules. `Retry-After` header set to whole seconds.

## Section 4 — Components & phasing

**Control plane:**

- `control-plane/migrations/0005_policies.sql`
- `control-plane/packages/schema/src/policies.ts` — Zod rule/price schemas; compiled rule types; extend `artifacts.ts` (`CompiledPolicyRule`, `PriceArtifact`, `ArtifactType` adds `'price'`, manifest `prices`); compilers (`compileKeyArtifact` accepts rules; `compileEnforcementsArtifact` accepts policies; new `compilePriceArtifact`).
- `admin-api`: repositories (`policies.ts`, `modelPrices.ts`), routes, publish-job cascade in `publisher.ts`; `publish_jobs.entity_type` supports `'policy'`, `'price'`.
- `config-service`: bootstrap returns price artifact; manifests include `prices`.

**Data plane:**

- `src/middlewares/configResolver`: set `policyContext` (load enforcements + price artifacts from store).
- `src/middlewares/policyEnforcer/`:
  - `stateStore.ts` (`PolicyStateStore` interface + null store)
  - `redisStateStore.ts` (ioredis + Lua)
  - `usage.ts` (JSON + SSE usage extraction)
  - `errors.ts` (OpenAI-style 429 response builder)
  - `index.ts` (`createPolicyEnforcer({ store })` middleware + default `policyEnforcer`)
- `src/handlers/handlerUtils.ts`: set `policyUsageMeta` in `tryPost`.
- `src/index.ts`: register `app.use('/v1/*', policyEnforcer)` after resolver; create Redis store on Node when `REDIS_CONNECTION_STRING` is set.
- `src/types/requestBody.ts`: types for policy meta/context as needed.

**Phasing:**

1. Schema/migration/compilers/artifacts/publisher cascade + Config Service price/policy delivery.
2. Data-plane `policyContext` + `policyEnforcer` + Redis state store + usage/SSE extraction.
3. Tests, E2E publish→resolve→enforce, Redis integration test; cleanup.

## Section 5 — Testing strategy

- **Schema/compilers:** rule validation, compiled rule shapes, price artifact, manifest with `prices`.
- **Repos/Admin API:** policy CRUD + rules, bindings validation (same workspace), model price upsert/list/delete; publish jobs enqueued.
- **Publisher cascade:** bind to key → key artifact rules; bind to workspace → all keys + enforcements updated; policy update/delete → rules removed; price change → price artifact + manifest; manifest release increments.
- **Config Service:** bootstrap returns prices + key/enforcements policies; artifacts batch includes price refs.
- **Data-plane syncer/resolver:** price artifact fetched/stored; `policyContext` populated for key vs config-only requests.
- **Policy enforcer (unit, fake store):** RPM allow/deny + Retry-After + error body; TPM peek + post add; USD day/month spend check + post add; no-policy skip; no-store fail-open; Redis error fail-open; non-2xx/cache-HIT skip; usage JSON extraction; SSE tap extraction (stream bytes unchanged, usage recorded).
- **Redis store (integration, `TEST_REDIS_URL`):** token bucket RPM consume/refill, TPM peek/add, budget window counters/TTL; skipped when env unset.
- **E2E:** create provider/config/key + policy + price → publish → bootstrap/resolve → enforcer with real compiled rules.

## Section 6 — Deferred

- ClickHouse usage ingestion + spend restore from logs (counters currently Redis-only).
- Bridge circuit breaker (per workspace+provider/model, consecutive failures, half-open probe).
- Soft-threshold alerts.
- Workers state store (HTTP Redis / Durable Objects).
- Quota headers on responses.
- Per-provider/model-scoped policies and configurable non-v1 metric/window pairs.
- Usage log export/analytics (Phase 4).
