// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The registry of API error codes.
 *
 * Every error response of the server carries one of these in `code`; the client
 * turns it into a message with the i18n key `apiErrors.<CODE>` and the response's
 * `details` as interpolation parameters, so no localized text travels over the
 * wire. The server keeps an English fallback in `error` for other callers.
 *
 * The value is the HTTP status a code answers with when the thrower names none.
 * Generic codes come first; a specific code is added where the client shows a
 * specific message for it today.
 *
 * @module shared/apiErrors
 */

/** Generic codes: what went wrong, not where. */
export const GENERIC_ERROR_CODES = Object.freeze({
  INTERNAL_ERROR: 500,
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  REQUEST_TIMEOUT: 408,
  CONFLICT: 409,
  /** An `If-Match` that does not name the stored revision (optimistic lock on admin config writes). */
  PRECONDITION_FAILED: 412,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  NOT_IMPLEMENTED: 501,
  UPSTREAM_ERROR: 502,
  SERVICE_UNAVAILABLE: 503,
  TIMEOUT: 504
});

/** The failure codes of the storage layer (`server/storage/errors.js`). */
export const STORAGE_ERROR_CODES = Object.freeze({
  ETAG_MISMATCH: 409,
  LOCK_TIMEOUT: 503,
  INVALID_KEY: 400,
  INVALID_CURSOR: 400,
  INVALID_SEQ: 400,
  INVALID_DATA: 400,
  INVALID_ETAG: 400,
  INVALID_LOCK_OPTIONS: 400,
  NOT_SUPPORTED: 501,
  STORAGE_SHUT_DOWN: 503,
  STORAGE_UNAVAILABLE: 503,
  UNKNOWN_PROVIDER: 500,
  UNKNOWN_NAMESPACE: 400,
  CORRUPT_DOCUMENT: 500,
  CORRUPT_BLOB: 500,
  KEY_UNAVAILABLE: 503,
  BLOB_TOO_LARGE: 413,
  INVALID_STORAGE_CONFIG: 500,
  STORAGE_ERROR: 500
});

/**
 * The failure codes of a model call (`LLM_ERROR_CODES`). `RATE_LIMITED` and
 * `TIMEOUT` are the generic codes of the same name.
 */
export const LLM_API_ERROR_CODES = Object.freeze({
  CONTEXT_WINDOW_EXCEEDED: 400,
  CONTENT_POLICY: 422,
  EMPTY_RESPONSE: 502,
  NETWORK: 502,
  PROVIDER_ERROR: 502,
  AUTH_FAILED: 502,
  MODEL_NOT_FOUND: 404,
  INVALID_REQUEST: 400,
  ABORTED: 499,
  QUOTA_EXCEEDED: 429,
  /** A content guardrail refused the message or withheld the answer (#4432). */
  GUARDRAIL_BLOCKED: 403,
  /** A content guardrail warns; the person confirms, edits or sends the message masked. */
  GUARDRAIL_WARNING: 428
});

/** Codes of the content guardrails (#4432) that are not model call failures. */
export const GUARDRAIL_ERROR_CODES = Object.freeze({
  /** A confirmation of a guardrail warning that is expired, forged or for other content. */
  GUARDRAIL_CONFIRMATION_INVALID: 400,
  /** "Send anyway" without the reason the guardrail asks for. */
  GUARDRAIL_REASON_REQUIRED: 400,
  /** The model is not an entity model whose files the catalogue has. */
  ENTITY_MODEL_NOT_INSTALLABLE: 400,
  /** The files of the entity model are there already. */
  ENTITY_MODEL_EXISTS: 409,
  /** The entity model is being installed now. */
  ENTITY_MODEL_INSTALLING: 409,
  /** Guardrails read with the entity model; `details.guardrailIds` names them. */
  ENTITY_MODEL_IN_USE: 409
});

/** Codes of guardrail evaluation (#4433). */
export const GUARDRAIL_EVAL_ERROR_CODES = Object.freeze({
  /** No evaluation set with this id. */
  GUARDRAIL_EVAL_SET_NOT_FOUND: 404,
  /** No evaluation run with this id. */
  GUARDRAIL_EVAL_RUN_NOT_FOUND: 404,
  /** A detector type that cannot be evaluated, or a guardrail that does not exist. */
  GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE: 400,
  /** Cancel or delete of a run in a state that does not allow it. */
  GUARDRAIL_EVAL_RUN_STATE: 409,
  /** Five runs are already waiting. */
  GUARDRAIL_EVAL_QUEUE_FULL: 429,
  /** A set file or the editor's entries have problems; `details.errors` says where, never what. */
  GUARDRAIL_EVAL_SET_INVALID: 400,
  /** A set over 5 MB, 2,000 texts or 20,000 characters per text. */
  GUARDRAIL_EVAL_SET_TOO_LARGE: 413,
  /** A change or delete of a shipped set. */
  GUARDRAIL_EVAL_SET_READ_ONLY: 409,
  /** More than 50 own sets. */
  GUARDRAIL_EVAL_SET_LIMIT: 409,
  /** The set was changed since it was read (`If-Match`). */
  GUARDRAIL_EVAL_SET_CHANGED: 412,
  /** A set an evaluation is waiting for or measuring now cannot be changed or deleted. */
  GUARDRAIL_EVAL_SET_IN_USE: 409,
  /** A change of an own set without `If-Match`. */
  GUARDRAIL_EVAL_SET_IF_MATCH_REQUIRED: 428
});

/** Codes of the redaction app (#4436). */
export const REDACTION_ERROR_CODES = Object.freeze({
  /** A file type the app does not take (not plain text yet; PDF and Word follow). */
  REDACTION_UNSUPPORTED_FILE: 415,
  /** The file is larger than the app's `maxFileSizeMB`. */
  REDACTION_FILE_TOO_LARGE: 413,
  /** The file has more pages (or lines, for text) than the app takes. */
  REDACTION_TOO_MANY_PAGES: 413,
  /** A password-protected file. */
  REDACTION_ENCRYPTED_FILE: 400,
  /** An unknown or expired job, or one of another person: never told apart. */
  REDACTION_JOB_NOT_FOUND: 404,
  /** The job is not in the state the request needs (a review while it is being applied). */
  REDACTION_JOB_NOT_READY: 409,
  /** An engine the app names cannot run now (its model is not installed or switched off). */
  REDACTION_ENGINE_UNAVAILABLE: 503,
  /** The check of the result found a redacted value still in it; the result was deleted. */
  REDACTION_VERIFY_FAILED: 500,
  REDACTION_RESULT_TOO_LARGE: 413,
  /** The person has a job running already. */
  REDACTION_LIMIT_REACHED: 429
});

