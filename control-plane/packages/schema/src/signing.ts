import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from 'crypto';
import type { DeploymentBundle, WorkspaceManifest } from './artifacts';

export const MANIFEST_PROTOCOL_VERSION = 2;
export const MANIFEST_SIGNING_DOMAIN = 'manifest-v2\n';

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

export function manifestSha256(manifest: WorkspaceManifest): string {
  return sha256Hex(canonicalJson(manifest));
}

export function bundleSha256(bundle: DeploymentBundle): string {
  return sha256Hex(canonicalJson(bundle));
}

export function verifyDeploymentBundle(
  deployment: Pick<SignedDeployment, 'manifest' | 'bundle'>
): boolean {
  return (
    deployment.bundle.workspaceId === deployment.manifest.workspaceId &&
    bundleSha256(deployment.bundle) === deployment.manifest.bundleSha256
  );
}

function loadPrivateKeyObject(raw: string): KeyObject {
  if (raw.includes('BEGIN')) return createPrivateKey(raw);
  return createPrivateKey({
    key: Buffer.from(raw, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
}

function loadPublicKeyObject(raw: string): KeyObject {
  if (raw.includes('BEGIN')) return createPublicKey(raw);
  return createPublicKey({
    key: Buffer.from(raw, 'base64'),
    format: 'der',
    type: 'spki',
  });
}

export interface ManifestSigningKey {
  keyId: string;
  privateKey: KeyObject;
}

export function loadManifestSigningKey(
  env: Record<string, string | undefined> = process.env
): ManifestSigningKey {
  const keyId = env.MANIFEST_SIGNING_KEY_ID;
  const raw = env.MANIFEST_SIGNING_PRIVATE_KEY;
  if (!keyId || !raw) throw new Error('manifest_signing_key_missing');
  let privateKey: KeyObject;
  try {
    privateKey = loadPrivateKeyObject(raw);
  } catch {
    throw new Error('manifest_signing_key_invalid');
  }
  return { keyId, privateKey };
}

export function signManifest(
  manifest: WorkspaceManifest,
  signing: ManifestSigningKey
): ManifestSignature {
  const payload = Buffer.from(
    `${MANIFEST_SIGNING_DOMAIN}${canonicalJson(manifest)}`
  );
  const value = sign(null, payload, signing.privateKey).toString('base64');
  return { alg: 'ed25519', keyId: signing.keyId, value };
}

export function loadManifestPublicKeys(
  env: Record<string, string | undefined> = process.env
): Record<string, KeyObject> {
  const raw = env.MANIFEST_PUBLIC_KEYS;
  if (!raw) throw new Error('manifest_verification_keys_missing');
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
      keys[keyId] = loadPublicKeyObject(String(value));
    } catch {
      throw new Error(`manifest_verification_key_invalid:${keyId}`);
    }
  }
  return keys;
}

export function verifySignedManifest(
  signed: SignedManifest,
  publicKeys: Record<string, KeyObject>
): { ok: true; manifestSha256: string } | { ok: false; error: string } {
  if (!signed || typeof signed !== 'object')
    return { ok: false, error: 'manifest_missing' };
  const manifest = signed.manifest;
  const signature = signed.signature;
  if (!manifest || typeof manifest !== 'object')
    return { ok: false, error: 'manifest_missing' };
  if (manifest.protocolVersion !== MANIFEST_PROTOCOL_VERSION)
    return { ok: false, error: 'unsupported_protocol_version' };
  if (
    !signature ||
    signature.alg !== 'ed25519' ||
    typeof signature.keyId !== 'string' ||
    typeof signature.value !== 'string'
  ) {
    return { ok: false, error: 'manifest_signature_missing' };
  }
  const publicKey = publicKeys[signature.keyId];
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
  return { ok: true, manifestSha256: manifestSha256(manifest) };
}
