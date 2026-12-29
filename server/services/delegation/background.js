// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The background sub-agents this process runs (#3196): a `delegate` call with
 * `background: true` returns at once, and its child goes on after the parent's
 * answer (`childRun.js`). Each one is kept here with the controller that stops
 * it, so the parent chat's tools (`cancel_sub_agent`), its Stop button and the
 * deletion of the chat can stop it.
 *
 * Kept apart from `childRun.js` so the chat deletion and the routes can reach
 * it without loading the run service. In a cluster a stop reaches the worker
 * that runs the child over the cluster bus ({@link stopBackground},
 * {@link stopBackgroundOfChat}).
 *
 * @module services/delegation/background
 */
import { publish, request, respond, subscribe } from '../../clusterBus.js';

/** Asks the worker that runs a child to stop it (`{ chatId, runId }` → `{ stopped }`). */
export const BACKGROUND_STOP_CHANNEL = 'subagent:stop';
/** Tells every worker to stop the children of a chat (`{ chatId }`). */
export const BACKGROUND_STOP_CHAT_CHANNEL = 'subagent:stop-chat';
/** The cluster bus presence of a run (`loop/RunLog.js` `RUN_PRESENCE_KIND`). */
const RUN_PRESENCE_KIND = 'run';

/** Background sub-agents kept at most; the oldest is forgotten first. */
const MAX_TRACKED = 5000;

/** Asks the worker that runs a child to stop it by its run id (`{ runId, admin }` → `{ stopped }`). */
export const BACKGROUND_STOP_RUN_CHANNEL = 'subagent:stop-run';

/** Why a background sub-agent was stopped. */
export const BACKGROUND_STOP_CODES = Object.freeze({
  CANCELLED: 'SUB_AGENT_CANCELLED',
  // An admin stopped it from Admin → Runs.
  ADMIN: 'SUB_AGENT_STOPPED_BY_ADMIN',
  CHAT_DELETED: 'SUB_AGENT_CHAT_DELETED',
  // The server shuts down: the sub-agent ends with what it has (`childRun.js`).
  SHUTDOWN: 'SUB_AGENT_SERVER_SHUTDOWN'
});

/** By the child's run id. */
const running = new Map();

/** Forget everything. Tests only. */
export function _resetBackground() {
  running.clear();
}

/**
 * Keep a background sub-agent that starts now.
 *
 * @param {string} childRunId
 * @param {Object} entry
 * @param {AbortController} entry.controller - stops it
 * @param {string} entry.chatId - the parent chat
 * @param {string} entry.ownerId - the parent chat's owner
 * @param {string} entry.parentRunId
 * @param {string} entry.title
 * @param {string} entry.startedAt
 * @returns {Function} forgets it (when it ended)
 */
export function registerBackground(childRunId, entry) {
  if (running.size >= MAX_TRACKED && !running.has(childRunId)) {
    running.delete(running.keys().next().value);
  }
  running.set(childRunId, { ...entry, runId: childRunId });
  return () => {
    if (running.get(childRunId)?.controller === entry.controller) running.delete(childRunId);
  };
}

/**
 * The background sub-agents of a chat that work in this process, oldest first.
 *
 * @param {string} chatId
 * @returns {Array<{runId: string, title: string, startedAt: string, parentRunId: string}>}
 */
export function backgroundOfChat(chatId) {
  return [...running.values()]
    .filter(entry => entry.chatId === chatId)
    .map(({ runId, title, startedAt, parentRunId }) => ({ runId, title, startedAt, parentRunId }));
}

/** Whether a background sub-agent works in this process. */
export function isBackgroundRunning(childRunId) {
  return running.has(childRunId);
}

/**
 * Stop a background sub-agent of a chat.
 *
 * @param {string} chatId - the parent chat: a sub-agent of another chat is not stopped
 * @param {string} childRunId
 * @param {string} [code]
 * @returns {boolean} whether one was stopped
 */
