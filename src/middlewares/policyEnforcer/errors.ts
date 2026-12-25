export function buildLimitExceededResponse(input: {
  type: 'rate_limit_exceeded' | 'budget_exceeded';
  message: string;
  retryAfterSeconds?: number;
}): Response {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (
    typeof input.retryAfterSeconds === 'number' &&
    Number.isFinite(input.retryAfterSeconds)
  ) {
    headers['retry-after'] = String(
      Math.max(0, Math.ceil(input.retryAfterSeconds))
    );
  }
  return new Response(
    JSON.stringify({
      error: {
        message: input.message,
        type: input.type,
        param: null,
        code: '429',
      },
    }),
    { status: 429, headers }
  );
}
