// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat bridge for browser disconnect resilience.
 *
 * Two pieces of state that survive a single chat SSE drop:
 *  - pendingFinish: workflows that completed while the chat was disconnected.
 *    On reconnect we drain this so the chat bubble fills in (result + chunk +
 *    done) instead of silently dropping the answer.
 *
 *  - replayStateFromExecution: builds an event log from persisted state so a
 *    reconnecting client can catch up on steps it missed for a still-running
 *    workflow.
 *
 * Both are bounded:
 *  - pendingFinish entries expire after 10 minutes (the chat tab is either back
 *    by then or the user has moved on).
 *  - We only stash up to 200 pending finishes; the oldest are evicted first.
 *
 * In cluster mode the stash is mirrored to every worker. The workflow finishes
 * on whichever worker ran it, but the browser's reconnect can land anywhere, so
 * a worker-local stash would leave the answer sitting in a process the
 * reconnecting client never reaches. Entries are small, capped and short-lived,
 * so replicating them is cheaper than routing a lookup.
 */

import logger from '../../utils/logger.js';
import { publish, subscribe } from '../../clusterBus.js';
import { getLocalizedString } from '../../utils/localize.js';
import { isChatVisibleStep, stepTitleOf } from './v2/plan.js';

const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 200;

const RECORD_CHANNEL = 'workflow:pending-finish';
const DRAIN_CHANNEL = 'workflow:pending-drain';

/** chatId → { payload, expiresAt } */
const pendingFinish = new Map();

function evictExpired() {
  const now = Date.now();
  for (const [chatId, entry] of pendingFinish) {
    if (entry.expiresAt <= now) pendingFinish.delete(chatId);
  }
}

/**
 * Stash a finished workflow's chat payload for a disconnected client.
 *
 * @param {string} chatId
 * @param {Object} payload - { workflowName, executionId, status, outputText, outputFormat, errorMsg, isCancelled }
 */
export function recordPendingFinish(chatId, payload) {
  if (!chatId) return;
  stashPendingFinish(chatId, payload);
  publish(RECORD_CHANNEL, { chatId, payload });
}

/**
 * Insert into the local stash without announcing it. Used both by
 * `recordPendingFinish` and by the bus subscriber applying another worker's
 * record, which must not re-publish.
 */
function stashPendingFinish(chatId, payload) {
  evictExpired();
  if (pendingFinish.size >= MAX_PENDING) {
    // Drop oldest
    const oldestKey = pendingFinish.keys().next().value;
    if (oldestKey !== undefined) pendingFinish.delete(oldestKey);
  }
  pendingFinish.set(chatId, { payload, expiresAt: Date.now() + PENDING_TTL_MS });
  logger.debug('Pending workflow finish stashed for disconnected chat', {
    component: 'ChatBridge',
    chatId,
    executionId: payload.executionId
  });
}

/**
 * Pop and return a pending finish payload for the given chatId, if any.
 *
 * @param {string} chatId
 * @returns {Object|null}
 */
export function drainPendingFinish(chatId) {
  if (!chatId) return null;
  evictExpired();
  const entry = pendingFinish.get(chatId);
  if (!entry) return null;
  pendingFinish.delete(chatId);
  // Every worker holds a copy; tell the others this one has been consumed so a
  // later reconnect elsewhere cannot deliver the same finish a second time.
  publish(DRAIN_CHANNEL, { chatId });
  return entry.payload;
}

subscribe(RECORD_CHANNEL, ({ chatId, payload }) => {
  if (!chatId) return;
  stashPendingFinish(chatId, payload);
});

subscribe(DRAIN_CHANNEL, ({ chatId }) => {
  pendingFinish.delete(chatId);
});

/** The node types of the old engine that only open and close a run. */
const FRAME_NODE_TYPES = new Set(['start', 'end']);

/**
 * How a chat shows one step of a workflow: its name in the reader's language,
 * its type and whether it shows at all (`chatVisible`). The server decides
 * that, and the chat renders what it is sent: a workflow of the new engine
 * hides its Start step; one of the old engine hides its start and end nodes
 * and every node its admin set to `chatVisible: false`. `null` for an id the
 * workflow does not have.
 *
 * @param {Object} workflow - The workflow definition.
 * @param {string} id - A step or node id.
 * @param {string} [language]
 * @returns {{nodeName: string, nodeType: string, chatVisible: boolean, hiddenByAdmin?: true}|null}
 */
export function chatStepOf(workflow, id, language = 'en') {
  if (!workflow || typeof id !== 'string') return null;
  if (workflow.schemaVersion === 2) {
    const step = (workflow.steps || []).find(entry => entry.id === id);
    if (!step) return null;
    return {
      nodeName: stepTitleOf(step, language),
      nodeType: step.kind,
      chatVisible: isChatVisibleStep(step)
    };
  }
  const node = (workflow.nodes || []).find(entry => entry.id === id);
  if (!node) return null;
  const name = node.name;
  const nodeName =
    (typeof name === 'string' ? name : name ? getLocalizedString(name, language) : '') || id;
  const hiddenByAdmin = node.config?.chatVisible === false;
  return {
    nodeName,
    nodeType: node.type || 'unknown',
    chatVisible: !hiddenByAdmin && !FRAME_NODE_TYPES.has(node.type),
    // A node its admin hid is not sent to the chat at all, as before.
    ...(hiddenByAdmin ? { hiddenByAdmin: true } : {})
  };
}

/**
 * Build a sequence of replay events from persisted state so the chat catches
 * up on steps it missed for a still-running workflow.
 *
 * Returns step events the caller projects onto `progress/node` frames
 * — already shaped as the same fields the live runner uses.
 *
 * @param {Object} state - The workflow state object from StateManager.get()
 * @param {Object} workflow - The workflow definition (for node name/type lookup)
 * @param {string} language
 * @returns {Array<{nodeName: string, nodeType: string, status: string, executionId: string, chatVisible: boolean}>}
 */
export function buildReplayStepsFromState(state, workflow, language = 'en') {
  if (!state || !workflow) return [];

  const events = [];
  const replay = (nodeId, status) => {
    const step = chatStepOf(workflow, nodeId, language);
    if (!step || !step.chatVisible) return;
    const { hiddenByAdmin: _hidden, ...shown } = step;
    events.push({ ...shown, status, executionId: state.executionId });
  };
  // Finished steps in the order they finished, then the running ones.
  for (const nodeId of state.completedNodes || []) replay(nodeId, 'completed');
  for (const nodeId of state.currentNodes || []) replay(nodeId, 'running');
  return events;
}
