import { createHash, generateKeyPairSync, sign } from 'crypto';

const pair = generateKeyPairSync('ed25519');
export const TEST_SIGNING_KEY_ID = 'test-key';
const privateKey = pair.privateKey;
const publicKey = pair.publicKey;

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

export function setupTestSigningEnv() {
  const priv = privateKey
    .export({ type: 'pkcs8', format: 'der' })
    .toString('base64');
  const pub = publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
  process.env.MANIFEST_SIGNING_KEY_ID = TEST_SIGNING_KEY_ID;
  process.env.MANIFEST_SIGNING_PRIVATE_KEY = priv;
  process.env.MANIFEST_PUBLIC_KEYS = JSON.stringify({
    [TEST_SIGNING_KEY_ID]: pub,
  });
}

export function signedTestManifest(manifest: any) {
  const payload = Buffer.from(`manifest-v2\n${canonicalJson(manifest)}`);
  return {
    manifest,
    signature: {
      alg: 'ed25519' as const,
      keyId: TEST_SIGNING_KEY_ID,
      value: sign(null, payload, privateKey).toString('base64'),
    },
  };
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function bundleSha256(bundle: unknown) {
  return sha256Hex(canonicalJson(bundle));
}

export function signedTestDeployment(
  workspaceId: string,
  version: number,
  bundle: any
) {
  const manifest = {
    protocolVersion: 2 as const,
    workspaceId,
    version,
    bundleSha256: bundleSha256(bundle),
  };
  return {
    ...signedTestManifest(manifest),
    bundle,
  };
}

export function testBundle(overrides: Record<string, any> = {}) {
  return {
    schemaVersion: 1 as const,
    workspaceId: 'ws-1',
    routingConfigs: {},
    keys: {},
    gatewaySettings: { gatewaySettings: {}, policies: { rules: [] } },
    prices: [],
    ...overrides,
  };
}
