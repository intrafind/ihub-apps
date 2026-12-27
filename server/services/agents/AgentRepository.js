// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * AgentRepository — the agents people create for themselves (feature
 * `agents`), on top of the storage abstraction:
 *
 *   `user-agents/<agentId>`                 the agent: content, owner, version, shares
 *   `agent-versions/<agentId>__<version>`   a full snapshot of every version
 *   `agent-shares/<agentId>.<h>`            one marker per share target, and one
 *                                           per person it was shared with who chatted
 *                                           with it (`participant`)
 *
 * An agent is filed under its **owner**, so "my agents" is an index read; a
 * version under its agent, so the history is an index read and goes with the
 * agent when it is deleted. Every change of the content is a new version,
 * and so is a restore: an old version is never brought back in place.
 *
 * A marker is filed under the principal it reaches (`user:<id>`,
 * `group:<name>`), so "shared with me" is a handful of index reads. The
 * markers are an index, never the authority: the share list on the agent
 * decides, and a marker the agent no longer backs grants nothing and is
 * pruned. That makes a revoke immediate: the agent is rewritten first, the
 * markers go after. Sharing is not a change of the content and makes no
 * version. A participant marker grants nothing: it only remembers which
 * agents of other people hold a person's chat entries, so deleting the person
 * finds them, even after the share was taken back.
 *
 * Every read-modify-write runs under `locks.withLock('agent:<id>')`; a change
 * names the version it was made against (`expectedVersion`) and is refused
 * when the agent moved on.
 *
 * @module services/agents/AgentRepository
 */
