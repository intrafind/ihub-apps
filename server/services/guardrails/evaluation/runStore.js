// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where guardrail evaluation runs are kept (#4433).
 *
 * One document per run in `guardrail-eval-runs`: state, progress, what was
 * measured and the scores. It holds ids, offsets, kinds and numbers, never a
 * text. What each detector found in each text is one blob per run
 * (`<runId>__items`), read only for the drill-down, where the texts are joined
 * from the set.
 *
 * The newest {@link MAX_RUNS} runs are kept; older ones are deleted when a new
 * run is created.
 *
 * @module services/guardrails/evaluation/runStore
 */
import { randomBytes } from 'node:crypto';
import { getStorage, readFacet } from '../../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';

export const RUNS_NAMESPACE = RUNTIME_NAMESPACES.guardrailEvalRuns;

/** How many runs an installation keeps. */
export const MAX_RUNS = 50;

const itemsKeyOf = runId => `${runId}__items`;

/** A run id that sorts by creation time: `run_<time base36><random>`. */
export function newRunId(now = Date.now()) {
  return `run_${now.toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
}

/** Whether a string can be a run id; anything else is never looked up. */
export function isRunId(value) {
  return typeof value === 'string' && /^run_[0-9a-z]{9}[0-9a-f]{8}$/.test(value);
}

export class RunStore {
  /**
   * @param {{documents?: Object, blobs?: Object}} [facets] - Defaults to the active provider's
   */
  constructor({ documents, blobs } = {}) {
    this._documents = documents;
    this._blobs = blobs;
  }

  get documents() {
    return this._documents ?? readFacet(getStorage(), 'documents');
  }

  get blobs() {
    return this._blobs ?? readFacet(getStorage(), 'blobs');
  }

  /**
   * Every run, newest first. Few enough (at most {@link MAX_RUNS} plus the ones
   * a concurrent create has not pruned yet) to read whole.
   *
   * @returns {Promise<Array<Object>>}
   */
  async all() {
    const runs = [];
    let cursor = null;
    do {
      const page = await this.documents.list(RUNS_NAMESPACE, {
        includeData: true,
        limit: 200,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items || []) if (doc.data) runs.push(doc.data);
      cursor = page.nextCursor;
    } while (cursor);
    return runs.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }

  /**
   * @param {string} runId
   * @returns {Promise<Object|null>}
   */
  async get(runId) {
    if (!isRunId(runId)) return null;
    const doc = await this.documents.get(RUNS_NAMESPACE, runId);
    return doc?.data ?? null;
  }

  /**
   * Store a new run and delete the oldest ones beyond {@link MAX_RUNS}.
   *
   * @param {Object} run - With its `id`
   * @returns {Promise<Object>}
   */
  async create(run) {
    await this.documents.put(RUNS_NAMESPACE, run.id, run, { etag: null });
    const runs = await this.all();
    const ended = runs.filter(r => !['queued', 'running'].includes(r.state));
    const excess = runs.length - MAX_RUNS;
    if (excess > 0) {
      for (const old of ended.slice(-excess)) await this.remove(old.id);
    }
    return run;
  }

  /**
   * Save a run's new state. A run that was deleted meanwhile stays deleted.
   *
   * @param {Object} run
   * @returns {Promise<Object|null>} The run, or `null` when it no longer exists
   */
  async save(run) {
    const current = await this.documents.get(RUNS_NAMESPACE, run.id);
    if (!current) return null;
    try {
      await this.documents.put(RUNS_NAMESPACE, run.id, run, { etag: current.etag });
    } catch (error) {
      if (error?.name !== 'EtagMismatchError') throw error;
      // A cancel landed between the read and the write: keep its request.
      const latest = await this.documents.get(RUNS_NAMESPACE, run.id);
      if (!latest) return null;
      const merged = { ...run, cancelRequested: Boolean(latest.data?.cancelRequested) };
      await this.documents.put(RUNS_NAMESPACE, run.id, merged);
      return merged;
    }
    return run;
  }

  /**
   * Change a run under a compare-and-set, retrying when another write landed.
   *
   * @param {string} runId
   * @param {(run: Object) => Object|null} mutate - Return `null` to leave it as it is
   * @returns {Promise<Object|null>} The stored run, or `null` when there is none
   */
  async update(runId, mutate) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.documents.get(RUNS_NAMESPACE, runId);
      if (!current?.data) return null;
      const next = mutate(current.data);
      if (!next) return current.data;
      try {
        await this.documents.put(RUNS_NAMESPACE, runId, next, { etag: current.etag });
        return next;
      } catch (error) {
        if (error?.name !== 'EtagMismatchError') throw error;
      }
    }
    throw new Error('The evaluation run changed too often to update it');
  }

  /**
   * What each detector found in each text.
   *
   * @param {string} runId
   * @param {Array<{entryId: string, detector: string, found: Array<Object>, error?: string}>} items
   */
  async putItems(runId, items) {
    const body = items.map(item => JSON.stringify(item)).join('\n');
    await this.blobs.put(RUNS_NAMESPACE, itemsKeyOf(runId), body, {
      contentType: 'application/x-ndjson'
    });
  }

  /**
   * @param {string} runId
   * @returns {Promise<Array<Object>>}
   */
  async items(runId) {
    if (!isRunId(runId)) return [];
    const blob = await this.blobs.get(RUNS_NAMESPACE, itemsKeyOf(runId));
    if (!blob) return [];
    return blob.data
      .toString('utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line));
  }

  /**
   * Delete a run and what it found.
   *
   * @param {string} runId
   * @returns {Promise<boolean>} Whether there was a run
   */
  async remove(runId) {
    if (!isRunId(runId)) return false;
    // The record first, so a run whose texts are gone is never shown as done.
    // An interrupted delete leaves at most a blob that no run points to.
    const removed = await this.documents.delete(RUNS_NAMESPACE, runId);
    await this.blobs.delete(RUNS_NAMESPACE, itemsKeyOf(runId));
    return removed;
  }
}

let defaultStore = null;

/** The run store of the active storage provider. */
export function getRunStore() {
  if (!defaultStore) defaultStore = new RunStore();
  return defaultStore;
}
