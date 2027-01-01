// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The raw configuration namespaces — which storage namespace is a view over
 * which directory of an installation's `contents/`.
 *
 * Configuration is not like the rest of the data a storage provider holds. It
 * is hand-edited, git-tracked, docker-mounted, seeded from `server/defaults/`
 * and read and written by checksum-frozen migrations, so it cannot be moved
 * under `contents/data/` and cannot be wrapped in the document envelope
 * `FilesystemDocumentStore` writes. A namespace listed here is therefore
 * declared **raw**: the JSON file at `<contents>/<dir>/<key>.json` *is* the
 * document body, byte for byte what `atomicWriteJSON` produces today, and an
 * installation's `contents/` is byte-identical before and after a release that
 * routes config through the provider. See `RawDocumentStore` for the semantics
 * that follow from that and `docs/storage.md` for the wider picture.
 *
 * This module is the single place the mapping is written down. Anything that
 * needs to know whether a namespace is raw, where it lives, or how a
 * contents-relative path relates to an `(ns, key)` pair asks here rather than
 * rebuilding the map — a second copy is how the map and the filesystem drift
 * apart.
 *
 * Only directories that hold **JSON documents one level deep** are listed.
 * `contents/pages/<lang>/<id>.md`, `contents/sources/*.md`,
 * `contents/renderers/*.jsx` and `contents/skills/**` are text or nested and
 * are not raw namespaces; they are served by their own callers.
 *
 * @module storage/namespaces
 */
import { isValidId } from '../utils/pathSecurity.js';
import { InvalidKeyError, StorageError } from './errors.js';

/** Extension every raw document file carries. */
export const RAW_DOC_EXT = '.json';

/**
 * Directory holding the raw store's lock files, relative to the provider's
 * base directory (`contents/data` by default).
 *
 * Locks live **outside** the namespace directories on purpose: `resourceLoader`
 * loads every `*.json` under `contents/apps` as an app, so a `.locks` sidecar
 * next to a config file would eventually be loaded as one. Keeping the lock
 * tree in the provider's own data directory is what makes "the contents tree
 * is unchanged" true rather than nearly true.
 */
export const CONFIG_LOCK_DIR = '.config-locks';

/**
 * A raw namespace declaration.
 *
 * @typedef {Object} RawNamespace
 * @property {string} dir - Directory under `contents/`, `/`-separated. May be
 *   more than one segment (`agents/profiles`).
 * @property {boolean} raw - Always true here; the flag is explicit so a future
 *   enveloped namespace can be declared in the same map without the reader
 *   having to know which map it is looking at.
 */

/**
 * Namespace → directory under `contents/`.
 *
 * @type {Readonly<Object<string, RawNamespace>>}
 */
export const CONFIG_NAMESPACES = Object.freeze({
  /** `contents/config/*.json` — platform, ui, groups, features, providers, … */
  config: Object.freeze({ dir: 'config', raw: true }),
  /** `contents/apps/*.json` — one file per AI app. */
  apps: Object.freeze({ dir: 'apps', raw: true }),
  /** `contents/models/*.json` — one file per LLM model. */
  models: Object.freeze({ dir: 'models', raw: true }),
  /** `contents/prompts/*.json` — one file per prompt. */
  prompts: Object.freeze({ dir: 'prompts', raw: true }),
  /** `contents/tools/*.json` — legacy tool files; only migrations read them (V211, V230). */
  tools: Object.freeze({ dir: 'tools', raw: true }),
  /** `contents/workflows/*.json` — one file per workflow. */
  workflows: Object.freeze({ dir: 'workflows', raw: true }),
  /** `contents/agents/profiles/*.json` — agent profiles; `agents/memory` is runtime state. */
  agents: Object.freeze({ dir: 'agents/profiles', raw: true }),
  /** `contents/agent-templates/*.json` — agents from the marketplace people start their own from. */
  'agent-templates': Object.freeze({ dir: 'agent-templates', raw: true }),
  /** `contents/locales/<lang>.json` — translation overrides layered over the builtin locales. */
  locales: Object.freeze({ dir: 'locales', raw: true }),
  /**
   * `contents/projects/*.json` — admin projects: the knowledge an admin links
   * to apps, workflows and agents (the successor of `config/sources.json`).
   * Configuration for the same reason sources were: hand-edited, git-tracked,
   * seeded from defaults and rewritten by migrations. The items' *text* is not
   * configuration and lives in the `project-files` blob namespace.
   */
  projects: Object.freeze({ dir: 'projects', raw: true })
});

