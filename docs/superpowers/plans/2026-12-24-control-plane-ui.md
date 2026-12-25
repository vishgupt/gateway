# Control Plane UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a React + Vite + Tailwind control-plane SPA (`@gateway/ui`) covering the existing Admin API, with password-login JWT auth and static serving from the Admin API.

**Architecture:** Admin API gains `POST /v1/admin/auth/login` (password → JWT, default org/workspace auto-provision), `GET /v1/admin/releases`, and static SPA serving with fallback. A new workspace package `control-plane/packages/ui` implements an authenticated SPA (shell + 9 pages) using a small typed fetch client and shared in-repo primitives, tested with vitest + Testing Library.

**Tech Stack:** React 18, Vite, TypeScript, Tailwind CSS, react-router-dom, lucide-react, vitest, @testing-library/react, jsdom; Admin API: Hono, pg.

**Spec:** `docs/superpowers/specs/2026-12-24-control-plane-ui-design.md`

## Global Constraints

- No UI for unimplemented features; no placeholders. No visual playground, no org/user management, no prompts/guardrails/analytics UI.
- Auth: `ADMIN_CONSOLE_PASSWORD` login → HS256 JWT (`ADMIN_JWT_SECRET`); TTL `ADMIN_SESSION_TTL_SECONDS` default 43200; default org/workspace IDs `00000000-0000-0000-0000-000000000001` / `00000000-0000-0000-0000-000000000002`.
- Admin API serves SPA at `/` from `UI_DIST_DIR` or `control-plane/packages/ui/dist`; SPA fallback only for non-`/v1/`, non-`/assets/`, non-`/health` GETs; unknown `/v1/admin/*` → JSON 404 `{ error: 'not_found' }`.
- UI token stored in `localStorage` key `portkey_admin_token`; API attaches `Authorization: Bearer`; any 401 clears token and redirects to `/login`.
- Policy rule validation mirrors Zod: allowed pairs are `(requests,minute)`, `(tokens,minute)`, `(cost_usd,day)`, `(cost_usd,month)`; no duplicate metric+window; limit > 0.
- Root Jest must ignore `control-plane/packages/ui` tests (they run under vitest).
- Match repo Prettier formatting (`npm run format:check` includes `.ts/.tsx/.js/.json`).

---

## File Structure

```
control-plane/packages/
  admin-api/
    src/auth.ts                 # signAdminToken gains optional ttlSeconds
    src/routes/auth.ts          # loginHandler + claims resolution/provisioning
    src/routes/releases.ts      # GET /v1/admin/releases
    src/uiStatic.ts             # mountUi(app) static + SPA fallback
    src/app.ts                  # login route before auth middleware; releases; notFound; mountUi
    tests/{login,releasesRoute,uiStatic}.test.ts
  ui/
    package.json, vite.config.ts, tsconfig.json, tailwind.config.js, postcss.config.js, index.html
    src/main.tsx, App.tsx, index.css
    src/lib/{types,api,auth,useLoad,policyRules}.ts(x)
    src/components/{ui,JsonEditor,KeyRevealModal,Layout}.tsx
    src/pages/{Login,Overview,Providers,Configs,ApiKeys,Policies,ModelPrices,Enforcements,Rollback}Page.tsx
    tests/{setup,mockApi,smoke.test,api.test,policyRules.test,login.test,configs.test,apiKeys.test,pages.test}.ts(x)
jest.config.js                  # ignore ui tests
package.json                    # build:ui script
.github/workflows/control_plane_ci.yml  # ui test + build steps
```

---

### Task 1: Admin API login endpoint + JWT TTL + default org/workspace provisioning

**Files:**

- Modify: `control-plane/packages/admin-api/src/auth.ts`
- Create: `control-plane/packages/admin-api/src/routes/auth.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Test: `control-plane/packages/admin-api/tests/login.test.ts`

**Interfaces:**

- Produces: `signAdminToken(claims, overrideSecret?, ttlSeconds = 3600)`; `loginHandler(pool)`; `POST /v1/admin/auth/login` → `{ data: { token, auth: AdminClaims } }`.

- [ ] **Step 1: Update `auth.ts`**

Change `signAdminToken` signature and expiration:

```ts
export async function signAdminToken(
  claims: AdminClaims,
  overrideSecret?: string,
  ttlSeconds: number = 3600
): Promise<string> {
  const secret = overrideSecret ?? process.env.ADMIN_JWT_SECRET;
  if (!secret) throw new Error('ADMIN_JWT_SECRET is not set');
  const now = Math.floor(Date.now() / 1000);
  return signHs256({ ...claims, iat: now, exp: now + ttlSeconds }, secret);
}
```

- [ ] **Step 2: Create `routes/auth.ts`**

```ts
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
```

- [ ] **Step 3: Wire login route in `app.ts` (before auth middleware)**

Add import:

```ts
import { loginHandler } from './routes/auth';
```

Insert after `app.get('/health', ...)` and **before** `app.use('/v1/admin/*', adminAuthMiddleware)`:

```ts
app.post('/v1/admin/auth/login', loginHandler(deps.pool));
```

- [ ] **Step 4: Write test `admin-api/tests/login.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

function decodePayload(token: string) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

describe('admin login', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    if (!DB_URL) return;
    for (const k of [
      'ADMIN_CONSOLE_PASSWORD',
      'ADMIN_ORG_ID',
      'ADMIN_WORKSPACE_ID',
      'ADMIN_ROLE',
      'ADMIN_SESSION_TTL_SECONDS',
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    process.env.ADMIN_CONSOLE_PASSWORD = 'secret';
    delete process.env.ADMIN_ORG_ID;
    delete process.env.ADMIN_WORKSPACE_ID;
    delete process.env.ADMIN_ROLE;
    delete process.env.ADMIN_SESSION_TTL_SECONDS;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    await client.end();
    app = createAdminApp({ pool });
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (pool) await pool.end();
  });

  it('rejects wrong password and missing configuration', async () => {
    if (!DB_URL) return;
    const wrong = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'nope' }),
    });
    expect(wrong.status).toBe(401);

    const saved = process.env.ADMIN_CONSOLE_PASSWORD;
    delete process.env.ADMIN_CONSOLE_PASSWORD;
    const unconfigured = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    process.env.ADMIN_CONSOLE_PASSWORD = saved;
    expect(unconfigured.status).toBe(503);
  });

  it('provisions default org/workspace, issues JWT with TTL and works on /me', async () => {
    if (!DB_URL) return;
    process.env.ADMIN_SESSION_TTL_SECONDS = '60';
    const res = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    delete process.env.ADMIN_SESSION_TTL_SECONDS;
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.auth.workspaceId).toBe('00000000-0000-0000-0000-000000000002');
    const payload = decodePayload(data.token);
    expect(payload.exp - payload.iat).toBe(60);

    const orgs = await pool.query('SELECT id FROM organizations');
    expect(orgs.rows.length).toBe(1);
    const ws = await pool.query('SELECT id FROM workspaces');
    expect(ws.rows.length).toBe(1);

    const me = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${data.token}` },
    });
    expect(me.status).toBe(200);
    expect(((await me.json()) as any).auth.workspaceId).toBe(
      '00000000-0000-0000-0000-000000000002'
    );
  });

  it('uses configured org/workspace claims and errors when workspace missing', async () => {
    if (!DB_URL) return;
    const org = await pool.query(
      "INSERT INTO organizations (name) VALUES ('o2') RETURNING id"
    );
    const ws = await pool.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w2') RETURNING id",
      [org.rows[0].id]
    );
    process.env.ADMIN_ORG_ID = org.rows[0].id;
    process.env.ADMIN_WORKSPACE_ID = ws.rows[0].id;
    process.env.ADMIN_ROLE = 'member';
    const res = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.auth).toEqual({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'member',
    });

    process.env.ADMIN_WORKSPACE_ID = '11111111-1111-1111-1111-111111111111';
    const missing = await app.request('/v1/admin/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret' }),
    });
    expect(missing.status).toBe(500);
    delete process.env.ADMIN_ORG_ID;
    delete process.env.ADMIN_WORKSPACE_ID;
    delete process.env.ADMIN_ROLE;
  });
});
```

- [ ] **Step 5: Run tests**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/login.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add console login endpoint with default workspace provisioning"
```

---

### Task 2: Admin API releases endpoint

**Files:**

- Create: `control-plane/packages/admin-api/src/routes/releases.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Test: `control-plane/packages/admin-api/tests/releasesRoute.test.ts`

**Interfaces:**

- Produces: `GET /v1/admin/releases` → `{ data: Array<{ release, createdAt, configCount, keyCount, hasEnforcements, hasPrices }> }` ordered `release DESC`.

- [ ] **Step 1: Create `routes/releases.ts`**

```ts
import { Hono } from 'hono';
import type { AdminEnv } from '../auth';

export function releaseRoutes(pool: {
  query: (sql: string, params?: any[]) => Promise<any>;
}): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  app.get('/', async (c) => {
    const res = await pool.query(
      'SELECT release, manifest, created_at FROM release_manifests WHERE workspace_id = $1 ORDER BY release DESC',
      [c.get('auth').workspaceId]
    );
    return c.json({
      data: res.rows.map((row: any) => ({
        release: Number(row.release),
        createdAt: row.created_at,
        configCount: Object.keys(row.manifest?.configs ?? {}).length,
        keyCount: Object.keys(row.manifest?.keys ?? {}).length,
        hasEnforcements:
          row.manifest?.enforcements !== null &&
          row.manifest?.enforcements !== undefined,
        hasPrices:
          row.manifest?.prices !== null && row.manifest?.prices !== undefined,
      })),
    });
  });
  return app;
}
```

- [ ] **Step 2: Wire route in `app.ts`**

Import:

```ts
import { releaseRoutes } from './routes/releases';
```

After rollback route:

```ts
app.route('/v1/admin/releases', releaseRoutes(deps.pool));
```

- [ ] **Step 3: Write test `admin-api/tests/releasesRoute.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('releases route', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let wsId: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    wsId = ws.rows[0].id;
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: wsId,
      role: 'org_admin',
    });
    await client.query(
      'INSERT INTO release_manifests (workspace_id, release, manifest) VALUES ($1,1,$2), ($1,2,$3)',
      [
        wsId,
        {
          workspaceId: wsId,
          release: 1,
          configs: { a: 1 },
          keys: {},
          enforcements: null,
          prices: null,
        },
        {
          workspaceId: wsId,
          release: 2,
          configs: { a: 2, b: 2 },
          keys: { k: 2 },
          enforcements: 2,
          prices: 2,
        },
      ]
    );
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('lists releases with manifest summaries ordered desc', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/releases', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.map((d: any) => d.release)).toEqual([2, 1]);
    expect(data[0]).toMatchObject({
      configCount: 2,
      keyCount: 1,
      hasEnforcements: true,
      hasPrices: true,
    });
    expect(data[1]).toMatchObject({
      configCount: 1,
      keyCount: 0,
      hasEnforcements: false,
      hasPrices: false,
    });
  });

  it('requires auth', async () => {
    const res = await app.request('/v1/admin/releases');
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 4: Run tests**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/releasesRoute.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add releases listing endpoint"
```

---

### Task 3: Admin API static SPA serving + JSON notFound + jest ignore UI

**Files:**

- Create: `control-plane/packages/admin-api/src/uiStatic.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Modify: `jest.config.js`
- Test: `control-plane/packages/admin-api/tests/uiStatic.test.ts`

**Interfaces:**

- Produces: `mountUi(app)` serving `UI_DIST_DIR` (default `<cwd>/control-plane/packages/ui/dist`) assets + SPA fallback.

- [ ] **Step 1: Create `uiStatic.ts`**

```ts
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

export function mountUi(app: any): void {
  const distDir =
    process.env.UI_DIST_DIR ??
    resolve(process.cwd(), 'control-plane/packages/ui/dist');
  const indexPath = join(distDir, 'index.html');
  if (!existsSync(indexPath)) return;

  app.use('/assets/*', serveStatic({ root: distDir }));
  app.get('*', (c: any, next: any) => {
    const path = c.req.path;
    if (
      path.startsWith('/v1/') ||
      path.startsWith('/assets/') ||
      path === '/health'
    ) {
      return next();
    }
    return c.html(readFileSync(indexPath, 'utf8'));
  });
}
```

- [ ] **Step 2: Update `app.ts`**

Import `mountUi`:

```ts
import { mountUi } from './uiStatic';
```

After all route registrations (after `app.route('/v1/admin/releases', ...)`):

```ts
app.notFound((c) => c.json({ error: 'not_found' }, 404));
mountUi(app);
```

- [ ] **Step 3: Update root `jest.config.js`**

```js
/** @type {import('ts-jest').JestConfigWithTsJest} **/
export default {
  testEnvironment: 'node',
  transform: {
    '^.+.tsx?$': ['ts-jest', {}],
  },
  moduleNameMapper: {
    '^@gateway/control-schema$':
      '<rootDir>/control-plane/packages/schema/src/index.ts',
    '^@gateway/control-schema/(.*)$':
      '<rootDir>/control-plane/packages/schema/$1',
  },
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/control-plane/packages/ui/',
  ],
  testTimeout: 30000,
};
```

- [ ] **Step 4: Write test `admin-api/tests/uiStatic.test.ts`**

```ts
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';

