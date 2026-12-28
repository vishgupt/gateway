# Control-Plane-Only Data-Plane Config Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the control plane the only source of data-plane routing/provider/credential/guardrail configuration, require `x-portkey-api-key`, and remove/ignore the standalone header configuration contract across all `/v1/*` endpoints.

**Architecture:** Startup validates control-service/manifest configuration; `configResolver` requires the API key and rejects missing/invalid config; `RequestContext` reads host/timeout/strict-compliance/cache/retry/forward-headers only from the resolved target bundle; standalone header parsing and provider header reconstruction are removed; tests use resolved-config fixtures or the control-plane stack.

**Tech Stack:** TypeScript/Hono/Node 20, Zod control-plane schema, Jest, React/Vitest control-plane UI, Docker Compose control plane.

**Spec:** `docs/superpowers/specs/2026-12-27-control-plane-only-config-design.md`

## Global Constraints

- Data plane requires `CONFIG_SERVICE_URL` and valid `MANIFEST_PUBLIC_KEYS` at startup; fail fast if missing/invalid.
- `x-portkey-api-key` is the only data-plane auth header; missing → `401 missing_api_key`; invalid → `401 invalid_api_key`; config unavailable → `503 config_unavailable`.
- Allowed client headers: `x-portkey-api-key`, `x-portkey-metadata`, `x-portkey-trace-id`, `x-request-id`, `content-type`, and actual header values named by control-plane `forwardHeaders` allowlist.
- Removed headers are ignored silently, including `x-portkey-config`, `x-portkey-provider`, `x-portkey-forward-headers`, `x-portkey-custom-host`, `x-portkey-request-timeout`, `x-portkey-strict-open-ai-compliance`, `x-portkey-cache-force-refresh`, default guardrail headers, provider-specific `x-portkey-*` headers, `authorization`, `x-api-key`, `x-trace-id`, `traceparent`.
- `x-portkey-metadata` remains per-request runtime metadata for conditional routing and hooks/guardrails.
- Forward header names come from control-plane target `forwardHeaders`; reject sensitive/connection headers in config (authorization, proxy-authorization, cookie, set-cookie, x-api-key, x-portkey-*, connection, keep-alive, transfer-encoding, upgrade, content-length).
- All `/v1/*` endpoints use control-plane-only resolution, including `/v1/models`, proxy, realtime, files/batches/fine-tunes.
- Provider credentials/config come from control-plane provider/routing deployment bundles; no client provider keys.
- Commit after each task; do not push unless asked.

---

### Task 1: Validate moved configuration fields in control-plane routing config

**Files:**
- Create: `control-plane/packages/schema/src/routingConfigValidation.ts`
- Modify: `control-plane/packages/schema/src/compilers.ts`
- Modify: `control-plane/packages/schema/src/index.ts`
- Create: `control-plane/packages/schema/tests/routingConfigValidation.test.ts`

**Interfaces:**
- Consumes: raw routing config before/after `convertKeysToCamelCase`.
- Produces:
  - `validateRoutingConfig(config: Record<string, any>): void` throws `Error('invalid_routing_config:<reason>')` on invalid fields;
  - `compileRoutingConfig` validates the camel-cased compiled config before returning.

- [ ] **Step 1: Write failing validation tests**

Create `control-plane/packages/schema/tests/routingConfigValidation.test.ts`:

