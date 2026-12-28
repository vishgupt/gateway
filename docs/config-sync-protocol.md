# Config Sync Protocol

This document describes the end-to-end config sync protocol between the
control plane, the config service, and the data plane.

It covers:

- draft state and revisions,
- deployment creation, signing, and activation,
- the config-service read API,
- the data-plane shared Redis protocol,
- leader election and directory synchronization,
- request resolution and failure behavior,
- current guarantees and known limitations.

---

## 1. Architecture

```text
                         Control plane
  ┌─────────────────────────────────────────────────────────────┐
  │  admin-api                 Postgres                         │
  │    - draft CRUD              - draft tables                 │
  │    - deploy snapshots        - workspace_deployments         │
  │    - bundle signing          - deployment_sync_acks          │
  │    - activation                                             │
  │                                                             │
  │  config-service                                             │
  │    - GET /internal/deployments                              │
  │    - GET /internal/deployments/:workspaceId/:version        │
  │    - POST /internal/sync/report                             │
  └─────────────────────────────────────────────────────────────┘
                              ▲
                              │ signed deployment content
                              │ active workspace/version discovery
                              │ sync ACK/NACK
                              ▼
                         Data plane
  ┌─────────────────────────────────────────────────────────────┐
  │  each pod: L1 memory snapshots                               │
  │                                                             │
  │  one elected leader:                                        │
  │    - discovers all active deployments                       │
  │    - fetches + verifies signed deployments                  │
  │    - writes shared Redis L2 + directory index               │
  │                                                             │
  │  shared Redis L2:                                           │
  │    config:sync:*                                            │
  │                                                             │
  │  all pods:                                                  │
  │    - resolve API keys via local L1 / shared keydir          │
  │    - hydrate deployments from L2 or config-service          │
  └─────────────────────────────────────────────────────────────┘
```

Key architectural decisions:

- **Postgres is authoritative** for deployment state and content.
- The **control plane does not use Redis** for deployments.
- The **data-plane Redis** is the resolution directory and cache layer.
- Deployment content is **one immutable signed bundle** per workspace version.
- Data plane requests authenticate **only through API keys**. Inline/config-ID
  headers are not part of the production resolution protocol.
- The leader syncs **all active workspaces** and builds the Redis directories.
- Readiness is gated on shared directory state.

---

## 2. Terminology

### Draft revision

Separate revision counters for config scopes:

```text
workspaces.draft_revision
organizations.draft_revision
global_config_state.draft_revision   (model prices)
```

Each revision is bumped in the same database transaction as the corresponding
draft mutation.

### Deployment version

An immutable integer per workspace:

```text
1, 2, 3, ...
```

Every deploy attempt allocates the next version under the workspace row lock.

### Deployment status

Only three lifecycle states exist:

| Status | Meaning |
|---|---|
| `pending` | Deployment attempt is in progress |
| `created` | Deployment was built and activated at least once |
| `failed` | Deployment attempt failed or was superseded/force-failed |

There is no `active` or `superseded` status.

### Active deployment

Active is derived from the workspace pointer:

```text
workspaces.active_deployment_id = deployment.id
```

A workspace has at most one active deployment structurally because there is
only one pointer column. A DB trigger validates that the pointer references a
`created` deployment belonging to the same workspace.

### Protocol version

Current protocol version is `2`.

- `manifest.protocolVersion = 2`
- Ed25519 signing domain: `manifest-v2\n`
- Sync reports use `protocolVersion: 2`

---

## 3. Control-plane schema

### Relevant tables

#### `organizations`

- `id`
- `name`
- `gateway_settings JSONB`
- `draft_revision BIGINT`
- `created_at`

#### `workspaces`

- `id`
- `org_id`
- `name`
- `gateway_settings JSONB`
- `draft_revision BIGINT`
- `active_deployment_id UUID`
- `created_at`, `updated_at`

#### `workspace_deployments`

- `id`
- `workspace_id`
- `version BIGINT`
- `status TEXT CHECK (status IN ('pending', 'created', 'failed'))`
- `draft_revision`
- `org_draft_revision`
- `global_draft_revision`
- `note`, `error`
- `source_snapshot JSONB`
- `idempotency_key`, `idempotency_request_hash`
- `bundle JSONB`
- `manifest JSONB`
- `manifest_sha256`
- `manifest_signature`
- `manifest_key_id`
- `created_at`

