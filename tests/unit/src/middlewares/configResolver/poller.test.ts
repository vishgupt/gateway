import { startWorkspacePoller } from '../../../../../src/middlewares/configResolver/poller';

describe('startWorkspacePoller', () => {
  it('polls immediately and uses the normal interval when ready', async () => {
    jest.useFakeTimers();
    const pollDue = jest.fn().mockResolvedValue(undefined);
    const isDirectoryReady = jest.fn().mockResolvedValue(true);
    const stop = startWorkspacePoller({
      syncer: { pollDue, isDirectoryReady } as any,
      ctx: { baseUrl: 'http://cs.local' },
      intervalMs: 1000,
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(pollDue).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2500);
    expect(pollDue).toHaveBeenCalledTimes(3);
    stop();
    await jest.advanceTimersByTimeAsync(3000);
    expect(pollDue).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });

  it('backs off while the directory is not ready', async () => {
    jest.useFakeTimers();
    let ready = false;
    const pollDue = jest.fn().mockResolvedValue(undefined);
    const isDirectoryReady = jest.fn(async () => ready);
    const stop = startWorkspacePoller({
      syncer: { pollDue, isDirectoryReady } as any,
      ctx: { baseUrl: 'http://cs.local' },
      intervalMs: 10000,
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(pollDue).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1000);
    expect(pollDue).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(2000);
    expect(pollDue).toHaveBeenCalledTimes(3);

    ready = true;
    await jest.advanceTimersByTimeAsync(4000);
    expect(pollDue).toHaveBeenCalledTimes(4);
    await jest.advanceTimersByTimeAsync(10000);
    expect(pollDue).toHaveBeenCalledTimes(5);
    stop();
    jest.useRealTimers();
  });
});
