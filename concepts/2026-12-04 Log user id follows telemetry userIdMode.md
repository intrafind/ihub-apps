# Log user id follows telemetry's userIdMode

Status: implemented on branch `fix/log-user-id-mode`. Follow-up open (see the end).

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

These are **not** request-context fields; the caller passes the identity itself, and "caller fields
win" is the logger's contract. They are written as passed, in every mode:

- About 160 `logger.*` calls pass `userId`, `username`, `userName` or `email` themselves (most in
  `server/websocket/realtimeTranscription.js`, `server/services/integrations/auth/IntegrationConnectionService.js`,
  `server/middleware/ntlmAuth.js`, `server/utils/adminRescue.js`, `server/utils/authorization.js`,
  `server/routes/oauth*.js`). Find them with a search for `userId:` inside `logger.` calls.
- `server/utils/iFinderJwt.js` (the `Generating iFinder JWT for user …` line) puts the JWT subject
  into the message text. The subject is what iFinder matches against; support needs it to diagnose
  a wrong `jwtSubjectField`.
- The audit log (`server/services/AuditLogService.js`) records the actor by design; it has its own
  controls (`audit.includeEmail`, `audit.anonymizeIp`).

## Follow-up (not done here, needs a decision)

Make explicit identities follow the mode too. Two options:

1. Migrate the call sites: drop `userId: req.user.id` where it is the requester (the context adds
   it), and keep a field only where it names someone else (the account an admin changed).
2. In `mergeRequestContext`, apply the mode to a caller's `userId` when it equals the request's own
   user. Cheaper, but it changes the "caller fields win" contract documented in `docs/logging.md`.
