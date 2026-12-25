import { vi } from 'vitest';

export type MockResponse = { status?: number; body: any };

export function mockFetch(
  handler: (url: string, init?: RequestInit) => MockResponse | Response
) {
  const fn = vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    const result = handler(url, init);
    if (result instanceof Response) return result;
    return new Response(JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

export function jsonBody(init?: RequestInit): any {
  return init?.body ? JSON.parse(String(init.body)) : undefined;
}