```ts
import { compileRoutingConfig } from '../src/compilers';
import { validateRoutingConfig } from '../src/routingConfigValidation';

const providerLookup = async () => null;

async function compile(config: Record<string, any>) {
  return compileRoutingConfig({ config, providerLookup });
}

describe('routing config validation', () => {
  it('accepts moved control-plane fields', async () => {
    await expect(
      compile({
        provider: 'openai',
        api_key: 'sk-test',
        custom_host: 'https://api.example.com',
        forward_headers: ['x-tenant-id', 'x-request-id'],
        request_timeout: 30000,
        strict_open_ai_compliance: true,
        cache: { mode: 'simple', max_age: 60000 },
        retry: { attempts: 2, on_status_codes: [429, 500] },
      })
    ).resolves.toBeDefined();
  });

  it('rejects sensitive or connection forward headers', () => {
    for (const header of [
      'authorization',
      'proxy-authorization',
      'cookie',
      'set-cookie',
      'x-api-key',
      'x-portkey-api-key',
      'connection',
      'keep-alive',
      'transfer-encoding',
      'upgrade',
      'content-length',
    ]) {
      expect(() =>
        validateRoutingConfig({ forwardHeaders: [header] })
      ).toThrow(/invalid_routing_config/);
    }
  });

  it('normalizes and validates forwardHeaders arrays', () => {
    expect(() =>
      validateRoutingConfig({ forwardHeaders: ['X-Tenant-ID'] })
    ).not.toThrow();
    expect(() =>
      validateRoutingConfig({ forwardHeaders: ['x-tenant-id', ''] })
    ).toThrow(/invalid_routing_config/);
    expect(() =>
      validateRoutingConfig({ forwardHeaders: 'x-tenant-id' })
    ).toThrow(/invalid_routing_config/);
  });

  it('rejects unsafe custom hosts', () => {
    for (const host of [
      'file:///etc/passwd',
      'http://localhost:8080',
      'http://127.0.0.1:8080',
      'http://169.254.169.254',
      'http://user:pass@example.com',
      'ftp://example.com',
    ]) {
      expect(() => validateRoutingConfig({ customHost: host })).toThrow(
        /invalid_routing_config/
      );
    }
    expect(() =>
      validateRoutingConfig({ customHost: 'https://api.example.com' })
    ).not.toThrow();
  });

  it('validates timeout, strict compliance, cache, and retry', () => {
    expect(() => validateRoutingConfig({ requestTimeout: 0 })).toThrow(
      /invalid_routing_config/
    );
    expect(() =>
      validateRoutingConfig({ strictOpenAiCompliance: 'yes' })
    ).toThrow(/invalid_routing_config/);
    expect(() =>
      validateRoutingConfig({ cache: { mode: 'semantic', maxAge: 1000 } })
    ).not.toThrow();
    expect(() =>
      validateRoutingConfig({ cache: { mode: 'bogus' } })
    ).toThrow(/invalid_routing_config/);
    expect(() =>
      validateRoutingConfig({ retry: { attempts: -1 } })
    ).toThrow(/invalid_routing_config/);
  });

  it('validates nested target groups', () => {
    expect(() =>
      validateRoutingConfig({
        strategy: { mode: 'fallback' },
        targets: [
          { provider: 'openai' },
          { targets: [{ customHost: 'http://127.0.0.1' }] },
        ],
      })
    ).toThrow(/invalid_routing_config/);
  });
});
```

- [ ] **Step 2: Run failing test**

```bash
npx jest control-plane/packages/schema/tests/routingConfigValidation.test.ts --runInBand
```

Expected: FAIL because validation module does not exist.

- [ ] **Step 3: Implement validation**

Create `control-plane/packages/schema/src/routingConfigValidation.ts`:

```ts
const FORBIDDEN_FORWARD_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'content-length',
]);

function fail(reason: string): never {
  throw new Error(`invalid_routing_config:${reason}`);
}

function isSafeCustomHost(value: string): boolean {
  try {
    if (typeof value !== 'string' || !value.trim()) return false;
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local')) return false;
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host === 'metadata' ||
      host === 'metadata.azure.com' ||
      host === 'instance-data'
    ) {
      return false;
    }
    if (
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
      host === '::1' ||
      host === '::' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80')
    ) {
      return false;
    }
    if (url.port) {
      const port = Number(url.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function validateForwardHeaders(value: unknown): void {
  if (!Array.isArray(value)) fail('forwardHeaders_must_be_array');
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      fail('invalid_forward_header');
    }
    const normalized = item.trim().toLowerCase();
    if (
      FORBIDDEN_FORWARD_HEADERS.has(normalized) ||
      normalized.startsWith('x-portkey-')
    ) {
      fail(`forbidden_forward_header:${normalized}`);
    }
  }
}

function validateNode(node: Record<string, any>): void {
  if (Array.isArray(node)) {
    node.forEach((item) => {
      if (item && typeof item === 'object') validateNode(item);
    });
    return;
  }
  if (!node || typeof node !== 'object') return;

  if (node.forwardHeaders !== undefined) {
    validateForwardHeaders(node.forwardHeaders);
  }
  if (node.customHost !== undefined) {
    if (
      typeof node.customHost !== 'string' ||
      !isSafeCustomHost(node.customHost)
    ) {
      fail('invalid_custom_host');
    }
  }
  if (node.requestTimeout !== undefined) {
    if (
      typeof node.requestTimeout !== 'number' ||
      !Number.isFinite(node.requestTimeout) ||
      node.requestTimeout <= 0
    ) {
      fail('invalid_request_timeout');
    }
  }
  if (
    node.strictOpenAiCompliance !== undefined &&
    typeof node.strictOpenAiCompliance !== 'boolean'
  ) {
    fail('invalid_strict_open_ai_compliance');
  }
  if (node.strict_open_ai_compliance !== undefined) {
    if (typeof node.strict_open_ai_compliance !== 'boolean') {
      fail('invalid_strict_open_ai_compliance');
    }
  }
  if (node.cache !== undefined) {
    if (
      typeof node.cache === 'object' &&
      node.cache !== null &&
      !['simple', 'semantic'].includes(String(node.cache.mode))
    ) {
      fail('invalid_cache_mode');
    }
    if (typeof node.cache === 'string') {
      if (!['simple', 'semantic'].includes(node.cache)) {
        fail('invalid_cache_mode');
      }
    }
  }
  if (node.retry !== undefined) {
    if (!node.retry || typeof node.retry !== 'object') {
      fail('invalid_retry');
    }
    if (
      typeof node.retry.attempts !== 'number' ||
      node.retry.attempts < 0 ||
      !Number.isInteger(node.retry.attempts)
    ) {
      fail('invalid_retry_attempts');
    }
  }
  if (Array.isArray(node.targets)) {
    node.targets.forEach((target: any) => validateNode(target));
  }
}

export function validateRoutingConfig(config: Record<string, any>): void {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    fail('config_must_be_object');
  }
  validateNode(config);
}
```

In `control-plane/packages/schema/src/index.ts` export:

```ts
export * from './routingConfigValidation';
```

In `control-plane/packages/schema/src/compilers.ts`:

```ts
import { validateRoutingConfig } from './routingConfigValidation';

export async function compileRoutingConfig(input: {
  config: Record<string, any>;
  providerLookup: ProviderLookup;
}): Promise<RoutingConfigBundleEntry> {
  const resolved = await resolveProviderSlugs(
    input.config,
    input.providerLookup
  );
  const config = convertKeysToCamelCase(resolved, CONFIG_KEYS_TO_PRESERVE);
  validateRoutingConfig(config);
  return { config };
}
```

Keep snake_case checks in `validateNode` for direct unit calls and camelCase checks for compiled config.

- [ ] **Step 4: Run schema tests**

```bash
npx jest control-plane/packages/schema/tests/routingConfigValidation.test.ts \
  control-plane/packages/schema/tests/compilers.test.ts \
  --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/schema/src/routingConfigValidation.ts \
  control-plane/packages/schema/src/compilers.ts \
  control-plane/packages/schema/src/index.ts \
  control-plane/packages/schema/tests/routingConfigValidation.test.ts
git commit -m "feat(schema): validate control-plane routing config fields"
```

---

### Task 2: Enforce control-plane-only runtime, auth, startup, and header contract

**Files:**
- Modify: `src/middlewares/configResolver/index.ts`
- Modify: `src/middlewares/requestValidator/index.ts`
- Delete/modify: `src/middlewares/requestValidator/schema/config.ts` (remove standalone schema path if unused)
- Modify: `src/start-server.ts`
- Modify: `src/handlers/modelsHandler.ts`
- Modify: `src/index.ts` (route order and middleware)
- Modify: `src/middlewares/audit/context.ts` (trace header fallback removal)
- Create/modify: `tests/unit/src/middlewares/configResolver/resolver.test.ts`
- Create: `tests/unit/src/middlewares/requestValidator.test.ts`
- Modify: `tests/unit/src/middlewares/audit/auditMiddleware.test.ts` if app model test needs env/config fixture

**Interfaces:**
- Consumes: `CONFIG_SERVICE_URL`, `MANIFEST_PUBLIC_KEYS`, `loadPublicKeys`, `configResolver`, `requestValidator`.
- Produces:
  - `configResolver` failures: missing config service `503 config_unavailable`, missing key `401 missing_api_key`, invalid key `401 invalid_api_key`;
  - ignored legacy headers, no standalone config fallback;
  - `start-server` fail-fast validation;
  - control-plane auth for `/v1/models`;
  - trace ID only `x-portkey-trace-id` (plus audit `x-request-id`).

