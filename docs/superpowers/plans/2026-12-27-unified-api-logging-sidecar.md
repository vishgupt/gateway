# Sidecar Logging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Docker-socket log collection with a Docker Compose Vector sidecar that consumes a shared rotating NDJSON file written by the data plane.

**Architecture:** Add an async rotating file writer to the data-plane audit emitter when `AUDIT_LOG_FILE` is set. Data-plane writes NDJSON to a shared `data-plane-logs` volume; Vector sidecar reads the rotated file glob without Docker socket access and routes to the existing Kafka/ClickHouse audit, debug, and DLQ pipeline. Kafka/ClickHouse remain optional under the Compose `logging` profile.

**Tech Stack:** TypeScript/Node 20, Jest, Vector 0.39, Docker Compose, existing Kafka/ClickHouse logging profile, existing NDJSON event schema.

**Spec:** `docs/superpowers/specs/2026-12-27-unified-api-logging-sidecar-design.md`

## Global Constraints

- `AUDIT_LOG_FILE` set → data plane writes audit/debug NDJSON to that file only; unset → existing stdout emitter behavior remains.
- File rotation defaults: `AUDIT_LOG_MAX_BYTES=104857600`, `AUDIT_LOG_MAX_FILES=3` rotated files (active + `.1..N`).
- Vector sidecar runs in the base Compose stack with data-plane; Kafka/Kafka-init/ClickHouse remain under `profiles: ['logging']`.
- No `/var/run/docker.sock` mount and no `docker_logs` source; Vector uses shared file source only.
- Shared volume: `data-plane-logs` mounted writable by data-plane at `/var/log/gateway`, read-only by Vector at `/var/log/gateway`.
- File open/write/rotation failures must never fail API requests; they count as emitter drops and emit rate-limited stderr warnings through existing emitter `onDrop`.
- Audit/debug schema, redaction, sampling, validation, Kafka topics, ClickHouse tables, and `/health` behavior must not change.
- One data-plane + one Vector sidecar per Compose project; do not support scaling multiple data-plane containers onto one shared log volume.
- Commit after each task; do not push unless asked.

---

### Task 1: Add rotating file writer and emitter environment selection

**Files:**
- Create: `src/middlewares/audit/fileWriter.ts`
- Create: `tests/unit/src/middlewares/audit/fileWriter.test.ts`
- Modify: `src/middlewares/audit/emitter.ts`
- Modify: `tests/unit/src/middlewares/audit/emitter.test.ts`
- Modify: `src/middlewares/audit/index.ts`

**Interfaces:**
- Consumes: `AuditWriteCallback`, `AuditEmitter`, `AuditEmitterOptions`, `createAuditEmitter`.
- Produces:
  - `createRotatingFileWriter(options: RotatingFileWriterOptions): AuditWriteCallback-style writer` with signature `(line: string, callback?: AuditWriteCallback) => boolean | void`.
  - `createDefaultAuditEmitter(options?: AuditEmitterOptions, env?: Record<string, string | undefined>): AuditEmitter`.
  - Default emitter uses file writer when `AUDIT_LOG_FILE` is non-empty, otherwise stdout emitter.

- [ ] **Step 1: Write failing file-writer tests**

Create `tests/unit/src/middlewares/audit/fileWriter.test.ts`:

```ts
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRotatingFileWriter } from '../../../../../src/middlewares/audit/fileWriter';
import { createDefaultAuditEmitter } from '../../../../../src/middlewares/audit/emitter';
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

function writeLine(
  writer: (line: string, cb?: (err?: unknown) => void) => boolean | void,
  line: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    writer(line, (err) => (err ? reject(err) : resolve()));
  });
}

describe('createRotatingFileWriter', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'audit-file-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('appends NDJSON lines to the configured file', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const writer = createRotatingFileWriter({ filePath });
    await writeLine(writer, '{"event_id":"a"}\n');
    await writeLine(writer, '{"event_id":"b"}\n');
    expect(readFileSync(filePath, 'utf8')).toBe(
      '{"event_id":"a"}\n{"event_id":"b"}\n'
    );
  });

  it('rotates at maxBytes and keeps bounded rotated files', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const writer = createRotatingFileWriter({
      filePath,
      maxBytes: 20,
      maxFiles: 2,
    });
    for (const id of ['a', 'b', 'c', 'd']) {
      await writeLine(writer, `{"event_id":"${id}"}\n`);
    }

    expect(readFileSync(filePath, 'utf8')).toContain('"d"');
    expect(readFileSync(`${filePath}.1`, 'utf8')).toContain('"c"');
    expect(readFileSync(`${filePath}.2`, 'utf8')).toContain('"b"');
    expect(readdirSync(dir).sort()).toEqual([
      'audit.ndjson',
      'audit.ndjson.1',
      'audit.ndjson.2',
    ]);
  });

  it('reports write errors through the callback without throwing', async () => {
    const writer = createRotatingFileWriter({
      filePath: '/dev/null/not-a-directory/audit.ndjson',
    });
    const err = await new Promise<unknown>((resolve) => {
      writer('{"event_id":"x"}\n', (error) => resolve(error));
    });
    expect(err).toBeInstanceOf(Error);
  });
});

describe('createDefaultAuditEmitter', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'audit-emitter-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses the rotating file writer when AUDIT_LOG_FILE is set', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const emitter = createDefaultAuditEmitter(
      {},
      { AUDIT_LOG_FILE: filePath }
    );
    emitter.emit(event());
    await emitter.flush();
    expect(readFileSync(filePath, 'utf8')).toContain('"evt-1"');
  });

  it('keeps stdout/custom writer behavior when AUDIT_LOG_FILE is unset', async () => {
    const lines: string[] = [];
    const emitter = createDefaultAuditEmitter(
      {
        write: (line) => {
          lines.push(line);
          return true;
        },
      },
      {}
    );
    emitter.emit(event());
    await emitter.flush();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"evt-1"');
  });
});
```

- [ ] **Step 2: Run failing tests**

```bash
npx jest tests/unit/src/middlewares/audit/fileWriter.test.ts --runInBand
```

Expected: FAIL because `src/middlewares/audit/fileWriter.ts` and `createDefaultAuditEmitter` do not exist.

- [ ] **Step 3: Implement rotating file writer**

Create `src/middlewares/audit/fileWriter.ts`:

```ts
import { promises as fs } from 'fs';
import type { FileHandle } from 'fs/promises';
import { dirname } from 'path';
import type { AuditWriteCallback } from './emitter';

export interface RotatingFileWriterOptions {
  filePath: string;
  maxBytes?: number;
  maxFiles?: number;
}

function positiveInt(
  value: number | undefined,
  fallback: number
): number {
  return Number.isFinite(value) && (value as number) > 0
    ? Math.floor(value as number)
    : fallback;
}

export function createRotatingFileWriter(
  options: RotatingFileWriterOptions
): (line: string, callback?: AuditWriteCallback) => boolean | void {
  const filePath = options.filePath;
  const maxBytes = positiveInt(options.maxBytes, 104857600);
  const maxFiles = positiveInt(options.maxFiles, 3);
  let handle: FileHandle | null = null;
  let currentBytes = 0;
  let chain: Promise<void> = Promise.resolve();

  const ensureHandle = async (): Promise<FileHandle> => {
    if (handle) return handle;
    await fs.mkdir(dirname(filePath), { recursive: true });
    try {
      currentBytes = (await fs.stat(filePath)).size;
    } catch {
      currentBytes = 0;
    }
    handle = await fs.open(filePath, 'a');
    return handle;
  };

  const rotate = async (): Promise<void> => {
    if (handle) {
      await handle.close();
      handle = null;
    }
    await fs.rm(`${filePath}.${maxFiles}`, { force: true });
    for (let i = maxFiles - 1; i >= 1; i--) {
      try {
        await fs.rename(`${filePath}.${i}`, `${filePath}.${i + 1}`);
      } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
    try {
      await fs.rename(filePath, `${filePath}.1`);
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
    }
    currentBytes = 0;
    handle = await fs.open(filePath, 'a');
  };

  const writeLine = async (line: string): Promise<void> => {
    const buffer = Buffer.from(line, 'utf8');
    const file = await ensureHandle();
    if (currentBytes > 0 && currentBytes + buffer.length > maxBytes) {
      await rotate();
    }
    await (handle ?? file).write(buffer, 0, buffer.length, null);
    currentBytes += buffer.length;
  };

  return (line: string, callback?: AuditWriteCallback) => {
    chain = chain
      .then(() => writeLine(line))
      .then(
        () => {
          try {
            callback?.();
          } catch {
            // callback errors must not poison the writer chain
          }
        },
        (error) => {
          try {
            callback?.(error);
          } catch {
            // ignore callback failures
          }
        }
      );
    return true;
  };
}
```

