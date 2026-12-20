// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The events that wait for a chat (#3197, #3191): a message the person sent
 * into a running answer (`steer`), and later a follow-up, a sub-agent's
 * report, a trigger or a handoff. They are stored, so a restart or a takeover
 * of the run loses none of them.
 *
 * Two namespaces, both keyed `<chatId>__<sortableId>` and filed under the
 * chat's owner:
 *
 * - `chat-events`: the event, created create-only and never changed,
 *   `{ v, id, key, chatId, type, origin, by, generation, taint, payload, runId?,
 *   dueAt?, cancelOn?, createdAt, mac }`.
 * - `chat-event-claims`: what became of it, decided once by claim by create
 *   (section 2.8 of the implementation plan): `{ v, key, eventId, chatId,
 *   outcome: apply | fire | cancel | drop, runId?, by, reason?, at, mac, done?,
 *   doneRunId?, endedAs? }`.
 *   Apply, fire, cancel and drop (retention included) all create the same key,
 *   so one outcome exists: a cancel that answered 204 is never followed by an
 *   apply, and the loser reads the winner. `done` is added afterwards by a
 *   plain write that only adds the mark; it is outside the seal, with the run
 *   that consumed the event (`doneRunId`) and, for a fire that could not
 *   start, `endedAs: { state: 'cancelled', code }`.
 * - Beside a claim, marks keyed `<claim key>.<name>` in the same namespace,
 *   created create-only ({@link EventQueue#mark}): what the holder of a `fire`
 *   claim decided after the claim (`followups/followUpFire.js`). A listing by
 *   event key passes over them.
 *
 * An event without a claim is `pending`; the read model derives `claimed`
 * (apply or fire, not done), `consumed` (done) and `cancelled` (cancel or drop)
 * from the claim.
 *
 * Both records are sealed like a job (HMAC-SHA256 under a sub-key of the
 * installation key, HKDF info {@link EVENT_SEAL_INFO}), the origin inside the
 * seal: a record that was edited outside iHub (a steer turned into something a
 * person did not send) does not verify, is reported and is never applied.
 *
 * On deletion the event goes first, then its claim (rule 2): a claimer reads the
 * event again after its create, and a claim without its event is void.
 *
 * @module services/run/events/EventQueue
 */
import { compareCodeUnits } from '../../../../shared/toolApproval.js';
import crypto from 'node:crypto';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import { getStorage } from '../../../storage/bootstrap.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import logger from '../../../utils/logger.js';
import { createRecordSeal } from '../jobs/jobSeal.js';
import { EVENT_ORIGINS, TAINTED_ORIGINS } from './envelope.js';
import { recordChatEvent } from '../../../telemetry/metrics.js';

const COMPONENT = 'EventQueue';

/** Where the events live. */
export const CHAT_EVENTS_NAMESPACE = RUNTIME_NAMESPACES.chatEvents;
/** Where what became of each event lives. */
export const CHAT_EVENT_CLAIMS_NAMESPACE = RUNTIME_NAMESPACES.chatEventClaims;

/** HKDF info of the sub-key that seals events and their claims. */
export const EVENT_SEAL_INFO = 'ihub/run-event/v1';

/** Version of both records. */
export const EVENT_RECORD_VERSION = 1;

/** What the queue holds. */
export const QUEUE_EVENT_TYPES = Object.freeze([
  'followup',
  'steer',
  'delegate.report',
  // A goal run that reached a limit goes on in a new run (`agents/goalContinuation.js`).
  'goal.continue',
  'trigger',
  'handoff',
  // A notice for the person (`notify_user`): it waits until they saw it.
  'notice'
]);

/** What can become of an event, decided once. */
export const EVENT_OUTCOMES = Object.freeze(['apply', 'fire', 'cancel', 'drop']);

/** Where an event stands, derived from its claim. */
export const EVENT_STATES = Object.freeze(['pending', 'claimed', 'consumed', 'cancelled']);

/** The code an event record that does not verify is reported with. */
export const EVENT_INTEGRITY = 'EVENT_INTEGRITY';

const SEALED = Object.freeze(['event', 'claim']);

/** Digits of the time in a key (base 36): sorts as the time does until the year 5188. */
const TIME_DIGITS = 9;

/** The largest page of events a listing returns. */
const MAX_PAGE = 200;

/** The seal of events and claims over the installation key. */
let defaultSeal = null;
export function getEventSeal() {
  defaultSeal ??= createRecordSeal({ info: EVENT_SEAL_INFO, kinds: SEALED });
  return defaultSeal;
}

/** An event the queue cannot take: a programming error, never a request's. */
export class EventQueueError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EventQueueError';
    this.code = 'EVENT_QUEUE_INVALID';
  }
}