/**
 * Every namespace that holds runtime state rather than configuration.
 *
 * Declared here, next to the raw ones, because the distinction is a routing
 * decision and routing is decided in this file. A raw namespace *is* an
 * installation's `contents/<dir>/` tree — git-tracked, hand-edited, backed up —
 * and a runtime namespace is the provider's own storage. Nothing stopped a
 * later feature from picking a name that is already raw: `documents.put` would
 * have routed it to `RawDocumentStore` and written runtime state into
 * `contents/tools/`, where `resourceLoader` would then load it as a tool.
 *
 * It also gives `runtime-imports` one definition. It had three, in three
 * modules that share the marker, which is one spelling mistake away from two
 * importers each believing it has already run.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const RUNTIME_NAMESPACES = Object.freeze({
  /** Chat documents. */
  chats: 'chats',
  /** Chat transcripts, one document per chat. */
  chatMessages: 'chat-messages',
  /**
   * Chat shares — one document per share link. Keyed by the share token and
   * filed under the chat id as the document owner, because every lookup
   * except "open this link" is per chat: the owner's list of a chat's shares
   * and the delete cascade both ask "which shares does this chat have".
   */
  chatShares: 'chat-shares',
  /**
   * The frozen transcript a share hands out, one document per share. Kept
   * apart from the share document for the same reason a chat's transcript is
   * kept apart from the chat: the listings read the small document, and only
   * a viewer reads the messages.
   */
  chatShareMessages: 'chat-share-messages',
  /**
   * Recipient markers for `users`-mode shares, filed under the recipient's
   * user id as the document owner so "shared with me" is an index read
   * rather than a scan of every share.
   */
  chatShareRecipients: 'chat-share-recipients',
  /**
   * Prompts users write themselves, one document per prompt, filed under the
   * owner so "my prompts" is an index read. Global prompts stay configuration
   * in the raw `prompts` namespace; these are user data.
   */
  userPrompts: 'user-prompts',
  /** Saved revisions of a user prompt, filed under the prompt id. */
  userPromptVersions: 'user-prompt-versions',
  /**
   * Share markers of user prompts, one per target, filed under the principal
   * they reach (`user:<id>`, `group:<name>`, `everyone`) so "shared with me"
   * is an index read rather than a scan of every prompt.
   */
  userPromptShares: 'user-prompt-shares',
  /** A user's prompt favorites and recents, one document per user. */
  promptPreferences: 'prompt-preferences',
  /**
   * A user's AI-use acknowledgements (EU AI Act), one small document per
   * user: the confirmed versions and when an admin last removed them. Kept
   * out of users.json so a confirmation writes one tiny document instead of
   * the whole user file, and every worker and pod reads the same state.
   * The same document keeps the disclaimer version the user last accepted.
   */
  aiAcknowledgements: 'ai-acknowledgements',
  /**
   * The last day each user was active (`services/userActivity.js`), spread over
   * a fixed number of documents. Kept out of users.json so the first sign-in of
   * a day does not rewrite the whole user file.
   */
  userActivity: 'user-activity',
  /**
   * Skills users write themselves, one document per skill (instructions and
   * reference files inline), filed under the owner so "my skills" is an index
   * read. Global skills stay folders under `contents/skills/`.
   */
  userSkills: 'user-skills',
  /** Saved revisions of a user skill, filed under the skill id. */
  userSkillVersions: 'user-skill-versions',
  /**
   * Share markers of user skills, one per target, filed under the principal
   * they reach, as for user prompts.
   */
  userSkillShares: 'user-skill-shares',
  /**
   * Personal apps: apps users build themselves, one document per app, filed
   * under the owner so "my apps" is an index read. Admin apps stay
   * configuration in the raw `apps` namespace; these never reach
   * `configCache.getApps()`.
   */
  userApps: 'user-apps',
  /**
   * Share markers of personal apps, one per member target, filed under the
   * principal they reach (`user:<id>`, `group:<name>`, `everyone`), plus one
   * marker of kind `offer` for the receiver of an open ownership offer. An
   * index, never the authority: the app's member list and `pendingOwner` decide.
   */
  userAppShares: 'user-app-shares',
  /**
   * The last content states of a personal app, keyed `<appId>.<revision>` and
   * filed under the app id: what the audit trail points at.
   */
  userAppRevisions: 'user-app-revisions',
  /**
   * Personal workflows: step-by-step workflows users build themselves, one
   * document per workflow, filed under the owner so "my workflows" is an
   * index read. Admin workflows stay configuration under `contents/workflows`.
   */
  userWorkflows: 'user-workflows',
  /** Saved revisions of a personal workflow, filed under the workflow id. */
  userWorkflowVersions: 'user-workflow-versions',
  /**
   * Share markers of personal workflows, one per target, filed under the
   * principal they reach, as for user skills.
   */
  userWorkflowShares: 'user-workflow-shares',
  /**
   * Agents people create for themselves (feature `agents`): one document per
   * agent, filed under its owner, so "my agents" is an index read.
   */
  userAgents: 'user-agents',
  /**
   * Every version of an agent, a full snapshot of its content, keyed
   * `<agentId>__<version>` and filed under the agent id.
   */
  agentVersions: 'agent-versions',
  /**
   * The chats of an agent, one entry per chat, keyed `<agentId>__<chatId>`
   * and filed under the agent id: its title, kind, last end state and open
   * items, written when a run ends. What the agent's feed reads; the chat
   * itself stays in `chats`.
   */
  agentChats: 'agent-chats',
  /**
   * The same entries as `agent-chats`, keyed
   * `<agentId>__<digest of the chat owner>__<chatId>` and filed under the
   * agent id, so one person's entries of an agent many people use are read
   * without reading everyone's. `<agentId>__ready` notes that every entry of
   * the agent has its copy.
   */
  agentChatsByPerson: 'agent-chats-by-person',
  /**
   * Whom the random references in the change record of agents stand for
   * (`agents/agentChanges.js`), one document per person, filed under them:
   * deleting the person deletes it, and the entries name nobody.
   */
  agentChangePeople: 'agent-change-people',
  /**
   * The directory of every agent for administrators (`agents/agentDirectory.js`):
   * entries of name, owner and tools, spread over a fixed number of documents.
   * An entry goes with its agent.
   */
  agentDirectory: 'agent-directory',
  /**
   * What is known of the runs and tasks of an agent that has, or may get, a
   * problem (`agents/agentHealth.js`): run and task ids, codes and times. One
   * document per agent, keyed and filed under its id; it goes with the agent.
   */
  agentHealth: 'agent-health',
  /**
   * The memory of an agent: what it keeps from one chat to the next, loaded
   * into every run. One document per agent, keyed and filed under its id.
   */
  agentMemory: 'agent-memory',
  /**
   * The memory a person keeps with an agent someone shared with them, one
   * document per agent and person, keyed `<agentId>__<digest of the person>`
   * and filed under the person: it goes when they are deleted, and with the
   * agent (by key prefix).
   */
  agentMemberMemory: 'agent-member-memory',
  /**
   * What a person changed on a provided agent for themselves (the fields its
   * publisher left open: model, skills), one document per agent and person,
   * keyed `<agentId>__<digest of the person>` and filed under the person: it
   * goes when they are deleted, and with the agent (by key prefix).
   */
  agentUserSettings: 'agent-user-settings',
  /**
   * Share markers of agents, one per target, filed under the principal they
   * reach (`user:<id>`, `group:<name>`), as for personal workflows.
   */
  agentShares: 'agent-shares',
  /**
   * The words of an agent's chats for `search_chats`, one document per chat,
   * keyed `<agentId>__<chatId>` and filed under the agent id: the title and
   * the text of the newest messages, written when a run ends.
   */
  agentChatText: 'agent-chat-text',
  /**
   * What the learning job of an agent found in its runs (feature
   * `agentLearning`): one document per lesson, keyed `<agentId>__<lessonId>`,
   * and the job's own state under `<agentId>__state`, all filed under the
   * agent id, so they go with the agent. A lesson holds its text, its kind,
   * its status and the runs it was seen in (chat ids and times, no words of
   * the chats).
   */
  agentLessons: 'agent-lessons',
  /**
   * The conversation a person handed over to an agent, frozen when it was
   * handed over: one document per agent chat of kind `handoff`, keyed by its
   * id and filed under it, so it goes with that chat.
   */
  agentHandoffs: 'agent-handoffs',
  /**
   * The compaction checkpoints of a chat, one document per chat keyed by its
   * id and filed under the chat's owner: the findings digests the loop wrote
   * when the context filled, which run wrote them, and the refs (`r3`) of the
   * originals they condensed. A later turn or a continuation run starts from
   * them; the originals are blobs in `chat-checkpoint-results`.
   */
  chatCheckpoints: 'chat-checkpoints',
  /**
   * The triggers of workflows that run without a person — schedules and
   * webhooks — one document per trigger, keyed `<workflowId>__<triggerId>`
   * and filed under the trigger's owner (the person a run acts for). It holds
   * the trigger's state (paused, last outcome, the webhook calls of the
   * hour) and, for a personal workflow, what the scheduler needs to find its
   * schedule without reading every personal workflow. Never a secret.
   */
  workflowTriggers: 'workflow-triggers',
  /**
   * The nonces of the webhook calls a scheduled task or a workflow accepted, one create-only
   * document per call, keyed `<webhookId>__<sha256 of the nonce, cut to 48 hex characters>` and filed
   * under `system`: the run the call starts and whether it was started. Kept
   * until the call's timestamp is too old to be accepted; 30 days for a call of a
   * workflow's webhook that signs only its body. Hashes and run ids
   * only, no person.
   */
  triggerNonces: 'trigger-nonces',
  /**
   * Artifacts — content a run produced that is worth keeping in its own
   * right. One document per artifact, keyed `<scopeType>__<scopeId>__<id>`.
   *
   * Not `chat-artifacts`: a chat turn is one producer among several. A
   * workflow's report and an agent's output are the same kind of thing and
   * belong in the same store, which is why the scope is part of the key
   * rather than the namespace.
   *
   * Beside the producer's own documents rather than inside them: an artifact
   * is megabytes of base64, and a chat transcript (or a workflow state
   * document) is re-read, re-serialized and re-hashed on every turn.
   */
  artifacts: 'artifacts',
  /**
   * Provenance records (EU AI Act Art. 50(2)): one document per content hash
   * holding the newest records for that hash, so a lookup by text or hash is
   * one `get`. Never holds an output's text.
   */
  provenanceRecords: 'provenance-records',
  /** Provenance bookkeeping: the installation id, minted once. */
  provenanceMeta: 'provenance-meta',
  /** Per-run summaries for the history and retention views. */
  runs: 'runs',
  /**
   * The head of a run that waits to start or to continue (a job): one sealed
   * document per run, keyed by the run id and filed under the run's owner.
   * Created once, create-only, and never changed; it holds ids only (what to
   * run, whom it runs as, its limits), never a message, an argument or a
   * token. See `services/run/jobs/JobStore.js`.
   */
  runJobs: 'run-jobs',
  /**
   * The claims of a job, one sealed document per epoch, keyed
   * `<runId>__<epoch>` (zero-padded) and filed under the job's owner, plus a
   * create-only stop marker `<runId>__stop`. Whoever created an epoch holds
   * the job and alone writes that document; the highest epoch says what state
   * the job is in (claim by create).
   */
  runClaims: 'run-claims',
  /**
   * The run quota record of a principal, a chain of versions keyed
   * `<principalId>__<seq>` and filed under the principal: the runs it has
   * queued, running and waiting. Written by the run executor.
   */
  runAdmission: 'run-admission',
  /**
   * The slot record of a run pool and model: the slots that are held, each a
   * run id and the epoch of its claim. Filed under nobody; written by the run
   * executor.
   */
  runPools: 'run-pools',
  /**
   * Which run a chat has: one small document per claim, keyed
   * `<chatId>__<seq>` (zero-padded) and filed under the chat's owner,
   * created create-only (claim by create). Whoever created the highest one
   * may start a turn in the chat; it holds ids only, never a message. See
   * `services/chat/chatRunClaim.js`.
   */
  chatRunClaims: 'chat-run-claims',
  /**
   * The events that wait for a chat (a message sent into a running answer,
   * later follow-ups and reports), keyed `<chatId>__<time>-<eventId>` and
   * filed under the chat's owner, created create-only and sealed. See
   * `services/run/events/EventQueue.js`.
   */
  chatEvents: 'chat-events',
  /**
   * What became of each chat event (apply, fire, cancel, drop), one claim per
   * event under the event's key, created create-only (claim by create).
   */
  chatEventClaims: 'chat-event-claims',
  /**
   * When a principal was deleted, one document per principal (keyed by a hash
   * of its id): a job created before that time is refused at its claim, a
   * job created after it (a user who returned under the same id) runs.
   */
  deletedPrincipals: 'deleted-principals',
  /** Pending and recently settled human interactions. */
  interactions: 'interactions',
  /** Workflow execution state and checkpoints. */
  workflowState: 'workflow-state',
  /**
   * The definition a new-engine workflow execution runs on (#3788), one
   * document per execution keyed by its id and filed under the execution's
   * owner: written once at start, read by the engine loop at every step, so an
   * admin edit of the workflow applies to new runs only. Deleted with the state.
   */
  workflowDefinitions: 'workflow-definitions',
  /**
   * The revisions of the plan of a new-engine execution whose definition is
   * not locked (a planned agent run), one create-only document per revision
   * (`<executionId>__<nnnn>`), filed under the execution's owner. The create
   * decides which change is revision n (claim by create); the definition is
   * rebuilt from the newest one. Deleted with the definition.
   */
  workflowDefinitionRevisions: 'workflow-definition-revisions',
  /**
   * The state of each step of a new-engine workflow execution (#3788), one
   * document per holder of the execution's job (`<executionId>__<epoch>`,
   * epoch 0 before any job held it), filed under the execution's owner. A
   * holder writes only its own; a new holder starts from a copy of the one
   * before, so a holder that was taken over cannot change what the next one
   * reads. Deleted with the state.
   */
  workflowStepStates: 'workflow-step-states',
  /**
   * The workflow executions whose last stored state is not terminal, one tiny
   * document per execution (its status), kept by `WorkflowStateRepository` on
   * every state write. Lets the boot jobs that look for unfinished runs read a
   * handful of states instead of an installation's whole workflow history.
   */
  workflowActive: 'workflow-active',
  /** Conversation state for the integration adapters. */
  integrationConversations: 'integration-conversations',
  /**
   * A2A tasks the inbound `/a2a` endpoint created, one document per task,
   * owned by the caller, so `tasks/get` and `tasks/cancel` work on any worker.
   */
  a2aTasks: 'a2a-tasks',
  /**
   * A2A conversation contexts (`contextId`): which skill a context is bound to
   * and its recent message history, so a follow-up message reaches the same
   * app with the same conversation.
   */
  a2aContexts: 'a2a-contexts',
  /**
   * Conversations of the outbound A2A client with remote agents, one document
   * per (user, chat, agent), owned by the user: the agent's `contextId`, and
   * the `taskId` of a task waiting for the user's answer.
   */
  a2aClientContexts: 'a2a-client-contexts',
  /**
   * Tasks the inbound MCP gateway created for a long-running `tools/call`
   * (MCP Tasks extension), one document per task, owned by the caller, so
   * `tasks/get` and `tasks/cancel` work on any worker.
   */
  mcpTasks: 'mcp-tasks',
  /**
   * OAuth client registrations of outbound `oauthUser` MCP servers, one
   * document per server: how iHub identified itself at the server's
   * authorization server (pre-registered, CIMD or DCR) and the discovery
   * state, shared by every worker so any of them can refresh a user's token.
   */
  mcpOauthClients: 'mcp-oauth-clients',
  /**
   * Tool catalogs of outbound `oauthUser` MCP servers, one document per
   * server: the tool list of the most recent successful `tools/list` of any
   * user's connection, so the catalog survives restarts and needs no token
   * to be read.
   */
  mcpToolCatalog: 'mcp-tool-catalog',
  /**
   * Scheduled tasks — one document per task, owned by the task owner's
   * principal id (the id their chats are owned by), so "my tasks" is an owner
   * index read.
   */
  scheduledTasks: 'scheduled-tasks',
  /**
   * Runs of scheduled tasks — one document per run, keyed
   * `<taskId>__<runId>` (run ids sort newest first) and owned by the same
   * principal, so a task's history is a prefix listing.
   */
  scheduledTaskRuns: 'scheduled-task-runs',
  /**
   * The notes a scheduled task keeps between its runs — one document per
   * task, keyed by the task id and owned by the task owner's principal id.
   * The content lives only here, never on the task document, because the task
   * document is returned to admins as it is.
   */
  scheduledTaskMemory: 'scheduled-task-memory',
  /**
   * Projects users create themselves, one document per project (metadata,
   * members and item metadata inline; item text is a `project-files` blob),
   * filed under the owner so "my projects" is an index read. Admin projects
   * stay configuration in the raw `projects` namespace.
   */
  userProjects: 'user-projects',
  /**
   * Share markers of user projects, one per member target, filed under the
   * principal they reach (`user:<id>`, `group:<name>`, `everyone`), as for
   * user prompts. An index, never the authority: the project's member list
   * decides.
   */
  userProjectShares: 'user-project-shares',
  /**
   * Which chats live inside a project, one marker `<projectId>__<chatId>`
   * filed under the project id, so "the chats of this project" is an index
   * read. The chat's own `projectId` is the authority.
   */
  projectChats: 'project-chats',
  /**
   * Uploaded files of a chat or a scheduled task — one metadata document per
   * file, keyed `<scopeType>__<scopeId>__<fileId>` and filed under the owner's
   * principal id so per-user quota checks are an owner index read.
   */
  chatFiles: 'chat-files',
  /**
   * The connection index of the unified integrations (04-architecture §1.4):
   * one record per (installation, principal) — who is connected to which
   * installed integration, its status, issuer, granted scopes and a
   * `secretRef` pointing at the token file `TokenStorageService` keeps. The
   * secret itself never lands here. Keyed `conn_<hash>`, owned by the user.
   */
  integrationConnections: 'integration-connections',
  /**
   * Pending OAuth sign-ins of the integrations, keyed by a hash of the `state`
   * parameter: the user and installation the flow is bound to, the validated
   * return URL and the encrypted PKCE verifier. Single use (deleted by the
   * callback that consumes it) and short-lived (15 minutes).
   */
  integrationOAuthFlows: 'integration-oauth-flows',
  /**
   * What a user's new chats of an app start with (#2923): the integrations
   * switched on, web search and the scope per integration. One document per
   * (user, app), keyed `ip_<hash(userId)>__<appId>` and owned by the user. A
   * chat keeps its own copy in its settings; scheduled tasks and workflows
   * keep theirs, and nothing reads this one but a new chat.
   */
  integrationPreferences: 'integration-preferences',
  /**
   * Users' requests for catalog integrations (#2926), one document per
   * (user, definition), keyed `ireq_<hash>` and owned by the requester, so
   * "one open request per user and definition" is a create-only write.
   */
  integrationRequests: 'integration-requests',
  /**
   * Definitions an admin declined and hid from the users' catalog view, one
   * marker per definition, keyed `ihid_<hash>`.
   */
  integrationRequestsHidden: 'integration-requests-hidden',
  /**
   * Approval requests of automatic model routing: a person whose message was
   * blocked asks an admin to approve a model for one chat and shares a frozen
   * copy of the chat. One document per (user, chat), keyed `rrev_<hash>` and
   * owned by the requester; the shared copy is deleted on withdrawal and some
   * days after the decision.
   */
  routingReviews: 'routing-reviews',
  /**
   * What the website corpus sizer crawled for a user, keyed by corpus id and
   * owned by the user: the document holds the settings and the progress, the
   * blobs of the same namespace the URL list (`<id>__urls`) and the extracted
   * pages, one blob per crawl batch (`<id>__pages__<n>`). Short-lived: a corpus
   * is a working copy for one sizing and is removed after its retention time.
   */
  websiteCorpora: 'website-corpora',
  /**
   * The websites the Website Corpus may reach on the company network, one
   * document per host: a user's request for it, an admin's approval or
   * refusal, or a host an admin added directly. Keyed by a hash of the host,
   * so one host is one document however many users ask for it, and owned by
   * the first requester (or the admin who added it).
   */
  websiteCorpusDomains: 'website-corpus-domains',
  /**
   * Evidence records of chat answers (#3687): one document per stored answer,
   * keyed `<scope(chatId)>__<scope(messageId)>` so all evidence of a chat is
   * one prefix. The content it refers to is in `chat-evidence-content`.
   */
  chatEvidence: 'chat-evidence',
  /**
   * Evidence records of runs without a chat (`/v1` completions, the
   * Responses API without a stored conversation), keyed by run id and owned
   * by the caller. The content is in `run-evidence-content`.
   */
  runEvidence: 'run-evidence',
  /**
   * The cleanups of deleted users that have not finished, one document per
   * user (keyed by the user id): the steps still to run and the ones that
   * failed, so the next start runs them again. Removed once every step ran.
   */
  userCleanups: 'user-cleanups',
  /**
   * Notifications of the notification center: one document per notification,
   * created create-only and never changed, keyed `<inverted time>-<id>` so a
   * listing of one owner's notifications is newest first, and filed under the
   * person it is for. `services/notifications/NotificationStore.js`.
   */
  userNotifications: 'user-notifications',
  /**
   * What each person did with their notifications (read, removed) and the
   * sources they muted: one document per person, keyed by a hash of the id,
   * changed by compare-and-set.
   */
  userNotificationState: 'user-notification-state',
  /**
   * One marker per event that produced a notification, created create-only
   * before the notification: of two workers that see the same event, one
   * writes it. Keyed by a hash of the person and the event, filed under the
   * person.
   */
  notificationDedupe: 'notification-dedupe',
  /**
   * Announcements an admin wrote for everyone or some groups
   * (`services/notifications/AnnouncementStore.js`), one document per
   * announcement, filed under `system`. Who read or hid one is in the
   * reader's `user-notification-state`.
   */
  announcements: 'announcements',
  /**
   * Guardrail evaluation runs (#4433): one document per run (state, progress,
   * scores; offsets and kinds only, never text), and per run one blob
   * `<runId>__items` with the outcome of every text for the drill-down. The
   * newest 50 runs are kept.
   */
  guardrailEvalRuns: 'guardrail-eval-runs',
  /**
   * An admin's own guardrail evaluation sets (#4433): one document per set
   * (name, language, counts, content hash, the wrapped key) and one blob per
   * version of its texts, encrypted (`<setId>__<versionId>`). No person is
   * recorded; who made or changed a set is in the audit log.
   */
  guardrailEvalSets: 'guardrail-eval-sets',
  /**
   * Redaction jobs (#4436): one document per job, filed under its owner
   * (state, counts, the findings with their values, the wrapped key of the
   * job's files). The values are personal data: the document lives only as
   * long as the job (`retentionHours`, 24 by default).
   */
  redactionJobs: 'redaction-jobs',
  /**
   * Translations of uploaded files, one document each, filed under the person
   * who uploaded the file. It holds the file name but no text of the file;
   * that is in the `translation-files` blobs.
   */
  translations: 'translations',
  /**
   * Accessibility repairs of PDFs (`services/documents/accessibility/service/`), one document
   * per upload, filed under the person who uploaded it: its name, its state and counts.
   */
  accessibilityRepairs: 'accessibility-repairs',
  /**
   * The files of a repair, one document each, filed under the same person: its path in the
   * upload, its state and page numbers. Keyed `<repairId>__<number>`.
   */
  accessibilityRepairFiles: 'accessibility-repair-files',
  /**
   * Exports of chats (`services/chatExport/`), one document each, filed under the member of
   * Governance who started it: whose chats, the period, how far it is, and while it is written
   * the password, encrypted. Removed a day after the export ended.
   */
  chatExports: 'chat-exports',
  /**
   * What the members of Governance may read (`services/governance/`), one document per access,
   * filed under the member: whose chats, the reason, the period and the end. Removed when the
   * access is over.
   */
  governanceAccesses: 'governance-accesses',
  /**
   * Fonts an admin uploaded, one document each: what the file says about
   * itself (family, style, weight, size). The file is a `font-files` blob.
   */
  fonts: 'fonts',
  /** One-time import markers, shared by every runtime store that has one. */
  runtimeImports: 'runtime-imports'
});