- [ ] **Step 4: Add environment-based emitter selection**

In `src/middlewares/audit/emitter.ts`, import:

```ts
import { createRotatingFileWriter } from './fileWriter';
```

Export after `createAuditEmitter`:

```ts
function envPositiveInt(
  value: string | undefined,
  fallback: number
): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : fallback;
}

export function createDefaultAuditEmitter(
  options: AuditEmitterOptions = {},
  env: Record<string, string | undefined> =
    (globalThis as any)?.process?.env ?? {}
): AuditEmitter {
  const filePath = env.AUDIT_LOG_FILE?.trim();
  if (!filePath) return createAuditEmitter(options);
  const write = createRotatingFileWriter({
    filePath,
    maxBytes: envPositiveInt(env.AUDIT_LOG_MAX_BYTES, 104857600),
    maxFiles: envPositiveInt(env.AUDIT_LOG_MAX_FILES, 3),
  });
  return createAuditEmitter({ ...options, write });
}
```

In `src/middlewares/audit/index.ts`, change the default emitter initialization to:

```ts
import {
  AuditEmitter,
  EmitterMetrics,
  createDefaultAuditEmitter,
} from './emitter';

let defaultEmitter: AuditEmitter = createDefaultAuditEmitter({
  onDrop: reportEmitterDrop,
});
```

Keep `createAuditEmitter` export/import use in tests unchanged.

- [ ] **Step 5: Run focused tests**

```bash
npx jest tests/unit/src/middlewares/audit/fileWriter.test.ts \
  tests/unit/src/middlewares/audit/emitter.test.ts \
  --runInBand
```

Expected: PASS. Ensure existing emitter backpressure/drop tests are unchanged/green.

- [ ] **Step 6: Commit**

```bash
git add src/middlewares/audit/fileWriter.ts \
  src/middlewares/audit/emitter.ts \
  src/middlewares/audit/index.ts \
  tests/unit/src/middlewares/audit/fileWriter.test.ts
git commit -m "feat(audit): add rotating sidecar log file writer"
```

---

### Task 2: Switch Vector to file source and preserve metadata

**Files:**
- Modify: `docker/logging/vector/vector.yaml`
- Modify: `tests/unit/src/middlewares/audit/loggingConfig.test.ts`
- Modify: `docker/scripts/test-vector-collector.sh` (only if fixtures/commands need adjustment; keep validation + test execution)

**Interfaces:**
- Consumes: shared file path `/var/log/gateway/audit.ndjson*`; Vector file source fields `.message`, `.host`, `.file`.
- Produces: unchanged parse/validate/route/projection/Kafka sink behavior, with metadata populated from env/file source instead of Docker labels.

- [ ] **Step 1: Update failing deployment-contract test**

Modify `tests/unit/src/middlewares/audit/loggingConfig.test.ts`:

Replace the current `docker_logs` expectations with:

```ts
expect(vector).toContain('type: file');
expect(vector).toContain('/var/log/gateway/audit.ndjson*');
expect(vector).toContain('read_from: beginning');
expect(vector).not.toContain('type: docker_logs');
expect(vector).not.toContain('com.docker.compose.service=data-plane');
expect(vector).toContain('DATA_PLANE_CONTAINER');
expect(vector).toContain('DATA_PLANE_POD');
```

- [ ] **Step 2: Run failing contract test**

```bash
npx jest tests/unit/src/middlewares/audit/loggingConfig.test.ts --runInBand
```

Expected: FAIL because Vector still uses `docker_logs` instead of the shared file source.

- [ ] **Step 3: Rewrite Vector source and metadata extraction**

In `docker/logging/vector/vector.yaml`, replace the `sources` block with:

```yaml
sources:
  data_plane_logs:
    type: file
    include:
      - /var/log/gateway/audit.ndjson*
    read_from: beginning
```

At the start of `transforms.parse_event`, replace Docker label fields with:

