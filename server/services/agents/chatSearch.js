// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The words of an agent's chats, for `search_chats`: a lexical index beside
 * the chat store.
 *
 *   `agent-chat-text/<agentId>__<chatId>`   title, kind, text of the newest messages
 *
 * Written when a run of the chat ends, removed with the chat. A search reads
 * the documents of one agent only and keeps those of one owner, so it never
 * returns another person's chat. Scoring is plain term frequency over the
 * lower-cased words, with the title counted three times.
 *
 * @module services/agents/chatSearch
 */
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import { entryKey } from './agentChats.js';

/** Namespace of the index. */
export const AGENT_CHAT_TEXT_NAMESPACE = RUNTIME_NAMESPACES.agentChatText;

/** Characters of text kept per chat. */
export const MAX_CHAT_TEXT = 12_000;

/** Messages of a chat whose text is kept, newest first. */
const MAX_MESSAGES = 30;

/** Hits a search answers. */
export const MAX_HITS = 10;

const PAGE_SIZE = 200;
const MAX_SCANNED = 5000;
const EXCERPT_CHARS = 240;

/** The words of a text, lower-cased, of two characters or more. */
export function wordsOf(text) {
  return (
    String(text || '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu) || []
  );
}

/** The text of a message's content: a string, or the text parts of a list. */
function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part === 'string' ? part : part?.text))
      .filter(text => typeof text === 'string')
      .join(' ');
  }
  return '';
}

/**
 * The text kept of a transcript: the newest user and assistant messages,
 * oldest of them first, cut to {@link MAX_CHAT_TEXT} characters from the end.
 *
 * @param {Object[]} messages
 * @returns {string}
 */
export function chatTextOf(messages) {
  const kept = (Array.isArray(messages) ? messages : [])
    .filter(message => message?.role === 'user' || message?.role === 'assistant')
    .slice(-MAX_MESSAGES)
    .map(
      message => `${message.role}: ${textOfContent(message.content).replace(/\s+/g, ' ').trim()}`
    )
    .filter(line => !line.endsWith(': '))
    .join('\n');
  return kept.length > MAX_CHAT_TEXT ? kept.slice(kept.length - MAX_CHAT_TEXT) : kept;
}

/** An excerpt around the first word of the query that the text holds. */
function excerptOf(text, words) {
  const lower = text.toLowerCase();
  const at = words.map(word => lower.indexOf(word)).filter(index => index >= 0);
  const start = at.length > 0 ? Math.max(Math.min(...at) - EXCERPT_CHARS / 3, 0) : 0;
  const excerpt = text
    .slice(start, start + EXCERPT_CHARS)
    .replace(/\s+/g, ' ')
    .trim();
  return `${start > 0 ? '…' : ''}${excerpt}${start + EXCERPT_CHARS < text.length ? '…' : ''}`;
}

/**
 * The lexical index of agent chats on a document store.
 */
export class AgentChatTextIndex {
  constructor({ documents = null } = {}) {
    this.documents = documents || null;
  }

  isAvailable() {
    return Boolean(this.documents);
  }

  /**
   * Write the text of one chat.
   *
   * @param {string} agentId
   * @param {string} chatId
   * @param {{ownerId: string, title?: string, kind?: string, text: string, activityAt?: string}} fields
   * @returns {Promise<void>}
   */
  async put(agentId, chatId, { ownerId, title = '', kind = 'conversation', text, activityAt }) {
    if (!this.isAvailable() || !isAgentId(agentId) || !chatId) return;
    await this.documents.put(
      AGENT_CHAT_TEXT_NAMESPACE,
      entryKey(agentId, chatId),
      {
        agentId,
        chatId,
        ownerId: String(ownerId ?? ''),
        title: String(title || ''),
        kind,
        text: String(text || '').slice(-MAX_CHAT_TEXT),
        activityAt: activityAt || new Date().toISOString()
      },
      { ownerId: agentId }
    );
  }