/** Codes of automatic model routing ("Automatisch", #2900). */
export const ROUTING_ERROR_CODES = Object.freeze({
  /** The router was asked for, but routing is not in route mode for the app (or a model took its id). */
  ROUTING_UNAVAILABLE: 409,
  /** No model the person may use is cleared for how sensitive the chat is. Nothing was sent. */
  ROUTING_NO_ELIGIBLE_MODEL: 409,
  /**
   * Enforce mode: the model picked by hand is not cleared for the chat. `details` names the
   * ways out (cleared models, override, dismiss, confirm, masking). Nothing was sent.
   */
  ROUTING_MODEL_NOT_CLEARED: 409,
  /** An accepted failover offer whose model may no longer take over. Nothing was sent. */
  FAILOVER_OFFER_UNAVAILABLE: 409,
  /**
   * Enforce mode: the message was not sent; an admin was asked to approve the model for the
   * chat instead (`details.review`). The person sends again once it is approved.
   */
  ROUTING_REVIEW_REQUESTED: 409,
  /** An approval request of model routing that does not exist or is not the caller's. */
  REVIEW_NOT_FOUND: 404,
  /** The chat already has an open approval request. */
  REVIEW_EXISTS: 409,
  /** The approval request was decided or withdrawn already. */
  REVIEW_CLOSED: 409,
  /** The approval request changed meanwhile. */
  REVIEW_CONFLICT: 409,
  /** Admins do not decide their own approval requests. */
  REVIEW_OWN_REQUEST: 403,
  /** Approval requests are switched off, or the person cannot file one for this message. */
  REVIEW_UNAVAILABLE: 409,
  /** A file of an approval request is released only once its download is in the audit log. */
  REVIEW_AUDIT_UNAVAILABLE: 503
});

/**
 * Codes of one feature that the client already tells apart today (a specific
 * message, or a branch on the code). Everything else uses a generic code.
 */
export const FEATURE_ERROR_CODES = Object.freeze({
  CHAT_SHARING_UNAVAILABLE: 503,
  ARTIFACT_SHARING_DISABLED: 403,
  SHARE_MODE_DISABLED: 403,
  EMBED_DISABLED: 403,
  CHAT_TEMPORARY: 409,
  FILES_NOT_SHARED: 403,
  ORIGINAL_NOT_SHARED: 403,
  ORIGINAL_DISCARDED: 410,
  // Short links: an absolute target whose host is not in `shortLinks.allowedHosts`.
  SHORT_LINK_HOST_NOT_ALLOWED: 400
});

/** Codes of the scheduled-task routes and tools (`server/services/scheduler/tasks`). */
export const SCHEDULED_TASK_ERROR_CODES = Object.freeze({
  SCHEDULED_TASKS_UNAVAILABLE: 503,
  INTERACTIVE_USER_REQUIRED: 403,
  PERMISSION_DENIED: 403,
  TASK_NOT_FOUND: 404,
  RUN_NOT_FOUND: 404,
  TASK_LIMIT_REACHED: 409,
  TASK_DISABLED: 409,
  /** The agent a scheduled task runs is gone, or its owner may no longer use it. */
  TASK_AGENT_NOT_AVAILABLE: 409,
  /** An administrator set the task up; only an administrator changes what it does. */
  TASK_MANAGED: 403,
  ASSIGNMENT_NOT_FOUND: 404,
  RUN_IN_PROGRESS: 409,
  /** The principal has as many runs queued and running as `platform.runs.maxQueuedPerUser` allows. */
  RUN_QUEUE_FULL: 429,
  RUN_NOT_ACTIVE: 409,
  NO_PENDING_APPROVAL: 409,
  APPROVAL_FAILED: 409,
  PROPOSAL_ALREADY_SAVED: 409,
  VERSION_CONFLICT: 409,
  MEMORY_TOO_LONG: 400,
  MEMORY_UNAVAILABLE: 503,
  INVALID_TASK: 400,
  INVALID_BODY: 400,
  INVALID_RUNS: 400,
  INVALID_DECISION: 400,
  INVALID_STATUS: 400,
  UPLOADS_DISABLED: 503,
  /** The task is paused: a webhook call starts no run of it. */
  TASK_PAUSED: 409,
  /** No webhook with this id on this task. */
  WEBHOOK_NOT_FOUND: 404,
  /**
   * A webhook call without valid `X-iHub-Timestamp`, `X-iHub-Nonce` and `X-iHub-Signature`
   * headers, dated outside the window, or with a signature that does not match.
   */
  WEBHOOK_SIGNATURE_INVALID: 401,
  /** The same webhook call (its nonce) was already taken. */
  WEBHOOK_REPLAYED: 409,
  /** The task already has a webhook; replace its secret or remove it. */
  WEBHOOK_EXISTS: 409,
  /** A webhook starts only a task that runs as a provided agent with its own identity. */
  TRIGGER_NEEDS_OWN_IDENTITY: 400
});

/** Codes of the personal prompt library (`server/routes/promptRoutes.js`). */
export const PROMPT_ERROR_CODES = Object.freeze({
  USER_PROMPTS_NOT_ALLOWED: 403,
  USER_PROMPTS_DISABLED: 403,
  USER_PROMPTS_UNAVAILABLE: 503,
  PROMPT_LIMIT_REACHED: 409,
  SHARE_TARGET_NOT_ALLOWED: 403,
  PROMPT_FORBIDDEN: 403,
  GLOBAL_PROMPT_READ_ONLY: 403,
  PROMPT_ACCESS_CHANGED: 403,
  REVISION_CONFLICT: 409
});

