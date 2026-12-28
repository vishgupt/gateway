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
      expect(() => validateRoutingConfig({ forwardHeaders: [header] })).toThrow(
        /invalid_routing_config/
      );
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
    expect(() => validateRoutingConfig({ cache: { mode: 'bogus' } })).toThrow(
      /invalid_routing_config/
    );
    expect(() => validateRoutingConfig({ retry: { attempts: -1 } })).toThrow(
      /invalid_routing_config/
    );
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
