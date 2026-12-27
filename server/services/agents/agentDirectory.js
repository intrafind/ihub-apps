// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The directory of every agent of the installation, for administrators: a
 * small entry per agent, written with the agent, so that the list of all
 * agents reads {@link SHARD_COUNT} documents instead of one per agent (20
 * agents per person make 20,000 for 1,000 people).
 *
 * An entry holds what the list filters, sorts and searches by, and nothing of
 * what the agent is told or knows: no description, goal, instructions, memory
 * or lessons. What its tools can do is worked out when the list is read
 * (`agentReach.js`), since an administrator can change it at any time.
 *
 * The directory is an index, never the authority: a page of the list is built
 * from the stored agents, and an entry whose agent is gone is dropped on the
 * way. When an entry could not be written, the mark that says "complete" goes,
 * and the next reader builds the directory again.
 *
 * @module services/agents/agentDirectory
 */
import { createHash, randomUUID } from 'node:crypto';
import logger from '../../utils/logger.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { hasValidConsent } from './consent.js';
import { hasNoOwner, isAgentPaused } from './agentPause.js';

const COMPONENT = 'AgentDirectory';

/** Namespace of the directory. */
export const AGENT_DIRECTORY_NAMESPACE = RUNTIME_NAMESPACES.agentDirectory;

/** Documents the entries are spread over. */
export const SHARD_COUNT = 64;

/** The document that says the directory holds every agent, and in which shape. */
const STATE_KEY = 'state';

/** Raise it when an entry gets a field, so existing directories are built again. */
const ENTRY_VERSION = 1;

const SHARD_LOCK = { ttlMs: 15000, waitMs: 10000 };
const BUILD_LOCK = { ttlMs: 120000, waitMs: 60000 };

const shardKey = agentId =>
  `s${(createHash('sha256').update(String(agentId)).digest()[0] % SHARD_COUNT)
    .toString()
    .padStart(2, '0')}`;

const allShards = () =>
  Array.from({ length: SHARD_COUNT }, (_, index) => `s${String(index).padStart(2, '0')}`);

/**
 * The directory entry of a stored agent. An allow-list: a field nobody named
 * here never gets in.
 *
 * @param {Object} agent
 * @param {{provided: boolean}} options
 * @returns {Object}
 */
export function directoryEntry(agent, { provided }) {
  const content = agent.content || {};
  const tools = content.tools || {};
  const snapshot = agent.ownerPrincipal;
  // No id at all reads as an account that is gone (`ownerState.js`).
  const owner = hasNoOwner(agent) ? {} : agent;
  return {
    id: agent.id,
    kind: provided ? 'provided' : (agent.shares || []).length > 0 ? 'shared' : 'private',
    name: String(content.name || ''),
    ownerId: provided ? null : String(owner.ownerId || ''),
    ownerName: provided ? null : String(owner.ownerName || owner.ownerId || ''),
    // Whether the owner's account has to be in the users file (`ownerPrincipal.js`).
    ownerRecorded: snapshot?.recorded === true || snapshot?.authMode === 'local',
    // `ihub` is no connected system, and no agent runs it (`run/assemble/fromAgent.js`).
    integrations: (tools.integrations || [])
      .filter(binding => typeof binding?.id === 'string' && binding.id !== 'ihub')
      .map(binding => ({ id: binding.id, actions: [...(binding.actions || [])] })),
    webSearch: tools.webSearch === true,
    withoutAsking: hasValidConsent(agent),
    paused: isAgentPaused(agent)
  };
}

export class AgentDirectory {
  /**
   * @param {Object} options
   * @param {Object|null} options.documents - Document facet.
   * @param {Object|null} options.locks - Lock facet.
   * @param {(agent: Object) => boolean} options.isProvided
   * @param {() => AsyncIterable<Object>} options.scanAgents - Every stored agent, for a build.
   */
  constructor({ documents, locks, isProvided, scanAgents }) {
    this.documents = documents || null;
    this.locks = locks || null;
    this._isProvided = isProvided;
    this._scanAgents = scanAgents;
  }

  async _change(shard, change) {
    return this.locks.withLock(
      `agent-directory:${shard}`,
      async () => {
        const doc = await this.documents.get(AGENT_DIRECTORY_NAMESPACE, shard);
        const entries = { ...(doc?.data?.entries || {}) };
        if (change(entries) === false) return;
        await this.documents.put(
          AGENT_DIRECTORY_NAMESPACE,
          shard,
          { entries },
          { etag: doc ? doc.etag : null }
        );
      },
      SHARD_LOCK
    );
  }

