# Organization & Workspace Management + Switching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add full org/workspace CRUD (cascade + Redis cleanup), JWT-based workspace switching, data-plane eviction on workspace deletion, and UI org/workspace selectors + management pages.

**Architecture:** Admin API gains org/workspace repositories+routes, a cleanup helper that collects artifact keys from `release_manifests` before transactional cascade delete, `POST /v1/admin/auth/switch` re-minting a workspace-scoped JWT, extended `/me` with org/workspace names, and login fallback to the first workspace. Data-plane syncer evicts snapshots/key mappings when a workspace disappears from releases. UI auth context loads org/workspace lists, topbar selectors switch workspaces, and new Organizations/Workspaces pages manage them.

**Tech Stack:** TypeScript, Hono, zod, `pg`, vitest + RTL, React/Vite.

**Spec:** `docs/superpowers/specs/2026-12-24-org-workspace-management-design.md`

## Global Constraints

- Single platform admin (existing password login) can manage and switch across all orgs/workspaces; no per-user/RBAC changes.
- Switch re-mints JWT with same role, `{ orgId: workspace.org_id, workspaceId, role }`.
- Login default workspace resolution: valid env pair → first workspace by `created_at` → auto-provision default org/workspace.
- Delete cascades via existing FKs; Redis cleanup is best-effort post-commit using keys collected from `release_manifests` before delete.
- API responses for new org/workspace endpoints are camelCase: orgs `{ id, name, createdAt, workspaceCount }`, workspaces `{ id, organizationId, organizationName, name, createdAt }`.
- Data plane must stop serving a deleted workspace (syncer evicts snapshot + keyMap).
- Existing UI login/route tests must be updated for the new AuthProvider context loading (org/workspace list calls).
- Match repo Prettier formatting; UI tests via `npm run test -w @gateway/ui`; root Jest ignores UI tests.

---

## File Structure

```
control-plane/packages/
  schema/src/
    tenants.ts                    # zod schemas for org/workspace create/update + switch
    index.ts
  admin-api/src/
    repositories/cleanup.ts       # collect keys + cascade delete functions
    repositories/organizations.ts  # org repo
    repositories/workspaces.ts    # extend: list/create/update/remove
    routes/organizations.ts
    routes/workspaces.ts
    routes/auth.ts                # login fallback + switchHandler + meHandler
    app.ts                        # wire routes, /me, /auth/switch
    tests/{tenantsRepo,tenantsRoutes,authSwitch}.test.ts
src/middlewares/configResolver/
  syncer.ts                       # evict deleted workspaces
tests/unit/src/middlewares/configResolver/syncer.test.ts
control-plane/packages/ui/src/
  lib/types.ts                    # Organization, Workspace, MeResponse, SwitchResponse
  lib/api.ts                      # organizations/workspaces/switchWorkspace; me type
  lib/auth.tsx                    # context lists/selection/switchWorkspace/refreshContext
  components/Layout.tsx           # org/workspace selectors + nav items
  pages/OrganizationsPage.tsx
  pages/WorkspacesPage.tsx
  App.tsx                         # protected layout keyed by workspaceId + routes
  tests/{tenantsApi,topbar,tenantsPages}.test.tsx
  tests/login.test.tsx            # update mock handlers for lists
```

---

### Task 1: Cleanup helper + organizations/workspaces repositories

**Files:**

- Create: `control-plane/packages/admin-api/src/repositories/cleanup.ts`
- Create: `control-plane/packages/admin-api/src/repositories/organizations.ts`
- Modify: `control-plane/packages/admin-api/src/repositories/workspaces.ts`
- Test: `control-plane/packages/admin-api/tests/tenantsRepo.test.ts`

**Interfaces:**

- Produces:

  - `collectWorkspaceArtifactKeys(client, workspaceIds): Promise<string[]>`
  - `deleteWorkspaceWithCleanup(pool, store, workspaceId): Promise<boolean>`
  - `deleteOrganizationWithCleanup(pool, store, orgId): Promise<boolean>`
  - `createOrganizationRepo(pool)` → `list`, `get`, `create({name, initialWorkspaceName?})`, `update(id,{name})`, `remove(id, store?)`
  - extend `createWorkspaceRepo(pool)` with `list(orgId?)`, `get(id)`, `create(orgId,name)`, `update(id,name)`, `remove(id, store?)`

- [ ] **Step 1: Create `cleanup.ts`**

```ts
import {
  ArtifactStore,
  artifactRedisKey,
  manifestRedisKey,
  releaseRedisKey,
} from '@gateway/control-schema';

type Queryable = { query: (sql: string, params?: any[]) => Promise<any> };

export async function collectWorkspaceArtifactKeys(
  client: Queryable,
  workspaceIds: string[]
): Promise<string[]> {
  if (!workspaceIds.length) return [];
  const res = await client.query(
    'SELECT workspace_id, release, manifest FROM release_manifests WHERE workspace_id = ANY($1::uuid[])',
    [workspaceIds]
  );
  const keys = new Set<string>();
  for (const wsId of workspaceIds) keys.add(releaseRedisKey(wsId));
  for (const row of res.rows) {
    const wsId = row.workspace_id;
    keys.add(manifestRedisKey(wsId, Number(row.release)));
    const manifest: any = row.manifest ?? {};
    for (const [id, version] of Object.entries(manifest.configs ?? {})) {
      keys.add(artifactRedisKey('cfg', id, Number(version)));
    }
    for (const [id, version] of Object.entries(manifest.keys ?? {})) {
      keys.add(artifactRedisKey('key', id, Number(version)));
    }
    if (manifest.enforcements !== null && manifest.enforcements !== undefined) {
      keys.add(artifactRedisKey('enf', wsId, Number(manifest.enforcements)));
    }
    if (manifest.prices !== null && manifest.prices !== undefined) {
      keys.add(artifactRedisKey('price', wsId, Number(manifest.prices)));
    }
  }
  return Array.from(keys);
}

async function cleanupKeys(store: ArtifactStore | undefined, keys: string[]) {
  if (!store || !keys.length) return;
  try {
    await store.delete(...keys);
  } catch (err) {
    console.error('artifact cleanup error', err);
  }
}

export async function deleteWorkspaceWithCleanup(
  pool: { connect?: (...a: any[]) => Promise<any> },
  store: ArtifactStore | undefined,
  workspaceId: string
): Promise<boolean> {
  const client = await (pool as any).connect();
  let keys: string[] = [];
  try {
    await client.query('BEGIN');
    const ws = await client.query(
      'SELECT id FROM workspaces WHERE id = $1 FOR UPDATE',
      [workspaceId]
    );
    if (!ws.rows[0]) {
      await client.query('ROLLBACK');
      return false;
    }
    keys = await collectWorkspaceArtifactKeys(client, [workspaceId]);
    await client.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await cleanupKeys(store, keys);
  return true;
}

export async function deleteOrganizationWithCleanup(
  pool: { connect?: (...a: any[]) => Promise<any> },
  store: ArtifactStore | undefined,
  orgId: string
): Promise<boolean> {
  const client = await (pool as any).connect();
  let keys: string[] = [];
  try {
    await client.query('BEGIN');
    const org = await client.query(
      'SELECT id FROM organizations WHERE id = $1 FOR UPDATE',
      [orgId]
    );
    if (!org.rows[0]) {
      await client.query('ROLLBACK');
      return false;
    }
    const wsRes = await client.query(
      'SELECT id FROM workspaces WHERE org_id = $1',
      [orgId]
    );
    const workspaceIds = wsRes.rows.map((r: any) => r.id);
    keys = await collectWorkspaceArtifactKeys(client, workspaceIds);
    await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await cleanupKeys(store, keys);
  return true;
}
```

