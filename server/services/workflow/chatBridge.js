// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat bridge for browser disconnect resilience.
 *
 * Three pieces of state that survive a single chat SSE drop:
 *  - pendingFinish: workflows that completed while the chat was disconnected.
 *    On reconnect we drain this so the chat bubble fills in (result + chunk +
 *    done) instead of silently dropping the answer.
 *
 *  - replayStateFromExecution: builds an event log from persisted state so a
 *    reconnecting client can catch up on steps it missed for a still-running
 *    workflow.
 *
 *  - runningWorkflows: the workflow run each chat waits for, on the worker that
 *    bridges it. A client that opens the chat again gets that run's frames
 *    from it (chatWorkflowFrames): that it runs, its steps so far and the
 *    question it waits on. The run's own ledger holds the rest.
 *
 * The first two are bounded:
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
import { buildEnvelope } from '../loop/RunStream.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';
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
 * @returns {Array<{nodeId: string, nodeName: string, nodeType: string, status: string, executionId: string, chatVisible: boolean}>}
 */
export function buildReplayStepsFromState(state, workflow, language = 'en') {
  if (!state || !workflow) return [];

  const events = [];
  const replay = (nodeId, status) => {
    const step = chatStepOf(workflow, nodeId, language);
    if (!step || !step.chatVisible) return;
    const { hiddenByAdmin: _hidden, ...shown } = step;
    events.push({ nodeId, ...shown, status, executionId: state.executionId });
  };
  // Finished steps in the order they finished, then the running ones.
  for (const nodeId of state.completedNodes || []) replay(nodeId, 'completed');
  for (const nodeId of state.currentNodes || []) replay(nodeId, 'running');
  return events;
}

/**
 * chatId → the workflow run its answer waits for, on the worker that bridges
 * it. One entry per chat with a running workflow, removed when the run ends.
 */
const runningWorkflows = new Map();

/**
 * Keep what a client that comes back needs to show the running workflow.
 *
 * @param {string} chatId
 * @param {Object} entry
 * @param {string} entry.executionId
 * @param {string} entry.workflowId
 * @param {string|null} entry.parentRunId - The chat run the workflow runs in, or
 *   null for a workflow the person started with an @mention (it is the run itself).
 * @param {string|null} [entry.messageId] - The message an @mention answers.
 * @param {boolean} entry.planned - The run writes its own plan.
 * @param {Object} entry.workflow - The definition the run started with.
 * @param {string} entry.workflowName
 * @param {string} entry.language
 * @param {{stateManager: Object}} entry.engine
 */
export function keepRunningWorkflow(chatId, entry) {
  runningWorkflows.set(chatId, { ...entry, question: null });
}

/** The question the run waits on, or null once it goes on. */
export function setRunningWorkflowQuestion(chatId, executionId, question) {
  const entry = runningWorkflows.get(chatId);
  if (entry?.executionId === executionId) entry.question = question;
}

/** The run ended: a newer run of the same chat stays. */
export function forgetRunningWorkflow(chatId, executionId) {
  if (runningWorkflows.get(chatId)?.executionId === executionId) runningWorkflows.delete(chatId);
}

/**
 * The frames that show the workflow a chat waits for to a client that did not
 * see it start: the run itself with the chat run it belongs to, its steps so
 * far and the question it waits on. Folding them again changes nothing.
 *
 * @param {string} chatId
 * @param {string} [parentRunId] - Only a workflow of this chat run.
 * @returns {Promise<Object[]>} Unnumbered SSE v2 envelopes, none without such a run
 */
export async function runningWorkflowFrames(chatId, parentRunId) {
  const entry = runningWorkflows.get(chatId);
  if (!entry || (parentRunId !== undefined && entry.parentRunId !== parentRunId)) return [];
  const { executionId, workflowId, workflow, workflowName, language, planned } = entry;
  const state = await entry.engine.stateManager.get(executionId);
  // It ended while its state was read.
  if (runningWorkflows.get(chatId) !== entry) return [];
  const frame = (type, data) => buildEnvelope({ streamId: chatId, runId: executionId, type, data });
  return [
    frame(SSE_V2_EVENTS.RUN_STARTED, {
      kind: 'workflow',
      ...(entry.parentRunId ? { parentRunId: entry.parentRunId } : {}),
      refs: {
        chatId,
        executionId,
        workflowId,
        // Without it a client binds a run it starts anew to its last message.
        ...(entry.messageId ? { messageId: entry.messageId } : {}),
        ...(planned ? { planned: true } : {})
      }
    }),
    ...buildReplayStepsFromState(state, workflow, language).map(step =>
      frame(SSE_V2_EVENTS.PROGRESS_NODE, {
        executionId,
        nodeId: step.nodeId,
        nodeName: step.nodeName,
        nodeType: step.nodeType,
        status: step.status,
        progress: { workflowName, chatVisible: step.chatVisible, replay: true }
      })
    ),
    ...(entry.question
      ? [
          frame(SSE_V2_EVENTS.INTERACTION_RAISED, { interaction: entry.question }),
          frame(SSE_V2_EVENTS.RUN_PAUSED, {
            reason: 'interaction',
            interactionId: entry.question.id
          })
        ]
      : [])
  ];
}
