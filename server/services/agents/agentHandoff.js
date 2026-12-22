// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Handing a chat over to an agent: a person who worked something out in one
 * chat gives it to an agent, which goes on with it in a chat of its own
 * (agent chat kind `handoff`).
 *
 *   `agent-handoffs/<chatId>`   the frozen transcript of the chat handed over
 *
 * **The handoff is a copy taken once.** The chat it came from goes on, can be
 * edited or deleted; the agent works from what the person handed over and
 * nothing newer, like a share link (`ChatShareRepository`). The text of the
 * messages is copied, and so are the files uploaded to the chat
 * ({@link copyHandoffFiles}): the agent lists and reads them with
 * `chat_files_list` and `chat_files_read`, which are untrusted like the
 * transcript. Pictures attached to messages and the sources of the answers
 * stay in the chat they belong to.
 *
 * **It is data, never instructions.** The transcript never enters the agent's
 * prompt. The agent reads it with the tool `chat_handoff_read`, which is
 * flagged `untrustedInput`: from the step after the read the run is tainted,
 * so an external write needs the person's approval
 * (`services/run/seams/taintGate.js`). The tool takes the handoff from the
 * chat it runs in, never from the model's arguments.
 *
 * The document is keyed by the agent chat's id and filed under it, as the
 * shares are under their chat: it goes with that chat (`ChatRepository`'s
 * delete cascade).
 *
 * @module services/agents/agentHandoff
 */
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';

/** Namespace of the frozen transcripts. */
export const AGENT_HANDOFFS_NAMESPACE = RUNTIME_NAMESPACES.agentHandoffs;

/** Schema version stamped on a handoff. */
export const AGENT_HANDOFF_VERSION = 1;

/**
 * Characters of the transcript kept at most: the newest messages win, since
 * where the conversation ended is what the agent goes on from.
 */
export const MAX_HANDOFF_CHARS = 400_000;

/** Files of a chat copied at most. */
export const MAX_HANDOFF_FILES = 50;

/** Characters of the title shown on the agent chat. */
const TITLE_CHARS = 200;

/** The heading of each message in the transcript. */
const SPEAKERS = Object.freeze({ user: 'Person', assistant: 'Assistant' });

/**
 * The messages a transcript is made of: what the person wrote and what the
 * assistant answered, with text. A greeting, a system note or an empty
 * answer (a stopped turn) is left out.
 *
 * @param {Object[]} messages - Stored messages, oldest first.
 * @returns {Array<{role: string, content: string}>}
 */
export function handoffMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(message => Object.hasOwn(SPEAKERS, message?.role))
    .filter(message => message.isGreeting !== true)
    .filter(message => typeof message.content === 'string' && message.content.trim() !== '')
    .map(message => ({ role: message.role, content: message.content.trim() }));
}

/**
 * The transcript as one text: a heading per message, oldest first. Past
 * {@link MAX_HANDOFF_CHARS} the oldest messages are dropped and the text says
 * so.
 *
 * @param {Array<{role: string, content: string}>} messages - From {@link handoffMessages}.
 * @param {Object} [options]
 * @param {number} [options.maxChars]
 * @returns {{text: string, messageCount: number, omitted: number}}
 */
export function transcriptOf(messages, { maxChars = MAX_HANDOFF_CHARS } = {}) {
  const blocks = messages.map(
    (message, index) => `## ${index + 1}. ${SPEAKERS[message.role]}\n\n${message.content}`
  );
  let kept = blocks;
  let length = kept.reduce((sum, block) => sum + block.length + 2, 0);
  while (kept.length > 1 && length > maxChars) {
    length -= kept[0].length + 2;
    kept = kept.slice(1);
  }
  const omitted = blocks.length - kept.length;
  let text = kept.join('\n\n');
  if (text.length > maxChars) text = text.slice(text.length - maxChars);
  if (omitted > 0) {
    text = `(The first ${omitted} messages were left out: the conversation was too long.)\n\n${text}`;
  }
  return { text, messageCount: messages.length, omitted };
}

/**
 * The handoff field of the agent chat: where it came from and how much, for
 * the note above the chat. Never the transcript.
 *
 * @param {Object} params
 * @param {Object} params.sourceChat - The chat handed over.
 * @param {number} params.messageCount
 * @param {string} [params.now]
 * @returns {{sourceChatId: string, sourceAppId: string|null, sourceTitle: string,
 *   messageCount: number, handedOverAt: string}}
 */
export function handoffField({
  sourceChat,
  messageCount,
  files = null,
  now = new Date().toISOString()
}) {
  return {
    sourceChatId: sourceChat.id,
    sourceAppId: typeof sourceChat.appId === 'string' ? sourceChat.appId : null,
    sourceTitle: String(sourceChat.title || '').slice(0, TITLE_CHARS),
    messageCount,
    ...(files && (files.copied > 0 || files.skipped > 0)
      ? { fileCount: files.copied, ...(files.skipped > 0 ? { filesSkipped: files.skipped } : {}) }
      : {}),
    handedOverAt: now
  };
}