- [ ] **Step 2: Create `organizations.ts`**

```ts
import { ArtifactStore } from '@gateway/control-schema';
import { deleteOrganizationWithCleanup } from './cleanup';

export interface OrganizationRecord {
  id: string;
  name: string;
  createdAt: string;
  workspaceCount: number;
}

export interface WorkspaceRecord {
  id: string;
  organizationId: string;
  organizationName: string;
  name: string;
  createdAt: string;
}

function mapOrg(row: any): OrganizationRecord {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    workspaceCount: Number(row.workspace_count ?? 0),
  };
}

export function mapWorkspace(row: any): WorkspaceRecord {
  return {
    id: row.id,
    organizationId: row.org_id,
    organizationName: row.organization_name,
    name: row.name,
    createdAt: row.created_at,
  };
}

export function createOrganizationRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async list(): Promise<OrganizationRecord[]> {
      const res = await pool.query(
        `SELECT o.id, o.name, o.created_at, COUNT(w.id)::int AS workspace_count
         FROM organizations o
         LEFT JOIN workspaces w ON w.org_id = o.id
         GROUP BY o.id
         ORDER BY o.created_at`
      );
      return res.rows.map(mapOrg);
    },

    async get(id: string): Promise<OrganizationRecord | null> {
      const res = await pool.query(
        `SELECT o.id, o.name, o.created_at, COUNT(w.id)::int AS workspace_count
         FROM organizations o
         LEFT JOIN workspaces w ON w.org_id = o.id
         WHERE o.id = $1
         GROUP BY o.id`,
        [id]
      );
      return res.rows[0] ? mapOrg(res.rows[0]) : null;
    },

    async create(input: {
      name: string;
      initialWorkspaceName?: string;
    }): Promise<{
      organization: OrganizationRecord;
      workspace?: WorkspaceRecord;
    }> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const orgRes = await client.query(
          'INSERT INTO organizations (name) VALUES ($1) RETURNING *',
          [input.name]
        );
        const org = orgRes.rows[0];
        let workspace: WorkspaceRecord | undefined;
        const wsName = input.initialWorkspaceName?.trim();
        if (wsName) {
          const wsRes = await client.query(
            'INSERT INTO workspaces (org_id, name) VALUES ($1,$2) RETURNING *',
            [org.id, wsName]
          );
          workspace = mapWorkspace({
            ...wsRes.rows[0],
            organization_name: org.name,
          });
        }
        await client.query('COMMIT');
        return {
          organization: {
            id: org.id,
            name: org.name,
            createdAt: org.created_at,
            workspaceCount: workspace ? 1 : 0,
          },
          ...(workspace ? { workspace } : {}),
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async update(
      id: string,
      input: { name: string }
    ): Promise<OrganizationRecord | null> {
      const res = await pool.query(
        'UPDATE organizations SET name = $2 WHERE id = $1 RETURNING *',
        [id, input.name]
      );
      if (!res.rows[0]) return null;
      const row = res.rows[0];
      const count = await pool.query(
        'SELECT COUNT(*)::int AS c FROM workspaces WHERE org_id = $1',
        [id]
      );
      return {
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        workspaceCount: Number(count.rows[0]?.c ?? 0),
      };
    },

    async remove(id: string, store?: ArtifactStore): Promise<boolean> {
      return deleteOrganizationWithCleanup(pool, store, id);
    },
  };
}

export type OrganizationRepo = ReturnType<typeof createOrganizationRepo>;
```

- [ ] **Step 3: Extend `workspaces.ts`**

Add imports:

```ts
import { ArtifactStore } from '@gateway/control-schema';
import { deleteWorkspaceWithCleanup } from './cleanup';
import { mapWorkspace, type WorkspaceRecord } from './organizations';
```

Add methods to the returned object (before/after existing `getEnforcements`):

```ts
    async list(orgId?: string): Promise<WorkspaceRecord[]> {
      const base = `SELECT w.id, w.org_id, w.name, w.created_at, o.name AS organization_name
        FROM workspaces w JOIN organizations o ON o.id = w.org_id`;
      const res = await pool.query(
        orgId ? `${base} WHERE w.org_id = $1 ORDER BY w.created_at` : `${base} ORDER BY w.created_at`,
        orgId ? [orgId] : []
      );
      return res.rows.map(mapWorkspace);
    },

    async get(id: string): Promise<WorkspaceRecord | null> {
      const res = await pool.query(
        `SELECT w.id, w.org_id, w.name, w.created_at, o.name AS organization_name
         FROM workspaces w JOIN organizations o ON o.id = w.org_id
         WHERE w.id = $1`,
        [id]
      );
      return res.rows[0] ? mapWorkspace(res.rows[0]) : null;
    },

    async create(orgId: string, name: string): Promise<WorkspaceRecord | null> {
      const orgRes = await pool.query(
        'SELECT id, name FROM organizations WHERE id = $1',
        [orgId]
      );
      if (!orgRes.rows[0]) return null;
      const res = await pool.query(
        'INSERT INTO workspaces (org_id, name) VALUES ($1,$2) RETURNING *',
        [orgId, name]
      );
      return mapWorkspace({
        ...res.rows[0],
        organization_name: orgRes.rows[0].name,
      });
    },

    async update(id: string, name: string): Promise<WorkspaceRecord | null> {
      const res = await pool.query(
        `UPDATE workspaces w SET name = $2, updated_at = now()
         FROM organizations o
         WHERE w.id = $1 AND o.id = w.org_id
         RETURNING w.id, w.org_id, w.name, w.created_at, o.name AS organization_name`,
        [id, name]
      );
      return res.rows[0] ? mapWorkspace(res.rows[0]) : null;
    },

    async remove(id: string, store?: ArtifactStore): Promise<boolean> {
      return deleteWorkspaceWithCleanup(pool, store, id);
    },
```

- [ ] **Step 4: Write test `tenantsRepo.test.ts`**