/** The key of an event of a chat, made of the time it was created and its id. */
export function eventKey(chatId, id, createdAtMs) {
  const time = Math.max(0, Math.floor(createdAtMs)).toString(36).padStart(TIME_DIGITS, '0');
  return `${chatId}__${time}-${id}`;
}

/** The event id a key names, or null for a key of another chat. */
export function eventIdOfKey(chatId, key) {
  const prefix = `${chatId}__`;
  if (typeof key !== 'string' || !key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  const dash = rest.indexOf('-');
  if (dash !== TIME_DIGITS) return null;
  return rest.slice(dash + 1) || null;
}

/**
 * A chat whose events can be stored: an id without the separator, short
 * enough that a key of it (with the longest event id) is a valid key.
 */
export function isQueueableChatId(chatId) {
  return (
    typeof chatId === 'string' &&
    chatId.length > 0 &&
    !chatId.includes('__') &&
    isValidId(eventKey(chatId, crypto.randomUUID(), Date.now()))
  );
}

/** The state of an event with this claim (or none). */
export function stateOf(claim) {
  if (!claim) return 'pending';
  if (claim.outcome === 'cancel' || claim.outcome === 'drop') return 'cancelled';
  if (claim.done && claim.endedAs?.state === 'cancelled') return 'cancelled';
  return claim.done ? 'consumed' : 'claimed';
}

/** The separator of a mark's name from its claim's key. */
const MARK_SEPARATOR = '.';

/** A mark's name: lower-case letters and digits. */
const MARK_NAME = /^[a-z][a-z0-9]{0,15}$/;

/** A reason code on a claim. */
const REASON_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The key of a mark of an event's claim. */
export function markKey(eventKeyValue, name) {
  return `${eventKeyValue}${MARK_SEPARATOR}${name}`;
}

/** The fields added to a claim after the seal. */
const UNSEALED = Object.freeze(['done', 'doneRunId', 'endedAs']);

/** The claim without the marks added after the seal. */
function sealedPart(claim) {
  const rest = { ...claim };
  for (const field of UNSEALED) delete rest[field];
  return rest;
}

/**
 * The events of one installation.
 */
export class EventQueue {
  /**
   * @param {Object} [options]
   * @param {Object} [options.documents] - The document facet; default the process-wide one
   * @param {{seal: Function, verify: Function}} [options.seal] - default {@link getEventSeal}
   * @param {() => number} [options.now]
   * @param {(point: string, info: Object) => (void|Promise<void>)} [options.pause] - Called
   *   at `eventClaim.beforeCreate` (after the claimer read the event) and
   *   `eventClaim.afterCreate`; tests stall a claimer there (`tests/helpers/stalledWriter.js`)
   * @param {(report: Object) => void} [options.onIntegrity] - A record that does not
   *   verify; default a warning in the log
   */
  constructor({ documents, seal, now = Date.now, pause, onIntegrity } = {}) {
    this._documents = documents || null;
    this._seal = seal || null;
    this._now = now;
    this._pause = typeof pause === 'function' ? pause : null;
    this._onIntegrity = typeof onIntegrity === 'function' ? onIntegrity : null;
  }

  get documents() {
    const documents = this._documents || getStorage()?.documents;
    if (!documents) throw new Error('The event queue needs the storage provider');
    return documents;
  }

  /** Whether a store is there to hold events. */
  get available() {
    return Boolean(this._documents || getStorage()?.documents);
  }

  get seal() {
    return this._seal || getEventSeal();
  }

  async _stall(point, info) {
    if (this._pause) await this._pause(point, info);
  }

  _integrity(kind, key) {
    const report = { code: EVENT_INTEGRITY, record: kind, key };
    recordChatEvent(null, 'integrity');
    if (this._onIntegrity) this._onIntegrity(report);
    else logger.warn('A chat event record does not verify', { component: COMPONENT, ...report });
  }

  /**
   * Store an event, create-only.
   *
   * @param {Object} fields
   * @param {string} fields.chatId
   * @param {string} fields.ownerId - The chat's owner: the event is filed under it
   * @param {string} fields.type - one of {@link QUEUE_EVENT_TYPES}
   * @param {string} fields.origin - one of the envelope's origins, set by the server
   * @param {string|null} [fields.by] - The actor id of whoever caused it
   * @param {number} [fields.generation] - 0 for a person's event
   * @param {boolean} [fields.taint] - forced true for a tainted origin, false for a person
   * @param {Object} [fields.payload] - What it carries (JSON)
   * @param {string|null} [fields.runId] - The run it was sent to
   * @param {string} [fields.dueAt] - When it is due (a follow-up)
   * @param {string} [fields.cancelOn] - What cancels it (a follow-up)
   * @param {string} [fields.id] - A new id when absent
   * @returns {Promise<Object>} The stored event
   * @throws {EventQueueError} for an event the queue does not take
   * @throws {EtagMismatchError} when an event with this key exists
   */
  async create(fields) {
    const { chatId, ownerId, type, origin } = fields || {};
    if (!isQueueableChatId(chatId)) throw new EventQueueError('An event needs a chat id');
    if (typeof ownerId !== 'string' || !ownerId) {
      throw new EventQueueError('An event is filed under the chat owner');
    }
    if (!QUEUE_EVENT_TYPES.includes(type)) throw new EventQueueError(`Unknown event: ${type}`);
    if (!EVENT_ORIGINS.includes(origin)) throw new EventQueueError(`Unknown origin: ${origin}`);
    const id = typeof fields.id === 'string' && fields.id ? fields.id : crypto.randomUUID();
    const nowMs = this._now();
    const key = eventKey(chatId, id, nowMs);
    if (!isValidId(key)) throw new EventQueueError('The event id is not a valid key part');
    const person = origin === 'person';
    const given = Number.isInteger(fields.generation) && fields.generation > 0;
    let generation = given ? fields.generation : 1;
    if (person) generation = 0;
    const record = {
      v: EVENT_RECORD_VERSION,
      id,
      key,
      chatId,
      type,
      origin,
      by: typeof fields.by === 'string' && fields.by ? fields.by : null,
      generation,
      taint: person ? false : TAINTED_ORIGINS.includes(origin) || fields.taint === true,
      payload: fields.payload && typeof fields.payload === 'object' ? fields.payload : {},
      ...(typeof fields.runId === 'string' && fields.runId ? { runId: fields.runId } : {}),
      ...(typeof fields.dueAt === 'string' ? { dueAt: fields.dueAt } : {}),
      ...(typeof fields.cancelOn === 'string' ? { cancelOn: fields.cancelOn } : {}),
      createdAt: new Date(nowMs).toISOString()
    };
    const sealed = this.seal.seal('event', record);
    await this.documents.put(CHAT_EVENTS_NAMESPACE, key, sealed, { ownerId, etag: null });
    recordChatEvent(type, 'created');
    return { ...sealed, ownerId };
  }

  /** An event document as stored, verified; null when it is absent or does not verify. */
  _verifiedEvent(doc) {
    if (!doc?.data) return null;
    const data = doc.data;
    if (data.key !== doc.key || !this.seal.verify('event', data)) {
      this._integrity('event', doc.key);
      return null;
    }
    return { ...data, ownerId: doc.ownerId ?? null };
  }

  /** A claim document as stored, verified; null when it is absent or does not verify. */
  _verifiedClaim(doc) {
    if (!doc?.data) return null;
    const data = doc.data;
    if (data.key !== doc.key || !this.seal.verify('claim', sealedPart(data))) {
      this._integrity('claim', doc.key);
      return null;
    }
    return data;
  }

  /** Every document of a chat in a namespace, by key. */
  async _all(ns, chatId) {
    const out = new Map();
    let cursor = null;
    do {
      const page = await this.documents.list(ns, {
        prefix: `${chatId}__`,
        limit: 1000,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) out.set(doc.key, doc);
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }

  /**
   * The events of a chat, oldest first, each with its claim and state. A
   * record that does not verify is left out (and reported); a claim that does
   * not verify leaves its event `cancelled`: what became of it cannot be told,
   * so it is never applied.
   *
   * @param {string} chatId
   * @param {Object} [options]
   * @param {string} [options.state] - Only events in this state
   * @param {string} [options.type] - Only events of this type
   * @returns {Promise<Array<{event: Object, claim: Object|null, state: string}>>}
   */
  async entries(chatId, { state, type } = {}) {
    if (!isQueueableChatId(chatId)) return [];
    const [events, claims] = await Promise.all([
      this._all(CHAT_EVENTS_NAMESPACE, chatId),
      this._all(CHAT_EVENT_CLAIMS_NAMESPACE, chatId)
    ]);
    const out = [];
    for (const key of [...events.keys()].sort(compareCodeUnits)) {
      if (eventIdOfKey(chatId, key) === null) continue;
      const event = this._verifiedEvent(events.get(key));
      if (!event) continue;
      if (type && event.type !== type) continue;
      const claimDoc = claims.get(key) || null;
      const claim = claimDoc ? this._verifiedClaim(claimDoc) : null;
      const entryState = claimDoc && !claim ? 'cancelled' : stateOf(claim);
      if (state && entryState !== state) continue;
      out.push({ event, claim, state: entryState });
    }
    return out;
  }

  /**
   * The pending events of one owner across all their chats, oldest first: the
   * events without a claim. For the per-user limit of follow-ups.
   *
   * @param {string} ownerId
   * @param {Object} [options]
   * @param {string} [options.type] - Only events of this type
   * @returns {Promise<Object[]>} The events, verified
   */
  async pendingOfOwner(ownerId, { type } = {}) {
    if (typeof ownerId !== 'string' || !ownerId) return [];
    const listAll = async ns => {
      const keys = new Map();
      let cursor = null;
      do {
        const page = await this.documents.list(ns, {
          ownerId,
          limit: 1000,
          includeData: ns === CHAT_EVENTS_NAMESPACE,
          ...(cursor ? { cursor } : {})
        });
        for (const doc of page.items) keys.set(doc.key, doc);
        cursor = page.nextCursor;
      } while (cursor);
      return keys;
    };
    const [events, claims] = await Promise.all([
      listAll(CHAT_EVENTS_NAMESPACE),
      listAll(CHAT_EVENT_CLAIMS_NAMESPACE)
    ]);
    const out = [];
    for (const key of [...events.keys()].sort(compareCodeUnits)) {
      if (claims.has(key)) continue;
      const event = this._verifiedEvent(events.get(key));
      if (!event || (type && event.type !== type)) continue;
      out.push(event);
    }
    return out;
  }

  /**
   * A page of the events of a chat (`{ items, nextCursor }`), oldest first.
   * The cursor is the key of the last item returned.
   *
   * @param {string} chatId
   * @param {Object} [options]
   * @param {string} [options.state]
   * @param {number} [options.limit=50]
   * @param {string} [options.cursor]
   * @returns {Promise<{items: Array<{event: Object, claim: Object|null, state: string}>,
   *   nextCursor: string|null}>}
   */
  async page(chatId, { state, limit = 50, cursor } = {}) {
    const size = Math.min(Math.max(Number(limit) || 50, 1), MAX_PAGE);
    const all = await this.entries(chatId, { state });
    const after = typeof cursor === 'string' && cursor ? cursor : null;
    const rest = after ? all.filter(entry => entry.event.key > after) : all;
    const items = rest.slice(0, size);
    const nextCursor = rest.length > size ? items.at(-1).event.key : null;
    return { items, nextCursor };
  }

  /**
   * One event of a chat, by id, with its claim and state; null when it is unknown.
   *
   * @param {string} chatId
   * @param {string} eventId
   * @returns {Promise<{event: Object, claim: Object|null, state: string}|null>}
   */
  async find(chatId, eventId) {
    if (typeof eventId !== 'string' || !eventId) return null;
    const found = (await this.entries(chatId)).find(entry => entry.event.id === eventId);
    return found || null;
  }

  /**
   * Decide what becomes of an event: create its claim, create-only.
   *
   * The loser of a race reads the winner. After its create the claimer reads
   * the event again: a claim whose event was deleted meanwhile is void.
   *
   * @param {Object} event - The event as stored ({@link entries}, {@link create})
   * @param {Object} decision
   * @param {string} decision.outcome - one of {@link EVENT_OUTCOMES}
   * @param {string|null} [decision.runId] - The run that consumes it (apply, fire)
   * @param {string|null} [decision.by] - Who decided (an actor id, or a component)
   * @param {string|null} [decision.reason] - Why, as a code (a cancel the server decided)
   * @returns {Promise<{won: boolean, claim: Object|null, void?: boolean}>} `claim`: the
   *   claim that holds, this one or the winner's (null when it cannot be read)
   */
  async claim(event, { outcome, runId = null, by = null, reason = null }) {
    if (!EVENT_OUTCOMES.includes(outcome)) throw new EventQueueError(`Unknown outcome: ${outcome}`);
    const { key, chatId, id } = event || {};
    if (typeof key !== 'string' || eventIdOfKey(chatId, key) !== id) {
      throw new EventQueueError('A claim needs a stored event');
    }
    const record = {
      v: EVENT_RECORD_VERSION,
      key,
      eventId: id,
      chatId,
      outcome,
      ...(typeof runId === 'string' && runId ? { runId } : {}),
      by: typeof by === 'string' && by ? by : null,
      ...(typeof reason === 'string' && REASON_CODE.test(reason) ? { reason } : {}),
      at: new Date(this._now()).toISOString()
    };
    await this._stall('eventClaim.beforeCreate', { key, outcome, runId });
    const sealed = this.seal.seal('claim', record);
    try {
      await this.documents.put(CHAT_EVENT_CLAIMS_NAMESPACE, key, sealed, {
        ownerId: event.ownerId ?? null,
        etag: null
      });
    } catch (error) {
      if (!(error instanceof EtagMismatchError)) throw error;
      const winner = this._verifiedClaim(
        await this.documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, key)
      );
      recordChatEvent(event.type, 'lost');
      return { won: false, claim: winner };
    }
    await this._stall('eventClaim.afterCreate', { key, outcome, runId });
    // Rule 2: the event is deleted before its claim; a claim made after that is void.
    if (!(await this.documents.get(CHAT_EVENTS_NAMESPACE, key))) {
      await this.documents.delete(CHAT_EVENT_CLAIMS_NAMESPACE, key).catch(() => {});
      return { won: false, claim: null, void: true };
    }
    recordChatEvent(event.type, outcome);
    return { won: true, claim: sealed };
  }

  /**
   * Mark a claimed event as consumed: a plain write that only adds `done` to
   * the claim. A lost or repeated write is harmless: the mark is never taken
   * away, and a holder that finds a claim of its run without it looks in the
   * run's ledger before it applies the event again.
   *
   * @param {Object} claim - The claim as {@link claim} returned it
   * @param {Object} [options]
   * @param {string} [options.runId] - The run that consumed the event (`doneRunId`)
   * @param {{state: 'cancelled', code: string}} [options.endedAs] - A fire that could not
   *   start: the event ends cancelled with this reason
   * @returns {Promise<void>}
   */
  async markDone(claim, { runId = null, endedAs = null } = {}) {
    if (!claim?.key || claim.done) return;
    const doc = await this.documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, claim.key);
    const stored = this._verifiedClaim(doc);
    if (!stored || stored.done) return;
    const ended =
      endedAs?.state === 'cancelled' && REASON_CODE.test(String(endedAs.code))
        ? { endedAs: { state: 'cancelled', code: endedAs.code } }
        : {};
    await this.documents.put(
      CHAT_EVENT_CLAIMS_NAMESPACE,
      claim.key,
      {
        ...stored,
        done: new Date(this._now()).toISOString(),
        ...(typeof runId === 'string' && runId ? { doneRunId: runId } : {}),
        ...ended
      },
      { ownerId: doc.ownerId ?? null }
    );
  }

  /**
   * Record on a `fire` claim that its run never ran (its job's claim refused
   * it): the event ends cancelled with the reason, also when `done` was set
   * already for the admitted run. A plain write that only adds the mark.
   *
   * @param {Object} claim
   * @param {string} code - The reason
   * @returns {Promise<boolean>} whether this call wrote the mark
   */
  async markEndedAs(claim, code) {
    if (!claim?.key || !REASON_CODE.test(String(code))) return false;
    const doc = await this.documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, claim.key);
    const stored = this._verifiedClaim(doc);
    if (!stored || stored.outcome !== 'fire' || stored.endedAs) return false;
    await this.documents.put(
      CHAT_EVENT_CLAIMS_NAMESPACE,
      claim.key,
      {
        ...stored,
        done: stored.done || new Date(this._now()).toISOString(),
        endedAs: { state: 'cancelled', code }
      },
      { ownerId: doc.ownerId ?? null }
    );
    return true;
  }

  /**
   * The claim of an event as stored now, verified; null when it has none (or
   * it does not verify).
   *
   * @param {Object} event - The event as stored
   * @returns {Promise<Object|null>}
   */
  async readClaim(event) {
    if (typeof event?.key !== 'string') return null;
    return this._verifiedClaim(await this.documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, event.key));
  }

  /**
   * Create a mark beside the claim of an event, create-only: the first writer
   * decides, and the loser reads the winner. Sealed like a claim.
   *
   * @param {Object} event - The event as stored
   * @param {string} name - The mark's name (lower-case letters and digits)
   * @param {Object} fields - What it records (ids and codes only)
   * @returns {Promise<{won: boolean, mark: Object|null}>}
   */
  async mark(event, name, fields = {}) {
    const key = this._markKeyOf(event, name);
    const record = {
      ...fields,
      v: EVENT_RECORD_VERSION,
      key,
      eventId: event.id,
      chatId: event.chatId,
      at: new Date(this._now()).toISOString()
    };
    const sealed = this.seal.seal('claim', record);
    try {
      await this.documents.put(CHAT_EVENT_CLAIMS_NAMESPACE, key, sealed, {
        ownerId: event.ownerId ?? null,
        etag: null
      });
    } catch (error) {
      if (!(error instanceof EtagMismatchError)) throw error;
      return { won: false, mark: await this.readMark(event, name) };
    }
    return { won: true, mark: sealed };
  }

  /**
   * A mark beside the claim of an event, verified; null when there is none.
   *
   * @param {Object} event
   * @param {string} name
   * @returns {Promise<Object|null>}
   */
  async readMark(event, name) {
    const key = this._markKeyOf(event, name);
    return this._verifiedClaim(await this.documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, key));
  }

  _markKeyOf(event, name) {
    const { key, chatId, id } = event || {};
    if (typeof key !== 'string' || eventIdOfKey(chatId, key) !== id) {
      throw new EventQueueError('A mark needs a stored event');
    }
    if (!MARK_NAME.test(String(name))) throw new EventQueueError('A mark needs a plain name');
    const full = markKey(key, name);
    if (!isValidId(full)) throw new EventQueueError('The mark key is not a valid key');
    return full;
  }

  /**
   * Every event of one type in the installation, each with its claim and
   * state, oldest first by key within a chat. For the source that fires
   * follow-ups when they are due.
   *
   * @param {Object} [options]
   * @param {string} [options.type] - Only events of this type
   * @returns {Promise<Array<{event: Object, claim: Object|null, state: string}>>}
   */
  async scan({ type } = {}) {
    const listAll = async (ns, includeData) => {
      const out = new Map();
      let cursor = null;
      do {
        const page = await this.documents.list(ns, {
          limit: 1000,
          includeData,
          ...(cursor ? { cursor } : {})
        });
        for (const doc of page.items) out.set(doc.key, doc);
        cursor = page.nextCursor;
      } while (cursor);
      return out;
    };
    const [events, claims] = await Promise.all([
      listAll(CHAT_EVENTS_NAMESPACE, true),
      listAll(CHAT_EVENT_CLAIMS_NAMESPACE, true)
    ]);
    const out = [];
    for (const key of [...events.keys()].sort(compareCodeUnits)) {
      const doc = events.get(key);
      if (type && doc?.data?.type !== type) continue;
      const event = this._verifiedEvent(doc);
      if (!event || eventIdOfKey(event.chatId, key) === null) continue;
      const claimDoc = claims.get(key) || null;
      const claim = claimDoc ? this._verifiedClaim(claimDoc) : null;
      out.push({ event, claim, state: claimDoc && !claim ? 'cancelled' : stateOf(claim) });
    }
    return out;
  }

  /**
   * Cancel every pending event of a chat (chat retention, before it deletes
   * the chat): each one gets the claim `cancel`.
   *
   * @param {string} chatId
   * @param {Object} [options]
   * @param {string} [options.by] - Who cancels
   * @returns {Promise<number>} How many this call cancelled
   */
  async cancelPending(chatId, { by = null } = {}) {
    let cancelled = 0;
    for (const { event } of await this.entries(chatId, { state: 'pending' })) {
      const result = await this.claim(event, { outcome: 'cancel', by });
      if (result.won) cancelled += 1;
    }
    return cancelled;
  }

  /**
   * Delete every event of a chat and then their claims (rule 2).
   *
   * @param {string} chatId
   * @returns {Promise<{events: number, claims: number}>}
   */
  async deleteChat(chatId) {
    if (!isQueueableChatId(chatId)) return { events: 0, claims: 0 };
    let events = 0;
    for (const key of (await this._all(CHAT_EVENTS_NAMESPACE, chatId)).keys()) {
      if (await this.documents.delete(CHAT_EVENTS_NAMESPACE, key)) events += 1;
    }
    let claims = 0;
    for (const key of (await this._all(CHAT_EVENT_CLAIMS_NAMESPACE, chatId)).keys()) {
      if (await this.documents.delete(CHAT_EVENT_CLAIMS_NAMESPACE, key)) claims += 1;
    }
    return { events, claims };
  }
}

/** The process-wide queue. */
let defaultQueue = null;
export function getEventQueue() {
  defaultQueue ??= new EventQueue();
  return defaultQueue;
}

/** Test seam: replace the process-wide queue (null restores the default). */
export function setEventQueueForTests(queue) {
  defaultQueue = queue;
}

export default getEventQueue;
