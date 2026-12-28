// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * RunLog — the append-only ledger underneath every run (concept §5.4).
 *
 * Two layers:
 *   1. In-memory event stream — `append()` always assigns a per-run sequence
 *      number and notifies subscribers synchronously. SSE v2 projections and
 *      tests build on this and work whether or not persistence is on.
 *   2. Persistence — only when `features.runLog` is enabled (ships dark) and
 *      `platform.runLog.enabled !== false`.
 *
 * Everything in the second layer lives in {@link RunLedgerStore}: one run's
 * events are an append-log stream, large payloads are blobs beside it, and run
 * summaries are owner-indexed documents in the `runs` namespace. The storage
 * provider is mandatory; runs written before it existed are carried over by
 * migration V219. Anonymous runs are recorded with `anonymous: true` and are
 * never returned by `listRuns()`.
 *
 * Deleting a run (`deleteRun`) removes everything stored for it — events,
 * spilled payloads, summary — and runs any registered cascade hooks (e.g.
 * pending interactions).
 *
 * Sequence ownership in a cluster: the worker that started (or resumed) a run
 * owns its sequence and announces that on the cluster bus. An append made on
 * another worker on behalf of a request (`appendRecovered`: answers, human
 * events) is routed to the owner; when no worker owns the run any more the
 * recovering worker continues from the persisted ledger under a per-run lock,
 * so two recovering workers never allocate the same sequence number.
 *
 * @module services/loop/RunLog
 */
import crypto from 'node:crypto';
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { isChatStorageAvailable } from '../chat/chatPersistence.js';
import logger from '../../utils/logger.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { withRunAgent } from '../agents/runAgentRef.js';
import { parseRunLogEventData } from './contracts/runLogEvents.js';
import { markSegment } from './segmentScope.js';
import { resolvePrincipal, isAnonymousUser } from './runIdentity.js';
import {
  request as busRequest,
  respond as busRespond,
  hasRemote as busHasRemote,
  createPresenceMap
} from '../../clusterBus.js';
import { RunLedgerStore, JOURNAL_SWEPT_KINDS, journalSweepable } from './runLedgerStore.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { currentEpoch, currentHold, dropLateRecords } from '../run/jobs/fencing.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 90;
/**
 * How many deleted run ids are remembered, so a late append cannot re-create
 * one. See `RunLog#_deleted`.
 */
const MAX_TOMBSTONES = 5000;

/**
 * How long the journal of a finished chat or inference run is kept after the
 * run ended. `reattachToRun` replays the journal of a run the chat document
 * still shows as active; within this window the replay still finds `run/end`.
 */
export const JOURNAL_GRACE_MS = 15 * 60 * 1000;
/** How often each worker deletes the journals of its own runs that are due. */
const JOURNAL_SWEEP_INTERVAL_MS = 60 * 1000;
/**
 * Journals one daily walk deletes at most. Each delete takes the run's lock and
 * the appender; an upgrade's backlog is worked off over several walks rather
 * than in one burst.
 */
export const JOURNAL_DELETES_PER_WALK = 2000;

/**
 * Whether a finished run's content is kept outside its journal, so the journal
 * may go: a chat run is, once its chat no longer holds it as the active run
 * (the answer is stored, or the chat is gone). An interrupted turn that still
 * holds its chat is settled by `chatRecovery`, which reads the journal.
 *
 * @param {Object} summary - Run summary.
 * @param {Object} [deps]
 * @param {Object} [deps.repository] - chat repository (default: the shared one)
 * @returns {Promise<boolean>}
 */
export async function chatReleasedRun(summary, { repository } = {}) {
  // Any kind: a Responses turn in a conversation is an `inference` run that
  // claims its chat the same way a chat turn does.
  const chatId = summary?.refs?.chatId;
  if (typeof chatId !== 'string' || !chatId) return true;
  const chats = repository || (await import('../chat/ChatRepository.js')).getChatRepository();
  const chat = await chats.getChat(chatId);
  return chat?.activeRunId !== summary.runId;
}

/** Cluster bus channel on which the owner of a run appends on behalf of other workers. */
export const RUNLOG_APPEND_CHANNEL = 'runlog:append';
/** Cluster bus channel on which the owner of a run describes it to other workers. */
export const RUNLOG_META_CHANNEL = 'runlog:meta';
/**
 * Cluster bus channel on which the owner of a paused run hands its sequence
 * over to the worker that continues it. See `RunLog#continueRun`.
 */
export const RUNLOG_RELEASE_CHANNEL = 'runlog:release';
/** Presence kind announcing which worker owns (allocates the sequence of) a run. */
export const RUN_PRESENCE_KIND = 'run';
const REMOTE_APPEND_TIMEOUT_MS = 2000;
/**
 * How long a continuation waits for the turn that paused the run to finish
 * its wrap-up (`RunLog#hold`). Below the remote timeout, so a worker asked to
 * hand a held run over still answers in time.
 */
const HOLD_WAIT_MS = 1500;

/**
 * Whether `runId` is acceptable as a ledger run id: the same rule as every
 * other id that becomes a file name (`pathSecurity.isValidId`).
 */
export function isValidRunId(runId) {
  return isValidId(runId);
}

function assertRunId(runId) {
  if (!isValidRunId(runId)) {
    throw new Error(`Invalid runId: ${String(runId).slice(0, 64)}`);
  }
}

function sha256(value) {
  return crypto
    .createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
}

export function newRunId(kind = 'run') {
  const prefix = String(kind || 'run').replace(/[^a-z]/gi, '') || 'run';
  return `${prefix}-${crypto.randomUUID()}`;
}

/** Stable hash helper exposed for LLMClient's request/header dedupe. */
export function hashPayload(value) {
  return sha256(value);
}

