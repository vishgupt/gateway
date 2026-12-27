import {
  compileRoutingConfig,
  compileKey,
  compileGatewaySettings,
  compilePrices,
  collectProviderSlugs,
} from '../src/compilers';

describe('compilers', () => {
  it('compiles a config resolving provider slugs and camelCasing', async () => {
    const entry = await compileRoutingConfig({
      config: {
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@openai-prod', override_params: { max_tokens: 5 } },
        ],
      },
      providerLookup: async () => ({
        providerType: 'openai',
        credentials: { api_key: 'sk-1' },
      }),
    });
    expect(entry.config.targets[0].provider).toBe('openai');
    expect(entry.config.targets[0].apiKey).toBe('sk-1');
    expect(entry.config.targets[0].overrideParams.max_tokens).toBe(5);
  });

  it('collects provider slugs recursively', () => {
    expect(
      collectProviderSlugs({
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@a' },
          { targets: [{ provider: '@b' }, { provider: 'openai' }] },
        ],
      })
    ).toEqual(['a', 'b']);
  });

  it('compiles key and gateway settings entries', () => {
    const key = compileKey({
      keyId: 'k1',
      keyHash: 'hash-k1',
      status: 'active',
      scopes: ['read'],
      defaultRoutingConfigId: 'cfg-1',
    });
    expect(key).toMatchObject({
      keyId: 'k1',
      keyHash: 'hash-k1',
      defaultRoutingConfigId: 'cfg-1',
      policies: { rules: [] },
    });
    const settings = compileGatewaySettings({
      gatewaySettings: { cacheTtlMs: 5000 },
    });
    expect(settings.gatewaySettings).toEqual({ cacheTtlMs: 5000 });
    expect(settings.policies).toEqual({ rules: [] });
  });

  it('embeds compiled policy rules', () => {
    const rule = {
      ruleId: 'r1',
      policyId: 'p1',
      scope: 'key' as const,
      metric: 'requests' as const,
      window: 'minute' as const,
      limit: 5,
    };
    const key = compileKey({
      keyId: 'k1',
      status: 'active',
      policies: { rules: [rule] },
    });
    expect(key.policies.rules).toEqual([rule]);
    const settings = compileGatewaySettings({
      policies: { rules: [rule] },
    });
    expect(settings.policies.rules).toEqual([rule]);
  });

  it('compiles price entries with numeric costs', () => {
    const prices = compilePrices({
      prices: [
        {
          provider: 'openai',
          model: 'gpt-4o',
          input_cost_per_million: '2.5',
          output_cost_per_million: 10,
        },
      ],
    });
    expect(prices).toEqual([
      {
        provider: 'openai',
        model: 'gpt-4o',
        inputCostPerMillion: 2.5,
        outputCostPerMillion: 10,
      },
    ]);
  });
});