/** Codes of the personal skill library and its marketplace (`server/routes/userSkillRoutes.js`). */
export const USER_SKILL_ERROR_CODES = Object.freeze({
  USER_SKILLS_NOT_ALLOWED: 403,
  USER_SKILLS_DISABLED: 403,
  USER_SKILLS_UNAVAILABLE: 503,
  SKILL_LIMIT_REACHED: 409,
  SKILL_TOO_LARGE: 400,
  SKILL_FORBIDDEN: 403,
  GLOBAL_SKILL_READ_ONLY: 403,
  SKILL_ACCESS_CHANGED: 403,
  MARKETPLACE_SKILLS_DISABLED: 403,
  MARKETPLACE_SKILL_NOT_FOUND: 404,
  MARKETPLACE_SKILL_INVALID: 422,
  MARKETPLACE_FETCH_FAILED: 502,
  MARKETPLACE_SKILL_ERROR: 400,
  SKILL_NAME_TAKEN: 409,
  SKILL_NAME_RESERVED: 409
});

/** Codes of the integration administration (`InstalledIntegrationService`, migrations, action tests). */
export const INTEGRATION_ERROR_CODES = Object.freeze({
  INTEGRATION_ERROR: 400,
  ADOPT_INVALID: 422,
  ADOPT_NOT_APPLICABLE: 409,
  ALLOWED_GROUPS_REMOVED: 400,
  ALWAYS_INSTALLED: 400,
  BACKUP_INVALID: 422,
  BACKUP_NOT_FOUND: 404,
  BACKUP_REQUIRED: 400,
  DEFINITION_MISSING: 422,
  DUPLICATE_ID: 409,
  ID_CHANGE: 400,
  INCOMPATIBLE_DEFINITION: 422,
  INVALID_APPROVAL: 400,
  INVALID_PROJECT_SETTINGS: 400,
  INVALID_AUTH_MODE: 400,
  INVALID_CONFIG: 500,
  INVALID_ID: 400,
  INVALID_INSTANCE: 400,
  INVALID_INSTRUCTIONS: 400,
  INVALID_OVERRIDE: 400,
  INVALID_VALUES: 400,
  MIGRATION_CONFLICT: 409,
  MIGRATION_FAILED: 422,
  MIGRATION_LOCKED: 409,
  MIGRATION_LOCK_LOST: 409,
  MIGRATION_NOT_APPLICABLE: 409,
  MIGRATION_PENDING: 409,
  NEEDS_REVIEW: 409,
  RESTORE_NOT_APPLICABLE: 409,
  REVERT_DEFINITION_MISSING: 422,
  SINGLETON_ID: 400,
  UNKNOWN_ACTION: 400,
  UNKNOWN_DEFINITION: 404,
  UNSUPPORTED_AUTH_MODE: 400,
  UNSUPPORTED_PROTOCOL: 400,
  APPROVAL_REQUIRED_FIELD: 400,
  NOT_RUNNABLE: 409,
  ACTION_NOT_FOUND: 404,
  ACTION_UNAVAILABLE: 409,
  INVALID_CONNECTION: 400,
  CONFIRMATION_REQUIRED: 409,
  INVALID_ARGUMENTS: 400,
  INVALID_DRAFT: 400,
  NOT_CUSTOM: 400,
  DUPLICATE_DEFINITION: 409,
  INVALID_DEFINITION: 400,
  NOT_PUBLISHABLE: 409,
  UNSUPPORTED_AUTH_KIND: 400,
  NOT_BUILDABLE: 400,
  REQUEST_CONFLICT: 409,
  REQUEST_EXISTS: 409,
  REQUEST_NOT_FOUND: 404,
  REQUEST_CLOSED: 409,
  INVALID_NOTE: 400,
  NOTE_TOO_LONG: 400,
  INVALID_HIDE: 400,
  NOT_HIDDEN: 404,
  DEFINITION_NOT_FOUND: 404,
  INTERACTIVE_SESSION_REQUIRED: 403,
  JSON_REQUIRED: 415,
  INVALID_REASON: 400,
  REASON_TOO_LONG: 400,
  INTEGRATION_NOT_FOUND: 404,
  INTEGRATION_NOT_CONFIGURED: 404,
  INTEGRATION_NOT_GRANTED: 403,
  DOCUMENT_DETAILS_UNAVAILABLE: 404,
  /** Skills of an MCP server (`services/mcp/mcpSkills.js`). */
  SKILLS_NOT_SUPPORTED: 409,
  PROJECTS_NOT_SUPPORTED: 409,
  SERVER_SKILL_NOT_FOUND: 404,
  SKILL_NOT_APPROVABLE: 409,
  SKILL_UNREADABLE: 502,
  SKILL_LISTING_CHANGED: 409,
  INVALID_SKILL_APPROVAL: 400
});

/** Workflow executions (`server/routes/workflow/workflowRoutes.js`). */
export const WORKFLOW_ERROR_CODES = Object.freeze({
  EXECUTION_NOT_FINISHED: 409,
  EXECUTION_ACTIVE: 409,
  /** A workflow file in a format this server cannot run: an unknown version or step kind, or mixed. */
  WORKFLOW_FORMAT_UNSUPPORTED: 400,
  /** A version 2 run whose stored definition is gone: it cannot continue or show its plan. */
  WORKFLOW_DEFINITION_MISSING: 409,
  /** A change of the plan of a run that follows a fixed definition (a workflow, a fixed agent). */
  PLAN_LOCKED: 409,
  /**
   * A plan change over a limit of `platform.workflows.plan`
   * (`details`: `{ limit, value, max }`).
   */
  PLAN_LIMIT_REACHED: 409,
  /** A plan that is not a valid list of steps; one entry in `errors` per problem. */
  PLAN_INVALID: 400,
  /**
   * A plan change that would change or remove a step that has started
   * (`details.steps`: `[{ id, status, change }]`).
   */
  PLAN_STEP_IMMUTABLE: 409,
  /** A save that adds an old node type to a legacy workflow, or creates a legacy workflow. */
  WORKFLOW_LEGACY_NODE_ADD: 400
});

/** Configuration backup and import (`server/routes/admin/backup.js`). */
export const BACKUP_ERROR_CODES = Object.freeze({
  IMPORT_IN_PROGRESS: 409,
  IMPORT_FAILED: 500
});