export class RunLog {
  /**
   * @param {Object} [opts]
   * @param {() => Object} [opts.getPlatformConfig] - override platform config lookup
   * @param {() => Object} [opts.getFeatures] - override feature flags lookup
   * @param {boolean} [opts.forceEnabled] - bypass the feature flag (tests)
   * @param {{request: Function, respond: Function, hasRemote: Function, createPresenceMap: Function}} [opts.bus]
   *   cluster bus (default: clusterBus) — tests inject a fake to simulate workers
   * @param {Object} [opts.logs] - append-log facet, overriding the storage provider's
   * @param {Object} [opts.documents] - document facet backing the `runs` namespace
   * @param {Object} [opts.locks] - lock facet, overriding the storage provider's
   * @param {Object} [opts.runSummaries] - ready-made run summary repository
   * @param {RunLedgerStore} [opts.store] - the persistence half, fully assembled
   * @param {(summary: Object) => Promise<boolean>} [opts.isRunSettled] - whether a
   *   finished run's content is stored elsewhere, so its journal may be deleted
   *   (default: a chat run whose chat released it)
   */
  constructor(opts = {}) {
    this._getPlatform = opts.getPlatformConfig || (() => configCache.getPlatform?.() || {});
    this._getFeatures = opts.getFeatures || (() => configCache.getFeatures?.() || {});
    this._forceEnabled = opts.forceEnabled ?? null;
    /** @type {Map<string, {seq:number, kind:string, anonymous:boolean, principalId:string, startedAt:string, refs:Object, listeners:Set<Function>, ended:boolean, owned:boolean}>} */
    this._runs = new Map();
    this._globalListeners = new Set();
    /**
     * Called once when a run of this worker ends. Unlike a global listener it
     * does not make every run "recording" (`isRecording`).
     *
     * @type {Set<(end: {runId: string, kind: string, status: string, refs: Object}) => void>}
     */
    this._runEndHooks = new Set();
    this._runWaitHooks = new Set();
    this._deleteHooks = new Set();
    this._cleanupTimer = null;
    this._journalTimer = null;
    /** The retention walk in progress, shared by every caller that asks meanwhile. */
    this._cleanupInFlight = null;
    /**
     * Chat and inference runs that ended on this worker and still have a
     * journal: run id → end time (ms). {@link RunLog#sweepJournals} drains it,
     * so a tick looks at the runs of the last minutes, never at every summary.
     * @type {Map<string, number>}
     */
    this._endedJournals = new Map();
    this._isRunSettled = opts.isRunSettled || (summary => chatReleasedRun(summary));
    this._bus = opts.bus || {
      request: busRequest,
      respond: busRespond,
      hasRemote: busHasRemote,
      createPresenceMap
    };
    /** Runs whose sequence this worker allocates, announced to the other workers. */
    this._owned = this._bus.createPresenceMap(RUN_PRESENCE_KIND);
    /**
     * Runs this worker has deleted, so a late append cannot put them back.
     *
     * Deleting a run unlinks its stream and its spill blobs, but the turn that
     * was writing them does not necessarily stop at the same instant — the
     * abort the delete route sends is answered asynchronously, and its own
     * `run/end` lands afterwards. `append` re-registers an unknown run rather
     * than dropping the event, which re-creates the stream file and the blob
     * directory the delete had just removed: unreferenced and unreachable (no
     * summary, so it is out of every listing, and `run/start` is gone so the
     * events endpoint 404s), sitting on disk until the mtime sweep at
     * `runLog.retentionDays` — 90 days by default — for a delete the UI
     * described as removing the conversation for good.
     *
     * In-process, and deliberately so for now: it is checked only where a run
     * is unknown to this worker, which costs nothing per event, and it closes
     * the case where the delete and the turn are on the same worker. A delete
     * that lands on one worker while the turn runs on another needs a durable
     * tombstone with a lifetime of its own; that is a data-model decision, not
     * a bug fix, and is raised on the PR.
     *
     * @type {Set<string>}
     */
    this._deleted = new Set();
    /**
     * Runs a turn on this worker is still writing (`hold`), by id: a
     * continuation waits for them. See `continueRun`.
     * @type {Map<string, Promise<void>>}
     */
    this._holds = new Map();
    this._unrespond = this._bus.respond(RUNLOG_APPEND_CHANNEL, payload =>
      this._appendForRemote(payload)
    );
    this._unrespondMeta = this._bus.respond(RUNLOG_META_CHANNEL, payload =>
      this._metaForRemote(payload)
    );
    this._unrespondRelease = this._bus.respond(RUNLOG_RELEASE_CHANNEL, payload =>
      this._releaseForRemote(payload)
    );

    this._store =
      opts.store ||
      new RunLedgerStore({
        logs: opts.logs,
        documents: opts.documents,
        locks: opts.locks,
        runSummaries: opts.runSummaries
      });
  }

  // ── configuration ──────────────────────────────────────────────────────

  _runLogConfig() {
    try {
      return this._getPlatform()?.runLog || {};
    } catch {
      return {};
    }
  }

  /**
   * Whether events are persisted to disk. In-memory emission always works.
   *
   * Every chat is stored and a chat answer is materialized from its run's own
   * ledger events, so a storage provider that came up turns the ledger on
   * regardless of the `runLog` flag — a chat store with no ledger to read back
   * would silently record nothing. `_forceEnabled` still overrides both.
   */
  isEnabled() {
    if (this._forceEnabled !== null) return this._forceEnabled;
    try {
      const features = this._getFeatures();
      if (isFeatureEnabled('runLog', features) && this._runLogConfig().enabled !== false) {
        return true;
      }
      return isChatStorageAvailable();
    } catch {
      return false;
    }
  }

  identityMode() {
    return this._runLogConfig().identityMode || 'default';
  }

  spillThresholdBytes() {
    const v = Number(this._runLogConfig().spillThresholdBytes);
    return Number.isFinite(v) && v > 0 ? v : 64 * 1024;
  }

  // ── run lifecycle ──────────────────────────────────────────────────────

  /**
   * Start a run: resolves the ledger principal from `user` and appends run/start.
   *
   * @param {Object} params
   * @param {string} [params.runId] - existing id to adopt (e.g. chatId-derived); generated when absent
   * @param {string} params.kind - chat|workflow|agent|subagent|inference|utility|diagnostic
   * @param {Object|null} [params.user] - req.user-like object
   * @param {Object} [params.principal] - pre-resolved principal (skips identity resolution)
   * @param {string} [params.parentRunId]
   * @param {Object} [params.trigger]
   * @param {Object} [params.refs]
   * @param {string} [params.model]
   * @param {string} [params.language]
   * @param {Object} [params.policies]
   * @returns {Promise<{runId:string, principal:Object, anonymous:boolean}>}
   */
  async startRun(params) {
    const { kind, user = null, parentRunId, trigger, model, language, policies } = params;
    // The agent the run belongs to, also for a run its run started (a sub-agent).
    const refs = withRunAgent(params.refs, this._runs.get(parentRunId)?.refs);
    const principal =
      params.principal || (await resolvePrincipal(user, { mode: this.identityMode() }));
    const anonymous = principal.anonymous === true || (isAnonymousUser(user) && !params.principal);
    let runId = params.runId;
    if (runId) {
      assertRunId(runId);
    } else {
      runId = anonymous ? principal.id : newRunId(kind);
    }
    if (this._runs.has(runId) && !this._runs.get(runId).ended) {
      // Adopting an already-started run (e.g. multi-turn chat on one runId) — no new run/start.
      return { runId, principal, anonymous };
    }
    const startedAt = new Date().toISOString();
    this._register(runId, {
      seq: this._runs.get(runId)?.seq || 0,
      kind,
      anonymous,
      principalId: principal.id,
      identityMode: principal.mode || this.identityMode(),
      startedAt,
      refs,
      parentRunId: parentRunId || null,
      trigger: trigger || null,
      listeners: this._runs.get(runId)?.listeners || new Set(),
      ended: false,
      owned: true
    });
    this.append(runId, RUN_LOG_EVENTS.RUN_START, {
      kind,
      parentRunId,
      principal,
      trigger,
      refs,
      model,
      language,
      policies
    });
    if (this.isEnabled()) {
      this._store.recordRunStart({
        runId,
        kind,
        principalId: principal.id,
        identityMode: principal.mode || this.identityMode(),
        anonymous,
        parentRunId: parentRunId || null,
        refs,
        model,
        startedAt
      });
    }
    return { runId, principal, anonymous };
  }

