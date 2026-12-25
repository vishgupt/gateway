# Organization & Workspace Management + Switching Design

**Date:** 2026-12-24
**Status:** Approved (awaiting implementation plan)
**Scope:** Multi-organization / multi-workspace administration in the Admin API and control-plane UI: org/workspace CRUD, active org/workspace switching, cascade deletion with artifact cleanup, and data-plane eviction on workspace deletion.

**Builds on:** `2026-12-24-control-plane-design.md`, `2026-12-24-control-plane-ui-design.md`.

## Decisions

- **Admin identity:** single platform admin (existing `ADMIN_CONSOLE_PASSWORD` login) can list/create/rename/delete and switch across **all** organizations and workspaces. No per-user accounts or memberships (deferred).
- **Management scope:** full CRUD for organizations and workspaces including cascade delete; best-effort Redis artifact cleanup on delete. Workspace enforcements remain editable on the existing Enforcements page for the active workspace.
- **Switching:** `POST /v1/admin/auth/switch { workspaceId }` re-mints a JWT scoped to `(orgId derived from workspace, workspaceId)` with the same role. Existing route scoping via `auth.workspaceId` is unchanged.
- **No new migration:** `organizations` and `workspaces` tables already exist.
- **Out of scope:** users, memberships, invites, RBAC enforcement, SSO/SCIM, soft delete/archival, org-level settings beyond `name`, workspace budgets etc.

## Section 1 — Admin API: organizations, workspaces, auth context

All routes below are JWT-authenticated (any valid admin token). The platform admin model means no per-role restriction is applied.

### Organizations

| Method | Path                          | Body                              | Response                                                            |
| ------ | ----------------------------- | --------------------------------- | ------------------------------------------------------------------- |
| GET    | `/v1/admin/organizations`     | —                                 | `[{ id, name, createdAt, workspaceCount }]` ordered by `created_at` |
| POST   | `/v1/admin/organizations`     | `{ name, initialWorkspaceName? }` | `{ organization, workspace? }` (201)                                |
| PATCH  | `/v1/admin/organizations/:id` | `{ name }`                        | updated organization                                                |
| DELETE | `/v1/admin/organizations/:id` | —                                 | `{ deleted: true }`                                                 |

- Create with `initialWorkspaceName` creates the org + workspace in one transaction.
- Names: non-empty strings (trimmed; Zod `min(1)`). Duplicate names are allowed (ids are authoritative).
- Delete: cascades all workspaces and their resources via existing FKs; cleans up Redis artifacts for each workspace before/after commit (best effort).

### Workspaces

| Method | Path                          | Body              | Response                                                                                         |
| ------ | ----------------------------- | ----------------- | ------------------------------------------------------------------------------------------------ |
| GET    | `/v1/admin/workspaces?orgId=` | —                 | `[{ id, organizationId, organizationName, name, createdAt }]`; all workspaces if `orgId` omitted |
| POST   | `/v1/admin/workspaces`        | `{ orgId, name }` | workspace (201); 404 if org missing                                                              |
| PATCH  | `/v1/admin/workspaces/:id`    | `{ name }`        | updated workspace                                                                                |
| DELETE | `/v1/admin/workspaces/:id`    | —                 | `{ deleted: true }`                                                                              |

### Auth / context

- `POST /v1/admin/auth/switch` `{ workspaceId }`:
  - Validates workspace exists (404 `{ error: 'workspace_not_found' }` otherwise), derives its `org_id`.
  - Mints fresh JWT via existing `signAdminToken` with TTL `ADMIN_SESSION_TTL_SECONDS` and claims `{ orgId, workspaceId, role: current token role }`.
  - Returns `{ token, auth: { orgId, workspaceId, role }, organization: { id, name }, workspace: { id, name } }`.
- `GET /v1/admin/me` extended → `{ auth, organization: { id, name } | null, workspace: { id, name } | null }` (resolved from Postgres; existing `auth` shape unchanged).
- Login (`POST /v1/admin/auth/login`) default workspace resolution order:
  1. `ADMIN_ORG_ID` + `ADMIN_WORKSPACE_ID` if set and the workspace exists;
  2. otherwise the first workspace by `created_at` (with its org);
  3. otherwise auto-provision the fixed default org/workspace (existing behavior).
  - Response shape unchanged (`{ data: { token, auth } }`); UI fetches `/me` + lists for names.

### Cascade deletion & Redis cleanup

New `cleanupWorkspaceArtifacts(pool, store, workspaceIds)`:

