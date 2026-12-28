// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * ExecutionRegistry — the per-user index of workflow and agent executions.
 *
 * The API is the one every caller already uses; what changed is where the
 * records live. They used to be a per-process `Map` flushed, in whole, to
 * `contents/data/workflow-state/execution-registry.json` by a debounced
 * non-atomic `writeFile`. That store lost data four different ways: each
 * worker rewrote the entire file from its own partial map (last writer wins),
 * a concurrent reader could read a torn file, the debounce timer was reset by
 * every node-start so a fast workflow never flushed, and the boot rescan in
 * every worker marked as `failed` the very runs another worker was resuming.
 *
 * Records now live in the shared `runs` namespace as one document each, via
 * {@link RunSummaryRepository}. One document per execution is atomic, indexed
 * by its owning principal, and visible to every worker — so a run started on
 * worker 2 finally shows up in `my-executions` served by worker 1.
 *
 * Two consequences shape the code below.
 *
 * **Reads are async.** A read-through cache that answered synchronously would
 * re-create the per-worker staleness this change exists to remove, so `get`,
 * `getByUser`, `getAll`, `getActive`, `list`, `getStats` and
 * `getPendingCheckpoints` all return promises. They never reject: a storage
 * failure degrades to what this process knows.
 *
 * **Writes stay synchronous to call.** Every writer in the engine, the
 * workflow runner and the routes calls `register`/`updateStatus` without
 * awaiting and ignores the result, and those calls sit on hot paths (one per
 * node start). They keep that shape: the record is updated in memory and the
 * document write is queued, serialized per execution so a status patch can
 * never overtake the create that must precede it. `setArchived` and `remove`
 * are the exceptions — their results are an HTTP response body and a
 * delete-then-list, so they are awaited.
 *
 * The in-memory map is no longer the store. It holds only executions this
 * process is currently running: an entry is dropped once its terminal status
 * has been persisted, so the map is bounded by concurrency instead of growing
 * for the life of the process. While an entry is there it wins over the
 * document, because this process is the one driving that execution and its
 * queued write may not have landed yet.
 *
 *
 * @module services/workflow/ExecutionRegistry
 */
import logger from '../../utils/logger.js';
import { actorLogFields } from '../../telemetry/identity.js';
import { WorkflowStatus } from './StateManager.js';
import { getRunSummaryRepository } from '../runtime/RunSummaryRepository.js';
import runLog from '../loop/RunLog.js';
import { resolvePrincipal } from '../loop/runIdentity.js';
import { getWorkflowStateRepository } from './WorkflowStateRepository.js';

const COMPONENT = 'ExecutionRegistry';

/** Principal prefix that marks an execution as an agent run. */
const AGENT_PRINCIPAL_PREFIX = 'agent:';

/**
 * Execution ids of planner-spawned sub-workflows.
 *
 * A child is part of its parent's run, never an entry in its own right: the
 * agent run list drops them by this prefix and the workflow UI has no page for
 * them. They are filtered out here rather than at each consumer because the
 * ledger now writes a summary for every execution the engine starts, children
 * included — without this filter they would appear in the admin execution list
 * and in its counts, which they never did.
 */
const CHILD_EXECUTION_PREFIX = 'wf-child-';

/**
 * Marker recording that the one-time recovery of executions that exist only
 * as a stored state has completed (see {@link ExecutionRegistry#loadFromDisk}).
 */
export const REGISTRY_BACKFILL_MARKER = 'execution-registry-backfill';

/**
 * Run kinds this registry owns. The `runs` namespace also holds chat and
 * inference runs written by the ledger; those are not executions and must
 * never reach a workflow listing.
 */
const EXECUTION_KINDS = new Set(['workflow', 'agent']);

/**
 * How long a namespace scan's result is reused.
 *
 * Short enough that a listing is never visibly stale — the caller's own runs
 * are re-merged from memory on every call regardless — and long enough that a
 * burst of requests costs one walk of the `runs` namespace instead of one
 * each. That is what makes `GET /api/workflows/my-executions` safe to leave
 * open to every signed-in user.
 */
const EXECUTION_SCAN_TTL_MS = 5000;

/** Statuses after which an execution stops changing. */
const TERMINAL_STATUSES = new Set([
  WorkflowStatus.COMPLETED,
  WorkflowStatus.FAILED,
  WorkflowStatus.CANCELLED
]);

/** Statuses the `getActive()` listing reports. */
const ACTIVE_STATUSES = new Set([WorkflowStatus.RUNNING, WorkflowStatus.PAUSED]);

/**
 * The ledger's terminal vocabulary in the registry's terms.
 *
 * The two stores now share one document per execution and they name the same
 * outcomes differently: an execution that fails is `failed` to the workflow
 * engine and `error` to the ledger, and a cancelled one is `cancelled` and
 * `aborted` respectively. Whichever of the two writes the run's end last, a
 * consumer of this registry — the executions list, its status filter, the
 * badge in the UI — must see the workflow vocabulary it has always seen.
 *
 * The translation is on read only. The stored value is left as whichever
 * writer set it, so a ledger listing still reads the ledger's own words back.
 */
const LEDGER_STATUS_ALIASES = {
  error: WorkflowStatus.FAILED,
  aborted: WorkflowStatus.CANCELLED
};

/**
 * Whether a run summary is an execution this registry lists.
 *
 * @param {Object} summary - Run summary from the repository.
 * @returns {boolean}
 */
