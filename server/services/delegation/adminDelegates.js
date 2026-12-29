// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sub-agents of runs as Admin → Runs shows them (#4663): where each one
 * stands, when it started and ended, why it ended and what it used. Read from
 * the run summary of the sub-agent and from the record on its hidden chat
 * (`ChatRepository.recordDelegate`). Metadata only: never the task, the title,
 * the report or a step.
 *
 * @module services/delegation/adminDelegates
 */

import { isDelegateChat } from '../chat/chatKinds.js';
import { knownUsageOfChat } from '../chat/chatTokenUsage.js';
import logger from '../../utils/logger.js';
import { isBackgroundRunning } from './background.js';
import { delegateItemOf, stillRuns } from './chatDelegates.js';

const COMPONENT = 'adminDelegates';

/** The sub-agents listed for one run at most, newest first. */
export const MAX_SUB_AGENTS_PER_RUN = 50;

/** Hidden chats read at once. */
const READ_BATCH = 10;

/** The state of a sub-agent whose hidden chat holds no record, from its run's status. */
const STATE_OF_STATUS = Object.freeze({
  running: 'running',
  paused: 'running',
  completed: 'completed',
  error: 'failed',
  failed: 'failed',
  aborted: 'stopped',
  cancelled: 'stopped'
});

function textOrNull(value) {
  return typeof value === 'string' && value ? value : null;
}

function count(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * The tokens of a usage record in one number, or null when nothing was counted.
 *
 * @param {Object|null} usage - of a run summary (`promptTokens`, `completionTokens`) or of a
 *   chat (`inputTokens`, `outputTokens`)
 * @returns {number|null}
 */
export function tokensOfUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const input = count(usage.inputTokens) || count(usage.promptTokens);
  const output = count(usage.outputTokens) || count(usage.completionTokens);
  const total = input + output || count(usage.totalTokens);
  return total > 0 ? total : null;
}

/**
 * One sub-agent for the admin, without anything of what it was asked or found.
 *
 * @param {Object} summary - the run summary of the sub-agent
 * @param {Object|null} hidden - its hidden chat, when it has one
 * @returns {Object} `{ runId, parentRunId, state, reason, startedAt, endedAt, tokens,
 *   background }`
 */
export function adminSubAgentOf(summary, hidden) {
  // A chat without a record says nothing of its sub-agent: the run's status does.
  const hasRecord =
    hidden && isDelegateChat(hidden) && hidden.delegate && typeof hidden.delegate === 'object';
  const recorded = hasRecord ? delegateItemOf(hidden) : null;
  // The record of a hidden chat that was used again names another run.
  const record =
    recorded && (!recorded.runId || recorded.runId === summary.runId) ? recorded : null;
  return {
    runId: summary.runId,
    parentRunId: textOrNull(summary.parentRunId),
    state: record?.state || STATE_OF_STATUS[summary.status] || 'running',
    reason: record?.reason ?? null,
    startedAt: record?.startedAt || textOrNull(summary.startedAt),
    endedAt: record?.endedAt || textOrNull(summary.endedAt),
    tokens: tokensOfUsage(summary.usage) ?? tokensOfUsage(record ? knownUsageOfChat(hidden) : null),
    background: record?.background === true
  };
}

/**
 * The sub-agents of run summaries, as the admin sees them. A sub-agent that is
 * recorded as running and no longer runs is `stopped`; one that works in the
 * background and runs offers `actions: ['cancel']`.
 *
 * @param {Object[]} summaries - run summaries of sub-agents
 * @param {Object} [deps]
 * @param {{getChat: Function}|null} [deps.repository] - the chat repository; without one only
 *   the summaries are read
 * @param {{hasEnded: Function}|null} [deps.runLog]
 * @param {(runId: string) => boolean} [deps.isRunning]
 * @returns {Promise<Object[]>} in the order of `summaries`
 */
export async function describeSubAgents(
  summaries,
  { repository = null, runLog = null, isRunning = isBackgroundRunning } = {}
) {
  const items = [];
  for (let i = 0; i < summaries.length; i += READ_BATCH) {
    const batch = summaries.slice(i, i + READ_BATCH);
    const chats = await Promise.all(
      batch.map(summary => {
        const chatId = textOrNull(summary.refs?.chatId);
        if (!repository || !chatId) return null;
        return Promise.resolve(repository.getChat(chatId)).catch(error => {
          logger.warn('The chat of a sub-agent could not be read for the run list', {
            component: COMPONENT,
            error: error.message
          });
          return null;
        });
      })
    );
    batch.forEach((summary, index) => items.push(adminSubAgentOf(summary, chats[index])));
  }
  for (const item of items) {
    if (item.state === 'running' && !(await stillRuns(item, runLog, { isRunning }))) {
      item.state = 'stopped';
    }
    item.actions = item.background && item.state === 'running' ? ['cancel'] : [];
  }
  return items;
}

/**
 * The sub-agents of each run, newest first, at most {@link MAX_SUB_AGENTS_PER_RUN} per run.
 *
 * @param {Object[]} summaries - run summaries of sub-agents, of any run
 * @param {Iterable<string>} runIds - the runs asked for
 * @param {Object} [deps] - {@link describeSubAgents}
 * @returns {Promise<Map<string, {items: Object[], total: number}>>} by the run that started them
 */
export async function subAgentsOfRuns(summaries, runIds, deps) {
  const wanted = new Set(runIds);
  const byParent = new Map();
  for (const summary of summaries) {
    const parent = textOrNull(summary?.parentRunId);
    if (!parent || !wanted.has(parent)) continue;
    const list = byParent.get(parent) || [];
    list.push(summary);
    byParent.set(parent, list);
  }
  const result = new Map();
  for (const [parent, list] of byParent) {
    const newestFirst = list
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
      .slice(0, MAX_SUB_AGENTS_PER_RUN);
    result.set(parent, { items: await describeSubAgents(newestFirst, deps), total: list.length });
  }
  return result;
}
