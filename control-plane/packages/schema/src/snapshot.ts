import { decryptJson } from './crypto';
import { compileRoutingConfig, compileKey } from './compilers';
import { compileGatewaySettings, compilePrices } from './compilers';
import { effectivePolicyRules } from './policies';
import { resolveGatewaySettings } from './gatewaySettings';
import type {
  DeploymentBundle,
  RoutingConfigBundleEntry,
  KeyBundleEntry,
  GatewaySettingsBundleEntry,
  PriceBundleEntry,
} from './artifacts';

export interface WorkspaceSnapshot {
  workspace_id: string;
  draft_revision?: number;
  org_draft_revision?: number;
  global_draft_revision?: number;
  org_gateway_settings?: Record<string, any>;
  workspace_gateway_settings?: Record<string, any>;
  providers: any[];
  routing_configs: any[];
  guardrails: any[];
  policies: any[];
  api_keys: any[];
  model_prices: any[];
}

function findGuardrail(
  snapshot: WorkspaceSnapshot,
  ref: string
): any | undefined {
  return snapshot.guardrails.find(
    (g) =>
      (g.slug === ref || g.id === ref) && (g.status ?? 'active') === 'active'
  );
}

function guardrailToHook(guardrail: any, overrides: any = {}) {
  const actions =
    guardrail.actions && typeof guardrail.actions === 'object'
      ? guardrail.actions
      : {};
  const hook: Record<string, any> = {
    ...actions,
    id: overrides.id ?? guardrail.slug,
    type: overrides.type ?? 'guardrail',
    checks: guardrail.checks ?? [],
  };
  if (hook.deny === undefined) hook.deny = true;
  for (const key of [
    'deny',
    'async',
    'on_fail',
    'on_success',
    'soft_deny_200',
    'sequential',
  ]) {
    if (overrides[key] !== undefined) hook[key] = overrides[key];
  }
  return hook;
}

function resolveGuardrailRef(snapshot: WorkspaceSnapshot, ref: any) {
  if (typeof ref === 'string') {
    const guardrail = findGuardrail(snapshot, ref);
    if (!guardrail) throw new Error(`guardrail_not_found:${ref}`);
    return guardrailToHook(guardrail);
  }
  if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
    if (Array.isArray(ref.checks)) return ref;
    const key =
      typeof ref.guardrail === 'string'
        ? ref.guardrail
        : typeof ref.id === 'string'
          ? ref.id
          : null;
    if (key) {
      const guardrail = findGuardrail(snapshot, key);
      if (!guardrail) throw new Error(`guardrail_not_found:${key}`);
      return guardrailToHook(guardrail, ref);
    }
  }
  throw new Error('invalid_hook_reference');
}

function resolveGuardrailsForConfig(
  rawConfig: Record<string, any>,
  snapshot: WorkspaceSnapshot
): Record<string, any> {
  const config = JSON.parse(JSON.stringify(rawConfig ?? {}));

  const isRefObject = (item: any) =>
    item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    !Array.isArray(item.checks) &&
    (typeof item.guardrail === 'string' ||
      (typeof item.id === 'string' &&
        findGuardrail(snapshot, item.id) !== undefined));

  const process = (items: any, mode: 'hook' | 'guardrail') => {
    const output: any[] = [];
    const kept: any[] = [];
    if (!Array.isArray(items)) return { output, kept, present: false };
    for (const item of items) {
      if (typeof item === 'string' || isRefObject(item)) {
        output.push(resolveGuardrailRef(snapshot, item));
      } else if (mode === 'hook') {
        if (item && typeof item === 'object' && Array.isArray(item.checks)) {
          output.push(item);
        } else {
          throw new Error(
            `guardrail_not_found:${
              typeof item?.id === 'string' ? item.id : 'unknown'
            }`
          );
        }
      } else {
        kept.push(item);
      }
    }
    return { output, kept, present: true };
  };

  const beforeProc = process(config.before_request_hooks, 'hook');
  const inputProc = process(config.input_guardrails, 'guardrail');
  if (beforeProc.present || inputProc.present) {
    const hooks = [...beforeProc.output, ...inputProc.output];
    if (hooks.length > 0) config.before_request_hooks = hooks;
    else delete config.before_request_hooks;
    if (inputProc.kept.length > 0) config.input_guardrails = inputProc.kept;
    else delete config.input_guardrails;
  }

  const afterProc = process(config.after_request_hooks, 'hook');
  const outputProc = process(config.output_guardrails, 'guardrail');
  if (afterProc.present || outputProc.present) {
    const hooks = [...afterProc.output, ...outputProc.output];
    if (hooks.length > 0) config.after_request_hooks = hooks;
    else delete config.after_request_hooks;
    if (outputProc.kept.length > 0) config.output_guardrails = outputProc.kept;
    else delete config.output_guardrails;
  }

  return config;
}

