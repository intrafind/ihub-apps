---
description: "The format of the API's error responses and the codes clients can branch on."
audience: developer
type: reference
---

# Error Responses

Every error response of the API is `application/problem+json` (RFC 9457) with the same members,
except the OAuth endpoints, bearer-token errors and the OpenAI-compatible `/v1/*` endpoints, which
keep the formats of their specifications.

```json
{
  "type": "urn:ihub:problem:NOT_FOUND",
  "title": "The requested resource was not found.",
  "status": 404,
  "detail": "Scheduled task t1 not found",
  "code": "NOT_FOUND",
  "details": { "taskId": "t1" }
}
```

| Member    | Always | Meaning                                                                                                                                                                  |
| --------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`    | yes    | `urn:ihub:problem:<code>`: a stable identifier of the problem type, not an address to fetch.                                                                              |
| `title`   | yes    | The English text of the code, the same for every occurrence.                                                                                                              |
| `status`  | yes    | The HTTP status again.                                                                                                                                                    |
| `detail`  | yes    | What went wrong in this occurrence, in English, for callers without i18n. A 4xx carries the message that was thrown. A 5xx carries it too when it is safe to show, else the `title`; the real message is always logged. Never parse it. |
| `code`    | yes    | A code from the registry in `shared/apiErrors.js`. The client picks its message with the i18n key `apiErrors.<code>` (`shared/i18n`). **Branch on this.**                  |
| `details` | no     | A plain object. Its members are the interpolation parameters of the client's message, or what the caller can act on (`retryAfterMs`, `currentVersion`, `linkedModels`). It never holds `code`. |
| `errors`  | no     | Validation only: `[{ pointer, code, message }]`, `pointer` being an RFC 6901 JSON Pointer to the offending member (`/schedule/cron`).                                       |
| `requestId` | no   | The id of the request, the same as the `X-Request-Id` response header and the `requestId` of the request's log lines and audit entries. Present whenever the error is answered inside a request. A user quotes it; an admin searches the logs for it. |

Validation failures use `400` with `code: "VALIDATION_FAILED"` and one entry in `errors` per problem.
A rate limit, and a `503` whose end is known, set the `Retry-After` header and
`details.retryAfterMs`.

Every response, a success included, carries the header `X-Request-Id`. The server mints the id for
each request; an `X-Request-Id` the client sends is not taken over.

The media type is
`application/problem+json`; a client that checks it must not compare for `application/json` only.

OAuth endpoints (`/api/oauth/*`, `/.well-known/*`) and bearer-token errors keep the RFC 6749 / 6750
shape, `{ "error", "error_description" }`. The OpenAI-compatible endpoints keep the OpenAI error
object. The codes of the voice WebSocket (`unknown-model`, `not-permitted`, …) are protocol codes and are
not in the registry; the read-aloud routes (`/api/voice/*`) use registry codes like every other route.

## Refusals of the run routes

`/api/runs/*` answers a caller who may not do what was asked with one of these. Who may do what
is in [Run Ledger](run-ledger.md#who-may-do-what-with-a-run).

| Status and code           | When                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `404 NOT_FOUND`           | No run with this id is recorded.                                                                                                                 |
| `403 FORBIDDEN`           | The run exists and the caller may not read, stop, delete or rate it, or may not answer its interaction. An admin gets it for a rating of another user's run, and for an answer unless the run belongs to no person. |
| `403 RUN_STEER_FORBIDDEN` | `POST /api/runs/{runId}/human-events` with `kind: "steer"`, or `DELETE /api/runs/{runId}/human-events/{id}`, from anyone but the owner of the run, an admin included. |
| `409 RUN_NOT_ACTIVE`      | A `steer` for a run that waits for an approval. The approval stays pending.                                                                      |
| `409 STEER_ALREADY_APPLIED` | `DELETE /api/runs/{runId}/human-events/{id}` of a message the answer already read, or sent as the next turn: it can no longer be removed.       |
| `503 SERVICE_UNAVAILABLE` | `DELETE /api/runs/{runId}/human-events/{id}` while the server process that runs the answer does not answer, or while the answer is ending and what becomes of the message is being decided. Ask again. |
| `429 RATE_LIMITED`        | More than 30 `steer` events of one caller in a minute. `Retry-After` says how long to wait.                                                      |

## Codes by area

Every route can return the generic codes of its status: `BAD_REQUEST` (400), `AUTH_REQUIRED` and
`TOKEN_EXPIRED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `PAYLOAD_TOO_LARGE`
(413), `RATE_LIMITED` (429, with `Retry-After`), `INTERNAL_ERROR` (500), `UPSTREAM_ERROR` (502),
`SERVICE_UNAVAILABLE` (503) and `TIMEOUT` (504). A request body that is too large or not valid JSON
gets the same shape. A failing model call returns the model's own code with its status
(`AUTH_FAILED`, `RATE_LIMITED`, `TIMEOUT`, …). The table lists the codes a route family adds.
Values a client can act on are in `details`; field problems are in `errors`.

| Routes | Codes they add (status) |
| --- | --- |
| Route guards (sign-in, admin, content admin, app and model access, feature gate) | `APP_ACCESS_DENIED`, `MODEL_ACCESS_DENIED` (403), `FEATURE_DISABLED` (403) |
| Sign-in: `/api/auth/*`, `/api/setup/*`, Teams exchange, reverse proxy sign-in | `TEAMS_SSO_TOKEN_REQUIRED`, `TEAMS_AUTH_NOT_ENABLED`, `TEAMS_ACCOUNT_DISABLED`, `TEAMS_INVALID_OR_EXPIRED_TOKEN`, `USER_VALIDATION_FAILED` (403). A refused or failed sign-in is 401, never 500; a locked account is `RATE_LIMITED` |
| Chat message and stream: `/api/apps/{appId}/chat/{chatId}`, `/api/models/{modelId}/chat/test` | `AI_ACKNOWLEDGEMENT_REQUIRED` (428), `GUEST_COOKIE_MISSING`, `CHAT_STORAGE_UNAVAILABLE`, `CLIENT_HISTORY_NOT_ALLOWED`, `UNKNOWN_MESSAGE`, `CHAT_OWNER_REQUIRED`, `APP_NOT_FOUND`, `INVALID_APP` |
| Chats and uploads: `/api/chats*`, files of chats and scheduled tasks | `CHAT_PERSISTENCE_UNAVAILABLE` (503), `CHAT_OWNER_REQUIRED`, `USER_PROJECTS_DISABLED`, `APP_PROJECTS_DISABLED` (403), `PROJECT_TEST_CHAT_NOT_KEEPABLE` (409), `ORIGINAL_DISCARDED` (410), `QUOTA_FILE_BYTES`, `QUOTA_CHAT_FILES`, `QUOTA_CHAT_BYTES`, `QUOTA_API_FILES`, `QUOTA_API_BYTES`, `QUOTA_USER_BYTES` (413), `QUOTA_SERVER_BYTES` (507), `BINARY_UPLOAD_NOT_ALLOWED`, `UNSUPPORTED_TYPE`, `SCAN_REJECTED`, `NO_TEXT`, `EXTRACTION_FAILED` (400), `SOURCE_FORBIDDEN` (403), `SOURCE_GONE` (404), `SOURCE_UNAVAILABLE`, `SOURCE_INVALID` (400), `SOURCE_FAILED` (502), `INVALID_CURSOR` (400) |
| Chat sharing: `/api/chats/{chatId}/shares`, `/api/shares/*`, `/api/users/lookup` | `CHAT_SHARING_UNAVAILABLE`, `SHARE_MODE_DISABLED`, `CHAT_TEMPORARY`, `ORIGINAL_DISCARDED`. A ZIP of artifacts that is too big is `PAYLOAD_TOO_LARGE` with `details.reason` (`too-many-files`, `too-large`) |
| Runs: `/api/runs*` | `JOURNAL_NOT_KEPT` (404), `EXPIRED`, `RUN_DELETED` (410), `CANCELLED`, `NOT_PENDING`, `ANSWER_IN_PROGRESS`, `ANSWER_IN_CHAT` (409), `APPROVER_REQUIRED`, `UNAUTHORIZED_APPROVER` (403), `INVALID_DECISION`, `INVALID_INPUT`, `INVALID_OPTION`, `REASON_REQUIRED`, `SKIP_NOT_ALLOWED` (400); see [Refusals of the run routes](#refusals-of-the-run-routes) |
| Workflows: `/api/workflows*`, `/api/admin/workflows*`, webhook triggers | `EXECUTION_ACTIVE` (409, deleting a running execution), `EXECUTION_NOT_FINISHED` (409), `WORKFLOW_FORMAT_UNSUPPORTED` (400, saving or installing a workflow file in a format this server cannot run: an unknown `schemaVersion` or step kind, or steps mixed with nodes), `WORKFLOW_DEFINITION_MISSING` (409, `GET /api/runs/{runId}/plan` of a version 2 run whose stored definition is gone), `CHAT_STORAGE_UNAVAILABLE` (503); a webhook call can return `WEBHOOK_SIGNATURE_INVALID` (401), `WEBHOOK_REPLAYED` (409, `details.executionId`), `RUN_IN_PROGRESS` and `WORKFLOW_TRIGGER_PAUSED` (409), see [Start a workflow from another system](workflow-webhooks.md#when-a-call-starts-no-run) |
| Agent runs: `/api/agents/profiles/{id}/runs`, `/api/agents/runs*` | `CONCURRENCY_LIMIT` (409, `details.runningRuns`) |
| Agent profiles and inboxes: `/api/admin/agents/*` | `VERSION_CONFLICT` (409, `details.currentVersion`) |
| Scheduled tasks: `/api/schedules/*`, `/api/admin/schedules/*` | `TASK_DISABLED`, `RUN_IN_PROGRESS`, `VERSION_CONFLICT`, `INVALID_TASK` |
| Projects: `/api/projects*`, `/api/admin/projects*` | `PROJECT_NOT_FOUND`, `PROJECT_EXISTS`, `QUOTA_FILES`, `ITEM_NOT_READY`, `KIND_DISABLED`, `IFINDER_REJECTED` and the other codes of the project service; extras such as `limit`, `used` and `required` are in `details` |
| Personal prompts: `/api/prompts*` | `USER_PROMPTS_DISABLED`, `USER_PROMPTS_UNAVAILABLE`, `PROMPT_LIMIT_REACHED`, `SHARE_TARGET_NOT_ALLOWED`, `REVISION_CONFLICT` |
| Personal skills: `/api/user-skills*` | `USER_SKILLS_DISABLED`, `SKILL_LIMIT_REACHED`, `SKILL_TOO_LARGE`, `MARKETPLACE_SKILL_NOT_FOUND`, `REVISION_CONFLICT` |
| Skill administration: `/api/admin/skills*`, `/api/admin/user-skills*` | `SKILL_NAME_TAKEN`, `SKILL_NAME_RESERVED` (409) |
| Integrations for users: `/api/integrations*` | `INTEGRATION_AUTH_REQUIRED` (409, `details.integration`, `details.connectUrl`), `INTEGRATION_CONNECT_FAILED` (`details.reason`), `JSON_REQUIRED` (415), `INVALID_RETURN_URL`, `INTERACTIVE_SESSION_REQUIRED`, `INTEGRATION_NOT_FOUND`, `PREFERENCES_UNAVAILABLE`, `STORAGE_PROVIDER_REQUIRED` (400), `STORAGE_PROVIDER_NOT_FOUND` (404), `INTEGRATION_NOT_GRANTED` (403) |
| Integration administration: `/api/admin/integrations*` | `INVALID_VALUES`, `DUPLICATE_ID`, `MIGRATION_LOCKED`, `BACKUP_REQUIRED`, `CONFIRMATION_REQUIRED`, `ALWAYS_INSTALLED`, `MIGRATION_FAILED` (422), builder and requests: `INVALID_DRAFT`, `DUPLICATE_DEFINITION`, `REQUEST_EXISTS`, `REQUEST_NOT_FOUND`, `INTEGRATION_NOT_FOUND` |
| MCP apps: `/api/mcp-apps*` | `INTEGRATION_AUTH_REQUIRED` (409), `MCP_AUTH_REFRESH_FAILED` (503), `APPROVAL_REQUIRED_NO_USER` (403), `APPROVAL_ALREADY_ANSWERED` (409) |
| Marketplace: `/api/admin/marketplace*` | `CONTENT_VALIDATION_FAILED` (422), `LOCAL_CONTENT_EXISTS`, `VERSION_NOT_LISTED`, `INCOMPATIBLE_IHUB_VERSION`, `UNSUPPORTED_DEFINITION_SCHEMA`, `INTEGRATION_IN_USE`, `MIGRATION_LOCKED`, `CODE_NOT_TRUSTED` (403), `CODE_INTEGRITY_REQUIRED`, `INTEGRITY_MISMATCH` (422) |
| Models: `/api/admin/models*` | `DISCOVERY_FAILED` (`details.messageKey`, `details.remediation`, `details.upstreamStatus`), text-to-speech voices: `NOT_TTS_MODEL`, `VOICES_UNSUPPORTED`, `INVALID_AUDIO`, `NO_AUDIO`; a failed model test returns the model's code with `details.remediation` and `details.messageKey` |
| Providers: `/api/admin/providers*` | `PROVIDER_IN_USE` (409, `details.linkedModels`) |
| Read aloud: `/api/voice/speech`, `/api/voice/azure/token` | `INVALID_TEXT`, `TEXT_TOO_LONG`, `INVALID_MODEL`, `INVALID_LANGUAGE`, `INVALID_VOICE`, `NO_SPEAKABLE_TEXT`, `NO_AUDIO`, `TTS_NOT_CONFIGURED`, `MODEL_NOT_FOUND`, `MODEL_DISABLED`, `MODEL_ACCESS_DENIED` |
| Backup: `/api/admin/backup/*` | `IMPORT_IN_PROGRESS` (409), `IMPORT_FAILED` (500, `details.hint`, `details.reason`), `FORBIDDEN` (403, an export with chats by someone who is not in the Governance group) |
| Exports of chats: `/api/admin/governance/exports*` | `CHAT_EXPORT_NOT_FOUND` (404), `CHAT_EXPORT_RUNNING` (409), `CHAT_EXPORT_NOT_YOURS` (403) |
| Exports of the own chats: `/api/chat-exports*` | `CHAT_EXPORT_NOT_FOUND` (404), `CHAT_EXPORT_RUNNING` (409), `CHAT_EXPORT_NOT_ALLOWED` (403, switched off on **Admin → Governance**) |
| Accesses to chats: `/api/admin/governance/accesses*` | `GOVERNANCE_ACCESS_NOT_FOUND` (404), `GOVERNANCE_ACCESS_NOT_YOURS` (403); the evidence routes under `/api/admin/chats*` and `/api/admin/runs*`: `GOVERNANCE_ACCESS_REQUIRED` (403) |
| In-place update: `/api/admin/update*` | `DISK_SPACE`, `CONFIG_SNAPSHOT_FAILED` (507), `UPDATE_PENDING`, `CONFIRM_DOWNGRADE`, `CONFIRM_UNSIGNED`, `STAGED_CHANGED` (409), `UNSIGNED_NOT_ALLOWED` (403), `ARCHIVE_REJECTED` (422, `details.summary`) |
| Users, groups and platform settings: `/api/admin/auth/users*`, `/api/admin/groups*`, `/api/admin/configs/platform` | `AUTH_LOCKOUT`, `SELF_LOCKOUT`, `LAST_ADMIN`, `GROUP_IN_USE` (409, `details.dependants`), `ADMIN_CHECK_FAILED` (503) |
| Copilot agent administration | `COPILOT_AGENT_DISABLED`, `COPILOT_REFERENCE_ID_MISSING`, `COPILOT_PUBLIC_HTTPS_REQUIRED` |
| Short links: `/api/shortlinks*` | `SHORT_LINK_HOST_NOT_ALLOWED`; the redirect `/s/{code}` returns plain text |

## For developers

Throw, do not answer. A route handler needs no `try`/`catch` for errors: Express 5 hands a thrown error or a rejected promise to the
global error middleware (`server/middleware/errorHandler.js`), which maps it with `server/utils/errorResponse.js`:

| Thrown                                                      | Status and code                                                                                          |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ServiceError(code, message, { status?, details? })`        | the given status, else the code's default; `details.issues` (a list of `{ path, code?, message }`) becomes `errors` |
| `StorageError` and subclasses                               | `storageHttpStatus()`; the storage code (`ETAG_MISMATCH`, ...) or `STORAGE_ERROR`                        |
| `LLMError`                                                  | by its code (`RATE_LIMITED` 429, `TIMEOUT` 504, `AUTH_FAILED` 502, ...); the provider's text is not sent |
| `ZodError`                                                  | 400 `VALIDATION_FAILED` with `errors`                                                                    |
| Errors of Express middleware (body too large, bad JSON, ...) | their status, with the generic code of that status                                                       |
| anything else                                               | 500 `INTERNAL_ERROR`                                                                                     |

A new code goes into `shared/apiErrors.js` and into `apiErrors` of both `shared/i18n/en.json` and `de.json`; a test fails otherwise.
A code the registry does not know (a protocol code of another subsystem) still answers, with the `title` of its status.

Where throwing is not possible, because a surrounding `try` would catch the error and answer a second time, write the
same response in place with `sendErrorResponse(res, status, message, { code?, details? })` from `server/utils/responseHelpers.js`.
`sendInternalError` is the shorthand of it for a plain 500. A list of problems passed as `details` becomes `errors`; the code is `options.code`, never `details.code`. It never writes `{ error }` itself: it
goes through the same mapper, so the body is identical.

### What a 5xx message may contain

A 5xx message is shown only if it is short (up to 200 characters), one line, and holds none of: a file path or file name, a URL, an IP address or host:port, a stack frame, an errno code (`ECONNREFUSED`), a credential word (`password`, `token`, `secret`, `api key`, `session`, ...), a long token-like string or SQL. Messages of runtime bugs (`TypeError` and kin), system errors and model providers are never shown. When a message is held back `detail` is the `title` (the fixed text of the code), and the log still tells an operator what happened. Write messages of `ServiceError`s with that in mind: say what failed, not where or with what.