/**
 * Blob namespaces. Blobs are addressed by `(namespace, key)` on the blob
 * facet and have no owner index, so a declaration here is only what keeps
 * two features from picking the same name.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const BLOB_NAMESPACES = Object.freeze({
  /**
   * Encrypted extracted text of project items, both ownerships, keyed
   * `<projectId>__<itemId>__<versionId>` so a project's blobs are a prefix
   * listing and a re-upload never overwrites.
   */
  projectFiles: 'project-files',
  /**
   * Payloads of uploaded chat and scheduled-task files: extracted text
   * (`<key>.txt`), page texts (`<key>.pages`) and optional original binary
   * (`<key>.bin`), kept as
   * separate blobs so original binaries can expire or be evicted under quota
   * pressure without losing the extracted text needed for multi-turn chat and
   * replay.
   */
  chatFiles: 'chat-files',
  /**
   * Content an evidence record refers to (system prompts, messages, tool
   * definitions, tool arguments and results): one pack per answer under
   * `<scope(chatId)>__<scope(messageId)>`, a JSON object `{ sha256: item }`.
   */
  chatEvidenceContent: 'chat-evidence-content',
  /** The same for runs without a chat: one pack under `<scope(runId)>__<scope(runId)>`. */
  runEvidenceContent: 'run-evidence-content',
  /**
   * The originals a chat's compaction checkpoints condensed, one blob per
   * result under `<chatId>__r<n>`: what `recall_tool_result` reads in a later
   * turn. They go with the chat's checkpoints.
   */
  chatCheckpointResults: 'chat-checkpoint-results',
  /**
   * The files of a redaction job (#4436): the original, the findings, the
   * result and the label map, `<jobId>__<name>__<version>`, each encrypted
   * with the job's data key. Deleted with the job.
   */
  redactionFiles: 'redaction-files',
  /**
   * What belongs to a translation (`translations`): the uploaded file, its
   * texts, their translations and the result. Keyed `<id>__<name>`.
   */
  translationFiles: 'translation-files',
  /**
   * What belongs to a file of a repair (`accessibility-repair-files`): the uploaded PDF, the
   * repaired one, and its structure with all its texts. Keyed `<repairId>__<number>__<name>`.
   */
  accessibilityRepairContents: 'accessibility-repair-contents',
  /**
   * The ZIP files of an export of chats (`chat-exports`), encrypted with its password and cut
   * into pieces: `<exportId>__<file>__<number>`. Deleted with the export.
   */
  chatExportFiles: 'chat-export-files',
  /** The files of the uploaded fonts (`fonts`), under the same key. */
  fontFiles: 'font-files'
});

