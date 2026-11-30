// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Task and context store for the inbound A2A endpoint (`/a2a`).
 *
 * A2A 0.3 is task-oriented: `message/send` creates a Task the client can poll
 * with `tasks/get` and stop with `tasks/cancel`, and a `contextId` groups the
 * messages of one conversation. Both live here.
 *
 * Tasks and contexts are documents on the storage provider (`a2a-tasks`,
 * `a2a-contexts`), owned by the calling principal, with an in-memory copy of
 * the task for the worker that runs it (artifact chunks are not persisted while
 * a task streams). The document is what makes `tasks/get` work on a worker
 * other than the one that ran `message/send`.
 *
 * In-flight runs stay local: the AbortController of a running task is kept
 * per worker, and a cancel that lands elsewhere is relayed over the cluster
 * bus. A task that is cancelled while another worker still runs it keeps its
 * `canceled` state — the running worker re-reads the task before it records a
 * result and drops the result when the task was cancelled meanwhile.
 *
 * Deleting a user ({@link A2aTaskStore#forgetOwner}) also tells every worker
 * to drop its copies of that user's tasks, and a worker never writes back a
 * copy whose document it wrote before and that is gone now: a run that ends
 * after the delete does not put the task of a deleted user in place again.
 *
 * @module services/mcp/a2aTaskStore
 */
import { createHash, randomUUID } from 'node:crypto';
import { requireStorage } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkDocuments } from '../../storage/walk.js';
import { publish, subscribe } from '../../clusterBus.js';
import logger from '../../utils/logger.js';

const COMPONENT = 'A2ATaskStore';

export const A2A_TASKS_NAMESPACE = RUNTIME_NAMESPACES.a2aTasks;
export const A2A_CONTEXTS_NAMESPACE = RUNTIME_NAMESPACES.a2aContexts;

/** Finished tasks are kept this long for `tasks/get`. */
export const TASK_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Contexts nobody wrote to for this long are dropped. */
export const CONTEXT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Messages kept per context (the conversation an app continues). */
export const MAX_CONTEXT_HISTORY = 40;
/** Messages kept on a task's own `history`. */
export const MAX_TASK_HISTORY = 20;
/** Tasks / contexts held in memory per worker before the oldest are dropped. */
const MAX_MEMORY_ENTRIES = 5000;
/** Documents looked at per retention sweep. */
const SWEEP_PAGE_SIZE = 200;

/** Task states after which nothing changes any more. */
export const FINAL_TASK_STATES = Object.freeze(['completed', 'canceled', 'failed', 'rejected']);

const CANCEL_CHANNEL = 'a2a:cancel';
/** Tells every worker to drop its copies of tasks whose owner was deleted. */
const FORGET_CHANNEL = 'a2a:forget';

/**
 * @param {string} state
 * @returns {boolean}
 */
export function isFinalTaskState(state) {
  return FINAL_TASK_STATES.includes(state);
}

/**
 * Storage key of a context. `contextId` is chosen by the caller, so two
 * principals may pick the same one ("default", "support"); keying by owner
 * and context keeps their conversations apart instead of one overwriting the
 * other. The digest also keeps the key path-safe and of fixed length.
 *
 * @param {string} contextId
 * @param {string} ownerId
 * @returns {string}
 */
export function contextStorageKey(contextId, ownerId) {
  const digest = createHash('sha256')
    .update(`${ownerId}\u0000${contextId}`)
    .digest('hex')
    .slice(0, 40);
  return `ctx_${digest}`;
}

/** Insert or refresh `key`, dropping the oldest entries past the cap. */
function remember(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_MEMORY_ENTRIES) {
    map.delete(map.keys().next().value);
  }
}

/**
 * @param {string} state
 * @param {Object} [message] - Agent message describing the status
 * @returns {{state: string, timestamp: string, message?: Object}}
 */
export function taskStatus(state, message) {
  return { state, timestamp: new Date().toISOString(), ...(message ? { message } : {}) };
}