Constraints:

```sql
UNIQUE (workspace_id, version)

CREATE UNIQUE INDEX workspace_deployments_one_pending_idx
ON workspace_deployments (workspace_id)
WHERE status = 'pending';

CREATE UNIQUE INDEX workspace_deployments_idempotency_idx
ON workspace_deployments (workspace_id, idempotency_key)
WHERE idempotency_key IS NOT NULL;
```

#### `global_config_state`

Single row (`id = 'global'`) with:

- `draft_revision BIGINT`

#### `deployment_sync_acks`

- `workspace_id`
- `version`
- `instance_id`
- `status` (`applied` | `failed`)
- `error`
- `manifest_sha256`
- `updated_at`

Primary key: `(workspace_id, version, instance_id)`.

#### `data_plane_instances`

- `id`
- `protocol_version`
- `first_seen_at`
- `last_seen_at`

### Active-pointer trigger

```sql
CREATE TRIGGER workspaces_validate_active_deployment
  BEFORE INSERT OR UPDATE OF active_deployment_id ON workspaces
  FOR EACH ROW
  EXECUTE FUNCTION validate_workspace_active_deployment();
```

The trigger verifies that a non-null `active_deployment_id` references a
deployment with:

- the same `workspace_id`,
- `status = 'created'`.

---

## 4. Draft mutation model

All workspace-scoped draft mutations use one transaction:

```sql
BEGIN;

SELECT id FROM workspaces WHERE id = $1 FOR UPDATE;

-- mutate provider / routing config / API key / guardrail / policy / settings
...

UPDATE workspaces
SET draft_revision = draft_revision + 1,
    updated_at = now()
WHERE id = $1;

COMMIT;
```

Org gateway settings lock and bump the organization row. Model price changes
lock and bump `global_config_state`.

This makes the revision increment atomic with the draft data change.

---

## 5. Deploy path

Endpoint:

```text
POST /v1/admin/deployments
```

Body:

```json
{
  "expectedDraftRevision": 7,
  "note": "enable guardrails",
  "idempotencyKey": "uuid-per-attempt"
}
```

`Idempotency-Key` header is also supported.

### 5.1 Idempotency

The deployment row persists:

- `idempotency_key`
- `idempotency_request_hash` (hash of `expectedDraftRevision` + `note`)

On duplicate requests with the same key:

| Existing status | Response |
|---|---|
| `pending` | `202` with existing deployment |
| `created` | `200` with existing deployment |
| `failed` with `superseded_by_newer_deployment` | `409 deployment_superseded` |
| other `failed` | `422 deploy_failed` |

Same key + different request payload:

```text
409 idempotency_key_conflict
```

A failed attempt must be retried with a new idempotency key.