/**
 * Copy the files uploaded to the chat handed over into the agent chat, each
 * under its own id. A copy taken once, like the transcript: the copy keeps no
 * connector link (`source`), so nothing refreshes it later. A picture
 * attached to a message is left out (it is kept for its thumbnail, and the
 * messages are not copied). A file that does not fit the owner's quota, or
 * past {@link MAX_HANDOFF_FILES}, is skipped and counted; the handoff goes on.
 *
 * @param {Object} params
 * @param {Object} params.store - The chat file repository.
 * @param {{type: 'chat', id: string}} params.from - Scope of the chat handed over.
 * @param {{type: 'chat', id: string}} params.to - Scope of the agent chat.
 * @param {string} params.ownerId - Owner of the agent chat, for the quotas.
 * @param {Object} [params.policy] - The caller's file policy, with their own
 *   storage limit (`withUserFileLimit`), as an upload would use. A policy with
 *   uploads off copies nothing: every file is skipped.
 * @param {Object} [params.log] - Logger.
 * @returns {Promise<{copied: number, skipped: number}>}
 */
export async function copyHandoffFiles({ store, from, to, ownerId, policy = null, log = null }) {
  const result = { copied: 0, skipped: 0 };
  if (!store?.isAvailable?.()) return result;
  const files = (await store.list(from)).filter(file => file.origin !== 'image');
  const filePolicy = policy || store.policy();
  // The same rule as an upload: a person whose uploads are off gets no copies.
  if (filePolicy?.enabled === false) {
    result.skipped = files.length;
    return result;
  }
  // Oldest first, so the files the conversation began with are the ones kept.
  files.reverse();
  for (const [index, file] of files.entries()) {
    if (index >= MAX_HANDOFF_FILES) {
      result.skipped += files.length - index;
      break;
    }
    try {
      const text = await store.getText(from, file.id);
      // The agent reads a file as text (`chat_files_read`). A file without
      // any, such as a scanned PDF with only page pictures, would be copied
      // but could not be read: it is skipped and counted instead.
      if (!text || !String(text.text || '').trim()) {
        result.skipped += 1;
        continue;
      }
      const original = file.hasOriginal ? await store.getOriginal(from, file.id) : null;
      const bytes = original?.data || null;
      const stored = await store.put(to, {
        id: file.id,
        // A copy only duplicates bytes: it never evicts another original to
        // fit, and its original is kept no longer than the source's.
        policy: { ...filePolicy, evictOldestOriginalsOnQuota: false },
        ...(file.createdAt ? { createdAt: file.createdAt } : {}),
        ownerId,
        name: file.name,
        mimeType: file.mimeType,
        ...(file.formatLabel ? { formatLabel: file.formatLabel } : {}),
        text: text.text || '',
        originalBuffer: bytes,
        pageImages: Array.isArray(text.pageImages) ? text.pageImages : null,
        ...(Number.isFinite(file.pages) ? { pages: file.pages } : {}),
        truncated: file.truncated === true,
        origin: file.origin || 'upload',
        meta: file.meta || null,
        storageMode: bytes ? 'original_and_text' : 'server_text_only'
      });
      if (stored) result.copied += 1;
      else result.skipped += 1;
    } catch (error) {
      result.skipped += 1;
      // A write that failed half-way (a text written, the original not) leaves
      // nothing behind. What this misses is still under the agent chat, which
      // exists by now: deleting the chat removes it.
      await store.delete(to, file.id).catch(() => {});
      log?.info?.('A file was not copied with a handoff', {
        component: 'AgentHandoff',
        code: error?.code || 'COPY_FAILED'
      });
    }
  }
  return result;
}

/**
 * The frozen transcripts on a document store.
 */
export class AgentHandoffStore {
  /**
   * @param {Object} [options]
   * @param {Object|null} [options.documents] - Document facet; null makes every method a no-op.
   */
  constructor({ documents = null } = {}) {
    this.documents = documents || null;
  }

  isAvailable() {
    return Boolean(this.documents);
  }

  /**
   * Store the transcript an agent chat was handed.
   *
   * @param {string} chatId - The agent chat.
   * @param {{sourceChatId: string, text: string, messageCount: number, omitted: number}} handoff
   * @returns {Promise<Object|null>}
   */
  async put(chatId, { sourceChatId, text, messageCount, omitted = 0 }) {
    if (!this.isAvailable() || !chatId) return null;
    const doc = await this.documents.put(
      AGENT_HANDOFFS_NAMESPACE,
      chatId,
      {
        version: AGENT_HANDOFF_VERSION,
        chatId,
        sourceChatId,
        text,
        messageCount,
        omitted,
        createdAt: new Date().toISOString()
      },
      { ownerId: chatId }
    );
    return doc?.data || null;
  }

  /**
   * The transcript an agent chat was handed, or null.
   *
   * @param {string} chatId
   * @returns {Promise<Object|null>}
   */
  async get(chatId) {
    if (!this.isAvailable() || !chatId) return null;
    return (await this.documents.get(AGENT_HANDOFFS_NAMESPACE, chatId))?.data || null;
  }

  /**
   * Remove the transcript of an agent chat.
   *
   * @param {string} chatId
   * @returns {Promise<boolean>}
   */
  async remove(chatId) {
    if (!this.isAvailable() || !chatId) return false;
    return Boolean(await this.documents.delete(AGENT_HANDOFFS_NAMESPACE, chatId));
  }
}

let cached = null;
let cachedProvider = null;

/**
 * The store on the configured storage.
 *
 * @returns {AgentHandoffStore}
 */
export function getAgentHandoffStore() {
  const provider = getStorage();
  if (!cached || cachedProvider !== provider) {
    cachedProvider = provider;
    cached = new AgentHandoffStore({ documents: readFacet(provider, 'documents') });
  }
  return cached;
}