  /**
   * Adopt a run that is not in memory (after a restart, or on the worker that
   * resumes a paused execution): this worker becomes the owner of its sequence,
   * recovered from disk when persisted.
   */
  async resumeRun(runId, { kind = 'chat', anonymous = false } = {}) {
    assertRunId(runId);
    const existing = this._runs.get(runId);
    if (existing) {
      if (!existing.owned) {
        // Taking ownership of a run this worker had only ever recovered into.
        // Its in-memory seq is whatever THIS worker last allocated, and a
        // sibling recovering the same run concurrently may have advanced the
        // ledger past it (each `appendRecovered` takes the lock in turn, so
        // the loser's entry is left behind). Re-read the persisted ledger
        // before claiming ownership, or the resumed owner re-allocates a
        // sequence another worker already wrote and the append-only ledger
        // ends up with two events sharing a seq.
        await this._syncSeqFromDisk(runId, existing);
        existing.owned = true;
        this._owned.set(runId, true);
      }
      return existing;
    }
    const seq = await this.lastSeq(runId);
    return this._register(runId, this._newEntry({ seq, kind, anonymous, owned: true }));
  }

  /**
   * Continue a run that paused: its last lifecycle event is a `run/end` with
   * status `paused` (a chat turn that stopped for a clarification or a tool
   * approval). The run is open again under the same id: `run/resumed` is
   * appended after the pause, the summary goes back to `running`, and the
   * run ends again later with an ordinary `run/end`. One answer is then one
   * run, and its journal holds the whole turn.
   *
   * Works from any worker. A worker that still owns the run's sequence (it
   * paused the run a moment ago) hands it over first (`runlog:release`, it
   * flushes and lets go); otherwise the sequence continues from the persisted
   * ledger under the per-run lock, like `appendRecovered`.
   *
   * Returns null — and changes nothing — when the run cannot be continued:
   * the ledger is off, the journal is gone or has no `run/start`, the run is
   * not paused (running, ended, or already continued by another request), or
   * `accept` refuses its `run/start`. The caller then starts a run of its own.
   *
   * @param {string} runId
   * @param {Object} [opts]
   * @param {string} [opts.interactionId] - the answered interaction, recorded on `run/resumed`
   * @param {(start: Object) => boolean} [opts.accept] - checks the run's `run/start` event
   * @returns {Promise<{start: Object, paused: Object}|null>} the run's `run/start` and the
   *   `run/end` it paused with
   */
  async continueRun(runId, { interactionId, accept } = {}) {
    if (!isValidRunId(runId) || !this.isEnabled()) return null;
    // The turn that paused the run shows the question before it has stored
    // what it produced and released the chat; continuing meanwhile would let
    // that wrap-up act on the continuation. Wait for it, briefly.
    if (!(await this._settled(runId))) return null;
    const local = this._runs.get(runId);
    if (local && !local.ended) return null;
    if (!local?.owned && this._bus.hasRemote(RUN_PRESENCE_KIND, runId)) {
      const reply = await this._bus.request(
        RUNLOG_RELEASE_CHANNEL,
        { runId },
        { route: { kind: RUN_PRESENCE_KIND, key: runId }, timeoutMs: REMOTE_APPEND_TIMEOUT_MS }
      );
      // Still producing or wrapping up there, or no answer from a worker
      // that still announces the run: not ours to take.
      if (reply?.released !== true) return null;
    }
    return this._store.withRunLock(runId, async () => {
      await this.flush();
      const events = await this._store.readEvents(runId);
      const start = events[0]?.type === RUN_LOG_EVENTS.RUN_START ? events[0] : null;
      const paused = events.findLast(event =>
        [RUN_LOG_EVENTS.RUN_START, RUN_LOG_EVENTS.RUN_END, RUN_LOG_EVENTS.RUN_RESUMED].includes(
          event.type
        )
      );
      if (!start || paused?.type !== RUN_LOG_EVENTS.RUN_END || paused.data?.status !== 'paused') {
        return null;
      }
      if (typeof accept === 'function' && !accept(start)) return null;
      const current = this._runs.get(runId);
      if (current && !current.ended) return null;
      const principal = start.data?.principal || {};
      const entry = current || this._newEntry();
      Object.assign(entry, {
        seq: Math.max(entry.seq || 0, events.at(-1).seq || 0),
        kind: start.data?.kind || 'chat',
        anonymous: principal.anonymous === true,
        principalId: principal.id ?? null,
        identityMode: principal.mode || null,
        startedAt: start.ts,
        refs: start.data?.refs || {},
        parentRunId: start.data?.parentRunId || null,
        trigger: start.data?.trigger || null,
        ended: false,
        owned: true
      });
      this._register(runId, entry);
      const pausedAt = Date.parse(paused.ts);
      const resumed = this.append(runId, RUN_LOG_EVENTS.RUN_RESUMED, {
        ...(interactionId ? { interactionId: String(interactionId) } : {}),
        ...(Number.isFinite(pausedAt) ? { pausedMs: Math.max(0, Date.now() - pausedAt) } : {})
      });
      this._store.recordRunResumed({ runId, at: resumed.ts });
      await this.flush();
      return { start, paused };
    });
  }

  /**
   * Continue a run after a restart (`services/run/jobs/resume.js`): the
   * process that wrote it ended while it ran, and the job it runs as was
   * picked up here. This worker becomes the owner of its sequence (from the
   * persisted journal, under the per-run lock), and `run/resumed` with the
   * attempt and the reason is appended. The journal before that event is
   * returned: the resume rebuilds the transcript from it.
   *
   * Returns null — and changes nothing — when the ledger is off, the journal
   * has no `run/start`, or another worker of this server still holds the run.
   * A takeover (`reason: 'takeover'`) continues a run whose holder may still
   * be alive and present on the bus: it is fenced (`run/jobs/fencing.js`), so
   * its presence does not refuse the takeover. The `run/resumed` of a holder
   * names its epoch (every record does); records of a lower epoch written
   * after it are late and left out of what is returned.
   *
   * @param {string} runId
   * @param {Object} params
   * @param {number} params.attempt - The attempt the job continues as
   * @param {'pickup'|'takeover'} [params.reason='pickup']
   * @returns {Promise<{start: Object, events: Object[], ended?: boolean}|null>} `ended`: the
   *   journal ended already; nothing was appended
   */
  async resumeAfterRestart(runId, { attempt, reason = 'pickup' } = {}) {
    if (!isValidRunId(runId) || !this.isEnabled()) return null;
    const local = this._runs.get(runId);
    if (local && !local.ended && local.owned) return null;
    if (reason !== 'takeover' && !local?.owned && this._bus.hasRemote(RUN_PRESENCE_KIND, runId)) {
      return null;
    }
    return this._store.withRunLock(runId, async () => {
      await this.flush();
      const all = await this._store.readEvents(runId);
      // The abort of a holder this one took over is late even when it landed
      // before this holder's marker (`fencing.dropLateRecords`).
      const events = dropLateRecords(all, { epoch: currentEpoch() }).events;
      const start = events[0]?.type === RUN_LOG_EVENTS.RUN_START ? events[0] : null;
      if (!start) return null;
      // Ended before the process stopped (its end was not recorded by the
      // job): nothing continues, and the journal is left as it is.
      const last = events.findLast(event =>
        [RUN_LOG_EVENTS.RUN_START, RUN_LOG_EVENTS.RUN_END, RUN_LOG_EVENTS.RUN_RESUMED].includes(
          event.type
        )
      );
      if (last?.type === RUN_LOG_EVENTS.RUN_END) return { start, events, ended: true };
      const principal = start.data?.principal || {};
      const entry = this._runs.get(runId) || this._newEntry();
      Object.assign(entry, {
        // Above every record on disk, late ones included.
        seq: all.reduce((max, event) => Math.max(max, event.seq || 0), entry.seq || 0),
        kind: start.data?.kind || 'chat',
        anonymous: principal.anonymous === true,
        principalId: principal.id ?? null,
        identityMode: principal.mode || null,
        startedAt: start.ts,
        refs: start.data?.refs || {},
        parentRunId: start.data?.parentRunId || null,
        trigger: start.data?.trigger || null,
        ended: false,
        owned: true
      });
      this._register(runId, entry);
      const resumed = this.append(runId, RUN_LOG_EVENTS.RUN_RESUMED, {
        ...(Number.isInteger(attempt) && attempt > 0 ? { attempt } : {}),
        reason
      });
      this._store.recordRunResumed({ runId, at: resumed.ts });
      await this.flush();
      return { start, events };
    });
  }

