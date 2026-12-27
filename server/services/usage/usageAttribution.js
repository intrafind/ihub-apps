// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a model call came from, for the usage records (#3781): the origin of
 * the work it was made for, the agent, the scheduled task and the trigger.
 *
 * The code that starts the work runs it inside a scope with these fields
 * ({@link withUsageAttribution}); `LLMClient` reads the scope of the call
 * when it records the call (`usage/callRecord.js`). A scope inside another
 * adds to it: a field the inner scope sets wins, one it leaves out is the
 * outer one's. So a scheduled run names its task and trigger once
 * (`scheduler/tasks/taskExecution.js`), and the run service adds what the
 * run context says (`run/RunService.js`, {@link usageAttributionOfRun}).
 *
 * A scope also names the chat the work is for (`chatId`), which the chat's own
 * token count reads (`chat/chatTokenUsage.js`); the usage record keeps its
 * conversation id. A run without a stored chat of its own (a workflow a chat
 * started) leaves the outer chat in place.
 *
 * @module services/usage/usageAttribution
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isValidId } from '../../utils/pathSecurity.js';

/**
 * The origin of the work a call was made for.
 *
 * - `interactive`: a person's request (a chat, an inference API call, an app
 *   an MCP client or an A2A agent called for its person).
 * - `sub-agent`: a run another run started, counted under the parent's user
 *   and app.
 * - `scheduled`: a scheduled task's run.
 * - `trigger`, `follow-up`: a run a webhook trigger or a follow-up started
 *   (with those features).
 */
export const USAGE_ORIGINS = Object.freeze([
  'interactive',
  'sub-agent',
  'scheduled',
  'trigger',
  'follow-up'
]);

/** What started a scheduled run, as the scheduled task records it. */
export const USAGE_TRIGGERS = Object.freeze([
  'schedule',
  'manual',
  'catch-up',
  'webhook',
  'restart'
]);

/** The usage origin of a run, by the origin of its context. */
const ORIGIN_OF_RUN = Object.freeze({
  person: 'interactive',
  schedule: 'scheduled',
  webhook: 'trigger',
  followup: 'follow-up'
});

const storage = new AsyncLocalStorage();

const ID = /^[A-Za-z0-9._:@-]{1,200}$/;

/**
 * The fields of a scope that are known and valid; the rest is left out.
 *
 * @param {Object} fields
 * @returns {{origin?: string, agentId?: string, taskId?: string, trigger?: string, chatId?: string}}
 */
export function attributionFields(fields = {}) {
  const out = {};
  if (USAGE_ORIGINS.includes(fields?.origin)) out.origin = fields.origin;
  for (const key of ['agentId', 'taskId']) {
    const value = fields?.[key];
    if (typeof value === 'string' && ID.test(value)) out[key] = value;
  }
  if (USAGE_TRIGGERS.includes(fields?.trigger)) out.trigger = fields.trigger;
  if (isValidId(fields?.chatId)) out.chatId = fields.chatId;
  return out;
}

/**
 * Run `fn` with these fields added to the attribution of its model calls.
 *
 * @template T
 * @param {Object} fields - `origin`, `agentId`, `taskId`, `trigger`, `chatId`; unknown or invalid ones are
 *   left out
 * @param {() => T} fn
 * @returns {T}
 */
export function withUsageAttribution(fields, fn) {
  const merged = Object.freeze({ ...(storage.getStore() || {}), ...attributionFields(fields) });
  return storage.run(merged, fn);
}

/**
 * The attribution of the calls made here, or an empty object outside every scope.
 *
 * @returns {Readonly<{origin?: string, agentId?: string, taskId?: string, trigger?: string, chatId?: string}>}
 */
export function currentUsageAttribution() {
  return storage.getStore() || {};
}

/**
 * The attribution a run context gives: a run nested in another is a
 * sub-agent's, any other by its origin; the agent and the scheduled task of
 * the run.
 *
 * @param {Readonly<Object>|null|undefined} context - a run context (`run/RunContext.js`)
 * @returns {{origin?: string, agentId?: string, taskId?: string}}
 */
export function usageAttributionOfRun(context) {
  if (!context || typeof context !== 'object') return {};
  const origin = context.depth > 0 ? 'sub-agent' : ORIGIN_OF_RUN[context.origin];
  return attributionFields({
    origin,
    agentId: context.agentId ?? undefined,
    taskId: context.schedule?.taskId
  });
}

export default { withUsageAttribution, currentUsageAttribution, usageAttributionOfRun };
