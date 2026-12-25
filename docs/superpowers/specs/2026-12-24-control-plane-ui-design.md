# Control Plane UI Design

**Date:** 2026-12-24
**Status:** Approved (awaiting implementation plan)
**Scope:** React + Vite + Tailwind SPA console for the existing Admin API (Providers, Configs, API Keys, Policies, Model Prices, Enforcements, Rollback), password-login JWT auth, served by the Admin API.

**Builds on:** `2026-12-24-control-plane-design.md`, `2026-12-24-config-sync-design.md`, `2026-12-24-policies-design.md`.

## Decisions

- **v1 scope:** full console for existing Admin API resources (no placeholders for unimplemented modules).
- **Stack:** new workspace package `control-plane/packages/ui` (`@gateway/ui`): React 18 + TypeScript + Vite + Tailwind CSS, `react-router-dom`, `lucide-react`; small in-repo component primitives (no heavy component library).
- **Auth:** password login → HS256 JWT (`ADMIN_CONSOLE_PASSWORD`, `ADMIN_JWT_SECRET`); default org/workspace auto-provisioned when env IDs are unset.
- **Hosting:** Admin API serves the built SPA at `/` (SPA fallback); Vite dev server proxies `/v1/admin` and `/health` to admin-api.
- **UI tests:** vitest + jsdom + `@testing-library/react`.
- **No visual playground, user/org management, prompts, guardrails, analytics/logs UI** in v1.

## Section 1 — Architecture, serving & auth

### Package & hosting

- `control-plane/packages/ui` builds to `control-plane/packages/ui/dist`.
- Admin API (`control-plane/packages/admin-api/src/index.ts`):
  - Serves static assets from `UI_DIST_DIR` or `<repo>/control-plane/packages/ui/dist`.
  - SPA fallback: GET routes not starting with `/v1/` and not `/health` return `index.html`.
  - Unknown `/v1/admin/*` routes still return JSON 404 (never `index.html`).
- Dev: Vite dev server on `:5173` with proxy `/v1/admin` and `/health` → `http://localhost:8790`.

### Admin API additions

**`POST /v1/admin/auth/login`** (public — registered before JWT middleware):

- Request: `{ password: string }`.
- Checks, in order:
  - `ADMIN_CONSOLE_PASSWORD` unset → `503 { error: 'login_not_configured' }`.
  - Missing/incorrect password (constant-time compare) → `401 { error: 'invalid_credentials' }`.
- Claims resolution:
  - If both `ADMIN_ORG_ID` and `ADMIN_WORKSPACE_ID` env vars are set: use them; verify the workspace exists in Postgres, else `500 { error: 'admin_workspace_not_found' }`.
  - Otherwise: ensure a default organization (`id = 00000000-0000-0000-0000-000000000001`, name `Default Organization`) and workspace (`id = 00000000-0000-0000-0000-000000000002`, name `Default Workspace`, `org_id` = default org) exist via `INSERT ... ON CONFLICT DO NOTHING`, and use them.
  - Role: `ADMIN_ROLE` env (default `org_admin`; one of `org_admin | workspace_manager | member`).
- Mints HS256 JWT with existing `ADMIN_JWT_SECRET`. TTL: `ADMIN_SESSION_TTL_SECONDS` (default `43200` = 12h).
  - Extend `signAdminToken(claims, overrideSecret?, ttlSeconds = 3600)` (backward compatible).
- Response: `200 { data: { token, auth: { orgId, workspaceId, role } } }`.

**`GET /v1/admin/releases`** (JWT-authed):

- Returns retained `release_manifests` for the JWT workspace, ordered `release DESC`:
  ```json
  {
    "data": [
      {
        "release": 4,
        "createdAt": "...",
        "configCount": 2,
        "keyCount": 3,
        "hasEnforcements": true,
        "hasPrices": true
      }
    ]
  }
  ```
- Backed by `release_manifests` joined/counting from the manifest JSON.

### UI auth flow

- `/login` submits password to `POST /v1/admin/auth/login`, stores JWT in `localStorage` (`portkey_admin_token`), fetches `GET /v1/admin/me`, redirects to `/overview`.
- API client attaches `Authorization: Bearer <token>`; on any `401` clears token and redirects to `/login`.
- Logout clears token and navigates to `/login`.

## Section 2 — Pages & UX

**App shell:** left sidebar nav (`Overview`, `Providers`, `Configs`, `API Keys`, `Policies`, `Model Prices`, `Enforcements`, `Rollback`), topbar showing org/workspace/role from `/v1/admin/me` + logout; active-route highlight; responsive collapsible sidebar.

