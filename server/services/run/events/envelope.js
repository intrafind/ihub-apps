// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The envelope of an event that wakes or feeds a run (#3785): a person's
 * message, a steer, and later a sub-agent's report, a follow-up, a webhook
 * call, a handoff or a scheduled wake.
 *
 * `origin` says who wrote what the event carries. It is server state: the
 * code that receives the event sets it (the route, the scheduler, the
 * delegation), never a request body and never a model. Today a steer is the
 * only event built as an envelope of origin `person` ({@link personEnvelope}):
 * the human-events route makes one to set the steer's origin, and
 * `loop/steering.js` makes one for each queued steer it renders. The chat
 * POST builds no envelope: it sets origin `person` on the turn's parameters
 * only (`turnRequestOf`), and the chat's own message is assembled by the chat
 * (`chat/chatTurnStart.js`), without `_origin`. Both routes' request schemas
 * drop any `origin`, `taint` or `unattended` a caller sends.
 * `server/tests/architecture/trustRules.test.js` holds where a person
 * envelope is made.
 *
 * What becomes of an envelope in the transcript is decided in one place
 * (`assemble/dataFrame.js`): only `person` becomes a `role: 'user'` message;
 * every other origin enters as data inside a frame.
 *
 * | Field | Meaning |
 * | --- | --- |
 * | `id` | minted here |
 * | `chatId` | the chat the event belongs to, or null |
 * | `type` | what the event is ({@link EVENT_TYPES}) |
 * | `origin` | who wrote it ({@link EVENT_ORIGINS}) |
 * | `by` | the actor id of whoever caused it (a person, a run), or null |
 * | `causedBy` | the id of the event or run that led to this one, or null |
 * | `generation` | 0 for a person's event; one more than its cause for any other origin |
 * | `payload` | what it carries: `text`, and `fields` the server sets (strings) |
 * | `taint` | whether it carries untrusted content; always true for a report, a handoff and a webhook call, never for a person's event |
 * | `createdAt` | ISO time |
 *
 * @module services/run/events/envelope
 */
import crypto from 'node:crypto';

/** Who can have written what an event carries. */
export const EVENT_ORIGINS = Object.freeze([
  'person',
  'child_report',
  'webhook',
  'schedule',
  'handoff',
  'followup'
]);

/** What an event can be. */
export const EVENT_TYPES = Object.freeze([
  'message',
  'steer',
  'followup',
  'delegate.report',
  // A goal run that reached a limit goes on in a new run (`agents/goalContinuation.js`).
  'goal.continue',
  'trigger',
  'handoff',
  'schedule'
]);

/**
 * The origins whose events always carry untrusted content: a model or an
 * outside caller wrote them. A run they wake starts tainted.
 */
export const TAINTED_ORIGINS = Object.freeze(['child_report', 'webhook', 'handoff']);

/** Codes of an envelope that could not be built. */
export const ENVELOPE_ERROR_CODES = Object.freeze({ INVALID: 'EVENT_ENVELOPE_INVALID' });

/** An envelope that could not be built: a programming error, never a request's. */
export class EnvelopeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EnvelopeError';
    this.code = ENVELOPE_ERROR_CODES.INVALID;
  }
}

/** The fields {@link createEnvelope} takes; any other is refused. */
const FIELDS = new Set([
  'type',
  'origin',
  'chatId',
  'by',
  'causedBy',
  'generation',
  'payload',
  'taint',
  'id',
  'createdAt'
]);

/** The envelopes this module built: only these pass {@link isEnvelope}. */
const built = new WeakSet();

const optionalId = (value, field) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 500) {
    throw new EnvelopeError(`${field} must be a string id`);
  }
  return value;
};

function payloadOf(payload) {
  if (payload === null || payload === undefined) return Object.freeze({});
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new EnvelopeError('payload must be an object');
  }
  const out = {};
  if (payload.text !== undefined) {
    if (typeof payload.text !== 'string') throw new EnvelopeError('payload.text must be a string');
    out.text = payload.text;
  }
  if (payload.fields !== undefined) {
    if (!payload.fields || typeof payload.fields !== 'object' || Array.isArray(payload.fields)) {
      throw new EnvelopeError('payload.fields must be an object');
    }
    const fields = {};
    for (const [key, value] of Object.entries(payload.fields)) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(key)) {
        throw new EnvelopeError(`payload.fields has an invalid name: ${key}`);
      }
      if (value === null || value === undefined) continue;
      fields[key] = String(value);
    }
    out.fields = Object.freeze(fields);
  }
  for (const key of Object.keys(payload)) {
    if (key !== 'text' && key !== 'fields' && payload[key] !== undefined) {
      out[key] = payload[key];
    }
  }
  return Object.freeze(out);
}