```ts
import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createOrganizationRepo } from '../src/repositories/organizations';
import { createWorkspaceRepo } from '../src/repositories/workspaces';
import { createProviderRepo } from '../src/repositories/providers';
import { createConfigRepo } from '../src/repositories/configs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { publishPendingOnce } from '../src/publisher';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('tenant repositories', () => {
  let pool: Pool;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('creates orgs/workspaces, renames, and cascades deletes with cleanup', async () => {
    if (!DB_URL) return;
    const orgs = createOrganizationRepo(pool);
    const workspaces = createWorkspaceRepo(pool);
    const store = createArtifactStore(createMemoryKeyValue());

    await pool.query('TRUNCATE organizations RESTART IDENTITY CASCADE');
    const created = await orgs.create({
      name: 'Acme',
      initialWorkspaceName: 'Prod',
    });
    expect(created.organization.workspaceCount).toBe(1);
    expect(created.workspace?.organizationName).toBe('Acme');

    const org = created.organization;
    const ws = created.workspace!;
    const renamed = await orgs.update(org.id, { name: 'Acme Inc' });
    expect(renamed?.name).toBe('Acme Inc');

    const ws2 = await workspaces.create(org.id, 'Staging');
    expect(ws2?.organizationName).toBe('Acme Inc');
    expect(
      await workspaces.create('11111111-1111-1111-1111-111111111111', 'X')
    ).toBeNull();

    const listAll = await workspaces.list();
    expect(listAll.length).toBe(2);
    const listOrg = await workspaces.list(org.id);
    expect(listOrg.length).toBe(2);
    expect((await workspaces.update(ws2!.id, 'Staging-2'))?.name).toBe(
      'Staging-2'
    );

    // Seed resources + publish artifacts for the workspace.
    const providers = createProviderRepo(pool);
    const configs = createConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);
    await providers.create(ws.id, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const cfg = await configs.create(ws.id, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    await apiKeys.create(ws.id, { name: 'default', default_config_id: cfg.id });
    await publishPendingOnce({ pool, store });
    expect(await store.getManifest(ws.id, 1)).not.toBeNull();

    expect(await workspaces.remove(ws.id, store)).toBe(true);
    expect(await store.getManifest(ws.id, 1)).toBeNull();
    expect(await store.getRelease(ws.id)).toBeNull();
    expect(await store.getArtifact('cfg', cfg.id, 1)).toBeNull();
    expect(await workspaces.get(ws.id)).toBeNull();

    expect(await orgs.remove(org.id, store)).toBe(true);
    expect(await orgs.list()).toEqual([]);
    expect(await workspaces.list()).toEqual([]);
  });
});
```

- [ ] **Step 5: Run test**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/tenantsRepo.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add org/workspace repositories with cascade cleanup"
```

---

### Task 2: Schema validation + Admin routes for organizations/workspaces

**Files:**

- Create: `control-plane/packages/schema/src/tenants.ts`
- Modify: `control-plane/packages/schema/src/index.ts`
- Create: `control-plane/packages/admin-api/src/routes/organizations.ts`
- Create: `control-plane/packages/admin-api/src/routes/workspaces.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Test: `control-plane/packages/admin-api/tests/tenantsRoutes.test.ts`

**Interfaces:**

- Produces:

  - `organizationCreateSchema`, `organizationUpdateSchema`, `workspaceCreateSchema`, `workspaceUpdateSchema`, `switchWorkspaceSchema`
  - Routes `/v1/admin/organizations`, `/v1/admin/workspaces`

- [ ] **Step 1: Create `schema/src/tenants.ts` and export it**

```ts
import { z } from 'zod';

const nameSchema = z.string().trim().min(1);

export const organizationCreateSchema = z.object({
  name: nameSchema,
  initialWorkspaceName: nameSchema.optional(),
});

export const organizationUpdateSchema = z.object({
  name: nameSchema,
});

export const workspaceCreateSchema = z.object({
  orgId: z.string().uuid(),
  name: nameSchema,
});

export const workspaceUpdateSchema = z.object({
  name: nameSchema,
});

export const switchWorkspaceSchema = z.object({
  workspaceId: z.string().uuid(),
});
```

Add `export * from './tenants';` to `schema/src/index.ts`.

- [ ] **Step 2: Create `routes/organizations.ts`**

```ts
import { Hono } from 'hono';
import {
  organizationCreateSchema,
  organizationUpdateSchema,
  ArtifactStore,
} from '@gateway/control-schema';
import type { OrganizationRepo } from '../repositories/organizations';
import type { AdminEnv } from '../auth';

export function organizationRoutes(
  repo: OrganizationRepo,
  store?: ArtifactStore
): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list() });
  });

  app.post('/', async (c) => {
    const parsed = organizationCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    return c.json({ data: await repo.create(parsed.data) }, 201);
  });

  app.patch('/:id', async (c) => {
    const parsed = organizationUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.update(c.req.param('id'), parsed.data);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.req.param('id'), store);
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
```

- [ ] **Step 3: Create `routes/workspaces.ts`**

```ts
import { Hono } from 'hono';
import {
  workspaceCreateSchema,
  workspaceUpdateSchema,
  ArtifactStore,
} from '@gateway/control-schema';
import type { WorkspaceRepo } from '../repositories/workspaces';
import type { AdminEnv } from '../auth';

export function workspaceRoutes(
  repo: WorkspaceRepo,
  store?: ArtifactStore
): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    const orgId = c.req.query('orgId');
    return c.json({ data: await repo.list(orgId) });
  });

  app.post('/', async (c) => {
    const parsed = workspaceCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.create(parsed.data.orgId, parsed.data.name);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec }, 201);
  });

  app.patch('/:id', async (c) => {
    const parsed = workspaceUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.update(c.req.param('id'), parsed.data.name);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.req.param('id'), store);
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
```

- [ ] **Step 4: Wire routes in `app.ts`**

Imports:

```ts
import { createOrganizationRepo } from './repositories/organizations';
import { organizationRoutes } from './routes/organizations';
import { createWorkspaceRepo } from './repositories/workspaces';
import { workspaceRoutes } from './routes/workspaces';
```

Routes (after auth middleware, alongside other admin routes):

```ts
app.route(
  '/v1/admin/organizations',
  organizationRoutes(createOrganizationRepo(deps.pool), deps.store)
);
app.route(
  '/v1/admin/workspaces',
  workspaceRoutes(createWorkspaceRepo(deps.pool), deps.store)
);
```