describe('ui static serving', () => {
  let dir: string;
  let prevDist: string | undefined;

  beforeAll(() => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    dir = mkdtempSync(join(tmpdir(), 'ui-dist-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<html><body>console</body></html>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1);');
    prevDist = process.env.UI_DIST_DIR;
    process.env.UI_DIST_DIR = dir;
  });

  afterAll(() => {
    if (prevDist === undefined) delete process.env.UI_DIST_DIR;
    else process.env.UI_DIST_DIR = prevDist;
    rmSync(dir, { recursive: true, force: true });
  });

  const app = createAdminApp({
    pool: { query: async () => ({ rows: [] }) },
  });

  it('serves index, assets and spa fallback', async () => {
    const root = await app.request('/');
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('console');

    const spa = await app.request('/configs');
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('console');

    const asset = await app.request('/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('console.log(1)');

    const health = await app.request('/health');
    expect(((await health.json()) as any).ok).toBe(true);
  });

  it('returns JSON 404 for unknown admin API routes', async () => {
    const token = await signAdminToken({
      orgId: 'o',
      workspaceId: 'w',
      role: 'org_admin',
    });
    const res = await app.request('/v1/admin/nope', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});
```

- [ ] **Step 5: Run test**

Run: `npx jest control-plane/packages/admin-api/tests/uiStatic.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api jest.config.js
git commit -m "feat(admin-api): serve control plane SPA with static fallback"
```

---

### Task 4: UI package scaffold

**Files:**

- Create: `control-plane/packages/ui/package.json`
- Create: `control-plane/packages/ui/vite.config.ts`
- Create: `control-plane/packages/ui/tsconfig.json`
- Create: `control-plane/packages/ui/tailwind.config.js`
- Create: `control-plane/packages/ui/postcss.config.js`
- Create: `control-plane/packages/ui/index.html`
- Create: `control-plane/packages/ui/src/main.tsx`
- Create: `control-plane/packages/ui/src/App.tsx`
- Create: `control-plane/packages/ui/src/index.css`
- Create: `control-plane/packages/ui/tests/setup.ts`
- Create: `control-plane/packages/ui/tests/smoke.test.ts`

**Interfaces:**

- Produces: workspace package `@gateway/ui` with `dev`, `build` (`tsc --noEmit && vite build`), `test` (`vitest run`).

- [ ] **Step 1: Create package files**

`package.json`:

```json
{
  "name": "@gateway/ui",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "test": "vitest run"
  },
  "dependencies": {
    "lucide-react": "^0.468.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-router-dom": "^6.28.0"
  },
  "devDependencies": {
    "@testing-library/jest-dom": "^6.6.3",
    "@testing-library/react": "^16.1.0",
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.1",
    "@vitejs/plugin-react": "^4.3.4",
    "autoprefixer": "^10.4.20",
    "jsdom": "^25.0.1",
    "postcss": "^8.4.49",
    "tailwindcss": "^3.4.16",
    "typescript": "^5.6.3",
    "vite": "^5.4.11",
    "vitest": "^2.1.8"
  }
}
```

`vite.config.ts`:

```ts
/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/v1/admin': 'http://localhost:8790',
      '/health': 'http://localhost:8790',
    },
  },
  build: { outDir: 'dist' },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    globals: true,
  },
});
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "types": ["vitest/globals", "@testing-library/jest-dom"],
    "noEmit": true
  },
  "include": ["src", "tests"]
}
```

`tailwind.config.js`:

```js
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: { extend: {} },
  plugins: [],
};
```

`postcss.config.js`:

```js
export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
```

`index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Gateway Control Plane</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`src/index.css`:

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

body {
  @apply bg-gray-50 text-gray-900;
}
```

`src/App.tsx` (temporary shell; expanded in Task 7+):

```tsx
export default function App() {
  return <div className="p-8 text-sm">Gateway Control Plane</div>;
}
```

`src/main.tsx`:

```tsx
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

`tests/setup.ts`:

```ts
import '@testing-library/jest-dom/vitest';
```

`tests/smoke.test.ts`:

