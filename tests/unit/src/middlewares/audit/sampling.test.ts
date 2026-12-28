import { shouldSampleDebug } from '../../../../../src/middlewares/audit/sampling';

describe('shouldSampleDebug', () => {
  it('never samples when disabled or rate is zero', () => {
    expect(shouldSampleDebug('req-1', 1, false)).toBe(false);
    expect(shouldSampleDebug('req-1', 0, true)).toBe(false);
  });

  it('always samples when enabled and rate is one or omitted', () => {
    expect(shouldSampleDebug('req-1', 1, true)).toBe(true);
    expect(shouldSampleDebug('req-1', undefined, true)).toBe(true);
  });

  it('is deterministic for the same request and rate', () => {
    const values = Array.from({ length: 100 }, (_, i) =>
      shouldSampleDebug(`req-${i}`, 0.25, true)
    );
    expect(
      Array.from({ length: 100 }, (_, i) =>
        shouldSampleDebug(`req-${i}`, 0.25, true)
      )
    ).toEqual(values);
    expect(values.some(Boolean)).toBe(true);
    expect(values.some((value) => !value)).toBe(true);
  });
});