  /**
   * Mark a run as still being written by a turn on this worker — from before
   * its loop runs until its wrap-up (answer stored, chat released, stream
   * unbound) is done. A continuation of the run (`continueRun`, here or asked
   * from another worker) waits for the returned release, at most
   * {@link HOLD_WAIT_MS}, and refuses after that.
   *
   * @param {string} runId
   * @returns {() => void} release
   */
  hold(runId) {
    let release;
    const promise = new Promise(resolve => {
      release = resolve;
    });
    this._holds.set(runId, promise);
    return () => {
      if (this._holds.get(runId) === promise) this._holds.delete(runId);
      release();
    };
  }

  /** Whether no turn on this worker holds `runId` (waiting up to HOLD_WAIT_MS). @private */
  async _settled(runId) {
    const held = this._holds.get(runId);
    if (!held) return true;
    let timer;
    const timedOut = new Promise(resolve => {
      timer = setTimeout(() => resolve(false), HOLD_WAIT_MS);
      timer.unref?.();
    });
    const settled = await Promise.race([held.then(() => true), timedOut]);
    clearTimeout(timer);
    return settled;
  }

  /**
   * Hand a paused run this worker owns over to the worker that continues it
   * (`continueRun` there): flush, then stop owning its sequence. Silent for a
   * run not owned here; `{ released: false }` for one still producing.
   * @private
   */
  async _releaseForRemote(payload) {
    const runId = payload?.runId;
    const entry = typeof runId === 'string' ? this._runs.get(runId) : null;
    if (!entry?.owned) return undefined;
    if (!(await this._settled(runId)) || !entry.ended) return { released: false };
    await this.flush();
    entry.owned = false;
    this._owned.delete(runId);
    if (entry.listeners.size === 0) this._runs.delete(runId);
    return { released: true };
  }

  /**
   * Advance `entry.seq` to the persisted ledger's last sequence, under the
   * per-run lock so a concurrent `appendRecovered` cannot interleave, and
   * after a flush so unwritten events of this worker are on disk first.
   *
   * @param {string} runId
   * @param {{seq:number}} entry - in-memory run entry, mutated in place
   * @private
   */
  async _syncSeqFromDisk(runId, entry) {
    if (!this.isEnabled()) return;
    await this._store.withRunLock(runId, async () => {
      await this.flush();
      const persisted = await this._diskLastSeq(runId);
      if (persisted > entry.seq) entry.seq = persisted;
    });
  }

  /**
   * Append to a run this worker may not own (started on another worker, or
   * before a restart). Use this for appends made on behalf of a request
   * (answers, human events); `append` is for the worker that owns the run.
   *
   *  1. Owned here → plain `append`.
   *  2. Owned by another worker (cluster presence) → the owner appends and
   *     replies with the event, so one process allocates the sequence.
   *  3. No owner → continue from the persisted ledger under a per-run lock
   *     file: recovering workers take turns, and each flushes before releasing,
   *     so the next one reads a complete file.
   *
   * @param {string} runId
   * @param {string} type
   * @param {Object} data
   * @param {Object} [opts]
   * @param {string} [opts.kind='chat'] - run kind when the run has to be re-registered
   * @returns {Promise<{seq:number, ts:string, runId:string, type:string, data:Object}|null>}
   */
  async appendRecovered(runId, type, data, { kind = 'chat' } = {}) {
    assertRunId(runId);
    if (this._runs.get(runId)?.owned) return this.append(runId, type, data);

    if (this._bus.hasRemote(RUN_PRESENCE_KIND, runId)) {
      const reply = await this._bus.request(
        RUNLOG_APPEND_CHANNEL,
        { runId, type, data },
        { route: { kind: RUN_PRESENCE_KIND, key: runId }, timeoutMs: REMOTE_APPEND_TIMEOUT_MS }
      );
      if (reply && typeof reply === 'object') {
        if (reply.error) throw new Error(reply.error);
        if ('event' in reply) return reply.event;
      }
      // The owner did not answer (gone, or the presence entry is stale):
      // recover from disk below.
      logger.warn('RunLog: run owner did not answer; recovering the sequence from disk', {
        component: 'RunLog',
        runId,
        type
      });
    }

    if (!this.isEnabled()) {
      if (!this._runs.has(runId)) this._register(runId, this._newEntry({ kind, owned: false }));
      return this.append(runId, type, data);
    }

    return this._store.withRunLock(runId, async () => {
      await this.flush();
      const persisted = await this._diskLastSeq(runId);
      // A finished run whose journal was deleted: an append (feedback on an
      // old answer) would re-create a journal of one event nothing sweeps.
      if (persisted === 0 && (await this.isJournalDeleted(runId))) {
        logger.debug('RunLog append on a run whose journal was deleted — dropped', {
          component: 'RunLog',
          runId,
          type
        });
        return null;
      }
      const entry =
        this._runs.get(runId) || this._register(runId, this._newEntry({ kind, owned: false }));
      if (persisted > entry.seq) entry.seq = persisted;
      const event = this.append(runId, type, data);
      await this.flush();
      return event;
    });
  }

  /**
   * Answer another worker's `appendRecovered` for a run this worker owns.
   * Silent (`undefined`) for runs not owned here, so the requester falls back.
   * @private
   */
  _appendForRemote(payload) {
    const runId = payload?.runId;
    if (typeof runId !== 'string' || !this._runs.get(runId)?.owned) return undefined;
    try {
      return { event: this.append(runId, payload.type, payload.data) };
    } catch (err) {
      return { error: err.message };
    }
  }

  /**
   * Answer another worker's `resolveRunMeta` for a run this worker owns.
   * Silent (`undefined`) for runs not owned here.
   * @private
   */
  _metaForRemote(payload) {
    const runId = payload?.runId;
    if (typeof runId !== 'string' || !this._runs.get(runId)?.owned) return undefined;
    return { meta: this.getRunMeta(runId) };
  }

