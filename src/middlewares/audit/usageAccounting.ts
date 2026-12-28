import { Context } from 'hono';
import { UsageTotals } from '../policyEnforcer/usage';
import { AuditContextState, getAuditContext } from './context';

export interface UsageMeta {
  provider?: string;
  model?: string;
}

export type UsageRecorder = (
  usage: UsageTotals | null,
  costUsd: number
) => void | Promise<void>;

function findPrice(prices: any[], provider?: string, model?: string) {
  if (!model) return null;
  return (
    prices.find((p) => p.provider === provider && p.model === model) ??
    prices.find((p) => p.model === model) ??
    null
  );
}

export function computeUsageCost(
  pc: any,
  provider: string | undefined,
  model: string | undefined,
  usage: UsageTotals | null
): number {
  if (!usage) return 0;
  const price = findPrice(pc?.prices ?? [], provider, model);
  if (!price) return 0;
  return (
    (usage.promptTokens * price.inputCostPerMillion +
      usage.completionTokens * price.outputCostPerMillion) /
    1e6
  );
}

export function registerUsageRecorder(
  c: Context,
  recorder: UsageRecorder
): void {
  const existing =
    ((c as any).get('usageRecorders') as UsageRecorder[] | undefined) ?? [];
  (c as any).set('usageRecorders', [...existing, recorder]);
}

export async function recordObservedUsage(
  c: Context,
  usage: UsageTotals | null,
  meta: UsageMeta = {}
): Promise<void> {
  if (!usage) return;
  const state = getAuditContext(c);
  if (state?.usageRecorded || (c as any).get('usageObserved')) return;
  const pc = (c as any).get('policyContext');
  const policyMeta = (c as any).get('policyUsageMeta') as UsageMeta | undefined;
  const provider = meta.provider ?? policyMeta?.provider;
  const model = meta.model ?? policyMeta?.model;
  const costUsd = computeUsageCost(pc, provider, model, usage);

  (c as any).set('usageObserved', true);
  if (state) {
    state.usageRecorded = true;
    state.usageAvailable = true;
    state.promptTokens = usage.promptTokens;
    state.completionTokens = usage.completionTokens;
    state.costUsd = costUsd;
  }

  const recorders =
    ((c as any).get('usageRecorders') as UsageRecorder[] | undefined) ?? [];
  for (const recorder of recorders) {
    await recorder(usage, costUsd);
  }
}

export type AuditStateForUsage = AuditContextState;