```ts
import { describe, it, expect } from 'vitest';

describe('ui scaffold', () => {
  it('runs', () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [ ] **Step 2: Install and verify**

Run: `npm install && npm run test -w @gateway/ui && npm run build -w @gateway/ui`
Expected: install links `@gateway/ui`; vitest passes; vite build emits `dist/index.html` and `dist/assets/*`.

- [ ] **Step 3: Commit**

```bash
git add control-plane/packages/ui package-lock.json
git commit -m "feat(ui): scaffold React + Vite + Tailwind control plane package"
```

---

### Task 5: UI library (types, API client, auth, hooks, rule validation) + tests

**Files:**

- Create: `control-plane/packages/ui/src/lib/types.ts`
- Create: `control-plane/packages/ui/src/lib/api.ts`
- Create: `control-plane/packages/ui/src/lib/policyRules.ts`
- Create: `control-plane/packages/ui/src/lib/useLoad.ts`
- Create: `control-plane/packages/ui/src/lib/auth.tsx`
- Create: `control-plane/packages/ui/tests/mockApi.ts`
- Create: `control-plane/packages/ui/tests/api.test.ts`
- Create: `control-plane/packages/ui/tests/policyRules.test.ts`

**Interfaces:**

- Produces:

  - `api` object (`login`, `me`, `providers`, `configs`, `apiKeys`, `policies`, `modelPrices`, `enforcements`, `releases`, `rollback`)
  - `getToken`, `setToken`, `setUnauthorizedHandler`, `ApiError`
  - `AuthProvider`, `useAuth`
  - `useLoad`
  - `WINDOWS_BY_METRIC`, `validatePolicyRules`

- [ ] **Step 1: Create `types.ts`**

```ts
export interface Claims {
  orgId: string;
  workspaceId: string;
  role: 'org_admin' | 'workspace_manager' | 'member';
}

export interface Provider {
  id: string;
  workspace_id: string;
  slug: string;
  provider_type: string;
  credentials: Record<string, any>;
  model_access: Record<string, any>;
  status: string;
}

export interface ConfigRecord {
  id: string;
  workspace_id: string;
  slug: string;
  name: string | null;
  current_version_id: string | null;
  current_version_no: number | null;
  config: Record<string, any> | null;
  is_default: boolean;
}

export interface ConfigVersion {
  id: string;
  config_id: string;
  version_no: number;
  config: Record<string, any>;
  published_at: string;
}

export interface ApiKeyRecord {
  id: string;
  workspace_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  default_config_id: string | null;
  status: string;
  expires_at: string | null;
  key?: string;
}

export interface PolicyRuleInput {
  metric: 'requests' | 'tokens' | 'cost_usd';
  window: 'minute' | 'day' | 'month';
  limit_amount: number;
}

export interface Policy {
  id: string;
  workspace_id: string;
  name: string;
  rules: Array<PolicyRuleInput & { id: string }>;
  bindings: Array<{ entity_type: string; entity_id: string }>;
}

export interface ModelPrice {
  id: string;
  workspace_id: string;
  provider: string;
  model: string;
  input_cost_per_million: number;
  output_cost_per_million: number;
}

export interface Enforcements {
  gateway_lockout?: boolean;
  request_timeout_ms?: number;
  cache_ttl_ms?: number;
  debug_log?: boolean;
}

export interface ReleaseSummary {
  release: number;
  createdAt: string;
  configCount: number;
  keyCount: number;
  hasEnforcements: boolean;
  hasPrices: boolean;
}
```

- [ ] **Step 2: Create `api.ts`**

```ts
import type {
  ApiKeyRecord,
  Claims,
  ConfigRecord,
  ConfigVersion,
  Enforcements,
  ModelPrice,
  Policy,
  Provider,
  ReleaseSummary,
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
  me: () => request<{ auth: Claims }>('GET', '/v1/admin/me'),

  providers: {
    list: () => request<Provider[]>('GET', '/v1/admin/providers'),
    create: (input: any) =>
      request<Provider>('POST', '/v1/admin/providers', input),
    update: (id: string, input: any) =>
      request<Provider>('PATCH', `/v1/admin/providers/${id}`, input),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/providers/${id}`),
  },

  configs: {
    list: () => request<ConfigRecord[]>('GET', '/v1/admin/configs'),
    get: (id: string) =>
      request<ConfigRecord>('GET', `/v1/admin/configs/${id}`),
    create: (input: any) =>
      request<ConfigRecord>('POST', '/v1/admin/configs', input),
    update: (id: string, input: any) =>
      request<ConfigRecord>('PATCH', `/v1/admin/configs/${id}`, input),
    remove: (id: string) =>
      request<{ deleted: boolean }>('DELETE', `/v1/admin/configs/${id}`),
    versions: (id: string) =>
      request<ConfigVersion[]>('GET', `/v1/admin/configs/${id}/versions`),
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
```

- [ ] **Step 3: Create `policyRules.ts`**

```ts
export const WINDOWS_BY_METRIC: Record<string, string[]> = {
  requests: ['minute'],
  tokens: ['minute'],
  cost_usd: ['day', 'month'],
};

export interface PolicyRuleDraft {
  metric: string;
  window: string;
  limit_amount: number;
}

export function validatePolicyRules(rules: PolicyRuleDraft[]): string | null {
  if (!rules.length) return 'Add at least one rule';
  const seen = new Set<string>();
  for (const r of rules) {
    if (!WINDOWS_BY_METRIC[r.metric]?.includes(r.window)) {
      return `Unsupported combination: ${r.metric}/${r.window}`;
    }
    if (!(r.limit_amount > 0)) return 'Limit must be greater than 0';
    const key = `${r.metric}:${r.window}`;
    if (seen.has(key)) return 'Duplicate metric/window rule';
    seen.add(key);
  }
  return null;
}
```

- [ ] **Step 4: Create `useLoad.ts`**

```ts
import { useCallback, useEffect, useState } from 'react';

export function useLoad<T>(loader: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    loader()
      .then((result) => setData(result))
      .catch((err) => setError(err?.message ?? 'Request failed'))
      .finally(() => setLoading(false));
  }, deps);

  useEffect(() => {
    reload();
  }, [reload]);

  return { data, error, loading, reload };
}
```

- [ ] **Step 5: Create `auth.tsx`**

```tsx
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { api, getToken, setToken, setUnauthorizedHandler } from './api';
import type { Claims } from './types';

interface AuthContextValue {
  token: string | null;
  auth: Claims | null;
  loading: boolean;
  login: (password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(getToken());
  const [auth, setAuth] = useState<Claims | null>(null);
  const [loading, setLoading] = useState<boolean>(!!getToken());

  const logout = () => {
    setToken(null);
    setTokenState(null);
    setAuth(null);
  };

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setTokenState(null);
      setAuth(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api
      .me()
      .then((res) => setAuth(res.auth))
      .catch(() => {
        logout();
      })
      .finally(() => setLoading(false));
  }, [token]);

  const login = async (password: string) => {
    const res = await api.login(password);
    setToken(res.token);
    setTokenState(res.token);
    setAuth(res.auth);
  };

  return (
    <AuthContext.Provider value={{ token, auth, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
```

- [ ] **Step 6: Create `tests/mockApi.ts`**

```ts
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
```

- [ ] **Step 7: Write tests**

`tests/api.test.ts`:

```ts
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
```

`tests/policyRules.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { validatePolicyRules } from '../src/lib/policyRules';

describe('validatePolicyRules', () => {
  it('accepts valid pairs', () => {
    expect(
      validatePolicyRules([
        { metric: 'requests', window: 'minute', limit_amount: 10 },
        { metric: 'cost_usd', window: 'month', limit_amount: 100 },
      ])
    ).toBeNull();
  });

  it('rejects unsupported pairs, duplicates and non-positive limits', () => {
    expect(
      validatePolicyRules([
        { metric: 'requests', window: 'day', limit_amount: 10 },
      ])
    ).toMatch(/Unsupported/);
    expect(
      validatePolicyRules([
        { metric: 'tokens', window: 'minute', limit_amount: 10 },
        { metric: 'tokens', window: 'minute', limit_amount: 20 },
      ])
    ).toMatch(/Duplicate/);
    expect(
      validatePolicyRules([
        { metric: 'tokens', window: 'minute', limit_amount: 0 },
      ])
    ).toMatch(/greater than 0/);
    expect(validatePolicyRules([])).toMatch(/at least one/);
  });
});
```

- [ ] **Step 8: Run tests**

Run: `npm run test -w @gateway/ui`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add typed API client, auth context, hooks and rule validation"
```

---

### Task 6: UI primitives, editors and layout

**Files:**

- Create: `control-plane/packages/ui/src/components/ui.tsx`
- Create: `control-plane/packages/ui/src/components/JsonEditor.tsx`
- Create: `control-plane/packages/ui/src/components/KeyRevealModal.tsx`
- Create: `control-plane/packages/ui/src/components/Layout.tsx`

**Interfaces:**

- Produces: `Button`, `Input`, `Select`, `Field`, `Toggle`, `Badge`, `ErrorBanner`, `Modal`, `ConfirmDialog`, `PageHeader`, `Card`; `JsonEditor`; `KeyRevealModal`; `Layout`.

- [ ] **Step 1: Create `components/ui.tsx`**

```tsx
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';
import { X } from 'lucide-react';

type ButtonVariant = 'primary' | 'outline' | 'danger';

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  const styles: Record<ButtonVariant, string> = {
    primary: 'bg-gray-900 text-white hover:bg-gray-800',
    outline: 'border border-gray-300 bg-white text-gray-900 hover:bg-gray-50',
    danger: 'bg-red-600 text-white hover:bg-red-500',
  };
  return (
    <button
      className={`inline-flex items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${styles[variant]} ${className}`}
      {...props}
    />
  );
}

export function Input({
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm focus:border-gray-900 focus:outline-none ${className}`}
      {...props}
    />
  );
}

export function Select({
  className = '',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`w-full rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm focus:border-gray-900 focus:outline-none ${className}`}
      {...props}
    />
  );
}

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-gray-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-gray-500">{hint}</span>}
    </label>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export function Badge({
  children,
  tone = 'gray',
}: {
  children: ReactNode;
  tone?: 'gray' | 'green' | 'red' | 'amber';
}) {
  const tones = {
    gray: 'bg-gray-100 text-gray-700',
    green: 'bg-green-100 text-green-700',
    red: 'bg-red-100 text-red-700',
    amber: 'bg-amber-100 text-amber-800',
  };
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export function ErrorBanner({
  message,
  issues,
}: {
  message: string | null;
  issues?: any[];
}) {
  if (!message) return null;
  return (
    <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
      <div>{message}</div>
      {issues?.length ? (
        <ul className="mt-1 list-disc pl-5 text-xs">
          {issues.map((issue: any, idx: number) => (
            <li key={idx}>
              {typeof issue === 'string'
                ? issue
                : issue.message
                  ? `${(issue.path || []).join('.')}: ${issue.message}`
                  : JSON.stringify(issue)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-white p-5 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {children}
        {footer && <div className="mt-5 flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  onConfirm,
  onCancel,
  danger,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
}) {
  return (
    <Modal
      title={title}
      onClose={onCancel}
      footer={
        <>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-sm text-gray-600">{message}</p>
    </Modal>
  );
}

export function PageHeader({
  title,
  action,
}: {
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-4 flex items-center justify-between">
      <h1 className="text-xl font-semibold text-gray-900">{title}</h1>
      {action}
    </div>
  );
}

export function Card({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-lg border border-gray-200 bg-white p-4 ${className}`}
    >
      {children}
    </div>
  );
}
```

- [ ] **Step 2: Create `components/JsonEditor.tsx`**

```tsx
import { useState } from 'react';
import { Button } from './ui';

export function JsonEditor({
  value,
  onChange,
  rows = 8,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  ariaLabel?: string;
}) {
  const [formatError, setFormatError] = useState<string | null>(null);

  const format = () => {
    try {
      onChange(JSON.stringify(JSON.parse(value), null, 2));
      setFormatError(null);
    } catch {
      setFormatError('Invalid JSON');
    }
  };

  return (
    <div>
      <textarea
        aria-label={ariaLabel}
        className="w-full rounded-md border border-gray-300 p-2 font-mono text-xs"
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="mt-1 flex items-center gap-2">
        <Button type="button" variant="outline" onClick={format}>
          Format
        </Button>
        {formatError && (
          <span className="text-xs text-red-600">{formatError}</span>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Create `components/KeyRevealModal.tsx`**

```tsx
import { useState } from 'react';
import { Button, Modal } from './ui';

export function KeyRevealModal({
  title,
  apiKey,
  onClose,
}: {
  title: string;
  apiKey: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <p className="mb-2 text-sm text-gray-600">
        Copy this key now — it will not be shown again.
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded bg-gray-100 p-2 text-xs">
          {apiKey}
        </code>
        <Button
          variant="outline"
          onClick={() => {
            navigator.clipboard?.writeText(apiKey);
            setCopied(true);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Modal>
  );
}
```

- [ ] **Step 4: Create `components/Layout.tsx`**

```tsx
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Button } from './ui';

const navItems = [
  { to: '/overview', label: 'Overview' },
  { to: '/providers', label: 'Providers' },
  { to: '/configs', label: 'Configs' },
  { to: '/api-keys', label: 'API Keys' },
  { to: '/policies', label: 'Policies' },
  { to: '/model-prices', label: 'Model Prices' },
  { to: '/enforcements', label: 'Enforcements' },
  { to: '/rollback', label: 'Rollback' },
];

export function Layout() {
  const { auth, logout } = useAuth();
  return (
    <div className="flex min-h-screen bg-gray-50 text-gray-900">
      <aside className="hidden w-56 shrink-0 border-r border-gray-200 bg-white p-4 md:block">
        <div className="mb-6 text-sm font-semibold">Gateway Control Plane</div>
        <nav className="space-y-1">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `block rounded-md px-3 py-2 text-sm ${
                  isActive
                    ? 'bg-gray-900 text-white'
                    : 'text-gray-700 hover:bg-gray-100'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-gray-200 bg-white px-4 py-3">
          <nav className="flex gap-2 overflow-x-auto text-xs md:hidden">
            {navItems.map((item) => (
              <NavLink key={item.to} to={item.to} className="whitespace-nowrap">
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-xs text-gray-600">
            {auth && (
              <span>
                {auth.workspaceId} · {auth.role}
              </span>
            )}
            <Button variant="outline" onClick={logout}>
              Logout
            </Button>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
```

- [ ] **Step 5: Verify build**

Run: `npm run build -w @gateway/ui`
Expected: `tsc --noEmit` and vite build succeed.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add component primitives, editors and app layout"
```

---

### Task 7: Login + Overview pages + App routing/auth guard

**Files:**

- Create: `control-plane/packages/ui/src/pages/LoginPage.tsx`
- Create: `control-plane/packages/ui/src/pages/OverviewPage.tsx`
- Modify: `control-plane/packages/ui/src/App.tsx`
- Test: `control-plane/packages/ui/tests/login.test.tsx`

**Interfaces:**

- Consumes: `useAuth`, `api`, `useLoad`, primitives.
- Produces: `LoginPage`, `OverviewPage`; `App` with `AuthProvider` + router + protected routes.

- [ ] **Step 1: Create `pages/LoginPage.tsx`**

```tsx
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Button, Card, ErrorBanner, Field, Input } from '../components/ui';

export function LoginPage() {
  const { login, token } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (token) navigate('/overview', { replace: true });
  }, [token, navigate]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await login(password);
      navigate('/overview', { replace: true });
    } catch (err: any) {
      setError(
        err?.message === 'login_not_configured'
          ? 'Console login is not configured (ADMIN_CONSOLE_PASSWORD).'
          : err?.message === 'invalid_credentials'
            ? 'Invalid credentials'
            : err?.message ?? 'Login failed'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 p-4">
      <Card className="w-full max-w-sm">
        <h1 className="mb-4 text-lg font-semibold">Gateway Control Plane</h1>
        <ErrorBanner message={error} />
        <form onSubmit={onSubmit} className="space-y-4">
          <Field label="Console password">
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
            />
          </Field>
          <Button type="submit" disabled={saving} className="w-full">
            {saving ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </Card>
    </div>
  );
}
```

- [ ] **Step 2: Create `pages/OverviewPage.tsx`**

```tsx
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { Card, ErrorBanner, PageHeader } from '../components/ui';

export function OverviewPage() {
  const { data, error, loading } = useLoad(() =>
    Promise.all([
      api.providers.list(),
      api.configs.list(),
      api.apiKeys.list(),
      api.policies.list(),
      api.modelPrices.list(),
    ])
  );

  const counts = data
    ? [
        { label: 'Providers', value: data[0].length, to: '/providers' },
        { label: 'Configs', value: data[1].length, to: '/configs' },
        { label: 'API Keys', value: data[2].length, to: '/api-keys' },
        { label: 'Policies', value: data[3].length, to: '/policies' },
        { label: 'Model Prices', value: data[4].length, to: '/model-prices' },
      ]
    : [];

  return (
    <div>
      <PageHeader title="Overview" />
      <ErrorBanner message={error} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
          {counts.map((c) => (
            <Link key={c.label} to={c.to}>
              <Card className="hover:border-gray-400">
                <div className="text-xs uppercase tracking-wide text-gray-500">
                  {c.label}
                </div>
                <div className="mt-2 text-2xl font-semibold">{c.value}</div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Update `App.tsx`**

```tsx
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';

function Protected({ children }: { children: ReactNode }) {
  const { token, loading } = useAuth();
  if (loading) {
    return <div className="p-8 text-sm text-gray-500">Loading…</div>;
  }
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <Protected>
            <Layout />
          </Protected>
        }
      >
        <Route path="/overview" element={<OverviewPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/overview" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}
```

- [ ] **Step 4: Write `tests/login.test.tsx`**

```tsx
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from '../src/lib/auth';
import { LoginPage } from '../src/pages/LoginPage';
import { getToken } from '../src/lib/api';
import { mockFetch } from './mockApi';

function renderLogin() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/overview" element={<div>Overview Screen</div>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('LoginPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('logs in, stores token and redirects to overview', async () => {
    mockFetch((url, init) => {
      if (url === '/v1/admin/auth/login') {
        return {
          body: {
            data: {
              token: 'jwt-1',
              auth: { orgId: 'o', workspaceId: 'ws-1', role: 'org_admin' },
            },
          },
        };
      }
      if (url === '/v1/admin/me') {
        return {
          body: {
            auth: { orgId: 'o', workspaceId: 'ws-1', role: 'org_admin' },
          },
        };
      }
      throw new Error(`unexpected ${url}`);
    });
    renderLogin();
    fireEvent.change(screen.getByLabelText('Console password'), {
      target: { value: 'secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Overview Screen')).toBeInTheDocument();
    expect(getToken()).toBe('jwt-1');
  });

  it('shows an error for invalid credentials', async () => {
    mockFetch((url) => {
      if (url === '/v1/admin/auth/login') {
        return { status: 401, body: { error: 'invalid_credentials' } };
      }
      return { body: {} };
    });
    renderLogin();
    fireEvent.change(screen.getByLabelText('Console password'), {
      target: { value: 'wrong' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
    expect(getToken()).toBeNull();
  });
});
```

- [ ] **Step 5: Run tests and build**

Run: `npm run test -w @gateway/ui && npm run build -w @gateway/ui`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add login page, overview and authenticated routing"
```

---

### Task 8: Providers + Configs pages

**Files:**

- Create: `control-plane/packages/ui/src/pages/ProvidersPage.tsx`
- Create: `control-plane/packages/ui/src/pages/ConfigsPage.tsx`
- Modify: `control-plane/packages/ui/src/App.tsx` (add routes)
- Test: `control-plane/packages/ui/tests/configs.test.tsx`

**Interfaces:**

- Consumes: `api.providers`, `api.configs`, `useLoad`, primitives, `JsonEditor`.
- Produces: `ProvidersPage`, `ConfigsPage`; routes `/providers`, `/configs`.

- [ ] **Step 1: Create `pages/ProvidersPage.tsx`**

```tsx
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { Provider } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
} from '../components/ui';
import { JsonEditor } from '../components/JsonEditor';

export function ProvidersPage() {
  const { data, error, loading, reload } = useLoad(() => api.providers.list());
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Provider | null;
  }>({
    open: false,
    editing: null,
  });
  const [slug, setSlug] = useState('');
  const [providerType, setProviderType] = useState('openai');
  const [status, setStatus] = useState('active');
  const [credentialsText, setCredentialsText] = useState('{}');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Provider | null>(null);

  const openModal = (editing: Provider | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setSlug(editing?.slug ?? '');
    setProviderType(editing?.provider_type ?? 'openai');
    setStatus(editing?.status ?? 'active');
    setCredentialsText(JSON.stringify(editing?.credentials ?? {}, null, 2));
  };

  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    let credentials: Record<string, any>;
    try {
      credentials = JSON.parse(credentialsText || '{}');
    } catch {
      setActionError('Credentials must be valid JSON');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        slug,
        provider_type: providerType,
        credentials,
        status,
      };
      if (modal.editing) await api.providers.update(modal.editing.id, payload);
      else await api.providers.create(payload);
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.providers.remove(deleteTarget.id);
      setDeleteTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
      setDeleteTarget(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Providers"
        action={<Button onClick={() => openModal(null)}>New provider</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No providers yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Slug</th>
                <th className="p-3">Type</th>
                <th className="p-3">Status</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{p.slug}</td>
                  <td className="p-3">{p.provider_type}</td>
                  <td className="p-3">
                    <Badge tone={p.status === 'active' ? 'green' : 'gray'}>
                      {p.status}
                    </Badge>
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openModal(p)}>
                      Edit
                    </Button>{' '}
                    <Button variant="danger" onClick={() => setDeleteTarget(p)}>
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit provider' : 'Create provider'}
          onClose={closeModal}
          footer={
            <>
              <Button variant="outline" onClick={closeModal}>
                Cancel
              </Button>
              <Button onClick={onSubmit} disabled={saving}>
                Save
              </Button>
            </>
          }
        >
          <ErrorBanner message={actionError} />
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Slug">
              <Input value={slug} onChange={(e) => setSlug(e.target.value)} />
            </Field>
            <Field label="Provider type">
              <Input
                value={providerType}
                onChange={(e) => setProviderType(e.target.value)}
              />
            </Field>
            <Field label="Status">
              <Select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="active">active</option>
                <option value="disabled">disabled</option>
              </Select>
            </Field>
            <Field label="Credentials JSON">
              <JsonEditor
                ariaLabel="Credentials JSON"
                value={credentialsText}
                onChange={setCredentialsText}
              />
            </Field>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete provider"
          message={`Delete provider ${deleteTarget.slug}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 2: Create `pages/ConfigsPage.tsx`**

```tsx
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ConfigRecord, ConfigVersion } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Toggle,
} from '../components/ui';
import { JsonEditor } from '../components/JsonEditor';

export function ConfigsPage() {
  const { data, error, loading, reload } = useLoad(() => api.configs.list());
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: ConfigRecord | null;
  }>({
    open: false,
    editing: null,
  });
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [configText, setConfigText] = useState('{}');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ConfigRecord | null>(null);
  const [versions, setVersions] = useState<{
    open: boolean;
    config: ConfigRecord | null;
    items: ConfigVersion[];
  }>({ open: false, config: null, items: [] });

  const openModal = (editing: ConfigRecord | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setSlug(editing?.slug ?? '');
    setName(editing?.name ?? '');
    setIsDefault(editing?.is_default ?? false);
    setConfigText(JSON.stringify(editing?.config ?? {}, null, 2));
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    let config: Record<string, any>;
    try {
      config = JSON.parse(configText || '{}');
      if (
        typeof config !== 'object' ||
        config === null ||
        Array.isArray(config)
      ) {
        throw new Error('not object');
      }
    } catch {
      setActionError('Config JSON must be a valid JSON object');
      return;
    }
    setSaving(true);
    try {
      if (modal.editing) {
        await api.configs.update(modal.editing.id, {
          name,
          config,
          is_default: isDefault,
        });
      } else {
        await api.configs.create({ slug, name, config, is_default: isDefault });
      }
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const openVersions = async (config: ConfigRecord) => {
    try {
      const items = await api.configs.versions(config.id);
      setVersions({ open: true, config, items });
    } catch (err: any) {
      setActionError(err?.message ?? 'Failed to load versions');
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.configs.remove(deleteTarget.id);
      setDeleteTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
      setDeleteTarget(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Configs"
        action={<Button onClick={() => openModal(null)}>New config</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No configs yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Slug</th>
                <th className="p-3">Name</th>
                <th className="p-3">Version</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((cfg) => (
                <tr
                  key={cfg.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{cfg.slug}</td>
                  <td className="p-3">
                    {cfg.name ?? '—'}{' '}
                    {cfg.is_default && <Badge tone="green">default</Badge>}
                  </td>
                  <td className="p-3">v{cfg.current_version_no ?? '—'}</td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openVersions(cfg)}>
                      Versions
                    </Button>{' '}
                    <Button variant="outline" onClick={() => openModal(cfg)}>
                      Edit
                    </Button>{' '}
                    <Button
                      variant="danger"
                      onClick={() => setDeleteTarget(cfg)}
                    >
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit config' : 'Create config'}
          onClose={closeModal}
          footer={
            <>
              <Button variant="outline" onClick={closeModal}>
                Cancel
              </Button>
              <Button onClick={onSubmit} disabled={saving}>
                Save
              </Button>
            </>
          }
        >
          <ErrorBanner message={actionError} />
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Slug">
              <Input value={slug} onChange={(e) => setSlug(e.target.value)} />
            </Field>
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Toggle
              checked={isDefault}
              onChange={setIsDefault}
              label="Default config"
            />
            <Field label="Config JSON">
              <JsonEditor
                ariaLabel="Config JSON"
                value={configText}
                onChange={setConfigText}
                rows={10}
              />
            </Field>
          </form>
        </Modal>
      )}

      {versions.open && versions.config && (
        <Modal
          title={`Versions — ${versions.config.slug}`}
          onClose={() => setVersions({ open: false, config: null, items: [] })}
          footer={
            <Button
              onClick={() =>
                setVersions({ open: false, config: null, items: [] })
              }
            >
              Close
            </Button>
          }
        >
          <div className="space-y-3">
            {versions.items.map((v) => (
              <div key={v.id} className="rounded border border-gray-200 p-3">
                <div className="mb-1 text-xs font-medium text-gray-600">
                  v{v.version_no}
                </div>
                <pre className="overflow-x-auto rounded bg-gray-50 p-2 text-xs">
                  {JSON.stringify(v.config, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete config"
          message={`Delete config ${deleteTarget.slug}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 3: Add routes in `App.tsx`**

Imports:

```tsx
import { ProvidersPage } from './pages/ProvidersPage';
import { ConfigsPage } from './pages/ConfigsPage';
```

Inside the protected `<Route>` group after overview:

```tsx
        <Route path="/providers" element={<ProvidersPage />} />
        <Route path="/configs" element={<ConfigsPage />} />
```

- [ ] **Step 4: Write test `tests/configs.test.tsx`**

```tsx
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ConfigsPage } from '../src/pages/ConfigsPage';
import { mockFetch, jsonBody } from './mockApi';

describe('ConfigsPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('lists configs and creates a config with parsed JSON', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/configs' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return { status: 201, body: { data: { id: 'cfg-2' } } };
      }
      if (url === '/v1/admin/configs') {
        return {
          body: {
            data: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-1',
                slug: 'pc-main',
                name: 'Main',
                current_version_id: 'v1',
                current_version_no: 1,
                config: {},
                is_default: true,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });

    render(<ConfigsPage />);
    expect(await screen.findByText('pc-main')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /new config/i }));
    fireEvent.change(screen.getByLabelText('Slug'), {
      target: { value: 'new-cfg' },
    });
    fireEvent.change(screen.getByLabelText('Config JSON'), {
      target: { value: '{"provider":"openai"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toMatchObject({
      slug: 'new-cfg',
      config: { provider: 'openai' },
    });
  });
});
```

Note: `getByLabelText('Config JSON')` works because `Field` wraps the `JsonEditor` (textarea descendant of `<label>`); if Testing Library doesn't associate nested non-direct textareas, adjust the test to query by `placeholder` or add `aria-label="Config JSON"` to the textarea in `JsonEditor` (add optional `ariaLabel` prop or hardcode `aria-label` from wrapper? Simpler: in `JsonEditor`, accept `ariaLabel?: string` and pages pass `ariaLabel="Config JSON"` / `"Credentials JSON"`, and tests use `getByLabelText('Config JSON')`). Implement `JsonEditor` with `ariaLabel` prop in Task 6:

```tsx
export function JsonEditor({ value, onChange, rows = 8, ariaLabel }: { value: string; onChange: (v: string) => void; rows?: number; ariaLabel?: string }) { ... <textarea aria-label={ariaLabel} ... /> }
```

and in Providers/Configs pass `ariaLabel="Credentials JSON"` / `ariaLabel="Config JSON"`. Update Task 6 code accordingly (plan includes `ariaLabel`).

- [ ] **Step 5: Run tests and build**

Run: `npm run test -w @gateway/ui && npm run build -w @gateway/ui`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add providers and configs pages"
```

---

### Task 9: API Keys + Policies pages

**Files:**

- Create: `control-plane/packages/ui/src/pages/ApiKeysPage.tsx`
- Create: `control-plane/packages/ui/src/pages/PoliciesPage.tsx`
- Modify: `control-plane/packages/ui/src/App.tsx` (add routes)
- Test: `control-plane/packages/ui/tests/apiKeys.test.tsx`

**Interfaces:**

- Consumes: `api.apiKeys`, `api.configs`, `api.policies`, `validatePolicyRules`, `WINDOWS_BY_METRIC`, `KeyRevealModal`.
- Produces: `ApiKeysPage`, `PoliciesPage`; routes `/api-keys`, `/policies`.

- [ ] **Step 1: Create `pages/ApiKeysPage.tsx`**

```tsx
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ApiKeyRecord, ConfigRecord } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
} from '../components/ui';
import { KeyRevealModal } from '../components/KeyRevealModal';

export function ApiKeysPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.apiKeys.list(), api.configs.list()])
  );
  const keys = data?.[0] ?? [];
  const configs: ConfigRecord[] = data?.[1] ?? [];
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: ApiKeyRecord | null;
  }>({
    open: false,
    editing: null,
  });
  const [name, setName] = useState('');
  const [defaultConfigId, setDefaultConfigId] = useState('');
  const [scopesText, setScopesText] = useState('');
  const [status, setStatus] = useState('active');
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState<{
    title: string;
    key: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ApiKeyRecord | null>(null);

  const openModal = (editing: ApiKeyRecord | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setName(editing?.name ?? '');
    setDefaultConfigId(editing?.default_config_id ?? '');
    setScopesText((editing?.scopes ?? []).join(','));
    setStatus(editing?.status ?? 'active');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      const payload: any = {
        name,
        scopes: scopesText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      if (defaultConfigId) payload.default_config_id = defaultConfigId;
      if (!modal.editing) {
        const created = await api.apiKeys.create(payload);
        if (created.key)
          setRevealed({ title: 'API key created', key: created.key });
      } else {
        payload.status = status;
        if (modal.editing.default_config_id && !defaultConfigId) {
          payload.default_config_id = null;
        }
        await api.apiKeys.update(modal.editing.id, payload);
      }
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onRotate = async (key: ApiKeyRecord) => {
    try {
      const rotated = await api.apiKeys.rotate(key.id);
      if (rotated.key)
        setRevealed({ title: 'API key rotated', key: rotated.key });
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Rotate failed');
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.apiKeys.remove(deleteTarget.id);
      setDeleteTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
      setDeleteTarget(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="API Keys"
        action={<Button onClick={() => openModal(null)}>New API key</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !keys.length ? (
        <p className="text-sm text-gray-500">No API keys yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Name</th>
                <th className="p-3">Prefix</th>
                <th className="p-3">Status</th>
                <th className="p-3">Default config</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr
                  key={k.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{k.name}</td>
                  <td className="p-3 font-mono text-xs">{k.key_prefix}…</td>
                  <td className="p-3">
                    <Badge tone={k.status === 'active' ? 'green' : 'red'}>
                      {k.status}
                    </Badge>
                  </td>
                  <td className="p-3">
                    {configs.find((c) => c.id === k.default_config_id)?.slug ??
                      '—'}
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openModal(k)}>
                      Edit
                    </Button>{' '}
                    <Button variant="outline" onClick={() => onRotate(k)}>
                      Rotate
                    </Button>{' '}
                    <Button variant="danger" onClick={() => setDeleteTarget(k)}>
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit API key' : 'Create API key'}
          onClose={closeModal}
          footer={
            <>
              <Button variant="outline" onClick={closeModal}>
                Cancel
              </Button>
              <Button onClick={onSubmit} disabled={saving}>
                Save
              </Button>
            </>
          }
        >
          <ErrorBanner message={actionError} />
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Default config">
              <Select
                value={defaultConfigId}
                onChange={(e) => setDefaultConfigId(e.target.value)}
              >
                <option value="">None</option>
                {configs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.slug}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Scopes (comma separated)">
              <Input
                value={scopesText}
                onChange={(e) => setScopesText(e.target.value)}
              />
            </Field>
            {modal.editing && (
              <Field label="Status">
                <Select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="active">active</option>
                  <option value="revoked">revoked</option>
                </Select>
              </Field>
            )}
          </form>
        </Modal>
      )}

      {revealed && (
        <KeyRevealModal
          title={revealed.title}
          apiKey={revealed.key}
          onClose={() => setRevealed(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete API key"
          message={`Delete API key ${deleteTarget.name}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 2: Create `pages/PoliciesPage.tsx`**

```tsx
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ApiKeyRecord, Policy, PolicyRuleInput } from '../lib/types';
import { WINDOWS_BY_METRIC, validatePolicyRules } from '../lib/policyRules';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
} from '../components/ui';

type DraftRule = { metric: string; window: string; limit_amount: string };

const emptyRule = (): DraftRule => ({
  metric: 'requests',
  window: 'minute',
  limit_amount: '',
});

export function PoliciesPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.policies.list(), api.apiKeys.list()])
  );
  const policies = data?.[0] ?? [];
  const apiKeys: ApiKeyRecord[] = data?.[1] ?? [];
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{ open: boolean; editing: Policy | null }>(
    {
      open: false,
      editing: null,
    }
  );
  const [name, setName] = useState('');
  const [rules, setRules] = useState<DraftRule[]>([emptyRule()]);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Policy | null>(null);
  const [bindTarget, setBindTarget] = useState<Policy | null>(null);
  const [bindType, setBindType] = useState<'api_key' | 'workspace'>('api_key');
  const [bindEntityId, setBindEntityId] = useState('');

  const openModal = (editing: Policy | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setName(editing?.name ?? '');
    setRules(
      editing?.rules?.length
        ? editing.rules.map((r) => ({
            metric: r.metric,
            window: r.window,
            limit_amount: String(r.limit_amount),
          }))
        : [emptyRule()]
    );
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const updateRule = (index: number, patch: Partial<DraftRule>) => {
    setRules((prev) =>
      prev.map((r, i) => (i === index ? { ...r, ...patch } : r))
    );
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    const parsed: PolicyRuleInput[] = rules.map((r) => ({
      metric: r.metric as PolicyRuleInput['metric'],
      window: r.window as PolicyRuleInput['window'],
      limit_amount: Number(r.limit_amount),
    }));
    const validation = validatePolicyRules(parsed);
    if (validation) {
      setActionError(validation);
      return;
    }
    setSaving(true);
    try {
      if (modal.editing) {
        await api.policies.update(modal.editing.id, { name, rules: parsed });
      } else {
        await api.policies.create({ name, rules: parsed });
      }
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.policies.remove(deleteTarget.id);
      setDeleteTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
      setDeleteTarget(null);
    }
  };

  const onBind = async (e: FormEvent) => {
    e.preventDefault();
    if (!bindTarget) return;
    setActionError(null);
    try {
      await api.policies.bind(bindTarget.id, {
        entityType: bindType,
        entityId: bindEntityId,
      });
      setBindEntityId('');
      reload();
      const updated = await api.policies.list();
      const next = updated.find((p) => p.id === bindTarget.id) ?? null;
      setBindTarget(next);
    } catch (err: any) {
      setActionError(err?.message ?? 'Bind failed');
    }
  };

  const onUnbind = async (
    policy: Policy,
    entityType: string,
    entityId: string
  ) => {
    try {
      await api.policies.unbind(policy.id, { entityType, entityId });
      reload();
      const updated = await api.policies.list();
      setBindTarget(updated.find((p) => p.id === policy.id) ?? null);
    } catch (err: any) {
      setActionError(err?.message ?? 'Unbind failed');
    }
  };

  return (
    <div>
      <PageHeader
        title="Policies"
        action={<Button onClick={() => openModal(null)}>New policy</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !policies.length ? (
        <p className="text-sm text-gray-500">No policies yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Name</th>
                <th className="p-3">Rules</th>
                <th className="p-3">Bindings</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {policies.map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{p.name}</td>
                  <td className="p-3 text-xs">
                    {p.rules.map((r) => (
                      <div key={r.id}>
                        {r.metric}/{r.window}: {r.limit_amount}
                      </div>
                    ))}
                  </td>
                  <td className="p-3">
                    <Badge>{p.bindings.length}</Badge>
                  </td>
                  <td className="p-3 text-right">
                    <Button
                      variant="outline"
                      onClick={() => {
                        setBindTarget(p);
                        setBindType('api_key');
                        setBindEntityId(apiKeys[0]?.id ?? '');
                      }}
                    >
                      Bindings
                    </Button>{' '}
                    <Button variant="outline" onClick={() => openModal(p)}>
                      Edit
                    </Button>{' '}
                    <Button variant="danger" onClick={() => setDeleteTarget(p)}>
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit policy' : 'Create policy'}
          onClose={closeModal}
          footer={
            <>
              <Button variant="outline" onClick={closeModal}>
                Cancel
              </Button>
              <Button onClick={onSubmit} disabled={saving}>
                Save
              </Button>
            </>
          }
        >
          <ErrorBanner message={actionError} />
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className="space-y-2">
              {rules.map((rule, index) => (
                <div key={index} className="grid grid-cols-4 gap-2">
                  <Select
                    aria-label={`Rule ${index + 1} metric`}
                    value={rule.metric}
                    onChange={(e) => {
                      const metric = e.target.value;
                      updateRule(index, {
                        metric,
                        window: WINDOWS_BY_METRIC[metric][0],
                      });
                    }}
                  >
                    <option value="requests">requests</option>
                    <option value="tokens">tokens</option>
                    <option value="cost_usd">cost_usd</option>
                  </Select>
                  <Select
                    aria-label={`Rule ${index + 1} window`}
                    value={rule.window}
                    onChange={(e) =>
                      updateRule(index, { window: e.target.value })
                    }
                  >
                    {WINDOWS_BY_METRIC[rule.metric]?.map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                  </Select>
                  <Input
                    aria-label={`Rule ${index + 1} limit`}
                    type="number"
                    value={rule.limit_amount}
                    onChange={(e) =>
                      updateRule(index, { limit_amount: e.target.value })
                    }
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setRules((prev) => prev.filter((_, i) => i !== index))
                    }
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                onClick={() => setRules((prev) => [...prev, emptyRule()])}
              >
                Add rule
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {bindTarget && (
        <Modal
          title={`Bindings — ${bindTarget.name}`}
          onClose={() => setBindTarget(null)}
        >
          <ErrorBanner message={actionError} />
          <div className="mb-4 space-y-2">
            {bindTarget.bindings.length === 0 ? (
              <p className="text-sm text-gray-500">No bindings yet.</p>
            ) : (
              bindTarget.bindings.map((b) => (
                <div
                  key={`${b.entity_type}:${b.entity_id}`}
                  className="flex items-center justify-between rounded border border-gray-200 p-2 text-xs"
                >
                  <span>
                    {b.entity_type}: {b.entity_id}
                  </span>
                  <Button
                    variant="outline"
                    onClick={() =>
                      onUnbind(bindTarget, b.entity_type, b.entity_id)
                    }
                  >
                    Unbind
                  </Button>
                </div>
              ))
            )}
          </div>
          <form onSubmit={onBind} className="space-y-3">
            <Field label="Entity type">
              <Select
                value={bindType}
                onChange={(e) =>
                  setBindType(e.target.value as 'api_key' | 'workspace')
                }
              >
                <option value="api_key">api_key</option>
                <option value="workspace">workspace</option>
              </Select>
            </Field>
            {bindType === 'api_key' ? (
              <Field label="API key">
                <Select
                  value={bindEntityId}
                  onChange={(e) => setBindEntityId(e.target.value)}
                >
                  <option value="">Select API key</option>
                  {apiKeys.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field
                label="Workspace ID"
                hint="Use the workspace ID shown in the topbar"
              >
                <Input
                  value={bindEntityId}
                  onChange={(e) => setBindEntityId(e.target.value)}
                />
              </Field>
            )}
            <Button type="submit" disabled={!bindEntityId}>
              Bind
            </Button>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete policy"
          message={`Delete policy ${deleteTarget.name}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 3: Add routes in `App.tsx`**

Imports:

```tsx
import { ApiKeysPage } from './pages/ApiKeysPage';
import { PoliciesPage } from './pages/PoliciesPage';
```

Protected group after configs route:

```tsx
        <Route path="/api-keys" element={<ApiKeysPage />} />
        <Route path="/policies" element={<PoliciesPage />} />
```

- [ ] **Step 4: Write test `tests/apiKeys.test.tsx`**

```tsx
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ApiKeysPage } from '../src/pages/ApiKeysPage';
import { mockFetch, jsonBody } from './mockApi';

describe('ApiKeysPage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('creates an API key and reveals the plaintext once', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/api-keys' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              id: 'key-1',
              workspace_id: 'ws-1',
              name: 'app',
              key_prefix: 'pk_secret',
              scopes: [],
              default_config_id: null,
              status: 'active',
              expires_at: null,
              key: 'pk_secret_123',
            },
          },
        };
      }
      if (url === '/v1/admin/api-keys') return { body: { data: [] } };
      if (url === '/v1/admin/configs') return { body: { data: [] } };
      return { body: { data: [] } };
    });

    render(<ApiKeysPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: /new api key/i })
    );
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'app' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('pk_secret_123')).toBeInTheDocument();
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0].name).toBe('app');
  });
});
```

- [ ] **Step 5: Run tests and build**

Run: `npm run test -w @gateway/ui && npm run build -w @gateway/ui`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add API keys and policies pages"
```

---

### Task 10: Model Prices, Enforcements, Rollback pages + page tests

**Files:**

- Create: `control-plane/packages/ui/src/pages/ModelPricesPage.tsx`
- Create: `control-plane/packages/ui/src/pages/EnforcementsPage.tsx`
- Create: `control-plane/packages/ui/src/pages/RollbackPage.tsx`
- Modify: `control-plane/packages/ui/src/App.tsx` (add routes)
- Test: `control-plane/packages/ui/tests/pages.test.tsx`

**Interfaces:**

- Consumes: `api.modelPrices`, `api.enforcements`, `api.releases`, `api.rollback`.
- Produces: `ModelPricesPage`, `EnforcementsPage`, `RollbackPage`; routes `/model-prices`, `/enforcements`, `/rollback`.

- [ ] **Step 1: Create `pages/ModelPricesPage.tsx`**

```tsx
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ModelPrice } from '../lib/types';
import {
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
} from '../components/ui';

export function ModelPricesPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.modelPrices.list()
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: ModelPrice | null;
  }>({
    open: false,
    editing: null,
  });
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [inputCost, setInputCost] = useState('');
  const [outputCost, setOutputCost] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ModelPrice | null>(null);

  const openModal = (editing: ModelPrice | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setProvider(editing?.provider ?? '');
    setModel(editing?.model ?? '');
    setInputCost(editing ? String(editing.input_cost_per_million) : '');
    setOutputCost(editing ? String(editing.output_cost_per_million) : '');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      const payload = {
        provider,
        model,
        input_cost_per_million: Number(inputCost || 0),
        output_cost_per_million: Number(outputCost || 0),
      };
      if (modal.editing)
        await api.modelPrices.update(modal.editing.id, payload);
      else await api.modelPrices.create(payload);
      closeModal();
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.modelPrices.remove(deleteTarget.id);
      setDeleteTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
      setDeleteTarget(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Model Prices"
        action={<Button onClick={() => openModal(null)}>New price</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No model prices yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Provider</th>
                <th className="p-3">Model</th>
                <th className="p-3">Input $/1M</th>
                <th className="p-3">Output $/1M</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3">{p.provider}</td>
                  <td className="p-3 font-medium">{p.model}</td>
                  <td className="p-3">{p.input_cost_per_million}</td>
                  <td className="p-3">{p.output_cost_per_million}</td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openModal(p)}>
                      Edit
                    </Button>{' '}
                    <Button variant="danger" onClick={() => setDeleteTarget(p)}>
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit model price' : 'Add model price'}
          onClose={closeModal}
          footer={
            <>
              <Button variant="outline" onClick={closeModal}>
                Cancel
              </Button>
              <Button onClick={onSubmit} disabled={saving}>
                Save
              </Button>
            </>
          }
        >
          <ErrorBanner message={actionError} />
          <form onSubmit={onSubmit} className="space-y-3">
            <Field label="Provider">
              <Input
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              />
            </Field>
            <Field label="Model">
              <Input value={model} onChange={(e) => setModel(e.target.value)} />
            </Field>
            <Field label="Input cost per million">
              <Input
                type="number"
                step="any"
                value={inputCost}
                onChange={(e) => setInputCost(e.target.value)}
              />
            </Field>
            <Field label="Output cost per million">
              <Input
                type="number"
                step="any"
                value={outputCost}
                onChange={(e) => setOutputCost(e.target.value)}
              />
            </Field>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete model price"
          message={`Delete price for ${deleteTarget.provider}/${deleteTarget.model}?`}
          confirmLabel="Delete"
          danger
          onConfirm={onDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 2: Create `pages/EnforcementsPage.tsx`**

```tsx
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import {
  Button,
  Card,
  ErrorBanner,
  Field,
  Input,
  PageHeader,
  Toggle,
} from '../components/ui';

export function EnforcementsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.enforcements.get()
  );
  const [lockout, setLockout] = useState(false);
  const [debugLog, setDebugLog] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState('');
  const [cacheTtlMs, setCacheTtlMs] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!data) return;
    setLockout(Boolean(data.gateway_lockout));
    setDebugLog(Boolean(data.debug_log));
    setTimeoutMs(
      data.request_timeout_ms !== undefined
        ? String(data.request_timeout_ms)
        : ''
    );
    setCacheTtlMs(
      data.cache_ttl_ms !== undefined ? String(data.cache_ttl_ms) : ''
    );
  }, [data]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaved(false);
    setSaving(true);
    try {
      await api.enforcements.put({
        gateway_lockout: lockout,
        debug_log: debugLog,
        ...(timeoutMs ? { request_timeout_ms: Number(timeoutMs) } : {}),
        ...(cacheTtlMs ? { cache_ttl_ms: Number(cacheTtlMs) } : {}),
      });
      setSaved(true);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader title="Enforcements" />
      <ErrorBanner message={error ?? actionError} />
      {saved && (
        <div className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
          Enforcements saved.
        </div>
      )}
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : (
        <Card className="max-w-xl">
          <form onSubmit={onSubmit} className="space-y-4">
            <Toggle
              checked={lockout}
              onChange={setLockout}
              label="Gateway lockout"
            />
            <Toggle
              checked={debugLog}
              onChange={setDebugLog}
              label="Debug log"
            />
            <Field label="Request timeout cap (ms)">
              <Input
                type="number"
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(e.target.value)}
              />
            </Field>
            <Field label="Cache TTL cap (ms)">
              <Input
                type="number"
                value={cacheTtlMs}
                onChange={(e) => setCacheTtlMs(e.target.value)}
              />
            </Field>
            <Button type="submit" disabled={saving}>
              Save enforcements
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Create `pages/RollbackPage.tsx`**

```tsx
import { useState } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import type { ReleaseSummary } from '../lib/types';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  PageHeader,
} from '../components/ui';

export function RollbackPage() {
  const { data, error, loading, reload } = useLoad(() => api.releases.list());
  const [actionError, setActionError] = useState<string | null>(null);
  const [target, setTarget] = useState<ReleaseSummary | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const onConfirm = async () => {
    if (!target) return;
    setActionError(null);
    setMessage(null);
    try {
      const result = await api.rollback(target.release);
      setMessage(
        `Rolled back to release ${target.release} (new release ${result.release}).`
      );
      setTarget(null);
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Rollback failed');
      setTarget(null);
    }
  };

  const latestRelease = data?.[0]?.release;

  return (
    <div>
      <PageHeader title="Rollback" />
      <ErrorBanner message={error ?? actionError} />
      {message && (
        <div className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
          {message}
        </div>
      )}
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No releases yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Release</th>
                <th className="p-3">Created</th>
                <th className="p-3">Contents</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr
                  key={r.release}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">
                    #{r.release}{' '}
                    {r.release === latestRelease && (
                      <Badge tone="green">current</Badge>
                    )}
                  </td>
                  <td className="p-3 text-xs text-gray-600">
                    {new Date(r.createdAt).toLocaleString()}
                  </td>
                  <td className="p-3 text-xs">
                    {r.configCount} configs · {r.keyCount} keys
                    {r.hasEnforcements ? ' · enforcements' : ''}
                    {r.hasPrices ? ' · prices' : ''}
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => setTarget(r)}>
                      Rollback
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {target && (
        <ConfirmDialog
          title="Rollback release"
          message={`Publish a new release using manifest #${target.release}?`}
          confirmLabel="Confirm rollback"
          onConfirm={onConfirm}
          onCancel={() => setTarget(null)}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 4: Add routes in `App.tsx`**

Imports:

```tsx
import { ModelPricesPage } from './pages/ModelPricesPage';
import { EnforcementsPage } from './pages/EnforcementsPage';
import { RollbackPage } from './pages/RollbackPage';
```

Protected group after policies route:

```tsx
        <Route path="/model-prices" element={<ModelPricesPage />} />
        <Route path="/enforcements" element={<EnforcementsPage />} />
        <Route path="/rollback" element={<RollbackPage />} />
```

- [ ] **Step 5: Write test `tests/pages.test.tsx`**

```tsx
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EnforcementsPage } from '../src/pages/EnforcementsPage';
import { RollbackPage } from '../src/pages/RollbackPage';
import { mockFetch, jsonBody } from './mockApi';

describe('EnforcementsPage', () => {
  beforeEach(() => localStorage.clear());

  it('loads and saves enforcements', async () => {
    const puts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/enforcements' && init?.method === 'PUT') {
        puts.push(jsonBody(init));
        return { body: { data: puts[0] } };
      }
      if (url === '/v1/admin/enforcements') {
        return {
          body: {
            data: {
              gateway_lockout: false,
              debug_log: true,
              request_timeout_ms: 5000,
            },
          },
        };
      }
      return { body: { data: {} } };
    });
    render(<EnforcementsPage />);
    const timeoutInput = (await screen.findByLabelText(
      'Request timeout cap (ms)'
    )) as HTMLInputElement;
    await waitFor(() => expect(timeoutInput.value).toBe('5000'));
    fireEvent.click(screen.getByLabelText('Gateway lockout'));
    fireEvent.click(screen.getByRole('button', { name: /save enforcements/i }));
    await waitFor(() => expect(puts.length).toBe(1));
    expect(puts[0]).toEqual({
      gateway_lockout: true,
      debug_log: true,
      request_timeout_ms: 5000,
    });
  });
});

describe('RollbackPage', () => {
  it('rolls back to a selected release', async () => {
    let rollbackBody: any = null;
    mockFetch((url, init) => {
      if (url === '/v1/admin/rollback' && init?.method === 'POST') {
        rollbackBody = jsonBody(init);
        return { body: { data: { release: 3, manifest: {} } } };
      }
      if (url === '/v1/admin/releases') {
        return {
          body: {
            data: [
              {
                release: 2,
                createdAt: new Date().toISOString(),
                configCount: 1,
                keyCount: 1,
                hasEnforcements: false,
                hasPrices: false,
              },
              {
                release: 1,
                createdAt: new Date().toISOString(),
                configCount: 1,
                keyCount: 1,
                hasEnforcements: false,
                hasPrices: false,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });
    render(<RollbackPage />);
    await screen.findByText('#2');
    const buttons = screen.getAllByRole('button', { name: /^rollback$/i });
    fireEvent.click(buttons[1]);
    fireEvent.click(screen.getByRole('button', { name: /confirm rollback/i }));
    await waitFor(() => expect(rollbackBody).toEqual({ release: 1 }));
  });
});
```

Note: in the RollbackPage test the first click opens `ConfirmDialog` which renders a second `/^rollback$/i` button (confirm), so `getAllByRole(...)[1]` clicks the confirm. This matches the code (dialog Confirm button label `Rollback`). Verify ordering: table button first, dialog button appended later in DOM; `[1]` is confirm.

- [ ] **Step 6: Run tests and build**

Run: `npm run test -w @gateway/ui && npm run build -w @gateway/ui`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add model prices, enforcements and rollback pages"
```

---

### Task 11: Build scripts, CI update and final verification

**Files:**

- Modify: `package.json` (add `build:ui` script)
- Modify: `.github/workflows/control_plane_ci.yml` (UI test + build steps)
- Test: full suites + builds

**Interfaces:**

- Produces: root `build:ui`; CI builds/tests UI.

- [ ] **Step 1: Add root script to `package.json`**

Add to `"scripts"`:

```json
"build:ui": "npm run build -w @gateway/ui",
```

- [ ] **Step 2: Update `.github/workflows/control_plane_ci.yml`**

Add steps after `Check formatting`:

```yaml
- name: UI tests
  run: npm run test -w @gateway/ui -- --run

- name: Build UI
  run: npm run build -w @gateway/ui
```

(Place `Build UI` before the existing `Build` step or after gateway tests; either works since static serving tests use temp dist.)

- [ ] **Step 3: Verify everything**

Run:

- `npm run format:check`
- `npm run test -w @gateway/ui`
- `npm run build -w @gateway/ui`
- `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test TEST_REDIS_URL=redis://localhost:6379 npx jest "control-plane/packages" --runInBand`
- `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test TEST_REDIS_URL=redis://localhost:6379 npx jest tests/unit tests/integration/configSyncHttp.test.ts src/providers/google-vertex-ai/utils.test.ts src/tests/common.test.ts --runInBand`
- `npm run build`

Expected: all pass.

- [ ] **Step 4: Commit**

```bash
git add package.json .github/workflows/control_plane_ci.yml control-plane/packages/ui
git commit -m "ci: add control plane UI tests and build steps"
```

---

## Self-Review

**Spec coverage:**

- Admin API `POST /v1/admin/auth/login` (password, env claims, default provisioning, TTL) → Task 1.
- `GET /v1/admin/releases` → Task 2.
- Static serving + SPA fallback + JSON 404 + `UI_DIST_DIR` → Task 3.
- New `@gateway/ui` package with React/Vite/Tailwind/router → Task 4.
- Typed API client (Bearer, error parsing, 401 clear) / auth context / hooks / rule validation → Task 5.
- Primitives/editors/layout → Task 6.
- Login + Overview + protected routing → Task 7.
- Providers + Configs (with versions) → Task 8.
- API Keys (reveal once, rotate) + Policies (rules validation, bindings) → Task 9.
- Model Prices + Enforcements + Rollback → Task 10.
- Root `build:ui`, CI UI tests + build, full verification → Task 11.
- Out of scope items remain out of scope.

**Placeholder scan:** No TBD/TODO; all steps include concrete code/commands.

**Type consistency:**

- `api` methods return shapes matching Admin API JSON (`data` unwrapped; `/me` returns `{ auth }`).
- `Claims`, `Provider`, `ConfigRecord`, `ApiKeyRecord`, `Policy`, `ModelPrice`, `Enforcements`, `ReleaseSummary` used consistently across pages and tests.
- `PolicyRuleInput` fields (`metric`, `window`, `limit_amount`) match API payloads and `validatePolicyRules`.
- `JsonEditor` supports `ariaLabel` so `getByLabelText('Config JSON')`/`'Credentials JSON'` work in tests; pages pass that prop.
- `getByLabelText('Name')` in API keys test matches `Field label="Name"` wrapping `Input`.
- `signAdminToken` 3-arg signature used by login; existing 2-arg callers/tests unaffected.
- `createAdminApp` deps unchanged (`store?` optional); login uses `deps.pool.query`; releases uses pool query.

**Implementation notes:**

- `mountUi` uses `@hono/node-server/serve-static`; verify `/assets/*` root resolution during Task 3 tests (adjust `serveStatic` root/path option if needed).
- Toggle labels wrap checkbox so `getByLabelText('Gateway lockout')` works.
- Root Jest config `testPathIgnorePatterns` prevents root jest from running vitest UI tests; UI tests run via `npm run test -w @gateway/ui`.
- Use `waitFor` around async loads in tests to avoid flakiness.
