# Hierarchical Multi-Tenancy on Today's Storage

**Date:** 2026-12-14 (version 2, after the premortem)
**Status:** Concept, ready for implementation planning. No code changes.
**Builds on:** `concepts/2026-09-15 SaaS Readiness — Multi-Tenant Platform Plan.md` (PR #2384), epic #2387 and its phase issues, issue #1507.
**Hard constraint:** no new storage and no database. Tenancy uses the storage iHub has today: files in directories, the filesystem storage provider, JSON and JSONL files.
**Tickets:** epic #4272; work packages in section 18.

**What changed in version 2.** Seven reviewers (product manager, UX designer, UI designer, iHub administrator, senior software engineer, senior architect, senior security engineer) ran a premortem against version 1 and checked every claim against the code at commit `8c46f63`. Their findings changed the layout (tenants beside `contents/`, not inside it), the registry (one file per tenant plus claim files), identity (globally unique user ids, a signing key and issuer per tenant), the security model (no environment placeholders in tenant files, SSRF trust split from the TLS whitelist, a sandbox for code that tenants run), operations (single host, migrations run by the primary process, tenant-scoped backup) and sign-in (every tenant has its own host, discovery answers per domain). Appendix A lists the premortem stories that drove each change.

---

## 1. Summary

We introduce **tenants arranged in a tree**. A **root tenant** creates tenants. Any tenant can have **sub-tenants**. A partner gets a tenant and manages its customers as sub-tenants. Each tenant's data is separate. Admins of a parent tenant can manage the tenants below it. A user belongs to exactly one tenant. **Every feature is available to every tenant.** No feature is reserved for the root.

**A tenant is a directory with the layout of today's `contents/`.** The root tenant is today's `contents/`, unchanged. Every other tenant lives in `tenants/<tenantId>/`, a sibling of `contents/` (configurable with `TENANTS_DIR`). The tenant tree, the domains and the claimed e-mail addresses are small JSON files in the root tenant. Nothing is stored anywhere else, and no database is added.

**One iHub process serves all tenants.** Every tenant has its own host name (`acme.ihub.example` or `ki.acme.de`). A middleware resolves the tenant from the host, loads the tenant's configuration and runs the request inside a tenant context. Paths, configuration, storage, caches, rate limits, keys, outbound settings and background jobs all follow that context. Code that runs without a tenant fails instead of falling back to another tenant.

**Sign-in is tenant-aware:**

1. **The host decides first.** A request to a tenant's host selects that tenant. If the tenant has one OIDC provider with automatic redirect, the user goes straight to it.
2. **The e-mail decides on the shared host.** The main host shows a discovery page. The user types an e-mail address. iHub finds the tenant from the e-mail domain and continues on the tenant's host, with the e-mail passed as a login hint.
3. **Returning users are signed in automatically.** A cookie remembers **only the tenant**, never the identity provider. On the next visit iHub loads the tenant's current sign-in settings and continues from there. Admins can change identity providers at any time, and no user gets stuck on an old one.

**Effort:** about 72 person-weeks including the sandbox, roughly three engineers for six months (section 18).

---

## 2. Requirements

| # | Requirement | Source |
| --- | --- | --- |
| R1 | A root tenant can create tenants. | User |
| R2 | A tenant can have sub-tenants. Partners manage their customers. | User |
| R3 | Tenants have separate data: configuration, users, groups, chats, files, usage, audit, keys. | User |
| R4 | Admins of a parent tenant manage its sub-tenants. A sub-tenant cannot see its siblings or the rest of the tree. | User |
| R5 | A user belongs to exactly one tenant. | User |
| R6 | The host preselects the tenant and can start an automatic sign-in. | User |
| R7 | If the tenant is unclear, the user types an e-mail address, which selects the tenant and its sign-in method. | User |
| R8 | A returning user is signed in automatically. The browser remembers only the tenant. The tenant's current sign-in settings are loaded fresh every time. | User |
| R9 | No new storage, no database. | User |
| R10 | No feature is root-only. Every feature is tenant-specific. | User |
| R11 | An existing single-tenant installation keeps working without change, with a byte-identical `contents/`, while multi-tenancy is off. | #2384 principle |
| R12 | A partner can onboard a customer in under a day, without DNS work per customer. | Premortem (PM) |
| R13 | A partner sees usage per customer, without user identities, for its own billing. | Premortem (PM) |
| R14 | One tenant's failure (bad config, failed migration, lost key) never takes down another tenant or the process. | Premortem (operator) |

---

## 3. What exists today

### 3.1 Nothing tenant-specific is built

Epic #2387 and all its phase issues are open, with no linked pull requests. The server has no tenant model, no tenant middleware and no `tenantId` anywhere. The only "tenant" code is unrelated: Microsoft Entra tenant ids (`server/middleware/teamsAuth.js`, Entra and Office 365 integrations) and the iFinder cache key (`tenantKey()` in `server/services/projects/ifinder/IFinderTier.js`).

### 3.2 Seams that help

| Seam | Where | Use for tenancy |
| --- | --- | --- |
| One function builds paths under `contents/` | `getContentsPath()` in `server/utils/contentsPath.js`, 48 modules, resolved per call | Split into an installation path and a tenant path (section 6.1). |
| One seam for configuration reads and writes | `server/services/config/ConfigStore.js`, `server/storage/namespaces.js`, guarded by `scripts/check-config-fs-access.js` (config namespaces only) | Tenant scoping of `config/`, `apps/`, `models/`, `prompts/`, `workflows/`, `agents/` in one module. |
| Storage provider with etags, locks, change notification | `server/storage/**`, filesystem provider only | One provider instance per tenant root. Etags protect concurrent admins **on one machine** (`advisory-single-machine` locks). |
| Request context | `server/utils/requestContext.js` (AsyncLocalStorage), opened once in `server/middleware/setup.js:247` | Carries `tenantId`. The logger already adds the context to every line. |
| OIDC login state without a server session | `server/utils/oidcLoginState.js` | The signed state carries the tenant. |
| Live per-request CORS | `server/middleware/setup.js:266-291` | Already the pattern for per-tenant settings. |
| Theme CSS per request | `server/routes/themeRoutes.js:80` (`no-cache`) | Can answer per tenant. |
| Config migrations, defaults, backup | `server/migrations/`, `server/defaults/`, `server/routes/admin/backup.js` | Seeding, per-tenant migrations, tenant export, with the changes in section 15. |

### 3.3 What works against in-process tenancy (counted at `8c46f63`)

| Fact | Count | Consequence |
| --- | --- | --- |
| Files importing `configCache` | 324 (193 server test files mock it) | The cache API stays; its storage becomes per tenant. Tests rarely see tenant bugs, so a dedicated harness is needed. |
| Files with module-level `Map`/`Set` | 269 (533 declarations) | Audit needed. Several are keyed by user id or date only (section 6.5). |
| Module-level provider/repository caches | 41; ~20 repositories return a do-nothing instance while storage is null (`ChatRepository.js:2366-2389`) | Silent data loss instead of a failure. Replaced by one helper. |
| Callers of `getStorage()`/`requireStorage()` | 37 | Storage becomes tenant-aware behind the same call. |
| Paths computed at import time | 8 modules plus `TokenStorageService` (constructor, singleton), `sources/PageHandler.js:20`, `authorization.js:267` (reads `CONTENTS_DIR` directly), the provider base directory, 12 migrations | Must compute per call. |
| Buffered writers that resolve their file at flush time | `jsonlAppender.js:139`, `debouncedJsonStore`, `FilesystemAppendLog` | Entries could land in another tenant's file. Resolve at enqueue time. |
| Files calling `setInterval` | 31; about 15 startup steps assume one tree (`startup/worker.js`) | Background work runs per tenant. |
| Modules using the cluster bus | 32 | Messages carry `tenantId`. |
| Files reading `process.env` | 67 | Process settings only; tenant files never see the environment. |
| Token signing sites / verifying sites | 16 / 12 files | One signing and one verification helper with `tid`. |
| Objects built once at boot | passport strategies `oidc-<provider>` (never removed), rate limiters, body limit, `trust proxy`, one NTLM middleware rebuilt on every config hash change (`ntlmAuth.js:32,264`) | Per tenant, built on first use. |
| Host reads with different rules | `publicBaseUrl.js:61-62` (unchecked `X-Forwarded-Host`), `wellKnown.js:26` and `oauthAuthorize.js:441` (raw `Host`), `realtimeTranscription.js:355-358`, `embedAuth.js:157` (`req.host`) | One host resolver. |
| Environment placeholders | `${VAR}` replaced from `process.env` in every config file (`envVars.js:27-55`, `configCache.js:466-481`) | A tenant admin could read `JWT_SECRET`. Off for tenants. |

---

## 4. Decisions

### 4.1 Made by the product owner

| # | Decision |
| --- | --- |
| U1 | Tenants form a tree; parents manage children. |
| U2 | Data is separated per tenant. |
| U3 | One tenant per user. |
| U4 | The host preselects the tenant; automatic sign-in where the tenant allows it. |
| U5 | E-mail-first discovery when the tenant is unclear. |
| U6 | The returning-user cookie stores only the tenant. Sign-in settings are loaded fresh. |
| U7 | No new storage or database. |
| U8 | No feature is root-only. Every feature is tenant-specific. |

### 4.2 Recorded in this concept (recommendations, open to review)

| # | Decision | Why |
| --- | --- | --- |
| A1 | One process serves all tenants. | Smallest change for partner-scale tenant counts. A tenant can still be exported to its own installation. |
| A2 | Tenants live in `TENANTS_DIR` (default `tenants/`), **beside** `contents/`, not inside it. | Every tool that walks `contents/` (backup, resource loaders, storage monitor, marketplace scan) would otherwise reach into all tenants. |
| A3 | **Multi-tenant mode runs on one host** (cluster workers, vertical scaling, active/passive failover). Scale-out happens by sharding whole tenants across installations behind the reverse proxy. | The filesystem provider is single-machine (`multiInstance: false`, in-process notifications, single-machine locks). Tenancy makes the admin UI the main write path, which `docs/multi-server-deployment.md` forbids on several hosts. |
| A4 | Every non-root tenant has its own host. The main host serves only the discovery page and the root tenant. | Host = tenant is the basis for cookie separation, origin separation of tenant React pages, and the token check. Customers get `<id>.<partner wildcard>` automatically, so no DNS work per customer (R12). |
| A5 | User ids are globally unique (generated with the tenant id as prefix). | Many in-memory structures key by user id only (section 6.5). The audit stays as a second defence. |
| A6 | Each tenant has its own signing key pair, issuer (`iss` = tenant's canonical URL) and JWKS. Keys are generated by the server and never settable through tenant configuration or import. Every token carries `tid`. | With one shared key, any tenant that reaches the key file forges all tenants. Relying parties (iFinder, MCP clients) need distinct issuers. Replaces D8 of version 1. |
| A7 | Tenant configuration never sees the process environment: no `${VAR}` placeholders, no `IHUB_PLATFORM__*` overrides, no `<PROVIDER>_API_KEY` fallback, no first-start environment import. | Prevents secrets of the operator leaking into or being spent by tenants. |
| A8 | Code that a tenant admin configures to run on the server (stdio MCP servers, script integration connectors, any future server-side skill execution) runs only in a per-tenant OS sandbox. **Pending product owner confirmation** (section 8.1). | A working directory and a filtered environment do not stop a process from reading other tenants. Script connectors currently run in-process. |
| A9 | Tenant ids are never reused. Deleted tenants leave a tombstone. | Old cookies, tokens and claims must never attach to a new tenant. |
| A10 | API clients (inference API, MCP gateway, personal API keys, OAuth) use the tenant's host. A bearer token on the main host cannot choose a tenant. | Keeps "host = tenant" true everywhere. |
| A11 | Discovery may reveal which host serves an e-mail domain. | Per-domain answers are what makes discovery useful. Exact-user lookups are not offered. |

---

## 5. The tenant model

### 5.1 Layout

```
<install root>/
  contents/                      ← root tenant (unchanged; today's installation)
    config/platform.json         ← process settings + root tenant settings
    config/users.json …
    data/
    data/tenancy/                ← NEW, only when multi-tenancy is on
      tenants/<id>.json          ← one registry entry per tenant
      claims/domains/<host>.json
      claims/email-domains/<domain>.json
      claims/emails/<sha256(lower(email))>.json
      tombstones/<id>.json
    .jwt-*, .encryption-key      ← root tenant keys
  tenants/                       ← TENANTS_DIR
    partner-a/                   ← same layout as a fresh contents/
      config/platform.json       ← tenant settings only (section 7)
      config/users.json, groups.json, ui.json …
      apps/ models/ prompts/ …
      data/
      .tenant-keys/              ← tenant signing key pair and encryption key
    customer-x/                  ← sub-tenant of partner-a, stored flat
```

- **The hierarchy lives in the registry, not in folders.** Moving a customer between partners is a registry edit.
- **Multi-tenancy is a process switch**, `IHUB_MULTI_TENANCY=true` (environment, not a tenant setting). Off by default. While it is off, nothing under `data/tenancy/` or `tenants/` is created or read, and `contents/` stays byte-identical (R11).

### 5.2 The registry: one file per tenant, claims as files

A single `tenants.json` would be a hot spot (every request reads it), a race between partner admins on different workers, and a single point of failure. Instead:

```json
// contents/data/tenancy/tenants/customer-x.json
{
  "id": "customer-x",
  "name": "Customer X AG",
  "parentId": "partner-a",
  "status": "active",
  "generation": 7,
  "primaryDomain": "customer-x.partner-a.ihub.example",
  "domains": ["customer-x.partner-a.ihub.example", "ki.customer-x.com"],
  "emailDomains": ["customer-x.com"],
  "limits": { "maxSubTenants": 0, "maxUsers": 500, "maxDiskBytes": 21474836480, "maxConcurrentRuns": 20 },
  "disabledFeatures": [],
  "branding": { "inheritFromParent": true },
  "supportContact": "support@partner-a.de",
  "createdAt": "2026-12-14T00:00:00Z",
  "createdBy": { "tenantId": "partner-a", "userId": "partner-a_u_1f3a" }
}
```

| Field | Meaning |
| --- | --- |
| `status` | `active`, `suspended`, `quarantined` (set by the server when a migration fails or a key is missing), `deleting`. |
| `generation` | Bumped on suspend, delete, move and key rotation. Tokens and delegated sessions carry the generation they were issued under; a lower generation is refused. This makes revocation immediate without a session store. |
| `primaryDomain` | The canonical URL for issuer, links in e-mails, OAuth callbacks and share links. Absolute URLs are never built from request headers. |
| `domains` | Host names that select the tenant. Each one is a **claim file** created with create-if-absent, so two tenants cannot claim one host, even in a race. Custom domains activate only after a DNS TXT check and an HTTP check. Subdomains of a root-configured wildcard need no verification. |
| `emailDomains` | E-mail domains whose users belong to the tenant. Claim files, DNS TXT verification before discovery uses them. Free-mail and public-suffix domains are refused. |
| `limits` | Set by any ancestor. A child can never exceed its parent's limits. |
| `disabledFeatures` | Features an ancestor switched off. The effective set is the union over all ancestors. |
| `branding.inheritFromParent` | Whether the customer sees the partner's branding as its base theme (white-label). |
| `supportContact` | Shown on the suspended page and in the tenant's About page. |

**Caching.** The server keeps the registry in memory per worker and checks it with one `stat` per tenant on access, plus change events over the cluster bus. A request always checks `status` and `generation`.

**Future database.** `TenantDirectory`, `ClaimStore` and `TenantStorageResolver` are interfaces from the start, with file implementations. A later database provider replaces the implementations without touching callers.

### 5.3 Configuration down the tree

| What | v1 behaviour |
| --- | --- |
| **Templates** | A partner's template is a set of apps, models, prompts, groups and a theme. The recommended carrier is a private marketplace registry owned by the partner, because the marketplace already has versions and an installer. Creating a customer installs the template. Each installed item records its source and version, so "update from template" shows a diff and never silently overwrites customer changes. |
| **Inherited models and providers** | A partner can share models and provider connections with its descendants. The child sees and uses them, but cannot read or edit the key, and cannot change the endpoint URL (the credential is bound to its endpoint host, so it cannot be redirected to an attacker). Usage counts against the child and is visible to the partner. This removes the largest onboarding cost (R12). |
| **Branding** | Inherited as a theme layer when `branding.inheritFromParent` is true. The child can override what the parent does not lock. |
| **Everything else** | Copied at creation, owned by the child. |

---

## 6. Data separation in the process

### 6.1 Two path APIs

`getContentsPath()` is split:

- `getInstallationPath(...)` for process files: migration lock of the primary, scheduler lock, update state, the tenancy registry, root keys.
- `getTenantPath(...)` for everything that belongs to a tenant: config, data, uploads, keys of the tenant.

`getTenantPath()` throws when multi-tenancy is on and the context has no tenant. A lint rule forbids calling either at module scope. The nine import-time modules, `PageHandler`, `authorization.js:267` and the 12 migrations that build paths directly move to these functions.

### 6.2 Request flow

```
request
  └─ resolveTenantHost(req)       one helper; X-Forwarded-Host only from listed proxy addresses
       └─ registry lookup         host → tenant; status and generation check
            └─ await ensureTenantLoaded(tenant)   config, provider, keys; takes a lease
                 └─ runWithContext({ tenantId, tenantRoot, generation, configSnapshot })
                      ├─ auth chain (token must carry the same tid and a valid generation)
                      └─ routes
```

- The tenant comes **only** from the host (and, for the WebSocket upgrade, from the same resolver called in the upgrade handler). Never from a header, a query parameter or the token alone.
- With multi-tenancy on, the server refuses to start if `trustProxy` is a number or `true`. It must be a list of proxy addresses.
- Responses that vary by tenant send `Vary: Host`.

### 6.3 Storage and buffered writers

- One filesystem provider instance per tenant root, created on first use, kept in a bounded map. Eviction closes its timers, flushes its append logs and unsubscribes its notifier.
- A helper `getTenantRepo(factory)` replaces the 41 module-level repository caches. It keeps one repository per provider in a `WeakMap` and throws when the tenant is missing. The do-nothing repository is no longer returned with multi-tenancy on.
- `jsonlAppender`, `debouncedJsonStore`, `sharedJsonFile` and `FilesystemAppendLog` resolve the target file **when an entry is queued**, not when it is flushed. This is the first change in the sequence, because audit and usage entries would otherwise land in the wrong tenant.

### 6.4 Configuration cache

- One cache instance per tenant, held in a registry. The `configCache.get*()` API stays synchronous and reads the instance of the current context; the middleware has already awaited `ensureTenantLoaded`.
- One sweep per tenant replaces the per-entry 5-minute timers (about 24 timers per tenant today).
- Built-in locales are shared between tenants. Only each tenant's overrides are cached per tenant.
- Cluster sync messages (`configSync.js`) and reload hooks (`configReloadHooks.js`) carry the `tenantId`. A reload hook rebuilds only that tenant's derived objects.
- Idle tenants are evicted, except while a lease is held: an active request, a running workflow or agent run, an open SSE stream, or a schedule about to fire.

### 6.5 Module-level state

Every module-level `Map`, `Set` and cache is classified as **process-wide** (compiled schemas, mime types, code caches), **tenant-scoped** (keys get a tenant prefix through a `scopedKey()` helper) or **moved** into a per-tenant object. Known tenant-scoped cases from the code check:

| Module | Today keyed by | Risk |
| --- | --- | --- |
| `loginLockout.js:90` | `user:<id>` | Failed logins in A lock out B's user. |
| `rateLimiting.js:112-117, 252-256, 315` | `user:<id>`, `ip|username` | Shared buckets across tenants. |
| `iFinderTokenProvider` (`:238`) | user id | B receives A's iFinder token. |
| `McpClientManager.js:154, 362` | server id + user id | Pooled MCP connections with A's OAuth token used by B. |
| `mcpServer.js:93-112` | user id | MCP gateway sessions shared. |
| `ChatRepository.js:856` | owner | Chat index shared. |
| `personalApiKeyManager.js:457-473` | owner | Lock collisions. |
| `acknowledgementCache.js:61` | user id | Wrong AI acknowledgement state. |
| `usageQuery.js:133, 163` | date only | A's usage shown to B. |
| `userManager` `freshReads`, `knownUsersFiles` | `config/users.json` | Same key in every tenant. |
| 13 integration singletons, MCP and A2A managers | process | Per tenant. |

A lint rule flags new module-level maps whose key mentions a user, an id or a date, unless the module is on the process-wide list.

### 6.6 Background work

A helper `forEachActiveTenant(fn)` opens a tenant context for each active tenant. Every job uses it and a test runs each job without a tenant and expects an error: scheduler (with a per-tenant index file so jobs can be found without loading the tenant), webhook triggers (`TriggerManager` per tenant), six retention jobs, usage rollups, audit cleanup, storage monitor (with per-tenant disk use), workflow resume and orphan sweep, and the startup steps in `startup/worker.js`. Cluster-bus handlers that run outside a request open the tenant context from the message.

### 6.7 Context propagation

Today a lost context only drops a log field, so losses were never noticed. Before any tenant behaviour depends on the context, tests prove that it survives body parsing, multer, passport callbacks, the `ws` upgrade, timers and promise de-duplication maps. Worker threads do not import `configCache` or paths and are safe.

---

## 7. Process settings and tenant settings

**Process settings** describe the machine, not a feature. They are read only from the root tenant's `platform.json` or the environment: port, workers, `IHUB_MULTI_TENANCY`, storage provider, telemetry exporters, logging transports, `trustProxy`, `jwt.*` and `auth.jwtSecret`, `migrations.*`, update and installation backup, the wildcard domains for tenant hosts, and an upper bound for body and upload size.

**Every other setting is a tenant setting**, including authentication of all kinds, CORS, SSL whitelist, outbound proxy, integrations, features, branding, retention, limits within the parent's bounds.

Rules:

- The schema of a tenant's `platform.json` rejects process settings and **every path-valued setting** (`localAuth.usersFile`, `oauth.clientsFile`, `skills.skillsDirectory`, `storage.dataDir`, `logging.file`, MCP `cwd`). These resolve inside the tenant root or are not settable.
- `${VAR}` placeholders stay literal in tenant files. `IHUB_PLATFORM__*` overrides apply only to the root tenant (an optional `IHUB_TENANT_DEFAULT__*` prefix can set defaults for new tenants).
- Environment variables that change authentication or keys for the whole process (`PROXY_AUTH_*`, `TOKEN_ENCRYPTION_KEY`, `JWT_SECRET`) are refused at startup in multi-tenant mode.
- Symlinks under `tenants/` are refused. `docs/storage.md` treats `contents/` as a trusted tree; tenant trees are not.
- Every admin route is classified as **process** or **tenant**. Process routes (`/api/admin/system/*`, `/api/admin/logging`, `/api/admin/cache/_clear`, updates, installation backup) require a root admin. A test fails for an unclassified route.

---

## 8. Every feature is tenant-specific

### 8.1 Code that tenants run on the server

Today an admin is trusted with the whole installation. Two features run admin-supplied code as the iHub user:

- **stdio MCP servers** start any configured `command`, `args` and `cwd` (`McpServerConnection.js:327-336`).
- **script integration connectors** are loaded with `import()` into the main process (`NativeAdapter.js:55-58`).

Either can read every tenant's directory, keys and the process memory. A working directory and a filtered environment do not prevent that, and in-process code cannot be confined at all. (Version 1 also listed "executable skills" and "file-based tools": the code has no server-side skill runner today, and tool scripts are fixed files under `server/tools/`, so these are not tenant-configurable code paths yet.)

**Recommendation (A8, awaiting the product owner's choice):** these features stay available to every tenant (R10) but run only inside a per-tenant OS sandbox:

- a separate OS user or container per tenant (Linux namespaces, container runtime or gVisor), with a read-only bind of the tenant's tree and a writable scratch directory;
- no access to other tenants, the install root or the parent process (`/proc`);
- an environment built only from the tenant's own settings and secrets;
- network egress through the tenant's outbound rules (section 8.3);
- script connectors move out of the main process into the same sandboxed runner.

Where the deployment has no sandbox (for example the Windows binary), the features stay off for sub-tenants and the admin UI says why. The sandbox is an **exit criterion of the isolation phase**: multi-tenancy is not switched on for customers without it.

### 8.2 Code that tenants run in the browser

React pages (`ReactComponentRenderer.jsx:166`, `new Function` in the SPA origin) and renderers run in the user's browser. Because every tenant has its own host (A4), they only see their tenant's origin. Two consequences:

- A delegated admin session runs on the **child's** host, never on the parent's (section 10.3), so a child's page never runs with a partner admin's parent session.
- Sibling tenant hosts under one parent domain are same-site. Session cookies use the `__Host-` prefix, the parent domain is submitted to the Public Suffix List, and state-changing routes check `Origin`/`Sec-Fetch-Site`. A content admin in a tenant is effectively a script author for that tenant's users; this is documented, and a Content-Security-Policy and a sandboxed origin for pages follow later.

### 8.3 Outbound connections

- `httpFetch()`, `createAgent()`, `getWebSocketTlsOptions()` and `getTlsBypassOptions()` read the current tenant's `ssl` and proxy settings; agents are cached per tenant.
- **TLS trust and SSRF trust are split.** Today a host on `ssl.domainWhitelist` or `ssrf.allowedHosts` also bypasses the private-address guard (`httpConfig.js:173-179`). For tenants, the TLS whitelist only relaxes certificate checks. Reaching loopback, link-local (including `169.254.169.254`), RFC 1918 ranges or iHub's own addresses needs an explicit grant by the root, stored in the registry entry.
- The request throttler keys by tenant and credential, so one tenant cannot exhaust a shared provider limit.

### 8.4 Header and Windows authentication per tenant

- **proxyAuth** for a tenant requires an operator-issued shared secret per tenant host, never IP trust. The loopback default of `trustedProxies` (`proxyAuthTrust.js:41`) is refused in multi-tenant mode, and a request from a loopback peer never resolves a tenant. The operator documentation ships reverse-proxy snippets that strip identity headers on every host.
- **NTLM** gets one middleware instance per tenant. Today one global instance is rebuilt on every config change, which would break handshakes when two NTLM tenants alternate.

---

## 9. Identity and tokens

| Area | Rule |
| --- | --- |
| User ids | Generated globally unique (`<tenantId>_u_<random>`). Existing root ids stay as they are. |
| Signing | One helper `signToken(claims)` adds `tid`, `gen` and the tenant's `iss`, signed with the tenant's key. |
| Verification | One helper `verifySessionToken(token, hostTenant)` used by all 12 verifying files: HTTP, WebSocket, embed, OAuth authorize, MCP. It requires `tid === hostTenant` and a current generation. Lint bans direct JWT verification elsewhere. A token without `tid` is accepted only on the root host and only if issued before multi-tenancy was switched on. |
| Personal API keys | Carry `tid`, are stored per tenant, and are revoked by a generation bump. Maximum lifetime is a tenant setting within a root bound (today up to 3650 days). |
| OAuth clients, CIMD, refresh tokens, consent | Stored per tenant; client ids are looked up as `(tid, clientId)`, because CIMD client ids are URLs and identical across tenants. |
| iHub as OIDC provider and OAuth server | `/.well-known/*` answers per tenant host with the tenant's issuer and JWKS. Tenant-set `oauth.issuer`, `mcpServer.publicUrl` and integration redirect URIs must be on the tenant's own domains. |
| Secrets | `TokenStorageService` becomes one instance per tenant with that tenant's key. A missing key in a tree that holds `ENC[...]` values quarantines the tenant; the server never silently generates a new key. Key fingerprints appear in the tenant health report. |
| External identities | An external sign-in is accepted only with `email_verified=true` (no code reads this claim today) and only if the e-mail belongs to the tenant (claim check, section 11). |
| Vendor OAuth apps (Jira, Microsoft 365, Google, Nextcloud) | v1: each tenant registers its own app, with the redirect URI on its primary domain. Later: an optional callback broker on the main host, with the tenant in the signed state and a one-time code handoff. The admin UI shows the exact redirect URI to register. |
| Teams, Outlook add-in, browser extension | They work against the tenant host. A later registry field `entraTenantIds` can map a Microsoft tenant to an iHub tenant so one package per partner works. |

---

## 10. Hierarchy and management

### 10.1 What an ancestor can do

| Action | Notes |
| --- | --- |
| Create a sub-tenant | Wizard and API. Seeds from `server/defaults/` **without demo users** and with `showDemoAccounts: false`, installs the parent's template, claims the host `<id>.<wildcard>`, issues a one-time invitation link (7 days) for the first admin. Bulk creation from CSV through the API. |
| Edit name, domains, e-mail domains, limits, branding inheritance, support contact | Claims and verification as in section 5.2. Validation errors name the field but never another tenant. |
| Switch features off | Writes `disabledFeatures`. The child sees a locked switch with "Managed by your provider". |
| Share models and providers | Section 5.3. |
| Suspend, resume | Suspend bumps the generation (all sessions and keys stop at once), cancels runs, skips the scheduler. Users see a suspended page with the support contact. |
| Export | Tenant export (section 15.3). Optionally including descendants. |
| Delete | Export first, then remove, leave a tombstone. A tenant with sub-tenants must move or delete them first. |
| Manage as admin | Section 10.3. |
| Move to another parent | Root only. Registry edit and generation bump. |

### 10.2 Roles and permissions

- **Root admin:** admin of the root tenant. Manages all tenants and the process settings.
- **Tenant admin:** today's `admins` group inside one tenant.
- New group permission `tenantManagement`: create and manage sub-tenants. Default: `admins`.
- Content admin, users, anonymous: unchanged inside each tenant.

### 10.3 Delegated admin session ("Manage as admin")

Users stay in one tenant (R5). A partner admin works in a customer's tenant through a short delegated session:

1. On the partner's host, the admin clicks **Manage** on a customer in the tenant list.
2. The server checks ancestry and the admin's rights and issues a **single-use code** bound to the customer host, valid for 60 seconds.
3. A new tab opens on the **customer's host** and redeems the code (like the existing embed code redemption). The session cookie is host-only, `exp` at most 30 minutes, with `jti`, `tid` of the customer, `gen`, `authMode: "delegated"` and `actingFor: { tenantId, userId }`.
4. `jwtAuth` gets one new branch for `authMode: "delegated"` with an exact claim set. It re-checks ancestry on every request, so a registry change revokes the session immediately.
5. A non-themeable banner shows on every page (admin and chat): "You are managing Customer X for Partner A", the time left, **Extend** (re-checks rights) and **Exit**. The tenant name is in the tab title. A warning comes 5 minutes before expiry; unsaved forms are kept.
6. When the session expires or ends, the tab returns to the partner's tenant list. It never triggers the customer's sign-in and never sets the remembered-tenant cookie.
7. Every action is audited in both tenants. The partner's log has the customer and the real user. The customer's log shows the real person and "acting for your provider".
8. The session can open admin pages and test apps. Chats are not saved to the customer's history. Secrets are shown redacted, as for any admin.
9. Two delegated tabs for two customers work at the same time.

---

## 11. Users and e-mail claims

- **Local and external users** live in their tenant's `users.json`, as today.
- **Claims make "one user, one tenant" atomic.** Creating a user writes `claims/emails/<sha256(lower(email))>.json` with create-if-absent. If the file exists for another tenant, the user is refused. No in-memory index has to be built at startup or kept in sync between workers. Discovery is one file read.
- **E-mail domains** are claim files too, verified by DNS TXT.
- **Guests** (D3) whose domain is not claimed by any tenant can be invited explicitly; their claim is written when the invitation is accepted.
- **Existing installations** that become tenants run a collision check first (section 15.3).

---

## 12. Sign-in flows

Every flow ends in a clear state. No flow redirects twice within 5 minutes without a click, measured across hosts.

**F1. First visit on a tenant host.** Resolve host → suspended or quarantined: suspended page with support contact → tenant has one OIDC provider with `autoRedirect: true` and no other method: redirect (as today, the provider flag stays required) → otherwise the tenant's sign-in page with its branding and language.

**F2. Main host, no cookie.** Discovery page (e-mail field, DE/EN switch, "Sign in with username" link for the root tenant's local accounts, such as the operator's `admin`). `POST /api/auth/_discover { email, returnPath }`:

- domain claimed by a tenant → `{ next }` on the tenant's primary domain, with `login_hint` (and `domain_hint` for Entra) for OIDC, or the tenant's form with the e-mail filled in;
- domain not claimed → a neutral answer: "We couldn't find a sign-in for this address. Check it, or ask your administrator for your iHub address." It does **not** show a fake password form, which would make people type their corporate password into a form that can never work.

The response has the same status, size and timing for every unclaimed domain, is rate-limited by IP and e-mail, and `next` is only ever an absolute URL on a registry domain. The return path is carried through and re-validated on the tenant host, so deep links survive.

**F3. Main host, remembered tenant.** The cookie `__Host-ihubTenant` holds only the signed tenant id. iHub loads the tenant's **current** sign-in settings and shows a short interstitial: "Signing you in to **Customer X**… Not you? Use another account." It then continues as F1. A deleted, suspended or unknown tenant drops the cookie and shows discovery. The cookie is set on the main host during `_discover`, because one response cannot set a cookie for another host.

**F4. Wrong account or wrong tenant.** If the identity provider returns an account whose e-mail belongs to another tenant, or no verified e-mail, the user sees a specific page ("This account belongs to a different organisation") with **Use another account** (`prompt=select_account` or `prompt=login`) and, if known, a link to the right host. Never the generic "sign-in failed".

**F5. Logout and "Use another account".** Clears the session on the tenant host, then hops through the main host to clear the remembered-tenant cookie, then lands on `?logout=true`, where nothing redirects automatically. RP-initiated logout stays as today.

**F6. Optional silent sign-in.** iHub may first try OIDC with `prompt=none`. On `login_required` it shows the tenant's sign-in page **with a button**, not another automatic redirect.

**F7. Frames, Teams, Outlook, extension.** Only on tenant hosts. On the main host inside a frame, discovery shows "Open in a new window".

**Refusal texts.** Unknown domain, wrong tenant, suspended, quarantined, delegated session expired, rate limited: each has its own English and German text and a next action. The auth gate (`client/src/auth-gate/`) gets a `tenantStatus` field from `/api/auth/status` and dedicated states, instead of falling into "Unable to connect to the server".

---

## 13. Partner features

| Feature | v1 content |
| --- | --- |
| **White-label** | On a tenant host, a cold load shows the tenant's (or inherited partner's) logo, favicon, title, PWA manifest, footer, product name and error pages. No root asset is ever served there. Today `/uploads/` is a static mount fixed at boot (`staticRoutes.js:91-97`), `index.html` hard-codes `<title>iHub Apps</title>` (`client/index.html:165`), and the auth gate payload has only `appName`, `logoUrl` and `primaryColor` (`auth.js:822-829`); all three become per tenant. Text-level branding already works through locale overrides (`product.name`). |
| **Partner usage report** | A partner admin sees requests and tokens per descendant tenant, per model and per month, without user identities, and exports them as CSV. The numbers match the sum of each child's own export. Cost per model follows when #2401 (pricing) lands. |
| **Support** | `supportContact` per tenant; tenant id and version on the admin About page; the operator can find a tenant by host or e-mail domain. |
| **Trials** | Optional `status: "trial"` with an expiry date, set by the partner. |

**Commercial and licence.** `LICENSES/LicenseRef-iHub-Apps.txt` requires the "Powered by IntraFind" attribution (§3a) and a written Enterprise Licence for white-labelling and hosted use (§5). Partner multi-tenancy needs a partner licence model (what may be rebranded, how terms pass to customers, what is counted: tenants, seats, tokens). This is a business decision for product management and legal before partners go live; the code keeps the attribution unless a licence setting allows removing it.

---

## 14. Admin UI

| Screen | Key elements and acceptance |
| --- | --- |
| **Tenant list** `/admin/tenants` (under `admin`, no new top-level route) | Flat `DataTable` with a "Path" column ("Partner A / Customer X"), search by name, id, domain and e-mail domain, filters for status (active, suspended, needs setup, quarantined), columns users, last sign-in, sign-in method, health, sub-tenant quota. Cursor paging. A partner sees only its subtree. Tenants also appear in the admin command palette. |
| **Tenant detail** | `AdminEditPageShell` with tabs Overview, Domains, E-mail domains, Limits, Features, Branding, Models shared. Locked features use the existing locked-badge pattern (`AdminFeaturesPage.jsx:245-258`). Suspend, resume and delete through `ConfirmDialog`; delete needs the typed tenant id. |
| **Create sub-tenant wizard** | `ConnectStepper`: name and id (checked while typing, immutable), host (generated, optional custom domain), e-mail domains, template and branding, first admin, review. The done screen shows the invitation link with copy, QR code and expiry. |
| **Delegated session banner** | Section 10.3. Not themeable, 4.5:1 contrast in light and dark, `role="status"`. |
| **Discovery, suspended and refusal pages** | Auth gate states, English and German, dark mode from the stored choice, WCAG 2.2 AA at 390 px and 200 % zoom. |
| **Admin page visibility** | One `canSeeAdminPage(key)` built from a server capability list replaces the three copies of `showAdminPage` (`App.jsx:403-404`, `AdminLayout.jsx:58-59`, `AdminSidebar.jsx:241-242`). The command palette (`AdminCommandPalette.jsx:11-62`, a static list today) uses it too. Process pages (Updates, System resources, telemetry, logging) are hidden from tenant admins in the sidebar, the palette and by direct URL. The "System" sidebar group (`AdminSidebarNavData.js:352-399`) is regrouped into tenant and process pages. |

Walkthroughs: one journey per screen, plus a two-host journey (partner creates a customer, opens Manage, sees the banner, exits) in the desktop, phone, dark and German looks. The walkthrough kit gets multi-host support (`*.localhost` hosts); today it has one `baseURL` (`tests/walkthrough/kit.js:229`).

---

## 15. Operations

### 15.1 Deployment

- Single host (A3). Reverse proxy terminates TLS: one wildcard certificate for tenant subdomains; custom domains with their own certificates (ACME at the proxy).
- One Docker volume for the install root. No sub-mounts under `tenants/`.
- Disk use per tenant from the storage monitor, with `limits.maxDiskBytes`.

### 15.2 Migrations and upgrades

- `migrations.*` is a process setting. Today `onFailure` and `enabled` are read from each tree's own `platform.json` (`runner.js:714-747`), so a tenant could set `halt` and stop the whole process (`startup/bootstrap.js:64, 80`).
- The primary process runs migrations for the root and every tenant at startup, before workers fork. A failure quarantines that tenant and never exits the process (R14). A new tenant runs migrations under a lock in the root.
- `ihub tenant migrate --all --dry-run` reports what would run.
- The update snapshot covers every tree's `config/` and migration history; today it covers only `contents/config` (`updateService.js:18`).

### 15.3 Backup, export, import

| Operation | Behaviour |
| --- | --- |
| Root backup | Covers `contents/` only (automatic with A2). An explicit installation backup covers root and all tenants, root admins only. |
| Tenant export | Zip of the tenant's tree, optionally with descendants. Secrets stay encrypted. The tenant key is included only when the export is encrypted to the requester. |
| Tenant import | Allowlist of paths. Refuses dotfiles, key files, `tenants/`, registry files and process settings. Validates the tenant schema. Counts against the tenant's disk limit. |
| Standalone export | `_exportStandalone` materializes the tenant's effective configuration (inherited models, limits, process defaults) and keys into a directory that starts as its own installation. Copying a tree as it is would not work. |
| Adopt an installation | `ihub tenant adopt <contents-dir> --as <id>`: checks e-mail and domain collisions first, re-encrypts secrets with the new tenant key, lists the tokens and API keys that become invalid, then imports. |

### 15.4 Seeding and rescue

- New tenants have no demo users (`server/defaults/config/users.json` ships `admin`/`password123`) and `showDemoAccounts: false`.
- The first admin comes from the invitation link only. The admin-rescue rule "first sign-in becomes admin" (`adminRescue.js:131-170`) is off for tenants.
- Rescue happens through "Manage as admin" from the parent, or `ihub tenant rescue-admin <id> <user>`.

### 15.5 Tooling

- **CLI**, working with the server stopped: `ihub tenant list | create --parent | export | import --as | adopt | export-standalone | migrate [--all|<id>] [--dry-run] | rescue-admin | keys verify | du`. Non-zero exit on any per-tenant failure.
- **Health.** `/api/health` stays process liveness. A new root-only `GET /api/admin/tenants/_health` returns per tenant: status, migration version, quarantine reason, key fingerprint check, disk bytes, last error. One broken tenant never turns liveness red.
- **Telemetry.** `tenant.id` on spans and log lines through the context. Not a metric label. New signals: tenant count by status (gauge), tenant load duration (histogram), tenant quarantine events (counter), delegated sessions (auth event and audit entry).
- **Documentation.** A multi-tenant operations page (DNS, certificates, reverse-proxy snippets with header stripping per host, volumes, key escrow, upgrade and rollback, moving a tenant), a table that marks every `platform.json` key as process or tenant, and guides for partner admins and tenant admins. `docs/multi-server-deployment.md:352-356` (migration lock behaviour) is corrected.

---

## 16. Security controls (testable)

1. With multi-tenancy on, the server refuses to start if `trustProxy` is a number or `true`. `X-Forwarded-Host: tenantB` from a peer that is not listed resolves tenant A or discovery.
2. All host reads go through `resolveTenantHost()` (lint). Changing `X-Forwarded-Host` does not change `/.well-known`, OAuth metadata, personal-key endpoints or the WebSocket upgrade.
3. A session token, personal key, refresh token or OAuth code of tenant A gets 401 on B's host on every verifying path: HTTP, WebSocket, embed, OAuth authorize, MCP. A token without `tid` is refused on non-root hosts. A token with an old generation is refused.
4. A new tenant contains no `user_demo_*` user and no known password.
5. A tenant `platform.json` with `jwt.*`, `auth.jwtSecret`, `trustProxy`, `migrations.*` or a path setting is rejected. `${JWT_SECRET}` in a tenant model URL stays literal.
6. A tenant cannot reach loopback, link-local, RFC 1918, metadata or iHub's own addresses without a root grant. An HTTP integration to `127.0.0.1` sending `X-Forwarded-User` cannot sign in to any tenant.
7. Per-tenant proxyAuth without a shared secret is refused. Loopback trust is refused in multi-tenant mode.
8. A stdio MCP server configured by a tenant cannot read `../other-tenant/.tenant-keys/` or the install root. Without a sandbox, the feature is unavailable for sub-tenants.
9. Delegated sessions: issued only for descendants, single-use code, `exp` ≤ 30 minutes, valid only on the child's host, revoked when the registry changes, cannot call the parent's API, exit needs a fresh parent session, audited in both tenants.
10. `domains` and `emailDomains` take effect only after verification. Free-mail and public-suffix domains are refused. An external sign-in without `email_verified` creates no user and no claim.
11. Discovery answers all unclaimed domains with identical status, body size and timing, is rate-limited, and only redirects to a registry domain.
12. Every rate-limiter, lockout and quota key contains the tenant. The same user name in A and B uses separate buckets.
13. A tenant import refuses dotfiles, `tenants/` and registry files. A tenant export never contains another tenant's tree.
14. The isolation suite crawls all ~740 routes as users of two tenants, in single-process and cluster mode, and asserts that no response contains the other tenant's data.

---

## 17. Fit with epic #2387

This concept is a **partner/channel product on today's storage**, not the self-service SaaS that #2387 describes. It runs as a sibling epic that shares the tenant-boundary issues.

| Issue | Fit | Change |
| --- | --- | --- |
| #2391 P1.1 Tenant context | Shared | Host-only resolution, pinned proxy trust, async tenant load with leases. |
| #2392 P1.2 Tenant-scoped storage | Shared, filesystem part | Two path APIs, `TENANTS_DIR` as production layout, provider per tenant, writers resolve at enqueue. PostgreSQL schema-per-tenant out of scope here. |
| #2393 P1.3 Per-tenant configuration | Shared | Cache instance per tenant, templates and inherited models instead of an operator baseline. |
| #2394 P1.4 Tenant on every signal | Shared | Unchanged. |
| #2395 P1.5 Tenant management API | Shared | Called by ancestor admins inside iHub, no control plane. |
| #2396 P1.6 Isolation tests | Shared | Without PostgreSQL; adds the controls of section 16. |
| #2397 P1.7 Service configuration contract | Shared | Process/tenant split, environment rules, path settings, per-tenant middleware objects. |
| #2398 control plane, #2399 identity broker, #2402 billing, #2405 KMS/Vault, #2407 pooled cells with schema-per-tenant, #2390 Kubernetes | Beyond the constraint | Not part of this epic. |
| #2401 pricing | Independent | Needed later for partner cost reports. |
| #2387 non-goal "no nested tenants" | Conflict | Nesting is the core here; #2387 gets a comment linking this epic. |

---

## 18. Work packages

Every package sits behind `IHUB_MULTI_TENANCY` (off by default; with it off the tenant is always root and behaviour is unchanged). Estimates in person-weeks (pw). **Do not merge MT-9 (tenant creation) before MT-5, MT-6, MT-7 and MT-8**, or tenants could be created before they are isolated.

| # | Package | Content | pw | Ticket |
| --- | --- | --- | --- | --- |
| MT-0 | Isolation harness and guards | Two-tenant test harness, context-survival tests, lint rules (module-scope paths, module-level maps, direct JWT verification, host reads); later the full route crawl | 6 | #2396 |
| MT-1 | Tenant context and host resolution | Context fields, `resolveTenantHost()`, pinned `trustProxy`, `ensureTenantLoaded` with leases, `Vary: Host` | 1.5 | #2391 |
| MT-2 | Tenant-scoped paths and storage | Two path APIs, import-time paths, writers resolve at enqueue, provider per tenant, `getTenantRepo`, tenant-aware `ConfigStore` | 6.5 | #2392 |
| MT-3 | Per-tenant configuration cache | Cache per tenant, one sweep, shared locales, `tid` in config sync and reload hooks | 5 | #2393 |
| MT-4 | Process and tenant settings | Schema split, environment rules, path settings, route classification, per-tenant rate limiters, body limits, OIDC strategies (with `unuse`), LDAP, NTLM | 5 | #2397 |
| MT-5 | Tenant-scoped module state and background jobs | `scopedKey()`, the cases in 6.5, integration singletons, MCP and A2A managers, `forEachActiveTenant`, scheduler and trigger indexes | 13 | #4273 |
| MT-6 | Tenant identity and keys | Unique user ids, `tid`/`gen`/`iss` in tokens, per-tenant keys and JWKS, one verification helper, OAuth clients and API keys per tenant, `TokenStorageService` per tenant, `email_verified` | 5 | #4274 |
| MT-7 | Outbound and header trust per tenant | `httpConfig` per tenant, SSRF split from TLS whitelist, root grants, proxyAuth shared secret, throttler keys | 2.5 | #4275 |
| MT-8 | Sandbox for tenant-run code | Sandboxed runner for stdio MCP and script connectors, capability detection, off where unavailable | 6 | #4276 |
| MT-9 | Tenant registry, lifecycle and seeding | Registry files and claims, generation, tombstones, seeding without demo users, migrations by the primary with quarantine | 3 | #4277 |
| MT-10 | Tenant management API and admin UI | API (create, edit, suspend, delete, export, move), tenant list and detail, wizard, `disabledFeatures`, templates via private registry, inherited models, admin page visibility | 5 | #2395 |
| MT-11 | Delegated admin sessions | Section 10.3 | 2 | #4278 |
| MT-12 | Tenant-aware sign-in | Discovery, domain verification, e-mail claims, remembered-tenant cookie, refusal states, `login_hint`, `prompt=none` fallback, logout hop | 4 | #4279 |
| MT-13 | Partner branding and usage | White-label per tenant, branding inheritance, partner usage report, support contact | 3 | #4280 |
| MT-14 | Operator tooling and documentation | CLI, tenant health, backup scope, export/import/adopt/standalone, operations docs, release notes | 3 | #4281 |
| MT-15 | Tenant on every signal | `tenant.id` on spans, logs, audit and usage | 1 | #2394 |

Total: about 72 pw including the sandbox. Sequence: MT-0 → MT-1 → MT-2 → MT-3 → MT-4, MT-15 → MT-5, MT-6, MT-7, MT-8 (parallel) → MT-9 → MT-10, MT-11, MT-12, MT-13, MT-14.

**MVP cut for the first partner:** MT-0 to MT-11 plus white-label from MT-13 and the health and backup parts of MT-14. E-mail discovery and the remembered-tenant cookie (MT-12) and the partner usage report can follow in the next release, because every customer already has its own host.

---

## 19. Open decisions

| # | Question | Recommendation | Owner |
| --- | --- | --- | --- |
| D1 | How do tenants run stdio MCP and script connectors? | Only in a per-tenant OS sandbox; off for sub-tenants where none exists (A8). | Product owner (asked) |
| D2 | Partner licence: what may be rebranded, what is counted? | Partner Edition licence before the first partner goes live. | Product management, legal |
| D3 | May a tenant invite guests from unclaimed domains? | Yes, by explicit invitation. | Product owner |
| D4 | What does the customer's audit log show for a delegated action? | The real person and "acting for your provider", not the provider's tenant structure. | Product owner |
| D5 | Who supports a partner's customer? | Partner first and second level, IntraFind third level through the partner. Root access into a customer tenant only through a delegated session. | Product management |
| D6 | Vendor OAuth apps per tenant or a central callback broker? | Per tenant in v1, broker later. | Architecture |
| D7 | Target tenant count per installation? | Get the number from sales (partners × customers). Plan for a few hundred per host; shard beyond that. | Product management |

---

## 20. Risks

| Risk | Mitigation |
| --- | --- |
| A module keeps tenant data in a module-level structure. | Classification of all module-level state, `scopedKey()`, unique user ids, lint, route crawl with two tenants. |
| Audit or usage entries land in the wrong tenant. | Writers resolve their file at enqueue (first change in the sequence). |
| A tenant reads another tenant through code it runs. | Sandbox as exit criterion; features off where no sandbox exists. |
| Header spoofing or SSRF lets one tenant act in another. | One host resolver, pinned proxy trust, SSRF split, proxyAuth shared secret, controls 1, 2, 6, 7. |
| One tenant's failure stops all. | Quarantine instead of process exit, process-level migration settings, per-tenant health. |
| Root backup or restore touches tenants. | Tenants beside `contents/`, tenant-scoped import allowlist. |
| Partners cannot onboard or bill. | Wildcard hosts, templates, inherited models, partner usage report, licence decision. |
| Filesystem limits with many tenants. | Single host by decision, lazy tenant load and eviction with leases, sharding across installations, interfaces ready for a database later. |

---

## Appendix A. Premortem stories that changed the concept

"It is 18 months later and multi-tenancy failed. Why?"

| Role | Story | Change |
| --- | --- | --- |
| Security | A tenant admin registered a stdio MCP server that read every tenant's keys. | A8, section 8.1, MT-8. |
| Security, operator | A tenant put `${JWT_SECRET}` into a model URL and received the secret. | A7, section 7. |
| Security | A tenant whitelisted `127.0.0.1` and called iHub itself with forged proxy headers to act in another tenant. | Section 8.3, 8.4. |
| Security | A spoofed `X-Forwarded-Host` selected another tenant. | Section 6.2, control 1 and 2. |
| Architect, engineer | Two tenants' users named `admin` shared MCP connections, lockouts and iFinder tokens. | A5, section 6.5. |
| Engineer | Audit entries were written into the wrong tenant's file by a flush timer. | Section 6.3. |
| Engineer | Writes vanished because repositories returned a do-nothing instance. | `getTenantRepo`, section 6.3. |
| Operator, architect | Restoring a root backup wiped every customer. | A2, section 15.3. |
| Operator | One tenant set `migrations.onFailure: halt` and stopped the server. | Section 15.2. |
| Operator | `IHUB_PLATFORM__*` overrides switched every customer's authentication. | Section 7. |
| Operator, security | Every new tenant went live with `admin`/`password123`. | Section 15.4. |
| Architect | Several hosts on a shared volume corrupted tenant state. | A3. |
| Architect | One registry file became a hot spot and a race. | Section 5.2. |
| UX | Users could never switch accounts because the remembered tenant redirected immediately. | F3 interstitial, F4, F5. |
| UX | Unknown e-mails got a password form that could never work. | F2 neutral answer. |
| UX, security | A delegated session ran a child's React page with the partner's session. | Section 10.3: child host only. |
| UI | Tenant admins opened process pages from the command palette and got 403. | Section 14 visibility. |
| PM | Partners could not bill or onboard customers fast enough. | R12, R13, section 5.3, section 13. |
| PM | White-label clashed with the licence. | Section 13, D2. |
