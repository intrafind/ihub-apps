// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A restart tells the chat what was lost (#4667).
 *
 * A background sub-agent works in the memory of one process. When that process
 * ends without it, nothing wrote its report, and its chat waited for good.
 * The sub-agents that work are therefore kept in storage
 * (`backgroundRegistry.js`), and the process that holds the scheduler lock
 * looks at them when it takes the lock and at every rebuild of the report
 * wake source (`reportWake.js`):
 *
 * - an entry whose process ended (`RunExecutor.groundOf`), or whose time is
 *   over, and that no process here runs, is lost;
 * - a lost one whose chat still says `running` gets a report with the reason
 *   `restart`: stored in the parent chat, written to its queue (it wakes the
 *   chat once, like every report), and its row is set to stopped;
 * - an entry whose chat recorded an end, or whose chat is gone, is forgotten.
 *
 * One report per sub-agent: the event has an id made of the sub-agent's run,
 * and a look that finds it does not write it again.
 *
 * @module services/delegation/lostSubAgents
 */
import logger from '../../utils/logger.js';
import { recordSubAgentEnded } from '../../telemetry/metrics.js';
import { getBackgroundRegistry } from './backgroundRegistry.js';
import { isBackgroundRunning } from './background.js';
import { childChatIdOf } from './childRunIds.js';
import { isDelegateChat } from '../chat/chatKinds.js';
import { buildReport, reportPayload } from './report.js';

const COMPONENT = 'LostSubAgents';

/** The id of the report of a sub-agent a restart ended. */
export function lostReportIdOf(childRunId) {
  return `restart-${childRunId}`;
}

async function defaults(deps) {
  const [chatRepository, eventQueue, reportWake, jobStore, childRun] = await Promise.all([
    import('../chat/ChatRepository.js'),
    import('../run/events/EventQueue.js'),
    import('./reportWake.js'),
    import('../run/jobs/JobStore.js'),
    import('./childRun.js')
  ]);
  let groundOf = deps.groundOf;
  if (!groundOf) {
    const { getRunExecutor } = await import('../run/jobs/RunExecutor.js');
    const executor = getRunExecutor();
    groundOf = async workerId => (executor?.groundOf ? executor.groundOf(workerId) : null);
  }
  return {
    registry: deps.registry || getBackgroundRegistry(),
    chats: deps.chats || chatRepository.getChatRepository(),
    queue: deps.queue || eventQueue.getEventQueue(),
    workerId: deps.workerId || jobStore.workerIdOf(),
    groundOf,
    isRunning: deps.isRunning || isBackgroundRunning,
    storeReport: deps.storeReport || childRun.storeReport,
    noteReportWritten: deps.noteReportWritten || reportWake.noteReportWritten,
    REPORT_EVENT_TYPE: reportWake.REPORT_EVENT_TYPE,
    REPORT_ORIGIN: reportWake.REPORT_ORIGIN
  };
}

/** Whether the process that ran an entry is gone, or its time is over. */
async function isLost(entry, { now, workerId, groundOf }) {
  if (Number(entry.until) <= now) return true;
  // Of this process and not running here: it ended and its entry stayed.
  if (entry.workerId === workerId) return true;
  if (typeof entry.workerId !== 'string' || !entry.workerId) return false;
  return (await groundOf(entry.workerId)) === 'exited';
}

/** Report one lost sub-agent to its chat. Returns whether its entry is settled. */
async function settle(entry, now, tools) {
  const { chats, queue, registry } = tools;
  const hidden = await chats.getChat(childChatIdOf(entry.runId));
  const state = hidden?.delegate?.state;
  if (!hidden || !isDelegateChat(hidden) || (state && state !== 'running')) {
    // Its end is recorded, or its chat is gone: nothing to tell.
    await registry.remove(entry.ownerId, entry.runId);
    return 'forgotten';
  }
  const parent = await chats.getChat(entry.chatId);
  if (!parent || String(parent.ownerId) !== String(entry.ownerId)) {
    await registry.remove(entry.ownerId, entry.runId);
    return 'forgotten';
  }
  const title = typeof hidden.title === 'string' ? hidden.title : '';
  const { state: endState, text } = buildReport({
    task: title,
    outcome: { aborted: true },
    language: entry.language,
    restart: true
  });
  const eventId = lostReportIdOf(entry.runId);
  let event = null;
  let artifact = null;
  if (queue.available && !(await queue.find(entry.chatId, eventId))) {
    artifact = await tools.storeReport({
      parentChatId: entry.chatId,
      childRunId: entry.runId,
      title,
      report: text
    });
    const payload = reportPayload({
      childRunId: entry.runId,
      state: endState,
      report: text,
      maxChars: entry.maxChars,
      artifact,
      extra: { title, app: String(entry.app ?? hidden.appId ?? ''), depth: '1' }
    });
    event = await queue.create({
      id: eventId,
      chatId: entry.chatId,
      ownerId: String(entry.ownerId),
      type: tools.REPORT_EVENT_TYPE,
      origin: tools.REPORT_ORIGIN,
      by: String(entry.by || entry.ownerId),
      generation: entry.generation,
      taint: true,
      runId: entry.parentRunId,
      payload: { ...payload, owner: entry.owner }
    });
  }
  const startedAt = hidden.delegate?.startedAt || entry.startedAt || null;
  await chats.recordDelegate(hidden.id, {
    runId: entry.runId,
    parentRunId: entry.parentRunId,
    state: endState,
    reason: 'restart',
    startedAt,
    endedAt: new Date(now).toISOString(),
    ...(artifact?.id ? { reportId: artifact.id, reportName: artifact.name || title } : {}),
    openQuestions: 0,
    background: true
  });
  await registry.remove(entry.ownerId, entry.runId);
  const started = Date.parse(startedAt || '');
  recordSubAgentEnded(
    endState,
    'background',
    Number.isFinite(started) ? Math.max(0, now - started) / 1000 : undefined
  );
  logger.info('A sub-agent that a restart ended was reported to its chat', {
    component: COMPONENT,
    runId: entry.runId,
    parentRunId: entry.parentRunId
  });
  if (event) tools.noteReportWritten(event);
  return 'reported';
}

/**
 * Report the background sub-agents that ended with their process.
 *
 * @param {Object} [deps] - collaborators, for tests
 * @param {number} [deps.now]
 * @param {Object} [deps.registry]
 * @param {Object} [deps.chats] - the chat repository
 * @param {Object} [deps.queue] - the event queue
 * @param {string} [deps.workerId] - this process
 * @param {(workerId: string) => Promise<'exited'|null>} [deps.groundOf]
 * @param {(runId: string) => boolean} [deps.isRunning] - runs in this process
 * @returns {Promise<{reported: number, forgotten: number}>}
 */
export async function reportLostSubAgents(deps = {}) {
  const now = Number.isFinite(deps.now) ? deps.now : Date.now();
  const counts = { reported: 0, forgotten: 0 };
  const registry = deps.registry || getBackgroundRegistry();
  if (!registry.available) return counts;
  const entries = await registry.all();
  if (entries.length === 0) return counts;
  const tools = await defaults({ ...deps, registry });
  for (const entry of entries) {
    try {
      if (tools.isRunning(entry.runId)) continue;
      if (!(await isLost(entry, { now, workerId: tools.workerId, groundOf: tools.groundOf }))) {
        continue;
      }
      counts[await settle(entry, now, tools)] += 1;
    } catch (error) {
      logger.warn('A sub-agent that a restart ended could not be reported', {
        component: COMPONENT,
        runId: entry.runId,
        error: error.code || error.message
      });
    }
  }
  return counts;
}

export default reportLostSubAgents;
