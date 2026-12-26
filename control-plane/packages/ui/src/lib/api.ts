import type {
  ApiKeyRecord,
  Claims,
  RoutingConfigRecord,
  RoutingConfigVersion,
  Enforcements,
  MeResponse,
  ModelPrice,
  Organization,
  Policy,
  Provider,
  ReleaseSummary,
  SwitchResult,
  Workspace,
} from './types';

const TOKEN_KEY = 'portkey_admin_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  status: number;
  issues?: any[];
  constructor(status: number, message: string, issues?: any[]) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: any
): Promise<T> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (res.status === 401) {
    setToken(null);
    onUnauthorized?.();
    throw new ApiError(401, payload?.error ?? 'unauthorized');
  }
  if (!res.ok) {
    const message =
      payload?.error ?? payload?.message ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, String(message), payload?.issues);
  }
  return (payload?.data ?? payload) as T;
}

export const api = {
  login: (password: string) =>
    request<{ token: string; auth: Claims }>('POST', '/v1/admin/auth/login', {
      password,
    }),
  me: () => request<MeResponse>('GET', '/v1/admin/me'),

  switchWorkspace: (workspaceId: string) =>
    request<SwitchResult>('POST', '/v1/admin/auth/switch', { workspaceId }),

  organizations: {
    list: () => request<Organization[]>('GET', '/v1/admin/organizations'),
    create: (input: { name: string; initialWorkspaceName?: string }) =>
      request<{ organization: Organization; workspace?: Workspace }>(
        'POST',
        '/v1/admin/organizations',
        input
      ),
    update: (id: string, input: { name: string }) =>
      request<Organization>('PATCH', `/v1/admin/organizations/${id}`, input),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/organizations/${id}`),
  },

  workspaces: {
    list: (orgId?: string) =>
      request<Workspace[]>(
        'GET',
        orgId
          ? `/v1/admin/workspaces?orgId=${encodeURIComponent(orgId)}`
          : '/v1/admin/workspaces'
      ),
    create: (input: { orgId: string; name: string }) =>
      request<Workspace>('POST', '/v1/admin/workspaces', input),
    update: (id: string, input: { name: string }) =>
      request<Workspace>('PATCH', `/v1/admin/workspaces/${id}`, input),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/workspaces/${id}`),
  },

  providers: {
    list: () => request<Provider[]>('GET', '/v1/admin/providers'),
    create: (input: any) =>
      request<Provider>('POST', '/v1/admin/providers', input),
    update: (id: string, input: any) =>
      request<Provider>('PATCH', `/v1/admin/providers/${id}`, input),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/providers/${id}`),
  },

  routingConfigs: {
    list: () =>
      request<RoutingConfigRecord[]>('GET', '/v1/admin/routing-configs'),
    get: (id: string) =>
      request<RoutingConfigRecord>('GET', `/v1/admin/routing-configs/${id}`),
    create: (input: any) =>
      request<RoutingConfigRecord>('POST', '/v1/admin/routing-configs', input),
    update: (id: string, input: any) =>
      request<RoutingConfigRecord>(
        'PATCH',
        `/v1/admin/routing-configs/${id}`,
        input
      ),
    remove: (id: string) =>
      request<{ deleted: boolean }>(
        'DELETE',
        `/v1/admin/routing-configs/${id}`
      ),
    versions: (id: string) =>
      request<RoutingConfigVersion[]>(
        'GET',
        `/v1/admin/routing-configs/${id}/versions`
      ),
  },

  apiKeys: {
    list: () => request<ApiKeyRecord[]>('GET', '/v1/admin/api-keys'),
    create: (input: any) =>
      request<ApiKeyRecord>('POST', '/v1/admin/api-keys', input),
    update: (id: string, input: any) =>
      request<ApiKeyRecord>('PATCH', `/v1/admin/api-keys/${id}`, input),
    rotate: (id: string) =>
      request<ApiKeyRecord>('POST', `/v1/admin/api-keys/${id}/rotate`),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/api-keys/${id}`),
  },

  policies: {
    list: () => request<Policy[]>('GET', '/v1/admin/policies'),
    create: (input: any) =>
      request<Policy>('POST', '/v1/admin/policies', input),
    update: (id: string, input: any) =>
      request<Policy>('PATCH', `/v1/admin/policies/${id}`, input),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/policies/${id}`),
    bind: (id: string, input: { entityType: string; entityId: string }) =>
      request<{ bound: boolean }>(
        'POST',
        `/v1/admin/policies/${id}/bindings`,
        input
      ),
    unbind: (id: string, input: { entityType: string; entityId: string }) =>
      request<{ unbound: boolean }>(
        'DELETE',
        `/v1/admin/policies/${id}/bindings`,
        input
      ),
  },

  modelPrices: {
    list: () => request<ModelPrice[]>('GET', '/v1/admin/model-prices'),
    create: (input: any) =>
      request<ModelPrice>('POST', '/v1/admin/model-prices', input),
    update: (id: string, input: any) =>
      request<ModelPrice>('PATCH', `/v1/admin/model-prices/${id}`, input),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/model-prices/${id}`),
  },

  enforcements: {
    get: () => request<Enforcements>('GET', '/v1/admin/enforcements'),
    put: (input: Enforcements) =>
      request<Enforcements>('PUT', '/v1/admin/enforcements', input),
  },

  releases: {
    list: () => request<ReleaseSummary[]>('GET', '/v1/admin/releases'),
  },
  rollback: (release: number) =>
    request<{ release: number; manifest: any }>('POST', '/v1/admin/rollback', {
      release,
    }),
};
