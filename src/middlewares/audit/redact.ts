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
  'x-portkey-config',
  'x-portkey-metadata',
  'x-portkey-oracle-private-key',
  'x-portkey-oracle-key-passphrase',
  'x-portkey-aws-access-key-id',
  'x-portkey-aws-secret-access-key',
  'x-portkey-aws-session-token',
  'x-portkey-azure-entra-client-secret',
  'x-portkey-azure-ad-token',
  'x-portkey-vertex-service-account-json',
]);

const SECRET_SEGMENTS = new Set([
  'authorization',
  'bearer',
  'cookie',
  'password',
  'passphrase',
  'secret',
  'secrets',
  'credential',
  'credentials',
]);

const KEY_QUALIFIERS = new Set([
  'api',
  'access',
  'private',
  'secret',
  'client',
  'auth',
  'signing',
  'encryption',
  'session',
  'shared',
  'service',
  'account',
  'oracle',
  'aws',
  'azure',
  'openai',
  'anthropic',
  'google',
  'vertex',
  'webhook',
  'master',
  'root',
  'ssh',
  'kms',
  'x509',
]);

const TOKEN_METADATA_NEIGHBORS = new Set([
  'count',
  'limit',
  'type',
  'usage',
  'budget',
]);

function keySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function hasAdjacentSegments(
  segments: string[],
  first: string,
  second: string
) {
  for (let i = 0; i < segments.length - 1; i++) {
    if (segments[i] === first && segments[i + 1] === second) return true;
  }
  return false;
}

export function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (DENIED_HEADERS.has(lower)) return true;
  const segments = keySegments(key);
  if (!segments.length) return false;
  const set = new Set(segments);

  for (const segment of segments) {
    if (SECRET_SEGMENTS.has(segment)) return true;
  }

  if (segments.includes('token')) {
    const tokenIndex = segments.indexOf('token');
    const neighborBefore = segments[tokenIndex - 1];
    const neighborAfter = segments[tokenIndex + 1];
    const metadataNeighbor =
      (neighborBefore && TOKEN_METADATA_NEIGHBORS.has(neighborBefore)) ||
      (neighborAfter && TOKEN_METADATA_NEIGHBORS.has(neighborAfter));
    if (!metadataNeighbor) return true;
  }

  if (segments.includes('key')) {
    for (const segment of segments) {
      if (KEY_QUALIFIERS.has(segment)) return true;
    }
  }

  if (
    hasAdjacentSegments(segments, 'private', 'key') ||
    hasAdjacentSegments(segments, 'api', 'key') ||
    hasAdjacentSegments(segments, 'access', 'key') ||
    hasAdjacentSegments(segments, 'service', 'account') ||
    hasAdjacentSegments(segments, 'client', 'secret') ||
    hasAdjacentSegments(segments, 'client', 'email') ||
    hasAdjacentSegments(segments, 'client', 'id') ||
    hasAdjacentSegments(segments, 'auth', 'uri')
  ) {
    return true;
  }

  if (set.has('service') && set.has('account')) return true;
  return false;
}

export function redactHeaders(
  headers: Record<string, string | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    result[lower] = isSensitiveKey(key) ? REDACTED : value;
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
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>
    )) {
      result[key] = isSensitiveKey(key)
        ? REDACTED
        : redactJsonValue(nested, depth + 1);
    }
    return result;
  }
  return value;
}

interface BoundedState {
  chunks: string[];
  bytes: number;
  limit: number;
  overflow: boolean;
}

function appendRaw(state: BoundedState, piece: string): boolean {
  if (state.overflow) return false;
  const bytes = Buffer.byteLength(piece);
  if (state.bytes + bytes > state.limit) {
    state.overflow = true;
    return false;
  }
  if (piece) state.chunks.push(piece);
  state.bytes += bytes;
  return true;
}