  /**
   * Run metadata from this worker's memory, or from the worker that owns the
   * run when this one has never seen it — a chat run with persistence off
   * lives only in the memory of the worker that started it, and the request
   * that reads or acts on it may land anywhere in the cluster.
   *
   * @param {string} runId
   * @returns {Promise<Object|null>} see `getRunMeta` (`owned: false` for a remote run)
   */
  async resolveRunMeta(runId) {
    const local = this.getRunMeta(runId);
    if (local) return local;
    if (!isValidRunId(runId) || !this._bus.hasRemote(RUN_PRESENCE_KIND, runId)) return null;
    try {
      const reply = await this._bus.request(
        RUNLOG_META_CHANNEL,
        { runId },
        { route: { kind: RUN_PRESENCE_KIND, key: runId }, timeoutMs: REMOTE_APPEND_TIMEOUT_MS }
      );
      const meta = reply && typeof reply === 'object' ? reply.meta : null;
      return meta ? { ...meta, owned: false } : null;
    } catch (err) {
      logger.warn('RunLog: run owner did not describe the run', {
        component: 'RunLog',
        runId,
        error: err.message
      });
      return null;
    }
  }

  _newEntry({ seq = 0, kind = 'chat', anonymous = false, owned = false } = {}) {
    return {
      seq,
      kind,
      anonymous,
      principalId: null,
      startedAt: null,
      refs: {},
      listeners: new Set(),
      ended: false,
      owned
    };
  }

  /** Put a run entry in memory and announce ownership when this worker allocates its sequence. */
  _register(runId, entry) {
    this._runs.set(runId, entry);
    if (entry.owned) this._owned.set(runId, true);
    else this._owned.delete(runId);
    return entry;
  }

  /** Forget a run entry (and withdraw the ownership announcement). */
  _drop(runId) {
    this._runs.delete(runId);
    this._owned.delete(runId);
  }

  /** Highest persisted seq for a run (0 when persistence is off or it has none). */
  async _diskLastSeq(runId) {
    if (!this.isEnabled()) return 0;
    return this._store.lastSeq(runId);
  }

  /**
   * Append an event. Validates `data` against the contract, assigns seq/ts,
   * notifies subscribers synchronously, and persists when enabled.
   *
   * @returns {{seq:number, ts:string, runId:string, type:string, data:Object}}
   */
  append(runId, type, data) {
    assertRunId(runId);
    let entry = this._runs.get(runId);
    if (!entry && !this.isEnabled() && this._globalListeners.size === 0) {
      // Ledger off and nobody listening: don't accumulate in-memory run entries
      // for runs that were never started here (e.g. workflow executions) — and
      // don't pay for validating an event nobody will see.
      return null;
    }
    if (type === RUN_LOG_EVENTS.RUN_END && entry?.ended) {
      // A run ends once; a second run/end (settling a paused chat run twice,
      // a relayed cancel racing the owner) is a no-op.
      return null;
    }
    const parsed = parseRunLogEventData(type, markSegment(runId, type, data ?? {}));
    if (!entry) {
      if (this._deleted.has(runId)) {
        // Deleted here, and this event would re-create it. See `_deleted`.
        logger.debug('RunLog append on a deleted run — dropped', {
          component: 'RunLog',
          runId,
          type
        });
        return null;
      }
      // Unknown run (no startRun/resumeRun) — register lazily so we never lose
      // an event, but flag it: seq continuity after a restart requires resumeRun().
      logger.debug('RunLog append on unregistered run — registering lazily', {
        component: 'RunLog',
        runId,
        type
      });
      entry = this._register(runId, this._newEntry({ owned: true }));
    }
    entry.seq += 1;
    // Written for a job: the record names the epoch of its holder, so a record
    // a holder writes after it was taken over is known as late (`fencing.js`).
    const epoch = currentEpoch();
    // The end of a holder that was taken over (`fencing.js`): it stays in the
    // journal as a late record, which resume and the evidence leave out, but
    // it does not touch the run's summary or tell the run-end hooks. The run
    // is the new holder's; its end (an answer, `needs attention`) stands.
    // Only the end of the held run itself: a child run (a utility call, a
    // workflow) that ends in the same async context is nobody else's, and its
    // end sets its summary. The record says so (`holdLost`): whatever its
    // status, the holder wrote it knowing that it no longer held the run, so
    // it is late even when it lands before the new holder's marker.
    const hold = currentHold();
    const lateEnd = type === RUN_LOG_EVENTS.RUN_END && hold?.runId === runId && Boolean(hold.lost);
    const event = {
      seq: entry.seq,
      ts: new Date().toISOString(),
      runId,
      type,
      data: parsed,
      ...(Number.isInteger(epoch) ? { epoch } : {}),
      ...(lateEnd ? { holdLost: true } : {})
    };
    if (type === RUN_LOG_EVENTS.RUN_END) entry.ended = true;

    for (const fn of entry.listeners) {
      try {
        fn(event);
      } catch (err) {
        logger.warn('RunLog listener threw', { component: 'RunLog', runId, error: err.message });
      }
    }
    for (const fn of this._globalListeners) {
      try {
        fn(event);
      } catch (err) {
        logger.warn('RunLog global listener threw', { component: 'RunLog', error: err.message });
      }
    }
    if (type === RUN_LOG_EVENTS.RUN_END && !lateEnd) {
      for (const fn of this._runEndHooks) {
        try {
          fn({
            runId,
            kind: entry.kind,
            status: parsed.status,
            refs: entry.refs || {},
            parentRunId: entry.parentRunId || null,
            failureCode: typeof parsed.error?.code === 'string' ? parsed.error.code : null,
            at: event.ts,
            // A run this worker only settles for another one has no refs here.
            known: Boolean(entry.startedAt)
          });
        } catch (err) {
          logger.warn('RunLog run end hook threw', { component: 'RunLog', error: err.message });
        }
      }
    }
    if (type === RUN_LOG_EVENTS.RUN_PAUSED || type === RUN_LOG_EVENTS.RUN_RESUMED) {
      const waits = type === RUN_LOG_EVENTS.RUN_PAUSED;
      for (const fn of this._runWaitHooks) {
        try {
          fn({ runId, waits, refs: entry.refs || {}, at: event.ts });
        } catch (err) {
          logger.warn('RunLog run wait hook threw', { component: 'RunLog', error: err.message });
        }
      }
    }

    if (this.isEnabled()) {
      // Fire-and-forget by design (see runLedgerStore): the persistence layer
      // accepts the event before it does any I/O, so this stays synchronous
      // and the queue order still matches the sequence order.
      this._store.appendEvent(runId, event);
      if (type === RUN_LOG_EVENTS.RUN_END && !lateEnd) {
        this._store.recordRunEnd({
          runId,
          kind: entry.kind,
          principalId: entry.principalId,
          anonymous: entry.anonymous,
          status: parsed.status,
          finishReason: parsed.finishReason ?? null,
          usage: parsed.usage,
          endedAt: event.ts,
          attention: parsed.attention ?? null,
          // A code only, never the error's message.
          failureCode:
            parsed.status === 'error' && typeof parsed.error?.code === 'string'
              ? parsed.error.code
              : null,
          failure: parsed.status === 'error' ? (parsed.failure ?? null) : null
        });
        // The kind may be a lazy default ('chat'); the sweep re-checks the
        // summary, which is authoritative.
        if (JOURNAL_SWEPT_KINDS.has(entry.kind)) {
          this._endedJournals.set(runId, Date.parse(event.ts));
        }
      }
    }
    if (type === RUN_LOG_EVENTS.RUN_END) {
      // Keep a short grace window so late subscribers / projections can still
      // read the final seq; then drop the in-memory entry.
      const timer = setTimeout(() => {
        const cur = this._runs.get(runId);
        if (cur && cur.ended && cur.listeners.size === 0) this._drop(runId);
      }, 60_000);
      if (typeof timer.unref === 'function') timer.unref();
    }
    return event;
  }

