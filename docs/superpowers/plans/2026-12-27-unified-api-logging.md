# Unified API Logging + Audit Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the UI request log stream with an async, structured `/v1/*` request event pipeline that emits durable audit metadata and opt-in sampled debug payloads via collector → Kafka → ClickHouse.

**Architecture:** The data plane emits one canonical `api_request` event per terminal request outcome through a bounded stdout emitter. A Vector collector reads container logs and routes audit and debug projections to separate Kafka topics; ClickHouse Kafka engines/materialized views ingest into separate `ReplacingMergeTree` tables. The UI log SSE path and its response-cloning capture code are removed.

**Tech Stack:** TypeScript/Hono/Node 20, Jest, React/Vitest (control-plane UI), Docker Compose, Vector, Kafka (KRaft), ClickHouse.

**Spec:** `docs/superpowers/specs/2026-12-27-unified-api-logging-design.md`

## Global Constraints

- Audit events are always emitted for `/v1/*` requests and contain metadata only: no prompt/response bodies, raw headers, API keys, or provider credentials.
- The data plane writes NDJSON to stdout only; no Kafka/ClickHouse dependencies or credentials in the data-plane process.
- `debug_log=false` or missing emits no debug block; when `debug_log=true` and `debug_log_sample_rate` is omitted, effective sampling rate is `1.0`; valid rate range is `0..1`.
- Request handling must never await logging and must never clone response bodies for logging/audit.
- Debug events are opt-in per workspace and sampled deterministically per request; debug payloads are bounded to 256 KB per event with a `truncated` marker.
- Remove `/log/stream`, `/public/logs`, `logHandler`, `LogsService`, and public UI logs page/tab completely.
- Logging failure/backlog must never fail `/health` or API requests.
- Use `git commit` after every task; preserve the existing fork push pattern:

```bash
git push fork HEAD:main feat/control-plane-vertical-slice
```

---

### Task 1: Add `debug_log_sample_rate` gateway setting

**Files:**
- Modify: `control-plane/packages/schema/src/gatewaySettings.ts`
- Modify: `control-plane/packages/schema/tests/policies.test.ts`
- Modify: `control-plane/packages/ui/src/lib/types.ts`

**Interfaces:**
- Consumes: existing `gatewaySettingsSchema`, `resolveGatewaySettings`.
- Produces: optional `debug_log_sample_rate?: number` validated to `0..1`; merged through existing gateway settings resolution.

- [ ] **Step 1: Add a failing schema test**

Update the `validates gateway settings and prices` test in `control-plane/packages/schema/tests/policies.test.ts`:

```ts
expect(
  gatewaySettingsSchema.safeParse({
    debug_log: true,
    debug_log_sample_rate: 0.25,
  }).success
).toBe(true);
expect(
  gatewaySettingsSchema.safeParse({
    debug_log: true,
    debug_log_sample_rate: 0,
  }).success
).toBe(true);
expect(
  gatewaySettingsSchema.safeParse({
    debug_log: true,
    debug_log_sample_rate: 1,
  }).success
).toBe(true);
expect(
  gatewaySettingsSchema.safeParse({
    debug_log_sample_rate: -0.01,
  }).success
).toBe(false);
expect(
  gatewaySettingsSchema.safeParse({
    debug_log_sample_rate: 1.01,
  }).success
).toBe(false);
expect(
  gatewaySettingsSchema.safeParse({
    debug_log_sample_rate: '0.5',
  }).success
).toBe(false);
expect(
  resolveGatewaySettings(
    { debug_log: true, debug_log_sample_rate: 0.5 },
    { debug_log_sample_rate: 0.1 }
  )
).toEqual({
  debug_log: true,
  debug_log_sample_rate: 0.1,
});
```

- [ ] **Step 2: Run the failing test**

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test \
TEST_REDIS_URL=redis://localhost:6379 \
npx jest control-plane/packages/schema/tests/policies.test.ts --runInBand
```

Expected: FAIL because `debug_log_sample_rate` is stripped/rejected by the current schema.

- [ ] **Step 3: Add the schema field and UI type**

In `control-plane/packages/schema/src/gatewaySettings.ts`:

```ts
export const gatewaySettingsSchema = z.object({
  gateway_lockout: z.boolean().optional(),
  request_timeout_ms: z.number().positive().optional(),
  cache_ttl_ms: z.number().positive().optional(),
  debug_log: z.boolean().optional(),
  debug_log_sample_rate: z.number().min(0).max(1).optional(),
});
```

In `control-plane/packages/ui/src/lib/types.ts`:

```ts
export interface GatewaySettings {
  gateway_lockout?: boolean;
  request_timeout_ms?: number;
  cache_ttl_ms?: number;
  debug_log?: boolean;
  debug_log_sample_rate?: number;
}
```

- [ ] **Step 4: Run the schema test**

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test \
TEST_REDIS_URL=redis://localhost:6379 \
npx jest control-plane/packages/schema/tests/policies.test.ts --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/schema/src/gatewaySettings.ts \
  control-plane/packages/schema/tests/policies.test.ts \
  control-plane/packages/ui/src/lib/types.ts
git commit -m "feat(settings): add debug log sample rate"
```

---

### Task 2: Add audit event types and deterministic sampling

**Files:**
- Create: `src/middlewares/audit/types.ts`
- Create: `src/middlewares/audit/sampling.ts`
- Create: `tests/unit/src/middlewares/audit/sampling.test.ts`

**Interfaces:**
- Consumes: none.
- Produces:
  - `AuditOutcome`, `AuditEvent`, `AuditDebugPayload`, `PolicyDecision`.
  - `shouldSampleDebug(requestId: string, rate: number | undefined, enabled: boolean): boolean`.

- [ ] **Step 1: Write the failing sampling test**

Create `tests/unit/src/middlewares/audit/sampling.test.ts`:

```ts
import { shouldSampleDebug } from '../../../../../src/middlewares/audit/sampling';

describe('shouldSampleDebug', () => {
  it('never samples when disabled or rate is zero', () => {
    expect(shouldSampleDebug('req-1', 1, false)).toBe(false);
    expect(shouldSampleDebug('req-1', 0, true)).toBe(false);
  });

  it('always samples when enabled and rate is one or omitted', () => {
    expect(shouldSampleDebug('req-1', 1, true)).toBe(true);
    expect(shouldSampleDebug('req-1', undefined, true)).toBe(true);
  });

  it('is deterministic for the same request and rate', () => {
    const values = Array.from({ length: 100 }, (_, i) =>
      shouldSampleDebug(`req-${i}`, 0.25, true)
    );
    expect(
      Array.from({ length: 100 }, (_, i) =>
        shouldSampleDebug(`req-${i}`, 0.25, true)
      )
    ).toEqual(values);
    expect(values.some(Boolean)).toBe(true);
    expect(values.some((value) => !value)).toBe(true);
  });
});
```

- [ ] **Step 2: Run the failing test**

```bash
npx jest tests/unit/src/middlewares/audit/sampling.test.ts --runInBand
```

Expected: FAIL because `src/middlewares/audit/sampling.ts` does not exist.

- [ ] **Step 3: Add the types and sampling helper**

Create `src/middlewares/audit/types.ts`:

```ts
export type AuditOutcome =
  | 'success'
  | 'client_error'
  | 'provider_error'
  | 'policy_rejected'
  | 'auth_rejected'
  | 'config_rejected'
  | 'aborted';

export type PolicyDecision = 'allowed' | 'rejected' | 'not_applicable';

export interface AuditDebugPayload {
  sampled: true;
  sample_rate: number;
  redaction_version: number;
  request_headers?: string;
  request_body?: string;
  transformed_request?: string;
  provider_request_headers?: string;
  provider_request_body?: string;
  provider_response_body?: string;
  mapped_response_body?: string;
  hook_results?: string;
  error_details?: string;
  truncated: boolean;
}

export interface AuditEvent {
  schema_version: 1;
  event_id: string;
  event_type: 'api_request';
  occurred_at: string;
  request_id: string;
  trace_id: string | null;
  workspace_id: string | null;
  key_id: string | null;
  method: string;
  endpoint: string;
  provider: string | null;
  model: string | null;
  status_code: number;
  outcome: AuditOutcome;
  stream: boolean;
  duration_ms: number;
  ttfb_ms: number | null;
  retry_count: number;
  cache_status: string;
  usage_available: boolean;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  policy_decision: PolicyDecision;
  policy_rule_id: string | null;
  error_code: string | null;
  instance_id: string;
  debug?: AuditDebugPayload;
}
```

Create `src/middlewares/audit/sampling.ts`:

```ts
import { createHash } from 'crypto';

export function shouldSampleDebug(
  requestId: string,
  rate: number | undefined,
  enabled: boolean
): boolean {
  if (!enabled) return false;
  const effective = rate === undefined ? 1 : Math.min(1, Math.max(0, rate));
  if (effective <= 0) return false;
  if (effective >= 1) return true;
  const digest = createHash('sha256').update(requestId).digest();
  const fraction = digest.readUInt32BE(0) / 0xffffffff;
  return fraction < effective;
}
```

- [ ] **Step 4: Run the sampling test**

```bash
npx jest tests/unit/src/middlewares/audit/sampling.test.ts --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/middlewares/audit/types.ts \
  src/middlewares/audit/sampling.ts \
  tests/unit/src/middlewares/audit/sampling.test.ts
git commit -m "feat(audit): add event types and debug sampling"
```

---

### Task 3: Add redaction and bounded debug serialization

**Files:**
- Create: `src/middlewares/audit/redact.ts`
- Create: `tests/unit/src/middlewares/audit/redact.test.ts`

**Interfaces:**
- Consumes: none.
- Produces:
  - `redactHeaders(headers: Record<string, string | undefined>): Record<string, string>`.
  - `redactJsonValue(value: unknown): unknown`.
  - `serializeDebugValue(value: unknown, maxBytes?: number): { value: string; truncated: boolean }`.

- [ ] **Step 1: Write the failing redaction tests**

Create `tests/unit/src/middlewares/audit/redact.test.ts`:

```ts
import {
  redactHeaders,
  redactJsonValue,
  serializeDebugValue,
} from '../../../../../src/middlewares/audit/redact';

describe('audit redaction', () => {
  it('redacts credential headers while keeping safe headers', () => {
    expect(
      redactHeaders({
        Authorization: 'Bearer secret',
        Cookie: 'session=secret',
        'x-api-key': 'sk-secret',
        'x-portkey-api-key': 'pk-secret',
        'content-type': 'application/json',
        'x-request-id': 'req-1',
      })
    ).toEqual({
      authorization: '[REDACTED]',
      cookie: '[REDACTED]',
      'x-api-key': '[REDACTED]',
      'x-portkey-api-key': '[REDACTED]',
      'content-type': 'application/json',
      'x-request-id': 'req-1',
    });
  });

  it('recursively redacts secret fields in JSON values', () => {
    expect(
      redactJsonValue({
        model: 'gpt-4o',
        apiKey: 'sk-secret',
        nested: { access_token: 'tok', safe: 'ok' },
        messages: [{ role: 'user', content: 'hello' }],
      })
    ).toEqual({
      model: 'gpt-4o',
      apiKey: '[REDACTED]',
      nested: { access_token: '[REDACTED]', safe: 'ok' },
      messages: [{ role: 'user', content: 'hello' }],
    });
  });

  it('bounds serialized debug values and marks truncation', () => {
    const value = { content: 'x'.repeat(500) };
    const result = serializeDebugValue(value, 100);
    expect(result.truncated).toBe(true);
    expect(result.value.length).toBeLessThanOrEqual(300);
    expect(JSON.parse(result.value)).toMatchObject({ truncated: true });

    const small = serializeDebugValue({ ok: true }, 100);
    expect(small).toEqual({ value: '{"ok":true}', truncated: false });
  });
});
```