function isExecutionSummary(summary) {
  if (!summary || typeof summary.runId !== 'string') return false;
  if (!EXECUTION_KINDS.has(summary.kind)) return false;
  return !summary.runId.startsWith(CHILD_EXECUTION_PREFIX);
}

/**
 * The run kind implied by an execution's principal, derived the way every
 * authorization check already derives it.
 *
 * @param {string} userId - Owning principal.
 * @returns {'agent'|'workflow'}
 */
function executionKind(userId) {
  return typeof userId === 'string' && userId.startsWith(AGENT_PRINCIPAL_PREFIX)
    ? 'agent'
    : 'workflow';
}

/**
 * The registry's contribution to a run summary.
 *
 * Every registry write sends the whole projection rather than just the field
 * that changed. The ledger writes a summary for the same run id at `run/start`
 * and that write is a replace, so a registry write that carried only its delta
 * could leave the record without a workflow name or an owner if the two
 * crossed. Sending the projection each time means the next status update
 * repairs the record, and since the projection omits every ledger-owned field
 * (`identityMode`, `parentRunId`, `model`, `usage`, `finishReason`, `refs`) a
 * merge in the other direction loses nothing either.
 *
 * `ownerId` and `anonymous` are **not** here, and that is the point: they are
 * seeded once on create (see `register`) and never sent again. The registry
 * used to write `ownerId: execution.userId` on every write, and since it is
 * the last writer, a ledger running in `pseudonymized` mode — which had
 * already resolved the principal to a salted hash — ended up with a document
 * carrying the raw user id under `identityMode: 'pseudonymized'`. The raw id
 * was then persisted in the namespace that mode exists to keep it out of, and
 * the owner marker for the hash was retired, so listing by the principal id
 * that appears in the run's own events returned nothing.
 *
 * When the registry does seed the pair, `anonymous` is false: an execution is
 * authorized against the user id the workflow routes compare, and on an
 * installation with anonymous access that id is the shared string `anonymous`.
 * Recording the run as anonymous would take it out of its own owner's
 * execution list.
 *
 * @param {Object} execution - Registry record.
 * @returns {Object} Fields to merge into the run summary.
 */
function toSummaryFields(execution) {
  return {
    runId: execution.executionId,
    kind: executionKind(execution.userId),
    source: execution.source,
    status: execution.status,
    startedAt: execution.startedAt,
    updatedAt: execution.updatedAt,
    endedAt: execution.completedAt,
    workflowId: execution.workflowId,
    workflowName: execution.workflowName,
    currentNode: execution.currentNode,
    pendingCheckpoint: execution.pendingCheckpoint,
    inputPreview: execution.inputPreview,
    models: execution.models,
    triggeredBy: execution.triggeredBy,
    archived: execution.archived,
    ...(execution.usage ? { usage: ledgerUsageOf(execution.usage) } : {}),
    ...(execution.leftOut ? { leftOut: execution.leftOut } : {}),
    ...(execution.waits ? { waits: execution.waits } : {})
  };
}

/** What an execution used, in the words of a run summary's `usage`. */
function ledgerUsageOf({ inputTokens, outputTokens, toolCalls }) {
  return {
    promptTokens: inputTokens,
    completionTokens: outputTokens,
    totalTokens: inputTokens + outputTokens,
    toolCalls
  };
}

/** What a run used, from its summary; null when it is not known. */
function usageOfSummary(usage) {
  if (!usage) return null;
  return {
    inputTokens: usage.promptTokens || 0,
    outputTokens: usage.completionTokens || 0,
    toolCalls: usage.toolCalls || 0
  };
}

/**
 * The document written when an execution has no summary yet.
 *
 * `refs.executionId` and the `(ownerId, anonymous)` pair are added only here,
 * for the same reason: on an update both would replace what the ledger has
 * already resolved — the richer reference set (chat id, profile id, workflow
 * id), and the principal, which in `pseudonymized` mode is a salted hash the
 * registry does not have. This is a create, so there is nothing to overwrite
 * and a summary with no principal would belong to nobody.
 *
 * @param {Object} execution - Registry record.
 * @returns {Object} A complete run summary.
 */
function toNewSummary(execution) {
  return {
    ...toSummaryFields(execution),
    ownerId: execution.userId,
    anonymous: false,
    refs: { executionId: execution.executionId }
  };
}

/**
 * The registry record a caller sees, rebuilt from a stored run summary.
 *
 * The vocabularies differ by three names — `runId`/`executionId`,
 * `ownerId`/`userId`, `endedAt`/`completedAt` — and every consumer of this
 * class speaks the registry's, so the translation happens here and nowhere
 * else.
 *
 * @param {Object} summary - Run summary from the repository.
 * @returns {Object} Registry record.
 */
function fromSummary(summary) {
  return {
    executionId: summary.runId,
    userId: summary.ownerId || 'unknown',
    workflowId: summary.workflowId || 'unknown',
    workflowName: summary.workflowName || { en: summary.workflowId || 'Unknown Workflow' },
    status: LEDGER_STATUS_ALIASES[summary.status] || summary.status || WorkflowStatus.PENDING,
    startedAt: summary.startedAt || null,
    updatedAt: summary.updatedAt || summary.startedAt || null,
    currentNode: summary.currentNode ?? null,
    pendingCheckpoint: summary.pendingCheckpoint ?? null,
    completedAt: summary.endedAt ?? null,
    // Left null rather than defaulted: the agent run list treats a record
    // with no source as "cannot tell, keep it", which is what an execution
    // recovered from a checkpoint has always been.
    source: summary.source ?? null,
    inputPreview: summary.inputPreview ?? null,
    models: Array.isArray(summary.models) ? [...summary.models] : [],
    triggeredBy: summary.triggeredBy ?? null,
    // A chat-launched run's chat, from the refs its ledger run was started with.
    chatId: typeof summary.refs?.chatId === 'string' ? summary.refs.chatId : null,
    appId: typeof summary.refs?.appId === 'string' ? summary.refs.appId : null,
    // Only the new engine names the definition a run executes, so the hash
    // tells its runs apart from the old engine's (the legacy label).
    engine: typeof summary.refs?.definitionHash === 'string' ? 'v2' : null,
    archived: summary.archived === true,
    usage: usageOfSummary(summary.usage),
    // The items a finished run left out (`v2/plan.js#leftOutOf`).
    leftOut: summary.leftOut ?? null
  };
}