export class A2aTaskStore {
  /**
   * @param {Object} [options]
   * @param {import('../../storage/DocumentStore.js').DocumentStore} [options.documents] -
   *   Document store to persist to; the storage provider's, resolved lazily on
   *   first use, when omitted.
   * @param {() => number} [options.now]
   * @param {boolean} [options.relayCancel=true] - Relay cancellations over the cluster bus
   */
  constructor({ documents, now = () => Date.now(), relayCancel = true } = {}) {
    this._documents = documents || null;
    this.now = now;
    /**
     * Tasks this worker has loaded or runs, newest copy of a running one.
     * @type {Map<string, {task: Object, ownerId: string, skillId: string, updatedAt: number}>}
     */
    this.tasks = new Map();
    /** @type {Map<string, AbortController>} tasks running on this worker */
    this.runs = new Map();
    /** Cursors of the next sweep page for each namespace, so successive
     *  ticks page through the whole namespace instead of re-reading the
     *  same page forever. */
    this._taskSweepCursor = null;
    this._contextSweepCursor = null;
    /**
     * Tasks whose document this worker wrote. When such a document is gone
     * (the owner was deleted, or retention removed it), this worker's copy is
     * not written back.
     * @type {Map<string, true>}
     */
    this._stored = new Map();
    /**
     * Tasks of deleted owners: never loaded or written again on this worker.
     * @type {Map<string, true>}
     */
    this._forgotten = new Map();
    const unsubscribers = relayCancel
      ? [
          subscribe(CANCEL_CHANNEL, payload => {
            const taskId = payload?.taskId;
            if (typeof taskId === 'string') this.abortLocal(taskId);
          }),
          subscribe(FORGET_CHANNEL, payload => {
            const taskIds = Array.isArray(payload?.taskIds) ? payload.taskIds : [];
            this.forgetLocal(taskIds.filter(id => typeof id === 'string'));
          })
        ]
      : [];
    this._unsubscribe = unsubscribers.length
      ? () => unsubscribers.forEach(unsubscribe => unsubscribe())
      : null;
  }

  _docs() {
    return this._documents || requireStorage().documents;
  }

  // ── tasks ────────────────────────────────────────────────────────────────

  /**
   * Create a task in state `submitted`.
   *
   * @param {Object} params
   * @param {string} params.ownerId - Calling principal
   * @param {string} params.skillId - iHub skill the task runs (`app__x`, `workflow__y`)
   * @param {string} [params.contextId] - Existing context, or a new one is minted
   * @param {Object} params.message - The user's A2A Message
   * @returns {Promise<Object>} The task as the protocol shows it
   */
  async createTask({ ownerId, skillId, contextId, message }) {
    const task = {
      id: randomUUID(),
      contextId: contextId || randomUUID(),
      kind: 'task',
      status: taskStatus('submitted'),
      artifacts: [],
      history: [message],
      metadata: { skillId }
    };
    await this._saveTask({ task, ownerId, skillId, updatedAt: this.now() });
    return task;
  }

  /**
   * @param {string} taskId
   * @param {string} ownerId - Only the owner sees the task
   * @returns {Promise<Object|null>}
   */
  async getTask(taskId, ownerId) {
    const entry = await this._loadTask(taskId);
    if (!entry || entry.ownerId !== ownerId) return null;
    return entry.task;
  }

  /**
   * Apply a change to a stored task and persist it.
   *
   * @param {string} taskId
   * @param {(task: Object) => void|false} mutate - Return `false` to leave the task as is
   * @returns {Promise<Object|null>} The updated task, or null when unknown
   */
  async updateTask(taskId, mutate) {
    const entry = await this._loadTask(taskId);
    if (!entry) return null;
    if (mutate(entry.task) === false) return entry.task;
    entry.updatedAt = this.now();
    await this._saveTask(entry);
    return entry.task;
  }

  /**
   * Move a task to `state` unless it already reached a final state.
   *
   * @param {string} taskId
   * @param {string} state
   * @param {Object} [message] - Agent message to attach to the status (and history)
   * @returns {Promise<Object|null>} The task, or null when unknown
   */
  async setStatus(taskId, state, message) {
    return this.updateTask(taskId, task => {
      if (isFinalTaskState(task.status?.state)) return false;
      task.status = taskStatus(state, message);
      if (message) task.history = [...(task.history || []), message].slice(-MAX_TASK_HISTORY);
    });
  }

  /**
   * Set the task's single response artifact (replacing any earlier one).
   *
   * @param {string} taskId
   * @param {Object} artifact - A2A Artifact
   * @returns {Promise<Object|null>}
   */
  async setArtifact(taskId, artifact) {
    return this.updateTask(taskId, task => {
      if (isFinalTaskState(task.status?.state)) return false;
      const others = (task.artifacts || []).filter(a => a.artifactId !== artifact.artifactId);
      task.artifacts = [...others, artifact];
    });
  }

  async _loadTask(taskId) {
    if (typeof taskId !== 'string' || !taskId) return null;
    if (this._forgotten.has(taskId)) return null;
    const local = this.tasks.get(taskId);
    try {
      const doc = await this._docs().get(A2A_TASKS_NAMESPACE, taskId);
      if (doc?.data?.task) {
        const entry = doc.data;
        // A task this worker is still running has the freshest copy in memory
        // (artifact chunks are not persisted while it streams), unless another
        // worker moved it to a final state — a cancel — which wins.
        if (local && !isFinalTaskState(entry.task.status?.state)) return local;
        remember(this.tasks, taskId, entry);
        return entry;
      }
      if (local && this._stored.has(taskId)) {
        // Its document was written and is gone: another worker deleted the
        // task with its owner (or retention removed it). Writing this copy
        // back would put the task of a deleted user in place again.
        this.tasks.delete(taskId);
        this._stored.delete(taskId);
        return null;
      }
    } catch (error) {
      logger.warn("A2A task read failed; using this worker's copy of the task", {
        component: COMPONENT,
        taskId,
        error: error.message
      });
    }
    return local || null;
  }

