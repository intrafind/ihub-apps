// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * AgentRepository — the agents people create for themselves (feature
 * `agents`), on top of the storage abstraction:
 *
 *   `user-agents/<agentId>`                 the agent: content, owner, version
 *   `agent-versions/<agentId>__<version>`   a full snapshot of every version
 *
 * An agent is filed under its **owner**, so "my agents" is an index read; a
 * version under its agent, so the history is an index read and goes with the
 * agent when it is deleted. Every change of the content is a new version,
 * and so is a restore: an old version is never brought back in place.
 *
 * Every read-modify-write runs under `locks.withLock('agent:<id>')`; a change
 * names the version it was made against (`expectedVersion`) and is refused
 * when the agent moved on.
 *
 * @module services/agents/AgentRepository
 */
import { randomBytes } from 'node:crypto';
import logger from '../../utils/logger.js';
import { StorageError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { AGENT_ID_PREFIX, isAgentId } from '../../../shared/agentDefinition.js';

/** Namespace holding the agents. */
export const AGENTS_NAMESPACE = RUNTIME_NAMESPACES.userAgents;

/** Namespace holding the versions. */
export const AGENT_VERSIONS_NAMESPACE = RUNTIME_NAMESPACES.agentVersions;

/** Schema version stamped on every agent document. */
export const AGENT_DOCUMENT_VERSION = 1;

/** Code of the error a change throws when the agent moved on since the caller read it. */
export const VERSION_CONFLICT = 'VERSION_CONFLICT';

/** Documents per `list` call while walking an index. */
const PAGE_SIZE = 200;

/** Hard bound on documents walked for one listing. */
const MAX_SCANNED = 5000;

/** Lock lease for one agent write. */
const LOCK_OPTIONS = { ttlMs: 15000, waitMs: 5000 };

/**
 * Mint an agent id.
 *
 * @returns {string}
 */
export function mintAgentId() {
  return `${AGENT_ID_PREFIX}${randomBytes(16).toString('hex')}`;
}

/**
 * Key of one version. Zero-padded so the index lists them in order.
 *
 * @param {string} agentId
 * @param {number} version
 * @returns {string}
 */
export function versionKey(agentId, version) {
  return `${agentId}__${String(version).padStart(8, '0')}`;
}

const actorOf = actor => ({
  id: String(actor?.id ?? ''),
  name: String(actor?.name || actor?.id || '')
});

/** Every document of an index read, page by page, up to `max`. */
async function collect(documents, ns, options, max = MAX_SCANNED) {
  const wantsData = options?.includeData !== false;
  const found = [];
  let page = { nextCursor: null };
  for (let first = true; first || (page.nextCursor && found.length < max); first = false) {
    const cursor = page.nextCursor;
    page = await documents.list(ns, {
      limit: PAGE_SIZE,
      includeData: true,
      ...options,
      ...(cursor ? { cursor } : {})
    });
    found.push(...page.items.filter(doc => doc && (!wantsData || doc.data)));
  }
  return found;
}

/**
 * Durable agent storage.
 */
export class AgentRepository {
  /**
   * @param {Object} [options]
   * @param {Object|null} [options.documents] - Document facet; null makes every method a no-op.
   * @param {Object|null} [options.locks] - Lock facet; null makes every method a no-op.
   * @param {Object} [options.logger]
   * @param {() => string} [options.mintId] - Id minter, for tests.
   */
  constructor({ documents = null, locks = null, logger: log, mintId = mintAgentId } = {}) {
    this.documents = documents || null;
    this.locks = locks || null;
    this.logger = log || logger;
    this._mintId = mintId;
  }

  /** Whether this repository can store anything. */
  isAvailable() {
    return Boolean(this.documents && this.locks);
  }

  _withLock(agentId, fn) {
    return this.locks.withLock(`agent:${agentId}`, fn, LOCK_OPTIONS);
  }

  async _load(agentId) {
    const doc = await this.documents.get(AGENTS_NAMESPACE, agentId);
    return { agent: doc?.data || null, etag: doc ? doc.etag : null };
  }

  async _write(agent, etag) {
    const doc = await this.documents.put(AGENTS_NAMESPACE, agent.id, agent, {
      ownerId: agent.ownerId,
      etag
    });
    return doc.data;
  }

  async _writeVersion(agent, maxVersions) {
    await this.documents.put(
      AGENT_VERSIONS_NAMESPACE,
      versionKey(agent.id, agent.version),
      {
        agentId: agent.id,
        version: agent.version,
        content: structuredClone(agent.content),
        savedAt: agent.updatedAt,
        savedBy: agent.updatedBy,
        ...(agent.restoredFrom ? { restoredFrom: agent.restoredFrom } : {})
      },
      { ownerId: agent.id, etag: null }
    );
    if (maxVersions > 0 && agent.version > maxVersions) {
      const docs = await collect(this.documents, AGENT_VERSIONS_NAMESPACE, {
        ownerId: agent.id,
        includeData: false
      });
      const stale = docs.slice(0, Math.max(0, docs.length - maxVersions));
      for (const doc of stale) await this.documents.delete(AGENT_VERSIONS_NAMESPACE, doc.key);
    }
  }

  /**
   * Create an agent owned by `owner`, with its first version.
   *
   * @param {Object} options
   * @param {{id: string, name?: string}} options.owner
   * @param {Object} options.content - Validated content (`agentContentSchema`).
   * @param {number} [options.maxVersions]
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<Object|null>} The agent, or null when it cannot be stored.
   */
  async create({ owner, content, maxVersions = 0, now = new Date().toISOString() } = {}) {
    if (!this.isAvailable() || !owner?.id) return null;
    let id = this._mintId();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(await this.documents.get(AGENTS_NAMESPACE, id))) break;
      id = this._mintId();
    }
    const actor = actorOf(owner);
    const agent = {
      schemaVersion: AGENT_DOCUMENT_VERSION,
      id,
      ownerId: actor.id,
      ownerName: actor.name,
      content: structuredClone(content),
      version: 1,
      createdAt: now,
      createdBy: actor,
      updatedAt: now,
      updatedBy: actor
    };
    const stored = await this._write(agent, null);
    await this._writeVersion(stored, maxVersions);
    return stored;
  }

  /**
   * One agent by id.
   *
   * @param {string} agentId
   * @returns {Promise<Object|null>}
   */
  async get(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return (await this._load(agentId)).agent;
  }

  /**
   * Every agent one person owns, oldest first.
   *
   * @param {string} ownerId
   * @returns {Promise<Object[]>}
   */
  async listOwned(ownerId) {
    if (!this.isAvailable() || !ownerId) return [];
    const docs = await collect(this.documents, AGENTS_NAMESPACE, { ownerId: String(ownerId) });
    return docs.map(doc => doc.data);
  }

  /**
   * How many agents one person owns.
   *
   * @param {string} ownerId
   * @returns {Promise<number>}
   */
  async countOwned(ownerId) {
    if (!this.isAvailable() || !ownerId) return 0;
    const docs = await collect(this.documents, AGENTS_NAMESPACE, {
      ownerId: String(ownerId),
      includeData: false
    });
    return docs.length;
  }

  /**
   * Save new content as the next version. A save that changes nothing writes
   * nothing and returns the agent as it is.
   *
   * @param {string} agentId
   * @param {(current: Object) => Object} change - Returns the new content from the stored agent;
   *   runs under the lock, may throw.
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor
   * @param {number} [options.expectedVersion] - Refuse when the stored version differs.
   * @param {number|null} [options.restoredFrom] - The version this save restores.
   * @param {number} [options.maxVersions]
   * @param {string} [options.now]
   * @returns {Promise<Object|null>} The agent, or null when it does not exist.
   * @throws {StorageError} `VERSION_CONFLICT`
   */
  async update(
    agentId,
    change,
    { actor, expectedVersion, restoredFrom = null, maxVersions = 0, now } = {}
  ) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!agent) return null;
      if (expectedVersion !== undefined && expectedVersion !== agent.version) {
        throw new StorageError('The agent was changed in the meantime', {
          code: VERSION_CONFLICT
        });
      }
      const content = change(agent);
      if (JSON.stringify(content) === JSON.stringify(agent.content) && restoredFrom === null) {
        return agent;
      }
      const updated = {
        ...agent,
        content: structuredClone(content),
        version: agent.version + 1,
        updatedAt: now || new Date().toISOString(),
        updatedBy: actorOf(actor)
      };
      if (restoredFrom !== null) updated.restoredFrom = restoredFrom;
      else delete updated.restoredFrom;
      const stored = await this._write(updated, etag);
      await this._writeVersion(stored, maxVersions);
      return stored;
    });
  }

  /**
   * The versions of an agent, newest first.
   *
   * @param {string} agentId
   * @returns {Promise<Object[]>}
   */
  async listVersions(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return [];
    const docs = await collect(this.documents, AGENT_VERSIONS_NAMESPACE, { ownerId: agentId });
    return docs.map(doc => doc.data).sort((a, b) => b.version - a.version);
  }

  /**
   * One version of an agent.
   *
   * @param {string} agentId
   * @param {number} version
   * @returns {Promise<Object|null>}
   */
  async getVersion(agentId, version) {
    if (!this.isAvailable() || !isAgentId(agentId) || !Number.isInteger(version)) return null;
    const doc = await this.documents.get(AGENT_VERSIONS_NAMESPACE, versionKey(agentId, version));
    return doc?.data || null;
  }

  /**
   * Delete an agent with all its versions.
   *
   * @param {string} agentId
   * @returns {Promise<boolean>} Whether an agent was deleted.
   */
  async delete(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return false;
    return this._withLock(agentId, async () => {
      const { agent } = await this._load(agentId);
      if (!agent) return false;
      // The versions go first: while the agent is there, a retry after a
      // failed delete finds them again.
      // A scan stops at MAX_SCANNED keys; it is repeated until none is left.
      for (;;) {
        const versions = await collect(this.documents, AGENT_VERSIONS_NAMESPACE, {
          ownerId: agentId,
          includeData: false
        });
        if (versions.length === 0) break;
        for (const doc of versions) await this.documents.delete(AGENT_VERSIONS_NAMESPACE, doc.key);
      }
      await this.documents.delete(AGENTS_NAMESPACE, agentId);
      return true;
    });
  }
}

let cachedRepository = null;
let cachedProvider = null;

/**
 * The process-wide repository on the configured storage.
 *
 * @returns {AgentRepository}
 */
export function getAgentRepository() {
  const provider = getStorage();
  if (!cachedRepository || cachedProvider !== provider) {
    cachedProvider = provider;
    cachedRepository = new AgentRepository({
      documents: readFacet(provider, 'documents'),
      locks: readFacet(provider, 'locks'),
      logger
    });
  }
  return cachedRepository;
}

export default AgentRepository;
