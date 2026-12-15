// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tools a chat's run uses to look after its sub-agents (#3196):
 * `list_sub_agents`, `check_sub_agent` and `cancel_sub_agent`.
 *
 * Their definitions are shipped and read in place
 * (`server/defaults/tools/<id>.json`), like `delegate`. They are offered with
 * `delegate` to a person's chat turn of a saved chat while background
 * sub-agents are available (`reportWake.areBackgroundSubAgentsConfigured`),
 * and to the turn a report woke. A sub-agent never gets them
 * (`assemble/fromBrief.js` gives a child only trusted reads of its parent,
 * and these are offered to no child).
 *
 * Each call reads the chat again and acts only on a chat of the run's own
 * principal. What they return is server state: ids, states, times and the
 * report's name; the task is the parent's own words.
 *
 * @module services/delegation/subAgentTools
 */
import logger from '../../utils/logger.js';
import { readShippedToolDefinitions } from '../tools/shippedToolDefinitions.js';
import { localizeTools, platformDefaultLanguage } from '../../utils/toolLocalization.js';
import {
  CANCEL_SUB_AGENT_TOOL_ID,
  CHECK_SUB_AGENT_TOOL_ID,
  LIST_SUB_AGENTS_TOOL_ID,
  SUB_AGENT_TOOL_IDS
} from './subAgentToolIds.js';

export { SUB_AGENT_TOOL_IDS };

const COMPONENT = 'SubAgentTools';

const DEFINITIONS = readShippedToolDefinitions(SUB_AGENT_TOOL_IDS);

/** Sub-agents a list shows at most. */
const MAX_LISTED = 20;

/**
 * The sub-agent tools for a chat turn, localized, or none.
 *
 * @param {Object} params
 * @param {boolean} params.available - background sub-agents are available
 * @param {string|null} [params.chatId]
 * @param {string|null} [params.language]
 * @returns {Object[]}
 */
export function subAgentToolsFor({ available, chatId, language = null }) {
  if (!available || typeof chatId !== 'string' || !chatId) return [];
  return localizeTools(
    SUB_AGENT_TOOL_IDS.map(id => DEFINITIONS.get(id)),
    language || platformDefaultLanguage()
  );
}

function refuse(message) {
  return { error: message, code: 'SUB_AGENT_NOT_FOUND' };
}

/** The parent chat of the call, when it is the run's principal's own. */
async function ownChat(chatId, run, deps) {
  if (typeof chatId !== 'string' || !chatId || !run?.principal) return null;
  const [{ getChatRepository, isPersistableChatId }, { resolveChatOwner }] = await Promise.all([
    import('../chat/ChatRepository.js'),
    import('../chat/chatOwner.js')
  ]);
  if (!isPersistableChatId(chatId)) return null;
  const repository = deps.repository || getChatRepository();
  const chat = await repository.getChat(chatId);
  if (!chat) return null;
  const owner = await resolveChatOwner(run.principal, { mode: chat.identityMode });
  if (!owner?.id || String(owner.id) !== String(chat.ownerId)) return null;
  return { chat, repository };
}

/** What the model reads of one sub-agent. */
function viewOf(item, now) {
  const started = Date.parse(item.startedAt || '');
  const ended = Date.parse(item.endedAt || '');
  return {
    id: item.runId,
    task: item.title,
    state: item.state,
    background: item.background === true,
    startedAt: item.startedAt,
    ...(item.endedAt ? { endedAt: item.endedAt } : {}),
    ...(Number.isFinite(started)
      ? {
          minutes: Math.max(
            0,
            Math.round(((Number.isFinite(ended) ? ended : now) - started) / 60_000)
          )
        }
      : {}),
    ...(item.report ? { report: item.report.name } : {}),
    ...(Number.isInteger(item.openQuestions) ? { openQuestions: item.openQuestions } : {})
  };
}

async function listOf(found, run, deps) {
  const [{ backgroundMaxRunMs, delegatesOfChat }, { isBackgroundRunning }, runLog] =
    await Promise.all([
      import('./chatDelegates.js'),
      import('./background.js'),
      deps.runLog ? Promise.resolve(deps.runLog) : import('../loop/RunLog.js').then(m => m.default)
    ]);
  const { items } = await delegatesOfChat(found.chat, {
    repository: found.repository,
    runLog,
    limit: MAX_LISTED,
    isRunning: isBackgroundRunning,
    maxRunMs: backgroundMaxRunMs(run?.principal)
  });
  return items;
}

/**
 * Run a sub-agent tool call (`runTool` dispatches the ids here).
 *
 * @param {string} toolId
 * @param {Object} params - the model's arguments plus iHub's context (`chatId`, …)
 * @param {Object} [options] - the tool runner's options: `run`
 * @param {Object} [deps] - `repository`, `runLog`, `now`, for tests
 * @returns {Promise<Object>}
 */
export async function runSubAgentTool(toolId, params = {}, options = {}, deps = {}) {
  const run = options.run ?? null;
  const now = deps.now ? deps.now() : Date.now();
  let found;
  try {
    found = await ownChat(params.chatId, run, deps);
  } catch (error) {
    logger.warn('The chat of a sub-agent tool could not be read', {
      component: COMPONENT,
      error: error.message
    });
    found = null;
  }
  if (!found) return refuse('This chat has no sub-agents you can see.');
  if (toolId === LIST_SUB_AGENTS_TOOL_ID) {
    const items = await listOf(found, run, deps);
    return { items: items.map(item => viewOf(item, now)) };
  }
  const id = typeof params.id === 'string' ? params.id.trim() : '';
  if (!id) return refuse('Give the id of a sub-agent from list_sub_agents.');
  if (toolId === CHECK_SUB_AGENT_TOOL_ID) {
    const item = (await listOf(found, run, deps)).find(entry => entry.runId === id);
    if (!item) return refuse('No sub-agent of this chat has this id. Use list_sub_agents.');
    return viewOf(item, now);
  }
  if (toolId === CANCEL_SUB_AGENT_TOOL_ID) {
    const { stopBackground } = await import('./background.js');
    const stopped = await stopBackground(found.chat.id, id);
    if (!stopped) {
      return refuse(
        'No sub-agent of this chat works in the background under this id. It may have ended already: use list_sub_agents.'
      );
    }
    logger.info('Background sub-agent stopped by its parent chat', { component: COMPONENT });
    return { id, state: 'stopped' };
  }
  throw new Error(`Unknown sub-agent tool: ${toolId}`);
}