  /** Convenience: append run/end. */
  endRun(
    runId,
    {
      status = 'completed',
      finishReason = null,
      usage,
      error,
      durationMs,
      knowledgeSources,
      answerBasis,
      limitReachedIn,
      cause,
      provenance,
      attention,
      failure,
      answer,
      model,
      failover
    } = {}
  ) {
    return this.append(runId, RUN_LOG_EVENTS.RUN_END, {
      status,
      finishReason,
      usage,
      error,
      durationMs,
      ...(knowledgeSources ? { knowledgeSources } : {}),
      ...(answerBasis ? { answerBasis } : {}),
      ...(limitReachedIn ? { limitReachedIn } : {}),
      ...(provenance ? { provenance } : {}),
      // Another model answered (#4516): a replay names it, as the live end did.
      ...(typeof model === 'string' && failover ? { model, failover } : {}),
      // Who stopped an aborted run (`services/chat/abortCause.js`).
      ...(cause ? { cause } : {}),
      // What the run needs from its owner: a call whose outcome is unknown
      // (`services/run/needsAttention.js`). Ids only.
      ...(attention ? { attention } : {}),
      // Where a workflow run failed (`workflow/v2/failure.js`).
      ...(failure ? { failure } : {}),
      // The answer as the chat stores it, of a run that runs as a job: the
      // record an answer claim names (`services/chat/chatAnswerClaim.js`).
      ...(typeof answer?.content === 'string' ? { answer } : {})
    });
  }

  hasRun(runId) {
    return this._runs.has(runId);
  }

  /**
   * Whether this worker allocates the sequence of `runId` (it started or
   * resumed the run). Another worker ends such a run through
   * `appendRecovered`, which hands the event to the owner.
   */
  ownsRun(runId) {
    return this._runs.get(runId)?.owned === true;
  }

  /**
   * Whether an event appended to `runId` would be seen by anyone (persisted
   * or delivered to a subscriber). Callers use it to skip building payloads —
   * hashing a whole context per step — on installs with the ledger off.
   */
  isRecording(runId) {
    if (this.isEnabled() || this._globalListeners.size > 0) return true;
    return (this._runs.get(runId)?.listeners.size || 0) > 0;
  }

  /**
   * Whether the run has recorded `run/end`: memory first, then the last
   * persisted event.
   *
   * The memory answer is free. The fallback — a run this worker never held, or
   * one whose entry has since been dropped — costs `RunLedgerStore.lastEvent`,
   * which is two full parses of the run's stream.
   */
  async hasEnded(runId) {
    const meta = this._runs.get(runId);
    if (meta) return meta.ended === true;
    if (!this.isEnabled()) return false;
    const last = await this._store.lastEvent(runId);
    if (last) return last.type === RUN_LOG_EVENTS.RUN_END;
    // No journal: deleted after the run ended (`sweepJournals`), or never written.
    return Boolean((await this._store.getSummary(runId))?.endedAt);
  }

  /**
   * The tokens the run's summary recorded when it ended, or null.
   *
   * @param {string} runId
   * @returns {Promise<Object|null>} normalized usage
   */
  async usageOf(runId) {
    if (!this.isEnabled()) return null;
    assertRunId(runId);
    return (await this._store.getSummary(runId))?.usage || null;
  }

  /**
   * Whether the run's journal was deleted after it ended (see `sweepJournals`).
   *
   * @param {string} runId
   * @returns {Promise<boolean>}
   */
  async isJournalDeleted(runId) {
    if (!this.isEnabled()) return false;
    assertRunId(runId);
    return Boolean((await this._store.getSummary(runId))?.journalDeletedAt);
  }

  getRunMeta(runId) {
    const e = this._runs.get(runId);
    if (!e) return null;
    return {
      runId,
      kind: e.kind,
      anonymous: e.anonymous,
      principalId: e.principalId,
      startedAt: e.startedAt,
      refs: e.refs,
      trigger: e.trigger || null,
      /** Identity mode the principal was recorded in (owner checks must resolve the caller the same way). */
      identityMode: e.identityMode || null,
      seq: e.seq,
      ended: e.ended,
      /** Whether this worker allocates the run's sequence. */
      owned: e.owned === true
    };
  }

  /** Current in-memory seq (0 when unknown). Use lastSeq() to include disk. */
  currentSeq(runId) {
    return this._runs.get(runId)?.seq || 0;
  }

  // ── subscriptions ──────────────────────────────────────────────────────

  /**
   * Subscribe to a run's events (synchronous callbacks). Returns unsubscribe.
   */
  subscribe(runId, fn) {
    assertRunId(runId);
    let entry = this._runs.get(runId);
    if (!entry) entry = this._register(runId, this._newEntry({ owned: false }));
    entry.listeners.add(fn);
    return () => {
      const cur = this._runs.get(runId);
      if (cur) {
        cur.listeners.delete(fn);
        if (cur.ended && cur.listeners.size === 0) this._drop(runId);
      }
    };
  }

  subscribeAll(fn) {
    this._globalListeners.add(fn);
    return () => this._globalListeners.delete(fn);
  }

  /**
   * Register a hook called synchronously when a run ends on this worker
   * (`run/end` appended here), with its id, kind, status, refs, parent and the
   * code of its failure. `known: false`: the run was not started here, so only
   * its summary says whose it is.
   *
   * @param {(end: {runId: string, kind: string, status: string, refs: Object,
   *   parentRunId: string|null, failureCode: string|null, at: string, known: boolean}) => void} fn
   * @returns {() => void} unregisters the hook
   */
  onRunEnd(fn) {
    this._runEndHooks.add(fn);
    return () => this._runEndHooks.delete(fn);
  }

  /**
   * Register a hook called synchronously when a run on this worker starts to
   * wait (`run/paused`) or goes on (`run/resumed`). A chat turn that waits for
   * its person ends with the status `paused` instead ({@link onRunEnd}).
   *
   * @param {(wait: {runId: string, waits: boolean, refs: Object, at: string}) => void} fn
   * @returns {() => void} unregisters the hook
   */
  onRunWait(fn) {
    this._runWaitHooks.add(fn);
    return () => this._runWaitHooks.delete(fn);
  }

  /**
   * Register a cascade hook invoked on `deleteRun(runId)`.
   *
   * `batched` changes the call shape, not when it runs: the hook is handed the
   * whole array of run ids the caller is deleting, once, instead of being
   * called per id. It exists because a hook whose cascade is a namespace scan
   * costs the same whether it is looking for one run or five hundred — and the
   * retention sweep deletes them in bulk, so per-id it paid that scan five
   * hundred times over.
   *
   * @param {(runId: string|string[]) => any} fn - The hook.
   * @param {Object} [options]
   * @param {boolean} [options.batched=false] - Receive an array of ids at once.
   * @returns {() => void} Unregister.
   */
  onDelete(fn, { batched = false } = {}) {
    const entry = { fn, batched };
    this._deleteHooks.add(entry);
    return () => this._deleteHooks.delete(entry);
  }

  // ── persistence helpers ────────────────────────────────────────────────

  async flush() {
    if (!this.isEnabled()) return;
    await this._store.flush();
  }

