import { Context } from 'hono';
import { PolicyStateStore } from './stateStore';
import { buildLimitExceededResponse } from './errors';
import { registerUsageRecorder } from '../audit/usageAccounting';
import { markAuditFailure, markAuditPolicy } from '../audit/context';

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
    if (!pc || !pc.rules || pc.rules.length === 0) {
      return next();
    }
    const store = options.getStore();
    if (!store) {
      markAuditPolicy(c, 'allowed');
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
            markAuditPolicy(c, 'rejected', rule.ruleId);
            markAuditFailure(c, 'policy_rejected', 'rate_limit_exceeded');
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
            markAuditPolicy(c, 'rejected', rule.ruleId);
            markAuditFailure(c, 'policy_rejected', 'budget_exceeded');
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
            markAuditPolicy(c, 'rejected', rule.ruleId);
            markAuditFailure(c, 'policy_rejected', 'rate_limit_exceeded');
            return buildLimitExceededResponse({
              type: 'rate_limit_exceeded',
              message: 'Request rate limit exceeded',
              retryAfterSeconds: retrySeconds(res.retryAfterMs),
            });
          }
        }
      }
    } catch {
      markAuditPolicy(c, 'allowed');
      return next();
    }

    const hasUsageRules = pc.rules.some(
      (rule) => rule.metric === 'tokens' || rule.metric === 'cost_usd'
    );
    if (hasUsageRules) {
      registerUsageRecorder(c, async (usage, costUsd) => {
        if (!usage) return;
        try {
          const tokens = usage.promptTokens + usage.completionTokens;
          const recordNow = nowFn();
          for (const rule of pc.rules) {
            if (rule.metric === 'tokens' && rule.window === 'minute') {
              await store.addTokens(counterKey(pc, rule), tokens, {
                limit: rule.limit,
                windowMs: MINUTE_MS,
              });
            } else if (rule.metric === 'cost_usd' && costUsd > 0) {
              const win =
                rule.window === 'day'
                  ? dayWindow(recordNow)
                  : monthWindow(recordNow);
              const ttlMs = Math.max(
                win.end - recordNow + MINUTE_MS,
                MINUTE_MS
              );
              await store.addSpend(
                counterKey(pc, rule),
                costUsd,
                win.start,
                ttlMs
              );
            }
          }
        } catch {}
      });
    }

    if (pc.rules.length > 0) {
      markAuditPolicy(c, 'allowed');
    }
    await next();
  };
}

let defaultStore: PolicyStateStore | null = null;

export function setDefaultPolicyStateStore(store: PolicyStateStore | null) {
  defaultStore = store;
}

export async function closeDefaultPolicyStateStore(): Promise<void> {
  const store = defaultStore as
    | (PolicyStateStore & { close?: () => Promise<void> })
    | null;
  defaultStore = null;
  if (store && typeof store.close === 'function') {
    await store.close().catch(() => {});
  }
}

export const policyEnforcer = createPolicyEnforcer({
  getStore: () => defaultStore,
});
