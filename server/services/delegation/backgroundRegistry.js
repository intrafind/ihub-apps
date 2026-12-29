// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The background sub-agents that work now, kept in storage so that a server
 * start can tell which ones a restart ended (#4667, `lostSubAgents.js`).
 *
 * One record per chat owner beside the run quota (`run-admission`, filed
 * under the owner and erased with them, scope {@link registryScope}):
 * `{ ownerId, background: [entry] }`. An entry holds what a report needs when
 * the process that ran the sub-agent is gone: the parent chat and run, the
 * generation of the wake, the person the wake runs as and the worker that ran
 * it. It holds no task and no title: those are read from the sub-agent's chat.
 *
 * An entry is written when the sub-agent starts and removed when it ended.
 * One that stays stands for a sub-agent that never recorded its end.
 *
 * Without a storage provider that can do create-only writes nothing is kept,
 * and a restart tells the chat nothing, as before.
 *
 * @module services/delegation/backgroundRegistry
 */
import { createHash } from 'node:crypto';
import {
  AdmissionStore,
  QUOTA_NAMESPACE,
  providerSupportsAdmission
} from '../run/jobs/admission.js';
import logger from '../../utils/logger.js';

const COMPONENT = 'SubAgentBackgroundRegistry';

/** The prefix of a registry record's scope. No quota record has it. */
const SCOPE_PREFIX = 'b_';

/** Entries kept per owner; the oldest is dropped first. */
export const MAX_ENTRIES_PER_OWNER = 200;

/** The scope of an owner's record. */
export function registryScope(ownerId) {
  if (typeof ownerId !== 'string' || !ownerId) {
    throw new TypeError('A record of background sub-agents needs an owner id');
  }
  return `${SCOPE_PREFIX}${createHash('sha256').update(ownerId).digest('hex').slice(0, 40)}`;
}

const entriesOf = data =>
  (Array.isArray(data?.background) ? data.background : []).filter(
    entry => entry && typeof entry.runId === 'string' && typeof entry.chatId === 'string'
  );

/**
 * The background sub-agents that have not recorded their end.
 */
export class BackgroundRegistry {
  /**
   * @param {Object} [options]
   * @param {AdmissionStore} [options.store] - Default: over the process-wide storage
   * @param {() => boolean} [options.shared] - Whether the storage can hold the records
   */
  constructor({ store, shared } = {}) {
    this._store = store || new AdmissionStore();
    this._shared = typeof shared === 'function' ? shared : () => providerSupportsAdmission();
  }

  /** Whether entries are kept at all. */
  get available() {
    try {
      return this._shared() === true;
    } catch {
      return false;
    }
  }

  async _transition(ownerId, fn) {
    if (!this.available) return false;
    try {
      const out = await this._store.transition(QUOTA_NAMESPACE, registryScope(ownerId), fn, {
        ownerId
      });
      if (out.ok) return true;
      logger.warn('The record of background sub-agents kept changing', { component: COMPONENT });
    } catch (error) {
      logger.warn('The record of background sub-agents could not be written', {
        component: COMPONENT,
        error: error.message
      });
    }
    return false;
  }

  /**
   * Keep a background sub-agent that starts now.
   *
   * @param {string} ownerId - the parent chat's owner
   * @param {Object} entry
   * @param {string} entry.runId - the sub-agent's run
   * @param {string} entry.chatId - the parent chat
   * @param {string} entry.parentRunId
   * @param {number} entry.generation - of the run its report wakes
   * @param {string} entry.by - the principal of the parent run
   * @param {string} entry.app - the app id
   * @param {Object} entry.owner - the person the wake runs as (`personPrincipalRef`)
   * @param {string} entry.workerId - the process that runs it
   * @param {string} entry.startedAt
   * @param {number} entry.until - when it cannot work any longer
   * @param {string} [entry.language]
   * @param {number} [entry.maxChars] - `subAgents.maxOutputChars`
   * @returns {Promise<boolean>} whether it was written
   */
  async add(ownerId, entry) {
    return this._transition(String(ownerId), data => {
      const entries = entriesOf(data).filter(kept => kept.runId !== entry.runId);
      entries.push({ ...entry });
      return {
        data: { ownerId: String(ownerId), background: entries.slice(-MAX_ENTRIES_PER_OWNER) }
      };
    });
  }

  /**
   * Forget a background sub-agent: it ended, or its end was reported.
   *
   * @param {string} ownerId
   * @param {string} runId
   * @returns {Promise<boolean>} whether the record is without it now
   */
  async remove(ownerId, runId) {
    return this._transition(String(ownerId), data => {
      const before = entriesOf(data);
      const entries = before.filter(entry => entry.runId !== runId);
      if (entries.length === before.length) return {};
      return { data: { ownerId: String(ownerId), background: entries } };
    });
  }

  /**
   * Every entry of every owner.
   *
   * @returns {Promise<Array<Object>>} entries, each with its `ownerId`
   */
  async all() {
    if (!this.available) return [];
    const found = [];
    for (const scope of await this._store.scopes(QUOTA_NAMESPACE)) {
      if (!scope.startsWith(SCOPE_PREFIX)) continue;
      const { data } = await this._store.read(QUOTA_NAMESPACE, scope);
      if (typeof data?.ownerId !== 'string' || !data.ownerId) continue;
      for (const entry of entriesOf(data)) found.push({ ...entry, ownerId: data.ownerId });
    }
    return found;
  }
}

let registry = null;

/** The registry of this process. */
export function getBackgroundRegistry() {
  registry ??= new BackgroundRegistry();
  return registry;
}

/** Use this registry as the process-wide one (null clears it). Tests only. */
export function setBackgroundRegistryForTests(next) {
  registry = next;
}

export default BackgroundRegistry;
