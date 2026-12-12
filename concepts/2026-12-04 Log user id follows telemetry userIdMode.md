# Log user id follows telemetry's userIdMode

Status: implemented on branch `fix/log-user-id-mode` (request context) and
`fix/log-user-fields-call-sites` (call sites that name a user themselves, see "Follow-up: migrated
call sites" at the end).

## The problem

Every log line written while iHub handles a request got the user's id merged in from the request
context (`mergeRequestContext` in `server/utils/logger.js`), in clear text. The privacy rules in
`docs/observability-guidelines.md` forbid clear-text identities on any signal by default, log lines
included.

## The decision (product owner)

Log lines follow the setting telemetry already has: `telemetry.spans.userIdMode` in
`platform.json` (**Admin → Telemetry → User on spans**). No new setting, so no migration.

| Mode | User field on a request log line |
| --- | --- |
| `pseudonymised` (default, also when the setting is missing or unknown) | `user.hash`, the same value spans carry |
| `off` | none |
| `clear` | `userId` in clear text, as before |

`anonymous` is treated like every other id, because telemetry does the same
(`userSpanAttributes('anonymous')` hashes it).

## How it is built

- `server/utils/logger.js` → `requestUserFields(userId)`: `clear` returns `{ userId }`; every other
  mode delegates to `userSpanAttributes()` from `server/telemetry/identity.js`. There is no second
  HMAC: the pseudonym is the span's pseudonym by construction.
- **Why `userId` and not `user.id` in `clear` mode:** an admin who chooses `clear` keeps the field
  their existing log queries use. The release note can then say "choose Clear text user id" and
  nothing else.
- **Import cycle:** none. `logger.js` already imported `telemetry/spans.js`, which imports
  `identity.js`. `identity.js` imports only `node:crypto` and reads no config itself: the mode is
  pushed in by `configureIdentity()` and the key by `setPseudonymKeySource()`. So no injected
  resolver was needed.
- **Where the mode and key come from at runtime:** `initTelemetry()` (`server/telemetry.js`) runs in
  every worker at startup, also when telemetry is disabled, and calls `setPseudonymKeySource()` and
  `configureIdentity()`. An admin save calls `reloadTelemetryConfig()`, which calls
  `configureIdentity()` again. So a mode change applies to the next log line, no restart.
- **Before the key is loaded** (`tokenStorageService.encryptionKey` is null) `pseudonymise()` returns
  nothing, so the line has no user field. It is never written in clear text as a fallback.
- **OpenTelemetry log export** (`server/telemetry/logBridge.js`): it used to pseudonymise
  `info.userId`. Lines from the request context no longer have `userId`, so the bridge now passes on
  a `user.hash` that has a pseudonym's shape (32 hex characters), unless the mode is `off`. A
  `userId` a caller logs explicitly is still pseudonymised as before.

## Tests

`server/tests/logger-user-id-mode.test.js` (Given/When/Then names): each mode, setting absent,
unknown mode, never configured, anonymous in every mode, no key yet, no user yet, outside a request,
runtime switch, caller fields win, pseudonym equals `userSpanAttributes()` / `pseudonymise()`, and
the OTLP export of the pseudonym.

## Deliberately left as they are

- The audit log (`server/services/AuditLogService.js`) records the actor by design; it has its own
  controls (`audit.includeEmail`, `audit.anonymizeIp`). Its optional mirror into the application
  log (`audit.winstonMirror`) keeps the actor too; the line carries a `log-identity-ignore` marker.
- Span attributes, stored data (users.json, token files, frontmatter such as `updatedBy`) and API
  responses are not log lines and were not touched.

## Follow-up: migrated call sites (done)

**Decision (product owner, 2026-12-05):** option 1 of the earlier follow-up. Migrate the call sites
so every log line follows the setting, and keep the logger's "caller fields win" contract
(`mergeRequestContext` is unchanged).

### The helper

`userLogFields(userId, role?)` in `server/telemetry/identity.js`. The mode switch that used to be
`requestUserFields()` in `logger.js` moved into it, and `mergeRequestContext` now calls
`userLogFields(ctx.userId)`, so the switch exists once:

| Mode | `userLogFields(id)` | `userLogFields(id, 'target')` |
| --- | --- | --- |
| `pseudonymised` | `{ 'user.hash': … }` | `{ 'target.user.hash': … }` |
| `off` | `{}` | `{}` |
| `clear` | `{ userId }` | `{ targetUserId }` |

**Why `identity.js` and not `logger.js`:** about 100 server tests mock `utils/logger.js` with a
factory that lists only the default export. A named export from `logger.js` would make every module
under test that imports it fail to link ("does not provide an export named"). `identity.js` is
never mocked, it already owns the mode and the pseudonym, and the logger imports it anyway.

### How the call sites were changed

Rule of thumb a junior can apply to a new log line:

1. **The request's own user** (a route handler or middleware after the auth chain, `req.user`):
   pass nothing. The request context adds it. Example: `logger.info('User logged out', { component:
   'Auth' })`.
2. **A user the context does not know** (WebSocket handlers, the OAuth token endpoint, background
   jobs, services that may run outside a request, sign-in code before `req.user` exists):
   `...userLogFields(user.id)`. When the same person is also the request's user this is harmless:
   the caller's field wins and has the same value.
3. **A second person** next to the request's user: `...userLogFields(id, '<role>')`. Roles in use:
   `target` (admin changed an account, directory lookup, Entra lookup), `owner` (workflow execution
   owner, owner of personal OAuth clients), `actor` (who created/changed/deleted an OAuth client),
   `author` (`updatedBy` of agent memory/inbox), `session` / `token` (MCP session check), `subject`
   (iFinder JWT subject).
4. **Several fields for one person** (`username` and `userId`, `userId` and `userName`): one
   `userLogFields(user.id)`; the extra fields are dropped. In `clear` mode the line therefore shows
   the `userId`, not the username.
5. **Identities in the message text** move into the fields (iFinder JWT subject, the pipe-separated
   OAuth client lines `created_by=…`).
6. **Raw objects that contain identities** are reduced: NTLM's `request.ntlm` becomes
   `ntlmLogFields()` in `ntlmAuth.js` (domain, authenticated, field names, user via the helper);
   the iFinder JWT debug line logs the payload without `sub` and `name`.

Prefer `user.id` (what spans pseudonymise) over the email or login when both are at hand, so the
pseudonym matches the spans. Where only a login name is known (LDAP/NTLM sign-in before the user is
resolved) the login is passed.

### Migrated call sites (per file)

About 200 log calls in 61 files: about 180 now spread `userLogFields()`, about 25 dropped a
duplicate of the request's user (rule 1). The largest: realtimeTranscription.js 19, ldapAuth.js 12,
ntlmAuth.js 10 (plus the raw `ntlm` objects), IntegrationConnectionService.js 9, adminRescue.js 7,
oauthAuthorize.js 6, McpServerService.js 6, iFinderTokenProvider.js 6, oauthClientManager.js 6,
workflowRoutes.js 2 + 4 dropped, refreshTokenStore.js 5, oauth.js 5, mcpServer.js 5 + 1 dropped,
and one to four calls in the other files (auth middlewares, admin routes, agents, integrations,
MCP, people directory, consent store, workflow executors). `git diff origin/main...` of the branch
has the full list.

### Guard

`server/tests/log-user-fields-guard.test.js` runs the scanner in
`server/tests/helpers/logIdentityScanner.js` over `server/**/*.js` (tests excluded). It finds
`<receiver>.<level>(` calls (`logger`, `this.logger`, `appLogger`, `log`, …), skips comments,
strings and regular expressions, and reports:

- an identity key: `userId`, `username`, `userName`, `user`, `email`, `mail`, `upn`, `login`, `sub`,
  `subject`, `ownerId`, `actor`, `account`, `principal`, `personId`, `displayName`, and names ending
  in `UserId`, `Username`, `Email` or of the form `createdBy` / `deletedBy` / …;
- an expression that reads one: `req.user.id`, `user.name`, `claims.sub`, a bare `username`, in a
  field value, an argument or a template interpolation.

Arguments of `userLogFields()` are exempt; a line with `log-identity-ignore: <reason>` (on it or the
line before) is exempt. Known limits: a value under a neutral key whose expression gives no hint
(`{ who: x }`) is not found, and neither is an identity hidden inside a logged object
(`{ details: someUser }`). Review still matters.

### Tests

- `server/tests/log-user-fields.test.js`: the helper in all three modes, without a key, with a
  role, two people on one line, and two call sites (iFinder JWT, NTLM) asserting the clear identity
  is absent in `pseudonymised` mode.
- `server/tests/log-user-fields-guard.test.js`: the scanner on planted snippets and the repository
  scan.

### Still open

- express-ntlm's own debug output (`createNtlmDebugFn`, only with NTLM debug switched on) is passed
  through as express-ntlm writes it and may contain the Windows name.
- Error messages built elsewhere that contain an identity (for example
  `subjectFieldMissingError` in `iFinderJwt.js`) are logged as `error` text when a caller logs the
  error. They are messages for the admin, not log fields, and were left.
- Some log lines carry content (search queries in `iFinderService.js`, chat queries in
  `utils.js`); that is a separate privacy topic, not an identity.

## Follow-up: review fixes (2026-12-05)

A review of the migrated call sites found four kinds of mistakes. What was changed, so the next
person can apply the same rules:

1. **The actor replaced by the subject.** A role-less `userLogFields(x)` writes `user.hash`, and
   "caller fields win" drops the request's own user. Shared functions an admin, a user deletion or a
   job can call for someone else now name that account with the role `account`:
   `ConnectionService` (revoke one / all connections), `consentStore` (revoke), `refreshTokenStore`
   (revoke), `TokenStorageService` (store / delete), `IntegrationConnectionService` (invalidate on
   repoint, disconnect), `AiAcknowledgementRepository` (legacy import), `mcpUserTokens` (unreadable
   file). `TokenStorageService.storeUserTokens` / `deleteUserTokens` take
   `{ accountId }` as their last argument: the first argument is the storage id, `u_<sha>` for ids
   that are not file-name safe, whose pseudonym would not match the user's spans. Every caller
   (`connectionProviders.js`, `iFinderTokenProvider.js`, `mcpUserTokens.js`) passes the real id.
   Functions that only ever act for the caller (chat, tool calls, sign-in, the user's own token
   refresh) keep the role-less form.
2. **System actors hashed.** `actorLogFields(actor, role)` and `systemActorFields(actor)` in
   `telemetry/identity.js` write `dcr`, `user-deletion`, `system`, `admin`, `agent:…`, `run:…`,
   `compose:…` in clear as `actorKind`; `memory-finalize:<userId>` gives `actorKind` plus the user
   by role. Used by `memoryFile.js`, `inboxStore.js` (both frozen; hashes updated with a note),
   `ExecutionRegistry` (the owner may be `agent:<id>`) and `oauthClientManager.js`. A real user whose
   id is literally `admin` or starts with `agent:` would be shown as a kind: accepted.
3. **The request's user named twice.** `oauthClientManager.js` logged `actor.user.hash` for the
   admin who is already the line's `user.hash`; it now logs only `systemActorFields(...)`. The same
   change fixed `rotatedBy` and `savedBy`, which were written in clear (the guard did not know those
   keys; it does now).
4. **Clear identities in untouched code.** `EntraService` logged the people-search term and Graph
   endpoints with the UPN and the `$filter`; it now logs `graphEndpointForLog(endpoint)`
   (`/users/{user}/manager`, no query string) and no search term.

Tests: `server/tests/log-actor-account-fields.test.js` (real logger, admin request context),
`server/tests/integrations/entraService.logging.test.js`, and the scanner tests.

Not done: a guard that flags every role-less `userLogFields(` under `server/services/` and
`server/utils/`. About 70 such calls are correct (they act for the request's user), so the guard
would need an allow-list longer than the rule; review new ones by the rule in `docs/logging.md`.
