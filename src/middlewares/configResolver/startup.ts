import { loadPublicKeys } from './protocol';

export function validateControlPlaneStartupConfig(
  env: Record<string, string | undefined> = (globalThis as any)?.process?.env ??
    {}
): void {
  if (!env.CONFIG_SERVICE_URL?.trim()) {
    throw new Error('CONFIG_SERVICE_URL is required');
  }
  if (!env.MANIFEST_PUBLIC_KEYS?.trim()) {
    throw new Error('MANIFEST_PUBLIC_KEYS is required');
  }
  try {
    loadPublicKeys();
  } catch (err: any) {
    throw new Error(err?.message ?? 'invalid manifest public keys');
  }
}
