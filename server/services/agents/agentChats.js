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
import { recordAgentChatIndexCompletion } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';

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

  /**
   * Agents whose copy failed and whose note could not be reset either: not
   * trusted by this process until the note is reset. Kept per store, so every
   * index on the same store (the chat repository builds its own) shares it.
   */
  get unmarked() {
    if (!this.documents) return new Set();
    let set = UNMARKED.get(this.documents);
    if (!set) {
      set = new Set();
      UNMARKED.set(this.documents, set);
    }
    return set;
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
      // `null` clears it: a new run works.
      endState:
        fields.endState === null || AGENT_END_STATES.includes(fields.endState)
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
    // never sees a chat the index does not have yet. The entry is written
    // already, so a failed copy does not fail the write: it sends the
    // person's lists back to the index until the copy is reconciled.
    try {
      if (current.ownerId && current.ownerId !== next.ownerId) {
        await this.documents.delete(
          AGENT_CHATS_BY_PERSON_NAMESPACE,
          personEntryKey(agentId, current.ownerId, chatId)
        );
      }
      if (next.ownerId) {
        const copyKey = personEntryKey(agentId, next.ownerId, chatId);
        await this.documents.put(AGENT_CHATS_BY_PERSON_NAMESPACE, copyKey, next, {
          ownerId: agentId
        });
        // A removal of the chat that finished between the entry and the copy:
        // the copy goes too.
        await this.dropCopyIfEntryGone(agentId, key, copyKey, next.ownerId);
      }
    } catch (error) {
      await this.copyFailed(agentId, error);
    }
    return doc?.data || next;
  }

  /** Reset the note that the copy is complete. */
  async markIncomplete(agentId) {
    await this.documents.put(
      AGENT_CHATS_BY_PERSON_NAMESPACE,
      personIndexReadyKey(agentId),
      { ready: false, failedAt: new Date().toISOString() },
      { ownerId: agentId }
    );
    this.unmarked.delete(agentId);
  }

  /**
   * A copy keyed by person was not written or removed: the copy is no longer
   * complete, so lists read the index again and reconcile the copy.
   *
   * @param {string} agentId
   * @param {Error} error
   */
  async copyFailed(agentId, error) {
    this.unmarked.add(agentId);
    logger.warn('The per-person copy of an agent chat entry was not updated', {
      component: COMPONENT,
      agentId,
      error: error.message
    });
    try {
      // Rewritten, not deleted: a completion running meanwhile then fails to
      // mark the copy complete (its marker write compares the etag it read).
      await this.markIncomplete(agentId);
    } catch (markerError) {
      logger.error('The per-person copy of an agent was not marked incomplete', {
        component: COMPONENT,
        agentId,
        error: markerError.message
      });
    }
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
    // completed in the background, once at a time per agent: the list never
    // waits for it.
    if (completeCopy) this.completePersonIndexInBackground(agentId);
    found.sort((a, b) => String(b.activityAt).localeCompare(String(a.activityAt)));
    return complete ? found : found.slice(0, MAX_SCANNED);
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
    // Identities are read in the order given, and no further once the cap is
    // reached: past it, which entries are kept is not defined.
    for (const ownerId of ownerIds) {
      if (found.length >= MAX_SCANNED) break;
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
    if (this.unmarked.has(agentId)) {
      // The note is reset first, so other processes stop trusting it too.
      try {
        await this.markIncomplete(agentId);
      } catch {
        // Still unreachable: this process keeps reading the index.
      }
      return false;
    }
    const doc = await this.documents.get(
      AGENT_CHATS_BY_PERSON_NAMESPACE,
      personIndexReadyKey(agentId)
    );
    return doc?.data?.ready === true;
  }

  /**
   * Reconcile the copy keyed by person with the index, then note that the
   * copy is complete: every entry with an owner gets a copy equal to it, and
   * a copy whose entry is gone or has another owner is removed.
   *
   * Every write rechecks the index right before it and compares the copy's
   * etag, so a copy that a newer write or a removal changed meanwhile is left
   * as it is; a copy created for an entry that is removed meanwhile is removed
   * again after the write. The note is written only when every document was
   * readable, and only if no copy failed while it ran.
   *
   * @param {string} agentId
   * @returns {Promise<{written: number, removed: number, complete: boolean}>}
   */
  async completePersonIndex(agentId) {
    const result = { written: 0, removed: 0, complete: false };
    if (!this.isAvailable() || !isAgentId(agentId)) return result;
    const markerKey = personIndexReadyKey(agentId);
    const marker = await this.documents.get(AGENT_CHATS_BY_PERSON_NAMESPACE, markerKey);
    // Page by page: one page of documents is held at a time.
    const entriesSkipped = await this.forEachPage(AGENT_CHATS_NAMESPACE, agentId, async entry => {
      if (entry.data?.ownerId && (await this.syncCopy(agentId, entry.key))) result.written += 1;
    });
    const copiesSkipped = await this.forEachPage(
      AGENT_CHATS_BY_PERSON_NAMESPACE,
      agentId,
      async copy => {
        if (copy.key === markerKey) return;
        if (await this.removeStaleCopy(agentId, copy)) result.removed += 1;
      }
    );
    result.complete = entriesSkipped === 0 && copiesSkipped === 0;
    if (result.complete) {
      try {
        await this.documents.put(
          AGENT_CHATS_BY_PERSON_NAMESPACE,
          markerKey,
          { ready: true, completedAt: new Date().toISOString() },
          { ownerId: agentId, etag: marker?.etag ?? null }
        );
      } catch (error) {
        // A copy failed meanwhile, or another completion finished first.
        if (!(error instanceof EtagMismatchError)) throw error;
        result.complete = false;
      }
    }
    return result;
  }

  /**
   * Visit every document of the agent in one namespace, a page at a time.
   *
   * @returns {Promise<number>} How many documents were unreadable.
   */
  async forEachPage(namespace, agentId, visit) {
    let skipped = 0;
    let cursor = null;
    do {
      const page = await this.documents.list(namespace, {
        ownerId: agentId,
        limit: PAGE_SIZE,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) if (doc) await visit(doc);
      skipped += page.skipped || 0;
      cursor = page.nextCursor;
    } while (cursor);
    return skipped;
  }

  /**
   * Make the copy of one entry equal to the entry as it is now.
   *
   * @param {string} agentId
   * @param {string} indexKey - The key of the entry in the index.
   * @returns {Promise<boolean>} Whether a copy was written.
   */
  async syncCopy(agentId, indexKey) {
    // Where the copy lives needs the owner; the copy is then read before the
    // entry it is compared with. A write of the chat writes the entry before
    // the copy, so one that lands after the entry was read changes the copy's
    // etag, and the write below gives way to it.
    const owner = (await this.documents.get(AGENT_CHATS_NAMESPACE, indexKey))?.data;
    if (!owner?.ownerId || !owner.chatId) return false;
    const key = personEntryKey(agentId, owner.ownerId, owner.chatId);
    const copy = await this.documents.get(AGENT_CHATS_BY_PERSON_NAMESPACE, key);
    const entry = (await this.documents.get(AGENT_CHATS_NAMESPACE, indexKey))?.data;
    if (!entry || String(entry.ownerId ?? '') !== String(owner.ownerId)) return false;
    if (copy && JSON.stringify(copy.data) === JSON.stringify(entry)) return false;
    try {
      await this.documents.put(AGENT_CHATS_BY_PERSON_NAMESPACE, key, entry, {
        ownerId: agentId,
        etag: copy?.etag ?? null
      });
    } catch (error) {
      if (error instanceof EtagMismatchError) return false;
      throw error;
    }
    // A removal of the entry that took the copy before this write landed: the
    // entry is gone now, so the copy goes too.
    try {
      if (await this.dropCopyIfEntryGone(agentId, indexKey, key, entry.ownerId)) return false;
    } catch (error) {
      await this.copyFailed(agentId, error);
      throw error;
    }
    return true;
  }

  /**
   * Remove a copy just written when its entry is gone or names another owner.
   * A failure is the caller's to treat as a failed copy: the copy is then not
   * trusted until a completion removes it.
   *
   * @returns {Promise<boolean>} Whether the copy was removed.
   */
  async dropCopyIfEntryGone(agentId, indexKey, copyKey, ownerId) {
    const now = (await this.documents.get(AGENT_CHATS_NAMESPACE, indexKey))?.data;
    if (now && String(now.ownerId ?? '') === String(ownerId)) return false;
    await this.documents.delete(AGENT_CHATS_BY_PERSON_NAMESPACE, copyKey);
    return true;
  }

  /**
   * Remove a copy whose entry is gone or files the chat under another owner.
   *
   * @returns {Promise<boolean>} Whether the copy was removed.
   */
  async removeStaleCopy(agentId, copy) {
    const chatId = copy.data?.chatId;
    const entry = chatId
      ? (await this.documents.get(AGENT_CHATS_NAMESPACE, entryKey(agentId, chatId)))?.data
      : null;
    if (entry?.ownerId && personEntryKey(agentId, entry.ownerId, chatId) === copy.key) {
      return false;
    }
    try {
      // Only the copy as read: a write of the entry meanwhile rewrote it.
      return Boolean(
        await this.documents.delete(AGENT_CHATS_BY_PERSON_NAMESPACE, copy.key, {
          ...(copy.etag ? { etag: copy.etag } : {})
        })
      );
    } catch (error) {
      if (error instanceof EtagMismatchError) return false;
      throw error;
    }
  }

  /**
   * {@link completePersonIndex} with a span, an outcome and a duration.
   * Rejects when it fails.
   *
   * @param {string} agentId
   */
  async runCompletion(agentId) {
    const started = Date.now();
    let outcome = 'failed';
    try {
      return await withSpan('agent_chats.complete_person_index', { root: true }, async span => {
        const result = await this.completePersonIndex(agentId);
        outcome = result.complete ? 'completed' : 'incomplete';
        span.setAttributes({ 'ihub.agent_chat_index.outcome': outcome });
        return result;
      });
    } catch (error) {
      logger.warn('The per-person index of an agent was not completed', {
        component: COMPONENT,
        agentId,
        error: error.message
      });
      throw error;
    } finally {
      recordAgentChatIndexCompletion(outcome, (Date.now() - started) / 1000);
    }
  }

  /** {@link completePersonIndex}, once at a time per agent, without waiting for it. */
  completePersonIndexInBackground(agentId) {
    if (this.completing.has(agentId)) return;
    const done = this.runCompletion(agentId)
      .catch(() => {})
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
    const copyKey = ownerId ? personEntryKey(agentId, ownerId, chatId) : null;
    // The copy goes first, so it never names a chat the index has lost, and
    // again after the entry, in case a completion wrote it back meanwhile. A
    // failed copy removal does not stop the entry's.
    const removeCopy = async () => {
      if (!copyKey) return;
      try {
        await this.documents.delete(AGENT_CHATS_BY_PERSON_NAMESPACE, copyKey);
      } catch (error) {
        await this.copyFailed(agentId, error);
      }
    };
    await removeCopy();
    const removed = Boolean(await this.documents.delete(AGENT_CHATS_NAMESPACE, key));
    await removeCopy();
    return removed;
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

const UNMARKED = new WeakMap();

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