  /**
   * Write the events of one run to disk now and wait until they are there.
   *
   * `append()` hands an event to a buffer that is written every
   * `flushIntervalMs` (2 s). That is fine for what can be produced again, and
   * not for a tool call that changes something: a process that dies after the
   * call started and before the buffer was written leaves no trace of it, and
   * a continuation would run it again. The loop calls this before such a call
   * (and before the call an approval allowed), and again once its result is
   * recorded (`AgentLoop`, the flush rule in docs/run-ledger.md).
   *
   * Only this run's stream is written; the events of other runs keep their
   * batching. Run summaries are not waited for.
   *
   * @param {string} runId
   * @returns {Promise<boolean>} false when nothing is persisted (ledger off, or
   *   a run id the ledger does not address), true once the events are on disk
   * @throws {Error} When the events could not be written; they stay buffered
   *   and the caller must not act as if they were stored
   */
  async flushRun(runId) {
    if (!isValidRunId(runId) || !this.isEnabled()) return false;
    await this._store.flushRun(runId);
    return true;
  }

  /**
   * Spill a large payload beside the run and return a reference.
   *
   * The reference keeps its `path` string on every backend: it is validated by
   * `spillRefSchema`, copied into the tool message the model reads, and hashed
   * into `request/header.messagesHash`.
   *
   * @param {string} runId
   * @param {string} name - name for the payload; sanitized
   * @param {string|Object} content - serialized when it is not already a string
   * @param {string} [contentType='application/json']
   * @returns {Promise<{path:string, bytes:number, sha256:string, contentType?:string}|null>}
   */
  async spill(runId, name, content, contentType = 'application/json') {
    if (!this.isEnabled()) return null;
    assertRunId(runId);
    const body = typeof content === 'string' ? content : JSON.stringify(content);
    return this._store.putSpill(runId, name, body, contentType);
  }

  /**
   * Read a spilled payload back as text.
   * @param {string} runId
   * @param {{path?:string}} ref - reference taken off a ledger event
   * @returns {Promise<string>}
   */
  async readSpill(runId, ref) {
    assertRunId(runId);
    return this._store.readSpill(runId, ref);
  }

  /**
   * Read a run's persisted events. Returns [] when persistence is off or the
   * run has none.
   *
   * `dropLate` leaves out the late records of a holder that was taken over
   * (`fencing.dropLateRecords`): what the run did, for a replay to a client
   * (chat resume, `GET /api/runs/{runId}/events`, the rebuilt activity). The
   * markers that make a record late can lie before `afterSeq`, so the whole
   * journal is read and filtered before the page is cut; the filesystem
   * provider parses the whole stream for every page anyway. A late record can
   * share its `seq` with a kept one; dropping it first keeps every page free
   * of such repeats. The raw journal (without `dropLate`) is the evidence's.
   *
   * @param {string} runId
   * @param {{afterSeq?:number, limit?:number, dropLate?:boolean}} [opts]
   */
  async readEvents(runId, { afterSeq = 0, limit = Infinity, dropLate = false } = {}) {
    if (!this.isEnabled()) return [];
    assertRunId(runId);
    if (!dropLate) return this._store.readEvents(runId, { afterSeq, limit });
    const { events } = dropLateRecords(await this._store.readEvents(runId));
    const page = events.filter(event => (event.seq || 0) > afterSeq);
    return Number.isFinite(limit) ? page.slice(0, Math.max(0, limit)) : page;
  }

  /**
   * Highest seq known for a run: free from memory while the run is live,
   * otherwise a full parse of its persisted stream.
   */
  async lastSeq(runId) {
    const mem = this._runs.get(runId)?.seq;
    if (mem) return mem;
    if (!this.isEnabled()) return 0;
    return this._store.lastSeq(runId);
  }

  /**
   * The run's `run/start` event as persisted. `null` when persistence is off
   * or the run has none. Costs a full parse of the run's stream — the append
   * log cannot stop early, see `RunLedgerStore.readStart`.
   * @param {string} runId
   * @returns {Promise<Object|null>}
   */
  async readStart(runId) {
    if (!this.isEnabled()) return null;
    assertRunId(runId);
    return this._store.readStart(runId);
  }

  /**
   * List runs, newest first. Anonymous runs are never listed.
   *
   * The `runs` namespace is the index.
   *
   * @param {{from?:string|Date, to?:string|Date, kind?:string, principalId?:string, limit?:number}} [opts]
   * @returns {Promise<Object[]>}
   */
  async listRuns({ from, to, kind, principalId, limit = 100 } = {}) {
    if (!this.isEnabled()) return [];
    await this.flush();
    return this._store.listRuns({ from, to, kind, principalId, limit });
  }

  /**
   * Delete a run with cascade: its events, its spilled payloads, its summary,
   * and any registered cascade hooks.
   * @param {string} runId
   * @returns {Promise<{runId:string, deleted:boolean, cascaded:string[]}>}
   */
  async deleteRun(runId) {
    assertRunId(runId);
    const cascaded = await this._cascadeDelete(runId);
    if (!this.isEnabled()) return { runId, deleted: false, cascaded };
    const { removed } = await this._store.deleteRun(runId);
    cascaded.push(...removed);
    return { runId, deleted: true, cascaded };
  }

  /**
   * Delete several runs as {@link RunLog#deleteRun} does, with the cascade run
   * once for all of them: a batched hook (the interactions cascade pages its
   * whole namespace) is called once instead of once per run. Deleting a user
   * removes all of their runs this way.
   *
   * A run whose events could not be deleted is reported in `failed`; the
   * others are deleted regardless.
   *
   * @param {string[]} runIds
   * @returns {Promise<{deleted: string[], failed: Array<{runId: string, error: Error}>, cascaded: string[]}>}
   */
  async deleteRuns(runIds) {
    const ids = [...new Set(runIds)];
    ids.forEach(assertRunId);
    const cascaded = await this._cascadeDeleteMany(ids);
    const deleted = [];
    const failed = [];
    if (!this.isEnabled()) return { deleted, failed, cascaded };
    for (const runId of ids) {
      try {
        const { removed } = await this._store.deleteRun(runId);
        cascaded.push(...removed);
        deleted.push(runId);
      } catch (error) {
        failed.push({ runId, error });
      }
    }
    return { deleted, failed, cascaded };
  }

  /**
   * Run the delete cascade for a run: every registered hook (pending
   * interactions, …) and this worker's in-memory entry. Shared by `deleteRun`
   * and the retention sweep so both remove the same things.
   * @returns {Promise<string[]>} what the hooks reported as cascaded
   * @private
   */
  async _cascadeDelete(runId) {
    return this._cascadeDeleteMany([runId]);
  }

  /**
   * The same cascade for a whole set of runs, with each batched hook called
   * once. The retention sweep uses it: a hook whose cascade is a namespace
   * scan costs the same for five hundred runs as for one, and per-id it paid
   * that cost five hundred times.
   *
   * @param {string[]} runIds - Runs being deleted.
   * @returns {Promise<string[]>} what the hooks reported as cascaded
   * @private
   */
  async _cascadeDeleteMany(runIds) {
    const cascaded = [];
    if (runIds.length === 0) return cascaded;
    for (const { fn, batched } of this._deleteHooks) {
      const calls = batched ? [runIds] : runIds.map(id => id);
      for (const arg of calls) {
        try {
          const res = await fn(arg);
          if (res) cascaded.push(typeof res === 'string' ? res : 'hook');
        } catch (err) {
          logger.warn('RunLog delete hook failed', {
            component: 'RunLog',
            runId: Array.isArray(arg) ? `${arg.length} runs` : arg,
            error: err.message
          });
        }
      }
    }
    for (const runId of runIds) {
      this._drop(runId);
      this._tombstone(runId);
    }
    return cascaded;
  }

