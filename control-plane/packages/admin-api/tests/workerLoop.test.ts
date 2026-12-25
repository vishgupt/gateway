import { startPublishWorker } from '../src/workerLoop';

describe('startPublishWorker', () => {
  it('runs on interval and stops cleanly', async () => {
    jest.useFakeTimers();
    const run = jest.fn().mockResolvedValue(1);
    const onError = jest.fn();
    const stop = startPublishWorker({ run, intervalMs: 100, onError });
    await jest.advanceTimersByTimeAsync(250);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
    await jest.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('routes errors to onError and keeps running', async () => {
    jest.useFakeTimers();
    const err = new Error('boom');
    const run = jest.fn().mockRejectedValueOnce(err).mockResolvedValue(1);
    const onError = jest.fn();
    const stop = startPublishWorker({ run, intervalMs: 100, onError });
    await jest.advanceTimersByTimeAsync(250);
    expect(onError).toHaveBeenCalledWith(err);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
    jest.useRealTimers();
  });
});