- [ ] **Step 2: Run the failing test**

```bash
npx jest tests/unit/src/middlewares/audit/redact.test.ts --runInBand
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement redaction and serialization**

Create `src/middlewares/audit/redact.ts`:

```ts
const REDACTED = '[REDACTED]';
const MAX_DEPTH = 8;

const DENIED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-portkey-api-key',
  'api-key',
  'x-goog-api-key',
]);

const SECRET_KEY_PATTERN = /(authorization|api[_-]?key|token|secret|password|cookie|credential)/i;

export function redactHeaders(
  headers: Record<string, string | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    result[lower] =
      DENIED_HEADERS.has(lower) || SECRET_KEY_PATTERN.test(lower)
        ? REDACTED
        : value;
  }
  return result;
}

export function redactJsonValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[MAX_DEPTH]';
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      result[key] =
        SECRET_KEY_PATTERN.test(key) || DENIED_HEADERS.has(key.toLowerCase())
          ? REDACTED
          : redactJsonValue(nested, depth + 1);
    }
    return result;
  }
  return value;
}

export function serializeDebugValue(
  value: unknown,
  maxBytes = 256 * 1024
): { value: string; truncated: boolean } {
  let json: string;
  try {
    json = JSON.stringify(redactJsonValue(value)) ?? 'null';
  } catch {
    json = JSON.stringify('[unsupported-debug-value]');
  }

  if (Buffer.byteLength(json) <= maxBytes) {
    return { value: json, truncated: false };
  }

  const preview = Buffer.from(json)
    .subarray(0, maxBytes)
    .toString('utf8');

  return {
    value: JSON.stringify({ truncated: true, preview }),
    truncated: true,
  };
}
```

- [ ] **Step 4: Run the redaction test**

```bash
npx jest tests/unit/src/middlewares/audit/redact.test.ts --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/middlewares/audit/redact.ts \
  tests/unit/src/middlewares/audit/redact.test.ts
git commit -m "feat(audit): add redaction and bounded debug serialization"
```

---

### Task 4: Add bounded non-blocking stdout emitter

**Files:**
- Create: `src/middlewares/audit/emitter.ts`
- Create: `tests/unit/src/middlewares/audit/emitter.test.ts`

**Interfaces:**
- Consumes: `AuditEvent` from `./types`.
- Produces:
  - `AuditEmitter` with `emit(event: AuditEvent): void`, `flush(): Promise<void>`, `close(): Promise<void>`, `getMetrics(): EmitterMetrics`.
  - `createAuditEmitter(options?: AuditEmitterOptions): AuditEmitter`.
  - `AuditEmitterOptions` accepts `write?: (line: string) => boolean | void`, `maxQueueSize?: number`, `now?: () => number`, `onDrop?: (event: AuditEvent, kind: 'debug' | 'audit') => void`.

- [ ] **Step 1: Write the failing emitter test**

Create `tests/unit/src/middlewares/audit/emitter.test.ts`:

```ts
import { createAuditEmitter } from '../../../../../src/middlewares/audit/emitter';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    schema_version: 1,
    event_id: 'evt-1',
    event_type: 'api_request',
    occurred_at: '2026-12-28T00:00:00.000Z',
    request_id: 'req-1',
    trace_id: null,
    workspace_id: 'ws-1',
    key_id: 'key-1',
    method: 'POST',
    endpoint: '/v1/chat/completions',
    provider: 'openai',
    model: 'gpt-4o',
    status_code: 200,
    outcome: 'success',
    stream: false,
    duration_ms: 10,
    ttfb_ms: 5,
    retry_count: 0,
    cache_status: 'DISABLED',
    usage_available: true,
    prompt_tokens: 10,
    completion_tokens: 5,
    total_tokens: 15,
    cost_usd: 0.0001,
    policy_decision: 'not_applicable',
    policy_rule_id: null,
    error_code: null,
    instance_id: 'instance-1',
    ...overrides,
  };
}

describe('createAuditEmitter', () => {
  it('writes one NDJSON line and flushes', async () => {
    const lines: string[] = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return true;
      },
    });
    emitter.emit(event());
    await emitter.flush();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).event_id).toBe('evt-1');
  });

  it('drops debug payload before audit when queue is full', async () => {
    const dropped: string[] = [];
    const lines: string[] = [];
    let allowWrite = false;
    const emitter = createAuditEmitter({
      maxQueueSize: 2,
      write: (line) => {
        if (!allowWrite) return false;
        lines.push(line);
        return true;
      },
      onDrop: (_evt, kind) => dropped.push(kind),
    });

    emitter.emit(event({ event_id: 'a' }));
    await new Promise((resolve) => setImmediate(resolve));
    emitter.emit(
      event({
        event_id: 'b',
        debug: {
          sampled: true,
          sample_rate: 1,
          redaction_version: 1,
          truncated: false,
        },
      })
    );
    emitter.emit(event({ event_id: 'c' }));
    await new Promise((resolve) => setImmediate(resolve));
    allowWrite = true;
    await emitter.flush();

    expect(dropped).toContain('debug');
    expect(lines.some((line) => JSON.parse(line).event_id === 'c')).toBe(true);
  });

  it('close flushes queued events', async () => {
    const lines: string[] = [];
    const emitter = createAuditEmitter({
      write: (line) => {
        lines.push(line);
        return true;
      },
    });
    emitter.emit(event());
    await emitter.close();
    expect(lines).toHaveLength(1);
    expect(emitter.getMetrics().written).toBe(1);
  });
});
```

- [ ] **Step 2: Run the failing test**

```bash
npx jest tests/unit/src/middlewares/audit/emitter.test.ts --runInBand
```

Expected: FAIL because `src/middlewares/audit/emitter.ts` does not exist.

- [ ] **Step 3: Implement the bounded emitter**

Create `src/middlewares/audit/emitter.ts`:

```ts
import type { AuditEvent } from './types';

export interface EmitterMetrics {
  enqueued: number;
  written: number;
  droppedDebug: number;
  droppedAudit: number;
  serializationErrors: number;
  queueDepth: number;
}

export interface AuditEmitterOptions {
  write?: (line: string) => boolean | void;
  maxQueueSize?: number;
  now?: () => number;
  onDrop?: (event: AuditEvent, kind: 'debug' | 'audit') => void;
}

export interface AuditEmitter {
  emit(event: AuditEvent): void;
  flush(): Promise<void>;
  close(): Promise<void>;
  getMetrics(): EmitterMetrics;
}

interface QueueEntry {
  line: string;
  eventId: string;
}

