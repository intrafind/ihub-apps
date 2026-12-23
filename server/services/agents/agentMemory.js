// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The memory of an agent: what it keeps from one chat to the next, loaded
 * into every run (`assemble/fromAgent.js`). One text per agent; an agent
 * belongs to one person, so this is the memory of that agent for that person.
 *
 *   `agent-memory/<agentId>`   `{ body, version, updatedAt, updatedBy }`
 *
 * In this release only the owner writes it, on the agent's Memory tab. A
 * change names the version it was made against, and is refused when the
 * memory moved on.
 *
 * Someone the agent is shared with keeps a memory of their own instead, never
 * the owner's:
 *
 *   `agent-member-memory/<agentId>__<digest of the person>`
 *
 * filed under the person, so it goes when they are deleted, and removed by
 * key prefix when the agent goes. Every method takes the person as
 * `memberId`; without it, it is the owner's memory. An agent whose memory is
 * shared (`memoryScope: 'shared'`) gives everyone the owner's memory instead
 * ({@link memoryPlaceFor}); the memories of their own stay and come back when
 * it is no longer shared.
 *
 * @module services/agents/agentMemory
 */
import { createHash } from 'node:crypto';
import { StorageError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { isAgentId } from '../../../shared/agentDefinition.js';

/** Namespace of the memory. */
export const AGENT_MEMORY_NAMESPACE = RUNTIME_NAMESPACES.agentMemory;

/** Namespace of the memories of the people an agent is shared with. */
export const AGENT_MEMBER_MEMORY_NAMESPACE = RUNTIME_NAMESPACES.agentMemberMemory;

/**
 * Key of the memory one person keeps with an agent shared with them.
 *
 * @param {string} agentId
 * @param {string} memberId
 * @returns {string}
 */
export function memberMemoryKey(agentId, memberId) {
  const digest = createHash('sha256').update(String(memberId)).digest('hex').slice(0, 32);
  return `${agentId}__${digest}`;
}

/** Where a memory is stored: the owner's under the agent, a member's under the member. */
function placeOf(agentId, memberId) {
  if (memberId === undefined || memberId === null || memberId === '') {
    return { ns: AGENT_MEMORY_NAMESPACE, key: agentId, ownerId: agentId };
  }
  return {
    ns: AGENT_MEMBER_MEMORY_NAMESPACE,
    key: memberMemoryKey(agentId, memberId),
    ownerId: String(memberId)
  };
}

/** Whether everyone who uses the agent reads its one memory (`memoryScope: 'shared'`). */
export function isMemoryShared(agent) {
  return agent?.content?.memoryScope === 'shared';
}

/**
 * Which memory a person reads and writes with an agent: with a shared memory
 * the agent's one memory for everyone; otherwise the owner's for its owner and
 * a memory of their own for anyone else (someone it is shared with, a person
 * using a provided agent, the agent's own identity).
 *
 * @param {Object} agent - The stored agent.
 * @param {{isOwner: boolean, userId: string}} who
 * @returns {{memberId?: string}} The options of {@link AgentMemoryStore#get} and `put`.
 */
export function memoryPlaceFor(agent, { isOwner, userId }) {
  if (isOwner || isMemoryShared(agent)) return {};
  return { memberId: String(userId) };
}

/** The longest memory, in characters. */
export const MAX_MEMORY_CHARS = 20_000;

const EMPTY = Object.freeze({ body: '', version: 0, updatedAt: null, updatedBy: null });

/**
 * The memory store on a document store.
 */
export class AgentMemoryStore {
  constructor({ documents = null } = {}) {
    this.documents = documents || null;
  }

  isAvailable() {
    return Boolean(this.documents);
  }

  /**
   * The memory of an agent; an empty one at version 0 when nothing was written.
   *
   * @param {string} agentId
   * @param {Object} [options]
   * @param {string} [options.memberId] - Someone the agent is shared with: their own memory.
   * @returns {Promise<{body: string, version: number, updatedAt: string|null, updatedBy: Object|null}>}
   */
  async get(agentId, { memberId } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return { ...EMPTY };
    const place = placeOf(agentId, memberId);
    const doc = await this.documents.get(place.ns, place.key);
    return doc?.data ? { ...EMPTY, ...doc.data } : { ...EMPTY };
  }

  /**
   * Replace the memory of an agent.
   *
   * @param {string} agentId
   * @param {string} body
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor
   * @param {number} [options.expectedVersion]
   * @param {string} [options.memberId] - Someone the agent is shared with: their own memory.
   * @returns {Promise<Object|null>}
   * @throws {StorageError} `VERSION_CONFLICT`
   */
  async put(agentId, body, { actor, expectedVersion, memberId } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    const place = placeOf(agentId, memberId);
    const doc = await this.documents.get(place.ns, place.key);
    const current = doc?.data ? { ...EMPTY, ...doc.data } : { ...EMPTY };
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw new StorageError('The memory was changed in the meantime', {
        code: 'VERSION_CONFLICT'
      });
    }
    const next = {
      body: String(body ?? '').slice(0, MAX_MEMORY_CHARS),
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: { id: String(actor?.id ?? ''), name: String(actor?.name || actor?.id || '') }
    };
    const stored = await this.documents.put(place.ns, place.key, next, {
      ownerId: place.ownerId,
      etag: doc ? doc.etag : null
    });
    return stored?.data || next;
  }

  /**
   * Remove the memory of an agent: the owner's and that of everyone it was
   * shared with.
   *
   * @param {string} agentId
   * @returns {Promise<boolean>} Whether the owner's memory was removed.
   */
  async remove(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return false;
    await this.documents.deletePrefix(AGENT_MEMBER_MEMORY_NAMESPACE, `${agentId}__`);
    return Boolean(await this.documents.delete(AGENT_MEMORY_NAMESPACE, agentId));
  }

  /**
   * Remove the owner's memory only; the people it is shared with keep theirs.
   *
   * @param {string} agentId
   * @returns {Promise<boolean>}
   */
  async removeOfOwner(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return false;
    return Boolean(await this.documents.delete(AGENT_MEMORY_NAMESPACE, agentId));
  }

  /**
   * Move a memory between the place of the owner and that of a person the agent
   * is shared with, when the owner changes. What is at the new place is replaced;
   * nothing happens when there is nothing to move.
   *
   * @param {string} agentId
   * @param {{from?: string, to?: string}} members - The person at either end; the owner's
   *   place is the end left out.
   * @returns {Promise<void>}
   */
  async move(agentId, { from, to }) {
    if (!this.isAvailable() || !isAgentId(agentId)) return;
    const source = placeOf(agentId, from);
    const target = placeOf(agentId, to);
    const doc = await this.documents.get(source.ns, source.key);
    if (!doc?.data) return;
    await this.documents.put(target.ns, target.key, doc.data, { ownerId: target.ownerId });
    await this.documents.delete(source.ns, source.key);
  }

  /**
   * Remove every memory one person keeps with agents shared with them: what
   * deleting the person does.
   *
   * @param {string} memberId
   * @returns {Promise<number>} How many were removed.
   */
  async removeOfMember(memberId) {
    if (!this.isAvailable() || !memberId) return 0;
    let removed = 0;
    for (;;) {
      const page = await this.documents.list(AGENT_MEMBER_MEMORY_NAMESPACE, {
        ownerId: String(memberId),
        includeData: false,
        limit: 200
      });
      let gone = 0;
      for (const doc of page.items) {
        if (await this.documents.delete(AGENT_MEMBER_MEMORY_NAMESPACE, doc.key)) gone += 1;
      }
      removed += gone;
      if (gone === 0) break;
    }
    return removed;
  }
}

let cached = null;
let cachedProvider = null;

/**
 * The process-wide memory store on the configured storage.
 *
 * @returns {AgentMemoryStore}
 */
export function getAgentMemoryStore() {
  const provider = getStorage();
  if (!cached || cachedProvider !== provider) {
    cachedProvider = provider;
    cached = new AgentMemoryStore({ documents: readFacet(provider, 'documents') });
  }
  return cached;
}
