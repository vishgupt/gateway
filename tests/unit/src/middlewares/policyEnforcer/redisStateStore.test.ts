import Redis from 'ioredis';
import { createRedisPolicyStateStore } from '../../../../../src/middlewares/policyEnforcer/redisStateStore';

const REDIS_URL = process.env.TEST_REDIS_URL;

describe('createRedisPolicyStateStore', () => {
  const store = REDIS_URL ? createRedisPolicyStateStore(REDIS_URL) : null;

  afterAll(async () => {
    if (store) await store.close();
  });

  it('enforces token bucket RPM and reports retryAfter', async () => {
    if (!store) return;
    const key = `test-rpm-${Date.now()}`;
    expect(
      (await store.consumeRequest(key, { limit: 2, windowMs: 60000 })).allowed
    ).toBe(true);
    expect(
      (await store.consumeRequest(key, { limit: 2, windowMs: 60000 })).allowed
    ).toBe(true);
    const third = await store.consumeRequest(key, {
      limit: 2,
      windowMs: 60000,
    });
    expect(third.allowed).toBe(false);
    expect(third.retryAfterMs).toBeGreaterThan(0);
  });

  it('peeks and adds tokens (allowing negative balance)', async () => {
    if (!store) return;
    const key = `test-tpm-${Date.now()}`;
    expect(
      (await store.peekTokens(key, { limit: 10, windowMs: 60000 })).allowed
    ).toBe(true);
    await store.addTokens(key, 15, { limit: 10, windowMs: 60000 });
    const peek = await store.peekTokens(key, { limit: 10, windowMs: 60000 });
    expect(peek.allowed).toBe(false);
  });

  it('accumulates and reads spend in a window', async () => {
    if (!store) return;
    const key = `test-spend-${Date.now()}`;
    const windowStart = 1700000000000;
    expect(await store.getSpend(key, windowStart)).toBe(0);
    await store.addSpend(key, 1.25, windowStart, 60000);
    await store.addSpend(key, 2.5, windowStart, 60000);
    expect(await store.getSpend(key, windowStart)).toBe(3.75);
  });
  it('stores counters in the policy namespace separate from config cache', async () => {
    if (!store || !REDIS_URL) return;
    const key = `test-ns-${Date.now()}`;
    await store.consumeRequest(key, { limit: 2, windowMs: 60000 });
    await store.addSpend(key, 1.25, 1700000000000, 60000);
    const client = new Redis(REDIS_URL);
    try {
      const rateKeys = await client.keys(`policy:rate:{${key}}:*`);
      const spendKeys = await client.keys(`policy:spend:{${key}}:*`);
      expect(rateKeys).toHaveLength(2);
      expect(spendKeys).toHaveLength(1);
      expect(await client.keys(`config:sync:*${key}*`)).toEqual([]);
    } finally {
      await client.quit();
    }
  });
});
