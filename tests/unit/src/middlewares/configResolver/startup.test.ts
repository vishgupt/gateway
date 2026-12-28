import { validateControlPlaneStartupConfig } from '../../../../../src/middlewares/configResolver/startup';
import { setupTestSigningEnv } from '../../../../helpers/signing';

describe('validateControlPlaneStartupConfig', () => {
  it('requires CONFIG_SERVICE_URL', () => {
    setupTestSigningEnv();
    expect(() =>
      validateControlPlaneStartupConfig({
        CONFIG_SERVICE_URL: '',
        MANIFEST_PUBLIC_KEYS: process.env.MANIFEST_PUBLIC_KEYS,
      })
    ).toThrow(/CONFIG_SERVICE_URL/);
  });

  it('requires MANIFEST_PUBLIC_KEYS', () => {
    setupTestSigningEnv();
    expect(() =>
      validateControlPlaneStartupConfig({
        CONFIG_SERVICE_URL: 'http://cs.local',
        MANIFEST_PUBLIC_KEYS: '',
      })
    ).toThrow(/MANIFEST_PUBLIC_KEYS/);
  });

  it('accepts valid config service and public keys', () => {
    setupTestSigningEnv();
    expect(() =>
      validateControlPlaneStartupConfig({
        CONFIG_SERVICE_URL: 'http://cs.local',
        MANIFEST_PUBLIC_KEYS: process.env.MANIFEST_PUBLIC_KEYS,
      })
    ).not.toThrow();
  });
});
