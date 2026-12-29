// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who may queue a run, and who may run one now: the quota of a principal and
 * the pools of runs that execute at once (#3777, #3781).
 *
 * There is one reservation state and no lock, lease or marker beside it:
 *
 * - **The quota record** of a principal (`run-admission`, filed under the
 *   principal): the runs it has reserved, queued, running and waiting, one
 *   entry per run `{ runId, state, kind, origin, model, pool, parentRunId?,
 *   claimEpoch?, claimBy?, queuedAt, waitSince?, sightings }` (`waitSince`: when a
 *   woken or put-back run began to wait again). Queued plus running is
 *   limited by `maxQueuedPerUser` (over it: `RUN_QUEUE_FULL`), running runs of
 *   one pool by the pool's per-user cap, waiting runs by `maxWaitingPerUser`.
 *   A waiting run holds no slot.
 * - **The pause record** (`run-pools`, scope {@link PAUSE_SCOPE}): whether
 *   unattended runs are paused and until when the running ones may finish
 *   (`services/run/unattendedPause.js`). No person's id is in it.
 * - **The slot record** of a pool (`run-pools`, filed under nobody): the
 *   slots held, each `{ runId, epoch, model, sightings }`, so a slot belongs
 *   to one claim and freeing it cannot free the slot of a later claim. The
 *   pool's cap and its cap per model are decided by the same record. There are
 *   five pools: `interactive` (a person waits), `unattended` (nobody does) and
 *   `translation` (translating a file: a long job a person started), `export` (an export of chats) and
 *   `pdfAccessibility` (repairing PDFs).
 *
 * Every change of a record is a compare-and-swap made of a create-only write
 * (claim by create, section 2.8 of the implementation plan): a record is a
 * chain of versions `<scope>__<seq>`, and {@link AdmissionStore#transition}
 * lists the chain, reads the highest version n, applies a pure function to it
 * and creates n+1 with `etag: null`. A conflict means another writer created
 * n+1: read again and retry, at most five times. A writer that stalled between
 * its read and its write overwrites nothing; its create fails. After its
 * create the writer lists again: a higher version means that its version was
 * built upon, or that it wrote a sequence number already pruned after a long
 * stall, and in both cases it reads again and applies its function once more,
 * which finds the entry of its run as it should be (every function is
 * idempotent per run id) or decides against it. It then deletes the versions
 * below n: a record is two small documents.
 *
 * Nothing here holds a lock, reads a clock to decide, or trusts a cache: the
 * sweep counts what it sees in `sightings` inside the record, so no two clocks
 * are compared.
 *
 * @module services/run/jobs/admission
 */
import { createHash } from 'node:crypto';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import { getStorage } from '../../../storage/bootstrap.js';
import logger from '../../../utils/logger.js';

const COMPONENT = 'RunAdmission';

/** Where quota records live. */
export const QUOTA_NAMESPACE = RUNTIME_NAMESPACES.runAdmission;

/** Where slot records live. */
export const POOL_NAMESPACE = RUNTIME_NAMESPACES.runPools;

/** Version of the record shape. */
export const ADMISSION_RECORD_VERSION = 1;

/** The pools runs execute in. */
export const POOLS = Object.freeze([
  'interactive',
  'unattended',
  'translation',
  'export',
  'pdfAccessibility'
]);

/** States of a quota entry. */
export const ENTRY_STATES = Object.freeze(['reserved', 'queued', 'running', 'waiting']);

/** How often a transition reads again after a conflict before it gives up. */
export const MAX_TRANSITION_TRIES = 5;

/** Digits of a version in its key: sorts as a number does. */
const SEQ_DIGITS = 10;

/** The code a refused admission answers with (`shared/apiErrors.js`). */
export const RUN_QUEUE_FULL = 'RUN_QUEUE_FULL';

/** Why a claim could not take its place (the job stays queued). */
export const CLAIM_REFUSALS = Object.freeze({
  /** The run is not in its principal's record: it was never acknowledged. */
  NOT_ADMITTED: 'RUN_NOT_ADMITTED',
  /** Another claim of the same run names its own epoch. */
  BUSY: 'RUN_CLAIM_BUSY',
  /** The principal runs as many runs of this pool as it may. */
  USER_FULL: 'RUN_USER_FULL',
  /** The pool (or its share for the model) has no free slot. */
  POOL_FULL: 'RUN_POOL_FULL',
  /** The records could not be changed after several conflicts. */
  CONFLICT: 'RUN_ADMISSION_CONFLICT'
});

/** The scope of a principal's quota record: a hash, since external ids are not safe keys. */
export function quotaScope(principalId) {
  if (typeof principalId !== 'string' || !principalId) {
    throw new TypeError('A quota record needs a principal id');
  }
  return `q_${createHash('sha256').update(principalId).digest('hex').slice(0, 40)}`;
}

/**
 * The scope of the record that says whether unattended runs are paused
 * (`services/run/unattendedPause.js`). It lives beside the slot records, filed
 * under nobody, and names no person: who paused is in the audit log.
 */
export const PAUSE_SCOPE = 'u_pause';

/** The scope of a pool's slot record. */
export function poolScope(pool) {
  if (!POOLS.includes(pool)) throw new TypeError(`Unknown run pool: ${String(pool)}`);
  return `p_${pool}`;
}

/** The key of version `seq` of a record. */
export function versionKey(scope, seq) {
  return `${scope}__${String(seq).padStart(SEQ_DIGITS, '0')}`;
}

/** The version a key names for a scope, or null. */
export function seqOfKey(scope, key) {
  const prefix = `${scope}__`;
  if (typeof key !== 'string' || !key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  return /^\d+$/.test(rest) && rest.length === SEQ_DIGITS ? Number(rest) : null;
}

/** A limit as a number of runs; anything that sets no limit is Infinity. */
export function capOf(value) {
  return Number.isFinite(value) && value >= 0 ? value : Infinity;
}

const clone = value => structuredClone(value);

/** Entries that count against the queue quota (a waiting run does not). */
function countsAgainstQuota(entry) {
  return entry.state === 'reserved' || entry.state === 'queued' || entry.state === 'running';
}

// ---------------------------------------------------------------------------
// The chain of versions.
// ---------------------------------------------------------------------------

/**
 * The versioned records over a document store.
 */
export class AdmissionStore {
  /**
   * @param {Object} [options]
   * @param {Object} [options.documents] - The document facet; default the process-wide one
   * @param {() => number} [options.now] - The clock (ms), only written into records
   * @param {(point: string, info: Object) => (void|Promise<void>)} [options.pause] - Called at
   *   `admission.beforeCreate` (between the read of version n and the create of n+1) and at
   *   `admission.afterCreate`; tests stall a writer there
   */
  constructor({ documents, now, pause } = {}) {
    this._documents = documents || null;
    this._now = typeof now === 'function' ? now : Date.now;
    this._pause = typeof pause === 'function' ? pause : null;
  }

  get documents() {
    const documents = this._documents || getStorage()?.documents;
    if (!documents) throw new Error('Run admission needs the storage provider');
    return documents;
  }

  async _stall(point, info) {
    if (this._pause) await this._pause(point, info);
  }

  /** The versions of a record, ascending. */
  async _versions(namespace, scope) {
    const out = [];
    let cursor = null;
    do {
      const page = await this.documents.list(namespace, {
        prefix: `${scope}__`,
        limit: 1000,
        includeData: false,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        const seq = seqOfKey(scope, doc.key);
        if (seq !== null) out.push(seq);
      }
      cursor = page.nextCursor;
    } while (cursor);
    return out.sort((a, b) => a - b);
  }

  /**
   * A record as it stands: its highest version.
   *
   * @param {string} namespace
   * @param {string} scope
   * @returns {Promise<{seq: number, data: Object|null}>} seq 0 and data null when there is none
   */
  async read(namespace, scope) {
    for (let tries = 0; tries < MAX_TRANSITION_TRIES; tries += 1) {
      const versions = await this._versions(namespace, scope);
      if (versions.length === 0) return { seq: 0, data: null };
      const seq = versions[versions.length - 1];
      const doc = await this.documents.get(namespace, versionKey(scope, seq));
      // Pruned between the listing and the read: a newer one exists.
      if (doc) return { seq, data: doc.data };
    }
    throw new Error('A run admission record kept changing while it was read');
  }

  /**
   * Change a record by creating its next version.
   *
   * `fn` gets a copy of the record's data (or null) and returns
   * `{ data, result }`: `data` is the next version (undefined: nothing to
   * write) and `result` what the caller learns. `fn` must be pure and
   * idempotent per run id: it runs again after a conflict and after a newer
   * version was found.
   *
   * @param {string} namespace
   * @param {string} scope
   * @param {(data: Object|null) => {data?: Object, result?: *}} fn
   * @param {Object} [options]
   * @param {string} [options.ownerId] - Filed under (quota records: the principal)
   * @param {Object} [options.info] - Handed to the pause hook
   * @returns {Promise<{ok: true, result: *, seq: number} | {ok: false, code: string}>}
   */
  async transition(namespace, scope, fn, { ownerId, info = {} } = {}) {
    for (let tries = 0; tries < MAX_TRANSITION_TRIES; tries += 1) {
      const { seq, data } = await this.read(namespace, scope);
      const out = fn(data ? clone(data) : null) || {};
      if (out.data === undefined) return { ok: true, result: out.result, seq };
      const next = seq + 1;
      await this._stall('admission.beforeCreate', { ...info, namespace, scope, seq });
      const record = {
        ...out.data,
        v: ADMISSION_RECORD_VERSION,
        seq: next,
        writtenAt: new Date(this._now()).toISOString()
      };
      try {
        await this.documents.put(namespace, versionKey(scope, next), record, {
          etag: null,
          ...(ownerId ? { ownerId } : {})
        });
      } catch (error) {
        if (error instanceof EtagMismatchError) continue;
        throw error;
      }
      await this._stall('admission.afterCreate', { ...info, namespace, scope, seq: next });
      const versions = await this._versions(namespace, scope);
      const highest = versions.length > 0 ? versions[versions.length - 1] : next;
      // Built upon, or a pruned number written after a long stall: decide again
      // on what is there now.
      if (highest > next) continue;
      for (const old of versions) {
        if (old >= seq) break;
        await this.documents.delete(namespace, versionKey(scope, old)).catch(error =>
          logger.warn('Could not prune an old version of a run admission record', {
            component: COMPONENT,
            namespace,
            error: error.message
          })
        );
      }
      return { ok: true, result: out.result, seq: next };
    }
    return { ok: false, code: CLAIM_REFUSALS.CONFLICT };
  }

  /**
   * The scopes of every record in a namespace (the sweep walks them).
   *
   * @param {string} namespace
   * @returns {Promise<string[]>}
   */
  async scopes(namespace) {
    const scopes = new Set();
    let cursor = null;
    do {
      const page = await this.documents.list(namespace, {
        limit: 1000,
        includeData: false,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        const at = typeof doc.key === 'string' ? doc.key.lastIndexOf('__') : -1;
        if (at > 0) scopes.add(doc.key.slice(0, at));
      }
      cursor = page.nextCursor;
    } while (cursor);
    return [...scopes];
  }
}

// ---------------------------------------------------------------------------
// The transitions.
// ---------------------------------------------------------------------------

function quotaData(data, principalId) {
  return { principalId, entries: Array.isArray(data?.entries) ? data.entries : [] };
}

function poolData(data, pool) {
  return { pool, slots: Array.isArray(data?.slots) ? data.slots : [] };
}

/**
 * Admission and the pools over an {@link AdmissionStore}.
 */
export class Admission {
  /**
   * @param {Object} [options]
   * @param {AdmissionStore} [options.store]
   * @param {() => number} [options.now] - Written into entries (`queuedAt`) for the order of claims
   */
  constructor({ store, now } = {}) {
    this.store = store || new AdmissionStore({ now });
    this._now = typeof now === 'function' ? now : Date.now;
  }

  _quota(principalId, fn, info) {
    return this.store.transition(
      QUOTA_NAMESPACE,
      quotaScope(principalId),
      data => fn(quotaData(data, principalId)),
      { ownerId: principalId, info: { record: 'quota', ...info } }
    );
  }

  _pool(pool, fn, info) {
    return this.store.transition(
      POOL_NAMESPACE,
      poolScope(pool),
      data => fn(poolData(data, pool)),
      { info: { record: 'pool', pool, ...info } }
    );
  }

  /** A principal's record as it stands. */
  async quotaOf(principalId) {
    const { data } = await this.store.read(QUOTA_NAMESPACE, quotaScope(principalId));
    return quotaData(data, principalId);
  }

  /** A pool's record as it stands. */
  async poolOf(pool) {
    const { data } = await this.store.read(POOL_NAMESPACE, poolScope(pool));
    return poolData(data, pool);
  }

  /**
   * (1) Reserve a place for a run: refused with `RUN_QUEUE_FULL` when the
   * principal's queued and running runs fill the quota. A run already in the
   * record keeps its entry (a submit made twice).
   *
   * @param {string} principalId
   * @param {Object} run - `{ runId, kind, origin, pool, model, parentRunId? }`
   * @param {Object} caps - `{ maxQueued }` (Infinity: no quota)
   * @returns {Promise<{ok: true, existing: boolean} | {ok: false, code: string}>}
   */
  async reserve(principalId, run, { maxQueued = Infinity } = {}) {
    const entry = {
      runId: run.runId,
      state: 'reserved',
      kind: run.kind,
      origin: run.origin,
      pool: run.pool,
      model: run.model || null,
      ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}),
      ...(run.agentId ? { agentId: run.agentId } : {}),
      queuedAt: new Date(this._now()).toISOString(),
      sightings: 0
    };
    const done = await this._quota(
      principalId,
      record => {
        const existing = record.entries.find(item => item.runId === run.runId);
        if (existing) return { result: { ok: true, existing: true } };
        if (record.entries.filter(countsAgainstQuota).length >= capOf(maxQueued)) {
          return { result: { ok: false, code: RUN_QUEUE_FULL } };
        }
        return {
          data: { ...record, entries: [...record.entries, entry] },
          result: { ok: true, existing: false }
        };
      },
      { runId: run.runId, step: 'reserve' }
    );
    if (!done.ok) return { ok: false, code: RUN_QUEUE_FULL };
    return done.result;
  }

  /**
   * (3) The job exists: the reservation becomes `queued`. A reservation that
   * is gone (a sweep removed it while this admission stalled) refuses.
   *
   * @returns {Promise<{ok: true} | {ok: false, code: string}>}
   */
  async markQueued(principalId, runId) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry) return { result: { ok: false, code: RUN_QUEUE_FULL } };
        if (entry.state !== 'reserved') return { result: { ok: true } };
        return {
          data: {
            ...record,
            entries: record.entries.map(item =>
              item.runId === runId ? { ...item, state: 'queued', sightings: 0 } : item
            )
          },
          result: { ok: true }
        };
      },
      { runId, step: 'queued' }
    );
    return done.ok ? done.result : { ok: false, code: RUN_QUEUE_FULL };
  }

  /**
   * Remove a run from its principal's record (settled, refused, or its job
   * could not be created).
   *
   * @param {string} principalId
   * @param {string} runId
   * @param {Object} [options]
   * @param {(entry: Object) => boolean} [options.onlyIf] - Remove only an entry this accepts
   * @returns {Promise<boolean>} Whether an entry was removed
   */
  async remove(principalId, runId, { onlyIf } = {}) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry || (onlyIf && !onlyIf(entry))) return { result: false };
        return {
          data: { ...record, entries: record.entries.filter(item => item.runId !== runId) },
          result: true
        };
      },
      { runId, step: 'remove' }
    );
    return done.ok ? done.result : false;
  }

  /**
   * A claim names its epoch: the entry turns from `queued` into `running` with
   * `claimEpoch` (and the claimer), before any slot is taken. Refused when the
   * run is not in the record, when another claim names its own epoch, or when
   * the principal runs as many runs of this pool as it may.
   *
   * @returns {Promise<{ok: true, entry: Object} | {ok: false, code: string}>}
   */
  async startClaim(principalId, runId, { epoch, claimBy, maxConcurrentPerUser = Infinity }) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry) return { result: { ok: false, code: CLAIM_REFUSALS.NOT_ADMITTED } };
        if (entry.state === 'running') {
          if (entry.claimEpoch === epoch && entry.claimBy === claimBy) {
            return { result: { ok: true, entry } };
          }
          return { result: { ok: false, code: CLAIM_REFUSALS.BUSY } };
        }
        if (entry.state !== 'queued') {
          return { result: { ok: false, code: CLAIM_REFUSALS.BUSY } };
        }
        const running = record.entries.filter(
          item => item.state === 'running' && item.pool === entry.pool
        ).length;
        if (running >= capOf(maxConcurrentPerUser)) {
          return { result: { ok: false, code: CLAIM_REFUSALS.USER_FULL } };
        }
        const next = { ...entry, state: 'running', claimEpoch: epoch, claimBy, sightings: 0 };
        return {
          data: {
            ...record,
            entries: record.entries.map(item => (item.runId === runId ? next : item))
          },
          result: { ok: true, entry: next }
        };
      },
      { runId, step: 'startClaim', epoch }
    );
    return done.ok ? done.result : { ok: false, code: done.code };
  }

  /**
   * A takeover names its epoch: the entry, `running` under the silent
   * holder's epoch `from`, is moved to the taker's epoch `to` (and the taker),
   * before the slot is moved and the epoch created. Refused when the entry no
   * longer names `from` (another taker moved it first, or the holder ended).
   * The same taker moving it twice moves it once.
   *
   * @returns {Promise<{ok: true, entry: Object} | {ok: false, code: string}>}
   */
  async moveClaim(principalId, runId, { from, to, claimBy }) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry) return { result: { ok: false, code: CLAIM_REFUSALS.NOT_ADMITTED } };
        if (entry.state === 'running' && entry.claimEpoch === to && entry.claimBy === claimBy) {
          return { result: { ok: true, entry } };
        }
        if (entry.state !== 'running' || entry.claimEpoch !== from) {
          return { result: { ok: false, code: CLAIM_REFUSALS.BUSY } };
        }
        const next = { ...entry, claimEpoch: to, claimBy, sightings: 0 };
        return {
          data: {
            ...record,
            entries: record.entries.map(item => (item.runId === runId ? next : item))
          },
          result: { ok: true, entry: next }
        };
      },
      { runId, step: 'moveClaim', epoch: to }
    );
    return done.ok ? done.result : { ok: false, code: done.code };
  }

  /**
   * The entry goes back to `queued`, when it still names `epoch` (a claim that
   * lost its create, a pool without a free slot, the sweep after its fence).
   *
   * @returns {Promise<boolean>}
   */
  async backToQueued(principalId, runId, epoch) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry || entry.state !== 'running' || entry.claimEpoch !== epoch) {
          return { result: false };
        }
        const { claimEpoch: _epoch, claimBy: _by, ...rest } = entry;
        return {
          data: {
            ...record,
            entries: record.entries.map(item =>
              item.runId === runId
                ? // Claimed before: the submitter's grace is over for it. It
                  // keeps its place in the order (`queuedAt`); its wait for a
                  // place starts now (`waitSince`, the queue-time metric).
                  {
                    ...rest,
                    state: 'queued',
                    sightings: 0,
                    requeued: true,
                    waitSince: new Date(this._now()).toISOString()
                  }
                : item
            )
          },
          result: true
        };
      },
      { runId, step: 'backToQueued', epoch }
    );
    return done.ok ? done.result : false;
  }

  /**
   * A run starts to wait: its entry becomes `waiting` (it holds no slot any
   * more), refused when the principal has `maxWaiting` runs that wait for an
   * approval already. A run that waits for its model (`forModel`) goes on by
   * itself: it is never refused and does not count.
   * With `epoch` (a holder that ends its own claim), an entry that runs under
   * another epoch is left alone: a takeover moved it to its own epoch, and the
   * new holder decides (`moved`).
   *
   * @param {string} principalId
   * @param {string} runId
   * @param {Object} [options]
   * @param {number} [options.maxWaiting]
   * @param {boolean} [options.forModel] - It waits for its model, not for a person
   * @param {number} [options.epoch] - Only while the entry runs under this epoch
   * @returns {Promise<{ok: boolean, code?: string, moved?: boolean}>}
   */
  async toWaiting(principalId, runId, { maxWaiting = Infinity, epoch, forModel = false } = {}) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry) return { result: { ok: false, code: CLAIM_REFUSALS.NOT_ADMITTED } };
        if (entry.state === 'waiting') return { result: { ok: true } };
        if (
          Number.isInteger(epoch) &&
          entry.state === 'running' &&
          Number.isInteger(entry.claimEpoch) &&
          entry.claimEpoch !== epoch
        ) {
          return { result: { ok: false, code: CLAIM_REFUSALS.BUSY, moved: true } };
        }
        const waiting = record.entries.filter(
          item => item.state === 'waiting' && item.forModel !== true
        ).length;
        if (!forModel && waiting >= capOf(maxWaiting)) {
          return { result: { ok: false, code: RUN_QUEUE_FULL } };
        }
        const { claimEpoch: _epoch, claimBy: _by, ...rest } = entry;
        return {
          data: {
            ...record,
            entries: record.entries.map(item =>
              item.runId === runId
                ? { ...rest, state: 'waiting', sightings: 0, ...(forModel ? { forModel } : {}) }
                : item
            )
          },
          result: { ok: true }
        };
      },
      { runId, step: 'toWaiting' }
    );
    return done.ok ? done.result : { ok: false, code: done.code };
  }

  /**
   * A waiting run is woken: its entry becomes `queued` and waits for a slot
   * like any other. A run without an entry (written before the executor
   * existed) is not woken here; its caller submits it.
   *
   * @returns {Promise<boolean>} Whether the entry is queued now
   */
  async wake(principalId, runId) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry) return { result: false };
        if (entry.state === 'queued') return { result: true };
        if (entry.state !== 'waiting') return { result: false };
        const { forModel: _forModel, ...rest } = entry;
        return {
          data: {
            ...record,
            entries: record.entries.map(item =>
              item.runId === runId
                ? {
                    ...rest,
                    state: 'queued',
                    queuedAt: new Date(this._now()).toISOString(),
                    waitSince: new Date(this._now()).toISOString(),
                    sightings: 0
                  }
                : item
            )
          },
          result: true
        };
      },
      { runId, step: 'wake' }
    );
    return done.ok ? done.result : false;
  }

  /**
   * Take a slot of the pool for the claim `{ runId, epoch }` when the pool and
   * its share for the model have one free. The same claim taking it twice
   * takes it once.
   *
   * @returns {Promise<{ok: true} | {ok: false, code: string}>}
   */
  async takeSlot(pool, { runId, epoch, model }, { maxConcurrent, maxPerModel } = {}) {
    const done = await this._pool(
      pool,
      record => {
        if (record.slots.some(slot => slot.runId === runId && slot.epoch === epoch)) {
          return { result: { ok: true } };
        }
        if (record.slots.length >= capOf(maxConcurrent)) {
          return { result: { ok: false, code: CLAIM_REFUSALS.POOL_FULL } };
        }
        const forModel = record.slots.filter(slot => slot.model === (model || null)).length;
        if (forModel >= capOf(maxPerModel)) {
          return { result: { ok: false, code: CLAIM_REFUSALS.POOL_FULL } };
        }
        return {
          data: {
            ...record,
            slots: [...record.slots, { runId, epoch, model: model || null, sightings: 0 }]
          },
          result: { ok: true }
        };
      },
      { runId, step: 'takeSlot', epoch }
    );
    return done.ok ? done.result : { ok: false, code: done.code };
  }

  /**
   * Move the slot of the claim `{ runId, from }` to the epoch `to` in one
   * transition: the pool never counts the run twice and never loses its
   * place in between (a takeover). A run whose slot was freed meanwhile takes
   * a free one when the pool has it; a slot already moved stays.
   *
   * @returns {Promise<{ok: true} | {ok: false, code: string}>}
   */
  async moveSlot(pool, { runId, from, to, model }, { maxConcurrent, maxPerModel } = {}) {
    const done = await this._pool(
      pool,
      record => {
        if (record.slots.some(slot => slot.runId === runId && slot.epoch === to)) {
          return { result: { ok: true } };
        }
        const index = record.slots.findIndex(slot => slot.runId === runId && slot.epoch === from);
        if (index !== -1) {
          return {
            data: {
              ...record,
              slots: record.slots.map((slot, at) =>
                at === index ? { ...slot, epoch: to, sightings: 0 } : slot
              )
            },
            result: { ok: true }
          };
        }
        if (record.slots.length >= capOf(maxConcurrent)) {
          return { result: { ok: false, code: CLAIM_REFUSALS.POOL_FULL } };
        }
        const forModel = record.slots.filter(slot => slot.model === (model || null)).length;
        if (forModel >= capOf(maxPerModel)) {
          return { result: { ok: false, code: CLAIM_REFUSALS.POOL_FULL } };
        }
        return {
          data: {
            ...record,
            slots: [...record.slots, { runId, epoch: to, model: model || null, sightings: 0 }]
          },
          result: { ok: true }
        };
      },
      { runId, step: 'moveSlot', epoch: to }
    );
    return done.ok ? done.result : { ok: false, code: done.code };
  }

  /**
   * Free the slot of the claim `{ runId, epoch }` (never the slot of another
   * claim of the same run).
   *
   * @returns {Promise<boolean>}
   */
  async releaseSlot(pool, runId, epoch) {
    const done = await this._pool(
      pool,
      record => {
        if (!record.slots.some(slot => slot.runId === runId && slot.epoch === epoch)) {
          return { result: false };
        }
        return {
          data: {
            ...record,
            slots: record.slots.filter(slot => !(slot.runId === runId && slot.epoch === epoch))
          },
          result: true
        };
      },
      { runId, step: 'releaseSlot', epoch }
    );
    return done.ok ? done.result : false;
  }

  /**
   * Count a sighting of an entry the sweep finds suspicious, or clear its
   * count. Only an entry still in `state` (and naming `epoch`, when given) is
   * counted.
   *
   * @returns {Promise<number|null>} The count after the change, null when the entry moved on
   */
  async sightEntry(principalId, runId, { state, epoch, clear = false }) {
    const done = await this._quota(
      principalId,
      record => {
        const entry = record.entries.find(item => item.runId === runId);
        if (!entry || entry.state !== state) return { result: null };
        if (epoch !== undefined && entry.claimEpoch !== epoch) return { result: null };
        const sightings = clear ? 0 : (entry.sightings || 0) + 1;
        if (sightings === (entry.sightings || 0)) return { result: sightings };
        return {
          data: {
            ...record,
            entries: record.entries.map(item =>
              item.runId === runId ? { ...item, sightings } : item
            )
          },
          result: sightings
        };
      },
      { runId, step: 'sightEntry' }
    );
    return done.ok ? done.result : null;
  }

  /**
   * Count a sighting of a slot without an entry that holds it, or clear its count.
   *
   * @returns {Promise<number|null>}
   */
  async sightSlot(pool, runId, epoch, { clear = false } = {}) {
    const done = await this._pool(
      pool,
      record => {
        const slot = record.slots.find(item => item.runId === runId && item.epoch === epoch);
        if (!slot) return { result: null };
        const sightings = clear ? 0 : (slot.sightings || 0) + 1;
        if (sightings === (slot.sightings || 0)) return { result: sightings };
        return {
          data: {
            ...record,
            slots: record.slots.map(item =>
              item.runId === runId && item.epoch === epoch ? { ...item, sightings } : item
            )
          },
          result: sightings
        };
      },
      { runId, step: 'sightSlot', epoch }
    );
    return done.ok ? done.result : null;
  }

  /**
   * The record that says whether unattended runs are paused, as stored
   * (`services/run/unattendedPause.js` reads it).
   *
   * @returns {Promise<Object|null>} Null when it was never written
   */
  async pauseRecord() {
    const { data } = await this.store.read(POOL_NAMESPACE, PAUSE_SCOPE);
    return data;
  }

  /**
   * Change the pause record: `fn` gets the record as it stands (or null) and
   * returns the next one, or undefined to leave it. A conflict reads again,
   * like every other change of a record.
   *
   * @param {(record: Object|null) => (Object|undefined)} fn
   * @returns {Promise<{ok: true, record: Object|null} | {ok: false, code: string}>}
   */
  async changePause(fn) {
    const done = await this.store.transition(
      POOL_NAMESPACE,
      PAUSE_SCOPE,
      data => {
        const next = fn(data ? clone(data) : null);
        return next === undefined ? { result: data } : { data: next, result: next };
      },
      { info: { record: 'pause' } }
    );
    return done.ok ? { ok: true, record: done.result ?? null } : done;
  }

  /**
   * Every principal's record and every pool's record, for the sweep.
   *
   * @returns {Promise<{quotas: Array<{principalId: string, entries: Object[]}>,
   *   pools: Array<{pool: string, slots: Object[]}>}>}
   */
  async snapshot() {
    const quotas = [];
    for (const scope of await this.store.scopes(QUOTA_NAMESPACE)) {
      const { data } = await this.store.read(QUOTA_NAMESPACE, scope);
      if (data?.principalId) quotas.push(quotaData(data, data.principalId));
    }
    const pools = [];
    for (const pool of POOLS) pools.push(await this.poolOf(pool));
    return { quotas, pools };
  }
}

let defaultAdmission = null;

/** The process-wide admission. */
export function getAdmission() {
  defaultAdmission ??= new Admission();
  return defaultAdmission;
}

/** Whether the storage provider can hold the records (create-only writes). */
export function providerSupportsAdmission(provider = getStorage()) {
  return provider?.getCapabilities?.()?.conditionalWrites === true;
}

export default Admission;
