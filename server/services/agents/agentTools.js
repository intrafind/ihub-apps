// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tools of agent chats (feature `agents`): `finish_run`, `search_chats`,
 * `read_chat`, `todo_write` and, for an agent that keeps notes of its own,
 * `notes_write`.
 *
 * Their definitions are shipped and read in place
 * (`server/defaults/tools/<id>.json`), like the follow-up tools. They are
 * offered to the model of a chat turn of an agent (`services/tools/appTools.js`)
 * and to no other run. Each call checks again that the chat it runs in is a
 * chat of an agent and the caller's own: the search and the reading reach
 * only chats of the same agent and the same owner.
 *
 * @module services/agents/agentTools
 */
import { readShippedToolDefinitions } from '../tools/shippedToolDefinitions.js';
import { agentChatLink } from '../../../shared/sources/index.js';
import { localizeTools, platformDefaultLanguage } from '../../utils/toolLocalization.js';
import {
  AGENT_TOOL_IDS,
  EARLIER_CHAT_TOOL_IDS,
  FINISH_RUN_TOOL_ID,
  NOTES_WRITE_TOOL_ID,
  READ_CHAT_TOOL_ID,
  SEARCH_CHATS_TOOL_ID,
  TODO_WRITE_TOOL_ID
} from './agentToolIds.js';

const DEFINITIONS = readShippedToolDefinitions(AGENT_TOOL_IDS);

/** Messages `read_chat` answers, newest. */
export const READ_CHAT_MESSAGES = 40;

/** Characters `read_chat` answers in all. */
export const READ_CHAT_CHARS = 20_000;

function refuse(code, message) {
  return { error: true, code, message };
}

/**
 * The tools of an agent chat, localized, or none.
 *
 * @param {Object} params
 * @param {string|null} params.chatId - The chat of the turn.
 * @param {string|null} [params.language]
 * @param {boolean} [params.earlierChats] - Whether the agent may look into its earlier chats
 *   (`content.tools.earlierChats`).
 * @param {boolean} [params.ownNotes] - Whether the agent keeps notes of its own (`content.ownNotes`).
 * @returns {Object[]}
 */
export function agentToolsFor({ chatId, language = null, earlierChats = true, ownNotes = false }) {
  if (typeof chatId !== 'string' || !chatId) return [];
  return localizeTools(
    AGENT_TOOL_IDS.filter(
      id =>
        (earlierChats || !EARLIER_CHAT_TOOL_IDS.includes(id)) &&
        (ownNotes || id !== NOTES_WRITE_TOOL_ID)
    ).map(id => DEFINITIONS.get(id)),
    language || platformDefaultLanguage()
  );
}

/** The chat the call runs in, when it is an agent chat of the caller. */
export async function ownAgentChat(user, chatId, deps) {
  const { authorizeChat } = await import('../chat/chatAccess.js');
  const { agentOfChat } = await import('./agentChats.js');
  const repository = deps.repository;
  if (typeof chatId !== 'string' || !chatId) return null;
  const access = await authorizeChat(chatId, user, {
    ...(repository ? { repository } : {}),
    intent: 'write'
  });
  if (!access.ok || !access.chat) return null;
  const agent = agentOfChat(access.chat);
  return agent ? { chat: access.chat, agent } : null;
}

/**
 * Run a call of a tool of agent chats (`runTool` dispatches the ids here).
 *
 * @param {string} toolId
 * @param {Object} params - The model's arguments plus iHub's context (`user`, `chatId`, …).
 * @param {Object} [options] - The tool runner's options: `run`.
 * @param {Object} [deps] - `repository`, `textIndex`, `index` (tests).
 * @returns {Promise<Object>}
 */