- [ ] **Step 1: Write failing resolver/auth tests**

Replace standalone inline config tests in `tests/unit/src/middlewares/configResolver/resolver.test.ts` with:

```ts
it('ignores x-portkey-config and resolves via control-plane API key', async () => {
  const shared = createMemorySharedConfigCache();
  const key = keyEntry('key-1', sha('pk_test'), {
    defaultRoutingConfigId: 'cfg-1',
  });
  await seedSharedDeployment(
    shared,
    'ws-1',
    1,
    bundleFor('ws-1', {
      keys: { 'key-1': key },
      routingConfigs: {
        'cfg-1': { config: { provider: 'openai', apiKey: 'sk-config' } },
      },
    })
  );
  const app = makeApp(60000, shared);
  const res = await app.request('/v1/test', {
    method: 'POST',
    headers: {
      'x-portkey-api-key': 'pk_test',
      'x-portkey-config': JSON.stringify({ provider: 'anthropic' }),
      'x-portkey-provider': 'anthropic',
    },
  });
  expect(res.status).toBe(200);
  expect(((await res.json()) as any).resolved).toEqual({
    provider: 'openai',
    apiKey: 'sk-config',
  });
});

it('requires x-portkey-api-key in control-plane mode', async () => {
  const app = makeApp();
  const res = await app.request('/v1/test', {
    method: 'POST',
    headers: {
      'x-portkey-config': JSON.stringify({ provider: 'openai' }),
      'x-portkey-provider': 'openai',
    },
  });
  expect(res.status).toBe(401);
  expect(((await res.json()) as any).error).toBe('missing_api_key');
});

it('returns 503 when control-plane configuration is absent', async () => {
  const previous = process.env.CONFIG_SERVICE_URL;
  delete process.env.CONFIG_SERVICE_URL;
  try {
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_test' },
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error).toBe('config_unavailable');
  } finally {
    process.env.CONFIG_SERVICE_URL = previous;
  }
});
```

Add ignored legacy header test: valid key config openai; send `x-portkey-provider=anthropic`, `x-portkey-custom-host=https://evil`, `x-portkey-request-timeout=1`, `x-portkey-forward-headers=authorization`, `x-portkey-strict-open-ai-compliance=false`, `x-portkey-cache-force-refresh`, `authorization: Bearer sk-client`; resolved config stays control-plane config; audit workspace/key unchanged.

- [ ] **Step 2: Run failing resolver tests**

```bash
npx jest tests/unit/src/middlewares/configResolver/resolver.test.ts --runInBand
```

Expected: FAIL for old 400/standalone behavior.

- [ ] **Step 3: Update configResolver**

In `src/middlewares/configResolver/index.ts`:

```ts
// remove configHeader rejection
const apiKey = headers[HEADER_KEYS.API_KEY];
const baseUrl = getEnv(c, 'CONFIG_SERVICE_URL');
if (!baseUrl) {
  markAuditFailure(c, 'config_rejected', 'config_unavailable');
  return c.json({ status: 'failure', error: 'config_unavailable' }, 503);
}
if (!apiKey) {
  markAuditFailure(c, 'auth_rejected', 'missing_api_key');
  return c.json({ status: 'failure', error: 'missing_api_key' }, 401);
}
```

Keep key hash lookup and invalid key 401/missing config 503 behavior. Remove `configHeader` / `HEADER_KEYS.CONFIG` usage; `x-portkey-config` is ignored.

- [ ] **Step 4: Simplify requestValidator**

In `src/middlewares/requestValidator/index.ts`:

- keep only content-type validation (JSON, multipart, audio pattern);
- remove standalone provider/config requirement, provider validity, custom-host header check, config schema parse/validation, forward-headers header check;
- remove `configSchema`/`isValidCustomHost` imports/helpers from request validator if unused elsewhere;
- delete or keep `src/middlewares/requestValidator/schema/config.ts` only if referenced; remove it and update imports/tests.

Add `tests/unit/src/middlewares/requestValidator.test.ts`:

```ts
import { Hono } from 'hono';
import { requestValidator } from '../../../../src/middlewares/requestValidator';

describe('requestValidator', () => {
  it('accepts JSON without legacy config headers', async () => {
    const app = new Hono();
    app.post('/v1/test', requestValidator, (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(200);
  });

  it('rejects unsupported content types', async () => {
    const app = new Hono();
    app.post('/v1/test', requestValidator, (c) => c.json({ ok: true }));
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hi',
    });
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 5: Make startup fail fast**

In `src/start-server.ts`, import:

```ts
import { loadPublicKeys } from './middlewares/configResolver/protocol';
```

Add helper and call before `serve()` (and before static setup is fine):

```ts
function assertControlPlaneStartupConfig(): void {
  const configServiceUrl = process.env.CONFIG_SERVICE_URL?.trim();
  if (!configServiceUrl) {
    console.error('CONFIG_SERVICE_URL is required');
    process.exit(1);
  }
  if (!process.env.MANIFEST_PUBLIC_KEYS?.trim()) {
    console.error('MANIFEST_PUBLIC_KEYS is required');
    process.exit(1);
  }
  try {
    loadPublicKeys();
  } catch (err: any) {
    console.error(err?.message ?? err);
    process.exit(1);
  }
}
assertControlPlaneStartupConfig();
```

Keep app import/test behavior unchanged (do not call `process.exit` at module import in `index.ts`).

- [ ] **Step 6: Update models handler and route order**

In `src/index.ts`:

- keep `app.use('/v1/*', auditMiddleware)`;
- move `/v1/models` registration after `configResolver`/`enforcementGuard`/`policyEnforcer` so it requires the API key and resolved config;

```ts
app.use('/v1/*', configResolver);
app.use('/v1/*', enforcementGuard);
app.use('/v1/*', policyEnforcer);
app.get('/v1/models', modelsHandler);
```

In `src/handlers/modelsHandler.ts`:

```ts
export const modelsHandler = async (context: Context, next: Next) => {
  const apiKey = context.req.header(HEADER_KEYS.API_KEY);
  const controlPlaneURL = env(context).ALBUS_BASEPATH;
  if (!apiKey) {
    return context.json({ status: 'failure', error: 'missing_api_key' }, 401);
  }
  if (!controlPlaneURL) {
    return context.json(
      { status: 'failure', error: 'models_unavailable' },
      503
    );
  }
  const urlObject = new URL(context.req.url);
  const requestRoute = `${controlPlaneURL}${context.req.path.replace('/v1/', '/v2/')}${urlObject.search}`;
  const resp = await fetch(requestRoute, {
    method: context.req.method,
    headers: { [HEADER_KEYS.API_KEY]: apiKey },
  });
  return new Response(resp.body, {
    status: resp.status,
    headers: { 'content-type': 'application/json' },
  });
};
```

Remove config/provider/virtual-key/authorization fallback imports/parsing.

- [ ] **Step 7: Remove legacy audit trace fallbacks**

In `src/middlewares/audit/context.ts`, trace ID reads only `x-portkey-trace-id`:

```ts
traceId: sanitizeTraceId(headers.get('x-portkey-trace-id') ?? undefined),
```

Update audit context/event tests that expect `x-trace-id`/`traceparent` fallback.

- [ ] **Step 8: Run auth/config/validation tests and commit**

```bash
npx jest tests/unit/src/middlewares/configResolver/resolver.test.ts \
  tests/unit/src/middlewares/requestValidator.test.ts \
  tests/unit/src/middlewares/audit --runInBand
