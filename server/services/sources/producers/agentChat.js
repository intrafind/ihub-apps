// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Source producer for the agent's earlier chats (`search_chats`,
 * `read_chat`): every chat found or read is a source that opens that chat
 * (`chat: { agentId, chatId }`, `shared/sources/chatPath.js`). Private, as the
 * chats belong to the person the agent works for: a share never carries them.
 *
 * @module services/sources/producers/agentChat
 */
import { agentChatOfLink } from '../../../../shared/sources/index.js';
import {
  AGENT_CHAT_PROVIDER,
  EARLIER_CHAT_TOOL_IDS,
  SEARCH_CHATS_TOOL_ID
} from '../../agents/agentToolIds.js';

/** One chat of a tool result as a source input, or null without a link to it. */
function asSource(entry, fields = {}) {
  const chat = agentChatOfLink(entry?.link);
  if (!chat) return null;
  return {
    provider: AGENT_CHAT_PROVIDER,
    kind: 'item',
    id: chat.chatId,
    title: entry.title,
    snippet: entry.excerpt,
    publishedDate: entry.activityAt,
    chat,
    private: true,
    ...fields
  };
}

const usable = (result, failed) =>
  !failed && Boolean(result) && typeof result === 'object' && !result.error;

export const agentChatSourceProducer = {
  id: AGENT_CHAT_PROVIDER,

  /** @param {{toolId: string}} call */
  matches({ toolId }) {
    return EARLIER_CHAT_TOOL_IDS.includes(toolId);
  },

  /**
   * @param {{toolId: string, result: unknown, failed?: boolean}} call
   * @returns {{resultCount?: number, readOutcome?: 'opened'|'empty'}}
   */
  outcomeOf({ toolId, result, failed }) {
    if (!usable(result, failed)) return {};
    if (toolId === SEARCH_CHATS_TOOL_ID) {
      return Array.isArray(result.results) ? { resultCount: result.results.length } : {};
    }
    return Array.isArray(result.messages)
      ? { readOutcome: result.messages.length > 0 ? 'opened' : 'empty' }
      : {};
  },

  /**
   * @param {{toolId: string, args?: Object, result: unknown, failed?: boolean}} call
   * @returns {{items: Array, queries: string[]}}
   */
  fromToolResult({ toolId, args, result, failed }) {
    if (toolId === SEARCH_CHATS_TOOL_ID) {
      const hits = usable(result, failed) && Array.isArray(result.results) ? result.results : [];
      return {
        items: hits.map(hit => asSource(hit)).filter(Boolean),
        queries: typeof args?.query === 'string' && args.query.trim() ? [args.query] : []
      };
    }
    const read = usable(result, failed) && result.messages?.length > 0;
    return {
      items: [read ? asSource(result, { read: { ok: true } }) : null].filter(Boolean),
      queries: []
    };
  }
};
