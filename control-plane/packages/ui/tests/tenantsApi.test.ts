import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api, setToken, setUnauthorizedHandler } from '../src/lib/api';
import { mockFetch, jsonBody } from './mockApi';

describe('tenant api client', () => {
  beforeEach(() => {
    localStorage.clear();
    setUnauthorizedHandler(null);
    vi.restoreAllMocks();
  });

  it('calls org/workspace and switch endpoints', async () => {
    setToken('tok');
    const fetchMock = mockFetch((url) => {
      if (url === '/v1/admin/organizations')
        return {
          body: {
            data: [
              { id: 'o1', name: 'Acme', createdAt: '', workspaceCount: 1 },
            ],
          },
        };
      if (url === '/v1/admin/workspaces?orgId=o1')
        return {
          body: {
            data: [
              {
                id: 'w1',
                organizationId: 'o1',
                organizationName: 'Acme',
                name: 'Prod',
                createdAt: '',
              },
            ],
          },
        };
      if (url === '/v1/admin/auth/switch')
        return {
          body: {
            data: {
              token: 'new-tok',
              auth: { orgId: 'o1', workspaceId: 'w1', role: 'org_admin' },
              organization: { id: 'o1', name: 'Acme' },
              workspace: { id: 'w1', name: 'Prod' },
            },
          },
        };
      return { body: { data: [] } };
    });

    const orgs = await api.organizations.list();
    expect(orgs[0].workspaceCount).toBe(1);
    const wss = await api.workspaces.list('o1');
    expect(wss[0].name).toBe('Prod');
    const res = await api.switchWorkspace('w1');
    expect(res.token).toBe('new-tok');
    const switchCall = fetchMock.mock.calls.find(
      ([url]) => String(url) === '/v1/admin/auth/switch'
    );
    expect(jsonBody(switchCall?.[1] as RequestInit)).toEqual({
      workspaceId: 'w1',
    });
  });
});
