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
 * @module services/agents/agentMemory
 */
import { StorageError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { isAgentId } from '../../../shared/agentDefinition.js';

/** Namespace of the memory. */
export const AGENT_MEMORY_NAMESPACE = RUNTIME_NAMESPACES.agentMemory;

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
   * @returns {Promise<{body: string, version: number, updatedAt: string|null, updatedBy: Object|null}>}
   */
  async get(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return { ...EMPTY };
    const doc = await this.documents.get(AGENT_MEMORY_NAMESPACE, agentId);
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
   * @returns {Promise<Object|null>}
   * @throws {StorageError} `VERSION_CONFLICT`
   */
  async put(agentId, body, { actor, expectedVersion } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    const doc = await this.documents.get(AGENT_MEMORY_NAMESPACE, agentId);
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
    const stored = await this.documents.put(AGENT_MEMORY_NAMESPACE, agentId, next, {
      ownerId: agentId,
      etag: doc ? doc.etag : null
    });
    return stored?.data || next;
  }

  /**
   * Remove the memory of an agent.
   *
   * @param {string} agentId
   * @returns {Promise<boolean>}
   */
  async remove(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return false;
    return Boolean(await this.documents.delete(AGENT_MEMORY_NAMESPACE, agentId));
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
