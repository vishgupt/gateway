import {
  artifactRedisKey,
  manifestRedisKey,
  deploymentRedisKey,
  artifactRefId,
} from '../src/artifacts';

describe('artifact keys', () => {
  it('builds redis keys', () => {
    expect(artifactRedisKey('rcfg', 'c1', 3)).toBe('artifact:rcfg:c1@3');
    expect(artifactRedisKey('key', 'k1', 2)).toBe('artifact:key:k1@2');
    expect(artifactRedisKey('gs', 'ws1', 5)).toBe('artifact:gs:ws1@5');
    expect(artifactRedisKey('price', 'ws1', 2)).toBe('artifact:price:ws1@2');
    expect(manifestRedisKey('ws1', 5)).toBe('manifest:ws1:5');
    expect(deploymentRedisKey('ws1')).toBe('deployment:ws1');
    expect(artifactRefId({ type: 'rcfg', id: 'c1', version: 3 })).toBe(
      'rcfg:c1:3'
    );
  });
});