1. Before deleting DB rows, query `release_manifests` for the workspace ids and collect keys:
   - manifests: `manifest:{ws}:{release}`
   - release pointers: `release:{ws}`
   - artifacts: for each manifest's `configs`/`keys`/`enforcements`/`prices` → `artifactRedisKey(...)`.
2. Delete DB rows in a transaction (`organizations` delete cascades workspaces; `workspaces` delete cascades children).
3. After commit, best-effort `store.delete(...keys)` (ignored/logged if store missing or fails).

Deleting an organization collects manifests across all its workspaces first.

## Section 2 — Data-plane behavior on workspace deletion

- Config Service `/internal/releases` returns only existing workspaces.
- `WorkspaceSyncer.ensureFresh` / `pollDue`: when a requested workspace id is absent from the releases response (i.e., `releases[workspaceId]` is `undefined`/`null`), treat it as deleted:
  - remove its snapshot from `snapshots`;
  - remove all `keyMap` entries whose `workspaceId` matches;
  - stop updating/using it.
- Subsequent requests:
  - API-key requests bootstrap again → key gone (FK cascade) → `401 invalid_api_key`;
  - config-id requests bootstrap → workspace/config missing → `404 workspace_not_found` / `config_not_found`.
- Cache fallback paths unaffected.

## Section 3 — UI: org/workspace switcher and management pages

### Auth context (`lib/auth.tsx`)

- Extend context with:
  - `organization: { id, name } | null`, `workspace: { id, name } | null` (from `/me`),
  - `organizations: Organization[]`, `workspaces: Workspace[]` (from list APIs),
  - `switchWorkspace(workspaceId): Promise<void>` — calls `api.switchWorkspace`, stores new token, then reloads `/me` + lists,
  - `refreshContext()` — reloads `/me` + org/workspace lists (used after org/workspace CRUD).
- Persist selected org in `localStorage` (`portkey_admin_org_id`); active workspace is the token claim (`auth.workspaceId`).
- Protected `Layout` is keyed by `auth.workspaceId` so pages remount/refetch when the workspace changes.

### Topbar (`Layout`)

- Organization selector (all orgs; selecting filters workspaces and switches to remembered/first workspace for that org).
- Workspace selector (workspaces of the active org; selecting calls `switchWorkspace`).
- Shows active org/workspace names + role; logout unchanged.

### Pages

- **Organizations** (`/organizations`, nav item): table (name, workspace count, created), "New organization" modal (name + optional initial workspace name), rename modal, delete confirm warning cascade.
- **Workspaces** (`/workspaces`, nav item): table (workspace, org, created, "active" badge), "New workspace" modal (org select + name), rename modal, delete confirm, "Switch" action.
- Deleting the active workspace: refresh lists; if it was active, switch to the first remaining workspace in the same org (or any workspace); if none remain, show empty state.
- Existing pages refetch automatically after a switch (layout remount).

### API client/types

- Types: `Organization`, `Workspace`; extend `Claims` usage with `organization`/`workspace` in `/me` response type.
- Methods: `organizations.{list,create,update,remove}`, `workspaces.{list,create,update,remove}`, `auth.switchWorkspace(workspaceId)`, updated `me()`.

## Section 4 — Testing & phasing

**Admin API tests:**

- Organizations CRUD (+ initial workspace creation), validation, cascade delete removes workspaces/children.
- Workspaces CRUD, filter by `orgId`, create under missing org 404, rename, delete.
- `auth/switch`: returns new token scoped to workspace org, token works on `/me`, 404 for missing workspace.
- Login resolution: env claims → first workspace fallback → auto-provision default.
- `/me` includes org/workspace names.
- Cleanup: manifests/artifacts deleted from in-memory store on workspace/org delete.

**Data-plane tests:**

- Syncer evicts snapshot/keyMap when workspace missing from releases response.

**UI tests (vitest/RTL):**

- Topbar org/workspace selectors switch workspace (calls switch API, updates token, remounts pages).
- Organizations page create/rename/delete; Workspaces page create/rename/delete.
- API client new methods.

**Phasing:**

1. Admin API repositories/routes (organizations, workspaces, switch, `/me`, login fallback, cleanup helper) + tests.
2. Data-plane syncer eviction + test.
3. UI auth context/topbar + Organizations/Workspaces pages + api client/types + tests.
4. Full verification + Docker rebuild/restart check.

## Out of scope / deferred

- User accounts, memberships, invites, RBAC enforcement, SSO/SCIM.
- Soft delete/archival; restore.
- Org-level settings beyond name; org-scoped API keys/policies.
- Bulk operations/audit log UI.
