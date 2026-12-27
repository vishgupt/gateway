import type { SignedDeployment } from './protocol';

export interface SyncContext {
  baseUrl: string;
  token?: string;
}

export interface SyncReportPayload {
  instanceId: string;
  protocolVersion: number;
  reports: Array<{
    workspaceId: string;
    version: number;
    manifestSha256?: string;
    status: 'applied' | 'failed';
    error?: string | null;
  }>;
}

export interface BootstrapResponseData {
  workspaceId: string;
  version: number;
  keyId?: string;
  deployment: SignedDeployment;
}

export interface ConfigSyncClient {
  bootstrap(
    ctx: SyncContext,
    input: { apiKey?: string; routingConfigId?: string }
  ): Promise<{ status: number; data?: BootstrapResponseData; error?: string }>;
  fetchDeployments(
    ctx: SyncContext,
    workspaceIds: string[]
  ): Promise<Record<string, number>>;
  fetchDeployment(
    ctx: SyncContext,
    workspaceId: string,
    version: number
  ): Promise<SignedDeployment | null>;
  reportSync(ctx: SyncContext, payload: SyncReportPayload): Promise<void>;
}

function headers(ctx: SyncContext) {
  return {
    'content-type': 'application/json',
    ...(ctx.token ? { 'x-config-service-token': ctx.token } : {}),
  };
}

export const httpConfigSyncClient: ConfigSyncClient = {
  async bootstrap(ctx, input) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/bootstrap`,
      { method: 'POST', headers: headers(ctx), body: JSON.stringify(input) }
    );
    if (res.ok) {
      const body: any = await res.json();
      return { status: 200, data: body.data };
    }
    return { status: res.status, error: 'bootstrap_failed' };
  },
  async fetchDeployments(ctx, workspaceIds) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/deployments`,
      {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({ workspaceIds }),
      }
    );
    if (!res.ok) throw new Error('deployments_failed');
    const body: any = await res.json();
    return body.data ?? {};
  },
  async fetchDeployment(ctx, workspaceId, version) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/deployments/${workspaceId}/${version}`,
      { headers: headers(ctx) }
    );
    if (!res.ok) return null;
    const body: any = await res.json();
    return body.data ?? null;
  },
  async reportSync(ctx, payload) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/sync/report`,
      {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok) throw new Error('sync_report_failed');
  },
};