export function createAuditEmitter(
  options: AuditEmitterOptions = {}
): AuditEmitter {
  const maxQueueSize = options.maxQueueSize ?? 1000;
  const write = options.write ?? ((line: string) => process.stdout.write(line));
  const queue: QueueEntry[] = [];
  const waiters: Array<() => void> = [];
  let draining = false;
  let closed = false;
  let writeBlocked = false;
  const metrics: EmitterMetrics = {
    enqueued: 0,
    written: 0,
    droppedDebug: 0,
    droppedAudit: 0,
    serializationErrors: 0,
    queueDepth: 0,
  };

  const resolveWaiters = () => {
    if (queue.length === 0 && !draining) {
      while (waiters.length) waiters.shift()?.();
    }
  };

  const serialize = (event: AuditEvent): string | null => {
    try {
      return JSON.stringify(event) + '\n';
    } catch {
      metrics.serializationErrors++;
      return null;
    }
  };

  const scheduleDrain = () => {
    if (draining) return;
    draining = true;
    setImmediate(() => {
      if (closed) {
        draining = false;
        resolveWaiters();
        return;
      }
      if (writeBlocked) {
        writeBlocked = false;
      return scheduleDrain();
      }
      const entry = queue.shift();
      if (!entry) {
        draining = false;
        resolveWaiters();
        return;
      }
      metrics.queueDepth = queue.length;
      const result = write(entry.line);
      metrics.written++;
      if (result === false) {
        writeBlocked = true;
      }
      scheduleDrain();
    });
  };

  const enqueue = (event: AuditEvent): boolean => {
    if (queue.length >= maxQueueSize) return false;
    const line = serialize(event);
    if (line === null) return false;
    queue.push({ line, eventId: event.event_id });
    metrics.enqueued++;
    metrics.queueDepth = queue.length;
    scheduleDrain();
    return true;
  };

  return {
    emit(event) {
      if (closed) return;

      if (!enqueue(event)) {
        if (event.debug) {
          metrics.droppedDebug++;
          options.onDrop?.(event, 'debug');
          const auditOnly: AuditEvent = { ...event };
          delete auditOnly.debug;
          if (!enqueue(auditOnly)) {
            metrics.droppedAudit++;
            options.onDrop?.(event, 'audit');
          }
        } else {
          metrics.droppedAudit++;
          options.onDrop?.(event, 'audit');
        }
      }
    },
    flush() {
      if (queue.length === 0 && !draining) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
    async close() {
      await this.flush();
      closed = true;
    },
    getMetrics() {
      return { ...metrics, queueDepth: queue.length };
    },
  };
}
```

- [ ] **Step 4: Run the emitter test**

```bash
npx jest tests/unit/src/middlewares/audit/emitter.test.ts --runInBand
```

Expected: PASS. If the queue test races, use `await new Promise(r => setImmediate(r))` between emits; keep the assertion that `dropped` contains `debug` and audit `c` is written.

- [ ] **Step 5: Commit**

```bash
git add src/middlewares/audit/emitter.ts \
  tests/unit/src/middlewares/audit/emitter.test.ts
git commit -m "feat(audit): add bounded stdout event emitter"
```

---

### Task 5: Add audit request context and event builder

**Files:**
- Create: `src/middlewares/audit/context.ts`
- Create: `src/middlewares/audit/eventBuilder.ts`
- Create: `tests/unit/src/middlewares/audit/eventBuilder.test.ts`

**Interfaces:**
- Consumes: `AuditEvent`, `AuditDebugPayload`, `PolicyDecision` from `./types`; `UsageTotals` from `../policyEnforcer/usage`.
- Produces:
  - `AuditContextState`.
  - `createAuditState(c, now)` / `getAuditContext(c)` / `setAuditContext(c, state)`.
  - Helpers `markAuditFailure`, `markAuditPolicy`, `markAuditProviderMeta`, `markAuditResponseMeta`.
  - `buildAuditEvent(state, now): AuditEvent`.
  - `captureDebugUsage`? no; debug is Task 8.

- [ ] **Step 1: Write the failing event-builder test**

Create `tests/unit/src/middlewares/audit/eventBuilder.test.ts`:

```ts
import type { Context } from 'hono';
import {
  createAuditState,
  markAuditFailure,
  markAuditPolicy,
  markAuditProviderMeta,
} from '../../../../../src/middlewares/audit/context';
import { buildAuditEvent } from '../../../../../src/middlewares/audit/eventBuilder';

function context(url = 'http://localhost/v1/chat/completions', headers: Record<string, string> = {}): Context {
  return {
    req: {
      url,
      method: 'POST',
      raw: { headers: new Headers(headers) },
    },
    get: jest.fn(),
    set: jest.fn(),
  } as unknown as Context;
}

describe('audit event builder', () => {
  it('builds a metadata-only success event', () => {
    const c = context('http://localhost/v1/chat/completions', {
      'x-request-id': 'req-123',
      authorization: 'Bearer secret',
    });
    const state = createAuditState(c, () => 1000);
    state.workspaceId = 'ws-1';
    state.keyId = 'key-1';
    state.statusCode = 200;
    state.outcome = 'success';
    state.ttfbMs = 25;
    state.durationMs = 50;
    state.promptTokens = 12;
    state.completionTokens = 4;
    state.costUsd = 0.0002;
    state.usageAvailable = true;
    markAuditPolicy(c, 'allowed', 'r1');
    markAuditProviderMeta(c, 'openai', 'gpt-4o');

    const event = buildAuditEvent(state, () => 1050);

    expect(event).toMatchObject({
      schema_version: 1,
      event_type: 'api_request',
      request_id: 'req-123',
      workspace_id: 'ws-1',
      key_id: 'key-1',
      endpoint: '/v1/chat/completions',
      provider: 'openai',
      model: 'gpt-4o',
      status_code: 200,
      outcome: 'success',
      duration_ms: 50,
      ttfb_ms: 25,
      usage_available: true,
      prompt_tokens: 12,
      completion_tokens: 4,
      total_tokens: 16,
      cost_usd: 0.0002,
      policy_decision: 'allowed',
      policy_rule_id: 'r1',
      error_code: null,
    });
    expect(event.debug).toBeUndefined();
  });

  it('marks policy and config failures through helpers', () => {
    const c = context();
    const state = createAuditState(c, () => 1000);
    markAuditPolicy(c, 'rejected', 'r-rpm');
    markAuditFailure(c, 'policy_rejected', 'rate_limit_exceeded');

    expect(state.policyDecision).toBe('rejected');
    expect(state.policyRuleId).toBe('r-rpm');
    expect(state.outcome).toBe('policy_rejected');
    expect(state.errorCode).toBe('rate_limit_exceeded');
  });

  it('generates a valid request id when the header is absent or invalid', () => {
    const missing = createAuditState(context(), () => 1000);
    expect(missing.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    const invalid = createAuditState(
      context('http://localhost/v1/chat/completions', {
        'x-request-id': 'bad id <script>',
      }),
      () => 1000
    );
    expect(invalid.requestId).not.toBe('bad id <script>');
  });
});
```

- [ ] **Step 2: Run the failing test**

```bash
npx jest tests/unit/src/middlewares/audit/eventBuilder.test.ts --runInBand
```

Expected: FAIL because context/eventBuilder modules do not exist.

- [ ] **Step 3: Implement context and event builder**

Create `src/middlewares/audit/context.ts`:

```ts
import { Context } from 'hono';
import { randomUUID } from 'crypto';
import type { AuditDebugPayload, AuditOutcome, PolicyDecision } from './types';

export interface AuditContextState {
  eventId: string;
  requestId: string;
  traceId: string | null;
  startedAt: number;
  method: string;
  endpoint: string;
  workspaceId: string | null;
  keyId: string | null;
  provider: string | null;
  model: string | null;
  statusCode: number | null;
  outcome: AuditOutcome | null;
  errorCode: string | null;
  stream: boolean;
  ttfbMs: number | null;
  durationMs: number | null;
  retryCount: number;
  cacheStatus: string;
  usageAvailable: boolean;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  usageRecorded: boolean;
  policyDecision: PolicyDecision;
  policyRuleId: string | null;
  debugEnabled: boolean;
  debugSampleRate: number;
  debugRedactionVersion: number;
  debug?: AuditDebugPayload;
  emitted: boolean;
}

export function getAuditContext(c: Context): AuditContextState | null {
  return ((c as any).get('auditContext') as AuditContextState | undefined) ?? null;
}

export function setAuditContext(c: Context, state: AuditContextState): void {
  (c as any).set('auditContext', state);
}

function sanitizeRequestId(value: string | undefined): string {
  if (value && value.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(value)) {
    return value;
  }
  return randomUUID();
}

export function createAuditState(c: Context, now: () => number): AuditContextState {
  const url = new URL(c.req.url);
  const headers = c.req.raw.headers;
  const state: AuditContextState = {
    eventId: randomUUID(),
    requestId: sanitizeRequestId(headers.get('x-request-id') ?? undefined),
    traceId: headers.get('x-trace-id') ?? headers.get('traceparent') ?? null,
    startedAt: now(),
    method: c.req.method,
    endpoint: url.pathname,
    workspaceId: null,
    keyId: null,
    provider: null,
    model: null,
    statusCode: null,
    outcome: null,
    errorCode: null,
    stream: false,
    ttfbMs: null,
    durationMs: null,
    retryCount: 0,
    cacheStatus: 'DISABLED',
    usageAvailable: false,
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0,
    usageRecorded: false,
    policyDecision: 'not_applicable',
    policyRuleId: null,
    debugEnabled: false,
    debugSampleRate: 0,
    debugRedactionVersion: 1,
    emitted: false,
  };
  setAuditContext(c, state);
  return state;
}

export function markAuditFailure(
  c: Context,
  outcome: AuditOutcome,
  errorCode: string
): void {
  const state = getAuditContext(c);
  if (!state) return;
  state.outcome = outcome;
  state.errorCode = errorCode;
}

export function markAuditPolicy(
  c: Context,
  decision: PolicyDecision,
  ruleId: string | null = null
): void {
  const state = getAuditContext(c);
  if (!state) return;
  state.policyDecision = decision;
  state.policyRuleId = ruleId;
}

export function markAuditProviderMeta(
  c: Context,
  provider: string | null,
  model: string | null
): void {
  const state = getAuditContext(c);
  if (!state) return;
  state.provider = provider;
  state.model = model;
}

export function markAuditResponseMeta(
  c: Context,
  meta: {
    stream?: boolean;
    retryCount?: number;
    cacheStatus?: string;
    statusCode?: number;
  }
): void {
  const state = getAuditContext(c);
  if (!state) return;
  if (meta.stream !== undefined) state.stream = meta.stream;
  if (meta.retryCount !== undefined) state.retryCount = meta.retryCount;
  if (meta.cacheStatus !== undefined) state.cacheStatus = meta.cacheStatus;
  if (meta.statusCode !== undefined) state.statusCode = meta.statusCode;
}
```

Create `src/middlewares/audit/eventBuilder.ts`:

```ts
import { randomUUID } from 'crypto';
import type { AuditEvent } from './types';
import type { AuditContextState } from './context';

const INSTANCE_ID =
  (globalThis as any)?.process?.env?.DATA_PLANE_INSTANCE_ID || randomUUID();

export function buildAuditEvent(
  state: AuditContextState,
  now: () => number
): AuditEvent {
  const completedAt = now();
  const durationMs =
    state.durationMs ?? Math.max(0, completedAt - state.startedAt);
  const statusCode = state.statusCode ?? 0;
  const outcome =
    state.outcome ??
    (statusCode >= 200 && statusCode < 400 ? 'success' : 'provider_error');

  return {
    schema_version: 1,
    event_id: state.eventId,
    event_type: 'api_request',
    occurred_at: new Date(completedAt).toISOString(),
    request_id: state.requestId,
    trace_id: state.traceId,
    workspace_id: state.workspaceId,
    key_id: state.keyId,
    method: state.method,
    endpoint: state.endpoint,
    provider: state.provider,
    model: state.model,
    status_code: statusCode,
    outcome,
    stream: state.stream,
    duration_ms: durationMs,
    ttfb_ms: state.ttfbMs,
    retry_count: state.retryCount,
    cache_status: state.cacheStatus,
    usage_available: state.usageAvailable,
    prompt_tokens: state.promptTokens,
    completion_tokens: state.completionTokens,
    total_tokens: state.promptTokens + state.completionTokens,
    cost_usd: state.costUsd,
    policy_decision: state.policyDecision,
    policy_rule_id: state.policyRuleId,
    error_code: state.errorCode,
    instance_id: INSTANCE_ID,
    ...(state.debug ? { debug: state.debug } : {}),
  };
}
```

- [ ] **Step 4: Run the event-builder test**

```bash
npx jest tests/unit/src/middlewares/audit/eventBuilder.test.ts --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/middlewares/audit/context.ts \
  src/middlewares/audit/eventBuilder.ts \
  tests/unit/src/middlewares/audit/eventBuilder.test.ts
git commit -m "feat(audit): add request context and event builder"
```

---

### Task 6: Centralize usage observation and remove policy response cloning

**Files:**
- Create: `src/middlewares/audit/usageAccounting.ts`
- Modify: `src/middlewares/policyEnforcer/usage.ts`
- Modify: `src/middlewares/policyEnforcer/index.ts`
- Modify: `src/handlers/handlerUtils.ts`
- Modify: `tests/unit/src/middlewares/policyEnforcer/policyEnforcer.test.ts`
- Modify: `tests/unit/src/middlewares/policyEnforcer/usage.test.ts`

**Interfaces:**
- Consumes: `AuditContextState`, `PolicyContext`, `UsageTotals`.
- Produces:
  - `computeUsageCost(pc, provider, model, usage): number`.
  - `registerUsageRecorder(c, recorder)` / `recordObservedUsage(c, usage, meta)`.
  - `tapSseUsage(stream, onUsage, onDone?)` supports completion even without usage.
  - Policy enforcer registers a recorder for token/cost rules and no longer clones/taps responses itself.

- [ ] **Step 1: Write failing usage-accounting test**

Create `tests/unit/src/middlewares/audit/usageAccounting.test.ts`:

```ts
import { Hono } from 'hono';
import {
  recordObservedUsage,
  registerUsageRecorder,
  computeUsageCost,
} from '../../../../../src/middlewares/audit/usageAccounting';
import { createAuditState } from '../../../../../src/middlewares/audit/context';

describe('usageAccounting', () => {
  it('computes cost from policy prices once', () => {
    const pc = {
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          inputCostPerMillion: 2,
          outputCostPerMillion: 10,
        },
      ],
    } as any;
    expect(
      computeUsageCost(pc, 'openai', 'gpt-4o', {
        promptTokens: 10,
        completionTokens: 5,
      })
    ).toBeCloseTo((10 * 2 + 5 * 10) / 1e6);
  });

  it('updates audit state and invokes registered recorders', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      (c as any).set('policyContext', {
        workspaceId: 'ws',
        prices: [
          {
            provider: 'openai',
            model: 'gpt-4o',
            inputCostPerMillion: 2,
            outputCostPerMillion: 10,
          },
        ],
      });
      createAuditState(c, () => 1000);
      const seen: Array<{ prompt: number; completion: number; cost: number }> = [];
      registerUsageRecorder(c, async (usage, cost) => {
        if (usage) seen.push({ prompt: usage.promptTokens, completion: usage.completionTokens, cost });
      });
      await next();
      await recordObservedUsage(
        c,
        { promptTokens: 10, completionTokens: 5 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      expect(seen).toHaveLength(1);
      expect(seen[0].prompt).toBe(10);
      expect(seen[0].completion).toBe(5);
      expect(seen[0].cost).toBeCloseTo((10 * 2 + 5 * 10) / 1e6);
    });
    app.get('/v1/test', (c) => c.text('ok'));
    const res = await app.request('/v1/test');
    expect(res.status).toBe(200);
  });
});
```

- [ ] **Step 2: Run the failing test**

```bash
npx jest tests/unit/src/middlewares/audit/usageAccounting.test.ts --runInBand
```

Expected: FAIL because `usageAccounting.ts` does not exist.

- [ ] **Step 3: Add shared usage accounting**

Create `src/middlewares/audit/usageAccounting.ts`:

```ts
import { Context } from 'hono';
import { UsageTotals } from '../policyEnforcer/usage';
import { AuditContextState, getAuditContext } from './context';

export interface UsageMeta {
  provider?: string;
  model?: string;
}

export type UsageRecorder = (
  usage: UsageTotals | null,
  costUsd: number
) => void | Promise<void>;

function findPrice(prices: any[], provider?: string, model?: string) {
  if (!model) return null;
  return (
    prices.find((p) => p.provider === provider && p.model === model) ??
    prices.find((p) => p.model === model) ??
    null
  );
}