```

Expected: PASS after updating tests to no-config expectations.

```bash
git add src/middlewares/configResolver/index.ts src/middlewares/requestValidator src/start-server.ts src/handlers/modelsHandler.ts src/index.ts src/middlewares/audit/context.ts tests/unit/src/middlewares/configResolver/resolver.test.ts tests/unit/src/middlewares/requestValidator.test.ts tests/unit/src/middlewares/audit
git commit -m "feat(config): require control-plane runtime configuration"
```

---

### Task 3: Remove standalone header overrides from request translation and provider handlers

**Files:**
- Modify: `src/handlers/services/requestContext.ts`
- Modify: `src/handlers/handlerUtils.ts`
- Modify: `src/middlewares/cache/index.ts`
- Modify: `src/services/transformToProviderRequest.ts`
- Modify: `src/providers/azure-openai/createBatch.ts`
- Modify: `src/providers/google-vertex-ai/createBatch.ts`
- Modify: `src/providers/google-vertex-ai/uploadFile.ts`
- Modify: `src/providers/fireworks-ai/createFinetune.ts`
- Modify: `src/providers/bedrock/uploadFile.ts` (`x-portkey-model-type` if applicable)
- Modify: any provider `requestTransforms` signatures needing `Options`
- Modify: `tests/unit/src/handlers/services/requestContext.test.ts`
- Modify: `tests/integration/src/handlers/requestBuilder.ts` or remove standalone-only integration helpers
- Modify: `src/tests/resources/utils.ts`

**Interfaces:**
- Consumes: `resolvedConfig`, `Options`/`Targets`, `RequestContext.providerOption`.
- Produces:
  - `getRequestConfig(c)` requires resolved config;
  - `RequestContext` uses only providerOption for forwardHeaders/customHost/requestTimeout/strictOpenAiCompliance/cache/retry/metadata;
  - provider transforms receive `providerOptions` instead of reading request headers;
  - cache refresh header removed.

- [ ] **Step 1: Write failing RequestContext tests**

Update `tests/unit/src/handlers/services/requestContext.test.ts` fixture and assertions:

```ts
mockProviderOption = {
  provider: 'openai',
  apiKey: 'sk-test123',
  retry: { attempts: 3, onStatusCodes: [500, 502] },
  cache: { mode: 'simple', maxAge: 3600 },
  overrideParams: { temperature: 0.7 },
  forwardHeaders: ['x-custom-header'],
  customHost: 'https://custom.openai.com',
  requestTimeout: 30000,
  strictOpenAiCompliance: false,
  beforeRequestHooks: [],
  afterRequestHooks: [],
  defaultInputGuardrails: [],
  defaultOutputGuardrails: [],
};

mockRequestHeaders = {
  [HEADER_KEYS.CONTENT_TYPE]: 'application/json',
  [HEADER_KEYS.TRACE_ID]: 'trace-123',
  [HEADER_KEYS.METADATA]: '{"userId":"user123"}',
  'x-custom-header': 'custom-value',
};
```

Assert legacy headers do not override providerOption:

```ts
it('ignores legacy request headers for config controls', () => {
  const legacyHeaders = {
    ...mockRequestHeaders,
    [HEADER_KEYS.FORWARD_HEADERS]: 'x-evil',
    [HEADER_KEYS.CUSTOM_HOST]: 'https://evil.example',
    [HEADER_KEYS.REQUEST_TIMEOUT]: '1',
    [HEADER_KEYS.STRICT_OPEN_AI_COMPLIANCE]: 'true',
    'x-portkey-cache-force-refresh': 'true',
  };
  const ctx = new RequestContext(
    mockContext,
    { ...mockProviderOption, strictOpenAiCompliance: false },
    'chatComplete' as endpointStrings,
    legacyHeaders,
    mockRequestBody,
    'POST',
    0
  );
  expect(ctx.forwardHeaders).toEqual(['x-custom-header']);
  expect(ctx.customHost).toBe('https://custom.openai.com');
  expect(ctx.requestTimeout).toBe(30000);
  expect(ctx.strictOpenAiCompliance).toBe(false);
});
```

- [ ] **Step 2: Run failing RequestContext test**

```bash
npx jest tests/unit/src/handlers/services/requestContext.test.ts --runInBand
```

Expected: FAIL because current getters read legacy headers.

- [ ] **Step 3: Simplify RequestContext getters**

In `src/handlers/services/requestContext.ts`:

```ts
get strictOpenAiCompliance(): boolean {
  return this.providerOption.strictOpenAiCompliance !== false;
}

get metadata(): Record<string, string> {
  try {
    return JSON.parse(this.requestHeaders[HEADER_KEYS.METADATA] ?? '{}');
  } catch {
    return {};
  }
}

get forwardHeaders(): string[] {
  return this.providerOption.forwardHeaders ?? [];
}

get customHost(): string {
  return this.providerOption.customHost || '';
}