```yaml
      container = get_env_var("DATA_PLANE_CONTAINER") ?? "data-plane"
      pod = get_env_var("DATA_PLANE_POD") ?? container
      node = .host ?? get_env_var("HOSTNAME") ?? "local"
      raw_message = .message
```

In both malformed and valid `. = { ... . }` metadata blocks, use:

```yaml
          "node": node,
          "pod": pod,
          "container": container,
```

Remove `container_id` and `container_name` references from the Vector config.

Update Vector test fixtures in `vector.yaml`:
- remove `container_name: 'data-plane-1'` / `container_id: 'abc'` inputs or leave them unused;
- update audit/debug projection conditions from `container == "data-plane-1"` to `container == "data-plane"` and add `.pod == "data-plane"`;
- retain `host: 'node-1'` and the `.node == "node-1"` assertion;
- add a malformed/missing-field fixture assertion that `.container == "data-plane"` and `.pod == "data-plane"`.
Keep all existing validation, redaction, allowlist, malformed/DLQ, metadata, and Kafka sink tests passing.

- [ ] **Step 4: Run Vector validation/tests**

If Docker/Vector is available:

```bash
./docker/scripts/test-vector-collector.sh
```

If Docker image is unavailable, run the same `vector validate` / `vector test` commands using the available `vector` binary if present, and report the validation limitation clearly; do not replace actual tests with no-op checks.

Expected: config validates; all Vector tests pass.

- [ ] **Step 5: Commit**

```bash
git add docker/logging/vector/vector.yaml \
  tests/unit/src/middlewares/audit/loggingConfig.test.ts \
  docker/scripts/test-vector-collector.sh
git commit -m "refactor(logging): read sidecar audit file in vector"
```

---

### Task 3: Wire Compose sidecar topology, smoke tests, and final verification

**Files:**
- Modify: `docker-compose.control-plane.yml`
- Modify: `docker/scripts/test-logging-pipeline.sh`
- Modify: `tests/unit/src/middlewares/audit/loggingConfig.test.ts` (already updated in Task 2; add assertions as needed)
- Modify: `CLAUDE.md` only if it still describes Docker-socket/collector behavior
- Verify: existing unit/UI tests, build/format, Compose config, optional live smoke

**Interfaces:**
- Consumes: Task 1 file env/writer and Task 2 Vector file source.
- Produces: base Compose data-plane + Vector sidecar pair; Kafka/ClickHouse remain optional logging profile; smoke test proves shared-file ingestion and no Docker socket.

- [ ] **Step 1: Update data-plane Compose service**

In `docker-compose.control-plane.yml`, under `data-plane.environment` add:

```yaml
      AUDIT_LOG_FILE: /var/log/gateway/audit.ndjson
      AUDIT_LOG_MAX_BYTES: '104857600'
      AUDIT_LOG_MAX_FILES: '3'
```

Under `data-plane.volumes` add:

```yaml
    volumes:
      - data-plane-logs:/var/log/gateway
```

- [ ] **Step 2: Convert Vector service to sidecar**

Change the `vector` service to:

```yaml
  vector:
    image: timberio/vector:0.39.0-alpine
    depends_on:
      - data-plane
    environment:
      ENVIRONMENT: ${ENVIRONMENT:-local}
      REGION: ${REGION:-}
      DATA_PLANE_POD: data-plane
      DATA_PLANE_CONTAINER: data-plane
    volumes:
      - ./docker/logging/vector/vector.yaml:/etc/vector/vector.yaml:ro
      - data-plane-logs:/var/log/gateway:ro
      - vector-data:/var/lib/vector
    command: ['--config', '/etc/vector/vector.yaml']
```

Remove:

- `profiles: ['logging']` from `vector`;
- `depends_on: kafka` / `kafka-init` from `vector`;
- `/var/run/docker.sock:/var/run/docker.sock:ro`.

Under `volumes:` add:

```yaml
  data-plane-logs:
```

Keep `kafka`, `kafka-init`, and `clickhouse` under `profiles: ['logging']` unchanged.

- [ ] **Step 3: Add Compose sidecar contract test and update smoke script**

Add this test to `tests/unit/src/middlewares/audit/loggingConfig.test.ts`:

```ts
it('configures a shared-file Vector sidecar without Docker socket access', () => {
  const compose = read('docker-compose.control-plane.yml');
  expect(compose).not.toContain('/var/run/docker.sock');
  expect(compose).toContain('data-plane-logs:/var/log/gateway');
  expect(compose).toContain('data-plane-logs:/var/log/gateway:ro');
  expect(compose).toContain('AUDIT_LOG_FILE: /var/log/gateway/audit.ndjson');
  expect(compose).toContain('AUDIT_LOG_MAX_BYTES');
  expect(compose).toContain('AUDIT_LOG_MAX_FILES');
  const vectorIndex = compose.indexOf('\n  vector:');
  const vectorBlock = compose.slice(vectorIndex);
  expect(vectorBlock).not.toContain("profiles: ['logging']");
});
```

In `docker/scripts/test-logging-pipeline.sh`:

- Keep the `--profile logging` Compose command so Kafka/ClickHouse are started for the smoke run.
- After the existing data-plane audited rejection request, add a shared-file readiness check and keep the ClickHouse count assertion:

```bash
wait_for "data-plane audit log file" $COMPOSE exec -T data-plane \
  test -s /var/log/gateway/audit.ndjson
```

Add a check that the sidecar consumed the file path and produced metadata:

```bash
wait_for_count "audit row has sidecar file metadata" \
  "SELECT throwIf(count() = 0, 'sidecar metadata missing') FROM gateway_audit.api_requests WHERE request_id = '${DP_REQUEST_ID}' AND container = 'data-plane' AND pod = 'data-plane'"
```

- Add a check that no Docker socket is used by Vector:

```bash
if $COMPOSE config 2>/dev/null | grep -q '/var/run/docker.sock'; then
  echo "Docker socket must not be mounted" >&2
  exit 1
fi
```

- Keep all existing audit/debug/malformed/Kafka/ClickHouse assertions.
- Rotate test coverage remains in unit tests; if the smoke script overrides volume/env with a small `AUDIT_LOG_MAX_BYTES`, verify rotated files are still consumed; otherwise verify `audit.ndjson` exists and ingestion succeeds.

- [ ] **Step 4: Validate Compose and run focused tests**

```bash
docker-compose --env-file docker.env -f docker-compose.control-plane.yml config >/dev/null
npx jest tests/unit/src/middlewares/audit --runInBand
npx jest tests/unit/src/publicUi.test.ts tests/unit/src/middlewares/audit/loggingConfig.test.ts --runInBand
bash -n docker/scripts/test-logging-pipeline.sh docker/scripts/test-vector-collector.sh
npm run format:check
```

Expected: Compose config has no Docker socket; all focused tests pass; scripts parse; formatting passes.

If Docker images are available and live smoke is feasible, run:

```bash
COMPOSE="docker-compose --env-file docker.env -f docker-compose.control-plane.yml --profile logging" \
  ./docker/scripts/test-logging-pipeline.sh
```

and report whether live smoke was run or skipped due unavailable images.

- [ ] **Step 5: Run full relevant verification**

```bash
npx jest tests/unit/src --runInBand
npm test --workspace @gateway/ui -- --run
npm run build
npm run build:ui
npm run format:check
```

Expected: all pass (pre-existing UI build warnings may remain; no new failures).

- [ ] **Step 6: Update stale docs if needed**

Check `CLAUDE.md` for references to Docker socket/collector deployment; update only the logging/sidecar deployment description if stale. Do not rewrite unrelated docs.

- [ ] **Step 7: Commit**

```bash
git add docker-compose.control-plane.yml \
  docker/scripts/test-logging-pipeline.sh \
  tests/unit/src/middlewares/audit/loggingConfig.test.ts \
  CLAUDE.md
git commit -m "feat(logging): run vector as shared-file sidecar"
```

---

## Spec coverage self-check

- **File-only when AUDIT_LOG_FILE set / stdout fallback:** Task 1.
- **Rotating file writer, max bytes/files, async callback errors:** Task 1.
- **No Docker socket / file source / metadata:** Task 2.
- **Base Compose sidecar pair; Kafka/ClickHouse optional profile:** Task 3.
- **Shared volume mounts / env config:** Tasks 2, 3.
- **Smoke/contract/unit/Vector tests and final verification:** Tasks 1, 2, 3.