/**
 * Order executions newest first, the order every consumer of this registry
 * has always presented.
 *
 * @param {Object} a - Registry record.
 * @param {Object} b - Registry record.
 * @returns {number}
 */
function byStartedAtDesc(a, b) {
  return new Date(b.startedAt) - new Date(a.startedAt);
}

/**
 * Apply `offset` then `limit`, treating a missing or non-positive limit as
 * "everything from the offset" — the behaviour the listings have always had.
 *
 * @param {Object[]} records - Sorted records.
 * @param {Object} filters - Filters carrying `limit` / `offset`.
 * @returns {Object[]}
 */
function paginate(records, filters) {
  let out = records;
  if (filters.offset && filters.offset > 0) out = out.slice(filters.offset);
  if (filters.limit && filters.limit > 0) out = out.slice(0, filters.limit);
  return out;
}

/**
 * Count executions the way the admin overview presents them.
 *
 * The shape is load-bearing — the admin UI reads `totalExecutions`,
 * `totalUsers` and `byStatus` directly.
 *
 * @param {Object[]} executions - Registry records.
 * @returns {{totalExecutions: number, totalUsers: number, byStatus: Object}}
 */
function summarize(executions) {
  const byStatus = {};
  const users = new Set();
  for (const execution of executions) {
    byStatus[execution.status] = (byStatus[execution.status] || 0) + 1;
    if (execution.userId) users.add(execution.userId);
  }
  return {
    totalExecutions: executions.length,
    totalUsers: users.size,
    byStatus
  };
}

/**
 * ExecutionRegistry tracks all workflow executions by user for listing and
 * recovery, backed by the shared `runs` namespace.
 *
 * @example
 * const registry = new ExecutionRegistry();
 *
 * registry.register('wf-exec-123', {
 *   userId: 'user-1',
 *   workflowId: 'workflow-1',
 *   workflowName: { en: 'Research Workflow' },
 *   status: 'running',
 *   startedAt: new Date().toISOString()
 * });
 *
 * const userExecutions = await registry.getByUser('user-1');
 */
export class ExecutionRegistry {
  /**
   * Creates a new ExecutionRegistry instance
   * @param {Object} [options] - Configuration options
   * @param {import('./WorkflowStateRepository.js').WorkflowStateRepository} [options.states]
   *   Workflow states that {@link ExecutionRegistry#loadFromDisk} recovers from;
   *   the shared, provider-backed repository when omitted.
   * @param {import('../runtime/RunSummaryRepository.js').RunSummaryRepository} [options.summaries]
   *   Repository to store records in. Injected by tests; by default the
   *   process-wide one is resolved per call, so a registry constructed before
   *   storage came up still uses it once it has.
   * @param {Object} [options.logger] - Logger; defaults to the shared one.
   */
  constructor(options = {}) {
    /**
     * Executions this process is currently running. Not the store: entries
     * are dropped once their terminal status has been persisted.
     * @type {Map<string, Object>}
     * @private
     */
    this.executions = new Map();

    /**
     * Last namespace scan, held for {@link EXECUTION_SCAN_TTL_MS}. The local
     * executions are *not* in here — they are merged on every read, so this
     * memo can never make a caller's own run look stale.
     * @type {{at: number, records: Array<[string, Object]>}|null}
     * @private
     */
    this._scanCache = null;

    /**
     * The scan currently running, so concurrent callers share one walk rather
     * than starting one each.
     * @type {Promise<Object[]>|null}
     * @private
     */
    this._scanInFlight = null;

    /**
     * User to executions mapping over {@link ExecutionRegistry#executions}.
     * @type {Map<string, Set<string>>}
     * @private
     */
    this.userExecutions = new Map();

    /**
     * Injected workflow state repository, or null for the shared one
     * @type {import('./WorkflowStateRepository.js').WorkflowStateRepository|null}
     * @private
     */
    this._states = options.states || null;

    /**
     * Injected repository, or null to resolve the shared one per call
     * @type {import('../runtime/RunSummaryRepository.js').RunSummaryRepository|null}
     * @private
     */
    this._summaries = options.summaries || null;

    /**
     * Tail of the pending write chain per execution, so writes for one
     * execution apply in the order they were made
     * @type {Map<string, Promise<void>>}
     * @private
     */
    this._writes = new Map();

    /**
     * Whether the last checkpoint scan saw every state and could decide each
     * one, which is what lets {@link ExecutionRegistry#loadFromDisk} record
     * the backfill as done.
     * @type {boolean}
     * @private
     */
    this._lastScanComplete = false;

    /** @private */
    this.logger = options.logger || logger;
  }

  /**
   * The repository records are stored in.
   *
   * @returns {import('../runtime/RunSummaryRepository.js').RunSummaryRepository}
   * @private
   */
  _repo() {
    return this._summaries || getRunSummaryRepository();
  }