/** Marketplace install, update and uninstall (`server/routes/admin/marketplace.js`). */
export const MARKETPLACE_ERROR_CODES = Object.freeze({
  CONTENT_VALIDATION_FAILED: 422,
  UNSUPPORTED_DEFINITION_SCHEMA: 422,
  INVALID_VERSION: 400,
  LOCAL_CONTENT_EXISTS: 409,
  INTEGRATION_IN_USE: 409,
  VERSION_NOT_LISTED: 409,
  VERSION_NOT_OFFERED: 409,
  NO_VERSION_OFFERED: 409,
  VERSION_NOT_NEWER: 409,
  VERSION_DESCRIPTOR_INVALID: 409,
  INCOMPATIBLE_IHUB_VERSION: 409,
  CODE_NOT_TRUSTED: 403,
  CODE_INTEGRITY_REQUIRED: 422,
  INTEGRITY_MISMATCH: 422
});

/** Model administration: discovery, text-to-speech voices (`server/routes/admin/models.js`). */
export const MODEL_ERROR_CODES = Object.freeze({
  DISCOVERY_FAILED: 502,
  NOT_TTS_MODEL: 400,
  VOICES_UNSUPPORTED: 501,
  INVALID_AUDIO: 400,
  UNSUPPORTED_TTS_PROVIDER: 400,
  NO_AUDIO: 502
});

/**
 * Answers to the interactions of a run (`server/routes/runs.js`, `InteractionService`).
 * `INVALID_DECISION` is shared with the scheduled tasks (`SCHEDULED_TASK_ERROR_CODES`).
 */
export const INTERACTION_ERROR_CODES = Object.freeze({
  ANSWER_IN_PROGRESS: 409,
  ANSWER_IN_CHAT: 409,
  APPROVER_REQUIRED: 403,
  UNAUTHORIZED_APPROVER: 403,
  CANCELLED: 409,
  EXPIRED: 410,
  RUN_DELETED: 410,
  INVALID_INPUT: 400,
  INVALID_OPTION: 400,
  NOT_PENDING: 409,
  REASON_REQUIRED: 400,
  SKIP_NOT_ALLOWED: 400
});

/** In-place updates (`server/routes/admin/update.js`, `updateService.js`). */
export const UPDATE_ERROR_CODES = Object.freeze({
  ARCHIVE_REJECTED: 422,
  DISK_SPACE: 507,
  UPDATE_PENDING: 409,
  CONFIRM_DOWNGRADE: 409,
  UNSIGNED_NOT_ALLOWED: 403,
  CONFIRM_UNSIGNED: 409,
  STAGED_CHANGED: 409,
  CONFIG_SNAPSHOT_FAILED: 507
});

/** Durable chats and their files (`server/routes/chats.js`, `server/services/chatFiles`). */
export const CHAT_ERROR_CODES = Object.freeze({
  CHAT_PERSISTENCE_UNAVAILABLE: 503,
  CHAT_OWNER_REQUIRED: 403,
  USER_PROJECTS_DISABLED: 403,
  APP_PROJECTS_DISABLED: 403,
  PROJECT_TEST_CHAT_NOT_KEEPABLE: 409,
  QUOTA_FILE_BYTES: 413,
  QUOTA_CHAT_FILES: 413,
  QUOTA_CHAT_BYTES: 413,
  QUOTA_API_FILES: 413,
  QUOTA_API_BYTES: 413,
  QUOTA_USER_BYTES: 413,
  QUOTA_SERVER_BYTES: 507,
  BINARY_UPLOAD_NOT_ALLOWED: 400,
  UNSUPPORTED_TYPE: 400,
  SCAN_REJECTED: 400,
  NO_TEXT: 400,
  EXTRACTION_FAILED: 400,
  EXTRACTION_TIMEOUT: 400,
  PAGE_NOT_ACCESSIBLE: 403,
  SOURCE_FORBIDDEN: 403,
  SOURCE_GONE: 404,
  SOURCE_UNAVAILABLE: 400,
  SOURCE_INVALID: 400,
  SOURCE_FAILED: 502,
  /** Text recognition (#3986): no usable OCR model is set. */
  OCR_UNAVAILABLE: 400,
  /** Text recognition: the OCR model refused the request or failed on every page. */
  OCR_FAILED: 502,
  /** Text recognition: the OCR model found no text. */
  OCR_NO_TEXT: 400,
  /** PDF preview: no PDF conversion service is set up, or it cannot run. */
  PDF_CONVERSION_UNAVAILABLE: 503,
  /** PDF preview: the service could not convert the file. */
  PDF_CONVERSION_FAILED: 502,
  /** No evidence record was kept for this answer or run (#3687). */
  EVIDENCE_NOT_RECORDED: 404,
  /** The journal of a finished run was deleted after its grace period; its evidence record remains. */
  JOURNAL_NOT_KEPT: 404,
  /**
   * A message for a running answer (`human-events`, `kind: 'steer'`) from a caller who is not the
   * owner of the run. An admin gets it too: only the owner speaks in the owner's voice.
   */
  RUN_STEER_FORBIDDEN: 403,
  /**
   * A queued message for a running answer (`DELETE /api/runs/{runId}/human-events/{id}`) that the
   * answer already read at a step, or sent as the next message: too late to remove.
   */
  STEER_ALREADY_APPLIED: 409,
  /**
   * Follow-ups (#3197): the user has as many follow-ups waiting as `platform.followUps.maxPendingPerUser`
   * allows, or the chain of follow-ups of a chat is as long as `maxChainLength` allows.
   */
  FOLLOWUP_LIMIT_REACHED: 429,
  /** Follow-ups: the time is further ahead than `platform.followUps.maxDelayDays`, or sooner than `minDelayMinutes`. */
  FOLLOWUP_TOO_FAR: 400,
  /** Follow-ups: the time could not be read, or it is in the past. */
  FOLLOWUP_TIME_INVALID: 400,
  /** Follow-ups: there is no waiting follow-up with this id in this chat. */
  FOLLOWUP_NOT_FOUND: 404,
  /** Follow-ups: the follow-up already started or was cancelled; it can no longer be cancelled. */
  FOLLOWUP_NOT_PENDING: 409,
  /**
   * An admin paused unattended runs (`POST /api/admin/runs/_pause-unattended`): a legacy workflow's
   * webhook starts nothing until they are resumed. Send it again later.
   */
  UNATTENDED_RUNS_PAUSED: 503
});

