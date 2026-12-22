// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The lessons of an agent (feature `agentLearning`): what its learning job
 * found in its runs, and the job's own state.
 *
 *   `agent-lessons/<agentId>__<lessonId>`   one lesson
 *   `agent-lessons/<agentId>__state`        when the job last read the runs
 *
 * Every document is filed under the agent id, so the lessons go with the
 * agent. A lesson keeps the runs it was seen in as chat ids and times, and
 * whether the run was the owner's: never words of a chat, never who else ran
 * it.
 *
 * @module services/agents/agentLessons
 */
import { randomBytes } from 'node:crypto';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { EtagMismatchError } from '../../storage/errors.js';

/** Namespace of the lessons. */
export const AGENT_LESSONS_NAMESPACE = RUNTIME_NAMESPACES.agentLessons;

/** The key suffix of the job's state. */
const STATE_KEY = 'state';

/** The lessons kept per agent; the oldest decided ones go first. */
export const MAX_LESSONS_PER_AGENT = 200;

const PAGE_SIZE = 200;

/** Whether a string is a lesson id. */
export function isLessonId(id) {
  return typeof id === 'string' && /^lsn_[a-f0-9]{16}$/.test(id);
}

/** A new lesson id. */
export function newLessonId() {
  return `lsn_${randomBytes(8).toString('hex')}`;
}

/**
 * The lesson store on a document store.
 */
async function ifUnchanged(write) {
  try {
    await write();
    return true;
  } catch (error) {
    if (error instanceof EtagMismatchError || error?.name === 'EtagMismatchError') return false;
    throw error;
  }
}

export class AgentLessonStore {
  constructor({ documents = null } = {}) {
    this.documents = documents || null;
  }

  isAvailable() {
    return Boolean(this.documents);
  }

  /**
   * Every lesson of an agent, newest seen first.
   *
   * @param {string} agentId
   * @returns {Promise<Object[]>}
   */
  async list(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return [];
    const found = [];
    let cursor = null;
    do {
      const page = await this.documents.list(AGENT_LESSONS_NAMESPACE, {
        ownerId: agentId,
        limit: PAGE_SIZE,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        if (doc?.data && isLessonId(doc.data.id)) found.push(doc.data);
      }
      cursor = page.nextCursor;
    } while (cursor);
    return found.sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
  }

  /**
   * One lesson.
   *
   * @param {string} agentId
   * @param {string} lessonId
   * @returns {Promise<Object|null>}
   */
  async get(agentId, lessonId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !isLessonId(lessonId)) return null;
    return (await this.documents.get(AGENT_LESSONS_NAMESPACE, `${agentId}__${lessonId}`))?.data;
  }