/**
 * The generation of an event: 0 for a person's, one more than its cause's
 * for any other origin (a report that wakes a parent that delegates again
 * counts up; `wakeLimits.js` caps it).
 *
 * @param {string} origin
 * @param {{generation?: number}|null} [cause]
 * @returns {number}
 */
export function nextGeneration(origin, cause = null) {
  if (origin === 'person') return 0;
  const previous =
    Number.isInteger(cause?.generation) && cause.generation >= 0 ? cause.generation : 0;
  return previous + 1;
}

/**
 * Build the envelope of an event. Server code only: every field is set by
 * the code that received the event, never copied from a request body.
 *
 * @param {Object} fields
 * @param {string} fields.type - one of {@link EVENT_TYPES}
 * @param {string} fields.origin - one of {@link EVENT_ORIGINS}
 * @param {string|null} [fields.chatId]
 * @param {string|null} [fields.by]
 * @param {string|null} [fields.causedBy]
 * @param {number} [fields.generation] - default: 0 for `person`, else 1
 * @param {{text?: string, fields?: Object}} [fields.payload]
 * @param {boolean} [fields.taint] - forced true for {@link TAINTED_ORIGINS}, false for `person`
 * @param {string} [fields.id]
 * @param {string} [fields.createdAt]
 * @returns {Readonly<Object>}
 * @throws {EnvelopeError}
 */
export function createEnvelope(fields = {}) {
  for (const key of Object.keys(fields)) {
    if (!FIELDS.has(key)) throw new EnvelopeError(`Unknown envelope field: ${key}`);
  }
  const { type, origin } = fields;
  if (!EVENT_ORIGINS.includes(origin)) throw new EnvelopeError(`Unknown event origin: ${origin}`);
  if (!EVENT_TYPES.includes(type)) throw new EnvelopeError(`Unknown event type: ${type}`);
  let generation = fields.generation ?? nextGeneration(origin);
  if (!Number.isInteger(generation) || generation < 0) {
    throw new EnvelopeError('generation must be a non-negative integer');
  }
  if (origin === 'person') generation = 0;
  else if (generation === 0) generation = 1;
  const taint =
    origin === 'person' ? false : TAINTED_ORIGINS.includes(origin) || fields.taint === true;
  const envelope = Object.freeze({
    id: optionalId(fields.id, 'id') || crypto.randomUUID(),
    chatId: optionalId(fields.chatId, 'chatId'),
    type,
    origin,
    by: optionalId(fields.by, 'by'),
    causedBy: optionalId(fields.causedBy, 'causedBy'),
    generation,
    payload: payloadOf(fields.payload),
    taint,
    createdAt:
      typeof fields.createdAt === 'string' && fields.createdAt
        ? fields.createdAt
        : new Date().toISOString()
  });
  built.add(envelope);
  return envelope;
}

/**
 * The envelope of what a person sent: a chat message or a steer. Made only by
 * the human-events route and by `loop/steering.js` (a steer); the chat POST
 * does not make one yet (see the module comment).
 *
 * @param {Object} fields
 * @param {string} fields.type - `message` or `steer`; anything else throws
 * @param {string|null} [fields.chatId]
 * @param {string|null} [fields.by]
 * @param {string} [fields.text]
 * @param {string} [fields.id]
 * @param {string} [fields.createdAt]
 * @returns {Readonly<Object>}
 */
export function personEnvelope({ type, chatId = null, by = null, text, id, createdAt } = {}) {
  if (type !== 'message' && type !== 'steer') {
    throw new EnvelopeError('A person sends a message or a steer');
  }
  return createEnvelope({
    type,
    origin: 'person',
    chatId,
    by,
    ...(id ? { id } : {}),
    ...(createdAt ? { createdAt } : {}),
    payload: text === undefined ? {} : { text }
  });
}

/**
 * Whether a value is an envelope {@link createEnvelope} built. A copy, or an
 * object of the same shape from a request or a store, is not one.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isEnvelope(value) {
  return Boolean(value && typeof value === 'object' && built.has(value));
}

export default createEnvelope;