import { createHash, randomBytes } from 'node:crypto';
import logger from '../../utils/logger.js';
import { StorageError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { AGENT_ID_PREFIX, isAgentId } from '../../../shared/agentDefinition.js';
import { shareTargetKey } from '../prompts/userPromptAccess.js';
import { withoutLapsedConsent } from './consent.js';
import { AgentDirectory } from './agentDirectory.js';

/** Namespace holding the agents. */
export const AGENTS_NAMESPACE = RUNTIME_NAMESPACES.userAgents;

/**
 * The share keys that find the agent in `listSharedWith`: its shares, and for
 * a provided agent with its own identity the people and groups that read its
 * chats, so they find it on their Agents page. A marker grants nothing; access
 * is decided on the stored agent.
 *
 * @param {Object|null} agent
 * @returns {Set<string>}
 */
function markerKeysOf(agent) {
  const keys = new Set((agent?.shares || []).map(shareTargetKey));
  for (const id of agent?.chatAccess?.users || []) keys.add(shareTargetKey({ type: 'user', id }));
  for (const id of agent?.chatAccess?.groups || []) keys.add(shareTargetKey({ type: 'group', id }));
  return keys;
}

/** Namespace holding the versions. */
export const AGENT_VERSIONS_NAMESPACE = RUNTIME_NAMESPACES.agentVersions;

/** Namespace holding the share markers. */
export const AGENT_SHARES_NAMESPACE = RUNTIME_NAMESPACES.agentShares;

/** Schema version stamped on every agent document. */
export const AGENT_DOCUMENT_VERSION = 1;

/** Code of the error a change throws when the agent moved on since the caller read it. */
export const VERSION_CONFLICT = 'VERSION_CONFLICT';

/**
 * The owner a provided agent is filed under. A provided agent belongs to the
 * installation, not to the person who published it: it stays when they are
 * deleted, and every person in its access groups runs it as themselves.
 * Never a user id: user ids are never wrapped in double underscores.
 */
export const PROVIDED_OWNER_ID = '__provided__';

/** The owner record of a provided agent. */
export const PROVIDED_OWNER = Object.freeze({ id: PROVIDED_OWNER_ID, name: 'Provided' });

/**
 * The owner an agent is filed under once its owner's account is deleted, until
 * somebody takes it over (`agentOwnership.js`). Never a user id, as
 * {@link PROVIDED_OWNER_ID}.
 */
export const NO_OWNER_ID = '__none__';

/** Who changed an agent, once that person's account was deleted. */
export const ERASED_ACTOR = Object.freeze({ id: null, name: null });

/**
 * Whether an agent is a provided agent.
 *
 * @param {Object|null|undefined} agent
 * @returns {boolean}
 */
export function isProvidedAgent(agent) {
  return agent?.provided === true && agent.ownerId === PROVIDED_OWNER_ID;
}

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

/**
 * Key of one share marker: the agent id plus a digest of the target key.
 *
 * @param {string} agentId
 * @param {string} targetKey - `user:<id>` or `group:<name>`.
 * @returns {string}
 */
export function shareMarkerKey(agentId, targetKey) {
  const digest = createHash('sha256').update(String(targetKey)).digest('hex').slice(0, 24);
  return `${agentId}.${digest}`;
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

/** An agent or a version of one without the person `id` in its actor records; null when nothing names them. */
function withoutActor(data, id) {
  let changed = false;
  const next = { ...data };
  for (const [key, value] of Object.entries(data || {})) {
    if (key.endsWith('By') && value && String(value.id ?? '') === id) {
      next[key] = { ...ERASED_ACTOR };
      changed = true;
    }
  }
  // The snapshot of the publisher the learning job runs as.
  if (String(data?.ownerPrincipal?.userId ?? '') === id) {
    delete next.ownerPrincipal;
    delete next.ownerPrincipalAt;
    changed = true;
  }
  // Who gave the consent to act without asking is kept inside it.
  if (String(data?.unattendedConsent?.givenBy?.id ?? '') === id) {
    next.unattendedConsent = { ...data.unattendedConsent, givenBy: { ...ERASED_ACTOR } };
    changed = true;
  }
  if (String(data?.pause?.pausedBy?.id ?? '') === id) {
    next.pause = { ...data.pause, pausedBy: { ...ERASED_ACTOR } };
    changed = true;
  }
  return changed ? next : null;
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
    /** The directory of every agent, for administrators; each write keeps it current. */
    this.directory = new AgentDirectory({
      documents: this.documents,
      locks: this.locks,
      isProvided: isProvidedAgent,
      scanAgents: () => this._scanAgents()
    });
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
    await this.directory.note(doc.data);
    return doc.data;
  }

  /** Every stored agent, one at a time. */
  async *_scanAgents() {
    let cursor = null;
    do {
      const page = await this.documents.list(AGENTS_NAMESPACE, {
        limit: PAGE_SIZE,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) if (doc?.data) yield doc.data;
      cursor = page.nextCursor;
    } while (cursor);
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
   * @param {{id: string, name?: string}} [options.actor] - Who creates it; the owner when omitted.
   *   A provided agent is owned by {@link PROVIDED_OWNER} and created by its publisher.
   * @param {Object} [options.provided] - Makes it a provided agent: `{ userSettableFields }`.
   * @returns {Promise<Object|null>} The agent, or null when it cannot be stored.
   */
  async create({
    owner,
    content,
    maxVersions = 0,
    now = new Date().toISOString(),
    actor: creator,
    provided
  } = {}) {
    if (!this.isAvailable() || !owner?.id) return null;
    let id = this._mintId();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(await this.documents.get(AGENTS_NAMESPACE, id))) break;
      id = this._mintId();
    }
    const ownerRecord = actorOf(owner);
    const actor = actorOf(creator || owner);
    const agent = {
      schemaVersion: AGENT_DOCUMENT_VERSION,
      id,
      ownerId: ownerRecord.id,
      ownerName: ownerRecord.name,
      ...(provided
        ? { provided: true, userSettableFields: [...(provided.userSettableFields || [])] }
        : {}),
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
   * Every agent whose owner turned learning on (feature `agentLearning`),
   * personal and provided, for the nightly learning job. Reads the whole store
   * once.
   *
   * @returns {Promise<Object[]>}
   */
  async listLearning() {
    if (!this.isAvailable()) return [];
    const docs = await collect(this.documents, AGENTS_NAMESPACE, {}, Infinity);
    return docs.map(doc => doc.data).filter(agent => agent?.content?.learning?.enabled === true);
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
      const stored = await this._write(withoutLapsedConsent(updated), etag);
      await this._writeVersion(stored, maxVersions);
      return stored;
    });
  }

  /**
   * Change whom an agent belongs to. What was made for the old owner does not
   * go on: the consent to act without asking, the snapshot of their account and
   * the older versions, which hold what they wrote. The content as it is now
   * becomes the first version of the history. Nobody is named as who changed it.
   *
   * @param {string} agentId
   * @param {(agent: Object) => Object} change - The new owner fields, from the stored agent.
   * @param {Object} options
   * @param {(content: Object) => Object} options.content - What stays of the content.
   * @param {(agent: Object) => unknown} [options.authorize] - Asked under the lock; throws to refuse.
   * @param {(agent: Object) => Promise<void>} [options.before] - Runs under the lock before
   *   anything is written; throws to stop the change.
   * @returns {Promise<Object|null>} null when there is no agent
   */
  async _changeOwner(agentId, change, { content, authorize, before }) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!agent) return null;
      if (authorize) authorize(agent);
      if (before) await before(agent);
      const next = {
        ...agent,
        content: content(agent.content),
        version: agent.version + 1,
        createdBy: { ...ERASED_ACTOR },
        updatedAt: new Date().toISOString(),
        updatedBy: { ...ERASED_ACTOR },
        ...change(agent)
      };
      for (const field of [
        'unattendedConsent',
        'restoredFrom',
        'sharesUpdatedAt',
        'sharesUpdatedBy',
        ...(next.ownerPrincipal === agent.ownerPrincipal
          ? ['ownerPrincipal', 'ownerPrincipalAt']
          : [])
      ]) {
        delete next[field];
      }
      if (next.ownerLeft === null) delete next.ownerLeft;
      if (next.shares?.length === 0) delete next.shares;
      await this._deleteVersions(agentId);
      // The markers first, as in `setShares`: a share whose marker failed is one nobody finds.
      await this._writeMarkers(agentId, [...markerKeysOf(next)]);
      const stored = await this._write(next, etag);
      await this._syncMarkers(agentId, agent, stored);
      await this._writeVersion(stored, 0);
      return stored;
    });
  }

  /**
   * The owner's account is deleted: the agent stays, paused, and is nobody's.
   *
   * @param {string} agentId
   * @param {Object} options
   * @param {(content: Object) => Object} options.content
   * @param {string} [options.now]
   * @returns {Promise<Object|null>}
   */
  async leaveOwnerless(agentId, { content, now = new Date().toISOString() }) {
    return this._changeOwner(
      agentId,
      () => ({ ownerId: NO_OWNER_ID, ownerName: '', ownerLeft: { at: now } }),
      { content }
    );
  }

  /**
   * Give an agent to a new owner. A share with the new owner is dropped.
   *
   * @param {string} agentId
   * @param {Object} options
   * @param {{id: string, name: string}} options.owner
   * @param {Object} options.ownerPrincipal - The snapshot of the new owner's account.
   * @param {{id: string, name: string}|null} options.keep - The old owner, who may go on using it.
   * @param {(content: Object) => Object} options.content
   * @param {(agent: Object) => unknown} options.authorize
   * @param {(agent: Object) => Promise<void>} options.before
   * @returns {Promise<Object|null>}
   */
  async transfer(agentId, { owner, ownerPrincipal, keep, content, authorize, before }) {
    const { id, name } = actorOf(owner);
    return this._changeOwner(
      agentId,
      agent => {
        const others = (agent.shares || []).filter(
          share => share.type !== 'user' || ![id, keep?.id].includes(String(share.id))
        );
        return {
          ownerId: id,
          ownerName: name,
          ownerPrincipal,
          ownerPrincipalAt: new Date().toISOString(),
          ownerLeft: null,
          shares: keep ? [...others, { type: 'user', id: keep.id, name: keep.name }] : others
        };
      },
      { content, authorize, before }
    );
  }

  /**
   * Make an agent a provided one, for the groups it is shared with.
   *
   * @param {string} agentId
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor - The publisher.
   * @param {(content: Object) => Object} options.content
   * @param {(agent: Object) => unknown} options.authorize
   * @param {(agent: Object) => Promise<void>} options.before
   * @returns {Promise<Object|null>}
   */
  async provide(agentId, { actor, content, authorize, before }) {
    return this._changeOwner(
      agentId,
      agent => ({
        ownerId: PROVIDED_OWNER.id,
        ownerName: PROVIDED_OWNER.name,
        ownerLeft: null,
        provided: true,
        userSettableFields: [],
        createdBy: actorOf(actor),
        updatedBy: actorOf(actor),
        shares: (agent.shares || [])
          .filter(share => share.type === 'group')
          .map(share => ({ ...share, permission: 'use' }))
      }),
      { content, authorize, before }
    );
  }

  /**
   * Replace the fields a provided agent leaves open to the people who use it.
   * Not a change of the content, so no new version.
   *
   * @param {string} agentId
   * @param {string[]} userSettableFields
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor
   * @param {string} [options.now]
   * @returns {Promise<Object|null>} The agent, or null when it is no provided agent.
   */
  async setUserSettableFields(agentId, userSettableFields, { actor, now } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!isProvidedAgent(agent)) return null;
      const next = [...new Set(userSettableFields)].sort((a, b) => a.localeCompare(b));
      const current = [...(agent.userSettableFields || [])].sort((a, b) => a.localeCompare(b));
      if (JSON.stringify(next) === JSON.stringify(current)) return agent;
      return this._write(
        {
          ...agent,
          userSettableFields: next,
          updatedAt: now || new Date().toISOString(),
          updatedBy: actorOf(actor)
        },
        etag
      );
    });
  }

  /**
   * Set or clear a provided agent's own identity and who may read its chats.
   * Not a version: an admin's setting, like the access groups. `identity: null`
   * clears both, since chat access exists only with an own identity.
   *
   * @param {string} agentId
   * @param {{identity: Object|null, chatAccess?: {users: string[], groups: string[]}}} values
   * @param {Object} [options]
   * @param {Object} [options.actor]
   * @param {string} [options.now]
   * @returns {Promise<{agent: Object, before: Object}|null>} null for an agent that is not provided
   */
  async setIdentity(agentId, values, { actor, now } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!isProvidedAgent(agent)) return null;
      const before = { identity: agent.identity || null, chatAccess: agent.chatAccess || null };
      const next = { ...agent };
      // A key left out keeps what is stored; `identity: null` clears both.
      if (values.identity === null) {
        delete next.identity;
        delete next.chatAccess;
      } else {
        if (Object.hasOwn(values, 'identity')) next.identity = values.identity;
        if (Object.hasOwn(values, 'chatAccess')) next.chatAccess = values.chatAccess;
      }
      const same =
        JSON.stringify(next.identity || null) === JSON.stringify(before.identity) &&
        JSON.stringify(next.chatAccess || null) === JSON.stringify(before.chatAccess);
      if (same) return { agent, before };
      next.updatedAt = now || new Date().toISOString();
      next.updatedBy = actorOf(actor);
      const stored = await this._write(withoutLapsedConsent(next), etag);
      await this._syncMarkers(agentId, agent, stored);
      return { agent: stored, before };
    });
  }

  /**
   * Give or withdraw the consent to run without approval. Not a version, and
   * not part of the content: only the consent routes set it.
   *
   * @param {string} agentId
   * @param {Object|null} consent - The record of `agents/consent.js`, or null to withdraw.
   * @param {Object} [options]
   * @param {(agent: Object) => Object|null} [options.build] - Builds the record from the
   *   stored agent, under the lock, so the scope hash is taken of what is stored.
   * @param {(agent: Object) => boolean} [options.authorize] - Checked on the stored agent.
   * @returns {Promise<{agent: Object, before: Object|null}|null>} null when there is no agent
   */
  async setConsent(agentId, consent, { build, authorize } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!agent) return null;
      if (authorize && !authorize(agent)) return null;
      const before = agent.unattendedConsent || null;
      const record = build ? build(agent) : consent;
      if (!record && !before) return { agent, before };
      const next = { ...agent };
      if (record) next.unattendedConsent = record;
      else delete next.unattendedConsent;
      return { agent: await this._write(next, etag), before };
    });
  }

  /**
   * Pause an agent, or resume it. Not a version, and not part of the content:
   * a new or restored version stays paused (`agentPause.js`).
   *
   * @param {string} agentId
   * @param {{reason: string}|null} pause - Why, or null to resume.
   * @param {Object} [options]
   * @param {Object} [options.actor] - Who does it (`id`, `name`).
   * @returns {Promise<{agent: Object, before: Object|null}|null>} null when there is no agent
   */
  async setPause(agentId, pause, { actor } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!agent) return null;
      const before = agent.pause || null;
      if (!pause && !before) return { agent, before };
      const next = { ...agent };
      if (pause) {
        next.pause = {
          pausedAt: new Date().toISOString(),
          pausedBy: { id: actor?.id ?? null, name: actor?.name || actor?.id || null },
          reason: pause.reason
        };
      } else delete next.pause;
      return { agent: await this._write(next, etag), before };
    });
  }

  /**
   * Remove a deleted user from the chat access of every provided agent.
   *
   * @param {string} userId
   * @returns {Promise<number>} How many agents changed
   */
  async removeFromChatAccess(userId) {
    if (!this.isAvailable()) return 0;
    let changed = 0;
    for (const agent of await this.listOwned(PROVIDED_OWNER_ID)) {
      if (!(agent.chatAccess?.users || []).some(id => String(id) === String(userId))) continue;
      const result = await this.setIdentity(agent.id, {
        chatAccess: {
          ...agent.chatAccess,
          users: agent.chatAccess.users.filter(id => String(id) !== String(userId))
        }
      });
      if (result) changed += 1;
    }
    return changed;
  }

  async _writeMarkers(agentId, targetKeys) {
    for (const targetKey of targetKeys) {
      await this.documents.put(
        AGENT_SHARES_NAMESPACE,
        shareMarkerKey(agentId, targetKey),
        { agentId, target: targetKey },
        { ownerId: targetKey }
      );
    }
  }

  /** Write the markers of `after` and remove those only `before` had. */
  async _syncMarkers(agentId, before, after) {
    const keep = markerKeysOf(after);
    await this._writeMarkers(agentId, [...keep]);
    await this._removeMarkers(
      agentId,
      [...markerKeysOf(before)].filter(key => !keep.has(key))
    );
  }

  async _removeMarkers(agentId, targetKeys) {
    for (const targetKey of targetKeys) {
      await this.documents
        .delete(AGENT_SHARES_NAMESPACE, shareMarkerKey(agentId, targetKey))
        .catch(() => {});
    }
  }

  /**
   * Replace who the agent is shared with: the markers of the new list, then the agent, then
   * the removal of the markers it no longer has.
   * Not a change of the content, so no new version.
   *
   * @param {string} agentId
   * @param {Array<{type: string, id: string, name?: string}>} shares - The complete new list,
   *   already checked.
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor
   * @param {Object|null} [options.ownerPrincipal] - A fresh snapshot of the owner's groups.
   * @param {(agent: Object) => boolean} [options.authorize] - Checked on the stored agent, under
   *   the lock; false refuses with `AGENT_NOT_FOUND`.
   * @param {(added: string[]) => (void|Promise<void>)} [options.confirmAdded] - Called under the
   *   lock with the target keys the change adds, once their markers are written and before the
   *   commit; throws to refuse.
   * @param {string} [options.now]
   * @returns {Promise<{agent: Object, added: string[], removed: string[]}|null>}
   */
  async setShares(
    agentId,
    shares,
    { actor, ownerPrincipal = null, authorize, confirmAdded, now = new Date().toISOString() } = {}
  ) {
    if (!this.isAvailable() || !isAgentId(agentId)) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!agent) return null;
      if (authorize && !authorize(agent)) {
        throw new StorageError('The agent is not yours to share', { code: 'AGENT_NOT_FOUND' });
      }
      // A function of the stored shares changes them under the lock, so a
      // change made in between is kept.
      const list = typeof shares === 'function' ? shares(agent.shares || []) : shares;
      const before = new Set((agent.shares || []).map(shareTargetKey));
      const after = new Set(list.map(share => shareTargetKey(share)));
      const next = {
        ...agent,
        shares: list.map(share => ({ ...share })),
        sharesUpdatedAt: now,
        sharesUpdatedBy: actorOf(actor)
      };
      if (ownerPrincipal) {
        next.ownerPrincipal = ownerPrincipal;
        next.ownerPrincipalAt = now;
      }
      if (next.shares.length === 0) delete next.shares;
      const added = [...after].filter(key => !before.has(key));
      const removed = [...before].filter(key => !after.has(key));
      // The markers of the new list first: a share whose marker failed would be
      // one nobody finds (the person's list, a user deletion). A marker left
      // by a commit that fails grants nothing; access goes by the list.
      const keep = markerKeysOf(next);
      const had = markerKeysOf(agent);
      await this._writeMarkers(agentId, [...keep]);
      // Checked after the markers are down: a person deleted from here on finds
      // the marker in their cleanup, which waits for this lock and takes the
      // share off; a person deleted before is refused now.
      if (confirmAdded && added.length > 0) {
        try {
          await confirmAdded(added);
        } catch (error) {
          await this._removeMarkers(
            agentId,
            added.filter(key => !had.has(key))
          );
          throw error;
        }
      }
      const stored = await this._write(next, etag);
      await this._removeMarkers(
        agentId,
        [...had].filter(key => !keep.has(key))
      );
      return { agent: stored, added, removed };
    });
  }

  /**
   * Store a fresh snapshot of the owner's groups, which decides what the
   * people the agent is shared with can still use. Not a version.
   *
   * @param {string} agentId
   * @param {Object} ownerPrincipal
   * @param {Object} [options]
   * @param {string} [options.now]
   * @returns {Promise<Object|null>}
   */
  async refreshOwnerSnapshot(agentId, ownerPrincipal, { now = new Date().toISOString() } = {}) {
    if (!this.isAvailable() || !isAgentId(agentId) || !ownerPrincipal) return null;
    return this._withLock(agentId, async () => {
      const { agent, etag } = await this._load(agentId);
      if (!agent) return null;
      return this._write({ ...agent, ownerPrincipal, ownerPrincipalAt: now }, etag);
    });
  }

  /**
   * The agents that have a share marker filed under any of `targetKeys`. The
   * caller's access check decides whether a share still holds; a marker
   * whose agent is gone is pruned on the way.
   *
   * @param {string[]} targetKeys - `user:<id>`, `group:<name>`.
   * @param {Object} [options]
   * @param {boolean} [options.complete] - Read every marker, without the cap (erasure).
   * @returns {Promise<Object[]>}
   */
  async listSharedWith(targetKeys, { complete = false } = {}) {
    if (!this.isAvailable()) return [];
    const keys = [...new Set((targetKeys || []).filter(key => typeof key === 'string' && key))];
    const max = complete ? Infinity : MAX_SCANNED;
    const agentIds = new Set();
    for (const targetKey of keys) {
      if (agentIds.size >= max) break;
      const docs = await collect(
        this.documents,
        AGENT_SHARES_NAMESPACE,
        { ownerId: targetKey },
        max
      );
      for (const doc of docs) {
        if (doc.data?.participant === true) continue;
        if (isAgentId(doc.data?.agentId)) agentIds.add(doc.data.agentId);
      }
    }
    const agents = [];
    for (const agentId of agentIds) {
      const agent = await this.get(agentId);
      if (agent) agents.push(agent);
      else await this._removeMarkers(agentId, keys);
    }
    return agents;
  }

  /**
   * Remember that a person the agent is shared with has chats with it, under
   * the chat owner id their chats are indexed with. Grants nothing.
   *
   * @param {string} agentId
   * @param {string} userId
   * @param {string} chatOwnerId
   * @returns {Promise<void>}
   */
  async markParticipant(agentId, userId, chatOwnerId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !userId || !chatOwnerId) return;
    const targetKey = `user:${userId}`;
    const key = shareMarkerKey(agentId, `participant:${targetKey}`);
    const existing = await this.documents.get(AGENT_SHARES_NAMESPACE, key);
    if (existing?.data?.chatOwnerId === String(chatOwnerId)) return;
    await this.documents.put(
      AGENT_SHARES_NAMESPACE,
      key,
      { agentId, participant: true, chatOwnerId: String(chatOwnerId) },
      { ownerId: targetKey }
    );
  }

  /**
   * The agents of other people a person has chats with: `{ agentId, chatOwnerId }`.
   *
   * @param {string} userId
   * @param {Object} [options]
   * @param {boolean} [options.complete] - Read every marker, without the cap (erasure).
   * @returns {Promise<Array<{agentId: string, chatOwnerId: string}>>}
   */
  async listParticipations(userId, { complete = false } = {}) {
    if (!this.isAvailable() || !userId) return [];
    const docs = await collect(
      this.documents,
      AGENT_SHARES_NAMESPACE,
      { ownerId: `user:${userId}` },
      complete ? Infinity : MAX_SCANNED
    );
    return docs
      .map(doc => doc.data)
      .filter(data => data?.participant === true && isAgentId(data.agentId) && data.chatOwnerId)
      .map(data => ({ agentId: data.agentId, chatOwnerId: data.chatOwnerId }));
  }

  /**
   * Take one share target off every agent shared with it, and remove the
   * markers filed under it: what deleting a user does to the agents other
   * people shared with them. The agents stay with their owners.
   *
   * @param {string} targetKey - `user:<id>`.
   * @param {Object} [options]
   * @param {{id: string, name?: string}} [options.actor]
   * @returns {Promise<number>} How many agents lost the share.
   */
  async dropShareTarget(targetKey, { actor = { id: 'system', name: 'user deletion' } } = {}) {
    if (!this.isAvailable() || typeof targetKey !== 'string' || !targetKey) return 0;
    let dropped = 0;
    // Every agent, not only the first page of markers: a marker is deleted below,
    // so a share it led to and that was skipped here could not be found again.
    for (const agent of await this.listSharedWith([targetKey], { complete: true })) {
      if (!(agent.shares || []).some(share => shareTargetKey(share) === targetKey)) continue;
      // Filtered from the shares as stored under the lock: a change the owner
      // made since the list was read stays.
      const result = await this.setShares(
        agent.id,
        stored => stored.filter(share => shareTargetKey(share) !== targetKey),
        { actor }
      );
      if (result) dropped += 1;
    }
    const leftovers = await collect(
      this.documents,
      AGENT_SHARES_NAMESPACE,
      { ownerId: targetKey, includeData: false },
      Infinity
    );
    for (const doc of leftovers) await this.documents.delete(AGENT_SHARES_NAMESPACE, doc.key);
    return dropped;
  }

  /**
   * Take a deleted person off the provided agents they published or changed:
   * the actor records (`createdBy`, `updatedBy`, `sharesUpdatedBy`, a
   * version's `savedBy`) that name them become {@link ERASED_ACTOR}, also as who
   * paused any agent. A provided agent outlives its publisher; what a personal
   * agent keeps of its owner goes with them (`agentOwnership.js`).
   *
   * @param {string} userId
   * @returns {Promise<number>} How many documents changed.
   */
  async forgetActor(userId) {
    if (!this.isAvailable() || !userId) return 0;
    const id = String(userId);
    const scrub = data => withoutActor(data, id);
    const forget = agentId =>
      this._withLock(agentId, async () => {
        const { agent, etag } = await this._load(agentId);
        const next = agent && scrub(agent);
        if (!next) return false;
        await this._write(next, etag);
        return true;
      });
    let changed = 0;
    // An administrator pauses agents of other people, too.
    for (const entry of await this.directory.list()) {
      if (entry.paused && entry.kind !== 'provided' && (await forget(entry.id))) changed += 1;
    }
    for (const listed of await this.listOwned(PROVIDED_OWNER_ID)) {
      if (await forget(listed.id)) changed += 1;
      const versions = await collect(this.documents, AGENT_VERSIONS_NAMESPACE, {
        ownerId: listed.id
      });
      for (const doc of versions) {
        const next = scrub(doc.data);
        if (!next) continue;
        await this.documents.put(AGENT_VERSIONS_NAMESPACE, doc.key, next, {
          ownerId: listed.id,
          ...(doc.etag ? { etag: doc.etag } : {})
        });
        changed += 1;
      }
    }
    return changed;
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

  /** Delete every version. A scan stops at MAX_SCANNED keys; it is repeated until none is left. */
  async _deleteVersions(agentId) {
    for (;;) {
      const versions = await collect(this.documents, AGENT_VERSIONS_NAMESPACE, {
        ownerId: agentId,
        includeData: false
      });
      if (versions.length === 0) break;
      for (const doc of versions) await this.documents.delete(AGENT_VERSIONS_NAMESPACE, doc.key);
    }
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
      await this._deleteVersions(agentId);
      await this.documents.delete(AGENTS_NAMESPACE, agentId);
      await this.directory.forget(agentId);
      await this.documents.delete(RUNTIME_NAMESPACES.agentHealth, agentId);
      // The agent is gone first, so a marker left by a failure grants nothing.
      await this._removeMarkers(agentId, [...markerKeysOf(agent)]);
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