export function computeUsageCost(
  pc: any,
  provider: string | undefined,
  model: string | undefined,
  usage: UsageTotals | null
): number {
  if (!usage) return 0;
  const price = findPrice(pc?.prices ?? [], provider, model);
  if (!price) return 0;
  return (
    (usage.promptTokens * price.inputCostPerMillion +
      usage.completionTokens * price.outputCostPerMillion) /
    1e6
  );
}

export function registerUsageRecorder(
  c: Context,
  recorder: UsageRecorder
): void {
  const existing =
    ((c as any).get('usageRecorders') as UsageRecorder[] | undefined) ?? [];
  (c as any).set('usageRecorders', [...existing, recorder]);
}

export async function recordObservedUsage(
  c: Context,
  usage: UsageTotals | null,
  meta: UsageMeta = {}
): Promise<void> {
  const state = getAuditContext(c);
  if (state?.usageRecorded) return;
  const pc = (c as any).get('policyContext');
  const policyMeta = (c as any).get('policyUsageMeta') as UsageMeta | undefined;
  const provider = meta.provider ?? policyMeta?.provider;
  const model = meta.model ?? policyMeta?.model;
  const costUsd = computeUsageCost(pc, provider, model, usage);

  if (state) {
    state.usageRecorded = true;
    state.usageAvailable = Boolean(usage);
    state.promptTokens = usage?.promptTokens ?? 0;
    state.completionTokens = usage?.completionTokens ?? 0;
    state.costUsd = costUsd;
  }

  const recorders =
    ((c as any).get('usageRecorders') as UsageRecorder[] | undefined) ?? [];
  for (const recorder of recorders) {
    await recorder(usage, costUsd);
  }
}