  /**
   * Search the chats of one agent and one owner.
   *
   * @param {string} agentId
   * @param {Object} params
   * @param {string} params.ownerId - Only chats of this owner.
   * @param {string} params.query
   * @param {string} [params.kind]
   * @param {string} [params.since] - ISO date; only chats active since then.
   * @param {string} [params.excludeChatId] - The chat the search runs in.
   * @param {number} [params.limit]
   * @returns {Promise<Array<{chatId: string, title: string, kind: string, activityAt: string,
   *   score: number, excerpt: string}>>}
   */
  async search(agentId, { ownerId, query, kind, since, excludeChatId, limit = MAX_HITS }) {
    if (!this.isAvailable() || !isAgentId(agentId)) return [];
    const words = [...new Set(wordsOf(query))];
    if (words.length === 0) return [];
    const sinceMs = since ? Date.parse(since) : NaN;
    const hits = [];
    let cursor = null;
    let scanned = 0;
    do {
      const page = await this.documents.list(AGENT_CHAT_TEXT_NAMESPACE, {
        ownerId: agentId,
        limit: PAGE_SIZE,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        scanned += 1;
        const data = doc?.data;
        if (!data || String(data.ownerId) !== String(ownerId)) continue;
        if (excludeChatId && data.chatId === excludeChatId) continue;
        if (kind && data.kind !== kind) continue;
        if (Number.isFinite(sinceMs) && !(Date.parse(data.activityAt) >= sinceMs)) continue;
        const counts = new Map();
        for (const word of wordsOf(data.text)) counts.set(word, (counts.get(word) || 0) + 1);
        for (const word of wordsOf(data.title)) counts.set(word, (counts.get(word) || 0) + 3);
        const matched = words.filter(word => counts.has(word));
        if (matched.length === 0) continue;
        const score =
          matched.length * 10 +
          matched.reduce((sum, word) => sum + Math.min(counts.get(word), 5), 0);
        hits.push({
          chatId: data.chatId,
          title: data.title,
          kind: data.kind,
          activityAt: data.activityAt,
          score,
          excerpt: excerptOf(data.text, matched)
        });
      }
      cursor = page.nextCursor;
    } while (cursor && scanned < MAX_SCANNED);
    return hits
      .sort((a, b) => b.score - a.score || String(b.activityAt).localeCompare(String(a.activityAt)))
      .slice(0, limit);
  }

  /** Remove the text of one chat. */
  async remove(agentId, chatId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !chatId) return false;
    return Boolean(
      await this.documents.delete(AGENT_CHAT_TEXT_NAMESPACE, entryKey(agentId, chatId))
    );
  }

  /**
   * The chats of one agent whose text belongs to one of these owners, read
   * through every page: for erasure, which must also find text whose index
   * entry is already gone.
   *
   * @param {string} agentId
   * @param {{ownerIds: string[]}} params
   * @returns {Promise<string[]>}
   */
  async listChatIdsOf(agentId, { ownerIds }) {
    const only = new Set((ownerIds || []).filter(Boolean).map(String));
    if (!this.isAvailable() || !isAgentId(agentId) || only.size === 0) return [];
    const chatIds = [];
    let cursor = null;
    do {
      const page = await this.documents.list(AGENT_CHAT_TEXT_NAMESPACE, {
        ownerId: agentId,
        limit: PAGE_SIZE,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        if (doc?.data?.chatId && only.has(String(doc.data.ownerId ?? ''))) {
          chatIds.push(doc.data.chatId);
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    return chatIds;
  }

  /** Remove the text of every chat of one agent, through every page. */
  async removeAgent(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return 0;
    let removed = 0;
    let cursor = null;
    const keys = [];
    do {
      const page = await this.documents.list(AGENT_CHAT_TEXT_NAMESPACE, {
        ownerId: agentId,
        limit: PAGE_SIZE,
        includeData: false,
        ...(cursor ? { cursor } : {})
      });
      keys.push(...page.items.map(doc => doc.key));
      cursor = page.nextCursor;
    } while (cursor);
    for (const key of keys) {
      if (await this.documents.delete(AGENT_CHAT_TEXT_NAMESPACE, key)) removed += 1;
    }
    return removed;
  }
}

let cached = null;
let cachedProvider = null;

/** The process-wide index on the configured storage. */
export function getAgentChatTextIndex() {
  const provider = getStorage();
  if (!cached || cachedProvider !== provider) {
    cachedProvider = provider;
    cached = new AgentChatTextIndex({ documents: readFacet(provider, 'documents') });
  }
  return cached;
}
