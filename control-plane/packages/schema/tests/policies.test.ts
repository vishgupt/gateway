import {
  policyCreateSchema,
  policyBindingSchema,
  modelPriceUpsertSchema,
} from '../src/policies';

describe('policy schemas', () => {
  it('accepts valid rule pairs', () => {
    const res = policyCreateSchema.safeParse({
      name: 'p1',
      rules: [
        { metric: 'requests', window: 'minute', limit_amount: 10 },
        { metric: 'cost_usd', window: 'month', limit_amount: 100 },
      ],
    });
    expect(res.success).toBe(true);
  });

  it('rejects unsupported metric/window pairs', () => {
    expect(
      policyCreateSchema.safeParse({
        name: 'p1',
        rules: [{ metric: 'requests', window: 'day', limit_amount: 10 }],
      }).success
    ).toBe(false);
  });

  it('rejects duplicate metric/window rules', () => {
    expect(
      policyCreateSchema.safeParse({
        name: 'p1',
        rules: [
          { metric: 'requests', window: 'minute', limit_amount: 10 },
          { metric: 'requests', window: 'minute', limit_amount: 20 },
        ],
      }).success
    ).toBe(false);
  });

  it('validates enforcements', () => {
    const { enforcementsSchema } = require('../src/enforcements');
    expect(
      enforcementsSchema.safeParse({
        gateway_lockout: true,
        request_timeout_ms: 5000,
        cache_ttl_ms: 1000,
        debug_log: false,
      }).success
    ).toBe(true);
    expect(
      enforcementsSchema.safeParse({ request_timeout_ms: -1 }).success
    ).toBe(false);
  });

  it('validates bindings and prices', () => {
    expect(
      policyBindingSchema.safeParse({
        entityType: 'api_key',
        entityId: '11111111-1111-1111-1111-111111111111',
      }).success
    ).toBe(true);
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
