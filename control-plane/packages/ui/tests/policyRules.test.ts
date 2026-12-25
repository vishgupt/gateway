import { describe, it, expect } from 'vitest';
import { validatePolicyRules } from '../src/lib/policyRules';

describe('validatePolicyRules', () => {
  it('accepts valid pairs', () => {
    expect(
      validatePolicyRules([
        { metric: 'requests', window: 'minute', limit_amount: 10 },
        { metric: 'cost_usd', window: 'month', limit_amount: 100 },
      ])
    ).toBeNull();
  });

  it('rejects unsupported pairs, duplicates and non-positive limits', () => {
    expect(
      validatePolicyRules([
        { metric: 'requests', window: 'day', limit_amount: 10 },
      ])
    ).toMatch(/Unsupported/);
    expect(
      validatePolicyRules([
        { metric: 'tokens', window: 'minute', limit_amount: 10 },
        { metric: 'tokens', window: 'minute', limit_amount: 20 },
      ])
    ).toMatch(/Duplicate/);
    expect(
      validatePolicyRules([
        { metric: 'tokens', window: 'minute', limit_amount: 0 },
      ])
    ).toMatch(/greater than 0/);
    expect(validatePolicyRules([])).toMatch(/at least one/);
  });
});