/**
 * Blob namespace a blob backend keeps for itself: the key check object of the
 * encrypting blob store (`_ihub/keycheck`) and the objects a start-up or
 * health probe writes and removes (`_ihub/probe-<uuid>`). No feature stores
 * blobs here, and a copy between backends leaves it out.
 */
export const INTERNAL_BLOB_NAMESPACE = '_ihub';

/**
 * Every namespace a feature writes blobs to: the `BLOB_NAMESPACES` plus the
 * two whose blobs share the name of their documents (`artifacts`,
 * `website-corpora`, declared in `RUNTIME_NAMESPACES`). A tool that walks all
 * blobs reads this list: the copy between backends, the conversion to
 * encrypted blobs, the start-up check for blobs left on the previous backend.
 * A blob store itself accepts any valid namespace and never consults it, so a
 * feature that adds a blob namespace adds it here too.
 *
 * @type {ReadonlyArray<string>}
 */
export const STORED_BLOB_NAMESPACES = Object.freeze([
  ...Object.values(BLOB_NAMESPACES),
  RUNTIME_NAMESPACES.artifacts,
  RUNTIME_NAMESPACES.websiteCorpora,
  RUNTIME_NAMESPACES.guardrailEvalRuns,
  RUNTIME_NAMESPACES.guardrailEvalSets
]);