get requestTimeout(): number | null {
  const base = this.providerOption.requestTimeout ?? null;
  const cap = (this.honoContext.get('gatewaySettings' as any) as any)
    ?.request_timeout_ms;
  if (typeof cap === 'number' && cap > 0) {
    return base ? Math.min(base, cap) : cap;
  }
  return base;
}
```

Keep `traceId` from `HEADER_KEYS.TRACE_ID`, metadata parsing, and providerOption cache/retry getters. Remove any custom-host/timeout/strict/forward/cache-force-refresh header lookups.

- [ ] **Step 4: Remove standalone config parsing from handlerUtils**

In `src/handlers/handlerUtils.ts`:

- remove `constructConfigFromRequestHeaders` and all header-based provider config parsing;
- make `getRequestConfig` require resolved config:

```ts
export function getRequestConfig(c: Context): Options | Targets {
  const resolved = c.get('resolvedConfig' as any) as Options | Targets | undefined;
  if (!resolved || typeof resolved !== 'object') {
    throw new GatewayError('config_unavailable', 503);
  }
  return resolved;
}
```

Update all handler call sites to call `getRequestConfig(c)` (remove unused requestHeaders argument where appropriate). Remove `HEADER_KEYS.FORWARD_HEADERS`, `HEADER_KEYS.CUSTOM_HOST`, `HEADER_KEYS.REQUEST_TIMEOUT`, `HEADER_KEYS.STRICT_OPEN_AI_COMPLIANCE`, `x-portkey-cache-force-refresh`, default guardrail header parsing references from handler/cache.

- [ ] **Step 5: Remove cache force-refresh header**

In `src/middlewares/cache/index.ts`, remove:

```ts
if ('x-portkey-cache-force-refresh' in requestHeaders) {
  return [null, CACHE_STATUS.REFRESH, null];
}
```

Cache behavior remains driven by target cache config and middleware.

- [ ] **Step 6: Pass resolved provider options to custom provider transforms**

Update `src/services/transformToProviderRequest.ts`:

```ts
const transformToProviderRequestBody = (
  provider: string,
  requestBody: ReadableStream,
  requestHeaders: Record<string, string>,
  providerOptions: Options,
  fn: string
) => {
  let providerConfig = ProviderConfigs[provider];
  if (providerConfig.getConfig) {
    providerConfig = providerConfig.getConfig({ params: {}, providerOptions });
  }
  return providerConfig.requestTransforms[fn](
    requestBody,
    requestHeaders,
    providerOptions
  );
};
```

Update `transformToProviderRequest` to pass `providerOptions` to `transformToProviderRequestBody`.

Update custom request transforms to use the third argument instead of `constructConfigFromRequestHeaders(requestHeaders)`:

- `src/providers/azure-openai/createBatch.ts`:
  ```ts
  export const AzureOpenAICreateBatchRequestTransform = (
    requestBody: any,
    requestHeaders: Record<string, string>,
    providerOptions: Options
  ) => {
    const baseConfig = transformUsingProviderConfig(
      AzureOpenAICreateBatchConfig,
      requestBody,
      providerOptions
    );
    return { ...requestBody?.provider_options, ...baseConfig };
  };
  ```
- `src/providers/google-vertex-ai/createBatch.ts`: same pattern (`GoogleBatchCreateRequestTransform` receives `providerOptions`).
- `src/providers/fireworks-ai/createFinetune.ts`: `FireworksRequestTransform(requestBody, requestHeaders, providerOptions)` uses `providerOptions.fireworksAccountId`; remove import/call to `constructConfigFromRequestHeaders`.
- `src/providers/google-vertex-ai/uploadFile.ts` (`GoogleFileUploadRequestHandler`) already receives `providerOptions`; remove `constructConfigFromRequestHeaders` if referenced and remove header-only purpose parsing. Replace purpose/model configuration with resolved provider options/request payload fields:
  - use `requestHeaders` only for transport content-length;
  - derive upload purpose from parsed form data (`purpose` field) or provider option (add `filePurpose`/use configured `vertexBatchEndpoint`), and remove error message referencing request headers.
- `src/providers/bedrock/uploadFile.ts`: remove `x-portkey-model-type` / `x-portkey-file-purpose` header dependency; derive model/purpose from resolved provider options or request payload; keep existing provider config fields.
- Update any provider `requestTransforms` type definitions/signatures for optional/required third `providerOptions`.

- [ ] **Step 7: Update provider/unit tests and fixtures**

Update tests that still use `constructConfigFromRequestHeaders` or legacy headers:
- `tests/unit/src/handlers/services/requestContext.test.ts`
- `tests/unit/src/handlers/services/providerContext.test.ts` if header assumptions
- `tests/unit/src/handlers/service` cache tests for removed refresh header
- `tests/integration/src/handlers/requestBuilder.ts`: replace x-portkey-provider/x-portkey-config standalone headers with control-plane API key or remove standalone builder paths; tests requiring creds remain skipped.
- `src/tests/resources/utils.ts`: replace `x-portkey-provider` fixture with API-key/config fixture as needed.

- [ ] **Step 8: Run focused tests and commit**

```bash
npx jest tests/unit/src/handlers/services/requestContext.test.ts \
  tests/unit/src/middlewares/cache \
  tests/unit/src/middlewares/audit/redact.test.ts \
  --runInBand
