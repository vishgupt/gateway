import { Context } from 'hono';

export const enforcementGuard = async (c: Context, next: any) => {
  const gatewaySettings = ((c as any).get('gatewaySettings') ?? {}) as Record<
    string,
    any
  >;
  if (gatewaySettings.gateway_lockout === true) {
    return c.json(
      {
        error: {
          message: 'Workspace is locked',
          type: 'workspace_locked',
          param: null,
          code: '503',
        },
      },
      503
    );
  }
  return next();
};