### 5.2 Phase 1 — snapshot transaction

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT ... FROM workspaces WHERE id = $1 FOR UPDATE;
```

Inside the workspace lock:

1. Check idempotency key (or return replay result).
2. Check `expectedDraftRevision`; mismatch → `409 draft_revision_conflict`.
3. Mark any existing `pending` deployment for this workspace as failed:
   ```sql
   UPDATE workspace_deployments
   SET status = 'failed',
       error = 'superseded_by_newer_deployment'
   WHERE workspace_id = $1 AND status = 'pending';
   ```
   Combined with the partial unique index, this enforces at most one pending
   deployment per workspace.
4. Snapshot all deploy inputs into `source_snapshot`:
   - workspace and organization gateway settings,
   - providers (credential ciphertext),
   - routing configs,
   - guardrails,
   - policies,
   - API keys,
   - global model prices.
5. Capture workspace/org/global draft revisions.
6. Allocate `version = max(version) + 1`.
7. Insert `pending` deployment row with snapshot, revisions, and idempotency
   fields.
8. Commit. The workspace lock is released.

Serialization failures (`40001`) and deadlocks (`40P01`) are retried up to
three times.

### 5.3 Build phase

The build phase runs outside DB locks using only the frozen snapshot.

It compiles one `DeploymentBundle`:

```json
{
  "schemaVersion": 1,
  "workspaceId": "ws-123",
  "routingConfigs": {
    "cfg-a": { "config": { ... } }
  },
  "keys": {
    "key-1": {
      "keyId": "key-1",
      "keyHash": "sha256...",
      "status": "active",
      "scopes": [],
      "defaultRoutingConfigId": "cfg-a",
      "expiresAt": null,
      "policies": { "rules": [...] }
    }
  },
  "gatewaySettings": {
    "gatewaySettings": { ... },
    "policies": { "rules": [...] }
  },
  "prices": [
    {
      "provider": "openai",
      "model": "gpt-4o",
      "inputCostPerMillion": 2.5,
      "outputCostPerMillion": 10
    }
  ]
}
```

Compilation resolves provider slugs to provider type + credentials, resolves
guardrail references to hooks, merges gateway settings, compiles policy rules,
and normalizes prices.

Integrity values:

```text
bundleSha256 = SHA-256(canonicalJson(bundle))
```

Manifest:

```json
{
  "protocolVersion": 2,
  "workspaceId": "ws-123",
  "version": 5,
  "bundleSha256": "..."
}
```

Signature:

```text
payload   = "manifest-v2\n" + canonicalJson(manifest)
algorithm = Ed25519
signature = { alg: "ed25519", keyId: "cp-dev-1", value: "<base64>" }
```

Signed deployment shape:

```json
{
  "manifest": { ... },
  "bundle": { ... },
  "signature": { ... }
}
```

Before activation, the pending row is updated with:

- `bundle`
- `manifest`
- `manifest_sha256`
- `manifest_signature`
- `manifest_key_id`

If build fails, the deployment is marked `failed`; the active pointer is not
changed.

### 5.4 Phase 3 — activation

```sql
BEGIN;
SELECT id, active_deployment_id
FROM workspaces WHERE id = $1 FOR UPDATE;