- [ ] **Step 5: Write test `tenantsRoutes.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('organizations and workspaces routes', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;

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
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  const headers = () => ({
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  });

  it('CRUDs organizations and workspaces with validation', async () => {
    if (!DB_URL) return;
    const bad = await app.request('/v1/admin/organizations', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: '  ' }),
    });
    expect(bad.status).toBe(400);

    const createOrg = await app.request('/v1/admin/organizations', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: 'Acme', initialWorkspaceName: 'Prod' }),
    });
    expect(createOrg.status).toBe(201);
    const created = ((await createOrg.json()) as any).data;
    const orgId = created.organization.id;
    expect(created.workspace.organizationId).toBe(orgId);

    const orgs = await app.request('/v1/admin/organizations', {
      headers: headers(),
    });
    const orgList = ((await orgs.json()) as any).data;
    expect(orgList.find((o: any) => o.id === orgId).workspaceCount).toBe(1);

    const createWs = await app.request('/v1/admin/workspaces', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ orgId, name: 'Staging' }),
    });
    expect(createWs.status).toBe(201);
    const ws = ((await createWs.json()) as any).data;
    expect(ws.organizationName).toBe('Acme');

    const missingOrg = await app.request('/v1/admin/workspaces', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        orgId: '11111111-1111-1111-1111-111111111111',
        name: 'X',
      }),
    });
    expect(missingOrg.status).toBe(404);

    const filtered = await app.request(`/v1/admin/workspaces?orgId=${orgId}`, {
      headers: headers(),
    });
    expect(((await filtered.json()) as any).data.length).toBe(2);

    const rename = await app.request(`/v1/admin/workspaces/${ws.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ name: 'Staging-2' }),
    });
    expect(((await rename.json()) as any).data.name).toBe('Staging-2');

    const delWs = await app.request(`/v1/admin/workspaces/${ws.id}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(delWs.status).toBe(200);

    const delOrg = await app.request(`/v1/admin/organizations/${orgId}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(delOrg.status).toBe(200);
  });
});
```

- [ ] **Step 6: Run tests**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/tenantsRoutes.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add control-plane/packages/schema control-plane/packages/admin-api
git commit -m "feat(admin-api): add organization and workspace admin routes"
```

---

### Task 3: Auth switch endpoint + `/me` context + login fallback

**Files:**

- Modify: `control-plane/packages/admin-api/src/routes/auth.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Modify: `control-plane/packages/admin-api/tests/login.test.ts`
- Test: `control-plane/packages/admin-api/tests/authSwitch.test.ts`

**Interfaces:**

- Produces: `switchHandler(pool)`, `meHandler(pool)`; `POST /v1/admin/auth/switch`; `GET /v1/admin/me` returns `{ auth, organization, workspace }`.
- Login `resolveClaims` fallback: env pair (if exists) → first workspace → auto-provision default.

- [ ] **Step 1: Update `routes/auth.ts`**

Import `switchWorkspaceSchema` from `@gateway/control-schema`.

Replace `resolveClaims` with:

```ts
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
```

Update `loginHandler` error branch (resolveClaims no longer returns error):

```ts
const resolved = await resolveClaims(pool);
if (!resolved.claims) {
  return c.json({ error: 'login_failed' }, 500);
}
```

(or keep existing check; resolveClaims always returns claims now.)

Add handlers:

```ts
function ttlSeconds(): number {
  const ttlRaw = Number(process.env.ADMIN_SESSION_TTL_SECONDS || 43200);
  return Number.isFinite(ttlRaw) && ttlRaw > 0 ? Math.floor(ttlRaw) : 43200;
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
```

Use `ttlSeconds()` inside `loginHandler` too (replace inline computation).

- [ ] **Step 2: Update `app.ts`**

Imports add `switchHandler`, `meHandler` from `./routes/auth`.

Replace `/v1/admin/me` route with:

```ts
app.get('/v1/admin/me', meHandler(deps.pool));
```

After `app.use('/v1/admin/*', adminAuthMiddleware);` add:

```ts
app.post('/v1/admin/auth/switch', switchHandler(deps.pool));
```

- [ ] **Step 3: Update `login.test.ts`**

- In "uses configured org/workspace claims..." the last part currently expects 500 for missing env workspace; with fallback it now returns 200 scoped to an existing workspace (the configured ws `w2` is the first workspace? default ws exists from prior test? Test order executes tests sequentially; in this test, before it, default provisioning created default org/ws; then creates org o2/ws w2. Setting `ADMIN_WORKSPACE_ID` invalid → fallback picks first workspace by created_at = default workspace). Change expectation to `expect(missing.status).toBe(200)` and assert returned `auth.workspaceId` is the default workspace id (`00000000-0000-0000-0000-000000000002`) or just status 200. Use:

```ts
const missing = await app.request('/v1/admin/auth/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: 'secret' }),
});
expect(missing.status).toBe(200);
const missingData = ((await missing.json()) as any).data;
expect(missingData.auth.workspaceId).toBe(
  '00000000-0000-0000-0000-000000000002'
);
```

- Add an assertion that `/me` includes names in the default provisioning test:

```ts
const meBody = (await me.json()) as any;
expect(meBody.organization.name).toBe('Default Organization');
expect(meBody.workspace.name).toBe('Default Workspace');
```

- [ ] **Step 4: Write test `authSwitch.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('auth switch', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let org1Id: string;
  let ws1Id: string;
  let org2Id: string;
  let ws2Id: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org1 = await client.query(
      "INSERT INTO organizations (name) VALUES ('Org One') RETURNING id"
    );
    const ws1 = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'WS One') RETURNING id",
      [org1.rows[0].id]
    );
    const org2 = await client.query(
      "INSERT INTO organizations (name) VALUES ('Org Two') RETURNING id"
    );
    const ws2 = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'WS Two') RETURNING id",
      [org2.rows[0].id]
    );
    org1Id = org1.rows[0].id;
    ws1Id = ws1.rows[0].id;
    org2Id = org2.rows[0].id;
    ws2Id = ws2.rows[0].id;
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org1Id,
      workspaceId: ws1Id,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('re-mints token scoped to another workspace and exposes names on /me', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/auth/switch', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ workspaceId: ws2Id }),
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as any).data;
    expect(data.auth).toEqual({
      orgId: org2Id,
      workspaceId: ws2Id,
      role: 'org_admin',
    });
    expect(data.organization).toEqual({ id: org2Id, name: 'Org Two' });
    expect(data.workspace).toEqual({ id: ws2Id, name: 'WS Two' });

    const me = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${data.token}` },
    });
    const meBody = (await me.json()) as any;
    expect(meBody.auth.workspaceId).toBe(ws2Id);
    expect(meBody.organization.name).toBe('Org Two');
    expect(meBody.workspace.name).toBe('WS Two');
  });

  it('validates input and missing workspace', async () => {
    if (!DB_URL) return;
    const headers = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    };
    const bad = await app.request('/v1/admin/auth/switch', {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId: 'nope' }),
    });
    expect(bad.status).toBe(400);
    const missing = await app.request('/v1/admin/auth/switch', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: '11111111-1111-1111-1111-111111111111',
      }),
    });
    expect(missing.status).toBe(404);
  });
});
```