/** MCP App views (`server/routes/mcpAppRoutes.js`) and the approval of their tool calls. */
export const MCP_APP_ERROR_CODES = Object.freeze({
  MCP_AUTH_REFRESH_FAILED: 503,
  APPROVAL_REQUIRED_NO_USER: 403,
  APPROVAL_ALREADY_ANSWERED: 409,
  /** An administrator's rule says never to run the tool (`toolApproval.rules.deny`). */
  TOOL_DENIED_BY_RULE: 403
});

/** Codes of the chat routes (`server/routes/chat`, `server/routes/chats.js`) that the client already tells apart. */
export const CHAT_SESSION_ERROR_CODES = Object.freeze({
  CLIENT_HISTORY_NOT_ALLOWED: 400,
  UNKNOWN_MESSAGE: 400,
  APP_NOT_FOUND: 404,
  CHAT_STORAGE_UNAVAILABLE: 503,
  GUEST_COOKIE_MISSING: 404,
  // The AI-use acknowledgement (#3326) is missing or outdated: confirm, then retry.
  AI_ACKNOWLEDGEMENT_REQUIRED: 428,
  INVALID_APP: 400,
  PREFERENCES_UNAVAILABLE: 503,
  FEATURE_DISABLED: 403,
  // Resuming the call that stopped on a missing connection after a connect (#3752).
  INVALID_CONNECT_RESUME: 400,
  CONNECT_RESUME_NOT_PENDING: 409,
  CONNECT_RESUME_NOT_CONNECTED: 409,
  CONNECT_RESUME_EXPIRED: 410,
  // A chat has one run at a time (#3777): a message while its answer is written.
  CHAT_BUSY: 409,
  // "Run again" / "Leave as is" of a run that ended at a call whose outcome is
  // unknown: no such choice is pending, it was made, or the run cannot be rebuilt.
  RUN_AGAIN_NOT_AVAILABLE: 409
});

/** Codes of the cloud storage connection routes (`server/routes/integrations`). */
export const CLOUD_STORAGE_ERROR_CODES = Object.freeze({
  STORAGE_PROVIDER_NOT_FOUND: 404,
  STORAGE_PROVIDER_REQUIRED: 400,
  INVALID_RETURN_URL: 400,
  NOT_CONNECTABLE: 400,
  INTEGRATION_CONNECT_FAILED: 400
});

/** Codes of the project, upload and Copilot routes that used to travel in `details.code`. */
export const PROJECT_ERROR_CODES = Object.freeze({
  PROJECTS_NOT_ALLOWED: 403,
  PROJECT_READ_ONLY: 403,
  PROJECT_MISMATCH: 409,
  ITEMS_NOT_EDITABLE: 400,
  SHARE_TARGET_INVALID: 400,
  IFINDER_UNAVAILABLE: 503,
  /** The folder (tree) facet of the iFinder browser cannot be listed (`details.reason`). */
  IFINDER_FACET_UNAVAILABLE: 502,
  IFINDER_WRITES_DISABLED: 403,
  UPLOAD_TOO_LARGE: 413,
  COPILOT_AGENT_DISABLED: 409,
  COPILOT_REFERENCE_ID_MISSING: 409,
  COPILOT_PUBLIC_HTTPS_REQUIRED: 409,
  INTEGRATION_AUTH_REQUIRED: 409
});

/** Codes of the project service (`server/services/projects`, `ProjectError` / `KnowledgeError`) that used to travel in `details.code`. */
export const PROJECT_SERVICE_ERROR_CODES = Object.freeze({
  PROJECT_NOT_FOUND: 404,
  PROJECT_ACCESS_CHANGED: 403,
  PROJECT_EXISTS: 409,
  PROJECT_IN_USE: 400,
  CASCADE_INCOMPLETE: 500,
  QUOTA_PROJECTS: 409,
  QUOTA_FILES: 413,
  QUOTA_PROJECT_BYTES: 413,
  KIND_DISABLED: 400,
  KIND_UNKNOWN: 400,
  INVALID_REF: 400,
  SOURCE_TIMEOUT: 504,
  ITEM_NOT_FOUND: 404,
  ITEM_NOT_READY: 409,
  INGEST_UNAVAILABLE: 501,
  INTERRUPTED: 422,
  TIER_NOT_AVAILABLE: 403,
  IFINDER_FORBIDDEN: 403,
  IFINDER_REJECTED: 422,
  IFINDER_WRITE_FAILED: 502,
  COLLECTION_BUSY: 409,
  QUOTA_COLLECTION_DOCUMENTS: 413,
  DOCUMENT_NOT_READABLE: 403,
  KIND_NOT_ALLOWED: 400,
  COLLECTION_ALREADY_ADDED: 409,
  KEY_ACCESS_DENIED: 403,
  TEXT_UNAVAILABLE: 410,
  INTEGRATION_SCOPE_NOT_ALLOWED: 403
});

/** Codes of the read-aloud route (`server/routes/voiceRoutes.js`) that used to be kebab-case strings. */
export const VOICE_ERROR_CODES = Object.freeze({
  INVALID_TEXT: 400,
  TEXT_TOO_LONG: 413,
  INVALID_MODEL: 400,
  INVALID_LANGUAGE: 400,
  INVALID_VOICE: 400,
  NO_SPEAKABLE_TEXT: 422,
  NO_AUDIO: 502,
  TTS_NOT_CONFIGURED: 503,
  MODEL_DISABLED: 503
});

/** Codes of the Teams sign-in (`server/middleware/teamsAuth.js`) and a few admin and agent conflicts. */
export const MISC_ERROR_CODES = Object.freeze({
  TEAMS_SSO_TOKEN_REQUIRED: 400,
  TEAMS_AUTH_NOT_ENABLED: 400,
  TEAMS_ACCOUNT_DISABLED: 403,
  TEAMS_INVALID_OR_EXPIRED_TOKEN: 401,
  CONCURRENCY_LIMIT: 409,
  PROVIDER_IN_USE: 409,
  APP_ACCESS_DENIED: 403,
  MODEL_ACCESS_DENIED: 403,
  USER_VALIDATION_FAILED: 403
});

/** Codes of the text watermark key store and detector (`routes/admin/watermark*.js`, #3331). */
export const WATERMARK_ERROR_CODES = Object.freeze({
  WATERMARK_KEY_NOT_FOUND: 404,
  WATERMARK_KEY_ACTIVE: 409,
  WATERMARK_KEY_DUPLICATE: 409,
  WATERMARK_KEY_INVALID: 400,
  WATERMARK_DETECTOR_NOT_CONFIGURED: 409,
  WATERMARK_DETECTOR_UNREACHABLE: 502,
  WATERMARK_AUDIT_UNAVAILABLE: 503
});