export async function compileRoutingConfigFromSnapshot(
  snapshot: WorkspaceSnapshot,
  routingConfigId: string
): Promise<RoutingConfigBundleEntry | null> {
  const row = snapshot.routing_configs.find((c) => c.id === routingConfigId);
  if (!row) return null;
  const config = resolveGuardrailsForConfig(row.config ?? {}, snapshot);
  const providerLookup = async (slug: string) => {
    const stripped = slug.startsWith('@') ? slug.slice(1) : slug;
    const provider = snapshot.providers.find(
      (p) =>
        p.status === 'active' &&
        (p.slug === slug || p.slug === `@${slug}` || p.slug === stripped)
    );
    if (!provider) return null;
    return {
      providerType: provider.provider_type as string,
      credentials: decryptJson<Record<string, any>>(
        provider.credentials_ciphertext
      ),
    };
  };
  return compileRoutingConfig({
    config,
    providerLookup,
  });
}

export function compileKeyFromSnapshot(
  snapshot: WorkspaceSnapshot,
  keyId: string
): KeyBundleEntry | null {
  const key = snapshot.api_keys.find((k) => k.id === keyId);
  if (!key) return null;
  const { workspaceRules, keyRules } = effectivePolicyRules(
    snapshot.policies,
    snapshot.api_keys.map((k) => k.id)
  );
  return compileKey({
    keyId: key.id,
    keyHash: key.key_hash ?? '',
    status: key.status === 'active' ? 'active' : 'revoked',
    scopes: key.scopes ?? [],
    defaultRoutingConfigId: key.default_routing_config_id ?? null,
    expiresAt: key.expires_at ? new Date(key.expires_at).toISOString() : null,
    policies: { rules: [...(keyRules[key.id] ?? []), ...workspaceRules] },
  });
}

export function compileGatewaySettingsFromSnapshot(
  snapshot: WorkspaceSnapshot
): GatewaySettingsBundleEntry {
  const { workspaceRules } = effectivePolicyRules(
    snapshot.policies,
    snapshot.api_keys.map((k) => k.id)
  );
  return compileGatewaySettings({
    gatewaySettings: resolveGatewaySettings(
      snapshot.org_gateway_settings,
      snapshot.workspace_gateway_settings
    ),
    policies: { rules: workspaceRules },
  });
}

export function compilePricesFromSnapshot(
  snapshot: WorkspaceSnapshot
): PriceBundleEntry[] {
  return compilePrices({ prices: snapshot.model_prices });
}

export async function compileDeploymentBundleFromSnapshot(
  snapshot: WorkspaceSnapshot
): Promise<DeploymentBundle> {
  const routingConfigs: Record<string, RoutingConfigBundleEntry> = {};
  for (const cfg of snapshot.routing_configs) {
    const entry = await compileRoutingConfigFromSnapshot(snapshot, cfg.id);
    if (!entry) throw new Error(`routing_config_not_found:${cfg.id}`);
    routingConfigs[cfg.id] = entry;
  }
  const keys: Record<string, KeyBundleEntry> = {};
  for (const key of snapshot.api_keys) {
    const entry = compileKeyFromSnapshot(snapshot, key.id);
    if (!entry) throw new Error(`api_key_not_found:${key.id}`);
    keys[key.id] = entry;
  }
  return {
    schemaVersion: 1,
    workspaceId: snapshot.workspace_id,
    routingConfigs,
    keys,
    gatewaySettings: compileGatewaySettingsFromSnapshot(snapshot),
    prices: compilePricesFromSnapshot(snapshot),
  };
}