  /**
   * Queue a document write behind the ones already pending for this
   * execution.
   *
   * Serializing per execution is what makes the synchronous writer API safe:
   * `register()` and the `updateStatus()` that follows it milliseconds later
   * are both fire-and-forget, and a status patch that overtook the create
   * would find no document and be dropped.
   *
   * @param {string} executionId - Execution the write belongs to.
   * @param {() => Promise<unknown>} fn - The write.
   * @returns {Promise<void>} Settles when this write has been attempted.
   * @private
   */
  _enqueue(executionId, fn) {
    const previous = this._writes.get(executionId) || Promise.resolve();
    const next = previous.then(fn).then(
      () => undefined,
      error => {
        this.logger.warn('Failed to persist execution record', {
          component: COMPONENT,
          executionId,
          error: error.message
        });
      }
    );
    this._writes.set(executionId, next);
    void next.then(() => {
      if (this._writes.get(executionId) === next) this._writes.delete(executionId);
    });
    return next;
  }

  /**
   * Wait for the queued document writes to settle.
   *
   * Only the writes queued so far: awaiting a chain that keeps growing under
   * load would never settle.
   *
   * @param {string} [executionId] - One execution, or every pending write.
   * @returns {Promise<void>}
   */
  async flushWrites(executionId) {
    if (executionId) {
      await (this._writes.get(executionId) || Promise.resolve());
      return;
    }
    await Promise.all([...this._writes.values()]);
  }

  /**
   * Track an execution in the in-process map.
   *
   * @param {Object} execution - Registry record.
   * @private
   */
  _track(execution) {
    this.executions.set(execution.executionId, execution);
    if (!this.userExecutions.has(execution.userId)) {
      this.userExecutions.set(execution.userId, new Set());
    }
    this.userExecutions.get(execution.userId).add(execution.executionId);
  }

  /**
   * Stop tracking an execution in the in-process map.
   *
   * @param {string} executionId - Execution identifier.
   * @returns {boolean} True when it was tracked.
   * @private
   */
  _untrack(executionId) {
    const execution = this.executions.get(executionId);
    if (!execution) return false;
    const userSet = this.userExecutions.get(execution.userId);
    if (userSet) {
      userSet.delete(executionId);
      if (userSet.size === 0) this.userExecutions.delete(execution.userId);
    }
    this.executions.delete(executionId);
    return true;
  }

  /**
   * Merge the executions this process is running into a set read from the
   * store, letting the local copy win.
   *
   * The local copy is only ever present for an execution this process is
   * driving, and its queued write may not have landed yet — so it is the more
   * recent of the two, and it is what keeps a run visible in the listing taken
   * immediately after it was started.
   *
   * @param {Map<string, Object>} records - Records read from the store.
   * @param {(execution: Object) => boolean} [predicate] - Which local
   *   executions belong in this listing.
   * @returns {Object[]} The merged records.
   * @private
   */
  _mergeLocal(records, predicate) {
    for (const execution of this.executions.values()) {
      if (predicate && !predicate(execution)) continue;
      records.set(execution.executionId, { ...execution });
    }
    return [...records.values()];
  }

  /**
   * Every execution in the store, plus the ones this process is running.
   *
   * This is a scan of the `runs` namespace, and the docstring here used to say
   * it was "administrator-initiated rather than per-request". That was wrong:
   * `GET /api/workflows/my-executions` (and, until the Agent Factory was
   * removed, `GET /api/agents/runs`) reaches it for any signed-in user. A
   * namespace-sized scan was therefore something a signed-in user could ask
   * for as often as they liked.
   *
   * The scan itself cannot be narrowed. What separates an execution from the
   * chat and inference runs sharing the namespace is the stored `kind` field,
   * not the key and not the owner: a key prefix would hide executions
   * (the engine's `start` accepts a caller-supplied `executionId`, and the
   * legacy registry holds arbitrary ids), and the owner index cannot help
   * because a summary's `ownerId` is `agent:<profileId>` while the question a
   * non-admin asks is "runs *I* triggered".
   *
   * So the repetition is what is bounded here rather than the scan: results
   * are held briefly and concurrent callers share one in-flight walk. A burst
   * of requests costs one scan instead of one each. The first scan is still
   * O(N) — the fix for that is an index on the discriminator, which is a
   * change to the stored shape.
   *
   * @returns {Promise<Object[]>} Registry records, unsorted.
   * @private
   */
  async _allExecutions() {
    const now = Date.now();
    if (this._scanCache && now - this._scanCache.at < EXECUTION_SCAN_TTL_MS) {
      // Re-merge the local executions: they change in this process between
      // scans, and serving a stale view of *our own* runs would be a
      // regression against the in-memory registry this replaced.
      return this._mergeLocal(new Map(this._scanCache.records));
    }
    if (this._scanInFlight) return this._scanInFlight;

    this._scanInFlight = this._scanExecutions()
      .then(records => {
        this._scanCache = { at: Date.now(), records: [...records] };
        return this._mergeLocal(new Map(records));
      })
      .finally(() => {
        this._scanInFlight = null;
      });
    return this._scanInFlight;
  }