function appendString(state: BoundedState, value: string): boolean {
  if (!appendRaw(state, '"')) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    let piece: string;
    if (char === '"' || char === '\\') {
      piece = `\\${char}`;
    } else if (code === 8) {
      piece = '\\b';
    } else if (code === 9) {
      piece = '\\t';
    } else if (code === 10) {
      piece = '\\n';
    } else if (code === 12) {
      piece = '\\f';
    } else if (code === 13) {
      piece = '\\r';
    } else if (code < 0x20) {
      piece = `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      piece = char;
    }
    if (!appendRaw(state, piece)) return false;
  }
  return appendRaw(state, '"');
}

function appendPrimitive(state: BoundedState, value: unknown): boolean {
  if (value === null || value === undefined) return appendRaw(state, 'null');
  if (typeof value === 'boolean')
    return appendRaw(state, value ? 'true' : 'false');
  if (typeof value === 'number') {
    return appendRaw(state, Number.isFinite(value) ? String(value) : 'null');
  }
  if (typeof value === 'bigint') {
    throw new TypeError('Do not know how to serialize a BigInt');
  }
  if (typeof value === 'string') {
    return appendString(state, value);
  }
  return appendRaw(state, JSON.stringify(String(value)));
}

function appendValue(
  state: BoundedState,
  value: unknown,
  depth: number,
  ancestors: Set<object>
): boolean {
  if (depth > MAX_DEPTH) {
    return appendString(state, '[MAX_DEPTH]');
  }
  if (value === null || typeof value !== 'object') {
    return appendPrimitive(state, value);
  }
  if (ancestors.has(value as object)) {
    return appendString(state, '[Circular]');
  }
  ancestors.add(value as object);
  let ok = true;
  if (Array.isArray(value)) {
    ok = appendRaw(state, '[');
    for (let i = 0; i < value.length && ok; i++) {
      if (i > 0) ok = appendRaw(state, ',');
      if (ok) {
        const item = value[i];
        ok =
          item === undefined ||
          typeof item === 'function' ||
          typeof item === 'symbol'
            ? appendRaw(state, 'null')
            : appendValue(state, item, depth + 1, ancestors);
      }
    }
    if (ok) ok = appendRaw(state, ']');
  } else {
    ok = appendRaw(state, '{');
    let first = true;
    const entries = value as Record<string, unknown>;
    for (const key in entries) {
      if (!Object.prototype.hasOwnProperty.call(entries, key)) continue;
      const nested = entries[key];
      if (
        nested === undefined ||
        typeof nested === 'function' ||
        typeof nested === 'symbol'
      ) {
        continue;
      }
      if (!first) ok = appendRaw(state, ',');
      if (!ok) break;
      first = false;
      ok = appendString(state, key);
      if (ok) ok = appendRaw(state, ':');
      if (ok) {
        ok = isSensitiveKey(key)
          ? appendString(state, REDACTED)
          : appendValue(state, nested, depth + 1, ancestors);
      }
      if (!ok) break;
    }
    if (ok) ok = appendRaw(state, '}');
  }
  ancestors.delete(value as object);
  return ok;
}

function buildTruncatedWrapper(preview: string, maxBytes: number): string {
  const minimal = JSON.stringify({ truncated: true });
  if (Buffer.byteLength(minimal) > maxBytes) return minimal;
  const empty = JSON.stringify({ truncated: true, preview: '' });
  if (Buffer.byteLength(empty) > maxBytes) return minimal;
  const full = JSON.stringify({ truncated: true, preview });
  if (Buffer.byteLength(full) <= maxBytes) return full;

  let low = 0;
  let high = preview.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = JSON.stringify({
      truncated: true,
      preview: preview.slice(0, mid),
    });
    if (Buffer.byteLength(candidate) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return JSON.stringify({
    truncated: true,
    preview: preview.slice(0, low),
  });
}

export function serializeDebugValue(
  value: unknown,
  maxBytes = 256 * 1024
): { value: string; truncated: boolean } {
  const limit = Number.isFinite(maxBytes)
    ? Math.max(0, Math.floor(maxBytes))
    : Number.POSITIVE_INFINITY;
  const state: BoundedState = {
    chunks: [],
    bytes: 0,
    limit,
    overflow: false,
  };

  try {
    appendValue(state, value, 0, new Set<object>());
  } catch {
    const fallback = JSON.stringify('[unsupported-debug-value]');
    return { value: fallback, truncated: false };
  }

  if (!state.overflow) {
    return { value: state.chunks.join('') || 'null', truncated: false };
  }

  const preview = state.chunks.join('');
  return {
    value: buildTruncatedWrapper(preview, limit),
    truncated: true,
  };
}