/**
 * Namespaces whose listings are by the first N `__`-separated segments of the
 * key, and N for each. Applies to the documents and the blobs of a namespace
 * of that name alike.
 *
 * A listing in these namespaces asks for one scope at a time — the files of
 * one chat (`<scopeType>__<scopeId>__`), the artifacts of one run, the blobs of
 * one project (`<projectId>__`) — and a provider may keep an index by that
 * leading part of the key so such a listing does not have to look at every
 * key of the namespace. Results are the same with or without it: a listing
 * still returns exactly the keys starting with the prefix.
 *
 * The filesystem provider keeps that index (`.prefixes/<partition>/<key>`
 * marker files, migration V250 built them for existing data). Changing a
 * number here, or adding a namespace that already holds data, needs a new
 * migration that builds the markers for what is stored, or scoped listings
 * miss it.
 *
 * @type {Readonly<Record<string, number>>}
 */
export const KEY_PREFIX_SEGMENTS = Object.freeze({
  /** `<scopeType>__<scopeId>__<fileId>`, blobs `<…>.txt` / `.pages` / `.bin`. */
  'chat-files': 2,
  /** `<scopeType>__<scopeId>__<artifactId>`, documents and blobs. */
  artifacts: 2,
  /** Blobs `<projectId>__<itemId>__<versionId>`, listed per project and per item. */
  'project-files': 1,
  /** `<scope(chatId)>__<scope(messageId)>`: the evidence documents of one chat. */
  'chat-evidence': 1,
  /** `<scope(chatId)>__<scope(messageId)>`: the evidence packs of one chat. */
  'chat-evidence-content': 1,
  /** `<scope(runId)>__<scope(runId)>`: the evidence pack of one run. */
  'run-evidence-content': 1,
  /** `<chatId>__r<n>`: the originals of one chat's compaction checkpoints. */
  'chat-checkpoint-results': 1,
  'translation-files': 1,
  'accessibility-repair-files': 1,
  'accessibility-repair-contents': 1,
  'chat-export-files': 1,
  /** `<runId>__<epoch>` and `<runId>__stop`: the claims of one job. */
  'run-claims': 1,
  /** `<scope>__<seq>` (scope `q_<hash>`): the versions of one principal's quota record. */
  'run-admission': 1,
  /** `<agentId>__<digest of the person>__<chatId>`: one person's chats of one agent. */
  'agent-chats-by-person': 2
});

