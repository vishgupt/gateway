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
  if (!node || typeof node !== 'object') return;

  if (node.forwardHeaders !== undefined || node.forward_headers !== undefined) {
    validateForwardHeaders(
      node.forwardHeaders !== undefined
        ? node.forwardHeaders
        : node.forward_headers
    );
  }
  const customHost =
    node.customHost !== undefined ? node.customHost : node.custom_host;
  if (customHost !== undefined) {
    if (typeof customHost !== 'string' || !isSafeCustomHost(customHost)) {
      fail('invalid_custom_host');
    }
  }
  const requestTimeout =
    node.requestTimeout !== undefined
      ? node.requestTimeout
      : node.request_timeout;
  if (requestTimeout !== undefined) {
    if (
      typeof requestTimeout !== 'number' ||
      !Number.isFinite(requestTimeout) ||
      requestTimeout <= 0
    ) {
      fail('invalid_request_timeout');
    }
  }
  const strict =
    node.strictOpenAiCompliance !== undefined
      ? node.strictOpenAiCompliance
      : node.strict_open_ai_compliance;
  if (strict !== undefined && typeof strict !== 'boolean') {
    fail('invalid_strict_open_ai_compliance');
  }
  if (node.cache !== undefined) {
    if (typeof node.cache === 'object' && node.cache !== null) {
      if (!['simple', 'semantic'].includes(String(node.cache.mode))) {
        fail('invalid_cache_mode');
      }
    } else if (
      typeof node.cache !== 'string' ||
      !['simple', 'semantic'].includes(node.cache)
    ) {
      fail('invalid_cache_mode');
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
    node.targets.forEach((target: any) => {
      if (target && typeof target === 'object') validateNode(target);
    });
  }
}

export function validateRoutingConfig(config: Record<string, any>): void {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    fail('config_must_be_object');
  }
  validateNode(config);
}