**Shared primitives:** `Button`, `Input`, `Select`, `Toggle`, `Field`, `Badge`, `Table`, `Modal`, `ConfirmDialog`, `ErrorBanner`, `JsonEditor` (textarea with format + JSON validation), `KeyRevealModal` (plaintext key once + copy). Forms disable while saving; destructive actions confirm; loading and empty states on every list; API errors surface `error` + `issues` messages.

**Pages:**

- **Login** — password form; error display; redirects if already authed.
- **Overview** — cards with counts from list endpoints (providers, configs, API keys, policies, model prices) + nav links; no derived/placeholder metrics.
- **Providers** — list (`slug`, `provider_type`, `status`, actions); create/edit modal (slug, provider type, credentials JSON object editor, status); delete confirm.
- **Configs** — list (`slug`, `name`, current version, default badge, actions); create/edit (slug, name, default toggle, JSON config editor); versions drawer (`GET /:id/versions`); delete confirm.
- **API Keys** — list (name, key prefix, status, default config, expires); create/edit modal (name, default config select, scopes, expiry, status); create/rotate shows `KeyRevealModal` once; delete/revoke confirm.
- **Policies** — list (name, rules summary, binding count); create/edit modal with rule rows (`metric` + constrained `window` + positive `limit`; add/remove; validate supported pairs: requests/minute, tokens/minute, cost_usd/day, cost_usd/month; reject duplicate metric+window); bindings section (bind to API key or workspace, unbind); delete confirm.
- **Model Prices** — list (`provider`, `model`, input/output $ per 1M); upsert/edit/delete.
- **Enforcements** — single form: `gateway_lockout` toggle, `request_timeout_ms`, `cache_ttl_ms`, `debug_log` toggle; load GET, save PUT with success/error feedback.
- **Rollback** — table of releases from `GET /v1/admin/releases` (release, created, counts; current workspace release marked from `/v1/admin/me`? current release is not in `/me`; mark latest release as current), confirm dialog → `POST /v1/admin/rollback { release }`, refresh on success.

## Section 3 — Package layout, testing, CI

```
control-plane/packages/ui/
  index.html
  vite.config.ts            # react plugin; proxy /v1/admin + /health -> :8790; build outDir dist
  tsconfig.json
  tailwind.config.js
  postcss.config.js
  package.json              # @gateway/ui: dev, build, test
  src/
    main.tsx
    App.tsx                 # router, auth guard, layout
    index.css               # tailwind directives
    lib/api.ts              # fetch wrapper (Bearer token, JSON, 401 handler) + typed methods
    lib/types.ts            # Provider, Config, ApiKey, Policy, ModelPrice, Enforcements, Release, Claims
    lib/auth.tsx            # AuthProvider/useAuth (token, login, logout, me)
    components/             # Layout, primitives, JsonEditor, KeyRevealModal, ConfirmDialog
    pages/                  # Login, Overview, Providers, Configs, ApiKeys, Policies, ModelPrices, Enforcements, Rollback
  tests/
    setup.ts
    api.test.ts             # bearer header, error parsing, 401 -> token cleared
    login.test.tsx          # submit success/failure, token stored, redirect
    policies.test.tsx       # rule pair validation / duplicates
    pages.test.tsx          # smoke: Enforcements load/save; API Keys create reveals plaintext once
```

- **Vitest config** (`vitest.config.ts` or `vite.config.ts` test section): `environment: jsdom`, setup file with `@testing-library/jest-dom`.
- **API tests (admin-api):**
  - Login: wrong password 401; missing `ADMIN_CONSOLE_PASSWORD` 503; default org/workspace auto-provisioned + reuse; custom env claims; workspace-not-found 500; TTL claim.
  - `GET /v1/admin/releases` shape/counts/order.
  - Static serving with temp `UI_DIST_DIR`: index at `/`, assets, SPA fallback for `/configs`, JSON 404 for unknown `/v1/admin/nope`, `/health` JSON.
- **Scripts:** `@gateway/ui` (`dev`, `build`, `test`); root `build:ui` convenience; `admin-api` static serving path resolution.
- **CI:** update `.github/workflows/control_plane_ci.yml`: add `npm run test -w @gateway/ui -- --run` and `npm run build -w @gateway/ui` (before admin-api build/tests if static serving tests need dist; tests use temp dist dir instead).

## Out of scope / deferred

- Organization/workspace/user/member/role management UI, invites, SSO/SCIM.
- Prompts, Guardrails, Secret References, Logs/Analytics/Policies dashboards (APIs not built yet).
- Chat Playground.
- Multi-workspace switcher (workspace is fixed by the JWT).
- Dark theme / theming customization.