  /**
   * The store half of {@link ExecutionRegistry#_allExecutions}, without the
   * local merge or the memo — split out so the memo has one thing to hold.
   *
   * @returns {Promise<Map<string, Object>>} Records by execution id.
   * @private
   */
  async _scanExecutions() {
    const records = new Map();
    try {
      // `match` runs inside the repository's scan, so the bound counts
      // executions rather than documents: the `runs` namespace is shared
      // with every chat and inference run the ledger records, and those
      // sort before `wf-exec-…`.
      const page = await this._repo().listAll({ match: isExecutionSummary });
      for (const summary of page.items) {
        records.set(summary.runId, fromSummary(summary));
      }
    } catch (error) {
      this.logger.warn('Could not read executions from storage; reporting local runs only', {
        component: COMPONENT,
        error: error.message
      });
    }
    return records;
  }

  /**
   * Registers a new workflow execution
   *
   * Returns immediately; the document write is queued. Every caller today
   * ignores the return value and none of them awaits, so making this async
   * would silently turn a dropped write into an unhandled rejection on a hot
   * path.
   *
   * @param {string} executionId - Unique execution identifier
   * @param {Object} metadata - Execution metadata
   * @param {string} metadata.userId - User who started the execution
   * @param {string} metadata.workflowId - Workflow definition ID
   * @param {Object} metadata.workflowName - Localized workflow name
   * @param {string} metadata.status - Execution status
   * @param {string} metadata.startedAt - ISO timestamp when execution started
   * @param {string} [metadata.source] - How the run was launched
   * @param {string} [metadata.inputPreview] - Sanitized preview of the input
   * @param {string[]} [metadata.models] - Models the workflow may use
   * @param {Object} [metadata.triggeredBy] - Human who initiated the run
   * @param {string} [metadata.engine] - `v2` for a run of the new engine; without it the
   *   workflow id decides, and an id nobody stores (a plan, a personal workflow) reads as legacy
   * @param {string} [metadata.chatId] - Chat a chat-launched run belongs to
   * @param {string} [metadata.appId] - App of that chat
   * @returns {Object} The registered execution metadata
   *
   * @example
   * registry.register('wf-exec-123', {
   *   userId: 'user-1',
   *   workflowId: 'research-workflow',
   *   workflowName: { en: 'Research Assistant' },
   *   status: 'running',
   *   startedAt: new Date().toISOString()
   * });
   */
  register(executionId, metadata) {
    const {
      userId,
      workflowId,
      workflowName,
      status,
      startedAt,
      source,
      inputPreview,
      models,
      triggeredBy,
      chatId,
      appId,
      engine
    } = metadata;

    if (!executionId) {
      throw new Error('executionId is required');
    }

    if (!userId) {
      throw new Error('userId is required');
    }

    if (!workflowId) {
      throw new Error('workflowId is required');
    }

    const execution = {
      executionId,
      userId,
      workflowId,
      workflowName: workflowName || { en: workflowId },
      status: status || WorkflowStatus.PENDING,
      startedAt: startedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      currentNode: null,
      pendingCheckpoint: null,
      completedAt: null,
      source: source || 'ui',
      inputPreview: inputPreview || null,
      models: Array.isArray(models) ? models : [],
      // Human who initiated the run — used by per-user authorization on
      // the list/detail/artifact endpoints. Separate from `userId` which
      // is the service-account principal for agent runs.
      triggeredBy: triggeredBy && typeof triggeredBy === 'object' ? triggeredBy : null,
      // The chat a chat-launched run belongs to. Stored by the ledger, on the
      // run's `refs` (see `fromSummary`).
      chatId: typeof chatId === 'string' && chatId ? chatId : null,
      appId: typeof appId === 'string' && appId ? appId : null,
      // The engine that runs it. Not stored: a stored run is told by the
      // definition hash the ledger keeps (see `fromSummary`).
      engine: engine === 'v2' ? 'v2' : null,
      archived: false,
      // What it used in all, once it ended (`updateStatus`).
      usage: null
    };

    this._track(execution);

    this.logger.info('Registered execution', {
      component: COMPONENT,
      executionId,
      // The run's owner: a person, or an `agent:<id>` principal (logged by kind).
      ...actorLogFields(userId, 'owner'),
      workflowId
    });

    void this._enqueue(executionId, async () => {
      const store = this._repo();
      // One locked upsert, never a read then a replace: the ledger records a
      // summary for the same run id at `run/start` from a queue of its own,
      // and the two chains have no ordering between them. A create fallback
      // that replaced would drop the principal's identity mode, the parent
      // run, the model and the cross-references the ledger carries whenever
      // its write landed in between.
      await store.merge(executionId, toSummaryFields(execution), {
        // Only on create: on a merge these would replace what the ledger
        // already resolved — the richer reference set (chat id, profile id,
        // workflow id), and the principal, which in `pseudonymized` mode is a
        // salted hash the registry does not have and must not overwrite.
        defaults: { refs: { executionId }, ownerId: userId, anonymous: false }
      });
    });

    return { ...execution };
  }