/**
 * Refusals that keep an installation administrable (`server/utils/adminGuards.js`):
 * a change that would lock the signed-in admin out, or leave no admin who can sign in.
 */
export const ADMIN_GUARD_ERROR_CODES = Object.freeze({
  /** A platform save would remove the caller's own sign-in method, or every admin's. */
  AUTH_LOCKOUT: 409,
  /** A user or group change would leave no active admin who can sign in. */
  LAST_ADMIN: 409,
  /** An admin tried to deactivate or delete their own account. */
  SELF_LOCKOUT: 409,
  /** A group cannot be deleted while other groups inherit from it. */
  GROUP_IN_USE: 409,
  /** The check that an admin keeps access could not run; nothing was changed. */
  ADMIN_CHECK_FAILED: 503
});

/**
 * Codes of the admin access check (`GET /api/admin/access/{type}/{id}/verdict`,
 * `server/routes/admin/itemAccess.js`).
 */
export const ACCESS_CHECK_ERROR_CODES = Object.freeze({
  /**
   * A content admin asked for a check outside their scope: a model, a user, or a
   * group they do not manage (`details: { scope }`, one of `type`, `user`, `group`).
   */
  ACCESS_CHECK_OUT_OF_SCOPE: 403
});

/** Codes of the app draft generator (`POST /api/admin/apps/_generate`, `server/services/appGenerator.js`). */
export const APP_GENERATOR_ERROR_CODES = Object.freeze({
  /** No chat model the caller may use can write the draft. */
  APP_GENERATOR_NO_MODEL: 503,
  /** The model's answer is not JSON, is cut off, or leaves nothing usable (`details.reason`). */
  APP_GENERATOR_INVALID_ANSWER: 502,
  /**
   * The instructions of the app are longer than a conversation turn can revise
   * (`POST /api/admin/apps/_revise`, `POST /api/apps/_revise`; `details: { field, max }`).
   */
  APP_REVISE_TOO_LONG: 400
});

/**
 * Codes of personal apps (feature `userApps`: `server/routes/userAppRoutes.js`,
 * `server/services/userApps`).
 */
export const USER_APP_ERROR_CODES = Object.freeze({
  /** The feature is off; the user routes answer nothing else. */
  USER_APPS_DISABLED: 403,
  /** The store of personal apps cannot be reached. */
  USER_APPS_UNAVAILABLE: 503,
  /** The caller owns as many apps as `limits.maxAppsPerUser` allows. */
  QUOTA_USER_APPS: 409,
  /** The caller has as many open offers as `limits.maxOpenOffersPerUser` allows. */
  QUOTA_USER_APP_OFFERS: 409,
  /** The app would use what the caller or its owner may not use (`details: { capability, reason }`). */
  USER_APP_CAPABILITY_DENIED: 403,
  /** The caller's access changed while the write waited for the lock. */
  USER_APP_ACCESS_CHANGED: 403
});

/**
 * Codes of personal workflows (feature `userWorkflows`:
 * `server/routes/userWorkflowRoutes.js`, `server/services/userWorkflows`).
 */
export const USER_WORKFLOW_ERROR_CODES = Object.freeze({
  /** Anonymous callers, OAuth clients, agents and third-party apps never hold personal workflows. */
  USER_WORKFLOWS_NOT_ALLOWED: 403,
  /** The store of personal workflows cannot be reached. */
  USER_WORKFLOWS_UNAVAILABLE: 503,
  /** The caller owns as many workflows as `limits.maxWorkflowsPerUser` allows (`details.limit`). */
  QUOTA_USER_WORKFLOWS: 409,
  /** The caller's role does not cover the change. */
  USER_WORKFLOW_FORBIDDEN: 403,
  /**
   * A step a personal workflow may never hold: iHub's own tools, an Action that is not an
   * integration action, an integration without named actions, a setting only admins use
   * (`details.problems`).
   */
  USER_WORKFLOW_STEP_NOT_ALLOWED: 400,
  /**
   * The saved revision a run asked for (a fixed agent's pinned version) is no longer kept: the
   * workflow keeps `limits.maxVersions` revisions. Pin a newer one.
   */
  USER_WORKFLOW_VERSION_GONE: 409,
  /**
   * A step would use what the installation, the owner or the caller may not use
   * (`details.denied`: `[{ capability, kind, reason, steps }]`). At a run start nothing runs.
   */
  USER_WORKFLOW_CAPABILITY_DENIED: 403,
  /** The caller's access changed while the write waited for the lock. */
  USER_WORKFLOW_ACCESS_CHANGED: 403,
  /**
   * The caller may not let a personal workflow run by itself (permission `userWorkflowTriggers`),
   * or is not its owner: only the owner sets the triggers of a personal workflow.
   */
  WORKFLOW_TRIGGER_NOT_ALLOWED: 403,
  /**
   * A personal workflow's schedule runs more often than `userWorkflows.triggers.minIntervalMinutes`
   * allows (`details.minIntervalMinutes`).
   */
  WORKFLOW_TRIGGER_TOO_OFTEN: 400,
  /** A workflow's webhook is paused: by an admin, or because its owner may no longer run it. */
  WORKFLOW_TRIGGER_PAUSED: 409,
  /**
   * The model's answer to `POST /api/user-workflows/_draft-steps` held no usable steps, or
   * its answer to `POST /api/user-workflows/_draft` neither steps nor a reply
   * (`details.reason`: `not-json`, `truncated`, `no-steps`). Nothing changed; trying again may help.
   */
  WORKFLOW_DRAFT_INVALID_ANSWER: 502
});

/**
 * Codes of agents (feature `agents`: `server/routes/agents.js`, `server/services/agents`).
 */