  async _saveTask(entry) {
    if (this._forgotten.has(entry.task.id)) return;
    remember(this.tasks, entry.task.id, entry);
    try {
      await this._docs().put(A2A_TASKS_NAMESPACE, entry.task.id, entry, {
        ownerId: entry.ownerId
      });
      remember(this._stored, entry.task.id, true);
    } catch (error) {
      logger.warn('A2A task write failed; task is visible on this worker only', {
        component: COMPONENT,
        taskId: entry.task.id,
        error: error.message
      });
    }
  }

  // ── contexts ─────────────────────────────────────────────────────────────

  /**
   * @param {string} contextId
   * @param {string} ownerId
   * @returns {Promise<{contextId: string, ownerId: string, skillId: string, history: Object[], updatedAt: number}|null>}
   */
  async getContext(contextId, ownerId) {
    if (typeof contextId !== 'string' || !contextId) return null;
    if (typeof ownerId !== 'string' || !ownerId) return null;
    const key = contextStorageKey(contextId, ownerId);
    let context = null;
    try {
      const doc = await this._docs().get(A2A_CONTEXTS_NAMESPACE, key);
      if (doc?.data?.contextId) context = doc.data;
    } catch (error) {
      logger.warn('A2A context read failed', {
        component: COMPONENT,
        contextId,
        error: error.message
      });
    }
    if (!context || context.ownerId !== ownerId || context.contextId !== contextId) return null;
    return context;
  }

  /**
   * Record the messages of a finished exchange on its context.
   *
   * @param {Object} params
   * @param {string} params.contextId
   * @param {string} params.ownerId
   * @param {string} params.skillId
   * @param {Object[]} params.messages - Messages to append (user, then agent)
   * @returns {Promise<Object>} The stored context
   */
  async appendToContext({ contextId, ownerId, skillId, messages }) {
    const existing = (await this.getContext(contextId, ownerId)) || {
      contextId,
      ownerId,
      skillId,
      history: []
    };
    const context = {
      ...existing,
      skillId: existing.skillId || skillId,
      history: [...(existing.history || []), ...messages].slice(-MAX_CONTEXT_HISTORY),
      updatedAt: this.now()
    };
    const key = contextStorageKey(contextId, ownerId);
    try {
      await this._docs().put(A2A_CONTEXTS_NAMESPACE, key, context, { ownerId });
    } catch (error) {
      logger.warn('A2A context write failed', {
        component: COMPONENT,
        contextId,
        error: error.message
      });
    }
    return context;
  }

  // ── in-flight runs ───────────────────────────────────────────────────────

  /**
   * Remember the controller of a task running on this worker.
   * @param {string} taskId
   * @param {AbortController} controller
   */
  registerRun(taskId, controller) {
    this.runs.set(taskId, controller);
  }

  /** @param {string} taskId */
  releaseRun(taskId) {
    this.runs.delete(taskId);
  }

  /**
   * Abort a task running on this worker.
   * @param {string} taskId
   * @returns {boolean} True when a local run was aborted
   */
  abortLocal(taskId) {
    const controller = this.runs.get(taskId);
    if (!controller) return false;
    this.runs.delete(taskId);
    try {
      controller.abort(new Error('Task cancelled'));
    } catch {
      /* already aborted */
    }
    return true;
  }

  /**
   * Cancel a task: abort it here or ask the worker running it to, and record
   * the `canceled` state so every worker sees it.
   *
   * @param {string} taskId
   * @param {string} ownerId
   * @returns {Promise<{task: Object|null, cancelable: boolean}>}
   */
  async cancelTask(taskId, ownerId) {
    const task = await this.getTask(taskId, ownerId);
    if (!task) return { task: null, cancelable: false };
    if (isFinalTaskState(task.status?.state)) return { task, cancelable: false };
    if (!this.abortLocal(taskId)) {
      publish(CANCEL_CHANNEL, { taskId });
    }
    const updated = await this.setStatus(taskId, 'canceled');
    return { task: updated || task, cancelable: true };
  }

  // ── retention ────────────────────────────────────────────────────────────