/**
 * Namespace names in ascending order — what a provider reports as
 * `getCapabilities().rawNamespaces`.
 *
 * @type {ReadonlyArray<string>}
 */
export const RAW_NAMESPACE_NAMES = Object.freeze(Object.keys(CONFIG_NAMESPACES).sort());

/** Directory (as declared) → namespace, for the path → (ns, key) direction. */
const NAMESPACE_BY_DIR = new Map(
  Object.entries(CONFIG_NAMESPACES).map(([ns, descriptor]) => [descriptor.dir, ns])
);

/**
 * The declaration for a namespace, or null when it is not raw.
 *
 * `Object.hasOwn` rather than a plain property read: namespace names reach
 * this from callers, and `CONFIG_NAMESPACES['constructor']` would otherwise
 * answer with something that is not a declaration at all.
 *
 * @param {string} ns - Namespace name
 * @returns {RawNamespace|null} The declaration, or null
 */
export function getRawNamespace(ns) {
  if (typeof ns !== 'string' || !Object.hasOwn(CONFIG_NAMESPACES, ns)) return null;
  return CONFIG_NAMESPACES[ns];
}

/**
 * The contents-relative path of one raw document.
 *
 * @param {string} ns - Raw namespace name
 * @param {string} key - Document key
 * @returns {string} Path relative to `contents/`, e.g. `apps/chat.json`
 * @throws {StorageError} Code `UNKNOWN_NAMESPACE` when `ns` is not declared raw
 * @throws {InvalidKeyError} When `key` is not a safe id
 */
