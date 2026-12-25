export const WINDOWS_BY_METRIC: Record<string, string[]> = {
  requests: ['minute'],
  tokens: ['minute'],
  cost_usd: ['day', 'month'],
};

export interface PolicyRuleDraft {
  metric: string;
  window: string;
  limit_amount: number;
}

export function validatePolicyRules(rules: PolicyRuleDraft[]): string | null {
  if (!rules.length) return 'Add at least one rule';
  const seen = new Set<string>();
  for (const r of rules) {
    if (!WINDOWS_BY_METRIC[r.metric]?.includes(r.window)) {
      return `Unsupported combination: ${r.metric}/${r.window}`;
    }
    if (!(r.limit_amount > 0)) return 'Limit must be greater than 0';
    const key = `${r.metric}:${r.window}`;
    if (seen.has(key)) return 'Duplicate metric/window rule';
    seen.add(key);
  }
  return null;
}