  /** The mark goes, so the next reader builds the directory again. */
  async _incomplete(error) {
    logger.warn('The directory of agents could not be updated and is built again', {
      component: COMPONENT,
      error: error?.message
    });
    await this.documents.delete(AGENT_DIRECTORY_NAMESPACE, STATE_KEY).catch(() => {});
  }

  /**
   * Note an agent as it was stored. Never throws: the agent is saved whatever
   * becomes of its entry.
   *
   * @param {Object} agent
   * @returns {Promise<void>}
   */
  async note(agent) {
    try {
      const shard = shardKey(agent.id);
      const next = JSON.stringify(directoryEntry(agent, { provided: this._isProvided(agent) }));
      // Most writes of an agent change nothing the directory holds.
      const seen = await this.documents.get(AGENT_DIRECTORY_NAMESPACE, shard);
      if (JSON.stringify(seen?.data?.entries?.[agent.id]) === next) return;
      await this._change(shard, entries => {
        entries[agent.id] = JSON.parse(next);
      });
    } catch (error) {
      await this._incomplete(error);
    }
  }

  /**
   * Forget an agent that was deleted. Never throws.
   *
   * @param {string} agentId
   * @returns {Promise<void>}
   */
  async forget(agentId) {
    try {
      await this._change(shardKey(agentId), entries => {
        if (!Object.hasOwn(entries, agentId)) return false;
        delete entries[agentId];
        return true;
      });
    } catch (error) {
      await this._incomplete(error);
    }
  }

  async _isComplete() {
    const state = await this.documents.get(AGENT_DIRECTORY_NAMESPACE, STATE_KEY);
    return state?.data?.entryVersion === ENTRY_VERSION;
  }

  /** Build the directory from the stored agents, once, whoever asks first. */
  async _build() {
    await this.locks.withLock(
      'agent-directory:build',
      async () => {
        if (await this._isComplete()) return;
        const started = Date.now();
        // A write that fails from here on takes this mark away, and the build does not count.
        const building = randomUUID();
        await this.documents.put(AGENT_DIRECTORY_NAMESPACE, STATE_KEY, { building });
        const shards = new Map(allShards().map(shard => [shard, {}]));
        const before = new Map();
        for (const shard of shards.keys()) {
          const doc = await this.documents.get(AGENT_DIRECTORY_NAMESPACE, shard);
          before.set(shard, doc?.data?.entries || {});
        }
        let count = 0;
        for await (const agent of this._scanAgents()) {
          shards.get(shardKey(agent.id))[agent.id] = directoryEntry(agent, {
            provided: this._isProvided(agent)
          });
          count += 1;
        }
        try {
          for (const [shard, built] of shards) {
            const old = before.get(shard);
            await this._change(shard, entries => {
              // What an agent's own write noted or took away since the scan began stays.
              const noted = Object.entries(entries).filter(
                ([id, entry]) => JSON.stringify(entry) !== JSON.stringify(old[id])
              );
              const gone = Object.keys(old).filter(id => !Object.hasOwn(entries, id));
              for (const id of Object.keys(entries)) delete entries[id];
              Object.assign(entries, built, Object.fromEntries(noted));
              for (const id of gone) delete entries[id];
            });
          }
        } catch (error) {
          await this._incomplete(error);
          throw error;
        }
        const state = await this.documents.get(AGENT_DIRECTORY_NAMESPACE, STATE_KEY);
        if (state?.data?.building !== building) return;
        await this.documents.put(
          AGENT_DIRECTORY_NAMESPACE,
          STATE_KEY,
          { entryVersion: ENTRY_VERSION },
          { etag: state.etag }
        );
        logger.info('Built the directory of agents', {
          component: COMPONENT,
          agents: count,
          durationMs: Date.now() - started
        });
      },
      BUILD_LOCK
    );
  }

  /**
   * The entry of every agent, in no order.
   *
   * @returns {Promise<Object[]>}
   */
  async list() {
    if (!this.documents || !this.locks) return [];
    if (!(await this._isComplete())) await this._build();
    const docs = await Promise.all(
      allShards().map(shard => this.documents.get(AGENT_DIRECTORY_NAMESPACE, shard))
    );
    return docs.flatMap(doc => Object.values(doc?.data?.entries || {}));
  }
}
