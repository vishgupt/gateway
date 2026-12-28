import {
  policyCreateSchema,
  effectivePolicyRules,
  modelPriceUpsertSchema,
} from '../src/policies';

describe('policy schemas', () => {
  it('accepts valid flat policies', () => {
    expect(
      policyCreateSchema.safeParse({
        name: 'p1',
        kind: 'rate_limit',
        metric: 'requests',
        window: 'minute',
        limit_amount: 10,
      }).success
    ).toBe(true);
    expect(
      policyCreateSchema.safeParse({
        name: 'p2',
        kind: 'usage_limit',
        metric: 'cost_usd',
        window: 'month',
        limit_amount: 100,
        conditions: [{ key: 'api_key', value: '*' }],
        status: 'active',
      }).success
    ).toBe(true);
  });

  it('rejects unsupported kind/metric/window combinations', () => {
    expect(
      policyCreateSchema.safeParse({
        name: 'bad',
        kind: 'rate_limit',
        metric: 'requests',
        window: 'day',
        limit_amount: 10,
      }).success
    ).toBe(false);
    expect(
      policyCreateSchema.safeParse({
        name: 'bad',
        kind: 'usage_limit',
        metric: 'cost_usd',
        window: 'minute',
        limit_amount: 10,
      }).success
    ).toBe(false);
  });

  it('validates simple api_key conditions', () => {
    expect(
      policyCreateSchema.safeParse({
        name: 'bad',
        kind: 'rate_limit',
        metric: 'requests',
        window: 'minute',
        limit_amount: 10,
        conditions: [{ key: 'model', value: '*' }],
      }).success
    ).toBe(false);
    expect(
      policyCreateSchema.safeParse({
        name: 'bad',
        kind: 'rate_limit',
        metric: 'requests',
        window: 'minute',
        limit_amount: 10,
        conditions: [
          { key: 'api_key', value: '*' },
          { key: 'api_key', value: '*' },
        ],
      }).success
    ).toBe(false);
  });

  it('computes workspace and key rules from conditions', () => {
    const { workspaceRules, keyRules } = effectivePolicyRules(
      [
        {
          id: 'p-ws',
          metric: 'requests',
          window: 'minute',
          limit_amount: 100,
          conditions: [],
          status: 'active',
        },
        {
          id: 'p-key',
          metric: 'cost_usd',
          window: 'month',
          limit_amount: 50,
          conditions: [{ key: 'api_key', value: ['k1', 'other'] }],
          status: 'active',
        },
        {
          id: 'p-all',
          metric: 'tokens',
          window: 'minute',
          limit_amount: 1000,
          conditions: [{ key: 'api_key', value: '*' }],
          status: 'active',
        },
        {
          id: 'p-archived',
          metric: 'requests',
          window: 'minute',
          limit_amount: 1,
          conditions: [],
          status: 'archived',
        },
      ],
      ['k1', 'k2']
    );
    expect(workspaceRules.map((r) => r.policyId)).toEqual(['p-ws']);
    expect(keyRules.k1.map((r) => `${r.policyId}:${r.scope}`)).toEqual([
      'p-key:key',
      'p-all:key',
    ]);
    expect(keyRules.k2.map((r) => `${r.policyId}:${r.scope}`)).toEqual([
      'p-all:key',
    ]);
  });

  it('validates gateway settings and prices', () => {
    const {
      gatewaySettingsSchema,
      resolveGatewaySettings,
    } = require('../src/gatewaySettings');
    expect(
      gatewaySettingsSchema.safeParse({
        gateway_lockout: true,
        request_timeout_ms: 5000,
        cache_ttl_ms: 1000,
        debug_log: false,
      }).success
    ).toBe(true);
    expect(
      gatewaySettingsSchema.safeParse({ request_timeout_ms: -1 }).success
    ).toBe(false);
    expect(
      resolveGatewaySettings(
        { gateway_lockout: true, debug_log: true, request_timeout_ms: 30000 },
        { debug_log: false, cache_ttl_ms: 5000 }
      )
    ).toEqual({
      gateway_lockout: true,
      debug_log: false,
      request_timeout_ms: 30000,
      cache_ttl_ms: 5000,
    });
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
    expect(
      modelPriceUpsertSchema.safeParse({
        provider: 'openai',
        model: 'gpt-4o',
        input_cost_per_million: 2.5,
        output_cost_per_million: 10,
      }).success
    ).toBe(true);
  });
});
