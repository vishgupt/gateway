import Redis from 'ioredis';
import { PolicyStateStore } from './stateStore';

const TOKEN_BUCKET_LUA = `
local tokensKey = KEYS[1]
local refillKey = KEYS[2]
local capacity = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local units = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
local ttlMs = tonumber(ARGV[5])
local mode = ARGV[6]

if units <= 0 or capacity <= 0 or windowMs <= 0 then
  return {0, -1, -1}
end

local lastRefill = tonumber(redis.call('GET', refillKey) or '0')
local tokens = tonumber(redis.call('GET', tokensKey) or '-1')
if tokens == -1 then tokens = capacity end
if lastRefill == 0 then lastRefill = now end

local elapsed = now - lastRefill
if elapsed > 0 then
  local rate = capacity / windowMs
  local add = math.floor(elapsed * rate)
  if add > 0 then
    tokens = math.min(tokens + add, capacity)
    lastRefill = now
  end
end

local allowed = 0
local waitMs = 0
local rateValue = capacity / windowMs

if mode == 'peek' then
  if tokens >= 1 then
    allowed = 1
  else
    waitMs = rateValue > 0 and math.floor((1 - tokens) / rateValue) or -1
  end
elseif mode == 'consume' then
  if tokens >= units then
    allowed = 1
    tokens = tokens - units
  else
    waitMs = rateValue > 0 and math.floor((units - tokens) / rateValue) or -1
  end
else
  tokens = tokens - units
  if tokens >= 0 then allowed = 1 end
  if tokens < 0 and rateValue > 0 then
    waitMs = math.floor(-tokens / rateValue)
  end
end

redis.call('SET', tokensKey, tostring(tokens), 'PX', ttlMs)
redis.call('SET', refillKey, tostring(lastRefill), 'PX', ttlMs)
return {allowed, waitMs, tokens}
`;

export function createRedisPolicyStateStore(redisUrl: string) {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    commandTimeout: 1000,
    retryStrategy: (times: number) =>
      Math.min(1000 * 2 ** Math.min(times, 5), 30000),
  });
  client.on('error', () => {});

  const runTokenBucket = async (
    key: string,
    limit: number,
    windowMs: number,
    units: number,
    mode: 'peek' | 'consume' | 'add'
  ) => {
    const keys = [`policy:rate:{${key}}:tokens`, `policy:rate:{${key}}:refill`];
    const ttlMs = Math.max(windowMs * 3, 1000);
    const resp: any = await client.eval(
      TOKEN_BUCKET_LUA,
      keys.length,
      ...keys,
      limit,
      windowMs,
      units,
      Date.now(),
      ttlMs,
      mode
    );
    const allowed = Number(resp?.[0]) === 1;
    const waitMs = Number(resp?.[1]);
    return {
      allowed,
      retryAfterMs: waitMs > 0 ? waitMs : undefined,
    };
  };

  const store: PolicyStateStore & { close(): Promise<void> } = {
    async consumeRequest(key, { limit, windowMs }) {
      return runTokenBucket(key, limit, windowMs, 1, 'consume');
    },
    async peekTokens(key, { limit, windowMs }) {
      return runTokenBucket(key, limit, windowMs, 1, 'peek');
    },
    async addTokens(key, tokens, { limit, windowMs }) {
      if (!Number.isFinite(tokens) || tokens <= 0) return;
      await runTokenBucket(key, limit, windowMs, tokens, 'add');
    },
    async getSpend(key, windowStartMs) {
      const raw = await client.get(`policy:spend:{${key}}:${windowStartMs}`);
      return raw === null ? 0 : Number(raw) || 0;
    },
    async addSpend(key, amount, windowStartMs, ttlMs) {
      if (!Number.isFinite(amount) || amount <= 0) return;
      const spendKey = `policy:spend:{${key}}:${windowStartMs}`;
      const tx = client.multi();
      tx.incrbyfloat(spendKey, amount);
      tx.pexpire(spendKey, Math.max(ttlMs, 1000));
      await tx.exec();
    },
    async close() {
      await client.quit();
    },
  };
  return store;
}
