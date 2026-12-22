// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The chats of an agent: an index beside the chat store.
 *
 *   `agent-chats/<agentId>__<chatId>`   title, kind, last end state, open items
 *   `agent-chats-by-person/<agentId>__<digest of the chat owner>__<chatId>`
 *                                       the same entry, listed per person
 *
 * An agent many people use (a provided or widely shared one) has many
 * entries, and each person's feed lists only theirs. The second copy, keyed
 * by the person, lets that list read one person's entries instead of all of
 * the agent's. Entries written before the copy existed are copied once per
 * agent in the background; until then the feed reads the whole index as
 * before.
 *
 * An entry is written when the chat is created and again when one of its runs
 * ends, and removed with the chat. The agent's feed and the open items a run
 * starts from read only the index, never every chat. The chat itself stays an
 * ordinary chat in `chats`, with the field `agent` (`{ id, version, kind }`).
 *
 * A chat has one of three kinds: `conversation` (a person talks to the
 * agent), `scheduled` (a scheduled run of the agent) and `handoff` (work
 * handed over from another chat).
 *
 * @module services/agents/agentChats
 */
import { createHash } from 'node:crypto';
import logger from '../../utils/logger.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { EtagMismatchError } from '../../storage/errors.js';
import { isAgentId } from '../../../shared/agentDefinition.js';

const COMPONENT = 'AgentChats';

/** Namespace of the index. */
export const AGENT_CHATS_NAMESPACE = RUNTIME_NAMESPACES.agentChats;

/** Namespace of the copy of the index keyed by the chat owner. */
export const AGENT_CHATS_BY_PERSON_NAMESPACE = RUNTIME_NAMESPACES.agentChatsByPerson;

/** The kinds of an agent chat. */
export const AGENT_CHAT_KINDS = Object.freeze(['conversation', 'scheduled', 'handoff']);

/** The end states a run of an agent ends in. */
export const AGENT_END_STATES = Object.freeze(['done', 'no_change', 'blocked', 'needs_attention']);

/** Open items kept per chat. */
export const MAX_OPEN_ITEMS = 20;

/** Characters of one open item. */
const OPEN_ITEM_CHARS = 300;

const PAGE_SIZE = 200;
const MAX_SCANNED = 5000;
// Reading one person's entries of an agent many people use.
const MAX_SCANNED_FOR_ONE = 100000;
// Entries of an agent whose per-person copy is completed while a list waits.
const INLINE_COMPLETION = 1000;

/** The key of one entry. */
export function entryKey(agentId, chatId) {
  return `${agentId}__${chatId}`;
}

/** The key prefix of one person's entries of one agent in the copy keyed by person. */
export function personPrefix(agentId, ownerId) {
  return `${agentId}__${shortDigest(ownerId)}__`;
}

/** 16 hex characters of a SHA-256: keys stay under the store's 100 characters. */
function shortDigest(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}

// The longest chat id a key holds as it is; a longer one is held as a digest
// (the entry itself names the chat).
const CHAT_ID_IN_KEY = 40;

/** The key of one entry in the copy keyed by person. */
export function personEntryKey(agentId, ownerId, chatId) {
  const chatPart =
    String(chatId).length <= CHAT_ID_IN_KEY ? String(chatId) : `h${shortDigest(chatId)}`;
  return `${personPrefix(agentId, ownerId)}${chatPart}`;
}

/** The key of the note that every entry of an agent has its copy. */
function personIndexReadyKey(agentId) {
  return `${agentId}__ready`;
}

/** Open items as stored: short texts, at most {@link MAX_OPEN_ITEMS}. */
export function normalizeOpenItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map(item => (typeof item === 'string' ? item : item?.text))
    .filter(text => typeof text === 'string' && text.trim() !== '')
    .map(text => text.trim().slice(0, OPEN_ITEM_CHARS))
    .slice(0, MAX_OPEN_ITEMS);
}

/**
 * The agent field of a chat: which agent, which version, which kind.
 *
 * @param {Object|null|undefined} chat
 * @returns {{id: string, version: number|null, kind: string}|null}
 */
export function agentOfChat(chat) {
  const agent = chat?.agent;
  if (!agent || !isAgentId(agent.id)) return null;
  return {
    id: agent.id,
    version: Number.isInteger(agent.version) ? agent.version : null,
    kind: AGENT_CHAT_KINDS.includes(agent.kind) ? agent.kind : 'conversation'
  };
}

