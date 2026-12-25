import { timingSafeEqual } from 'crypto';
import { switchWorkspaceSchema } from '@gateway/control-schema';
import { signAdminToken, type AdminClaims } from '../auth';

const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';
const DEFAULT_WORKSPACE_ID = '00000000-0000-0000-0000-000000000002';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function ttlSeconds(): number {
  const ttlRaw = Number(process.env.ADMIN_SESSION_TTL_SECONDS || 43200);
  return Number.isFinite(ttlRaw) && ttlRaw > 0 ? Math.floor(ttlRaw) : 43200;
}

type PoolLike = { query: (sql: string, params?: any[]) => Promise<any> };

async function resolveClaims(
  pool: PoolLike
): Promise<{ claims?: AdminClaims }> {
  const orgEnv = process.env.ADMIN_ORG_ID;
  const wsEnv = process.env.ADMIN_WORKSPACE_ID;
  const role = ((process.env.ADMIN_ROLE as AdminClaims['role']) ||
    'org_admin') as AdminClaims['role'];
  if (orgEnv && wsEnv) {
    const ws = await pool.query(
      'SELECT id, org_id FROM workspaces WHERE id = $1',
      [wsEnv]
    );
    if (ws.rows[0]) {
      return {
        claims: { orgId: ws.rows[0].org_id, workspaceId: ws.rows[0].id, role },
      };
    }
  }
  const first = await pool.query(
    'SELECT id, org_id FROM workspaces ORDER BY created_at LIMIT 1'
  );
  if (first.rows[0]) {
    return {
      claims: {
        orgId: first.rows[0].org_id,
        workspaceId: first.rows[0].id,
        role,
      },
    };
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
      return c.json({ error: 'login_failed' }, 500);
    }
    const token = await signAdminToken(
      resolved.claims,
      undefined,
      ttlSeconds()
    );
    return c.json({ data: { token, auth: resolved.claims } });
  };
}

export function switchHandler(pool: PoolLike) {
  return async (c: any) => {
    const parsed = switchWorkspaceSchema.safeParse(
      await c.req.json().catch(() => ({}))
    );
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const wsRes = await pool.query(
      `SELECT w.id, w.org_id, w.name, o.name AS org_name
       FROM workspaces w JOIN organizations o ON o.id = w.org_id
       WHERE w.id = $1`,
      [parsed.data.workspaceId]
    );
    const ws = wsRes.rows[0];
    if (!ws) return c.json({ error: 'workspace_not_found' }, 404);
    const auth = c.get('auth') as AdminClaims;
    const claims: AdminClaims = {
      orgId: ws.org_id,
      workspaceId: ws.id,
      role: auth?.role ?? 'org_admin',
    };
    const token = await signAdminToken(claims, undefined, ttlSeconds());
    return c.json({
      data: {
        token,
        auth: claims,
        organization: { id: ws.org_id, name: ws.org_name },
        workspace: { id: ws.id, name: ws.name },
      },
    });
  };
}

export function meHandler(pool: PoolLike) {
  return async (c: any) => {
    const auth = c.get('auth') as AdminClaims;
    let organization: { id: string; name: string } | null = null;
    let workspace: { id: string; name: string } | null = null;
    try {
      const res = await pool.query(
        `SELECT w.id, w.name AS workspace_name, o.id AS org_id, o.name AS org_name
         FROM workspaces w JOIN organizations o ON o.id = w.org_id
         WHERE w.id = $1`,
        [auth.workspaceId]
      );
      if (res.rows[0]) {
        organization = { id: res.rows[0].org_id, name: res.rows[0].org_name };
        workspace = { id: res.rows[0].id, name: res.rows[0].workspace_name };
      }
    } catch {
      // ignore lookup errors; return auth only
    }
    return c.json({ auth, organization, workspace });
  };
}
