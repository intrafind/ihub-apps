// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the scheduler sources that wake a chat from its event queue share
 * (#3781): follow-ups (`followups/followUpFire.js`) and the reports of
 * background sub-agents (`delegation/reportWake.js`). The base class holds the
 * dependencies, the cached list of one event type and the scheduler's hooks;
 * each source decides what to do with its events.
 *
 * @module services/run/events/eventWakeSource
 */
import { pauseRefusalOf } from '../../agents/agentPause.js';
import configCache from '../../../configCache.js';
import { getChatRepository } from '../../chat/ChatRepository.js';
import { getChatRunClaims } from '../../chat/chatRunClaim.js';
import { runAgentIdOf } from '../../agents/runAgentRef.js';
import { getEventQueue } from './EventQueue.js';
import { getWakeCounter } from './wakeLimits.js';
import { EVENT_TURN_SOURCE } from '../jobs/recipes.js';

/**
 * The spec the job of a woken chat turn is submitted with: it runs as the
 * owner recorded on the event, in the unattended pool.
 *
 * @param {Object} event - the event that names the job (its recipe's `eventId`)
 * @param {Object} chat - the chat it wakes
 * @param {string} runId
 * @param {{kind: string, origin: string}} job
 * @returns {Object} for `RunExecutor.submit`
 */
export function eventTurnJobSpec(event, chat, runId, { kind, origin }) {
  const owner = event.payload?.owner || {};
  const groups = Array.isArray(owner.groups) ? owner.groups.map(String) : [];
  const modelId = typeof chat.modelId === 'string' && chat.modelId ? chat.modelId : null;
  const ownerId = String(owner.id || event.ownerId);
  return {
    runId,
    kind,
    origin,
    recipe: {
      source: EVENT_TURN_SOURCE,
      appId: chat.appId,
      chatId: chat.id,
      eventId: event.id,
      ...(modelId ? { modelId } : {})
    },
    principalRef: {
      type: 'user',
      id: ownerId,
      authMode: owner.authMode || null,
      provider: owner.provider || null,
      groups,
      recorded: owner.recorded === true,
      capturedAt: owner.capturedAt || event.createdAt
    },
    principal: { id: ownerId, groups },
    ownerId: event.ownerId,
    chatId: chat.id,
    agentId: runAgentIdOf({ appId: chat.appId }),
    pool: 'unattended',
    model: modelId,
    resumable: false
  };
}

/**
 * A scheduler source over the stored events of one type. One per process; it
 * acts only while its process holds the scheduler lock.
 */
export class EventWakeSource {
  /**
   * @param {string} id - the source's id on the scheduler
   * @param {string} eventType - the events it looks after
   * @param {Object} [deps]
   * @param {Object} [deps.queue]
   * @param {Object} [deps.claims] - the chats' run claims
   * @param {Object} [deps.chats] - the chat repository
   * @param {() => Object|null} [deps.executor] - the run executor of this process
   * @param {Object} [deps.wakes] - the wake counter
   * @param {() => boolean} [deps.configured]
   * @param {Object} [deps.agents] - the agent repository, asked whether the chat's agent is paused
   * @param {() => Object} [deps.platform]
   * @param {() => (void|Promise<void>)} [deps.poke] - ask the scheduler to look now
   */
  constructor(id, eventType, deps = {}) {
    this.id = id;
    this._eventType = eventType;
    this._queue = deps.queue || null;
    this._claims = deps.claims || null;
    this._chats = deps.chats || null;
    this._executor = deps.executor || null;
    this._wakes = deps.wakes || null;
    this._configured = deps.configured || null;
    this._platform = deps.platform || null;
    this._agents = deps.agents || null;
    this._poke = deps.poke || null;
    this._entries = null;
  }

  get queue() {
    return this._queue || getEventQueue();
  }

  get claims() {
    return this._claims || getChatRunClaims();
  }

  get chats() {
    return this._chats || getChatRepository();
  }

  get wakes() {
    return this._wakes || getWakeCounter();
  }

  /** Why the agent of a chat starts nothing now, or null (`agents/agentPause.js`). */
  pauseRefusalOf(chat) {
    return pauseRefusalOf(chat?.appId, { repository: this._agents });
  }

  platform() {
    return this._platform ? this._platform() : configCache.getPlatform?.() || {};
  }

  async executor() {
    if (this._executor) return this._executor();
    const { getRunExecutor } = await import('../jobs/RunExecutor.js');
    return getRunExecutor();
  }

  configured() {
    if (this._configured) return this._configured();
    return this.defaultConfigured(configCache.getFeatures?.() || {}, this.platform());
  }

  /**
   * Whether the source's feature is on, when no `configured` was given.
   *
   * @param {Object} _features
   * @param {Object} _platform
   * @returns {boolean}
   */
  defaultConfigured(_features, _platform) {
    return false;
  }

  /** The scheduler's rebuild: list again at the next look. */
  async rebuild() {
    this._entries = null;
  }

  /** This process lost the lock. */
  clear() {
    this._entries = null;
  }

  /** An event was written in this process: look at it without waiting for the next list. */
  note(event) {
    if (event?.type !== this._eventType) return;
    if (this._entries && !this._entries.some(entry => entry.event.id === event.id)) {
      this._entries.push({ event, claim: null, state: 'pending' });
    }
    if (this._poke) Promise.resolve(this._poke()).catch(() => {});
  }

  /**
   * An event was written on some worker (`eventAnnounce.js`): read it from
   * the queue and look at it. Until the first list there is nothing to add it to.
   *
   * @param {{chatId: string, eventId: string, type: string}} written
   */
  async noteWritten({ chatId, eventId, type }) {
    if (type !== this._eventType || !this._entries) return;
    if (this._entries.some(entry => entry.event.id === eventId)) return;
    const found = await this.queue.find(chatId, eventId);
    if (found?.state === 'pending') this.note(found.event);
  }

  /** What the source has scheduled (the scheduler's admin view): counts only. */
  describe() {
    const entries = this._entries || [];
    return [
      {
        pending: entries.filter(entry => entry.state === 'pending').length,
        claimed: entries.filter(entry => entry.state === 'claimed').length
      }
    ];
  }

  /**
   * The pending and claimed events of the type. Every stored event is listed
   * only at the first look and after the scheduler's rebuild (every 10
   * minutes, and when this process takes the lock); new events come in
   * through `note` and `noteWritten`.
   *
   * @returns {Promise<Array<Object>>}
   */
  async entries() {
    if (!this._entries) {
      this._entries = (await this.queue.scan({ type: this._eventType })).filter(
        entry => entry.state === 'pending' || entry.state === 'claimed'
      );
    }
    return this._entries;
  }
}