/**
 * The index of agent chats on a document store.
 */
export class AgentChatIndex {
  /**
   * @param {Object} [options]
   * @param {Object|null} [options.documents] - Document facet; null makes every method a no-op.
   */
  constructor({ documents = null } = {}) {
    this.documents = documents || null;
    // Agents whose per-person copy is being completed, and the promise of it.
    this.completing = new Map();
  }

  isAvailable() {
    return Boolean(this.documents);
  }

  /**
   * Write or update the entry of one chat. Fields left out keep their value.
   *
   * @param {string} agentId
   * @param {string} chatId
   * @param {Object} fields - `title`, `kind`, `endState`, `result`, `openItems`, `ownerId`,
   *   `agentVersion`, `activityAt`, `endedAt`, `reason`, `action`, `continues` (the goal
   *   goes on in a new run: the end needs nobody yet), `tainted` (a run read untrusted
   *   content; never cleared).
   * @returns {Promise<Object|null>}
   */
  async upsert(agentId, chatId, fields = {}) {
    if (!this.isAvailable() || !isAgentId(agentId) || !chatId) return null;
    const key = entryKey(agentId, chatId);
    const current = (await this.documents.get(AGENT_CHATS_NAMESPACE, key))?.data || {};
    const now = new Date().toISOString();
    const next = {
      agentId,
      chatId,
      ownerId: fields.ownerId ?? current.ownerId ?? null,
      kind: AGENT_CHAT_KINDS.includes(fields.kind) ? fields.kind : current.kind || 'conversation',
      title: typeof fields.title === 'string' ? fields.title : current.title || '',
      agentVersion: fields.agentVersion ?? current.agentVersion ?? null,
      endState: AGENT_END_STATES.includes(fields.endState)
        ? fields.endState
        : current.endState || null,
      result: typeof fields.result === 'string' ? fields.result.slice(0, 2000) : current.result,
      openItems:
        fields.openItems !== undefined
          ? normalizeOpenItems(fields.openItems)
          : current.openItems || [],
      // Why a run ended blocked or needing attention, and what the user should do.
      reason: fields.reason !== undefined ? fields.reason : (current.reason ?? null),
      action: fields.action !== undefined ? fields.action : (current.action ?? null),
      continues:
        fields.continues !== undefined ? fields.continues === true : current.continues === true,
      // A run of the chat read untrusted content: once set, it stays. The
      // learning job reads no words of such a chat.
      tainted: current.tainted === true || fields.tainted === true,
      createdAt: current.createdAt || now,
      activityAt: fields.activityAt || now,
      ...(fields.endedAt || current.endedAt ? { endedAt: fields.endedAt || current.endedAt } : {})
    };
    if (next.result === undefined) delete next.result;
    const doc = await this.documents.put(AGENT_CHATS_NAMESPACE, key, next, { ownerId: agentId });
    // The copy follows the entry: written after it, so a reader of the copy
    // never sees a chat the index does not have yet.
    if (current.ownerId && current.ownerId !== next.ownerId) {
      await this.documents.delete(
        AGENT_CHATS_BY_PERSON_NAMESPACE,
        personEntryKey(agentId, current.ownerId, chatId)
      );
    }
    if (next.ownerId) {
      await this.documents.put(
        AGENT_CHATS_BY_PERSON_NAMESPACE,
        personEntryKey(agentId, next.ownerId, chatId),
        next,
        { ownerId: agentId }
      );
    }
    return doc?.data || next;
  }

