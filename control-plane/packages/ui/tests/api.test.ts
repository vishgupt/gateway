import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  api,
  ApiError,
  getToken,
  setToken,
  setUnauthorizedHandler,
} from '../src/lib/api';
import { mockFetch } from './mockApi';

describe('api client', () => {
  beforeEach(() => {
    localStorage.clear();
    setUnauthorizedHandler(null);
    vi.restoreAllMocks();
  });

  it('attaches bearer token', async () => {
    setToken('tok');
    const fetchMock = mockFetch(() => ({
      body: { auth: { orgId: 'o', workspaceId: 'w', role: 'org_admin' } },
    }));
    const res = await api.me();
    expect(res.auth.workspaceId).toBe('w');
    const [, init] = fetchMock.mock.calls[0];
    expect((init as any).headers.authorization).toBe('Bearer tok');
  });

  it('parses error payload and issues', async () => {
    mockFetch(() => ({
      status: 400,
      body: { error: 'invalid_input', issues: [{ message: 'bad' }] },
    }));
    await expect(api.providers.create({ slug: '' })).rejects.toMatchObject({
      status: 400,
      message: 'invalid_input',
      issues: [{ message: 'bad' }],
    });
  });

  it('clears token and notifies on 401', async () => {
    setToken('tok');
    const onUnauth = vi.fn();
    setUnauthorizedHandler(onUnauth);
    mockFetch(() => ({
      status: 401,
      body: { error: 'unauthorized' },
    }));
    await expect(api.me()).rejects.toBeInstanceOf(ApiError);
    expect(getToken()).toBeNull();
    expect(onUnauth).toHaveBeenCalled();
  });
});