export async function runAgentTool(toolId, params = {}, options = {}, deps = {}) {
  const own = await ownAgentChat(params.user, params.chatId, deps);
  if (!own) return refuse('NOT_AVAILABLE', 'This tool works only in a chat of an agent.');

  if (toolId === FINISH_RUN_TOOL_ID) {
    const { normalizeEnd, rememberRunEnd } = await import('./agentRunEnd.js');
    const checked = normalizeEnd(params);
    if (!checked.ok) return refuse('INVALID', checked.message);
    const runId = options.run?.runId;
    if (!runId) return refuse('NOT_AVAILABLE', 'The run has no id to record its end under.');
    rememberRunEnd(String(runId), checked.end);
    return {
      recorded: true,
      endState: checked.end.endState,
      message: 'Recorded. Now give your final answer to the user.'
    };
  }

  if (toolId === TODO_WRITE_TOOL_ID) {
    // The list lives in the call's arguments; the run's seam shows it
    // (`todoList.js`). Nothing is stored here.
    const { normalizeTodos, openCount } = await import('./todoList.js');
    const checked = normalizeTodos(params.items);
    if (!checked.ok) return refuse('INVALID', checked.message);
    const open = openCount(checked.items);
    return {
      saved: true,
      open,
      message: open ? `Saved. ${open} item(s) open.` : 'Saved. Every item is done.'
    };
  }

  if (toolId === NOTES_WRITE_TOOL_ID) {
    // The agent as stored now, not as the run started: notes switched off
    // since then are off.
    const { getAgentRepository } = await import('./AgentRepository.js');
    const { agentAccessFor } = await import('./agentResolution.js');
    const { writeAgentNotes } = await import('./agentNotes.js');
    const agent = await (deps.agentRepository || getAgentRepository()).get(own.agent.id);
    if (!agent) return refuse('NOT_AVAILABLE', 'This agent is gone.');
    const { permissions } = agentAccessFor(agent, params.user);
    return writeAgentNotes({
      agent,
      user: params.user,
      permissions,
      chatId: own.chat.id,
      notes: params.notes,
      summary: params.summary,
      // Whether the run read content from outside: the run's own, never an argument.
      tainted: options.run?.taint === true,
      ...(deps.memoryStore ? { store: deps.memoryStore } : {})
    });
  }

  if (toolId === SEARCH_CHATS_TOOL_ID) {
    const { getAgentChatTextIndex } = await import('./chatSearch.js');
    const query = typeof params.query === 'string' ? params.query.slice(0, 500) : '';
    if (!query.trim()) return refuse('INVALID', 'query must name the words to look for.');
    const hits = await (deps.textIndex || getAgentChatTextIndex()).search(own.agent.id, {
      ownerId: own.chat.ownerId,
      query,
      kind: typeof params.kind === 'string' ? params.kind : undefined,
      since: typeof params.since === 'string' ? params.since : undefined,
      excludeChatId: own.chat.id
    });
    return {
      results: hits.map(hit => ({
        chatId: hit.chatId,
        link: agentChatLink(own.agent.id, hit.chatId),
        title: hit.title,
        kind: hit.kind,
        activityAt: hit.activityAt,
        excerpt: hit.excerpt
      })),
      ...(hits.length === 0 ? { message: 'No earlier chat of this agent has these words.' } : {})
    };
  }

  if (toolId === READ_CHAT_TOOL_ID) {
    const { getAgentChatIndex } = await import('./agentChats.js');
    const { getChatRepository } = await import('../chat/ChatRepository.js');
    // `chatId` is iHub's context, the chat the call runs in; the model names the earlier chat as `id`.
    const chatId = typeof params.id === 'string' ? params.id : '';
    const target = chatId ? await ownAgentChat(params.user, chatId, deps) : null;
    const entry = target
      ? await (deps.index || getAgentChatIndex()).get(own.agent.id, chatId)
      : null;
    // A chat of another agent, of another person, or none: one answer.
    if (!target || target.agent.id !== own.agent.id || !entry || chatId === own.chat.id) {
      return refuse('NOT_FOUND', 'No earlier chat of this agent has this id.');
    }
    const repository = deps.repository || getChatRepository();
    const { messages } = await repository.getMessages(chatId);
    const kept = [];
    let chars = 0;
    for (const message of [...messages].reverse()) {
      if (message?.role !== 'user' && message?.role !== 'assistant') continue;
      const text =
        typeof message.content === 'string'
          ? message.content
          : (Array.isArray(message.content) ? message.content : [])
              .map(part => part?.text)
              .filter(Boolean)
              .join(' ');
      if (kept.length >= READ_CHAT_MESSAGES || chars + text.length > READ_CHAT_CHARS) break;
      chars += text.length;
      kept.push({ role: message.role, content: text, ...(message.ts ? { at: message.ts } : {}) });
    }
    return {
      chatId,
      link: agentChatLink(own.agent.id, chatId),
      title: target.chat.title || '',
      kind: target.agent.kind,
      ...(entry.activityAt ? { activityAt: entry.activityAt } : {}),
      ...(entry.endState ? { endState: entry.endState } : {}),
      ...(entry.result ? { result: entry.result } : {}),
      messages: kept.reverse(),
      ...(kept.length < messages.length ? { shortened: true } : {})
    };
  }
  throw new Error(`Unknown agent tool: ${toolId}`);
}
