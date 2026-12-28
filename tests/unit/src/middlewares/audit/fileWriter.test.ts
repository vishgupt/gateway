import {
  mkdtempSync,
  promises as fsPromises,
  readFileSync,
  readdirSync,
  rmSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRotatingFileWriter } from '../../../../../src/middlewares/audit/fileWriter';
import {
  createAuditEmitter,
  createDefaultAuditEmitter,
} from '../../../../../src/middlewares/audit/emitter';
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

  it('reports rotation rename failures through the callback', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const writer = createRotatingFileWriter({
      filePath,
      maxBytes: 10,
      maxFiles: 2,
    });
    await writeLine(writer, '{"a":1}\n');

    const originalRename = fsPromises.rename;
    (fsPromises as any).rename = async () => {
      const error: any = new Error('rename denied');
      error.code = 'EACCES';
      error.path = `${filePath}.1`;
      throw error;
    };
    try {
      const err = await new Promise<any>((resolve) => {
        writer('{"b":2}\n', (error) => resolve(error));
      });
      expect(err).toBeInstanceOf(Error);
      expect(err.code).toBe('EACCES');
      expect(err.path).toBe(`${filePath}.1`);
      expect(readFileSync(filePath, 'utf8')).toBe('{"a":1}\n');
    } finally {
      (fsPromises as any).rename = originalRename;
    }
  });

  it('writes the full buffer across partial handle writes', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const originalOpen = fsPromises.open;
    let writeCalls = 0;
    (fsPromises as any).open = async (...args: any[]) => {
      const real = await (originalOpen as any).apply(fsPromises, args);
      return {
        write: async (
          buffer: Buffer,
          offset: number,
          length: number,
          position: any
        ) => {
          writeCalls++;
          const chunk = writeCalls === 1 ? Math.min(3, length) : length;
          return real.write(buffer, offset, chunk, position);
        },
        close: () => real.close(),
      };
    };
    try {
      const writer = createRotatingFileWriter({ filePath });
      const line = '{"event_id":"partial-write-line"}\n';
      await writeLine(writer, line);
      expect(writeCalls).toBeGreaterThan(1);
      expect(readFileSync(filePath, 'utf8')).toBe(line);
    } finally {
      (fsPromises as any).open = originalOpen;
    }
  });

  it('counts writer errors as drops and passes the error to onDrop', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const originalRename = fsPromises.rename;
    const writer = createRotatingFileWriter({
      filePath,
      maxBytes: 10,
      maxFiles: 2,
    });
    const drops: Array<{ id: string; kind: string; error: any }> = [];
    const emitter = createAuditEmitter({
      write: writer,
      onDrop: (evt, kind, error) =>
        drops.push({ id: evt.event_id, kind, error }),
    });

    emitter.emit(event({ event_id: 'a' }));
    await emitter.flush();

    (fsPromises as any).rename = async () => {
      const error: any = new Error('rename denied');
      error.code = 'EACCES';
      error.path = `${filePath}.1`;
      throw error;
    };
    try {
      emitter.emit(event({ event_id: 'b' }));
      await emitter.flush();
      expect(emitter.getMetrics()).toMatchObject({
        written: 1,
        droppedAudit: 1,
      });
      expect(drops).toHaveLength(1);
      expect(drops[0]).toMatchObject({ id: 'b', kind: 'audit' });
      expect(drops[0].error).toBeInstanceOf(Error);
      expect(drops[0].error.code).toBe('EACCES');
      expect(drops[0].error.path).toBe(`${filePath}.1`);
    } finally {
      (fsPromises as any).rename = originalRename;
    }
  });

  it('signals backpressure while an async write is pending', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const writer = createRotatingFileWriter({ filePath });
    const pending = new Promise<void>((resolve, reject) => {
      const accepted = writer('{"event_id":"a"}\n', (err) =>
        err ? reject(err) : resolve()
      );
      expect(accepted).toBe(false);
    });
    await pending;
    expect(readFileSync(filePath, 'utf8')).toBe('{"event_id":"a"}\n');
  });

  it('bounds queued events when the file write is slow', async () => {
    const filePath = join(dir, 'audit.ndjson');
    const originalOpen = fsPromises.open;
    let releaseOpen!: () => void;
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    let openStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      openStarted = resolve;
    });
    (fsPromises as any).open = async (...args: any[]) => {
      openStarted();
      await openGate;
      return (originalOpen as any).apply(fsPromises, args);
    };

    try {
      const dropped: string[] = [];
      const emitter = createAuditEmitter({
        maxQueueSize: 2,
        write: createRotatingFileWriter({ filePath }),
        onDrop: (evt) => dropped.push(evt.event_id),
      });

      emitter.emit(event({ event_id: 'a' }));
      await started;
      emitter.emit(event({ event_id: 'b' }));
      await new Promise((resolve) => setImmediate(resolve));
      emitter.emit(event({ event_id: 'c' }));
      emitter.emit(event({ event_id: 'd' }));
      emitter.emit(event({ event_id: 'e' }));

      expect(emitter.getMetrics()).toMatchObject({
        droppedAudit: 2,
        queueDepth: 2,
      });
      expect(dropped).toEqual(['d', 'e']);

      releaseOpen();
      await emitter.flush();

      expect(emitter.getMetrics()).toMatchObject({
        written: 3,
        droppedAudit: 2,
        queueDepth: 0,
      });
      const ids = readFileSync(filePath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).event_id);
      expect(ids).toEqual(['a', 'b', 'c']);
    } finally {
      releaseOpen();
      (fsPromises as any).open = originalOpen;
    }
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
    const emitter = createDefaultAuditEmitter({}, { AUDIT_LOG_FILE: filePath });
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