  /**
   * Updates the status of an execution
   *
   * Returns immediately; the document write is queued. An execution this
   * process is not running has no local record, so there is nothing to return
   * — the update still reaches the shared document, which is how the orphan
   * sweeper now marks runs left behind by a previous process.
   *
   * @param {string} executionId - The execution identifier
   * @param {string} status - New status value
   * @param {Object} [updates] - Additional fields to update: `currentNode`,
   *   `pendingCheckpoint`, `usage` (`{ inputTokens, outputTokens, toolCalls }` in all),
   *   `leftOut` (`{ failed, overLimit, total }`, the items a finished run left out),
   *   `waits` (seconds the run waited for each answer of a person)
   * @returns {Object|null} Updated execution, or null when this process is not
   *   running it
   *
   * @example
   * registry.updateStatus('wf-exec-123', 'paused', {
   *   currentNode: 'approval-node',
   *   pendingCheckpoint: { id: 'ckpt-1', message: 'Please approve' }
   * });
   */
  updateStatus(executionId, status, updates = {}) {
    const now = new Date().toISOString();
    const execution = this.executions.get(executionId);
    const terminal = TERMINAL_STATUSES.has(status);

    let fields;
    if (execution) {
      execution.status = status;
      execution.updatedAt = now;
      if (updates.currentNode !== undefined) execution.currentNode = updates.currentNode;
      if (updates.pendingCheckpoint !== undefined) {
        execution.pendingCheckpoint = updates.pendingCheckpoint;
      }
      if (updates.usage !== undefined) execution.usage = updates.usage;
      if (updates.leftOut !== undefined) execution.leftOut = updates.leftOut;
      if (updates.waits !== undefined) execution.waits = updates.waits;
      if (terminal) execution.completedAt = now;
      fields = toSummaryFields(execution);
    } else {
      fields = { status, updatedAt: now };
      if (updates.currentNode !== undefined) fields.currentNode = updates.currentNode;
      if (updates.pendingCheckpoint !== undefined) {
        fields.pendingCheckpoint = updates.pendingCheckpoint;
      }
      if (updates.usage !== undefined) fields.usage = ledgerUsageOf(updates.usage);
      if (updates.leftOut !== undefined) fields.leftOut = updates.leftOut;
      if (updates.waits !== undefined) fields.waits = updates.waits;
      if (terminal) fields.endedAt = now;
    }

    this.logger.debug('Updated execution status', {
      component: COMPONENT,
      executionId,
      status
    });

    void this._enqueue(executionId, async () => {
      const store = this._repo();
      await store.patch(executionId, fields);
      // A finished run is no longer this process's business. Dropping it only
      // after the write lands keeps it visible to a listing taken in between.
      if (terminal) this._untrack(executionId);
    });

    return execution ? { ...execution } : null;
  }

  /**
   * Sets a pending human checkpoint on an execution
   * @param {string} executionId - The execution identifier
   * @param {Object} checkpoint - Checkpoint data
   * @returns {Object|null} Updated execution, or null when this process is not
   *   running it
   */
  setPendingCheckpoint(executionId, checkpoint) {
    return this.updateStatus(executionId, WorkflowStatus.PAUSED, {
      pendingCheckpoint: checkpoint
    });
  }

  /**
   * Clears a pending checkpoint after user response
   * @param {string} executionId - The execution identifier
   * @returns {Object|null} Updated execution, or null when this process is not
   *   running it
   */
  clearPendingCheckpoint(executionId) {
    const now = new Date().toISOString();
    const execution = this.executions.get(executionId);
    if (execution) {
      execution.pendingCheckpoint = null;
      execution.updatedAt = now;
    }
    const fields = execution
      ? toSummaryFields(execution)
      : { pendingCheckpoint: null, updatedAt: now };

    void this._enqueue(executionId, async () => {
      await this._repo().patch(executionId, fields);
    });

    return execution ? { ...execution } : null;
  }

  /**
   * Sets the archived flag on an execution
   *
   * Async because the archive endpoint answers with the updated record, and a
   * finished run is normally not in this process's memory to answer from.
   *
   * @param {string} executionId - The execution identifier
   * @param {boolean} archived - Archive state
   * @returns {Promise<Object|null>} Updated execution or null if not found
   */
  async setArchived(executionId, archived) {
    const now = new Date().toISOString();
    const execution = this.executions.get(executionId);
    if (execution) {
      execution.archived = Boolean(archived);
      execution.updatedAt = now;
    }
    const fields = execution
      ? toSummaryFields(execution)
      : { archived: Boolean(archived), updatedAt: now };

    let stored = null;
    await this._enqueue(executionId, async () => {
      stored = await this._repo().patch(executionId, fields);
    });

    if (execution) return { ...execution };
    return stored ? fromSummary(stored) : null;
  }

