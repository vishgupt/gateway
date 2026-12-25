import { buildLimitExceededResponse } from '../../../../../src/middlewares/policyEnforcer/errors';

describe('buildLimitExceededResponse', () => {
  it('returns OpenAI-style 429 with retry-after', async () => {
    const res = buildLimitExceededResponse({
      type: 'rate_limit_exceeded',
      message: 'slow down',
      retryAfterSeconds: 12.2,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('13');
    const body = await res.json();
    expect(body).toEqual({
      error: {
        message: 'slow down',
        type: 'rate_limit_exceeded',
        param: null,
        code: '429',
      },
    });
  });
});