- [ ] **Step 5: Run tests**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/login.test.ts control-plane/packages/admin-api/tests/authSwitch.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add workspace switch, /me context and login workspace fallback"
```

---

### Task 4: Data-plane syncer eviction on workspace deletion

**Files:**

- Modify: `src/middlewares/configResolver/syncer.ts`
- Test: `tests/unit/src/middlewares/configResolver/syncer.test.ts`

**Interfaces:**

- Produces: syncer removes snapshot and `keyMap` entries for a workspace absent from `fetchReleases`.

- [ ] **Step 1: Update `syncer.ts`**

Add private helper inside `WorkspaceSyncer`:

```ts
  private evictWorkspace(workspaceId: string) {
    this.snapshots.delete(workspaceId);
    for (const [hash, info] of Array.from(this.keyMap.entries())) {
      if (info.workspaceId === workspaceId) this.keyMap.delete(hash);
    }
  }
```

Update `ensureFresh`:

```ts
try {
  const releases = await this.opts.client.fetchReleases(ctx, [workspaceId]);
  const remote = releases[workspaceId] as number | undefined;
  if (remote === undefined || remote === null) {
    this.evictWorkspace(workspaceId);
    return;
  }
  if (remote > snapshot.release) {
    await this.applyRelease(workspaceId, remote, ctx);
  } else {
    snapshot.lastCheckedAt = this.now();
  }
} catch {
  // keep stale snapshot; retry next tick
  snapshot.lastCheckedAt = this.now();
}
```

Update `pollDue` loop:

```ts
for (const ws of due) {
  const snap = this.snapshots.get(ws);
  if (!snap) continue;
  const remote = releases[ws] as number | undefined;
  if (remote === undefined || remote === null) {
    this.evictWorkspace(ws);
    continue;
  }
  if (remote > snap.release) {
    await this.applyRelease(ws, remote, ctx);
  } else {
    snap.lastCheckedAt = this.now();
  }
}
```

- [ ] **Step 2: Add test to `syncer.test.ts`**

```ts
it('evicts snapshot and key mapping when workspace is deleted', async () => {
  let now = 0;
  const client = makeClient();
  const syncer = new WorkspaceSyncer({
    client,
    store: createArtifactStore(),
    pollIntervalMs: 100,
    now: () => now,
  });
  await syncer.seedFromBootstrap(
    {
      workspaceId: 'ws-del',
      release: 1,
      keyId: 'key-del',
      manifest: {
        workspaceId: 'ws-del',
        release: 1,
        configs: {},
        keys: { 'key-del': 1 },
        enforcements: null,
      },
      artifacts: {},
    },
    'hash-del'
  );
  expect(syncer.getKeyInfo('hash-del')).toEqual({
    workspaceId: 'ws-del',
    keyId: 'key-del',
  });

  now = 500;
  client.fetchReleases.mockResolvedValueOnce({});
  await syncer.ensureFresh('ws-del', ctx);
  expect(syncer.getSnapshot('ws-del')).toBeNull();
  expect(syncer.getKeyInfo('hash-del')).toBeUndefined();
});
```

- [ ] **Step 3: Run tests**

Run: `npx jest tests/unit/src/middlewares/configResolver/syncer.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/middlewares/configResolver/syncer.ts tests/unit/src/middlewares/configResolver/syncer.test.ts
git commit -m "feat(gateway): evict cached workspace when deleted in control plane"
```

---

### Task 5: UI types + API client for organizations/workspaces/switch

**Files:**

- Modify: `control-plane/packages/ui/src/lib/types.ts`
- Modify: `control-plane/packages/ui/src/lib/api.ts`
- Test: `control-plane/packages/ui/tests/tenantsApi.test.ts`

**Interfaces:**

- Produces: `Organization`, `Workspace`, `MeResponse`, `SwitchResult`; `api.organizations`, `api.workspaces`, `api.switchWorkspace`.

- [ ] **Step 1: Add types to `types.ts`**

```ts
export interface Organization {
  id: string;
  name: string;
  createdAt: string;
  workspaceCount: number;
}

export interface Workspace {
  id: string;
  organizationId: string;
  organizationName: string;
  name: string;
  createdAt: string;
}

export interface MeResponse {
  auth: Claims;
  organization: { id: string; name: string } | null;
  workspace: { id: string; name: string } | null;
}

export interface SwitchResult {
  token: string;
  auth: Claims;
  organization: { id: string; name: string };
  workspace: { id: string; name: string };
}
```

- [ ] **Step 2: Update `api.ts`**

Import new types (`Organization`, `Workspace`, `MeResponse`, `SwitchResult`).

Change `me: () => request<{ auth: Claims }>('GET', '/v1/admin/me')` to:

```ts
  me: () => request<MeResponse>('GET', '/v1/admin/me'),
```

Add inside `api` object (before `providers`):

```ts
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
      request<{ deleted: boolean }>(
        'DELETE',
        `/v1/admin/organizations/${id}`
      ),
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
```

- [ ] **Step 3: Write test `tenantsApi.test.ts`**

```ts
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
```

- [ ] **Step 4: Run tests**

Run: `npm run test -w @gateway/ui`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add org/workspace and switch API client methods"
```

---

### Task 6: UI auth context (org/workspace lists, switch, refresh)

**Files:**

- Modify: `control-plane/packages/ui/src/lib/auth.tsx`
- Modify: `control-plane/packages/ui/tests/login.test.tsx`

**Interfaces:**

- Produces `useAuth()` with `organization`, `workspace`, `organizations`, `workspaces`, `switchWorkspace`, `refreshContext`; `useOptionalAuth()`.

- [ ] **Step 1: Update `auth.tsx`**

Replace file with:

```tsx
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { api, getToken, setToken, setUnauthorizedHandler } from './api';
import type { Claims, Organization, Workspace } from './types';

const ORG_KEY = 'portkey_admin_org_id';

export interface AuthContextValue {
  token: string | null;
  auth: Claims | null;
  organization: { id: string; name: string } | null;
  workspace: { id: string; name: string } | null;
  organizations: Organization[];
  workspaces: Workspace[];
  loading: boolean;
  login: (password: string) => Promise<void>;
  logout: () => void;
  refreshContext: () => Promise<void>;
  switchWorkspace: (workspaceId: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(getToken());
  const [auth, setAuth] = useState<Claims | null>(null);
  const [organization, setOrganization] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [workspace, setWorkspace] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState<boolean>(!!getToken());

  const logout = () => {
    setToken(null);
    setTokenState(null);
    setAuth(null);
    setOrganization(null);
    setWorkspace(null);
    setOrganizations([]);
    setWorkspaces([]);
  };

  const loadContext = async () => {
    const [me, orgs, wss] = await Promise.all([
      api.me(),
      api.organizations.list(),
      api.workspaces.list(),
    ]);
    setAuth(me.auth);
    setOrganization(me.organization);
    setWorkspace(me.workspace);
    setOrganizations(orgs);
    setWorkspaces(wss);
    if (me.organization) localStorage.setItem(ORG_KEY, me.organization.id);
  };

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setTokenState(null);
      setAuth(null);
      setOrganization(null);
      setWorkspace(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    loadContext()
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
    await loadContext();
  };

  const refreshContext = async () => {
    await loadContext();
  };

  const switchWorkspace = async (workspaceId: string) => {
    const res = await api.switchWorkspace(workspaceId);
    setToken(res.token);
    setTokenState(res.token);
    setAuth(res.auth);
    setOrganization(res.organization);
    setWorkspace(res.workspace);
    localStorage.setItem(ORG_KEY, res.organization.id);
    await loadContext();
  };

  return (
    <AuthContext.Provider
      value={{
        token,
        auth,
        organization,
        workspace,
        organizations,
        workspaces,
        loading,
        login,
        logout,
        refreshContext,
        switchWorkspace,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}
```

