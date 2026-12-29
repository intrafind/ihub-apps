// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sub-agents that work for a principal now, counted for every server
 * process (#4666).
 *
 * One record per principal beside its run quota (`run-admission`, filed under
 * the principal, scope {@link workingScope}): `{ subAgents: [{ runId, until }] }`.
 * Every change is a create-only write through the {@link AdmissionStore}, so
 * two processes that take a place at once cannot both get the last one.
 *
 * A process that dies never gives its places back. An entry therefore ends by
 * itself at `until`: the time limit of a sub-agent plus {@link GRACE_MS}. A
 * sub-agent cannot work longer than that, so an entry that is over stands for
 * nothing.
 *
 * Without a storage provider that can do create-only writes, and when the
 * store cannot be reached, the count is the one of this process: a sub-agent
 * is never refused because the store failed.
 *
 * @module services/delegation/workingStore
 */
import { createHash } from 'node:crypto';
import {
  AdmissionStore,
  QUOTA_NAMESPACE,
  providerSupportsAdmission
} from '../run/jobs/admission.js';
import logger from '../../utils/logger.js';

const COMPONENT = 'SubAgentWorkingStore';

/** How long past its time limit an entry still counts: clocks of two hosts differ. */
export const GRACE_MS = 2 * 60 * 1000;

/** How long an entry counts when the sub-agent has no time limit. */
export const DEFAULT_TTL_MS = 60 * 60 * 1000;

/** The scope of a principal's record. No quota record has this prefix. */
export function workingScope(principalId) {
  if (typeof principalId !== 'string' || !principalId) {
    throw new TypeError('A record of working sub-agents needs a principal id');
  }
  return `s_${createHash('sha256').update(principalId).digest('hex').slice(0, 40)}`;
}

/** How long an entry counts for a sub-agent with this time limit. */
export function ttlOf(maxWallClockMinutes) {
  const minutes = Number(maxWallClockMinutes);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60 * 1000 + GRACE_MS : DEFAULT_TTL_MS;
}

const alive = (entries, now) =>
  (Array.isArray(entries) ? entries : []).filter(
    entry => entry && typeof entry.runId === 'string' && Number(entry.until) > now
  );

/**
 * The count of working sub-agents per principal.
 */
export class WorkingStore {
  /**
   * @param {Object} [options]
   * @param {AdmissionStore} [options.store] - Default: over the process-wide storage
   * @param {() => number} [options.now]
   * @param {() => boolean} [options.shared] - Whether the storage can hold the records
   */
  constructor({ store, now, shared } = {}) {
    this._now = typeof now === 'function' ? now : Date.now;
    this._store = store || new AdmissionStore({ now: this._now });
    this._shared = typeof shared === 'function' ? shared : () => providerSupportsAdmission();
    /** Per principal: run id to `until`. The count of this process. */
    this._local = new Map();
  }

  _localEntries(principalId) {
    const entries = this._local.get(principalId);
    if (!entries) return new Map();
    const now = this._now();
    for (const [runId, until] of entries) if (until <= now) entries.delete(runId);
    if (entries.size === 0) this._local.delete(principalId);
    return entries;
  }

  _isShared() {
    try {
      return this._shared() === true;
    } catch {
      return false;
    }
  }

  async _transition(principalId, fn) {
    if (!this._isShared()) return null;
    try {
      const out = await this._store.transition(QUOTA_NAMESPACE, workingScope(principalId), fn, {
        ownerId: principalId
      });
      if (out.ok) return out;
      logger.warn('The record of working sub-agents kept changing', { component: COMPONENT });
    } catch (error) {
      logger.warn('The record of working sub-agents could not be written', {
        component: COMPONENT,
        error: error.message
      });
    }
    return null;
  }

  /**
   * Take a place for a sub-agent.
   *
   * @param {string} principalId
   * @param {string} runId - The sub-agent's run
   * @param {Object} [options]
   * @param {number} [options.cap=Infinity] - Places the principal has
   * @param {number} [options.ttlMs] - How long the entry counts ({@link ttlOf})
   * @returns {Promise<{ok: boolean, count: number}>} `count`: working after this call
   */
  async take(principalId, runId, { cap = Infinity, ttlMs = DEFAULT_TTL_MS } = {}) {
    const id = String(principalId);
    const local = this._localEntries(id);
    // The places of this process are known at once: side-by-side calls see them.
    if (!local.has(runId) && local.size >= cap) return { ok: false, count: local.size };
    const until = this._now() + ttlMs;
    local.set(runId, until);
    this._local.set(id, local);
    const out = await this._transition(id, data => {
      const entries = alive(data?.subAgents, this._now());
      const held = entries.find(entry => entry.runId === runId);
      if (held) {
        held.until = until;
        return { data: { subAgents: entries }, result: { ok: true, count: entries.length } };
      }
      if (entries.length >= cap) return { result: { ok: false, count: entries.length } };
      entries.push({ runId, until });
      return { data: { subAgents: entries }, result: { ok: true, count: entries.length } };
    });
    if (!out) return { ok: true, count: local.size };
    if (!out.result.ok) {
      local.delete(runId);
      if (local.size === 0) this._local.delete(id);
    }
    return out.result;
  }

  /**
   * Give a place back. Giving back a place that is not held changes nothing.
   *
   * @param {string} principalId
   * @param {string} runId
   * @returns {Promise<void>}
   */
  async release(principalId, runId) {
    const id = String(principalId);
    const local = this._local.get(id);
    if (local) {
      local.delete(runId);
      if (local.size === 0) this._local.delete(id);
    }
    await this._transition(id, data => {
      const before = Array.isArray(data?.subAgents) ? data.subAgents : [];
      const entries = alive(before, this._now()).filter(entry => entry.runId !== runId);
      if (entries.length === before.length) return {};
      return { data: { subAgents: entries } };
    });
  }

  /** The sub-agents of a principal that work in this process. */
  localCount(principalId) {
    return this._localEntries(String(principalId)).size;
  }

  /**
   * The sub-agents that work for a principal, in every process.
   *
   * @param {string} principalId
   * @returns {Promise<number>}
   */
  async count(principalId) {
    const id = String(principalId);
    if (this._isShared()) {
      try {
        const { data } = await this._store.read(QUOTA_NAMESPACE, workingScope(id));
        return alive(data?.subAgents, this._now()).length;
      } catch (error) {
        logger.warn('The record of working sub-agents could not be read', {
          component: COMPONENT,
          error: error.message
        });
      }
    }
    return this.localCount(id);
  }

  /** Forget the count of this process. Tests only. */
  _reset() {
    this._local.clear();
  }
}

let defaultStore = null;

/** The process-wide store. */
export function getWorkingStore() {
  defaultStore ??= new WorkingStore();
  return defaultStore;
}