SELECT *
FROM workspace_deployments
WHERE id = $2 AND workspace_id = $1 FOR UPDATE;
```

Checks:

1. If target is already the workspace active deployment and `status = 'created'`
   → idempotent success.
2. If target is not `pending`:
   - failed by supersession → `409 deployment_superseded`
   - force-failed / other failure → `409 deployment_failed`
3. Read current active version.
4. If `target.version <= activeVersion`:
   - mark target `failed` with `superseded_by_newer_deployment`
   - return `409 deployment_superseded`
5. Update target:
   ```sql
   status = 'created', error = NULL
   ```
6. Update workspace pointer:
   ```sql
   active_deployment_id = target.id
   ```
   The trigger validates that the target is a same-workspace `created`
   deployment.
7. Commit.

Old deployments remain `created`; they are not mutated to a superseded status.

### 5.5 Lost-commit reconciliation

If an error occurs after Phase 1, the deploy error handler re-reads workspace
and deployment state:

- row `status = 'created'` → activation committed; return success with
  `isActive` derived from the workspace pointer.
- row `status = 'pending'` → mark failed, return failure.
- row error `superseded_by_newer_deployment` → `409 deployment_superseded`.
- state query failure → `503 deployment_state_unknown`.

Idempotency keys ensure client retries do not create duplicate versions.

### 5.6 Force-fail pending deployment

Endpoint:

```text
POST /v1/admin/deployments/:id/fail
```

Behavior:

- locks workspace and deployment rows,
- if `pending` → sets `status = 'failed'` with `force_failed_by_user` or the
  supplied reason,
- if already `failed` → idempotent success,
- if `created` → `409 deployment_not_pending`.

The UI exposes a **Force fail** button on pending deployment rows.

---

## 6. Config-service protocol

All `/internal/*` endpoints require:

```text
x-config-service-token: <CONFIG_SERVICE_TOKEN>
```

There is no control-plane Redis deployment cache and no
`/internal/bootstrap` endpoint.

### 6.1 `GET /internal/deployments`

Returns all active workspace deployment versions:

```sql
SELECT w.id, d.version
FROM workspaces w
JOIN workspace_deployments d ON d.id = w.active_deployment_id
WHERE d.status = 'created'
ORDER BY w.id
```

Response:

```json
{
  "data": {
    "ws-123": 5,
    "ws-456": 12
  }
}
```

Used by the data-plane leader for full workspace discovery.

### 6.2 `GET /internal/deployments/:workspaceId/:version`

Reads directly from Postgres:

```sql
SELECT manifest, bundle, manifest_key_id, manifest_signature
FROM workspace_deployments
WHERE workspace_id = $1
  AND version = $2
  AND status = 'created'
```

Validation:

- manifest and bundle and signature fields are present,
- `manifest.protocolVersion === 2`,
- manifest workspace and version match the request,
- bundle workspace matches,
- `sha256(canonicalJson(bundle)) === manifest.bundleSha256`,
- signature fields have the expected shape.

The cryptographic signature is verified on the data plane.

Pending and failed deployments are never served.

### 6.3 `POST /internal/sync/report`

Records data-plane applied/failed reports:

```json
{
  "instanceId": "uuid",
  "protocolVersion": 2,
  "reports": [
    {
      "workspaceId": "ws-123",
      "version": 5,
      "manifestSha256": "...",
      "status": "applied",
      "error": null
    }
  ]
}
```

Writes:

- `data_plane_instances` heartbeat,
- `deployment_sync_acks` row for each report whose deployment version exists.

Reporting is **best effort**. The data plane calls it fire-and-forget with a
1 second timeout and ignores all failures. Reporting failures never block or
roll back config apply or serving.

---

## 7. Data-plane shared Redis protocol

Namespace:

```text
config:sync:
```

### 7.1 Key layout

| Key | Value | Purpose |
|---|---|---|
| `config:sync:deployment:<ws>:<version>` | signed deployment JSON | Immutable deployment payload |
| `config:sync:version:<ws>` | integer version, or `0` tombstone | Current cached workspace version |
| `config:sync:keydir:<keyHash>` | `{ workspaceId, keyId }` | API-key hash → workspace lookup |
| `config:sync:dir:keys:<ws>` | set of key hashes | Cleanup index for workspace key directory |
| `config:sync:workspaces` | set of workspace IDs | Known cached workspaces |
| `config:sync:leader` | `<instanceId>:<uuid>` | Leader lease + fencing token |
| `config:sync:directories:ready` | `{ ready, syncedAt, workspaceCount }` | Directory readiness marker |
| `config:sync:invalidate` | Pub/Sub channel | Published on apply; no subscriber currently |

There is no `cfgdir` key: config-ID resolution was removed.

### 7.2 `deployment:<ws>:<version>`

Stores the signed deployment document:

```json
{
  "manifest": { ... },
  "bundle": { ... },
  "signature": { ... }
}
```

- Written by leader after verification; also populated by request-path content
  fetch when the L2 document is missing.
- Never overwritten for an existing version.
- Verified before use (manifest signature + bundle hash).

### 7.3 `version:<ws>`

Monotonic workspace version pointer.

- Written only by the fenced, atomic directory apply script.
- Followers compare their local snapshot version to this value.
- `0` is an explicit tombstone meaning the workspace was removed; followers
  evict local snapshot/keyMap.
- `null` means Redis loss/flush; warm pods keep local L1 state.

### 7.4 `keydir:<keyHash>` and `dir:keys:<ws>`

`keydir:<hash>` maps an incoming API key hash to its workspace and key ID:

```json
{ "workspaceId": "ws-123", "keyId": "key-1" }
```

It does not store version, status, or expiry; those are validated against the
current bundle key artifact.

Because keydir entries are global (lookup starts from a hash without workspace
knowledge), `dir:keys:<ws>` tracks which keydir hashes belong to a workspace.
It lets the leader atomically delete removed/rotated key directory entries
during directory replacement, and lets workspace deletion clean all entries
without scanning the Redis keyspace.

### 7.5 `workspaces`

Set of workspace IDs currently represented in the shared cache. The leader
uses it with local snapshots to detect cached workspaces that are no longer
active in the control plane and evict them.

### 7.6 `leader`

Lease token:

```text
<instanceId>:<uuid>
```

- A new token is generated each poll.
- Allowed if no leader exists or the current leader belongs to the same
  instance.
- TTL = `max(3 × pollInterval, 15000 ms)`.
- Every shared-cache write Lua script checks the current token.
- A stale leader cannot write directories, version, readiness, or tombstones.

### 7.7 `directories:ready`

Readiness marker JSON:

```json
{
  "ready": true,
  "syncedAt": 1798424854112,
  "workspaceCount": 1
}
```

- Written only by the leader via a token-fenced Lua script.
- TTL = `max(2 × pollInterval, 15000 ms)`.
- Set only after a full discovery/apply pass with no failures.
- Cleared when active deployment discovery fails or any workspace apply fails.
- Expires if the leader dies and stops renewing it.

Used by:

- `/health` readiness endpoint,
- resolver directory-miss semantics.

### 7.8 `invalidate`

Pub/Sub channel. The leader publishes `{ workspaceId, version }` after a
successful directory apply, but there is currently no subscriber. Follower
refresh is poll-based via `version:<ws>`.

---

## 8. Leader election and shared writes

### 8.1 Acquiring leadership

Each poll calls `acquireLeader(instanceId, ttlMs)` via Lua:

```text
if no current leader OR current leader starts with "<instanceId>:"
  SET leader "<instanceId>:<uuid>" PX ttl
  return token
else
  return nil
```

If the result is `null`, the pod acts as a follower.

If Redis is unavailable, the leader path fails open to local polling with all
shared writes disabled (`canWriteShared = false`).

### 8.2 Atomic directory apply

`applyWorkspaceDirectories` is one Lua script that:

1. verifies current leader token,
2. verifies `newVersion >= current version:<ws>`,
3. sets `version:<ws> = newVersion`,
4. for each new key entry sets `keydir:<hash>`,
5. deletes old keydir hashes from `dir:keys:<ws>` not present in the new
   directory,
6. replaces `dir:keys:<ws>` with the new hash set,
7. adds workspace to `workspaces`.

If token is stale or version regresses, the script returns `0` and changes
nothing.

### 8.3 Workspace deletion / tombstone

`deleteWorkspace` Lua, fenced by leader token:

1. reads `dir:keys:<ws>`,
2. deletes every `keydir:<hash>`,
3. deletes `dir:keys:<ws>`,
4. sets `version:<ws> = 0` with a 7-day TTL tombstone,
5. removes workspace from `workspaces`.

Followers treat `version = 0` as removal and evict local snapshot/keyMap.

---

## 9. Data-plane polling

### 9.1 Poller scheduling

- First poll runs immediately at startup.
- While `isDirectoryReady()` is false, retries use exponential backoff:
  `1s → 2s → 4s → ...`, capped at `CONFIG_SYNC_POLL_MS`.
- Once ready, polls at `CONFIG_SYNC_POLL_MS` (default 45s).

### 9.2 Leader poll flow

1. Acquire leader token.
2. `GET /internal/deployments` to discover all active workspaces.
3. Known workspaces = local snapshots ∪ `config:sync:workspaces`.
4. Evict known workspaces absent from the active map (local eviction + fenced
   shared tombstone).
5. For each active workspace:
   - invalid/zero version → evict/tombstone,
   - local snapshot newer than remote → keep local,
   - local snapshot equal to remote:
     - if shared `version:<ws>` differs → re-publish local snapshot to shared
       cache/directories (repair after cache loss),
     - otherwise update check timestamp,
   - otherwise fetch and apply the new version:
     - `fetchDeployment(ws, version)` via singleflight,
     - verify manifest signature and bundle hash,
     - store deployment document,
     - update local keyMap/snapshot,
     - fenced atomic directory/version apply,
     - report `applied` (or `failed`).
6. Set `directories:ready` if there were no failures; otherwise clear it.

### 9.3 Follower poll flow

Follower never calls the control plane. For each local snapshot:

- `getVersion(ws) === 0` → evict local snapshot/keyMap.
- `getVersion(ws) > snapshot.version` → hydrate signed deployment from L2,
  verify, replace L1 snapshot.
- `getVersion(ws) === null` → keep warm local state.

Follower never writes shared state.

### 9.4 Content-fetch singleflight

`fetchDeployment(ws, version)` is deduplicated in-process by key
`${workspaceId}@${version}`. Concurrent leader/request fetches for the same
deployment share one in-flight request to config-service.

---

## 10. Request resolution

Production/control-plane behavior only resolves requests through API keys.

### 10.1 Control-plane mode

When `CONFIG_SERVICE_URL` is configured:

```text
1. If x-portkey-config header is present:
     -> 400 config_header_not_supported
2. If no x-portkey-api-key:
     -> next() (no control-plane resolution)
3. keyHash = sha256(apiKey)
4. Check local L1 keyMap
5. On miss:
     - shared keydir:<keyHash> -> { workspaceId, keyId }
     - hydrate workspace at current shared version:
         a. load deployment document from L2 and verify
         b. if L2 document missing: fetch from config-service by
            (workspaceId, version) via singleflight, verify, cache
6. If no workspace resolved:
     - directories ready -> 401 invalid_api_key
     - not ready -> 503 config_unavailable
7. Validate key in bundle:
     - keyId exists
     - status is active
     - keyHash matches request
     - not expired
8. Resolve routing config = keyArtifact.defaultRoutingConfigId
9. Ensure bundle contains routingConfigs[defaultRoutingConfigId]
10. Set:
      policyContext = { workspaceId, keyId, rules, prices }
      gatewaySettings
      debugLog
      resolvedConfig
      configEnvelope
11. next()
```

Routing config selection comes only from the key artifact; callers cannot
supply a config ID or inline config in control-plane mode.

### 10.2 Standalone mode

When `CONFIG_SERVICE_URL` is not configured:

```text
configResolver returns next() immediately
```

Existing inline `x-portkey-config` handling elsewhere in the gateway remains
available for standalone/testing use. It is not part of control-plane
production resolution.

---

## 11. Redis namespace separation

Data-plane Redis uses separate namespaces:

- `config:sync:*` — deployment L2 cache, directories, version pointers, leader
  lease, readiness.
- `policy:*` — rate/budget counters:

  ```text
  policy:rate:{key}:tokens
  policy:rate:{key}:refill
  policy:spend:{key}:<windowStartMs>
  ```

The control plane does not use Redis.

---

## 12. Failure behavior

| Condition | Behavior |
|---|---|
| Stale draft revision | `409 draft_revision_conflict` |
| Duplicate idempotency key | Replay existing deployment, no duplicate version |
| Same key, different payload | `409 idempotency_key_conflict` |
| Deploy while pending exists | Existing pending marked failed (`superseded_by_newer_deployment`) |
| Build failure | Deployment marked `failed`; active pointer unchanged |
| Lost activation COMMIT ack | Re-read state; `created` returns success |
| Stale/failed activation | `409`; no pointer change |
| Force-fail pending | Pending → failed; old builder cannot activate |
| Stale leader write | Fenced by leader token |
| Older version apply | Rejected by monotonic version CAS |
| Shared directory write failure | `shared_directory_write_failed`; local snapshot kept; readiness cleared |
| Workspace removed | `version = 0` tombstone; followers evict local state |
| Directory miss + ready | `401 invalid_api_key` |
| Directory miss + not ready | `503 config_unavailable` |
| L2 deployment missing but keydir known | Fetch content from config-service (singleflight) |
| Redis unavailable | Leader fail-open local pull without shared writes; warm L1 serves; cold requests `503` |
| Config-service unavailable | Warm L1 continues; content fetch fails → `503` |
| Sync report failure | Ignored (fire-and-forget, 1s timeout) |

---

## 13. Readiness endpoint

Data plane exposes:

```text
GET /health
```

When running in node with `CONFIG_SERVICE_URL` configured:

- readiness marker present → `200`:
  ```json
  { "ok": true, "status": "ok", "directoryReady": true }
  ```
- readiness marker missing/expired → `503`:
  ```json
  { "ok": false, "status": "degraded", "directoryReady": false }
  ```

When control plane sync is not configured, returns `200` with
`directoryReady: true`.

Load balancers should use `/health` as a readiness probe so cold pods do not
receive traffic before Redis directories are ready.

---

## 14. Security properties and trust boundaries

### Cryptographic integrity

- Manifest is signed with Ed25519 over
  `manifest-v2\n + canonicalJson(manifest)`.
- Manifest contains `bundleSha256`.
- Data plane verifies manifest signature, workspace/version identity, and
  bundle hash before applying any deployment.
- Artifact/config content tampering is detected.

### Signatures authenticate, they do not prove freshness

An old signed deployment remains cryptographically valid after a newer version
is active. Freshness relies on trusted shared Redis state and monotonic version
writes. A compromised or rolled-back Redis can replay an older signed bundle.
Shared Redis must be treated as a trusted internal dependency.

### API key resolution

In control-plane mode:

- only API keys resolve workspaces,
- `x-portkey-config` inline/config-ID headers are rejected,
- key hashes only are stored in directories and key artifacts,
- plaintext API keys never reach the data plane.

### Plaintext provider credentials

Compiled routing configs include resolved provider credentials. The compiled
bundle is stored in Postgres and cached in Redis. Access to Postgres, Redis,
and internal config-service traffic must be restricted accordingly.

---

## 15. Signing key configuration

Control plane:

```text
MANIFEST_SIGNING_KEY_ID
MANIFEST_SIGNING_PRIVATE_KEY   (PEM or base64 DER PKCS#8)
```

Data plane:

```text
MANIFEST_PUBLIC_KEYS = {
  "<keyId>": "<PEM or base64 DER SPKI>"
}
```

The data plane public-key cache is loaded from environment at process start.
Key rotation requires both old and new public keys to be present while old
signed deployments may still be fetched.

---

## 16. Known limitations and future work

- **Leader holds all active bundles in L1 memory** after full discovery.
  Scaling is proportional to total active deployment size. This should be
  measured and potentially changed so the leader can publish directories
  without retaining every snapshot locally.
- **Leader failover waits for lease TTL** on abrupt crashes. Graceful shutdown
  lease release and/or a shorter failover TTL is still open.
- **Freshness trust**: shared Redis is trusted; there is no signed active
  pointer/epoch protecting against an old signed bundle replay.
- **No L2 version GC**: old `deployment:<ws>:<version>` documents remain until
  workspace deletion.
- **Tombstone TTL is 7 days**: a pod suspended longer than that could retain
  stale local L1 state.
- **No pending sweeper**: old pending rows are cleaned operationally by new
  deploys (supersede) or force-fail.
- **Revision bumps are app-enforced**; direct SQL writes bypass
  `draft_revision`.
- **No local disk persistence**; cold pods depend on shared Redis or
  config-service.
- **No invalidation subscriber**: follower refresh is poll-based.
- **No content-fetch cross-pod singleflight**; singleflight is in-process.
- **Provider credentials are plaintext in compiled bundle** as noted above.

---

## 17. Source map

Control plane:

- `control-plane/migrations/0001_init.sql` — schema, constraints, trigger
- `control-plane/packages/admin-api/src/deployments.ts` — snapshot, build,
  activation, idempotency, reconciliation
- `control-plane/packages/admin-api/src/routes/deployments.ts` — deploy/fail
  routes
- `control-plane/packages/admin-api/src/repositories/draftRevision.ts` —
  transactional revision helpers
- `control-plane/packages/config-service/src/app.ts` — internal endpoints
- `control-plane/packages/config-service/src/deploymentReader.ts` — signed
  deployment read + validation
- `control-plane/packages/schema/src/artifacts.ts` — bundle/manifest types
- `control-plane/packages/schema/src/signing.ts` — canonical JSON, sign/verify
- `control-plane/packages/schema/src/snapshot.ts` — snapshot → bundle compilers

Data plane:

- `src/middlewares/configResolver/index.ts` — API-key request resolution
- `src/middlewares/configResolver/client.ts` — config-service HTTP client
- `src/middlewares/configResolver/syncer.ts` — leader/follower sync, hydration,
  singleflight, readiness
- `src/middlewares/configResolver/sharedCache.ts` — Redis keys, Lua scripts,
  leader lease, tombstones, readiness
- `src/middlewares/configResolver/poller.ts` — immediate poll + readiness
  backoff
- `src/middlewares/configResolver/protocol.ts` — protocol v2 verify helpers
- `src/index.ts` — `/health` readiness endpoint
- `docker/config/data-plane.yaml` — Redis + config-service settings