  /**
   * One lesson with the version it was read at, for a write that must not
   * replace a change made after the read.
   *
   * @param {string} agentId
   * @param {string} lessonId
   * @returns {Promise<{lesson: Object|null, etag: string|null}>} `etag` null when absent
   */
  async getVersioned(agentId, lessonId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !isLessonId(lessonId)) {
      return { lesson: null, etag: null };
    }
    const doc = await this.documents.get(AGENT_LESSONS_NAMESPACE, `${agentId}__${lessonId}`);
    return { lesson: doc?.data || null, etag: doc?.etag || null };
  }

  /**
   * Write one lesson only if it is still at the version read with
   * `getVersioned` (`etag` null: only if it does not exist yet). The storage
   * checks and writes under one lock of the document.
   *
   * @param {Object} lesson
   * @param {string|null} etag
   * @returns {Promise<boolean>} false when the lesson changed meanwhile
   */
  async putIfUnchanged(lesson, etag) {
    if (!this.isAvailable() || !isAgentId(lesson?.agentId) || !isLessonId(lesson?.id)) return false;
    return ifUnchanged(() =>
      this.documents.put(AGENT_LESSONS_NAMESPACE, `${lesson.agentId}__${lesson.id}`, lesson, {
        ownerId: lesson.agentId,
        etag
      })
    );
  }

  /**
   * Remove one lesson only if it is still at the version read.
   *
   * @param {string} agentId
   * @param {string} lessonId
   * @param {string} etag
   * @returns {Promise<boolean>} false when the lesson changed meanwhile
   */
  async removeIfUnchanged(agentId, lessonId, etag) {
    if (!this.isAvailable() || !isAgentId(agentId) || !isLessonId(lessonId)) return false;
    return ifUnchanged(() =>
      this.documents.delete(AGENT_LESSONS_NAMESPACE, `${agentId}__${lessonId}`, { etag })
    );
  }

  /**
   * Write one lesson.
   *
   * @param {Object} lesson - With `agentId` and `id`.
   * @returns {Promise<Object|null>}
   */
  async put(lesson) {
    if (!this.isAvailable() || !isAgentId(lesson?.agentId) || !isLessonId(lesson?.id)) return null;
    const doc = await this.documents.put(
      AGENT_LESSONS_NAMESPACE,
      `${lesson.agentId}__${lesson.id}`,
      lesson,
      { ownerId: lesson.agentId }
    );
    return doc?.data || lesson;
  }

  /**
   * Forget who decided the lessons of an agent, once that person's account is
   * deleted: the lessons of a provided agent outlive its publishers.
   *
   * @param {string} agentId
   * @param {string} userId
   * @returns {Promise<number>} Lessons changed.
   */
  async forgetDecider(agentId, userId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !userId) return 0;
    let changed = 0;
    for (const lesson of await this.list(agentId)) {
      if (String(lesson.decidedBy?.id ?? '') !== String(userId)) continue;
      await this.put({ ...lesson, decidedBy: { id: null, name: null } });
      changed += 1;
    }
    return changed;
  }

  /**
   * Remove one lesson.
   *
   * @param {string} agentId
   * @param {string} lessonId
   * @returns {Promise<boolean>}
   */
  async remove(agentId, lessonId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !isLessonId(lessonId)) return false;
    return Boolean(await this.documents.delete(AGENT_LESSONS_NAMESPACE, `${agentId}__${lessonId}`));
  }

  /**
   * The job's state of an agent: `{ lastPassAt, lastOutcome }`.
   *
   * @param {string} agentId
   * @returns {Promise<Object>}
   */
  async getState(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return {};
    return (
      (await this.documents.get(AGENT_LESSONS_NAMESPACE, `${agentId}__${STATE_KEY}`))?.data || {}
    );
  }

  /**
   * Replace the job's state of an agent.
   *
   * @param {string} agentId
   * @param {Object} state
   * @returns {Promise<Object|null>}
   */
  async putState(agentId, state) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    const doc = await this.documents.put(
      AGENT_LESSONS_NAMESPACE,
      `${agentId}__${STATE_KEY}`,
      { ...state, agentId },
      { ownerId: agentId }
    );
    return doc?.data || state;
  }

  /**
   * Remove every lesson of an agent and the job's state.
   *
   * @param {string} agentId
   * @returns {Promise<void>}
   */
  /**
   * The agents that have lessons or a pass state stored, to find what a
   * deletion left behind.
   *
   * @returns {Promise<string[]>}
   */
  async listAgentIds() {
    if (!this.isAvailable()) return [];
    const ids = new Set();
    let cursor = null;
    do {
      const page = await this.documents.list(AGENT_LESSONS_NAMESPACE, {
        limit: PAGE_SIZE,
        includeData: false,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        const agentId = String(doc?.key || '').split('__')[0];
        if (isAgentId(agentId)) ids.add(agentId);
      }
      cursor = page.nextCursor;
    } while (cursor);
    return [...ids];
  }

  async removeAgent(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return;
    await this.documents.deletePrefix(AGENT_LESSONS_NAMESPACE, `${agentId}__`);
  }
}

let cached = null;
let cachedProvider = null;

/**
 * The process-wide lesson store on the configured storage.
 *
 * @returns {AgentLessonStore}
 */
export function getAgentLessonStore() {
  const provider = getStorage();
  if (!cached || cachedProvider !== provider) {
    cachedProvider = provider;
    cached = new AgentLessonStore({ documents: readFacet(provider, 'documents') });
  }
  return cached;
}

/** How long a decision or a pass's last step waits for the other to finish. */
const LESSONS_LOCK = { ttlMs: 30_000, waitMs: 10_000 };

/**
 * Run `fn` holding one of the agent's learning leases, across the workers
 * that share the storage. `lessons` covers every change of the agent's
 * lessons: a pass's writes, an owner's decision and the deletion of the
 * agent. `pass` covers a whole learning pass, so two passes of one agent never
 * run at once. Without a lock facet (tests with a bare store) `fn` runs alone.
 *
 * @template T
 * @param {'lessons'|'pass'} kind
 * @param {string} agentId
 * @param {() => Promise<T>} fn
 * @param {Object} [options]
 * @param {number} [options.waitMs] - How long to wait for the lease
 * @returns {Promise<T>}
 * @throws {ServiceError} `LEARNING_BUSY` when the lease stayed held
 */
export async function withAgentLearningLock(kind, agentId, fn, { waitMs } = {}) {
  let locks = null;
  try {
    locks = readFacet(getStorage(), 'locks');
  } catch {
    locks = null;
  }
  if (!locks || typeof locks.withLock !== 'function') return fn();
  try {
    return await locks.withLock(`agent-learning-${kind}:${agentId}`, fn, {
      ...LESSONS_LOCK,
      ...(waitMs !== undefined ? { waitMs } : {})
    });
  } catch (error) {
    if (error?.code !== 'LOCK_TIMEOUT') throw error;
    throw new ServiceError('LEARNING_BUSY', 'The agent is looking for lessons already');
  }
}