  /**
   * Remember that a run was deleted here. Bounded: the retention sweep deletes
   * in bulk, and the protection only has to outlive the turn that was writing
   * — seconds, not the life of the process — so the oldest entries are evicted
   * rather than accumulated.
   *
   * @param {string} runId - The run that was deleted.
   * @private
   */
  _tombstone(runId) {
    this._deleted.add(runId);
    while (this._deleted.size > MAX_TOMBSTONES) {
      const oldest = this._deleted.values().next().value;
      this._deleted.delete(oldest);
    }
  }

  /**
   * Remove runs older than `retentionDays`: their events, their spilled
   * payloads, their summary, and the same cascade `deleteRun` performs
   * (delete hooks, e.g. the run's interactions).
   *
   * The same walk deletes the journals of finished chat and inference runs
   * that no worker's {@link RunLog#sweepJournals} took: runs of a worker that
   * died within the grace period, and journals kept before the sweep existed.
   *
   * @param {number} retentionDays - days to keep; `<= 0` keeps every run and
   *   only deletes due journals
   * A walk already in progress is joined rather than started a second time.
   *
   * @param {Object} [opts]
   * @param {number} [opts.now=Date.now()] - current time (ms)
   * @param {number} [opts.journalBudget=JOURNAL_DELETES_PER_WALK] - journals
   *   deleted at most; the rest wait for the next walk
   * @returns {Promise<{removed:number, journals:number}>}
   */
  cleanup(retentionDays, opts = {}) {
    if (this._cleanupInFlight) return this._cleanupInFlight;
    const walk = this._cleanup(retentionDays, opts).finally(() => {
      if (this._cleanupInFlight === walk) this._cleanupInFlight = null;
    });
    this._cleanupInFlight = walk;
    return walk;
  }

  /** @private */
  async _cleanup(
    retentionDays,
    { now = Date.now(), journalBudget = JOURNAL_DELETES_PER_WALK } = {}
  ) {
    if (!this.isEnabled()) return { removed: 0, journals: 0 };
    const cutoff =
      Number.isFinite(retentionDays) && retentionDays > 0 ? now - retentionDays * DAY_MS : null;
    const { removed, cascadeIds, journalCandidates } = await this._store.cleanup(cutoff, {
      journalCutoffMs: now - JOURNAL_GRACE_MS
    });
    // One cascade for the whole sweep rather than one per run: a batched hook
    // sees every id at once and pays its namespace scan once.
    await this._cascadeDeleteMany(cascadeIds.filter(runId => isValidRunId(runId)));
    if (removed > 0) logger.info('RunLog retention cleanup', { component: 'RunLog', removed });
    const journals = await this._deleteJournals(journalCandidates, journalBudget);
    return { removed, journals };
  }

  /**
   * Delete the journals of the chat and inference runs that ended on this
   * worker more than {@link JOURNAL_GRACE_MS} ago. Their summaries stay.
   *
   * Incremental: it reads only the runs this worker saw end since the last
   * sweep (one summary read each), so its cost follows the run rate, not the
   * number of retained summaries. What it misses — a worker that died, an
   * upgrade's backlog — the daily {@link RunLog#cleanup} walk picks up.
   *
   * @param {number} [now=Date.now()] - current time (ms)
   * @returns {Promise<{journals:number}>} how many journals were deleted
   */
  async sweepJournals(now = Date.now()) {
    if (!this.isEnabled()) return { journals: 0 };
    const cutoff = now - JOURNAL_GRACE_MS;
    const due = [];
    for (const [runId, endedAt] of this._endedJournals) {
      if (endedAt >= cutoff) continue;
      this._endedJournals.delete(runId);
      due.push(runId);
    }
    const candidates = [];
    for (const runId of due) {
      try {
        const summary = await this._store.getSummary(runId);
        if (journalSweepable(summary, cutoff)) candidates.push(summary);
      } catch (err) {
        logger.warn('RunLog journal sweep: summary not read', {
          component: 'RunLog',
          runId,
          error: err.message
        });
      }
    }
    return { journals: await this._deleteJournals(candidates) };
  }

  /**
   * Delete the journal of each summary whose content is stored elsewhere.
   * A run that is not settled yet is left for the daily walk.
   *
   * @param {Object[]} summaries - due summaries ({@link journalSweepable})
   * @param {number} [budget=Infinity] - stop after this many deletes
   * @returns {Promise<number>} how many journals were deleted
   * @private
   */
  async _deleteJournals(summaries, budget = Infinity) {
    let deleted = 0;
    for (const summary of summaries) {
      if (deleted >= budget) break;
      try {
        if (!(await this._isRunSettled(summary))) continue;
        await this._store.deleteJournal(summary.runId);
        deleted += 1;
      } catch (err) {
        logger.warn('RunLog journal not deleted', {
          component: 'RunLog',
          runId: summary.runId,
          error: err.message
        });
      }
    }
    if (deleted > 0) logger.info('RunLog journals deleted', { component: 'RunLog', deleted });
    return deleted;
  }

  /**
   * Start this worker's journal sweep. Every worker runs one: the runs it
   * sweeps are the ones that ended on it.
   */
  startJournalSweep() {
    if (this._journalTimer) return;
    this._journalTimer = setInterval(() => {
      this.sweepJournals().catch(err =>
        logger.error('RunLog journal sweep failed', { component: 'RunLog', error: err.message })
      );
    }, JOURNAL_SWEEP_INTERVAL_MS);
    if (typeof this._journalTimer.unref === 'function') this._journalTimer.unref();
  }

  startCleanupScheduler() {
    if (this._cleanupTimer) return;
    const run = () => {
      const cfg = this._runLogConfig();
      const enabled = cfg.cleanupEnabled !== false;
      const days = Number.isFinite(cfg.retentionDays) ? cfg.retentionDays : DEFAULT_RETENTION_DAYS;
      // Retention off keeps runs, not journals: the walk still deletes due ones.
      this.cleanup(enabled ? days : 0).catch(err =>
        logger.error('RunLog cleanup failed', { component: 'RunLog', error: err.message })
      );
    };
    run();
    this._cleanupTimer = setInterval(run, DAY_MS);
    if (typeof this._cleanupTimer.unref === 'function') this._cleanupTimer.unref();
  }

  async stop() {
    if (this._cleanupTimer) clearInterval(this._cleanupTimer);
    this._cleanupTimer = null;
    if (this._journalTimer) clearInterval(this._journalTimer);
    this._journalTimer = null;
    this._unrespond?.();
    this._unrespond = null;
    this._unrespondMeta?.();
    this._unrespondMeta = null;
    this._unrespondRelease?.();
    this._unrespondRelease = null;
    this._owned.clear();
    await this.flush();
  }
}

/** Process-wide default instance. */
const runLog = new RunLog();
export default runLog;
