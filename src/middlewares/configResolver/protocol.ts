import { createHash, createPublicKey, verify, type KeyObject } from 'crypto';

export const PROTOCOL_VERSION = 2;
export const MANIFEST_SIGNING_DOMAIN = 'manifest-v2\n';

export interface CompiledPolicyRule {
  ruleId: string;
  policyId: string;
  scope: 'key' | 'workspace';
  metric: 'requests' | 'tokens' | 'cost_usd';
  window: 'minute' | 'day' | 'month';
  limit: number;
}

export interface CompiledPolicies {
  rules: CompiledPolicyRule[];
}

export interface RoutingConfigBundleEntry {
  config: Record<string, any>;
}

export interface KeyBundleEntry {
  keyId: string;
  keyHash: string;
  status: 'active' | 'revoked';
  scopes: string[];
  defaultRoutingConfigId: string | null;
  expiresAt: string | null;
  policies: CompiledPolicies;
}

export interface GatewaySettingsBundleEntry {
  gatewaySettings: Record<string, any>;
  policies: CompiledPolicies;
}

export interface PriceBundleEntry {
  provider: string;
  model: string;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
}

export interface DeploymentBundle {
  schemaVersion: 1;
  workspaceId: string;
  routingConfigs: Record<string, RoutingConfigBundleEntry>;
  keys: Record<string, KeyBundleEntry>;
  gatewaySettings: GatewaySettingsBundleEntry;
  prices: PriceBundleEntry[];
}

export interface WorkspaceManifest {
  protocolVersion: 2;
  workspaceId: string;
  version: number;
  bundleSha256: string;
}

export interface ManifestSignature {
  alg: 'ed25519';
  keyId: string;
  value: string;
}

export interface SignedManifest {
  manifest: WorkspaceManifest;
  signature: ManifestSignature;
}

export interface SignedDeployment extends SignedManifest {
  bundle: DeploymentBundle;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

let cachedRawKeys: string | undefined;
let cachedKeys: Record<string, KeyObject> | null = null;

export function loadPublicKeys(): Record<string, KeyObject> {
  const raw =
    (globalThis as any)?.process?.env?.MANIFEST_PUBLIC_KEYS ||
    process.env.MANIFEST_PUBLIC_KEYS;
  if (!raw) throw new Error('manifest_verification_keys_missing');
  if (raw === cachedRawKeys && cachedKeys) return cachedKeys;
  let parsed: Record<string, string>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('manifest_verification_keys_invalid');
  }
  if (!parsed || typeof parsed !== 'object' || !Object.keys(parsed).length) {
    throw new Error('manifest_verification_keys_missing');
  }
  const keys: Record<string, KeyObject> = {};
  for (const [keyId, value] of Object.entries(parsed)) {
    try {
      const rawValue = String(value);
      keys[keyId] = rawValue.includes('BEGIN')
        ? createPublicKey(rawValue)
        : createPublicKey({
            key: Buffer.from(rawValue, 'base64'),
            format: 'der',
            type: 'spki',
          });
    } catch {
      throw new Error(`manifest_verification_key_invalid:${keyId}`);
    }
  }
  cachedRawKeys = raw;
  cachedKeys = keys;
  return keys;
}

export function verifySignedManifest(
  signed: SignedManifest,
  expected: { workspaceId: string; version: number }
): { ok: true; manifestSha256: string } | { ok: false; error: string } {
  if (!signed || typeof signed !== 'object')
    return { ok: false, error: 'manifest_missing' };
  const manifest = signed.manifest;
  const signature = signed.signature;
  if (!manifest || typeof manifest !== 'object')
    return { ok: false, error: 'manifest_missing' };
  if (manifest.protocolVersion !== PROTOCOL_VERSION)
    return { ok: false, error: 'unsupported_protocol_version' };
  if (
    manifest.workspaceId !== expected.workspaceId ||
    manifest.version !== expected.version
  ) {
    return { ok: false, error: 'manifest_identity_mismatch' };
  }
  if (
    !signature ||
    signature.alg !== 'ed25519' ||
    typeof signature.keyId !== 'string' ||
    typeof signature.value !== 'string'
  ) {
    return { ok: false, error: 'manifest_signature_missing' };
  }
  let keys: Record<string, KeyObject>;
  try {
    keys = loadPublicKeys();
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'manifest_verification_failed' };
  }
  const publicKey = keys[signature.keyId];
  if (!publicKey) return { ok: false, error: 'manifest_key_unknown' };
  const payload = Buffer.from(
    `${MANIFEST_SIGNING_DOMAIN}${canonicalJson(manifest)}`
  );
  let valid = false;
  try {
    valid = verify(
      null,
      payload,
      publicKey,
      Buffer.from(signature.value, 'base64')
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: 'manifest_signature_invalid' };
  return {
    ok: true,
    manifestSha256: sha256Hex(canonicalJson(manifest)),
  };
}

export function verifyDeploymentBundle(
  deployment: Pick<SignedDeployment, 'manifest' | 'bundle'>
): boolean {
  return (
    deployment.bundle?.workspaceId === deployment.manifest.workspaceId &&
    sha256Hex(canonicalJson(deployment.bundle)) ===
      deployment.manifest.bundleSha256
  );
}
