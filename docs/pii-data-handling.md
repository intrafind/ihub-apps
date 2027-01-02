---
description: "Which personal data iHub stores, where, for how long, and how to delete it."
audience: admin
type: reference
---

# PII Data Handling

This document is the authoritative reference for what personally identifiable
information (PII) iHub Apps captures, where and how long it persists, and which
configuration switches disable or anonymize it. It exists so platform operators
can answer customer/auditor questions about GDPR compliance and data residency
without reverse-engineering the codebase.

## Summary

| Category | Captured by default? | Persistence | Disable / anonymize via |
| --- | --- | --- | --- |
| Chat messages (user prompts, LLM responses) | **Yes** (every chat is stored server-side) | `contents/data/chats/`, `contents/data/chat-messages/` and the run ledger `contents/data/run-log/`. Temporary chats (the default while the Chat History feature is off, plus anonymous and incognito chats): **24 h** after their last activity, or when the user leaves them. Kept chats: **90 d** | `chats.temporaryRetentionHours` (down to 1 h); Chat History feature off keeps every chat temporary; `chats.retentionDays`, `runLog.retentionDays` |
| User identity (id, email, name, groups) | Yes (when logged in) | `contents/config/users.json` (local accounts) | Anonymous auth mode; admin-driven account deletion |
| JWT session cookie | Yes (when logged in) | Browser cookie + signed token; **8 h** default | `auth.sessionTimeoutMinutes` |
| Audit log (admin actions) | Yes | `contents/data/audit-log/YYYY-MM-DD.jsonl`; **365 d** default | `audit.cleanupEnabled`, `audit.retentionDays` |
| Audit log IP address | Yes (verbatim) | Audit log entries | **`audit.anonymizeIp`** (new) |
| Audit log email-shaped identifiers | Masked by default | Audit log entries | `audit.includeEmail` |
| Record of what agents changed | Yes, as a random reference; the name is looked up on display | `contents/data/agent-changes/<agent>/YYYY-MM-DD.jsonl`; **365 d** default. No arguments, results, titles or file names | `agents.changeRetentionDays` (`0` = forever) |
| Usage call records (one per model call) | Yes | `contents/data/usage-events/YYYY-MM-DD.jsonl`; **90 d** default | `features.usageTracking: false`, `usageTracking.eventRetentionDays`, `features.usageTrackingMode` |
| Usage daily rollups | Yes | `contents/data/usage-daily/*.json`; **365 d** default | `usageTracking.dailyRetentionDays` |
| Usage monthly rollups | Yes | `contents/data/usage-monthly/*.json`; **indefinite** default | `usageTracking.monthlyRetentionDays` |
| Usage-limit counters | Yes (when a user calls a model) | `contents/data/quota-usage.json`; users unseen for 400 d are removed | See [Usage Limits](usage-limits.md) |
| Provenance records (hash of each AI output, EU AI Act) | Yes; **no user** unless `provenance.recordUser` names one | `provenance-records` storage namespace; **365 d** default | `provenance.storeRecords`, `provenance.retentionDays`; `provenance.recordUser` (`none` default, or `anonymous` (keyed hash) / `pseudonymous` (plain hash) / `identified` to name the user; admins only; kept on user deletion until retention ends). See [Provenance Records](provenance.md#who-a-record-names) |
| Feedback (rating + 300-char snippet + comment) | Only when a user rates | `contents/data/feedback.jsonl`; **indefinite** default | `features.feedbackTracking: false`, **`usageTracking.feedbackRetentionDays`** (new) |
| Structured log lines | Yes (stdout). At the default level `info`, also each chat question and the user's name (see [§2](#2-chat-content)) | Console always; optional file `logs/app.log` | `logging.level` (`warn` stops these lines), `logging.file.enabled` |
| Logger IP context | Yes (merged into every line) | Same as above | **`logging.anonymizeIp`** (new) |
| Logger user context | Pseudonymised by default (`user.hash` merged into every line of a request) | Same as above | `telemetry.spans.userIdMode` (`off` drops it, `clear` writes the login as `userId`) |
| OpenTelemetry signals | **No** | Disabled by default; OTLP/Prometheus when enabled | `telemetry.enabled: false` |
| Prompts/completions in telemetry | **No** | Spans only when explicitly opted in | `telemetry.events.includePrompts/includeCompletions` |
| Files uploaded to a chat or scheduled task | **Yes** (default `uploads.storageMode: "original_and_text"`) | `chat-files` storage: the extracted text stays with its chat; the original is kept **14 d** (`uploads.originalRetentionDays`; `0` = as long as the chat), a task's files as long as the task. Quotas: 1 GB per user, 50 GB per server (**Admin → Platform → Limits & retention**) | **Admin → Chat History → Uploaded files**: `uploads.enabled: false`; `uploads.storageMode: "server_text_only"` (original discarded after text extraction) or `"client_text_only"` (the original never leaves the browser), also per app (`app.uploads.storageMode`). See [Chat and Task Files](chat-files.md) |
| Documents uploaded to the redaction app (original, findings, result, label table) | Only when a user redacts a document (preview feature `redaction`, off by default) | `redaction-jobs` and `redaction-files` storage, each file encrypted with its own key; **24 h** default, the label table deleted at its download, the original at the first download when the user asks | `redactionConfig.retentionHours` (1 to 168 h); **Delete now**; account deletion removes them |
| Exports of another AI product read in **Admin → Switch-over** (assistants, their files, past questions and answers, comparisons) | Only when an admin uploads one (preview feature `switchOver`, off by default) | `switch-overs` storage, encrypted with one key per switch-over, and `switch-over-jobs` (states, counts, names of assistants); kept until somebody deletes the switch-over. The uploaded files themselves are not kept. A hash of the uploader's user ID, together with the ID of the switch-over, says who may delete it; it is pseudonymous and holds no name | **Delete** in **Admin → Switch-over**, for the person who uploaded it and for full administrators; what was imported stays as apps and projects |
| OAuth refresh tokens | Yes (hashed) | `contents/data/oauth-refresh-tokens.json`; **30 d** | `oauth.refreshTokenExpirationDays` |
| Integration tokens | Yes (encrypted) | `contents/integrations/`; AES-256-GCM | Per-user revoke; admin disable |

> [!NOTE]
> **Bottom line:** out of the box, chat content is stored on the server only as
> temporary chats, deleted `chats.temporaryRetentionHours` (24 by default) after
> their last activity, sooner when the user starts a new chat or clears one. Beyond that, the durable PII is the user identity (when
> local accounts are used), audit entries for admin actions,
> anonymized-or-pseudonymous usage counters, optional feedback the user
> explicitly submitted, and — once an admin turns the Chat History feature on —
> the chats users keep. Files users upload to a chat are stored by default too:
> their text for as long as the chat, the originals for 14 days.

## What is captured, in detail

### 1. User identity

The canonical user record is built in `server/utils/userManager.js` and contains
`id`, `username`, `email`, `name`, `internalGroups`, `active`, `lastActiveDate`,
plus per-provider authentication metadata. When somebody signs in through an identity provider and
nothing on their record changed, only the day is stored, under `contents/data/user-activity/`; the
last active day of a user is the later of that one and `lastActiveDate` in the record. Source depends on the configured
auth mode:

| Auth mode | Where the PII originates |
| --- | --- |
| `local` | The admin-created entry in `contents/config/users.json` (bcrypt-hashed password) |
| `oidc` | The configured IdP's userinfo endpoint (`sub`, email, name, groups) |
| `ldap` | The directory's user attributes (`uid` / `sAMAccountName`, `mail`, group memberships) |
| `ntlm` | The Windows domain (`UserName`, `Domain`, `DisplayName`, `Email`, groups) |
| `proxy` | Reverse-proxy headers (`x-forwarded-user`, `x-forwarded-email`, groups header) |
| `anonymous` | `id: "anonymous"`, no email/name |

The signed JWT cookie carries `sub`, `username`, `name`, `email`, `groups`,
`provider` and is `httpOnly`, `sameSite=lax`, secure when HTTPS. Default
lifetime is 8 hours (`auth.sessionTimeoutMinutes`, see
`server/utils/tokenService.js`).

### 2. Chat content

Every chat is stored server-side — the server owns the conversation and the
browser keeps no copy (see [Chat Persistence](chat-persistence.md)):

- the transcript in `contents/data/chat-messages/<chatId>.json` and its metadata
  in `contents/data/chats/<chatId>.json`, owned by the user (in the
  `runLog.identityMode` the chat was created under) or, for an anonymous
  visitor, by a hash of its `ihubGuest` cookie (or of its twin `ihubGuestEmbed`
  in a frame of another site, which carries the same secret);
- each turn's run in the ledger, `contents/data/run-log/`, including the
  model-visible message array;
- pictures and files a turn produced in the artifact store.

How long depends on whether the chat is kept:

- **Temporary chats** — every chat while the Chat History feature is off, every
  anonymous visitor's chat, incognito chats, compare panels and the canvas —
  are deleted `chats.temporaryRetentionHours` (24) after their last activity by
  an hourly sweep, and straight away when the user starts a new chat or clears
  it. Their ledger runs go with them.
- **Kept chats** (Chat History on) follow `chats.retentionDays` (90) and
  `chats.maxChatsPerUser`; users delete them from the history.

Other ways chat content can become durable are:

1. **Feedback submissions** — when a user clicks a rating, the first 300
   characters of the rated message (plus any free-text comment) are appended
   to `contents/data/feedback.jsonl` (`server/feedbackStorage.js`).
2. **Application log** — at the default level `info`, every chat request,
   including scheduled-task runs, writes a `CHAT_REQUEST` line
   (`server/utils.js`, `logInteraction()`) with the user (by
   `telemetry.spans.userIdMode`) and the length of the question
   (`queryLength`), not its text. Only at level `debug` does a
   `CHAT_REQUEST_TEXT` line carry the first 1000 characters of the question
   (`query`); the `CHAT_RESPONSE` line carries
   ids only, no response text. Every rating writes a `FEEDBACK` line with the
   user's name and the chat id. The text of attached documents is not logged:
   each `<content>` block is replaced by its length (`[N characters omitted]`).
   A few other info lines also carry text derived from user input: the iFinder
   search query (`server/services/integrations/iFinderService.js`, "Searching
   for query in profile") and the first 100 characters of a clarification
   question the model asks (`server/services/chat/chatSeams.js`,
   "Clarification requested"). Lines go to stdout and, with
   `logging.file.enabled`, to `logs/app.log`. Whatever collects stdout
   (container runtime, log shipper, SIEM) keeps them. `logging.level: "warn"`
   drops these info lines.
3. **External iAssistant / iFinder integration** — when configured, full
   conversations are sent to and stored by the external iFinder server. That
   is a deliberate third-party integration; the data belongs to that backend.

### 3. Usage events and rollups

Usage reporting (`server/services/usage/`, `server/services/UsageEventLog.js`,
`server/services/UsageAggregator.js`; see [Usage Reporting](usage-reporting.md))
records **metadata only** — never message content. Every model call appends
one JSON line to the file of its day, `contents/data/usage-events/YYYY-MM-DD.jsonl`:

```json
{
  "v": 2,
  "ts": "2026-11-04T10:14:22.123Z",
  "type": "llm_call",
  "surf": "chat",
  "st": "ok",
  "uid": "usr_3a9c…",
  "grp": ["sales"],
  "app": "translator",
  "model": "claude-haiku-4-5",
  "prov": "anthropic",
  "cid": "conv_81fe…",
  "rid": "req-5b1d…",
  "pt": 421,
  "ct": 96,
  "cr": 384,
  "src": "provider",
  "lat": 2310,
  "ttft": 640,
  "tc": 0
}
```

`pt`/`ct` are input and output tokens, `cr`/`cw`/`rt`/`ws` cache read/write
tokens, reasoning tokens and provider web searches (only when reported), `st`
the outcome, `err` a normalized error code (never an error message), `lat`/
`ttft` timings and `tc` tool calls. `grp` are the user's groups at the time of
the call, without the built-in `authenticated` and `anonymous`. Feedback
ratings are written as `type: "feedback"` records with the rating.

`uid` and `cid` depend on `features.usageTrackingMode`:

| Mode | `uid` | `cid` | Reversible? |
| --- | --- | --- | --- |
| `anonymous` | `usr_<sha256(userId + pepper)>` | `conv_<sha256(chatId + pepper)>` | No — pepper at `contents/.usage-pepper` |
| `pseudonymous` (default) | The conversation / run id | As is | Only by matching the chat id |
| `identified` | Real user id | As is | Yes |

Calls without a user (system work) have no `uid`.

Two more records count what agents did: `agent_run` (a run ended, with how it ended and the kind of
a failure) and `agent_rejection` (a person refused an approval). They hold the agent (`agt`) and
nothing about a person, a chat or a run. `agt` is a fingerprint, `agt_<sha256(agentId + pepper)>`,
except in `identified` mode. Reports name provided and shared agents only. The agents that people keep
for themselves, and deleted ones, are one figure without a name.

Daily and monthly rollups (`contents/data/usage-daily/YYYY-MM-DD.json`,
`contents/data/usage-monthly/YYYY-MM.json`) are aggregated counters. Their
per-user and per-group entries are keyed by the same `uid` and group names as
the records, so they are as identifying as the tracking mode makes the records.

### 4. Audit log

Mutating admin actions (auth, OAuth, user/app/model/group CRUD) are recorded
to `contents/data/audit-log/YYYY-MM-DD.jsonl` (`server/services/AuditLogService.js`):

```json
{
  "id": "…",
  "ts": "2026-06-18T10:14:22.123Z",
  "actor": { "id": "alice", "username": "alice", "groups": ["admin"], "authenticated": true },
  "action": "update",
  "resource": "app",
  "resourceId": "translator",
  "summary": "PUT /api/admin/apps/translator -> 200",
  "result": "success",
  "source": "admin",
  "requestId": "…",
  "ip": "203.0.113.42"
}
```

Inference, chat, sessions, magic-prompts, short-links, feedback, translations
and page reads are explicitly **excluded** from the audit log
(`server/middleware/auditLogger.js`). Email-shaped actor identifiers are
masked by default (`audit.includeEmail: false`).

There is one exception: a member of the [Governance group](governance.md) who reads another
person's chat or run leaves a `read` entry. It names the reader and the id of the chat or run, never its owner, title or text.
Before that, the member opens an access. Its entry (`chatAccess`) names the person and holds the reason the member wrote. See
[A read of another person's chat is recorded](run-ledger.md#a-read-of-another-persons-chat-is-recorded).

Sign-ins through an external identity provider (OIDC, LDAP, NTLM) add a
`details.groups` object: the group names the provider sent (capped at 200,
with `externalTotal` beyond that), the iHub groups each one maps to, and the
user's manually assigned groups. It is shown in the entry's detail view and
deleted with the audit log under its retention.

### 5. Structured logs

Winston writes structured JSON to **stdout** always. A per-request
`AsyncLocalStorage` scope automatically merges `userId`, `oauthClientId`, and
`ip` into every log line so logs are attributable without each call site
having to pass them through. Passwords, tokens and URL query params containing
keys are auto-redacted by `server/utils/logger.js`.

File logging is **off by default**. When enabled, logs rotate at 10 MB × 5
files at `logs/app.log`.

### 6. OpenTelemetry

Telemetry is **disabled by default**. When enabled, spans and metrics carry
structural data (app, model, provider, token counts, durations, error types)
and, on spans, these identifiers:

- **The user**, as set by `telemetry.spans.userIdMode`: by default
  `pseudonymised`, a keyed hash (`user.hash`, HMAC-SHA256 under a key derived
  from the installation's encryption key) that groups one user's spans without
  naming them; `off` records no user; `clear` exports the login (`user.id`) in
  clear text, which is a per-employee activity profile in the trace backend and
  usually needs a works agreement (BetrVG §87(1) Nr. 6) and a DPIA. Groups are
  never exported. Re-identifying a pseudonym needs the installation key and the
  user list, so treat the trace backend as pseudonymous personal data, not as
  anonymous.
- **The conversation id** (`gen_ai.conversation.id`), hashed with the same key
  unless the mode is `clear`.
- **With `autoInstrumentation`**, HTTP spans with method, route, path and
  status. Query strings, user info in URLs and the caller's IP address are
  removed before export, as are exception messages. On inbound spans the
  values the route names (a chat id, an app id) are replaced by the route's
  placeholders (`/chat/{chatId}`). Outbound calls a tool makes (a web search,
  a page read) keep only the host of their URL, because the path names what
  the user looked up; with prompt capture on, the full URL stays.
- **With `telemetry.logs.enabled`**, log lines are exported as log records.
  Only a short list of structured fields leaves the server, the user only as
  `user.hash`. The message text is exported, cut to 2000 characters, with
  e-mail addresses, phone numbers, IBANs, JWTs, bearer tokens and key-like
  secrets replaced by a marker such as `[REDACTED:email]` (best effort).

Metric labels never carry a user, group or id.

Prompt and completion text sit behind two opt-in flags:
`telemetry.events.includePrompts` and `telemetry.events.includeCompletions`,
both default `false`. When on, e-mail addresses, phone numbers, IBANs and
secrets are redacted on a best-effort basis (names and other free-text personal
data are not), each attribute is capped at 4096 characters, and turning it on
is written to the audit log. Keep them off in production.

## Privacy controls

All of the following live in `contents/config/platform.json`. The first three
are new in 5.4.0; the two `anonymizeIp` toggles can also be edited from the
admin UI at **Admin → Observability → Logging → PII & Privacy**.

### `audit.anonymizeIp` (new)

Controls how the client IP is stored on audit log entries.

| Value | Behaviour |
| --- | --- |
| `"off"` (default) | IP is stored verbatim (e.g. `203.0.113.42`) |
| `"mask"` | IP is masked: last octet for IPv4 (`203.0.113.0`), last 80 bits for IPv6 (`2001:db8:abcd::`) |
| `"drop"` | The `ip` property is omitted from the audit entry entirely |

### `logging.anonymizeIp` (new)

Same shape as `audit.anonymizeIp`, but applies to the IP merged into every
structured log line from the per-request context.

| Value | Behaviour |
| --- | --- |
| `false` (default) | IP merged verbatim |
| `true` or `"mask"` | IP masked (see above) |
| `"drop"` | `ip` field omitted entirely |

### The user on log lines (`telemetry.spans.userIdMode`)

The user merged into every structured log line from the per-request context
follows the setting that names the user on spans (**Admin → Telemetry → User
on spans**), whether telemetry is enabled or not:

| Value | Behaviour |
| --- | --- |
| `"pseudonymised"` (default) | `user.hash`: the keyed hash spans carry, so a log line can be correlated with a trace; no login |
| `"off"` | No user field |
| `"clear"` | `userId` with the login in clear text |

Log lines that name a user themselves (a background job, a sign-in, the
account an admin changed) follow the same setting: `user.hash` (or
`target.user.hash` and the like for a second person), nothing, or the clear
`userId` / `targetUserId`. Email addresses and login names are treated the same
way. The audit log keeps naming the actor as configured under `audit.*`. See
[Logging](logging.md#logging-a-user-yourself-userlogfields).

### `usageTracking.feedbackRetentionDays` (new)

Drop entries from `feedback.jsonl` older than this many days. Default is `-1`
(keep forever, matching pre-5.4.0 behaviour). Cleanup runs on the same hourly
schedule as the usage rollup job, so the next sweep after a retention change
honours it immediately.

| Value | Behaviour |
| --- | --- |
| `-1` (default) | Never delete feedback |
| `0` | Disable cleanup (treated as `-1` for safety) |
| Any positive integer | Drop feedback entries older than N days |

### Existing controls (recap)

| Setting | Default | Effect |
| --- | --- | --- |
| `features.usageTracking` | `true` | Disables all writes of usage call records (`usage-events/`) when `false`; usage-limit counters are still kept |
| `features.usageTrackingMode` | `pseudonymous` | `anonymous` SHA-256-hashes the user id and conversation id with a server-side pepper |
| `features.feedbackTracking` | `true` | Disables `feedback.jsonl` writes when `false` |
| `telemetry.enabled` | `false` | OpenTelemetry master switch |
| `telemetry.events.includePrompts` | `false` | Send prompt text to OTel |
| `telemetry.events.includeCompletions` | `false` | Send response text to OTel |
| `audit.includeEmail` | `false` | Mask email-shaped identifiers (`bob@example.com` → `bob`) |
| `audit.retentionDays` | `365` | Delete audit log files older than N days |
| `audit.cleanupEnabled` | `true` | Master switch for audit cleanup |
| `audit.verbosity` | `metadata` | `request`/`full` would append redacted request bodies |
| `usageTracking.eventRetentionDays` | `90` | Delete usage events older than N days |
| `usageTracking.dailyRetentionDays` | `365` | Delete daily rollups older than N days *(now wired in 5.4.0)* |
| `usageTracking.monthlyRetentionDays` | `-1` | Delete monthly rollups older than N days |
| `logging.level` | `info` | `warn` suppresses the `logInteraction()` query info lines and other info lines with user-derived text |
| `logging.file.enabled` | `false` | Keep logs ephemeral on stdout |
| `auth.sessionTimeoutMinutes` | `480` | JWT lifetime (= cookie lifetime) |
| `anonymousAuth.enabled` | `true` | Anonymous users avoid the user-fingerprint code path |

## Recommended privacy-first configuration

The configuration below is suitable for deployments operating under strict
GDPR-style requirements. It keeps operational observability intact while
minimising durable PII to: the local user store, anonymized audit metadata,
and anonymized usage counters.

```jsonc
{
  "features": {
    "usageTracking": true,
    "usageTrackingMode": "anonymous",
    "feedbackTracking": false
  },
  "telemetry": { "enabled": false },
  "logging": {
    "level": "warn",
    "format": "json",
    "file": { "enabled": false },
    "anonymizeIp": "mask"
  },
  "audit": {
    "retentionDays": 90,
    "cleanupEnabled": true,
    "includeEmail": false,
    "verbosity": "metadata",
    "anonymizeIp": "mask"
  },
  "usageTracking": {
    "eventRetentionDays": 30,
    "dailyRetentionDays": 90,
    "monthlyRetentionDays": 365,
    "feedbackRetentionDays": 90
  },
  "chats": { "temporaryRetentionHours": 1 },
  "auth": { "sessionTimeoutMinutes": 60 }
}
```

With this configuration:

- Chat content is kept on disk only as temporary chats for the
  `chats.temporaryRetentionHours` window (set it as low as `1`; the Chat History
  feature stays off), stdout `logger.info` calls below the `warn` threshold are
  skipped and feedback writes are disabled.
- IPs in audit entries and log lines are masked to /24 (IPv4) or /48 (IPv6).
- Audit entries roll off after 90 days.
- Usage events are anonymized at write time and roll off after 30 days; rollups
  retain at most one year of monthly counters.
- Sessions expire after 1 hour.

## Disabling capture entirely

If you cannot accept any durable identity-linked record:

1. Set `features.usageTracking: false`, `features.feedbackTracking: false`,
   `telemetry.enabled: false`, and `logging.file.enabled: false`.
2. Set `logging.anonymizeIp: "drop"` and `audit.anonymizeIp: "drop"`, and
   `telemetry.spans.userIdMode: "off"` to keep the user off log lines.
3. Use `auth.mode: "anonymous"` for fully-anonymous deployments, or short
   `sessionTimeoutMinutes` for authenticated ones.
4. Point iHub at a **local LLM provider** (LM Studio, vLLM, Jan.ai) so no
   prompts leave the host.
5. Set `audit.retentionDays` to the shortest period your compliance regime
   allows.

The audit log itself cannot be disabled — `mutating admin actions are always
recorded` by design — but the IP and email columns can both be anonymized.

## Data subject rights (GDPR Art. 15-22)

| Right | How to fulfil |
| --- | --- |
| **Access** (Art. 15) | Admin → Usage → Feedback (CSV export); audit log via Admin → Platform → Audit Log; user record at `contents/config/users.json`; the user's AI acknowledgements (version, text hash, time, language) in the storage provider's `ai-acknowledgements` namespace, one document per user; the caller can read their own via `GET /api/eu-ai-act/acknowledgements/me`; admins export them with `GET /api/admin/eu-ai-act/acknowledgements/_export` |
| **Rectification** (Art. 16) | Edit the user via Admin → Users; OIDC/LDAP/NTLM users are read-only mirrors of the IdP |
| **Erasure** (Art. 17) | Delete the user via Admin → Users, which also removes everything filed under the user (see [What deleting a user removes](#what-deleting-a-user-removes)): API keys, connections, stored integration credentials, pending approvals and questions, runs waiting to start, scheduled tasks, workflow runs, chats, run records, prompts, skills, projects, apps and short links; rewrite `feedback.jsonl` with `cleanupFeedback()` or shorten `feedbackRetentionDays`; audit entries are kept for the configured `retentionDays` and cannot be deleted before expiry (regulatory requirement) |
| **Portability** (Art. 20) | People [export the chats of their own](chat-export.md#let-people-export-their-own-chats) when **Admin → Governance** allows it; members of Governance export them for a person. Export usage records as CSV or JSON (`GET /api/admin/usage/export?range=…`); user data lives in plain JSON files for direct extraction |
| **Restrict / object** (Art. 18, 21) | Disable the user (`active: false` in `users.json`); set `usageTrackingMode: "anonymous"` |

## What deleting a user removes

Deleting a user under **Admin → Users** removes the user record at once, which ends every session
and API key of the user. Everything else filed under the user is removed right after, in the
background, store by store. First everything that could still act for the user (keys,
connections, sign-ins, running tasks, pending approvals and questions, running workflows, runs
waiting to start or to continue, scheduled tasks), then what the user made.

| Store | What goes | When it holds the user |
| --- | --- | --- |
| OAuth clients file | The user's personal API keys | Always |
| OAuth consent and refresh token files | Consents and refresh tokens of the user | Always |
| `contents/integrations/` | Stored integration and MCP credentials | Always |
| `integration-connections` | Which integrations the user connected | Always |
| `integration-oauth-flows` | Sign-ins to an integration the user started and did not finish | Up to 15 minutes |
| MCP connection pool (memory) | Open MCP connections with the user's token | While open |
| `a2a-tasks`, `a2a-contexts`, `mcp-tasks` | Tasks the A2A endpoint and the MCP gateway ran for the user (cancelled first), and their A2A conversations | Up to 7 days |
| `interactions` | The user's pending approvals and questions (cancelled first, which ends a run waiting on one), and settled ones | Until answered and swept |
| `workflow-state`, `workflow-active` | Workflow runs the user started (a running or paused one is cancelled first) | Until workflow retention |
| `workflow-definitions` | The definition each workflow run the user started executes on (steps, prompts, templates) | Until workflow retention, deleted with the run |
| `workflow-definition-revisions` | Each revision of the plan of a run that writes its own plan (steps, prompts, the id of the call that changed it) | Until workflow retention, deleted with the run |
| `run-jobs`, `run-claims`, `run-admission` | Runs of the user that wait to start or to continue (ids only: what to run, whom it runs as, its limits; never a message or a key), each claim of them, and the user's place in the run queue. A run that is still running is stopped first: it stops at its next step and writes nothing more | Until the user is deleted (ended runs are not removed yet) |
| `scheduled-tasks`, `scheduled-task-runs`, `scheduled-task-memory` | The user's scheduled tasks, their runs, notes and files | Always |
| `chats`, `chat-messages`, `chat-files`, `chat-evidence`, `chat-checkpoints`, `artifacts`, `chat-shares`, `chat-share-messages`, `agent-handoffs` | The user's chats with everything in them, the links that share them, and the copies of conversations they handed over to an agent | Until chat retention |
| `chat-run-claims` | Which run each chat of the user has (ids only: the chat, the run, the server process, the time; never a message). Deleted with each chat, and by owner for a chat that was never stored | Two per chat, until the chat is deleted |
| `chat-events` | The messages the user sent into a running answer of a stored chat, with the chat, the run, the sender's actor id and the time (sealed, never changed) | Pending ones are cancelled first when the user is deleted; deleted with each chat, and by owner for a chat that is gone |
| `chat-event-claims` | What became of each of those messages (read, sent as the next message, removed or dropped), with the run and the time; no message text | Deleted with each chat after its events, and by owner |
| `chat-exports`, `chat-export-files` | [Exports of chats](chat-export.md) the user started, with the ZIP files: encrypted when a member of Governance made them, without a password for the own chats. An export another member started can still hold the user's chats until its time is over | 24 hours after the export ended |
| `chat-share-recipients`, and `chat-shares` of other users | That a chat of someone else was shared with the user; the user is taken off that share (id, name, email, views), and a share that names nobody else any more ends | While shared |
| `runs` | The record of each run of the user (chat, workflow, task, API), with its journal | Until run retention |
| `integration-conversations`, `a2a-client-contexts` | Where a conversation with iFinder or a remote agent stands | 1 to 30 days |
| `user-notifications`, `notification-dedupe` | The user's notifications (what finished, failed or was shared with them): the kind, the linked chat, task, run or project, one short name as it was then (the task, chat, workflow, project or shared item, at most 200 characters, and for a share the sharer's name when the share shows it), and for a message from a task its text of at most 300 characters | 30 days, at most 200 per user; deleted with the user |
| `user-notification-state` | Which notifications and announcements the user read, removed or hid, and the tasks, chats or projects they muted | Deleted with the user |
| `announcements` | Announcements an admin wrote: text, link, level, groups and times; no author (the audit log records who changed one) and no reader (admins see counts from 5 people up, never who) | 30 days after the end |
| `translations`, `translation-files` | The user's translated files: the original, its texts with their translations, and the result | 7 days after the last change (`documentTranslation.retentionHours`) |
| `website-corpora`, `website-corpus-domains` | The user's Website Corpus crawls, and their requests for websites | 14 days; requests until decided |
| `provenance-records` | Who produced an output, when `provenance.recordUser` names a user (the id, or its hash): taken off the user's records; the record itself stays and names nobody | Until `provenance.retentionDays` |
| `run-evidence` | Evidence of the user's runs without a chat | Until retention |
| `user-prompts`, `user-prompt-versions`, `user-prompt-shares`, `prompt-preferences` | The user's prompts with their versions, favorites and recents; the user is taken off prompts others shared with them | Always |
| `ai-acknowledgements` | The user's AI-use acknowledgements | Always |
| `user-activity` | The last day the user was active | Always |
| `integration-preferences` | What the user's new chats start with | Always |
| `user-projects`, `user-project-shares`, `project-chats`, `project-files` | Projects the user owns, with their files; the user is taken off projects of others, and their chats are no longer listed there | Always |
| `user-apps`, `user-app-shares`, `user-app-revisions` | Personal apps the user owns, with their stored versions; the user is taken off apps of others | Always |
| `user-skills`, `user-skill-versions`, `user-skill-shares` | The user's skills with their versions; the user is taken off skills others shared with them | Always |
| `user-workflows`, `user-workflow-versions`, `user-workflow-shares` | Personal workflows the user owns, with their versions; the user is taken off workflows others shared with them. A workflow they shared stays for 30 days without them, see below | Always |
| `user-agents`, `agent-versions`, `agent-chats`, `agent-chats-by-person`, `agent-memory`, `agent-chat-text` | The agents the user created: name, goal, instructions, tools, every version of them, the list of their chats (titles, results, open items, also kept per chat owner), the text of their newest messages for the search of earlier chats, and their memory. The chats themselves go with the user's chats. An agent they shared stays for 30 days without them, see below. Provided agents stay; the user's name and id as publisher or editor are removed from them and their versions | Always |
| `agent-directory` | The name, owner and tools of the agents the user created, for the list of all agents under **Admin → Agents** | Always |
| `agent-health` | Which problems the agents the user created have: ids of runs and scheduled tasks, codes and times, no person | Always |
| `agent-change-people` | Which person a random reference in the record of what agents changed stands for | Always |
| `agent-user-settings` | What the user set for themselves on agents an administrator provided: a model and whether skills are on | Always |
| `workflow-triggers` | The state of the schedules and webhooks the user owns: of their personal workflows, and of workflow files where they set a trigger. In the workflow file, that trigger's owner snapshot (name, e-mail, groups) is replaced by the time of the deletion, and the trigger starts nothing until an admin saves it again | Always |
| `integration-requests` | The user's requests for catalog integrations | Always |
| `contents/data/quota-usage.json` | The user's usage-limit counters, with their name and groups | Up to 400 days |
| Short links | Short links the user created | Always |

What stays:

- **Audit log and usage analytics**: the record of what happened, under their own retention. A
  user who exists again under the same id starts with empty usage-limit counters.
- **Provenance records**: filed under the hash of an output, not under a user, and kept until
  `provenance.retentionDays` ends, without the deleted user's name
  ([Provenance Records](provenance.md#who-a-record-names)).
- **Workflows the user shared**: kept without an owner for 30 days, so that the people they were
  shared with can copy them. They do not run. Name, description and steps stay; people can have
  written personal data into them. The user's name and id and the older versions are removed.
- **Agents the user shared**: kept without an owner, paused, for 30 days, or longer when an admin
  gives them to somebody. Name, description, goal, instructions and settings stay; people can have
  written personal data into them. Everything else of the user is removed: their name and id, their
  memory, lessons, projects, personal skills, older versions and consent
  ([When an owner leaves](agents.md#when-an-owner-leaves)).
- **What agents changed**: the entries stay until `agents.changeRetentionDays` ends. The link from their
  random reference to the user is deleted, so they name nobody
  ([See what an agent changed](agents.md#see-what-an-agent-changed)).
- **Decisions of admins**: an approved or refused website stays; the deleted user is taken off its
  requesters. A hidden catalog integration names the admin who hid it.
- **Shares by other users**: a chat someone shared with the deleted user stays with its owner, no
  longer names the deleted user, and is no longer listed for them.
- **When the user was deleted** (`deleted-principals`): the user's id and the time of the deletion,
  so that a run queued for the user before the deletion never starts, also one that another server
  process submitted while the cleanup ran. A user who comes back under the same id (someone who
  signs in again through the identity provider) works again: only runs created before the deletion
  are refused. A later deletion of the same id moves the time forward.
- **Slots of the run pools** (`run-pools`): which runs hold a slot of a pool, as run ids, claim
  numbers and the model only, filed under nobody. It names no user, so the cleanup does not touch
  it; a slot of a removed run is freed by the next sweep of the run executor (about 30 seconds).
- **Boot records** (`contents/data/run-boots/`, files beside the store): one per server start, with
  the process id, the host name, the identity of the process namespace and times. They name no
  user; the newest 20 are kept.

A step that fails does not stop the others. The steps still to do are kept in the `user-cleanups`
store and run again when the server starts next, also when the server stopped during a cleanup (the
start waits until the lock of the interrupted cleanup has run out, about 30 seconds). A workflow
that runs on another server process when the user is deleted is stopped there first; its records
are removed once it has stopped, or at the next start. An A2A or MCP task that runs on another
server process is cancelled there, and does not store its result once it ends. Each step can run more than once without
harm. The outcome is in the audit log as a `cleanup` entry for the user (resource `user`): the
first run by the admin who deleted the user, a run at a later start by `system`. It is also in
the server log. A user who exists again under the same id when the server starts (someone who
signed in again through the identity provider) is not cleaned up again: the steps would remove
what that user made since. The audit log then names the steps that were left.

## Third-party data flow

| Destination | When | What is sent |
| --- | --- | --- |
| Configured LLM provider | Every chat | Prompt, message history (when `sendChatHistory: true`), provider-specific request parameters |
| OpenTelemetry collector | Only when `telemetry.enabled: true` | Spans, metrics, and (only when explicitly opted in) prompt/completion events |
| External iFinder / iAssistant | Only when configured | Full conversation, feedback echo |
| Cloud storage providers (Jira, OIDC, Office 365, etc.) | Only when admin configures them | Per-integration; tokens encrypted at rest |
| Analytics SDKs (Segment, Mixpanel, GA, Sentry, …) | **Never** | — |

For zero-egress deployments, use a local LLM provider — see
`docs/local-llm-providers.md`.

## Key files for code review

| File | Purpose |
| --- | --- |
| `server/utils/userManager.js` | Canonical user record |
| `server/utils/tokenService.js` | JWT payload + lifetime |
| `server/services/usage/usageRecorder.js` | Usage call records + tracking modes |
| `server/services/UsageEventLog.js` | Daily usage event files + retention |
| `server/services/UsageAggregator.js` | Daily/monthly rollups + cleanup |
| `server/feedbackStorage.js` | Feedback JSONL writes + cleanup |
| `server/services/AuditLogService.js` | Audit log entries + retention |
| `server/utils/logger.js` | Structured logging + request-context merge |
| `server/utils/ipAnonymizer.js` | Shared IP masking helper |
| `server/telemetry.js`, `server/telemetry/GenAIInstrumentation.js`, `server/telemetry/contentCapture.js` | OpenTelemetry emitters and content capture |
| `server/defaults/config/platform.json` | Default platform config (privacy switches) |
| `server/validators/platformConfigSchema.js` | Zod schema for the platform config |
| `server/migrations/V060__add_privacy_options.js` | Migration adding the new privacy toggles |