export const AGENT_ERROR_CODES = Object.freeze({
  /** The caller may not use agents: anonymous, a machine client, or no permission `agents`. */
  AGENTS_NOT_ALLOWED: 403,
  /** The run would start with nobody present, and the agent's user may not run unattended work. */
  AGENT_UNATTENDED_NOT_ALLOWED: 403,
  /**
   * Only an admin (`adminAccess`) gives a provided agent its own identity, names who reads
   * its chats, or attaches a scheduled task to an agent with its own identity.
   */
  AGENT_IDENTITY_ADMIN_ONLY: 403,
  /**
   * Only the owner of a personal agent, or an admin for a provided one, gives or withdraws
   * its consent to run without approval.
   */
  AGENT_CONSENT_NOT_ALLOWED: 403,
  /**
   * The chat cannot be handed over to an agent: only its owner hands it over, and never a
   * sub-agent's chat.
   */
  HANDOFF_NOT_ALLOWED: 403,
  /** The chat has no message with text to hand over to an agent. */
  HANDOFF_EMPTY: 400,
  /** No agent of this id that the caller may see. */
  AGENT_NOT_FOUND: 404,
  /** The caller has as many agents as `platform.agents.maxAgentsPerUser` allows (`details.limit`). */
  AGENT_LIMIT_REACHED: 409,
  /** The store of agents cannot be reached. */
  AGENTS_UNAVAILABLE: 503,
  /**
   * A message asked to work until done (`goal`), but the chat is not a chat of an
   * agent, the agent follows a fixed procedure, the feature `goalRuns` is off, or the
   * message has no text to be the goal.
   */
  GOAL_NOT_AVAILABLE: 400,
  /**
   * An agent with a fixed procedure starts its workflow only from a new message: a turn
   * run again or woken by an event has no procedure run to repeat.
   */
  AGENT_PROCEDURE_NOT_AVAILABLE: 409,
  /** An administrator paused this agent: it starts nothing until it is resumed. */
  AGENT_PAUSED: 409,
  /** The agent's owner is gone: it cannot be resumed before it has a new owner. */
  AGENT_HAS_NO_OWNER: 409,
  /**
   * Somebody is still responsible for the agent, or it is private: an administrator cannot
   * give it to somebody else.
   */
  AGENT_HAS_OWNER: 409,
  /** The person cannot own the agent: deactivated, or not allowed to use (or share) agents. */
  AGENT_OWNER_NOT_ALLOWED: 409,
  /** The person has as many agents as they may have (`details.limit`): they cannot take another. */
  AGENT_OWNER_AT_LIMIT: 409,
  /**
   * The caller may not share this agent: it is not theirs, or they lack the permission
   * `agentSharing`, or they use a personal API key.
   */
  AGENT_SHARING_NOT_ALLOWED: 403,
  /** Only the owner changes an agent; someone it is shared with only uses it. */
  AGENT_READ_ONLY: 403,
  /**
   * A shared agent cannot be used now: its owner may no longer use or share agents, or the
   * account is gone (`details.reason`: `ownerInactive`, `ownerMayNotShare`).
   */
  AGENT_SHARE_SUSPENDED: 409,
  /** The agent has no lesson with this id (feature `agentLearning`). */
  LESSON_NOT_FOUND: 404,
  /** The lesson was approved or rejected already. */
  LESSON_DECIDED: 409,
  /** The approved lesson would make the agent's instructions or memory longer than allowed. */
  LESSON_DOES_NOT_FIT: 400,
  /** The learning job of this agent is running already. */
  LEARNING_BUSY: 409,
  /** No model the agent's owner may use can look for lessons. */
  LEARNING_NO_MODEL: 409
});

/** Codes of a local user changing their own password (`POST /api/auth/user/_change-password`). */
export const PASSWORD_CHANGE_ERROR_CODES = Object.freeze({
  /** `localAuth.allowPasswordChange` is off, or the session is not a local one. */
  PASSWORD_CHANGE_DISABLED: 403,
  /** The current password typed does not match. Not 401: the session itself is fine. */
  CURRENT_PASSWORD_INVALID: 400,
  /** Shorter than `details.minLength`. */
  PASSWORD_TOO_SHORT: 400,
  /** Longer than `details.maxLength`. */
  PASSWORD_TOO_LONG: 400,
  /** The new password is the current one. */
  PASSWORD_UNCHANGED: 400
});

/** Codes of the sign-in for iHub in a frame of another site (`server/routes/embedAuth.js`). */
export const EMBED_AUTH_ERROR_CODES = Object.freeze({
  /** No host origin is allowed in `embedAuth.allowedHostOrigins`, so the feature is off. */
  EMBED_SIGN_IN_DISABLED: 403,
  /** The one-time code is unknown, already used, expired, or does not match the verifier. */
  EMBED_CODE_INVALID: 400
});

/**
 * Why a sub-agent was not started (`server/services/delegation/`). The `delegate`
 * tool returns the code to the model as a result it can read; the turn goes on.
 */
export const DELEGATION_ERROR_CODES = Object.freeze({
  /** A sub-agent asked for a sub-agent of its own: runs nest one level deep. */
  DELEGATION_DEPTH_EXCEEDED: 400,
  /** The run started as many sub-agents as it may, or the user has as many working as allowed. */
  DELEGATION_LIMIT_REACHED: 429,
  /** The brief names a file the run's user may not read. */
  DELEGATION_FILE_NOT_ALLOWED: 403,
  /** The brief is too short, or repeats an earlier brief of the same run. */
  DELEGATION_BRIEF_REJECTED: 400
});

/** The notification center (`server/routes/notifications.js`). */
export const NOTIFICATION_ERROR_CODES = Object.freeze({
  /** No notification of the caller has this id: never one of another person. */
  NOTIFICATION_NOT_FOUND: 404,
  /** No announcement with this id is shown to the caller now, or an admin asked for an unknown one. */
  ANNOUNCEMENT_NOT_FOUND: 404
});

