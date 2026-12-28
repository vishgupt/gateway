import { promises as fs } from 'fs';
import { dirname } from 'path';
import type { AuditWriteCallback } from './emitter';

export interface RotatingFileWriterOptions {
  filePath: string;
  maxBytes?: number;
  maxFiles?: number;
}

function positiveInt(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) > 0
    ? Math.floor(value as number)
    : fallback;
}

function normalizeError(error: unknown): Error {
  if (error instanceof Error) return error;
  const source = error as
    | {
        message?: unknown;
        code?: unknown;
        errno?: unknown;
        syscall?: unknown;
        path?: unknown;
      }
    | undefined;
  const normalized = new Error(
    typeof source?.message === 'string' ? source.message : String(error)
  );
  if (source && typeof source === 'object') {
    for (const key of ['code', 'errno', 'syscall', 'path'] as const) {
      if (key in source) (normalized as any)[key] = (source as any)[key];
    }
  }
  return normalized;
}

export function createRotatingFileWriter(
  options: RotatingFileWriterOptions
): (line: string, callback?: AuditWriteCallback) => boolean | void {
  const filePath = options.filePath;
  const maxBytes = positiveInt(options.maxBytes, 104857600);
  const maxFiles = positiveInt(options.maxFiles, 3);
  let currentBytes: number | null = null;
  let chain: Promise<void> = Promise.resolve();
  let pendingWrites = 0;

  const ensureInitialized = async (): Promise<number> => {
    if (currentBytes !== null) return currentBytes;
    await fs.mkdir(dirname(filePath), { recursive: true });
    try {
      currentBytes = (await fs.stat(filePath)).size;
    } catch {
      currentBytes = 0;
    }
    return currentBytes;
  };

  const rotate = async (): Promise<void> => {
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
  };

  const writeLine = async (line: string): Promise<void> => {
    const buffer = Buffer.from(line, 'utf8');
    const size = await ensureInitialized();
    if (size > 0 && size + buffer.length > maxBytes) {
      await rotate();
    }
    const handle = await fs.open(filePath, 'a');
    try {
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesWritten } = await handle.write(
          buffer,
          offset,
          buffer.length - offset,
          null
        );
        if (bytesWritten <= 0) {
          throw new Error('failed to write audit log line: no bytes written');
        }
        offset += bytesWritten;
      }
    } finally {
      await handle.close();
    }
    currentBytes = (currentBytes ?? 0) + buffer.length;
  };

  return (line: string, callback?: AuditWriteCallback) => {
    pendingWrites++;
    chain = chain
      .then(() => writeLine(line))
      .then(
        () => {
          pendingWrites = Math.max(0, pendingWrites - 1);
          try {
            callback?.();
          } catch {
            // callback errors must not poison the writer chain
          }
        },
        (error) => {
          pendingWrites = Math.max(0, pendingWrites - 1);
          try {
            callback?.(normalizeError(error));
          } catch {
            // ignore callback failures
          }
        }
      );
    return pendingWrites === 0;
  };
}
