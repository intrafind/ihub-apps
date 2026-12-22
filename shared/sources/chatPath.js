// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The address of a chat of an agent as an answer cites it: the page's path in
 * this iHub (`/agents/{agentId}/chats/{chatId}`), without host or base path,
 * so it stays right when the installation moves. Pure functions.
 *
 * @module shared/sources/chatPath
 */
import { isAgentId } from '../agentDefinition.js';

const MAX_CHAT_ID_CHARS = 200;
const AGENT_CHAT_PATH = /^\/agents\/(agt_[a-f0-9]{32})\/chats\/([^/?#\s]+)$/;

/**
 * A chat of an agent as a source names it, or null when it names none.
 *
 * @param {unknown} value - `{ agentId, chatId }`
 * @returns {{agentId: string, chatId: string}|null}
 */
export function agentChatRefOf(value) {
  const { agentId, chatId } = value && typeof value === 'object' ? value : {};
  if (!isAgentId(agentId) || typeof chatId !== 'string') return null;
  return chatId && chatId.length <= MAX_CHAT_ID_CHARS ? { agentId, chatId } : null;
}

/**
 * @param {string} agentId
 * @param {string} chatId
 * @returns {string}
 */
export function agentChatLink(agentId, chatId) {
  return `/agents/${agentId}/chats/${encodeURIComponent(chatId)}`;
}

/**
 * The chat a path written by {@link agentChatLink} opens; null for any other
 * address, one with a host included.
 *
 * @param {unknown} href
 * @returns {{agentId: string, chatId: string}|null}
 */
export function agentChatOfLink(href) {
  const match = typeof href === 'string' ? AGENT_CHAT_PATH.exec(href) : null;
  if (!match) return null;
  try {
    return agentChatRefOf({ agentId: match[1], chatId: decodeURIComponent(match[2]) });
  } catch {
    return null;
  }
}

const CHAT_CITATION = /([ \t]*)\[([^\][]*)\]\((\/agents\/[^()\s]+)\)/g;

/**
 * A text without its links to chats of an agent, for a reader who cannot open
 * them: a citation (`[1](…)`) goes, a link with its own wording keeps the words.
 *
 * @param {string} text - Markdown
 * @returns {string}
 */
export function withoutAgentChatLinks(text) {
  return text.replace(CHAT_CITATION, (whole, gap, label, href) => {
    if (!agentChatOfLink(href)) return whole;
    return /^\s*\d*\s*$/.test(label) ? '' : `${gap}${label}`;
  });
}
