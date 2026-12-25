import { Context } from 'hono';
import { PolicyStateStore } from './stateStore';
import { UsageTotals, extractUsageFromJson, tapSseUsage } from './usage';
import { buildLimitExceededResponse } from './errors';

export interface CompiledRuleLike {
  ruleId: string;
  policyId: string;
  scope: 'key' | 'workspace';
  metric: 'requests' | 'tokens' | 'cost_usd';
  window: 'minute' | 'day' | 'month';
  limit: number;
}

export interface PriceEntry {
  provider: string;
  model: string;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
}

export interface PolicyContext {
  workspaceId: string;
  keyId?: string;
  rules: CompiledRuleLike[];
  prices: PriceEntry[];
}

const MINUTE_MS = 60000;

function dayWindow(now: number) {
  const start = Math.floor(now / 86400000) * 86400000;
  return { start, end: start + 86400000 };
}

function monthWindow(now: number) {
  const d = new Date(now);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return { start, end };
}

function counterKey(pc: PolicyContext, rule: CompiledRuleLike) {
  const entityId = rule.scope === 'key' ? pc.keyId ?? '' : pc.workspaceId;
  return `${pc.workspaceId}:${rule.scope}:${entityId}:${rule.ruleId}`;
}

function findPrice(prices: PriceEntry[], provider?: string, model?: string) {
  if (!model) return null;
  return (
    prices.find((p) => p.provider === provider && p.model === model) ??
    prices.find((p) => p.model === model) ??
    null
  );
}

function retrySeconds(ms?: number) {
  return ms !== undefined ? Math.ceil(ms / 1000) : undefined;
}

export interface PolicyEnforcerOptions {
  getStore: () => PolicyStateStore | null;
  now?: () => number;
}

export function createPolicyEnforcer(options: PolicyEnforcerOptions) {
  const nowFn = options.now ?? (() => Date.now());

  return async (c: Context, next: any) => {
    const pc = (c as any).get('policyContext') as PolicyContext | undefined;
    const store = options.getStore();
    if (!pc || !store || !pc.rules || pc.rules.length === 0) {
      return next();
    }

    const now = nowFn();
    try {
      for (const rule of pc.rules) {
        if (rule.metric === 'tokens' && rule.window === 'minute') {
          const res = await store.peekTokens(counterKey(pc, rule), {
            limit: rule.limit,
            windowMs: MINUTE_MS,
          });
          if (!res.allowed) {
            return buildLimitExceededResponse({
              type: 'rate_limit_exceeded',
              message: 'Token rate limit exceeded',
              retryAfterSeconds: retrySeconds(res.retryAfterMs),
            });
          }
        } else if (rule.metric === 'cost_usd') {
          const win = rule.window === 'day' ? dayWindow(now) : monthWindow(now);
          const spent = await store.getSpend(counterKey(pc, rule), win.start);
          if (spent >= rule.limit) {
            return buildLimitExceededResponse({
              type: 'budget_exceeded',
              message: `Budget exceeded (${rule.window})`,
              retryAfterSeconds: Math.ceil((win.end - now) / 1000),
            });
          }
        }
      }
      for (const rule of pc.rules) {
        if (rule.metric === 'requests' && rule.window === 'minute') {
          const res = await store.consumeRequest(counterKey(pc, rule), {
            limit: rule.limit,
            windowMs: MINUTE_MS,
          });
          if (!res.allowed) {
            return buildLimitExceededResponse({
              type: 'rate_limit_exceeded',
              message: 'Request rate limit exceeded',
              retryAfterSeconds: retrySeconds(res.retryAfterMs),
            });
          }
        }
      }
    } catch {
      return next();
    }

    await next();

    const meta = (c as any).get('policyUsageMeta') as
      | { provider?: string; model?: string }
      | undefined;
    if (!meta) return;

    const res = c.res;
    if (res.status >= 400) return;
    if (res.headers.get('x-portkey-cache-status') === 'HIT') return;

    const record = async (usage: UsageTotals) => {
      const tokens = usage.promptTokens + usage.completionTokens;
      const price = findPrice(pc.prices || [], meta.provider, meta.model);
      const cost = price
        ? (usage.promptTokens * price.inputCostPerMillion +
            usage.completionTokens * price.outputCostPerMillion) /
          1e6
        : 0;
      const recordNow = nowFn();
      for (const rule of pc.rules) {
        if (rule.metric === 'tokens' && rule.window === 'minute') {
          await store.addTokens(counterKey(pc, rule), tokens, {
            limit: rule.limit,
            windowMs: MINUTE_MS,
          });
        } else if (rule.metric === 'cost_usd' && cost > 0) {
          const win =
            rule.window === 'day'
              ? dayWindow(recordNow)
              : monthWindow(recordNow);
          const ttlMs = Math.max(win.end - recordNow + MINUTE_MS, MINUTE_MS);
          await store.addSpend(counterKey(pc, rule), cost, win.start, ttlMs);
        }
      }
    };

    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream') && res.body) {
      const tapped = tapSseUsage(res.body, (usage) => {
        void record(usage).catch(() => {});
      });
      c.res = new Response(tapped, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    } else {
      try {
        const clone = res.clone();
        const json = await clone.json();
        const usage = extractUsageFromJson(json);
        if (usage) await record(usage);
      } catch {
        // response not JSON / no usage
      }
    }
  };
}

let defaultStore: PolicyStateStore | null = null;

export function setDefaultPolicyStateStore(store: PolicyStateStore | null) {
  defaultStore = store;
}

export const policyEnforcer = createPolicyEnforcer({
  getStore: () => defaultStore,
});