  /**
   * One entry.
   *
   * @param {string} agentId
   * @param {string} chatId
   * @returns {Promise<Object|null>}
   */
  async get(agentId, chatId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !chatId) return null;
    return (
      (await this.documents.get(AGENT_CHATS_NAMESPACE, entryKey(agentId, chatId)))?.data || null
    );
  }

  /**
   * The entries of one agent, last activity first.
   *
   * With `ownerIds`, only one person's entries: they are filtered while the
   * index is read, so the cap counts that person's entries, and an agent many
   * people use (a provided or widely shared one) does not hide some of them.
   * With `complete`, the whole index is read and nothing is capped: for
   * erasure, which must not miss an entry.
   *
   * @param {string} agentId
   * @param {Object} [options]
   * @param {string[]} [options.ownerIds] - The person's chat owner ids (`chatOwnerIdsOf`).
   * @param {boolean} [options.complete] - Read every entry, without a cap.
   * @returns {Promise<Object[]>}
   */
  async list(agentId, { ownerIds, complete = false } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return [];
    const only = Array.isArray(ownerIds) ? new Set(ownerIds.map(String)) : null;
    if (only && only.size === 0) return [];
    const completeCopy = Boolean(only && !complete && !(await this.personIndexReady(agentId)));
    if (only && !complete && !completeCopy) return this.listOfPersons(agentId, [...only]);
    const found = [];
    // Without a cap for erasure; otherwise at most so many entries, read or kept.
    const foundCap = complete ? Infinity : MAX_SCANNED;
    const scanCap = complete ? Infinity : only ? MAX_SCANNED_FOR_ONE : MAX_SCANNED;
    let scanned = 0;
    let cursor = null;
    do {
      const page = await this.documents.list(AGENT_CHATS_NAMESPACE, {
        ownerId: agentId,
        limit: PAGE_SIZE,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      scanned += page.items.length;
      for (const doc of page.items) {
        if (!doc?.data) continue;
        if (only && !only.has(String(doc.data.ownerId ?? ''))) continue;
        found.push(doc.data);
      }
      cursor = page.nextCursor;
    } while (cursor && found.length < foundCap && scanned < scanCap);
    // Until the copy is complete, the whole index is read, and the copy is
    // completed: right away for a small index, in the background otherwise.
    if (completeCopy) {
      if (!cursor && scanned <= INLINE_COMPLETION) await this.completePersonIndex(agentId);
      else this.completePersonIndexInBackground(agentId);
    }
    return found.sort((a, b) => String(b.activityAt).localeCompare(String(a.activityAt)));
  }

  /**
   * The entries of the given chat owners, from the copy keyed by person: only
   * their entries are read, however many people use the agent.
   *
   * @param {string} agentId
   * @param {string[]} ownerIds
   * @returns {Promise<Object[]>}
   */
  async listOfPersons(agentId, ownerIds) {
    const found = [];
    for (const ownerId of ownerIds) {
      let cursor = null;
      do {
        // By prefix alone: the store reads the one person's partition. With
        // an owner filter it would read every entry of the agent.
        const page = await this.documents.list(AGENT_CHATS_BY_PERSON_NAMESPACE, {
          prefix: personPrefix(agentId, ownerId),
          limit: PAGE_SIZE,
          includeData: true,
          ...(cursor ? { cursor } : {})
        });
        for (const doc of page.items) {
          // The digest is not the authority: the entry names its agent and owner.
          const data = doc?.data;
          if (data && data.agentId === agentId && String(data.ownerId ?? '') === ownerId) {
            found.push(data);
          }
        }
        cursor = page.nextCursor;
      } while (cursor && found.length < MAX_SCANNED);
    }
    return found
      .sort((a, b) => String(b.activityAt).localeCompare(String(a.activityAt)))
      .slice(0, MAX_SCANNED);
  }

  /**
   * Whether every entry of the agent has its copy keyed by person.
   *
   * @param {string} agentId
   * @returns {Promise<boolean>}
   */
  async personIndexReady(agentId) {
    const doc = await this.documents.get(
      AGENT_CHATS_BY_PERSON_NAMESPACE,
      personIndexReadyKey(agentId)
    );
    return doc?.data?.ready === true;
  }

  /**
   * Copy every entry of the agent that has an owner into the copy keyed by
   * person, then note that the copy is complete. An entry written meanwhile
   * writes its own copy; this one only creates a copy that is missing, so it
   * never replaces a newer one with what it read before.
   *
   * @param {string} agentId
   * @returns {Promise<number>} The copies created.
   */
  async completePersonIndex(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return 0;
    let created = 0;
    for (const entry of await this.list(agentId, { complete: true })) {
      if (!entry.ownerId) continue;
      try {
        await this.documents.put(
          AGENT_CHATS_BY_PERSON_NAMESPACE,
          personEntryKey(agentId, entry.ownerId, entry.chatId),
          entry,
          { ownerId: agentId, etag: null }
        );
        created += 1;
      } catch (error) {
        if (!(error instanceof EtagMismatchError)) throw error;
      }
    }
    await this.documents.put(
      AGENT_CHATS_BY_PERSON_NAMESPACE,
      personIndexReadyKey(agentId),
      { ready: true, completedAt: new Date().toISOString() },
      { ownerId: agentId }
    );
    return created;
  }

  /** {@link completePersonIndex}, once at a time per agent, without waiting for it. */
  completePersonIndexInBackground(agentId) {
    if (this.completing.has(agentId)) return;
    const done = this.completePersonIndex(agentId)
      .catch(error => {
        logger.warn('The per-person index of an agent was not completed', {
          component: COMPONENT,
          agentId,
          error: error.message
        });
      })
      .finally(() => this.completing.delete(agentId));
    this.completing.set(agentId, done);
  }

  /**
   * Remove the entry of one chat, and its copy.
   *
   * @param {string} agentId
   * @param {string} chatId
   * @returns {Promise<boolean>}
   */
  async remove(agentId, chatId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !chatId) return false;
    const key = entryKey(agentId, chatId);
    const ownerId = (await this.documents.get(AGENT_CHATS_NAMESPACE, key))?.data?.ownerId;
    // The copy goes first: it never names a chat the index has lost.
    if (ownerId) {
      await this.documents.delete(
        AGENT_CHATS_BY_PERSON_NAMESPACE,
        personEntryKey(agentId, ownerId, chatId)
      );
    }
    return Boolean(await this.documents.delete(AGENT_CHATS_NAMESPACE, key));
  }

  /**
   * Remove what is left of one person's copies of an agent's entries, also
   * one whose entry is gone already: for erasure.
   *
   * @param {string} agentId
   * @param {string[]} ownerIds
   * @returns {Promise<number>}
   */
  async removeOfPersons(agentId, ownerIds) {
    if (!this.isAvailable() || !isAgentId(agentId)) return 0;
    let removed = 0;
    for (const ownerId of new Set((ownerIds || []).filter(Boolean).map(String))) {
      removed += await this.documents.deletePrefix(
        AGENT_CHATS_BY_PERSON_NAMESPACE,
        personPrefix(agentId, ownerId)
      );
    }
    return removed;
  }

  /**
   * Remove every entry of one agent, and every copy.
   *
   * @param {string} agentId
   * @returns {Promise<number>}
   */
  async removeAgent(agentId) {
    let removed = 0;
    for (const entry of await this.list(agentId, { complete: true })) {
      if (await this.remove(agentId, entry.chatId)) removed += 1;
    }
    // Copies left without an entry, and the note that the copy is complete:
    // all filed under the agent.
    if (this.isAvailable() && isAgentId(agentId)) {
      let cursor = null;
      const keys = [];
      do {
        const page = await this.documents.list(AGENT_CHATS_BY_PERSON_NAMESPACE, {
          ownerId: agentId,
          limit: PAGE_SIZE,
          includeData: false,
          ...(cursor ? { cursor } : {})
        });
        keys.push(...page.items.map(doc => doc.key));
        cursor = page.nextCursor;
      } while (cursor);
      for (const key of keys) await this.documents.delete(AGENT_CHATS_BY_PERSON_NAMESPACE, key);
    }
    return removed;
  }
}