export type AuditStateForUsage = AuditContextState;
```

Update `src/middlewares/policyEnforcer/usage.ts` `tapSseUsage`:

```ts
export function tapSseUsage(
  stream: ReadableStream<Uint8Array>,
  onUsage: (usage: UsageTotals) => void,
  onDone?: () => void
): ReadableStream<Uint8Array> {
  // keep existing decoder/buffer/processLine/processText implementation
  return stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        processText(decoder.decode(chunk, { stream: true }));
      },
      flush() {
        processText(decoder.decode(), true);
        if (found) onUsage(totals);
        onDone?.();
      },
    })
  );
}
```

- [ ] **Step 4: Update policyEnforcer to use recorder callbacks**

In `src/middlewares/policyEnforcer/index.ts`:

```ts
import { registerUsageRecorder } from '../audit/usageAccounting';
import { markAuditPolicy } from '../audit/context';
```

Before `await next()`:

```ts
const hasUsageRules = pc.rules.some(
  (rule) => rule.metric === 'tokens' || rule.metric === 'cost_usd'
);
if (hasUsageRules) {
  registerUsageRecorder(c, async (usage, costUsd) => {
    if (!usage) return;
    const tokens = usage.promptTokens + usage.completionTokens;
    const recordNow = nowFn();
    for (const rule of pc.rules) {
      if (rule.metric === 'tokens' && rule.window === 'minute') {
        await store.addTokens(counterKey(pc, rule), tokens, {
          limit: rule.limit,
          windowMs: MINUTE_MS,
        });
      } else if (rule.metric === 'cost_usd' && costUsd > 0) {
        const win =
          rule.window === 'day' ? dayWindow(recordNow) : monthWindow(recordNow);
        const ttlMs = Math.max(win.end - recordNow + MINUTE_MS, MINUTE_MS);
        await store.addSpend(counterKey(pc, rule), costUsd, win.start, ttlMs);
      }
    }
  });
}
```

Replace the old post-response accounting (`record`, clone, SSE tap) with:

```ts
if (pc.rules.length > 0) {
  markAuditPolicy(c, 'allowed');
}
await next();
```

On a pre-check rejection, call `markAuditPolicy(c, 'rejected', rule.ruleId)` before returning the 429; when no rules exist, leave `policyDecision = 'not_applicable'`.

Simplify `policyEnforcer` to remove imports of `extractUsageFromJson`/`tapSseUsage` if no longer used, and remove the old response clone/SSE block.

- [ ] **Step 5: Capture usage from response handlers without cloning**

In `src/handlers/handlerUtils.ts`, add imports:

```ts
import { extractUsageFromJson } from '../middlewares/policyEnforcer/usage';
import { recordObservedUsage } from '../middlewares/audit/usageAccounting';
```

In `recursiveAfterRequestHookHandler`, after `responseHandler(...)` returns `mappedResponse, mappedResponseJson, originalResponseJson`, add:

```ts
const usageJson = mappedResponseJson ?? originalResponseJson;
if (usageJson) {
  await recordObservedUsage(
    c,
    extractUsageFromJson(usageJson),
    (c as any).get('policyUsageMeta')
  );
}
```

Add `mappedResponseJson` to the function return object:

```ts
return {
  mappedResponse: arhResponse,
  mappedResponseJson,
  retryCount: lastAttempt,
  createdAt,
  originalResponseJson,
};
```

Update both recursive-return paths and `tryPost` destructuring accordingly. For cache hit/pre-request/hook responses, do not parse bodies for usage; `usage_available` remains false unless a response handler explicitly reports usage.

Update `tests/unit/src/middlewares/policyEnforcer/policyEnforcer.test.ts` imports:

```ts
import { recordObservedUsage } from '../../../../../src/middlewares/audit/usageAccounting';
import { tapSseUsage } from '../../../../../src/middlewares/policyEnforcer/usage';
```

In `makeApp`, change the JSON route to report usage once:

```ts
app.post('/v1/test', async (c) => {
  const response = c.json({
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  await recordObservedUsage(
    c,
    { promptTokens: 10, completionTokens: 5 },
    (c as any).get('policyUsageMeta')
  );
  return response;
});
```

In the SSE stream test, add a test-only response observer after the policy middleware (the production audit middleware replaces this in Task 7):

```ts
app.use('/v1/*', async (c, next) => {
  await next();
  if (
    (c.res.headers.get('content-type') ?? '').includes('text/event-stream') &&
    c.res.body
  ) {
    const meta = (c as any).get('policyUsageMeta');
    const tapped = tapSseUsage(
      c.res.body,
      (usage) => {
        void recordObservedUsage(c, usage, meta).catch(() => {});
      },
      () => {}
    );
    c.res = new Response(tapped, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers: c.res.headers,
    });
  }
});
```

- [ ] **Step 6: Run usage/policy tests**

```bash
npx jest tests/unit/src/middlewares/audit/usageAccounting.test.ts \
  tests/unit/src/middlewares/policyEnforcer/policyEnforcer.test.ts \
  tests/unit/src/middlewares/policyEnforcer/usage.test.ts \
  --runInBand
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/middlewares/audit/usageAccounting.ts \
  src/middlewares/policyEnforcer/usage.ts \
  src/middlewares/policyEnforcer/index.ts \
  src/handlers/handlerUtils.ts \
  tests/unit/src/middlewares/audit/usageAccounting.test.ts \
  tests/unit/src/middlewares/policyEnforcer/policyEnforcer.test.ts \
  tests/unit/src/middlewares/policyEnforcer/usage.test.ts
git commit -m "refactor(audit): share response usage accounting and remove policy clones"
```

---

### Task 7: Add audit middleware, request outcome capture, and stream completion

**Files:**
- Create: `src/middlewares/audit/index.ts`
- Modify: `src/index.ts`
- Modify: `src/middlewares/configResolver/index.ts`
- Modify: `src/middlewares/policyEnforcer/index.ts`
- Modify: `src/handlers/handlerUtils.ts`
- Create: `tests/unit/src/middlewares/audit/auditMiddleware.test.ts`
- Modify: `tests/unit/src/middlewares/configResolver/resolver.test.ts`

**Interfaces:**
- Consumes: `createAuditState`, `getAuditContext`, `buildAuditEvent`, `createAuditEmitter`, `recordObservedUsage`, `markAuditFailure`, `markAuditPolicy`, `markAuditProviderMeta`, `markAuditResponseMeta`, `tapSseUsage`.
- Produces:
  - `createAuditMiddleware(options?: { emitter?: AuditEmitter; now?: () => number })`.
  - `auditMiddleware` singleton wired into `/v1/*` before `configResolver`.
  - `setDefaultAuditEmitter(emitter)` for startup/tests.
  - `getDefaultAuditEmitter()`.

- [ ] **Step 1: Write the failing middleware tests**

Create `tests/unit/src/middlewares/audit/auditMiddleware.test.ts`:

```ts
import { Hono } from 'hono';
import { createAuditMiddleware } from '../../../../../src/middlewares/audit';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';
import {
  markAuditFailure,
  markAuditPolicy,
  markAuditProviderMeta,
} from '../../../../../src/middlewares/audit/context';
import { recordObservedUsage } from '../../../../../src/middlewares/audit/usageAccounting';

describe('auditMiddleware', () => {
  it('emits one successful non-stream event with metadata', async () => {
    const events: AuditEvent[] = [];
    const emitter = {
      emit: (event: AuditEvent) => events.push(event),
      flush: async () => {},
      close: async () => {},
      getMetrics: () => ({
        enqueued: 0,
        written: 0,
        droppedDebug: 0,
        droppedAudit: 0,
        serializationErrors: 0,
        queueDepth: 0,
      }),
    };
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/test', async (c) => {
      markAuditPolicy(c, 'allowed');
      markAuditProviderMeta(c, 'openai', 'gpt-4o');
      await recordObservedUsage(
        c,
        { promptTokens: 10, completionTokens: 5 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      return c.json({ ok: true });
    });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: 'api_request',
      workspace_id: null,
      key_id: null,
      provider: 'openai',
      model: 'gpt-4o',
      status_code: 200,
      outcome: 'success',
      usage_available: true,
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
      policy_decision: 'allowed',
    });
    expect(events[0].debug).toBeUndefined();
  });

  it('emits an auth/config failure outcome from marked context', async () => {
    const events: AuditEvent[] = [];
    const emitter = {
      emit: (event: AuditEvent) => events.push(event),
      flush: async () => {},
      close: async () => {},
      getMetrics: () => ({
        enqueued: 0,
        written: 0,
        droppedDebug: 0,
        droppedAudit: 0,
        serializationErrors: 0,
        queueDepth: 0,
      }),
    };
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/test', (c) => {
      markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
      return c.json({ error: 'invalid_api_key' }, 401);
    });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(401);
    expect(events[0]).toMatchObject({
      status_code: 401,
      outcome: 'auth_rejected',
      error_code: 'invalid_api_key',
    });
  });

  it('does not emit for non-/v1 routes', async () => {
    const events: AuditEvent[] = [];
    const emitter = {
      emit: (event: AuditEvent) => events.push(event),
      flush: async () => {},
      close: async () => {},
      getMetrics: () => ({
        enqueued: 0,
        written: 0,
        droppedDebug: 0,
        droppedAudit: 0,
        serializationErrors: 0,
        queueDepth: 0,
      }),
    };
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.get('/health', (c) => c.json({ ok: true }));
    await app.request('/health');
    expect(events).toHaveLength(0);
  });

  it('emits once when a stream ends and records stream usage', async () => {
    const events: AuditEvent[] = [];
    const emitter = {
      emit: (event: AuditEvent) => events.push(event),
      flush: async () => {},
      close: async () => {},
      getMetrics: () => ({
        enqueued: 0,
        written: 0,
        droppedDebug: 0,
        droppedAudit: 0,
        serializationErrors: 0,
        queueDepth: 0,
      }),
    };
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/stream', (c) => {
      markAuditProviderMeta(c, 'openai', 'gpt-4o');
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\n'
            )
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const res = await app.request('/v1/stream', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(0);
    const text = await res.text();
    expect(text).toContain('[DONE]');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      stream: true,
      outcome: 'success',
      usage_available: true,
      prompt_tokens: 2,
      completion_tokens: 3,
      total_tokens: 5,
    });
  });
});
```

- [ ] **Step 2: Run the failing middleware tests**

```bash
npx jest tests/unit/src/middlewares/audit/auditMiddleware.test.ts --runInBand
```

Expected: FAIL because the middleware does not exist.

- [ ] **Step 3: Implement the audit middleware**

Create `src/middlewares/audit/index.ts`:

```ts
import { Context } from 'hono';
import { createAuditState } from './context';
import { buildAuditEvent } from './eventBuilder';
import { AuditEmitter, createAuditEmitter } from './emitter';
import { markAuditFailure } from './context';
import { recordObservedUsage } from './usageAccounting';
import { tapSseUsage } from '../policyEnforcer/usage';

let defaultEmitter: AuditEmitter = createAuditEmitter();

export function setDefaultAuditEmitter(emitter: AuditEmitter): void {
  defaultEmitter = emitter;
}

export function getDefaultAuditEmitter(): AuditEmitter {
  return defaultEmitter;
}

function isEventStream(res: Response): boolean {
  return (res.headers.get('content-type') ?? '').includes('text/event-stream');
}

function emitOnce(
  c: Context,
  emitter: AuditEmitter,
  now: () => number
): void {
  const state = (c as any).get('auditContext') as ReturnType<typeof createAuditState> | undefined;
  if (!state || state.emitted) return;
  state.emitted = true;
  const completedAt = now();
  state.durationMs = state.durationMs ?? Math.max(0, completedAt - state.startedAt);
  emitter.emit(buildAuditEvent(state, now));
}

export function createAuditMiddleware(options: {
  emitter?: AuditEmitter;
  now?: () => number;
} = {}) {
  const emitter = options.emitter ?? defaultEmitter;
  const now = options.now ?? (() => Date.now());

  return async (c: Context, next: any) => {
    if (!new URL(c.req.url).pathname.startsWith('/v1/')) {
      return next();
    }
    const state = createAuditState(c, now);
    let thrown: unknown;
    try {
      await next();
    } catch (err) {
      thrown = err;
      const message =
        err && typeof err === 'object' && 'message' in err
          ? String((err as any).message)
          : 'request_failed';
      markAuditFailure(c, 'provider_error', state.errorCode ?? 'provider_error');
      state.statusCode = 500;
      if (state.debugEnabled) {
        state.debug = {
          ...(state.debug ?? {
            sampled: true,
            sample_rate: state.debugSampleRate,
            redaction_version: state.debugRedactionVersion,
            truncated: false,
          }),
          error_details: message,
        };
      }
      emitOnce(c, emitter, now);
      throw thrown;
    }

    if (!state.statusCode) {
      state.statusCode = c.res.status;
    }
    if (!state.outcome) {
      if (state.statusCode >= 200 && state.statusCode < 400) {
        state.outcome = 'success';
      } else if (state.statusCode === 401 || state.statusCode === 403) {
        state.outcome = 'auth_rejected';
      } else if (state.statusCode >= 500) {
        state.outcome = 'provider_error';
      } else {
        state.outcome = 'client_error';
      }
    }
    if (!state.errorCode && state.statusCode >= 400) {
      state.errorCode =
        state.outcome === 'auth_rejected'
          ? 'invalid_api_key'
          : state.outcome === 'policy_rejected'
            ? 'rate_limit_exceeded'
            : state.outcome === 'config_rejected'
              ? 'config_unavailable'
              : state.outcome === 'provider_error'
                ? 'provider_error'
                : 'request_invalid';
    }

    state.ttfbMs = state.ttfbMs ?? Math.max(0, now() - state.startedAt);

    const res = c.res;
    if (isEventStream(res) && res.body) {
      state.stream = true;
      const meta = (c as any).get('policyUsageMeta') as
        | { provider?: string; model?: string }
        | undefined;
      let usageDone = Promise.resolve();
      const tapped = tapSseUsage(
        res.body,
        (usage) => {
          usageDone = recordObservedUsage(c, usage, meta).catch(() => {});
        },
        () => {
          void usageDone.finally(() => emitOnce(c, emitter, now));
        }
      );
      c.res = new Response(tapped, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
      return;
    }

    emitOnce(c, emitter, now);
  };
}

export const auditMiddleware = createAuditMiddleware();
```

- [ ] **Step 4: Wire instrumentation and middleware registration**

In `src/index.ts`:

```ts
import { auditMiddleware } from './middlewares/audit';
```

Register before config resolution:

```ts
app.use('/v1/*', auditMiddleware);
app.use('/v1/*', configResolver);
app.use('/v1/*', enforcementGuard);
app.use('/v1/*', policyEnforcer);
```

In `src/middlewares/configResolver/index.ts`, add helper calls after the resolved workspace/key/settings are available:

```ts
import { getAuditContext, markAuditFailure } from '../audit/context';
```

After setting `policyContext`/`gatewaySettings`:

```ts
const audit = getAuditContext(c);
if (audit) {
  audit.workspaceId = workspaceId;
  audit.keyId = keyInfo?.keyId ?? null;
  audit.cacheStatus = 'DISABLED';
}
```

On explicit config failure returns, mark audit failure before `return c.json(...)`, for example:

```ts
markAuditFailure(c, 'auth_rejected', 'invalid_api_key');
return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
```

Use outcome/code pairs:

- missing API key? no config context → leave default outcome; if config header rejected: `config_rejected`, `config_header_not_supported`.
- invalid/expired/revoked key: `auth_rejected`, `invalid_api_key`.
- `config_unavailable`: `config_rejected`, `config_unavailable`.
- `no_routing_config` / `routing_config_not_found`: `config_rejected`, matching error code.
- outer catch: `config_rejected`, `config_resolution_failed`.

In `src/middlewares/policyEnforcer/index.ts`:

- call `markAuditPolicy(c, 'not_applicable')` when rules are empty/no store? default is already `not_applicable`;
- when passing rules: `markAuditPolicy(c, 'allowed')`;
- on token/cost/request rejection: set both policy and failure context before returning 429:
  ```ts
  markAuditPolicy(c, 'rejected', rule.ruleId);
  markAuditFailure(
    c,
    'policy_rejected',
    rejectionType === 'budget_exceeded'
      ? 'budget_exceeded'
      : 'rate_limit_exceeded'
  );
  ```
  where `rejectionType` is the existing `type` value passed to `buildLimitExceededResponse` (`rate_limit_exceeded` or `budget_exceeded`).

In `src/handlers/handlerUtils.ts`:

- at the start of `tryPost` after computing provider/model:

```ts
import { markAuditProviderMeta, markAuditResponseMeta } from '../middlewares/audit/context';
```

```ts
markAuditProviderMeta(c, providerOption.provider, overrideModel ?? bodyModel ?? null);
markAuditResponseMeta(c, {
  stream: requestContext.isStreaming,
});
```

- after `responseService.create` / final response, set cache/retry metadata:

```ts
markAuditResponseMeta(c, {
  retryCount: retryCount ?? 0,
  cacheStatus: cacheResponseObject.cacheStatus,
  statusCode: response.status,
});
```

- for streaming response, ensure audit middleware sees `stream: true` via the metadata above; audit middleware will tap the final stream once.

In `src/start-server.ts`, import `getDefaultAuditEmitter` and add bounded shutdown flush:

```ts
import { getDefaultAuditEmitter } from './middlewares/audit';

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  if ('closeIdleConnections' in server) {
    (server as any).closeIdleConnections();
  }
  await Promise.race([
    getDefaultAuditEmitter().flush(),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
```

Update `tests/unit/src/middlewares/configResolver/resolver.test.ts` to assert audit context workspace/key values when audit middleware is mounted; add a test for invalid API key audit failure.

- [ ] **Step 5: Run middleware/config/policy tests**

```bash
npx jest tests/unit/src/middlewares/audit/auditMiddleware.test.ts \
  tests/unit/src/middlewares/configResolver/resolver.test.ts \
  tests/unit/src/middlewares/policyEnforcer/policyEnforcer.test.ts \
  --runInBand
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/middlewares/audit/index.ts \
  src/index.ts \
  src/middlewares/configResolver/index.ts \
  src/middlewares/policyEnforcer/index.ts \
  src/handlers/handlerUtils.ts \
  tests/unit/src/middlewares/audit/auditMiddleware.test.ts \
  tests/unit/src/middlewares/configResolver/resolver.test.ts
git commit -m "feat(audit): emit terminal request events from middleware"
```

---

### Task 8: Add sampled debug capture integration

**Files:**
- Create: `src/middlewares/audit/debugCapture.ts`
- Create: `tests/unit/src/middlewares/audit/debugCapture.test.ts`
- Modify: `src/middlewares/configResolver/index.ts`
- Modify: `src/handlers/handlerUtils.ts`
- Modify: `src/handlers/responseHandlers.ts`
- Modify: `src/middlewares/audit/index.ts`

**Interfaces:**
- Consumes: `getAuditContext`, `shouldSampleDebug`, `redactHeaders`, `serializeDebugValue`, `AuditDebugPayload`.
- Produces:
  - `configureAuditDebug(c, settings: { debug_log?: boolean; debug_log_sample_rate?: number })`.
  - `captureAuditDebug(c, patch: DebugCapturePatch)`.
  - `captureAuditDebugError(c, err)`.
  - `captureAuditDebugStream(c, chunks: string)`.

- [ ] **Step 1: Write failing debug-capture tests**

Create `tests/unit/src/middlewares/audit/debugCapture.test.ts`:

```ts
import { Hono } from 'hono';
import {
  captureAuditDebug,
  configureAuditDebug,
} from '../../../../../src/middlewares/audit/debugCapture';
import { createAuditState, getAuditContext } from '../../../../../src/middlewares/audit/context';

describe('audit debug capture', () => {
  it('does nothing when debug_log is disabled', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: false });
      await next();
      expect(getAuditContext(c)?.debug).toBeUndefined();
      expect(getAuditContext(c)?.debugEnabled).toBe(false);
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { secret: 'x' } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });

  it('captures redacted bounded debug when enabled and sampled', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 1 });
      await next();
      const debug = getAuditContext(c)?.debug;
      expect(debug).toBeDefined();
      expect(debug?.sampled).toBe(true);
      expect(debug?.request_headers).toContain('[REDACTED]');
      expect(debug?.request_headers).not.toContain('Bearer secret');
      expect(debug?.request_body).toContain('[REDACTED]');
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, {
        request_headers: { authorization: 'Bearer secret', 'content-type': 'application/json' },
        request_body: { apiKey: 'sk-secret', model: 'gpt-4o' },
      });
      return c.text('ok');
    });
    expect(
      (await app.request('/v1/test', { headers: { authorization: 'Bearer secret' } })).status
    ).toBe(200);
  });

  it('does not capture when sampling rate is zero', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      createAuditState(c, () => 1000);
      configureAuditDebug(c, { debug_log: true, debug_log_sample_rate: 0 });
      await next();
      expect(getAuditContext(c)?.debug).toBeUndefined();
    });
    app.get('/v1/test', (c) => {
      captureAuditDebug(c, { request_body: { hi: 'there' } });
      return c.text('ok');
    });
    expect((await app.request('/v1/test')).status).toBe(200);
  });
});
```

- [ ] **Step 2: Run the failing debug-capture tests**

```bash
npx jest tests/unit/src/middlewares/audit/debugCapture.test.ts --runInBand
```

Expected: FAIL because the debug capture module does not exist.

- [ ] **Step 3: Implement debug capture helpers**

Create `src/middlewares/audit/debugCapture.ts`:

```ts
import { Context } from 'hono';
import { getAuditContext } from './context';
import { shouldSampleDebug } from './sampling';
import { redactHeaders, serializeDebugValue } from './redact';
import type { AuditDebugPayload } from './types';

export interface DebugCapturePatch {
  request_headers?: Record<string, string | undefined>;
  request_body?: unknown;
  transformed_request?: unknown;
  provider_request_headers?: Record<string, string | undefined>;
  provider_request_body?: unknown;
  provider_response_body?: unknown;
  mapped_response_body?: unknown;
  hook_results?: unknown;
  error_details?: unknown;
}

const MAX_DEBUG_BYTES = 256 * 1024;

export function configureAuditDebug(
  c: Context,
  settings: { debug_log?: boolean; debug_log_sample_rate?: number }
): void {
  const state = getAuditContext(c);
  if (!state) return;
  const enabled = Boolean(settings.debug_log);
  const rate =
    settings.debug_log_sample_rate === undefined
      ? enabled
        ? 1
        : 0
      : settings.debug_log_sample_rate;
  state.debugSampleRate = rate;
  state.debugEnabled = shouldSampleDebug(state.requestId, rate, enabled);
}

function ensureDebug(state: NonNullable<ReturnType<typeof getAuditContext>>): AuditDebugPayload {
  if (!state.debug) {
    state.debug = {
      sampled: true,
      sample_rate: state.debugSampleRate,
      redaction_version: state.debugRedactionVersion,
      truncated: false,
    };
  }
  return state.debug;
}

function setField(
  debug: AuditDebugPayload,
  key: keyof Omit<AuditDebugPayload, 'sampled' | 'sample_rate' | 'redaction_version' | 'truncated'>,
  value: unknown,
  headers = false
): void {
  if (value === undefined) return;
  const serialized = headers
    ? serializeDebugValue(redactHeaders(value as Record<string, string | undefined>), MAX_DEBUG_BYTES)
    : serializeDebugValue(value, MAX_DEBUG_BYTES);
  debug[key] = serialized.value;
  if (serialized.truncated) debug.truncated = true;
}

export function captureAuditDebug(c: Context, patch: DebugCapturePatch): void {
  const state = getAuditContext(c);
  if (!state?.debugEnabled) return;
  const debug = ensureDebug(state);
  setField(debug, 'request_headers', patch.request_headers, true);
  setField(debug, 'request_body', patch.request_body);
  setField(debug, 'transformed_request', patch.transformed_request);
  setField(debug, 'provider_request_headers', patch.provider_request_headers, true);
  setField(debug, 'provider_request_body', patch.provider_request_body);
  setField(debug, 'provider_response_body', patch.provider_response_body);
  setField(debug, 'mapped_response_body', patch.mapped_response_body);
  setField(debug, 'hook_results', patch.hook_results);
  setField(debug, 'error_details', patch.error_details);
}

export function captureAuditDebugError(c: Context, err: unknown): void {
  const state = getAuditContext(c);
  if (!state?.debugEnabled) return;
  const error =
    err && typeof err === 'object'
      ? {
          name: (err as any).name,
          message: (err as any).message,
          stack: (err as any).stack,
        }
      : { message: String(err) };
  captureAuditDebug(c, { error_details: error });
}

export function captureAuditDebugStream(c: Context, text: string): void {
  captureAuditDebug(c, { provider_response_body: { stream: text } });
}
```

- [ ] **Step 4: Wire debug settings from gateway config**

In `src/middlewares/configResolver/index.ts`, import `configureAuditDebug` and call after `gatewaySettings` is resolved:

```ts
configureAuditDebug(c, {
  debug_log: Boolean(gatewaySettings.debug_log),
  debug_log_sample_rate: gatewaySettings.debug_log_sample_rate,
});
```

Also set `c.set('debugLogSampleRate', gatewaySettings.debug_log_sample_rate)` for any existing consumers.

- [ ] **Step 5: Capture debug data from response paths**

In `src/handlers/handlerUtils.ts`:

- import `captureAuditDebug` / `captureAuditDebugError`;
- in `tryPost`, capture original request and transformed/request data after `requestContext`/`constructRequest` is available:

```ts
captureAuditDebug(c, {
  request_headers: requestHeaders,
  request_body: requestBody,
  transformed_request: requestContext.transformedRequestBody,
});
```

After `constructRequest`:

```ts
captureAuditDebug(c, {
  provider_request_headers: fetchOptions.headers as Record<string, string>,
  provider_request_body: requestContext.transformedRequestBody,
});
```

- in `recursiveAfterRequestHookHandler`, after `responseHandler`:

```ts
captureAuditDebug(c, {
  provider_response_body: originalResponseJson,
  mapped_response_body: mappedResponseJson,
});
```

- in `afterRequestHookHandler` in `src/handlers/responseHandlers.ts`, after `hooksResult` is computed, if debug is enabled call:

```ts
captureAuditDebug(c, { hook_results: hooksResult });
```

- catch errors in `tryPost` / audit middleware: call `captureAuditDebugError(c, err)` in the audit middleware catch block; `captureAuditDebugError` is a no-op when not debug-enabled.

- [ ] **Step 6: Capture bounded streaming debug content in audit middleware**

In `src/middlewares/audit/index.ts`, wrap the stream body with a tap that captures a bounded text prefix (up to 256 KB) when `state.debugEnabled`:

```ts
let streamDebug = '';
let streamDebugBytes = 0;
const tap = tapSseUsage(
  res.body,
  (usage) => {
    void recordObservedUsage(c, usage, meta).catch(() => {});
  },
  () => {
    if (state.debugEnabled) captureAuditDebugStream(c, streamDebug);
    emitOnce(c, emitter, now);
  }
);
const debugTap = new TransformStream<Uint8Array, Uint8Array>({
  transform(chunk, controller) {
    controller.enqueue(chunk);
    if (state.debugEnabled && streamDebugBytes < 256 * 1024) {
      const remaining = 256 * 1024 - streamDebugBytes;
      const piece = chunk.subarray(0, remaining);
      streamDebug += new TextDecoder().decode(piece);
      streamDebugBytes += piece.byteLength;
    }
  },
});
c.res = new Response(tap.pipeThrough(debugTap), {
  status: res.status,
  statusText: res.statusText,
  headers: res.headers,
});
```

Ensure the audit stream tap is the only stream body wrapper (do not add a second response clone).

- [ ] **Step 7: Run debug capture tests**

```bash
npx jest tests/unit/src/middlewares/audit/debugCapture.test.ts \
  tests/unit/src/middlewares/audit/auditMiddleware.test.ts \
  --runInBand
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/middlewares/audit/debugCapture.ts \
  tests/unit/src/middlewares/audit/debugCapture.test.ts \
  src/middlewares/configResolver/index.ts \
  src/handlers/handlerUtils.ts \
  src/handlers/responseHandlers.ts \
  src/middlewares/audit/index.ts
git commit -m "feat(audit): capture sampled redacted debug payloads"
```

---

### Task 9: Remove the UI log stream and refactor cache metadata

**Files:**
- Delete: `src/middlewares/log/index.ts`
- Delete: `src/handlers/services/logsService.ts`
- Delete: `tests/unit/src/handlers/services/logsService.test.ts`
- Delete/modify: `tests/unit/src/handlers/services/benchmark.ts` (remove logs imports/usage)
- Modify: `src/index.ts`
- Modify: `src/start-server.ts`
- Modify: `src/public/index.html`
- Modify: `src/handlers/handlerUtils.ts`
- Modify: `src/handlers/services/requestContext.ts`
- Modify: `src/middlewares/cache/index.ts`
- Modify: `tests/unit/src/handlers/services/requestContext.test.ts`
- Create: `tests/unit/src/middlewares/cache/cacheMetadata.test.ts`

**Interfaces:**
- Consumes: existing cache service `getFromCache`/`putInCache`; `tryPost` response metadata.
- Produces:
  - no `/log/stream`, `/public/logs`, UI logs page/EventSource, `logHandler`, `LogsService`, `LogObjectBuilder`, or `requestOptions` log storage;
  - `cacheWriteMeta` context populated for non-streaming cacheable responses;
  - `memoryCache` uses `cacheWriteMeta` instead of `requestOptions`.

- [ ] **Step 1: Add a failing cache-metadata test**

Create `tests/unit/src/middlewares/cache/cacheMetadata.test.ts`:

```ts
import { Hono } from 'hono';
import { memoryCache } from '../../../../../src/middlewares/cache';

describe('memoryCache metadata path', () => {
  it('uses cacheWriteMeta without requestOptions logging data', async () => {
    const app = new Hono();
    app.use('*', memoryCache());
    app.post('/v1/test', (c) => {
      (c as any).set('cacheWriteMeta', {
        requestParams: { model: 'm', messages: [] },
        transformedBody: { model: 'm', messages: [] },
        providerUrl: 'https://provider/v1/chat',
        cacheMode: 'simple',
        cacheMaxAge: 60000,
        responseJson: { choices: [{ message: { content: 'cached' } }] },
      });
      return c.json({ choices: [{ message: { content: 'fresh' } }] });
    });
    const res = await app.request('/v1/test', { method: 'POST' });
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toEqual({
      choices: [{ message: { content: 'fresh' } }],
    });
  });
});
```

- [ ] **Step 2: Run the failing cache test**

```bash
npx jest tests/unit/src/middlewares/cache/cacheMetadata.test.ts --runInBand
```

Expected: FAIL because `memoryCache` still expects `requestOptions`/the test metadata is ignored.

- [ ] **Step 3: Remove UI log code**

Delete `src/middlewares/log/index.ts` and `src/handlers/services/logsService.ts`. In `src/handlers/handlerUtils.ts`:

- remove `LogsService`/`LogObjectBuilder` imports;
- remove `const logsService = new LogsService(c);`;
- remove `const logObject = new LogObjectBuilder(...)` and every `logObject...log()` chain;
- remove `logObject` parameter from `recursiveAfterRequestHookHandler` and update all calls;
- remove log-only `addResponse`/`addCache`/`addHookSpanId` calls.

In `src/index.ts` remove `logHandler` import and `app.use(logHandler())`.

In `src/start-server.ts` remove:
- `import { streamSSE } from 'hono/streaming';`
- `app.get('/public/logs', serveIndex);`
- the entire `app.get('/log/stream', ...)` route;
- `adminAuthMiddleware` import if no longer referenced elsewhere in the file (keep `/public/auth` and `/public/auth/session` routes).

In `src/public/index.html` remove:
- the logs tab/navigation link;
- the `/public/logs` page branch;
- `logSource = new EventSource('/log/stream');` and its message/error handlers;
- `addLogEntry`, `showLogDetails`, and related DOM/CSS/JS.

- [ ] **Step 4: Refactor cache metadata**

In `src/middlewares/cache/index.ts`, remove the `requestOptions` block and read `cacheWriteMeta`:

```ts
export interface CacheWriteMeta {
  requestParams: any;
  transformedBody: any;
  providerUrl: string;
  cacheMode: string;
  cacheMaxAge?: number;
  responseJson: any;
}

export const memoryCache = () => {
  return async (c: Context, next: any) => {
    c.set('getFromCache', getFromCache);
    await next();
    const meta = c.get('cacheWriteMeta') as CacheWriteMeta | undefined;
    if (!meta || meta.cacheMode !== 'simple' || !meta.responseJson) return;
    await putInCache(
      null,
      null,
      meta.transformedBody,
      meta.responseJson,
      meta.providerUrl,
      '',
      null,
      new Date().getTime() + (meta.cacheMaxAge || 24 * 60 * 60 * 1000)
    );
  };
};
```

In `src/handlers/handlerUtils.ts`, after the final mapped response/responseJson is available in `tryPost`:

```ts
if (!requestContext.isStreaming) {
  c.set('cacheWriteMeta', {
    requestParams: requestContext.params,
    transformedBody: requestContext.transformedRequestBody,
    providerUrl: requestContext.providerOption.rubeusURL ?? requestContext.requestURL,
    cacheMode: requestContext.cacheConfig.mode,
    cacheMaxAge: requestContext.cacheConfig.maxAge,
    responseJson: mappedResponseJson,
  });
}
```

Add `mappedResponseJson` to `recursiveAfterRequestHookHandler` return (if not already done in Task 6). For cache-hit/early responses, do not set `cacheWriteMeta`.

In `src/handlers/services/requestContext.ts`, remove `requestOptions` getter and `appendRequestOptions` method; remove associated tests from `tests/unit/src/handlers/services/requestContext.test.ts`.

Update/delete `tests/unit/src/handlers/services/benchmark.ts` references to `LogsService`/`LogObjectBuilder` so compilation succeeds.

- [ ] **Step 5: Add tests for removed UI paths**

Add a Node test `tests/unit/src/publicUi.test.ts`:

```ts
import { readFileSync } from 'fs';
import { join } from 'path';

describe('public UI log stream removal', () => {
  it('does not reference /log/stream or /public/logs', () => {
    const html = readFileSync(join(process.cwd(), 'src/public/index.html'), 'utf8');
    expect(html).not.toContain('/log/stream');
    expect(html).not.toContain('/public/logs');
    expect(html).not.toContain('EventSource');
  });
});
```

Also verify manually with grep:

```bash
grep -R "/log/stream\|/public/logs\|logHandler\|LogsService\|LogObjectBuilder\|requestOptions" \
  src tests/unit --include='*.ts' --include='*.html'
```

Expected: no matches in active source/test code (except cache test names/comments if intentionally retained).

- [ ] **Step 6: Run affected tests and build**

```bash
npx jest tests/unit/src/middlewares/cache/cacheMetadata.test.ts \
  tests/unit/src/handlers/services/requestContext.test.ts \
  tests/unit/src/publicUi.test.ts \
  --runInBand
npm run build
```

Expected: PASS and build succeeds.

- [ ] **Step 7: Commit**

```bash
git add src/index.ts src/start-server.ts src/public/index.html \
  src/handlers/handlerUtils.ts src/handlers/services/requestContext.ts \
  src/middlewares/cache/index.ts src/middlewares/audit \
  tests/unit/src/middlewares/cache/cacheMetadata.test.ts \
  tests/unit/src/publicUi.test.ts \
  tests/unit/src/handlers/services/requestContext.test.ts \
  tests/unit/src/handlers/services/logsService.test.ts \
  tests/unit/src/handlers/services/benchmark.ts
git add -u src/middlewares/log src/handlers/services/logsService.ts
git commit -m "refactor(audit): remove UI log stream and response log cloning"
```

---

### Task 10: Add debug sample rate controls to control-plane UI

**Files:**
- Modify: `control-plane/packages/ui/src/pages/GatewaySettingsPage.tsx`
- Modify: `control-plane/packages/ui/src/pages/OrgGatewayDefaultsPage.tsx`
- Modify: `control-plane/packages/ui/tests/orgGatewayDefaults.test.tsx`
- Modify: `control-plane/packages/ui/tests/pages.test.tsx`

**Interfaces:**
- Consumes: `GatewaySettings.debug_log_sample_rate` from Task 1.
- Produces: workspace/org UI fields that validate and submit values in `0..1`; inherited/effective display includes sample rate.

- [ ] **Step 1: Add failing UI tests**

Update `control-plane/packages/ui/tests/orgGatewayDefaults.test.tsx`:

```ts
const orgContext = {
  defaults: {
    debug_log: true,
    debug_log_sample_rate: 0.25,
    request_timeout_ms: 5000,
  },
  workspaceCount: 2,
  overrideCount: 1,
};
```

Add input interaction:

```ts
const sampleInput = (await screen.findByLabelText(
  'Debug log sample rate'
)) as HTMLInputElement;
await waitFor(() => expect(sampleInput.value).toBe('0.25'));
fireEvent.change(sampleInput, { target: { value: '0.5' } });
```

Expected PUT payload includes `debug_log_sample_rate: 0.5`.

Update `control-plane/packages/ui/tests/pages.test.tsx` context to include `debug_log_sample_rate: 0.2`, and add a workspace override interaction:

```ts
const wsSample = screen.getByLabelText('Workspace debug log sample rate');
fireEvent.change(wsSample, { target: { value: '0.3' } });
```

Expected workspace PUT payload includes `debug_log_sample_rate: 0.3`.

- [ ] **Step 2: Run failing UI tests**

```bash
npm test -w @gateway/ui -- tests/orgGatewayDefaults.test.tsx tests/pages.test.tsx
```

Expected: FAIL because the inputs do not exist.

- [ ] **Step 3: Implement UI inputs**

In `OrgGatewayDefaultsPage.tsx`:

```tsx
const [debugLogSampleRate, setDebugLogSampleRate] = useState('');

useEffect(() => {
  if (!data) return;
  const defaults = data.defaults ?? {};
  setDebugLog(Boolean(defaults.debug_log));
  setDebugLogSampleRate(
    defaults.debug_log_sample_rate !== undefined
      ? String(defaults.debug_log_sample_rate)
      : ''
  );
}, [data]);
```

Add validation before save:

```ts
function parseSampleRate(value: string): { value?: number; error?: string } {
  if (value.trim() === '') return {};
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return { error: 'Debug log sample rate must be between 0 and 1' };
  }
  return { value: parsed };
}
```

Include in payload:

```ts
const sample = parseSampleRate(debugLogSampleRate);
if (sample.error) {
  setActionError(sample.error);
  return;
}
const payload: GatewaySettings = {
  gateway_lockout: lockout,
  debug_log: debugLog,
  ...(sample.value !== undefined
    ? { debug_log_sample_rate: sample.value }
    : {}),
  ...(timeout.value !== undefined
    ? { request_timeout_ms: timeout.value }
    : {}),
  ...(cache.value !== undefined ? { cache_ttl_ms: cache.value } : {}),
};
```

Add field:

```tsx
<Field label="Debug log sample rate">
  <Input
    type="number"
    min="0"
    max="1"
    step="0.01"
    value={debugLogSampleRate}
    onChange={(e) => setDebugLogSampleRate(e.target.value)}
    placeholder="0–1"
  />
</Field>
```

In `GatewaySettingsPage.tsx`:

- add `wsDebugSampleRate` state and `wsDebugSampleOverride` boolean;
- initialize from `workspace.debug_log_sample_rate`;
- validate with `parseSampleRate` and include `debug_log_sample_rate` in payload when overridden;
- show effective/default values (`effective.debug_log_sample_rate`, `defaultValue('debug_log_sample_rate')`);
- add a "Debug log sample rate override" checkbox/input with label `Workspace debug log sample rate`.

Example component additions:

```tsx
const [wsDebugSampleOverride, setWsDebugSampleOverride] = useState(false);
const [wsDebugSampleRate, setWsDebugSampleRate] = useState('');
// useEffect:
const hasSample = workspace.debug_log_sample_rate !== undefined;
setWsDebugSampleOverride(hasSample);
setWsDebugSampleRate(hasSample ? String(workspace.debug_log_sample_rate) : '');
```

- [ ] **Step 4: Run UI tests**

```bash
npm test -w @gateway/ui -- tests/orgGatewayDefaults.test.tsx tests/pages.test.tsx
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/ui/src/pages/GatewaySettingsPage.tsx \
  control-plane/packages/ui/src/pages/OrgGatewayDefaultsPage.tsx \
  control-plane/packages/ui/tests/orgGatewayDefaults.test.tsx \
  control-plane/packages/ui/tests/pages.test.tsx
git commit -m "feat(ui): add debug log sample rate controls"
```

---

### Task 11: Add logging Compose profile (Vector + Kafka + ClickHouse)

**Files:**
- Create: `docker/logging/vector/vector.yaml`
- Create: `docker/logging/clickhouse/init.sql`
- Create: `docker/logging/kafka/create-topics.sh`
- Modify: `docker-compose.control-plane.yml`
- Create: `docker/scripts/test-logging-pipeline.sh`

**Interfaces:**
- Consumes: NDJSON canonical events from data-plane stdout; no data-plane environment changes.
- Produces:
  - Vector Docker logs source → audit/debug Kafka topics.
  - Kafka topics `gateway.api.audit` / `gateway.api.debug`.
  - ClickHouse databases `gateway_audit` / `gateway_debug` and tables/views.
  - optional Compose `logging` profile.

- [ ] **Step 1: Add Vector config**

Create `docker/logging/vector/vector.yaml`:

```yaml
data_dir: /var/lib/vector

sources:
  data_plane_logs:
    type: docker_logs
    include_labels:
      com.docker.compose.service: data-plane

transforms:
  parse_event:
    type: remap
    inputs: [data_plane_logs]
    source: |
      parsed, err = parse_json(.message)
      if err != null { abort }
      if !is_object(parsed) { abort }
      . = parsed

  audit_events:
    type: filter
    inputs: [parse_event]
    condition: '.event_type == "api_request"'

  audit_projection:
    type: remap
    inputs: [audit_events]
    source: |
      del(.debug)

  debug_events:
    type: filter
    inputs: [parse_event]
    condition: '.event_type == "api_request" && exists(.debug)'

  debug_projection:
    type: remap
    inputs: [debug_events]
    source: |
      .request_headers = .debug.request_headers ?? null
      .request_body = .debug.request_body ?? null
      .transformed_request = .debug.transformed_request ?? null
      .provider_request_headers = .debug.provider_request_headers ?? null
      .provider_request_body = .debug.provider_request_body ?? null
      .provider_response_body = .debug.provider_response_body ?? null
      .mapped_response_body = .debug.mapped_response_body ?? null
      .hook_results = .debug.hook_results ?? null
      .error_details = .debug.error_details ?? null
      .truncated = .debug.truncated ?? false
      del(.debug)

sinks:
  audit_kafka:
    type: kafka
    inputs: [audit_projection]
    bootstrap_servers: kafka:9092
    topic: gateway.api.audit
    encoding:
      codec: json
    healthcheck:
      enabled: true

  debug_kafka:
    type: kafka
    inputs: [debug_projection]
    bootstrap_servers: kafka:9092
    topic: gateway.api.debug
    encoding:
      codec: json
```

- [ ] **Step 2: Add Kafka topic init script**

Create `docker/logging/kafka/create-topics.sh`:

```bash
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
```

- [ ] **Step 3: Add ClickHouse schema initialization SQL**

Create `docker/logging/clickhouse/init.sql`:

```sql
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
  stream UInt8,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available UInt8,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Decimal(18, 8),
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String,
  ingested_at DateTime64(3) DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (workspace_id, occurred_at, event_id)
TTL occurred_at + INTERVAL 180 DAY;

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
  stream UInt8,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available UInt8,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Decimal(18, 8),
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String
)
ENGINE = Kafka
SETTINGS kafka_broker_list = 'kafka:9092',
         kafka_topic_list = 'gateway.api.audit',
         kafka_group_name = 'clickhouse-audit',
         kafka_format = 'JSONEachRow',
         kafka_num_consumers = 1,
         date_time_input_format = 'best_effort',
         kafka_handle_error_mode = 'stream';

CREATE MATERIALIZED VIEW IF NOT EXISTS gateway_audit.api_requests_mv
TO gateway_audit.api_requests AS
SELECT schema_version, event_id, event_type, occurred_at, request_id, trace_id,
       workspace_id, key_id, method, endpoint, provider, model, status_code,
       outcome, stream, duration_ms, ttfb_ms, retry_count, cache_status,
       usage_available, prompt_tokens, completion_tokens, total_tokens,
       cost_usd, policy_decision, policy_rule_id, error_code, instance_id
FROM gateway_audit.kafka_api_requests;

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
  stream UInt8,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available UInt8,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Decimal(18, 8),
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String,
  request_headers Nullable(String),
  request_body Nullable(String),
  transformed_request Nullable(String),
  provider_request_headers Nullable(String),
  provider_request_body Nullable(String),
  provider_response_body Nullable(String),
  mapped_response_body Nullable(String),
  hook_results Nullable(String),
  error_details Nullable(String),
  truncated UInt8,
  ingested_at DateTime64(3) DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toDate(occurred_at)
ORDER BY (workspace_id, occurred_at, request_id, event_id)
TTL occurred_at + INTERVAL 7 DAY;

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
  stream UInt8,
  duration_ms UInt32,
  ttfb_ms Nullable(UInt32),
  retry_count UInt8,
  cache_status LowCardinality(String),
  usage_available UInt8,
  prompt_tokens UInt32,
  completion_tokens UInt32,
  total_tokens UInt32,
  cost_usd Decimal(18, 8),
  policy_decision LowCardinality(String),
  policy_rule_id Nullable(String),
  error_code Nullable(String),
  instance_id String,
  request_headers Nullable(String),
  request_body Nullable(String),
  transformed_request Nullable(String),
  provider_request_headers Nullable(String),
  provider_request_body Nullable(String),
  provider_response_body Nullable(String),
  mapped_response_body Nullable(String),
  hook_results Nullable(String),
  error_details Nullable(String),
  truncated UInt8
)
ENGINE = Kafka
SETTINGS kafka_broker_list = 'kafka:9092',
         kafka_topic_list = 'gateway.api.debug',
         kafka_group_name = 'clickhouse-debug',
         kafka_format = 'JSONEachRow',
         kafka_num_consumers = 1,
         date_time_input_format = 'best_effort',
         kafka_handle_error_mode = 'stream';

CREATE MATERIALIZED VIEW IF NOT EXISTS gateway_debug.api_requests_mv
TO gateway_debug.api_requests AS
SELECT schema_version, event_id, event_type, occurred_at, request_id, trace_id,
       workspace_id, key_id, method, endpoint, provider, model, status_code,
       outcome, stream, duration_ms, ttfb_ms, retry_count, cache_status,
       usage_available, prompt_tokens, completion_tokens, total_tokens,
       cost_usd, policy_decision, policy_rule_id, error_code, instance_id,
       request_headers, request_body, transformed_request,
       provider_request_headers, provider_request_body,
       provider_response_body, mapped_response_body, hook_results,
       error_details, truncated
FROM gateway_debug.kafka_api_requests;
```

- [ ] **Step 4: Add logging services to Compose under profile `logging`**

In `docker-compose.control-plane.yml`, append services:

```yaml
  kafka:
    image: apache/kafka:3.9.0
    profiles: ['logging']
    environment:
      KAFKA_NODE_ID: 1
      KAFKA_PROCESS_ROLES: broker,controller
      KAFKA_LISTENERS: PLAINTEXT://:9092,CONTROLLER://:9093
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://kafka:9092
      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
      KAFKA_CONTROLLER_QUORUM_VOTERS: 1@kafka:9093
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1
      KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0
      KAFKA_AUTO_CREATE_TOPICS_ENABLE: 'false'
    healthcheck:
      test: ['CMD-SHELL', '/opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9092 >/dev/null 2>&1']
      interval: 5s
      timeout: 5s
      retries: 20

  kafka-init:
    image: apache/kafka:3.9.0
    profiles: ['logging']
    depends_on:
      kafka:
        condition: service_healthy
    volumes:
      - ./docker/logging/kafka/create-topics.sh:/create-topics.sh:ro
    command: ['/bin/sh', '/create-topics.sh']

  clickhouse:
    image: clickhouse/clickhouse-server:24.8-alpine
    profiles: ['logging']
    environment:
      CLICKHOUSE_DB: default
      CLICKHOUSE_USER: default
      CLICKHOUSE_PASSWORD: ''
    volumes:
      - ./docker/logging/clickhouse/init.sql:/docker-entrypoint-initdb.d/init.sql:ro
      - clickhouse-data:/var/lib/clickhouse
    healthcheck:
      test: ['CMD-SHELL', 'clickhouse-client --query "SELECT 1" >/dev/null 2>&1']
      interval: 5s
      timeout: 5s
      retries: 20

  vector:
    image: timberio/vector:0.39.0-alpine
    profiles: ['logging']
    depends_on:
      kafka:
        condition: service_healthy
    volumes:
      - ./docker/logging/vector/vector.yaml:/etc/vector/vector.yaml:ro
      - /var/run/docker.sock:/var/run/docker.sock:ro
    command: ['--config', '/etc/vector/vector.yaml']
```

Add `clickhouse-data:` under `volumes:` at the bottom.

- [ ] **Step 5: Add smoke test script**

Create `docker/scripts/test-logging-pipeline.sh`:

```bash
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
```

Run `chmod +x docker/logging/kafka/create-topics.sh docker/scripts/test-logging-pipeline.sh`.

- [ ] **Step 6: Validate Compose/YAML and schema SQL syntax as far as local tools allow**

```bash
docker compose --env-file docker.env -f docker-compose.control-plane.yml --profile logging config >/dev/null
git diff --check
```

Expected: Compose config succeeds; SQL files are mounted and validated during the smoke test once Docker images are available.

- [ ] **Step 7: Commit**

```bash
git add docker/logging docker/scripts/test-logging-pipeline.sh docker-compose.control-plane.yml
git commit -m "feat(logging): add Kafka ClickHouse and Vector compose profile"
```

---

### Task 12: Add end-to-end audit integration tests and final verification

**Files:**
- Create: `tests/unit/src/middlewares/audit/auditPipeline.test.ts`
- Modify: `README`/spec docs only if necessary (no app docs required)
- Modify: `tests/unit/src/middlewares/policyEnforcer/policyEnforcer.test.ts` (ensure SSE usage is covered via audit middleware)

**Interfaces:**
- Consumes: all previous tasks.
- Produces: end-to-end middleware test proving audit metadata/debug/sampling/policy usage; final verification evidence.

- [ ] **Step 1: Write end-to-end audit pipeline test**

Create `tests/unit/src/middlewares/audit/auditPipeline.test.ts`:

```ts
import { Hono } from 'hono';
import { createAuditMiddleware } from '../../../../../src/middlewares/audit';
import {
  captureAuditDebug,
  configureAuditDebug,
} from '../../../../../src/middlewares/audit/debugCapture';
import { recordObservedUsage } from '../../../../../src/middlewares/audit/usageAccounting';
import type { AuditEvent } from '../../../../../src/middlewares/audit/types';

function makeEmitter() {
  const events: AuditEvent[] = [];
  return {
    events,
    emitter: {
      emit: (event: AuditEvent) => events.push(event),
      flush: async () => {},
      close: async () => {},
      getMetrics: () => ({
        enqueued: events.length,
        written: events.length,
        droppedDebug: 0,
        droppedAudit: 0,
        serializationErrors: 0,
        queueDepth: 0,
      }),
    },
  };
}

describe('audit pipeline integration', () => {
  it('emits audit-only by default and emits redacted debug when enabled', async () => {
    const { events, emitter } = makeEmitter();
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/chat/completions', async (c) => {
      (c as any).set('policyContext', { workspaceId: 'ws-1', prices: [] });
      const state = c.get('auditContext') as any;
      state.workspaceId = 'ws-1';
      state.keyId = 'key-1';
      configureAuditDebug(c, {
        debug_log: true,
        debug_log_sample_rate: 1,
      });
      captureAuditDebug(c, {
        request_headers: { authorization: 'Bearer secret' },
        request_body: { model: 'gpt-4o', messages: [] },
        provider_response_body: { choices: [] },
      });
      await recordObservedUsage(
        c,
        { promptTokens: 4, completionTokens: 6 },
        { provider: 'openai', model: 'gpt-4o' }
      );
      return c.json({ choices: [{ message: { content: 'hello' } }] });
    });

    const res = await app.request('/v1/chat/completions', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0].debug).toBeDefined();
    expect(events[0]).toMatchObject({
      outcome: 'success',
      usage_available: true,
      total_tokens: 10,
      workspace_id: 'ws-1',
      key_id: 'key-1',
    });
  });

  it('emits audit-only when debug sampling is zero', async () => {
    const { events, emitter } = makeEmitter();
    const app = new Hono();
    app.use('/v1/*', createAuditMiddleware({ emitter }));
    app.post('/v1/chat/completions', (c) => {
      const state = c.get('auditContext') as any;
      state.workspaceId = 'ws-1';
      configureAuditDebug(c, {
        debug_log: true,
        debug_log_sample_rate: 0,
      });
      return c.json({ ok: true });
    });

    await app.request('/v1/chat/completions', { method: 'POST' });
    expect(events).toHaveLength(1);
    expect(events[0].debug).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run audit, policy, config, and schema tests**

```bash
npx jest \
  tests/unit/src/middlewares/audit \
  tests/unit/src/middlewares/policyEnforcer \
  tests/unit/src/middlewares/configResolver \
  tests/unit/src/middlewares/cache \
  tests/unit/src/handlers/services/requestContext.test.ts \
  tests/unit/src/publicUi.test.ts \
  control-plane/packages/schema/tests/policies.test.ts \
  --runInBand
```

Expected: PASS. Fix any remaining references to removed `logsService`/`requestOptions` paths.

- [ ] **Step 3: Run control-plane UI tests**

```bash
npm test -w @gateway/ui
```

Expected: PASS.

- [ ] **Step 4: Run build and format checks**

```bash
npm run build
npm run build:ui
npm run format:check
```

Expected: PASS. If Prettier flags new files, run `npm run format` on the changed files only, then re-run `npm run format:check`.

- [ ] **Step 5: Verify no old UI log paths remain**

```bash
grep -R "/log/stream\|/public/logs\|logHandler\|LogsService\|LogObjectBuilder" \
  src tests/unit --include='*.ts' --include='*.html' || true
```

Expected: no matches in active source; only intentionally historical docs/specs may mention them.

- [ ] **Step 6: Commit final cleanup**

```bash
git add tests/unit/src/middlewares/audit/auditPipeline.test.ts \
  tests/unit/src/middlewares/policyEnforcer/policyEnforcer.test.ts \
  src control-plane docker tests
git commit -m "test(audit): verify end-to-end audit and debug event pipeline"
```

---

## Spec coverage self-check

- **Unified pipeline / audit vs debug routing:** Task 2, 4, 7, 8, 11.
- **Audit metadata-only event + fields:** Tasks 2, 5, 7.
- **Debug opt-in + sampling + redaction + bounds:** Tasks 1, 3, 8, 10.
- **Request lifecycle, errors, streaming completion, one event:** Tasks 5, 6, 7, 8, 12.
- **No response cloning / shared usage/cost:** Task 6, 7, 8.
- **Remove UI log stream, `/public/logs`, UI logs page:** Task 9.
- **Gateway settings schema/UI:** Tasks 1, 10.
- **Vector → Kafka → ClickHouse topics/tables/TTL:** Task 11.
- **Backpressure/emitter/shutdown:** Task 4; emitter close/flush tests.
- **Tests/build/format/verification:** Tasks 12 and per-task tests.