```

Expected: PASS.

```bash
git add src/handlers/services/requestContext.ts src/handlers/handlerUtils.ts \
  src/middlewares/cache/index.ts src/services/transformToProviderRequest.ts \
  src/providers/azure-openai/createBatch.ts \
  src/providers/google-vertex-ai/createBatch.ts \
  src/providers/google-vertex-ai/uploadFile.ts \
  src/providers/fireworks-ai/createFinetune.ts \
  src/providers/bedrock/uploadFile.ts \
  tests/unit/src/handlers/services/requestContext.test.ts \
  tests/integration/src/handlers/requestBuilder.ts src/tests/resources/utils.ts
git commit -m "refactor(config): remove standalone request config paths"
```

---

### Task 4: Update integration fixtures/docs and run full verification

**Files:**
- Modify: `docs/` / root/README or `CLAUDE.md` header/config docs as needed
- Modify: `tests/unit/src/middlewares/audit/auditMiddleware.test.ts` if app `/v1/models` test env changes
- Modify: `tests/integration/src/handlers/*` standalone config fixtures
- Verify: full unit/UI/build/format tests

**Interfaces:**
- Consumes: all previous changes.
- Produces: green tests, docs reflecting control-plane-only header contract, no standalone config path references in active docs/tests.

- [ ] **Step 1: Update integration/test fixtures and docs**

- Search and remove active standalone header usage:
  ```bash
  grep -R "x-portkey-config\|x-portkey-provider\|x-portkey-forward-headers\|x-portkey-custom-host\|x-portkey-request-timeout\|x-portkey-strict-open-ai-compliance\|x-portkey-cache-force-refresh\|constructConfigFromRequestHeaders" \
    src tests docs README.md CLAUDE.md --include='*.ts' --include='*.md'
  ```
- Replace test request builders with `x-portkey-api-key`/resolved config fixtures.
- Update documentation: allowed data-plane headers, ignored legacy headers, control-plane config fields, forwardHeaders allowlist, no standalone mode, startup requirements.
- Keep defensive redaction entries in `redact.ts` for legacy headers.

- [ ] **Step 2: Run full verification**

```bash
npx jest tests/unit/src --runInBand
npm test --workspace @gateway/ui -- --run
npm run build
npm run build:ui
npm run format:check
```

Expected: all pass; no new build warnings/failures.

- [ ] **Step 3: Run optional control-plane-backed integration checks**

If Docker/postgres/control-plane env is available, run the configured integration tests / Compose request smoke with `CONFIG_SERVICE_URL`, `MANIFEST_PUBLIC_KEYS`, and valid `x-portkey-api-key`; record what was run or skipped. Confirm:
- request without API key → 401;
- valid API key resolves provider config;
- `x-portkey-config`/legacy headers are ignored;
- configured forward headers are forwarded;
- metadata works for conditional/guardrail;

- [ ] **Step 4: Commit**

```bash
git add src tests docs README.md CLAUDE.md
git commit -m "test(config): align tests and docs with control-plane-only contract"
```

---

## Spec coverage self-check

- Control-plane startup fail-fast / config required: Task 2.
- API key auth 401/503, ignored legacy headers incl. x-portkey-config: Task 2.
- Minimal allowed headers + metadata/tracing: Tasks 2/3.
- Control-plane routing config validation/ownership: Task 1.
- RequestContext/providers/cache/handler standalone removal: Task 3.
- Forward headers allowlist enforcement: Tasks 1/3.
- All /v1 endpoints/models: Task 2.
- Tests/fixtures/docs/final verification: Tasks 2/3/4.