  /**
   * Gets an execution by ID
   *
   * The local copy wins, on the same rule the listings use: it exists only
   * while this process is driving the execution, which makes it at least as
   * recent as the document — a status set a moment ago may still be queued.
   *
   * Never rejects: a storage failure falls back to what this process knows,
   * because the callers are authorization checks that must answer with a 403
   * or a 404 rather than a 500.
   *
   * @param {string} executionId - The execution identifier
   * @returns {Promise<Object|null>} Execution metadata or null if not found
   */
  async get(executionId) {
    const local = this.executions.get(executionId);
    if (local) return { ...local };
    try {
      const summary = await this._repo().get(executionId);
      if (isExecutionSummary(summary)) return fromSummary(summary);
    } catch (error) {
      this.logger.warn('Could not read execution from storage', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
    return null;
  }

  /**
   * The owner ids a user's runs may be indexed under.
   *
   * One in `default` and `full` mode, where the ledger records the raw id. Two
   * in `pseudonymized`, where it records a salted hash: the hash, and the raw
   * id for summaries written before the registry stopped overwriting the
   * principal the ledger had resolved.
   *
   * @param {string} userId - Raw user id.
   * @returns {Promise<string[]>} Owner ids to query, most likely first.
   * @private
   */
  async _ownerIdsFor(userId) {
    try {
      const mode = runLog.identityMode();
      if (mode !== 'pseudonymized') return [userId];
      const principal = await resolvePrincipal({ id: userId }, { mode });
      return principal?.id && principal.id !== userId ? [principal.id, userId] : [userId];
    } catch (error) {
      // Resolution is a hash, not a lookup, so a failure here is a
      // configuration problem rather than a transient one. The raw id is the
      // answer for every other mode and the safe one here.
      this.logger.warn('Could not resolve the ledger principal; listing by the raw id', {
        component: COMPONENT,
        error: error.message
      });
      return [userId];
    }
  }

  /**
   * Gets all executions for a specific user
   *
   * @param {string} userId - The user identifier
   * @param {Object} [filters] - Optional filters
   * @param {string} [filters.status] - Filter by status
   * @param {boolean} [filters.includeArchived] - Include archived runs
   * @param {'only'} [filters.archived] - Return only archived runs
   * @param {number} [filters.limit] - Maximum number of results
   * @param {number} [filters.offset] - Skip first N results
   * @returns {Promise<Object[]>} Array of execution metadata, newest first
   *
   * @example
   * const running = await registry.getByUser('user-1', { status: 'running' });
   * const recent = await registry.getByUser('user-1', { limit: 10 });
   */
  async getByUser(userId, filters = {}) {
    const records = new Map();
    if (userId) {
      try {
        const store = this._repo();
        // The owner ids to ask for. The ledger resolves a run's principal in
        // the installation's identity mode, so under `pseudonymized` the
        // summary is owned by a salted hash and the raw id finds nothing.
        // Both are queried rather than only the resolved one: a run whose
        // summary predates the registry leaving the principal alone is still
        // indexed under the raw id, and dropping those would take a user's own
        // history away from them at upgrade.
        for (const ownerId of await this._ownerIdsFor(userId)) {
          // Everything for this owner: the archived rule below is the
          // registry's own tri-state and is applied once, after the local
          // executions have been merged in. `match` narrows inside the scan so
          // the owner's chat runs — which share this namespace and sort before
          // `wf-exec-…` — cannot consume the whole record bound and leave the
          // listing empty.
          const page = await store.listByOwner(ownerId, {
            archived: 'all',
            match: isExecutionSummary
          });
          for (const summary of page.items) {
            records.set(summary.runId, fromSummary(summary));
          }
        }
      } catch (error) {
        this.logger.warn('Could not list executions for user; reporting local runs only', {
          component: COMPONENT,
          ...actorLogFields(userId, 'owner'),
          error: error.message
        });
      }
    }

    let executions = this._mergeLocal(records, execution => execution.userId === userId);

    // Apply archived filter — default hides archived runs.
    if (filters.archived === 'only') {
      executions = executions.filter(e => e.archived === true);
    } else if (!filters.includeArchived) {
      executions = executions.filter(e => e.archived !== true);
    }

    if (filters.status) {
      executions = executions.filter(e => e.status === filters.status);
    }

    executions.sort(byStartedAtDesc);

    return paginate(executions, filters);
  }

  /**
   * Gets all active (running or paused) executions
   * @returns {Promise<Object[]>} Array of active execution metadata
   */
  async getActive() {
    const executions = await this._allExecutions();
    return executions.filter(e => ACTIVE_STATUSES.has(e.status));
  }

  /**
   * Get all executions regardless of status. Callers (e.g. the agent runs
   * listing route) filter by userId / source afterwards.
   * @returns {Promise<Object[]>}
   */
  async getAll() {
    return this._allExecutions();
  }

  /**
   * Gets all executions that are paused with pending checkpoints
   * @returns {Promise<Object[]>} Array of executions awaiting human input
   */
  async getPendingCheckpoints() {
    const executions = await this._allExecutions();
    return executions.filter(e => e.status === WorkflowStatus.PAUSED && e.pendingCheckpoint);
  }

  /**
   * The administrative execution listing: filtered, searched, ordered newest
   * first and paginated, with the statistics that accompany it.
   *
   * One scan serves the page and the counts; the counts describe every
   * execution, not the page.
   *
   * @param {Object} [filters]
   * @param {string} [filters.status] - Keep only this status; `'all'` keeps every status
   * @param {string} [filters.search] - Case-insensitive match on user, workflow name or id
   * @param {number} [filters.limit] - Page size
   * @param {number} [filters.offset] - Records to skip
   * @returns {Promise<{executions: Object[], total: number, stats: Object}>}
   */
  async list(filters = {}) {
    const all = await this._allExecutions();
    let executions = all;

    if (filters.status && filters.status !== 'all') {
      executions = executions.filter(e => e.status === filters.status);
    }

    if (filters.search) {
      const needle = String(filters.search).toLowerCase();
      executions = executions.filter(e => {
        const userId = (e.userId || '').toLowerCase();
        const workflowName =
          typeof e.workflowName === 'object'
            ? Object.values(e.workflowName).join(' ').toLowerCase()
            : (e.workflowName || '').toLowerCase();
        const workflowId = (e.workflowId || '').toLowerCase();
        return (
          userId.includes(needle) || workflowName.includes(needle) || workflowId.includes(needle)
        );
      });
    }

    executions.sort(byStartedAtDesc);

    return {
      executions: paginate(executions, filters),
      total: executions.length,
      stats: summarize(all)
    };
  }

  /**
   * Removes an execution from the registry
   *
   * Async because the delete endpoint answers only once the record is gone —
   * a listing taken right afterwards reads the store, not this process's
   * memory.
   *
   * @param {string} executionId - The execution identifier
   * @returns {Promise<boolean>} True if removed, false if not found
   */
  async remove(executionId) {
    const hadLocal = this._untrack(executionId);

    let removed = false;
    await this._enqueue(executionId, async () => {
      removed = await this._repo().remove(executionId);
    });

    if (hadLocal || removed) {
      this.logger.info('Removed execution from registry', { component: COMPONENT, executionId });
    }
    return hadLocal || removed;
  }

  /**
   * Recovers executions that have a stored checkpoint but no run summary.
   *
   * What this scan covers is a workflow state whose execution has no run
   * summary — a state that was written without one. Recovery is degraded by nature
   * (the checkpoint knows nothing about `source`, `models` or who triggered
   * the run) so it only ever creates a record that does not exist; it never
   * overwrites one.
   *
   * A one-time backfill, not a boot step. Every execution the engine starts
   * gets its summary from `register`, so a state without one is a leftover
   * from before the registry moved into the `runs` namespace (or an import of
   * even older checkpoints). Walking every state on every boot to find those
   * was the bulk of the scheduler-lock owner's boot cost (#3624); a marker
   * records that the walk completed, and later boots skip it.
   *
   * @returns {Promise<void>}
   */
  async loadFromDisk() {
    try {
      const states = this._states || getWorkflowStateRepository();
      if (await states.hasMarker(REGISTRY_BACKFILL_MARKER)) {
        this.logger.info('Registry loaded', {
          component: COMPONENT,
          recoveredFromCheckpoints: 0,
          backfill: 'done earlier'
        });
        return;
      }
      const recovered = await this._scanCheckpointDirectories();
      if (this._lastScanComplete) {
        await states.writeMarker(REGISTRY_BACKFILL_MARKER, { recovered });
      }
      this.logger.info('Registry loaded', {
        component: COMPONENT,
        recoveredFromCheckpoints: recovered
      });
    } catch (error) {
      this.logger.error('Failed to recover executions from checkpoints', {
        component: COMPONENT,
        error
      });
    }
  }

  /**
   * Scans stored workflow states to recover execution metadata
   *
   * Goes through {@link WorkflowStateRepository}.
   *
   * @returns {Promise<number>} How many executions were recovered
   * @private
   */
  async _scanCheckpointDirectories() {
    const states = this._states || getWorkflowStateRepository();
    const { items, truncated } = await states.listSummaries();
    this._lastScanComplete = !truncated;
    if (truncated) {
      this.logger.warn('Workflow state scan hit its bound; recovery is incomplete', {
        component: COMPONENT,
        scanned: items.length
      });
    }

    let recovered = 0;
    for (const { executionId } of items) {
      // A sub-workflow belongs to its parent's run and is never listed.
      if (executionId.startsWith(CHILD_EXECUTION_PREFIX)) continue;
      if (this.executions.has(executionId)) continue;
      // Any summary at all means there is nothing to recover — including the
      // chat-kind summary the ledger writes for a workflow launched from a
      // chat, which `get` does not report as an execution. Asking `get` here
      // re-read those states and counted them as recovered on every boot,
      // while the write below (rightly) never replaced the summary.
      try {
        if (await this._repo().get(executionId)) continue;
      } catch (error) {
        // Unknown is not "absent": leave it for the next boot's backfill.
        this._lastScanComplete = false;
        this.logger.warn('Could not read execution from storage', {
          component: COMPONENT,
          executionId,
          error: error.message
        });
        continue;
      }

      const state = await states.read(executionId);
      if (!state) continue;

      // Only what a checkpoint actually knows. `source`, `inputPreview`,
      // `models` and `triggeredBy` were never recorded in the state and are
      // left unset rather than guessed — a guessed `source` would drop a
      // recovered agent run out of the agent run list.
      const execution = {
        executionId,
        userId: state.data?._workflow?.startedBy || 'unknown',
        workflowId: state.workflowId || 'unknown',
        workflowName: { en: state.workflowId || 'Unknown Workflow' },
        status: state.status || WorkflowStatus.PENDING,
        startedAt: state.createdAt || new Date().toISOString(),
        updatedAt: state.updatedAt || new Date().toISOString(),
        currentNode: state.currentNodes?.[0] || null,
        pendingCheckpoint: state.pendingCheckpoint || null,
        completedAt: state.completedAt || null,
        source: null,
        inputPreview: null,
        models: [],
        triggeredBy: null,
        archived: false
      };

      void this._enqueue(executionId, async () => {
        const store = this._repo();
        // Re-checked under the write queue: a run registered while the scan
        // was reading the state must not be overwritten by the degraded copy
        // the checkpoint yields.
        try {
          if (await store.get(executionId)) return;
          await store.put(toNewSummary(execution));
        } catch (error) {
          this._lastScanComplete = false;
          throw error;
        }
      });
      recovered += 1;

      this.logger.info('Recovered execution from checkpoint', {
        component: COMPONENT,
        executionId,
        status: state.status
      });
    }

    await this.flushWrites();
    return recovered;
  }

  /**
   * Gets statistics about the registry
   * @returns {Promise<{totalExecutions: number, totalUsers: number, byStatus: Object}>}
   */
  async getStats() {
    return summarize(await this._allExecutions());
  }
}

// Singleton instance for application-wide use
let registryInstance = null;

/**
 * Gets the singleton ExecutionRegistry instance
 * @param {Object} [options] - Options for creating the instance
 * @returns {ExecutionRegistry} The registry instance
 */
export function getExecutionRegistry(options = {}) {
  if (!registryInstance) {
    registryInstance = new ExecutionRegistry(options);
  }
  return registryInstance;
}

/**
 * Resets the singleton instance (useful for testing)
 */
export function resetExecutionRegistry() {
  registryInstance = null;
}

export default ExecutionRegistry;