- [ ] **Step 2: Update `tests/login.test.tsx` mock handlers**

In the success test, add handlers for the context lists:

```ts
if (url === '/v1/admin/organizations') return { body: { data: [] } };
if (url === '/v1/admin/workspaces') return { body: { data: [] } };
```

(And in `/v1/admin/me` response, keep `{ auth }`; `organization`/`workspace` may be omitted/null.)

- [ ] **Step 3: Run tests**

Run: `npm run test -w @gateway/ui`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): extend auth context with org/workspace lists and switching"
```

---

### Task 7: Topbar org/workspace selectors + layout remount on switch

**Files:**

- Modify: `control-plane/packages/ui/src/components/Layout.tsx`
- Modify: `control-plane/packages/ui/src/App.tsx`
- Test: `control-plane/packages/ui/tests/topbar.test.tsx`

**Interfaces:**

- Consumes `useAuth` fields; produces topbar `Organization`/`Workspace` selects and nav items `/organizations`, `/workspaces`.

- [ ] **Step 1: Update `Layout.tsx`**

Add state import `useState` from `react`, `Select` from `./ui`, and use auth fields:

```tsx
import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Button, Select } from './ui';
```

Nav items add:

```tsx
  { to: '/organizations', label: 'Organizations' },
  { to: '/workspaces', label: 'Workspaces' },
