import { deploymentBundleRedisKey, deploymentRedisKey } from '../src/artifacts';

describe('deployment bundle keys', () => {
  it('builds deployment cache keys', () => {
    expect(deploymentBundleRedisKey('ws1', 5)).toBe('deployment:ws1:5');
    expect(deploymentRedisKey('ws1')).toBe('deployment:ws1');
  });
});
