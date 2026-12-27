import { generateKeyPairSync } from 'crypto';
import {
  canonicalJson,
  manifestSha256,
  sha256Hex,
  signManifest,
  loadManifestPublicKeys,
  verifySignedManifest,
} from '../src/signing';

describe('manifest signing', () => {
  it('canonicalizes, signs and verifies a manifest', () => {
    const pair = generateKeyPairSync('ed25519');
    const signing = {
      keyId: 'k1',
      privateKey: pair.privateKey,
    };
    const publicRaw = pair.publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
    const publicKeys = loadManifestPublicKeys({
      MANIFEST_PUBLIC_KEYS: JSON.stringify({ k1: publicRaw }),
    });
    const manifest: any = {
      protocolVersion: 1,
      workspaceId: 'ws-1',
      version: 2,
      routingConfigs: { c1: { version: 2, sha256: 'abc' } },
      keys: {},
      gatewaySettings: { version: 2, sha256: 'def' },
      prices: { version: 2, sha256: 'ghi' },
    };
    const signed = { manifest, signature: signManifest(manifest, signing) };
    const ok = verifySignedManifest(signed, publicKeys);
    expect(ok).toEqual({
      ok: true,
      manifestSha256: manifestSha256(manifest),
    });
    const tampered = {
      ...signed,
      manifest: { ...manifest, version: 3 },
    };
    expect(verifySignedManifest(tampered, publicKeys)).toEqual({
      ok: false,
      error: 'manifest_signature_invalid',
    });
    const badSig = {
      ...signed,
      signature: { ...signed.signature, value: 'AAAA' },
    };
    expect(verifySignedManifest(badSig, publicKeys)).toEqual({
      ok: false,
      error: 'manifest_signature_invalid',
    });
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      '{"a":{"c":3,"d":2},"b":1}'
    );
    expect(sha256Hex('x')).toHaveLength(64);
  });
});