```

Replace component body:

```tsx
export function Layout() {
  const {
    auth,
    organization,
    organizations,
    workspaces,
    switchWorkspace,
    logout,
  } = useAuth();
  const [switching, setSwitching] = useState(false);

  const rememberedOrg =
    (typeof localStorage !== 'undefined' &&
      localStorage.getItem('portkey_admin_org_id')) ||
    '';
  const activeOrgId =
    organization?.id ||
    (organizations.some((o) => o.id === rememberedOrg)
      ? rememberedOrg
      : organizations[0]?.id ?? '');
  const orgWorkspaces = workspaces.filter(
    (w) => w.organizationId === activeOrgId
  );

  const onOrgChange = async (orgId: string) => {
    localStorage.setItem('portkey_admin_org_id', orgId);
    const list = workspaces.filter((w) => w.organizationId === orgId);
    if (!list.length) return;
    const target = list.find((w) => w.id === auth?.workspaceId) ?? list[0];
    if (target.id !== auth?.workspaceId) {
      setSwitching(true);
      try {
        await switchWorkspace(target.id);
      } finally {
        setSwitching(false);
      }
    }
  };

  const onWorkspaceChange = async (workspaceId: string) => {
    if (workspaceId === auth?.workspaceId) return;
    setSwitching(true);
    try {
      await switchWorkspace(workspaceId);
    } finally {
      setSwitching(false);
    }
  };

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
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-gray-600">
            <Select
              aria-label="Organization"
              className="w-40"
              value={activeOrgId}
              onChange={(e) => onOrgChange(e.target.value)}
            >
              {organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Workspace"
              className="w-48"
              value={auth?.workspaceId ?? ''}
              disabled={switching}
              onChange={(e) => onWorkspaceChange(e.target.value)}
            >
              {orgWorkspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
            {auth && <span>{auth.role}</span>}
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

- [ ] **Step 2: Update `App.tsx` keying + routes later (pages added Task 8)**

Replace `Protected` usage with `ProtectedLayout`:

```tsx
function ProtectedLayout() {
  const { token, loading, auth } = useAuth();
  if (loading) {
    return <div className="p-8 text-sm text-gray-500">Loading…</div>;
  }
  if (!token) return <Navigate to="/login" replace />;
  return <Layout key={auth?.workspaceId ?? 'none'} />;
}
```

In `AppRoutes`:

```tsx
<Route element={<ProtectedLayout />}>
  <Route path="/overview" element={<OverviewPage />} />
  ...
</Route>
```

(Remove the old `Protected` component/wrapper.)

- [ ] **Step 3: Write test `topbar.test.tsx`**

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const switchWorkspace = vi.fn().mockResolvedValue(undefined);
const authValue: any = {
  token: 'tok',
  auth: { orgId: 'o1', workspaceId: 'w1', role: 'org_admin' },
  organization: { id: 'o1', name: 'Org One' },
  workspace: { id: 'w1', name: 'WS One' },
  organizations: [
    { id: 'o1', name: 'Org One', createdAt: '', workspaceCount: 1 },
    { id: 'o2', name: 'Org Two', createdAt: '', workspaceCount: 1 },
  ],
  workspaces: [
    {
      id: 'w1',
      organizationId: 'o1',
      organizationName: 'Org One',
      name: 'WS One',
      createdAt: '',
    },
    {
      id: 'w2',
      organizationId: 'o2',
      organizationName: 'Org Two',
      name: 'WS Two',
      createdAt: '',
    },
  ],
  loading: false,
  login: vi.fn(),
  logout: vi.fn(),
  refreshContext: vi.fn(),
  switchWorkspace,
};

vi.mock('../src/lib/auth', () => ({
  useAuth: () => authValue,
  useOptionalAuth: () => authValue,
  AuthProvider: ({ children }: any) => children,
}));

import { Layout } from '../src/components/Layout';

describe('topbar org/workspace switcher', () => {
  beforeEach(() => {
    localStorage.clear();
    switchWorkspace.mockClear();
  });

  function renderLayout() {
    render(
      <MemoryRouter initialEntries={['/overview']}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/overview" element={<div>content</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
  }

  it('switches workspace when selecting another workspace', () => {
    renderLayout();
    fireEvent.change(screen.getByLabelText('Workspace'), {
      target: { value: 'w1' },
    });
    expect(switchWorkspace).not.toHaveBeenCalled();
  });

  it('switches to another org workspace when org changes', () => {
    renderLayout();
    fireEvent.change(screen.getByLabelText('Organization'), {
      target: { value: 'o2' },
    });
    expect(switchWorkspace).toHaveBeenCalledWith('w2');
  });

  it('calls switchWorkspace when using workspace selector for same org', () => {
    authValue.workspaces = [
      {
        id: 'w1',
        organizationId: 'o1',
        organizationName: 'Org One',
        name: 'WS One',
        createdAt: '',
      },
      {
        id: 'w1b',
        organizationId: 'o1',
        organizationName: 'Org One',
        name: 'WS One B',
        createdAt: '',
      },
      {
        id: 'w2',
        organizationId: 'o2',
        organizationName: 'Org Two',
        name: 'WS Two',
        createdAt: '',
      },
    ];
    renderLayout();
    fireEvent.change(screen.getByLabelText('Workspace'), {
      target: { value: 'w1b' },
    });
    expect(switchWorkspace).toHaveBeenCalledWith('w1b');
  });
});
```

- [ ] **Step 4: Run tests**

Run: `npm run test -w @gateway/ui`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add org/workspace switcher to topbar and remount on switch"
```

---

### Task 8: Organizations + Workspaces management pages

**Files:**

- Create: `control-plane/packages/ui/src/pages/OrganizationsPage.tsx`
- Create: `control-plane/packages/ui/src/pages/WorkspacesPage.tsx`
- Modify: `control-plane/packages/ui/src/App.tsx` (routes)
- Test: `control-plane/packages/ui/tests/tenantsPages.test.tsx`

**Interfaces:**

- Consumes `api.organizations`, `api.workspaces`, `useOptionalAuth`.

- [ ] **Step 1: Create `pages/OrganizationsPage.tsx`**

```tsx
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useOptionalAuth } from '../lib/auth';
import type { Organization } from '../lib/types';
import {
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
} from '../components/ui';

export function OrganizationsPage() {
  const { data, error, loading, reload } = useLoad(() =>
    api.organizations.list()
  );
  const authCtx = useOptionalAuth();
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Organization | null;
  }>({ open: false, editing: null });
  const [name, setName] = useState('');
  const [initialWorkspaceName, setInitialWorkspaceName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Organization | null>(null);

  const openModal = (editing: Organization | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setName(editing?.name ?? '');
    setInitialWorkspaceName('');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const afterMutation = async () => {
    reload();
    await authCtx?.refreshContext();
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      if (modal.editing) {
        await api.organizations.update(modal.editing.id, { name });
      } else {
        await api.organizations.create({
          name,
          ...(initialWorkspaceName.trim()
            ? { initialWorkspaceName: initialWorkspaceName.trim() }
            : {}),
        });
      }
      closeModal();
      await afterMutation();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    const deletedId = deleteTarget.id;
    setDeleteTarget(null);
    setActionError(null);
    try {
      await api.organizations.remove(deletedId);
      await reload();
      if (authCtx) {
        const remaining = await api.workspaces.list();
        const currentWs = authCtx.auth?.workspaceId;
        if (currentWs && !remaining.some((w) => w.id === currentWs)) {
          if (remaining[0]) await authCtx.switchWorkspace(remaining[0].id);
          else authCtx.logout();
        } else {
          await authCtx.refreshContext();
        }
      }
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
    }
  };

  return (
    <div>
      <PageHeader
        title="Organizations"
        action={
          <Button onClick={() => openModal(null)}>New organization</Button>
        }
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !data?.length ? (
        <p className="text-sm text-gray-500">No organizations yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Name</th>
                <th className="p-3">Workspaces</th>
                <th className="p-3">Created</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {data.map((org) => (
                <tr
                  key={org.id}
                  className="border-b border-gray-100 last:border-0"
                >
                  <td className="p-3 font-medium">{org.name}</td>
                  <td className="p-3">{org.workspaceCount}</td>
                  <td className="p-3 text-xs text-gray-600">
                    {org.createdAt
                      ? new Date(org.createdAt).toLocaleString()
                      : '—'}
                  </td>
                  <td className="p-3 text-right">
                    <Button variant="outline" onClick={() => openModal(org)}>
                      Edit
                    </Button>{' '}
                    <Button
                      variant="danger"
                      onClick={() => setDeleteTarget(org)}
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
          title={modal.editing ? 'Edit organization' : 'Create organization'}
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
            {!modal.editing && (
              <Field label="Initial workspace name (optional)">
                <Input
                  value={initialWorkspaceName}
                  onChange={(e) => setInitialWorkspaceName(e.target.value)}
                />
              </Field>
            )}
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete organization"
          message={`Delete organization ${deleteTarget.name} and all its workspaces/resources?`}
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

- [ ] **Step 2: Create `pages/WorkspacesPage.tsx`**

```tsx
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/useLoad';
import { useOptionalAuth } from '../lib/auth';
import type { Organization, Workspace } from '../lib/types';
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

export function WorkspacesPage() {
  const { data, error, loading, reload } = useLoad(() =>
    Promise.all([api.workspaces.list(), api.organizations.list()])
  );
  const workspaces = data?.[0] ?? [];
  const organizations: Organization[] = data?.[1] ?? [];
  const authCtx = useOptionalAuth();
  const [actionError, setActionError] = useState<string | null>(null);
  const [modal, setModal] = useState<{
    open: boolean;
    editing: Workspace | null;
  }>({ open: false, editing: null });
  const [orgId, setOrgId] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null);

  const openModal = (editing: Workspace | null) => {
    setActionError(null);
    setModal({ open: true, editing });
    setOrgId(
      editing?.organizationId ||
        authCtx?.organization?.id ||
        organizations[0]?.id ||
        ''
    );
    setName(editing?.name ?? '');
  };
  const closeModal = () => setModal({ open: false, editing: null });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setSaving(true);
    try {
      if (modal.editing) {
        await api.workspaces.update(modal.editing.id, { name });
      } else {
        await api.workspaces.create({ orgId, name });
      }
      closeModal();
      reload();
      await authCtx?.refreshContext();
    } catch (err: any) {
      setActionError(err?.message ?? 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setActionError(null);
    try {
      await api.workspaces.remove(target.id);
      const remaining = await api.workspaces.list();
      if (authCtx && authCtx.auth?.workspaceId === target.id) {
        if (remaining[0]) await authCtx.switchWorkspace(remaining[0].id);
        else authCtx.logout();
      } else {
        await authCtx?.refreshContext();
      }
      reload();
    } catch (err: any) {
      setActionError(err?.message ?? 'Delete failed');
    }
  };

  const onSwitch = async (workspace: Workspace) => {
    try {
      await authCtx?.switchWorkspace(workspace.id);
    } catch (err: any) {
      setActionError(err?.message ?? 'Switch failed');
    }
  };

  return (
    <div>
      <PageHeader
        title="Workspaces"
        action={<Button onClick={() => openModal(null)}>New workspace</Button>}
      />
      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : !workspaces.length ? (
        <p className="text-sm text-gray-500">No workspaces yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="p-3">Workspace</th>
                <th className="p-3">Organization</th>
                <th className="p-3">Created</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {workspaces.map((w) => {
                const active = authCtx?.auth?.workspaceId === w.id;
                return (
                  <tr
                    key={w.id}
                    className="border-b border-gray-100 last:border-0"
                  >
                    <td className="p-3 font-medium">
                      {w.name} {active && <Badge tone="green">active</Badge>}
                    </td>
                    <td className="p-3">{w.organizationName}</td>
                    <td className="p-3 text-xs text-gray-600">
                      {w.createdAt
                        ? new Date(w.createdAt).toLocaleString()
                        : '—'}
                    </td>
                    <td className="p-3 text-right">
                      {!active && (
                        <>
                          <Button variant="outline" onClick={() => onSwitch(w)}>
                            Switch
                          </Button>{' '}
                        </>
                      )}
                      <Button variant="outline" onClick={() => openModal(w)}>
                        Edit
                      </Button> <Button
                        variant="danger"
                        onClick={() => setDeleteTarget(w)}
                      >
                        Delete
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {modal.open && (
        <Modal
          title={modal.editing ? 'Edit workspace' : 'Create workspace'}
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
            <Field label="Organization">
              <Select
                value={orgId}
                disabled={Boolean(modal.editing)}
                onChange={(e) => setOrgId(e.target.value)}
              >
                {organizations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete workspace"
          message={`Delete workspace ${deleteTarget.name} and all its resources?`}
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
import { OrganizationsPage } from './pages/OrganizationsPage';
import { WorkspacesPage } from './pages/WorkspacesPage';
```

Inside protected group:

```tsx
        <Route path="/organizations" element={<OrganizationsPage />} />
        <Route path="/workspaces" element={<WorkspacesPage />} />
```

- [ ] **Step 4: Write test `tenantsPages.test.tsx`**

```tsx
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OrganizationsPage } from '../src/pages/OrganizationsPage';
import { WorkspacesPage } from '../src/pages/WorkspacesPage';
import { mockFetch, jsonBody } from './mockApi';

vi.mock('../src/lib/auth', () => ({
  useOptionalAuth: () => null,
  useAuth: () => {
    throw new Error('not used');
  },
}));

describe('OrganizationsPage', () => {
  beforeEach(() => localStorage.clear());

  it('creates and lists organizations', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/organizations' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              organization: {
                id: 'o1',
                name: 'Acme',
                createdAt: new Date().toISOString(),
                workspaceCount: 1,
              },
              workspace: {
                id: 'w1',
                organizationId: 'o1',
                organizationName: 'Acme',
                name: 'Prod',
                createdAt: new Date().toISOString(),
              },
            },
          },
        };
      }
      if (url === '/v1/admin/organizations') {
        return {
          body: {
            data: [
              {
                id: 'o0',
                name: 'Existing',
                createdAt: new Date().toISOString(),
                workspaceCount: 0,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });
    render(<OrganizationsPage />);
    expect(await screen.findByText('Existing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /new organization/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Acme' },
    });
    fireEvent.change(
      screen.getByLabelText('Initial workspace name (optional)'),
      {
        target: { value: 'Prod' },
      }
    );
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toEqual({
      name: 'Acme',
      initialWorkspaceName: 'Prod',
    });
  });
});

describe('WorkspacesPage', () => {
  beforeEach(() => localStorage.clear());

  it('lists workspaces and creates one', async () => {
    const posts: any[] = [];
    mockFetch((url, init) => {
      if (url === '/v1/admin/workspaces' && init?.method === 'POST') {
        posts.push(jsonBody(init));
        return {
          status: 201,
          body: {
            data: {
              id: 'w2',
              organizationId: 'o1',
              organizationName: 'Acme',
              name: 'Staging',
              createdAt: new Date().toISOString(),
            },
          },
        };
      }
      if (url === '/v1/admin/workspaces') {
        return {
          body: {
            data: [
              {
                id: 'w1',
                organizationId: 'o1',
                organizationName: 'Acme',
                name: 'Prod',
                createdAt: new Date().toISOString(),
              },
            ],
          },
        };
      }
      if (url === '/v1/admin/organizations') {
        return {
          body: {
            data: [
              {
                id: 'o1',
                name: 'Acme',
                createdAt: new Date().toISOString(),
                workspaceCount: 1,
              },
            ],
          },
        };
      }
      return { body: { data: [] } };
    });
    render(<WorkspacesPage />);
    expect(await screen.findByText('Prod')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /new workspace/i }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Staging' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toEqual({ orgId: 'o1', name: 'Staging' });
  });
});
```

- [ ] **Step 5: Run tests and build**

Run: `npm run test -w @gateway/ui && npm run build -w @gateway/ui`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/ui
git commit -m "feat(ui): add organizations and workspaces management pages"
```

---

### Task 9: Full verification

- [ ] **Step 1: Run all suites**

Run:

- `npm run format:check`
- `npm run test -w @gateway/ui`
- `npm run build -w @gateway/ui`
- `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test TEST_REDIS_URL=redis://localhost:6379 npx jest "control-plane/packages" --runInBand`
- `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test TEST_REDIS_URL=redis://localhost:6379 npx jest tests/unit tests/integration/configSyncHttp.test.ts src/providers/google-vertex-ai/utils.test.ts src/tests/common.test.ts --runInBand`
- `npm run build`

Expected: all pass.

- [ ] **Step 2: Commit any formatting fixes**

```bash
git add -A
git commit -m "test: verify org/workspace management changes" || true
```

---

## Self-Review

**Spec coverage:**

- Organizations CRUD + optional initial workspace + cascade cleanup → Tasks 1, 2.
- Workspaces CRUD + org filter + cascade cleanup → Tasks 1, 2.
- `auth/switch` JWT re-mint → Task 3.
- `/me` names + login env→first→provision fallback → Task 3.
- Data-plane eviction on workspace deletion → Task 4.
- UI types/api/auth context/topbar/pages/routes → Tasks 5–8.
- Full verification → Task 9.

**Placeholder scan:** No TBD/TODO; all steps contain concrete code/commands.

**Type consistency:**

- API response camelCase matches UI types (`Organization`, `Workspace`, `MeResponse`, `SwitchResult`).
- Org/workspace repo methods used consistently across routes and tests.
- `useOptionalAuth` exported for standalone page tests; `useAuth` still required in Layout.
- Layout select labels `Organization`/`Workspace` match tests.
- Syncer `evictWorkspace` used in both `ensureFresh` and `pollDue`.
- Login fallback test expectations updated; existing first-workspace test assumptions documented.

**Notes for executor:**

- Update `login.test.tsx` mock fetch to answer `/v1/admin/organizations` and `/v1/admin/workspaces` (AuthProvider loads lists).
- In `login.test.ts` change the "missing env workspace" expectation from 500 to 200 fallback to default workspace.
- UI `OrganizationsPage`/`WorkspacesPage` tests mock `useOptionalAuth` to `null` so they don't need AuthProvider.