export function cancelBackground(chatId, childRunId, code = BACKGROUND_STOP_CODES.CANCELLED) {
  const entry = running.get(childRunId);
  if (!entry || entry.chatId !== chatId) return false;
  if (!entry.controller.signal.aborted) {
    entry.controller.abort(Object.assign(new Error('The sub-agent was stopped'), { code }));
  }
  return true;
}

/**
 * Stop every background sub-agent of this process: the server shuts down.
 *
 * @returns {string[]} the run ids of the ones that were told to stop
 */
export function cancelBackgroundForShutdown() {
  const stopped = [];
  for (const entry of [...running.values()]) {
    if (cancelBackground(entry.chatId, entry.runId, BACKGROUND_STOP_CODES.SHUTDOWN)) {
      stopped.push(entry.runId);
    }
  }
  return stopped;
}

/**
 * Stop every background sub-agent of a chat (the chat is deleted).
 *
 * @param {string} chatId
 * @param {string} [code]
 * @returns {number} how many were stopped
 */
export function cancelBackgroundOfChat(chatId, code = BACKGROUND_STOP_CODES.CHAT_DELETED) {
  let stopped = 0;
  for (const entry of [...running.values()]) {
    if (entry.chatId === chatId && cancelBackground(chatId, entry.runId, code)) stopped += 1;
  }
  return stopped;
}

/**
 * Stop a background sub-agent of a chat, on whichever worker runs it.
 *
 * @param {string} chatId
 * @param {string} childRunId
 * @returns {Promise<boolean>} whether one was stopped
 */
export async function stopBackground(chatId, childRunId) {
  if (cancelBackground(chatId, childRunId)) return true;
  const reply = await request(
    BACKGROUND_STOP_CHANNEL,
    { chatId, runId: childRunId },
    { route: { kind: RUN_PRESENCE_KIND, key: childRunId } }
  );
  return reply?.stopped === true;
}

/**
 * Stop a background sub-agent by its run id, whichever chat started it and on
 * whichever worker it runs. The caller has checked who asks: the person it
 * works for (`POST /api/runs/{runId}/human-events`), or an admin
 * (`POST /api/admin/runs/{runId}/_cancel`, which writes the audit entry).
 *
 * @param {string} childRunId
 * @param {Object} [options]
 * @param {boolean} [options.admin=false] - An admin stops it: its record says so
 * @returns {Promise<boolean>} whether one was stopped
 */
export async function stopBackgroundRun(childRunId, { admin = false } = {}) {
  if (cancelBackgroundRun(childRunId, admin)) return true;
  const reply = await request(
    BACKGROUND_STOP_RUN_CHANNEL,
    { runId: childRunId, admin },
    { route: { kind: RUN_PRESENCE_KIND, key: childRunId } }
  );
  return reply?.stopped === true;
}

/** Stop a background sub-agent of this process by its run id. */
function cancelBackgroundRun(childRunId, admin) {
  const entry = running.get(childRunId);
  if (!entry) return false;
  const code = admin ? BACKGROUND_STOP_CODES.ADMIN : BACKGROUND_STOP_CODES.CANCELLED;
  return cancelBackground(entry.chatId, childRunId, code);
}

/**
 * Stop every background sub-agent of a chat, on every worker (the chat is deleted).
 *
 * @param {string} chatId
 * @returns {number} how many this worker stopped
 */
export function stopBackgroundOfChat(chatId) {
  const stopped = cancelBackgroundOfChat(chatId);
  publish(BACKGROUND_STOP_CHAT_CHANNEL, { chatId });
  return stopped;
}

respond(BACKGROUND_STOP_CHANNEL, payload => {
  if (typeof payload?.chatId !== 'string' || typeof payload?.runId !== 'string') return undefined;
  return cancelBackground(payload.chatId, payload.runId) ? { stopped: true } : undefined;
});

respond(BACKGROUND_STOP_RUN_CHANNEL, payload => {
  if (typeof payload?.runId !== 'string') return undefined;
  return cancelBackgroundRun(payload.runId, payload.admin === true) ? { stopped: true } : undefined;
});

subscribe(BACKGROUND_STOP_CHAT_CHANNEL, payload => {
  if (typeof payload?.chatId === 'string') cancelBackgroundOfChat(payload.chatId);
});