export function rawRelPath(ns, key) {
  const descriptor = getRawNamespace(ns);
  if (!descriptor) {
    throw new StorageError(`Not a raw storage namespace: ${String(ns).slice(0, 64)}`, {
      code: 'UNKNOWN_NAMESPACE'
    });
  }
  if (!isValidId(key)) {
    throw new InvalidKeyError(`Invalid storage key: ${String(key).slice(0, 64)}`);
  }
  return `${descriptor.dir}/${key}${RAW_DOC_EXT}`;
}

/**
 * The `(ns, key)` pair a contents-relative path addresses, or null when the
 * path is not a raw document.
 *
 * Null is the ordinary answer for a path that is simply not one of these —
 * a page body, a `.md` source, a file two levels deep in a namespace — so
 * callers branch on it instead of catching.
 *
 * @param {string} relPath - Path relative to `contents/`, e.g. `config/platform.json`
 * @returns {{ns: string, key: string}|null} The pair, or null
 */
export function parseRawRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) return null;
  // Windows separators and a leading `./` are both shapes callers pass; every
  // other oddity (absolute paths, `..`) falls out below because no declared
  // directory can match it.
  const normalized = relPath.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!normalized.endsWith(RAW_DOC_EXT)) return null;
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  const ns = NAMESPACE_BY_DIR.get(normalized.slice(0, lastSlash));
  if (!ns) return null;
  const key = normalized.slice(lastSlash + 1, -RAW_DOC_EXT.length);
  if (!isValidId(key)) return null;
  return { ns, key };
}

export default CONFIG_NAMESPACES;
