import { timingSafeEqual } from 'crypto';
import { signAdminToken, type AdminClaims } from '../auth';

const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';
const DEFAULT_WORKSPACE_ID = '00000000-0000-0000-0000-000000000002';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

type PoolLike = { query: (sql: string, params?: any[]) => Promise<any> };

async function resolveClaims(
  pool: PoolLike
): Promise<{ claims?: AdminClaims; error?: string }> {
  const orgEnv = process.env.ADMIN_ORG_ID;
  const wsEnv = process.env.ADMIN_WORKSPACE_ID;
  const role = ((process.env.ADMIN_ROLE as AdminClaims['role']) ||
    'org_admin') as AdminClaims['role'];
  if (orgEnv && wsEnv) {
    const ws = await pool.query('SELECT id FROM workspaces WHERE id = $1', [
      wsEnv,
    ]);
    if (!ws.rows[0]) return { error: 'admin_workspace_not_found' };
    return { claims: { orgId: orgEnv, workspaceId: wsEnv, role } };
  }
  await pool.query(
    "INSERT INTO organizations (id, name) VALUES ($1, 'Default Organization') ON CONFLICT (id) DO NOTHING",
    [DEFAULT_ORG_ID]
  );
  await pool.query(
    "INSERT INTO workspaces (id, org_id, name) VALUES ($1, $2, 'Default Workspace') ON CONFLICT (id) DO NOTHING",
    [DEFAULT_WORKSPACE_ID, DEFAULT_ORG_ID]
  );
  return {
    claims: { orgId: DEFAULT_ORG_ID, workspaceId: DEFAULT_WORKSPACE_ID, role },
  };
}

export function loginHandler(pool: PoolLike) {
  return async (c: any) => {
    const expected = process.env.ADMIN_CONSOLE_PASSWORD;
    if (!expected) return c.json({ error: 'login_not_configured' }, 503);
    const body = (await c.req.json().catch(() => ({}))) as any;
    if (
      typeof body?.password !== 'string' ||
      !safeEqual(body.password, expected)
    ) {
      return c.json({ error: 'invalid_credentials' }, 401);
    }
    const resolved = await resolveClaims(pool);
    if (!resolved.claims) {
      return c.json({ error: resolved.error }, 500);
    }
    const ttlRaw = Number(process.env.ADMIN_SESSION_TTL_SECONDS || 43200);
    const ttlSeconds =
      Number.isFinite(ttlRaw) && ttlRaw > 0 ? Math.floor(ttlRaw) : 43200;
    const token = await signAdminToken(resolved.claims, undefined, ttlSeconds);
    return c.json({ data: { token, auth: resolved.claims } });
  };
}
