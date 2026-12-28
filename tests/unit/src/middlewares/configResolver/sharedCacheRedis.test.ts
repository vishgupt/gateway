import { createSharedConfigCache } from '../../../../../src/middlewares/configResolver/sharedCache';

const REDIS_URL = process.env.TEST_REDIS_URL;

describe('SharedConfigCache Redis', () => {
  it('fences stale leaders and keeps version/directories monotonic', async () => {
    if (!REDIS_URL) return;
    const cache = createSharedConfigCache(REDIS_URL);
    const ws = `test-shared-${Date.now()}`;
    try {
      await cache.delete('leader');
      const staleToken = await cache.acquireLeader('pod-a', 1000);
      expect(staleToken).toBeTruthy();
      expect(await cache.acquireLeader('pod-b', 1000)).toBeNull();
      const currentToken = await cache.acquireLeader('pod-a', 1000);
      expect(currentToken).toBeTruthy();
      expect(currentToken).not.toBe(staleToken);

      expect(
        await cache.applyWorkspaceDirectories({
          workspaceId: ws,
          version: 2,
          leaderToken: staleToken!,
          keyEntries: [['h-old', 'k1']],
          configIds: ['cfg-old'],
        })
      ).toBe(false);

      expect(
        await cache.applyWorkspaceDirectories({
          workspaceId: ws,
          version: 2,
          leaderToken: currentToken!,
          keyEntries: [['h-new', 'k2']],
          configIds: ['cfg-new'],
        })
      ).toBe(true);
      expect(await cache.getVersion(ws)).toBe(2);
      expect(await cache.getKeyDirectory('h-new')).toEqual({
        workspaceId: ws,
        keyId: 'k2',
      });
      expect(await cache.getConfigDirectory('cfg-new')).toEqual({
        workspaceId: ws,
      });

      expect(
        await cache.applyWorkspaceDirectories({
          workspaceId: ws,
          version: 1,
          leaderToken: currentToken!,
          keyEntries: [['h-stale', 'k3']],
          configIds: ['cfg-stale'],
        })
      ).toBe(false);
      expect(await cache.getVersion(ws)).toBe(2);
      expect(await cache.getKeyDirectory('h-stale')).toBeNull();

      expect(
        await cache.applyWorkspaceDirectories({
          workspaceId: ws,
          version: 3,
          leaderToken: currentToken!,
          keyEntries: [['h-three', 'k4']],
          configIds: ['cfg-three'],
        })
      ).toBe(true);
      expect(await cache.getVersion(ws)).toBe(3);
      expect(await cache.getKeyDirectory('h-new')).toBeNull();
      expect(await cache.getConfigDirectory('cfg-new')).toBeNull();
      expect(await cache.getKeyDirectory('h-three')).toEqual({
        workspaceId: ws,
        keyId: 'k4',
      });
      expect(
        await cache.setDirectoryReadiness({
          leaderToken: currentToken!,
          ttlMs: 5000,
          syncedAt: 123,
          workspaceCount: 1,
        })
      ).toBe(true);
      expect(await cache.getDirectoryReadiness()).toEqual({
        syncedAt: 123,
        workspaceCount: 1,
      });
      await cache.clearDirectoryReadiness('stale-token');
      expect(await cache.getDirectoryReadiness()).not.toBeNull();
      await cache.clearDirectoryReadiness(currentToken!);
      expect(await cache.getDirectoryReadiness()).toBeNull();

      await cache.deleteWorkspace(ws, currentToken!);
      expect(await cache.getVersion(ws)).toBe(0);
      expect(await cache.getKeyDirectory('h-three')).toBeNull();
    } finally {
      await cache.delete('leader').catch(() => {});
      await cache.close();
    }
  });
});