let cached = null;
let cachedProvider = null;

/**
 * The process-wide index on the configured storage.
 *
 * @returns {AgentChatIndex}
 */
export function getAgentChatIndex() {
  const provider = getStorage();
  if (!cached || cachedProvider !== provider) {
    cachedProvider = provider;
    cached = new AgentChatIndex({ documents: readFacet(provider, 'documents') });
  }
  return cached;
}

/**
 * Record in the index that a run of an agent chat ended. Never throws: the
 * answer is stored already, and the index can be written again by the next
 * run.
 *
 * @param {Object} chat - The chat as stored after the run.
 * @param {Object} [fields] - `endState`, `result`, `openItems`.
 * @returns {Promise<void>}
 */
export async function noteAgentChatActivity(chat, fields = {}) {
  const agent = agentOfChat(chat);
  if (!agent) return;
  try {
    await getAgentChatIndex().upsert(agent.id, chat.id, {
      ownerId: chat.ownerId,
      kind: agent.kind,
      title: chat.title || '',
      agentVersion: agent.version,
      activityAt: chat.lastMessageAt || new Date().toISOString(),
      ...fields
    });
  } catch (error) {
    logger.warn('The index of an agent chat was not updated', {
      component: COMPONENT,
      agentId: agent.id,
      chatId: chat.id,
      error: error.message
    });
  }
}
