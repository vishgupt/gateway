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

const SECRET_KEY_PATTERN =
  /(authorization|api[_-]?key|token|secret|password|cookie|credential)/i;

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
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>
    )) {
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

  const preview = Buffer.from(json).subarray(0, maxBytes).toString('utf8');

  return {
    value: JSON.stringify({ truncated: true, preview }),
    truncated: true,
  };
}