/** Codes of document translation (`server/routes/documentTranslations.js`, `server/services/translation`). */
export const TRANSLATION_ERROR_CODES = Object.freeze({
  TRANSLATION_NOT_FOUND: 404,
  TRANSLATION_FORMAT_UNSUPPORTED: 415,
  TRANSLATION_FILE_TOO_LARGE: 413,
  TRANSLATION_TOO_MANY_WORDS: 413,
  TRANSLATION_FILE_TOO_COMPLEX: 413,
  TRANSLATION_NOTHING_TO_TRANSLATE: 400,
  TRANSLATION_OLD_OR_PROTECTED: 400,
  TRANSLATION_MACROS: 400,
  TRANSLATION_STRICT_FORMAT: 400,
  TRANSLATION_PDF_PROTECTED: 400,
  TRANSLATION_PDF_SCANNED: 400,
  TRANSLATION_TRACKED_CHANGES: 400,
  TRANSLATION_FILE_DAMAGED: 400,
  TRANSLATION_BLOCKED: 400,
  TRANSLATION_LANGUAGE_UNSUPPORTED: 400,
  TRANSLATION_TEXT_UNUSABLE: 400,
  TRANSLATION_ALREADY_STARTED: 409,
  TRANSLATION_NOT_READY: 409,
  TRANSLATION_LIMIT_REACHED: 409,
  TRANSLATION_BUSY: 503,
  TRANSLATION_MODEL_UNAVAILABLE: 503,
  TRANSLATION_MODEL_FAILED: 502,
  TRANSLATION_TIMED_OUT: 504
});

/** Codes of case files (`server/routes/investigations.js`, `server/services/investigation`). */
export const INVESTIGATION_ERROR_CODES = Object.freeze({
  /** Also for a case of another person. */
  INVESTIGATION_NOT_FOUND: 404,
  INVESTIGATION_DOCUMENT_NOT_FOUND: 404,
  INVESTIGATION_FILE_UNSUPPORTED: 415,
  INVESTIGATION_FILE_TOO_LARGE: 413,
  INVESTIGATION_FILE_UNREADABLE: 400,
  INVESTIGATION_NO_TEXT: 400,
  /** A scan, and the set up text recognition runs outside the organisation. */
  INVESTIGATION_SCAN_CLOUD_REFUSED: 400,
  INVESTIGATION_LOAD_FILE_INVALID: 400,
  INVESTIGATION_LIMIT_REACHED: 409,
  INVESTIGATION_NO_DOCUMENTS: 409,
  /** The case is being worked through: documents and settings stay as they are until it ends. */
  INVESTIGATION_RUNNING: 409,
  INVESTIGATION_NOT_READY: 409,
  /** Someone saved the review meanwhile (another tab, a new run). */
  INVESTIGATION_REVIEW_CONFLICT: 409,
  INVESTIGATION_CLOUD_MODEL_REFUSED: 403,
  /** The chosen model is unknown, not granted to the person, or cannot answer in a fixed form. */
  INVESTIGATION_MODEL_NOT_USABLE: 400,
  /** The model of a run that was started is gone. */
  INVESTIGATION_MODEL_UNAVAILABLE: 503,
  INVESTIGATION_MODEL_FAILED: 502,
  INVESTIGATION_BLOCKED: 400,
  INVESTIGATION_TIMED_OUT: 504
});

/** Codes of the export of chats (`server/services/chatExport`). */
export const CHAT_EXPORT_ERROR_CODES = Object.freeze({
  CHAT_EXPORT_NOT_FOUND: 404,
  /** The person's earlier export is not finished yet. */
  CHAT_EXPORT_RUNNING: 409,
  /** Only the person who started an export can download it. */
  CHAT_EXPORT_NOT_YOURS: 403,
  /** People may not export the chats of their own here. */
  CHAT_EXPORT_NOT_ALLOWED: 403
});

/** Codes of the accesses of members of Governance (`server/services/governance`). */
export const GOVERNANCE_ACCESS_ERROR_CODES = Object.freeze({
  /** A member of Governance reads something of a person without an open access to them. */
  GOVERNANCE_ACCESS_REQUIRED: 403,
  GOVERNANCE_ACCESS_NOT_FOUND: 404,
  /** Only the person who opened an access can read through it. */
  GOVERNANCE_ACCESS_NOT_YOURS: 403
});

/** Every code, with its default HTTP status. */
export const API_ERROR_CODES = Object.freeze({
  ...NOTIFICATION_ERROR_CODES,
  ...DELEGATION_ERROR_CODES,
  ...EMBED_AUTH_ERROR_CODES,
  ...PASSWORD_CHANGE_ERROR_CODES,
  ...GENERIC_ERROR_CODES,
  ...STORAGE_ERROR_CODES,
  ...LLM_API_ERROR_CODES,
  ...GUARDRAIL_ERROR_CODES,
  ...GUARDRAIL_EVAL_ERROR_CODES,
  ...REDACTION_ERROR_CODES,
  ...ROUTING_ERROR_CODES,
  ...FEATURE_ERROR_CODES,
  ...SCHEDULED_TASK_ERROR_CODES,
  ...PROMPT_ERROR_CODES,
  ...USER_SKILL_ERROR_CODES,
  ...INTEGRATION_ERROR_CODES,
  ...WORKFLOW_ERROR_CODES,
  ...BACKUP_ERROR_CODES,
  ...MARKETPLACE_ERROR_CODES,
  ...MODEL_ERROR_CODES,
  ...INTERACTION_ERROR_CODES,
  ...UPDATE_ERROR_CODES,
  ...CHAT_ERROR_CODES,
  ...MCP_APP_ERROR_CODES,
  ...CHAT_SESSION_ERROR_CODES,
  ...CLOUD_STORAGE_ERROR_CODES,
  ...PROJECT_SERVICE_ERROR_CODES,
  ...PROJECT_ERROR_CODES,
  ...VOICE_ERROR_CODES,
  ...MISC_ERROR_CODES,
  ...WATERMARK_ERROR_CODES,
  ...ADMIN_GUARD_ERROR_CODES,
  ...ACCESS_CHECK_ERROR_CODES,
  ...APP_GENERATOR_ERROR_CODES,
  ...USER_APP_ERROR_CODES,
  ...USER_WORKFLOW_ERROR_CODES,
  ...AGENT_ERROR_CODES,
  ...TRANSLATION_ERROR_CODES,
  ...INVESTIGATION_ERROR_CODES,
  ...CHAT_EXPORT_ERROR_CODES,
  ...GOVERNANCE_ACCESS_ERROR_CODES
});

/**
 * Whether `code` is in the registry.
 *
 * @param {unknown} code
 * @returns {boolean}
 */
export function isApiErrorCode(code) {
  return typeof code === 'string' && Object.hasOwn(API_ERROR_CODES, code);
}

/**
 * The i18n key of a code's message.
 *
 * @param {string} code
 * @returns {string}
 */
export function apiErrorI18nKey(code) {
  return `apiErrors.${code}`;
}