  /**
   * Drop finished tasks and idle contexts past their retention. Looks at one
   * bounded page of each namespace per call, so the sweep stays cheap and
   * catches up over successive ticks.
   *
   * @returns {Promise<{tasks: number, contexts: number}>} What was removed
   */
  async sweep() {
    const now = this.now();
    const removed = { tasks: 0, contexts: 0 };
    for (const [id, entry] of this.tasks) {
      if (now - entry.updatedAt > TASK_RETENTION_MS) {
        this.tasks.delete(id);
        removed.tasks += 1;
      }
    }
    const documents = this._docs();
    try {
      const tasks = await documents.list(A2A_TASKS_NAMESPACE, {
        limit: SWEEP_PAGE_SIZE,
        cursor: this._taskSweepCursor || undefined
      });
      for (const doc of tasks.items || []) {
        const updatedAt = doc.data?.updatedAt || Date.parse(doc.updatedAt) || 0;
        if (now - updatedAt > TASK_RETENTION_MS) {
          if (await documents.delete(A2A_TASKS_NAMESPACE, doc.key)) removed.tasks += 1;
        }
      }
      this._taskSweepCursor = tasks.nextCursor || null;
    } catch (error) {
      this._taskSweepCursor = null;
      logger.warn('A2A retention sweep failed', { component: COMPONENT, error: error.message });
    }
    try {
      const contexts = await documents.list(A2A_CONTEXTS_NAMESPACE, {
        limit: SWEEP_PAGE_SIZE,
        cursor: this._contextSweepCursor || undefined
      });
      for (const doc of contexts.items || []) {
        const updatedAt = doc.data?.updatedAt || Date.parse(doc.updatedAt) || 0;
        if (now - updatedAt > CONTEXT_RETENTION_MS) {
          if (await documents.delete(A2A_CONTEXTS_NAMESPACE, doc.key)) removed.contexts += 1;
        }
      }
      this._contextSweepCursor = contexts.nextCursor || null;
    } catch (error) {
      this._contextSweepCursor = null;
      logger.warn('A2A retention sweep failed', { component: COMPONENT, error: error.message });
    }
    return removed;
  }

  /**
   * Cancel and delete every task and context of an owner: what deleting a
   * user does here. A task still running is cancelled first, wherever it
   * runs, so it stops acting for a user who no longer exists.
   *
   * @param {string|null|undefined} ownerId - Anything but a non-empty string removes nothing
   * @returns {Promise<{cancelled: number, tasks: number, contexts: number}>}
   */
  async forgetOwner(ownerId) {
    const result = { cancelled: 0, tasks: 0, contexts: 0 };
    if (typeof ownerId !== 'string' || !ownerId) return result;
    const documents = this._docs();
    const taskIds = new Set();
    for await (const doc of walkDocuments(documents, A2A_TASKS_NAMESPACE, {
      ownerId,
      includeData: false
    })) {
      taskIds.add(doc.key);
    }
    for (const [taskId, entry] of this.tasks) {
      if (entry?.ownerId === ownerId) taskIds.add(taskId);
    }
    for (const taskId of taskIds) {
      const { cancelable } = await this.cancelTask(taskId, ownerId);
      if (cancelable) result.cancelled += 1;
    }
    // Every worker drops its copies before the documents go, so a run that
    // ends there after the delete does not write its task back.
    const forgotten = [...taskIds];
    this.forgetLocal(forgotten);
    if (forgotten.length > 0) publish(FORGET_CHANNEL, { taskIds: forgotten });
    for (const taskId of forgotten) {
      if (await documents.delete(A2A_TASKS_NAMESPACE, taskId)) result.tasks += 1;
    }
    const contextKeys = [];
    for await (const doc of walkDocuments(documents, A2A_CONTEXTS_NAMESPACE, {
      ownerId,
      includeData: false
    })) {
      contextKeys.push(doc.key);
    }
    for (const key of contextKeys) {
      if (await documents.delete(A2A_CONTEXTS_NAMESPACE, key)) result.contexts += 1;
    }
    return result;
  }

  /**
   * Drop this worker's copies of tasks of a deleted owner, abort their runs,
   * and refuse to load or write them again.
   *
   * @param {string[]} taskIds
   */
  forgetLocal(taskIds) {
    for (const taskId of taskIds) {
      this.abortLocal(taskId);
      this.tasks.delete(taskId);
      this._stored.delete(taskId);
      remember(this._forgotten, taskId, true);
    }
  }

  /** Stop listening on the cluster bus (tests). */
  close() {
    if (this._unsubscribe) this._unsubscribe();
    this._unsubscribe = null;
  }
}

let singleton = null;

/**
 * The process-wide store the `/a2a` routes use.
 * @returns {A2aTaskStore}
 */
export function getA2aTaskStore() {
  if (!singleton) singleton = new A2aTaskStore();
  return singleton;
}

/** Test seam: replace the singleton. */
export function setA2aTaskStoreForTests(store) {
  singleton = store;
}
