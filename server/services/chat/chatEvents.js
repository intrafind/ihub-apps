// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The events of a chat as its routes show them (`GET /api/chats/{chatId}/events`,
 * `DELETE /api/chats/{chatId}/events/{eventId}`), over the chat's event queue
 * (`run/events/EventQueue.js`).
 *
 * @module services/chat/chatEvents
 */
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { EVENT_STATES, getEventQueue } from '../run/events/EventQueue.js';
import { cancelSteer, pendingKindOf } from '../loop/steering.js';
import defaultRunLog from '../loop/RunLog.js';

const COMPONENT = 'chatEvents';

/** The run a fired follow-up started, when it started one. */
function followUpRunIdOf(claim) {
  if (claim?.outcome !== 'fire' || claim.endedAs) return null;
  return claim.doneRunId || null;
}

/** Why a follow-up was cancelled without a person's cancel: a code, or null. */
function followUpReasonOf(claim, state) {
  if (state !== 'cancelled' || !claim) return null;
  return claim.endedAs?.code || claim.reason || null;
}

/**
 * An event as the routes show it: what it is and where it stands. A message a
 * person sent shows its text and kind (`steer` or `send_after`); nothing
 * else an event carries is shown.
 *
 * @param {{event: Object, claim: Object|null, state: string}} entry
 * @param {Object} [options]
 * @param {boolean} [options.owner] - the reader owns the chat: a waiting follow-up offers `cancel`
 * @returns {Object}
 */
export function eventView({ event, claim = null, state }, { owner = false } = {}) {
  const steer = event.type === 'steer';
  const followUp = event.type === 'followup';
  const notice = event.type === 'notice';
  return {
    id: event.id,
    type: event.type,
    state,
    origin: event.origin,
    createdAt: event.createdAt,
    ...(event.runId ? { runId: event.runId } : {}),
    ...(event.dueAt ? { dueAt: event.dueAt } : {}),
    ...(steer
      ? {
          kind: pendingKindOf(event.payload?.mode === 'afterwards' ? 'afterwards' : 'steer'),
          text: typeof event.payload?.text === 'string' ? event.payload.text : ''
        }
      : {}),
    // A follow-up shows the prompt exactly as stored (written by iHub's model,
    // not by the person), what cancels it, the run it started, and why the
    // server cancelled it (a code; the client words it).
    ...(followUp
      ? {
          text: typeof event.payload?.text === 'string' ? event.payload.text : '',
          cancelOn: event.cancelOn ? [event.cancelOn] : [],
          ...(followUpRunIdOf(claim) ? { firedRunId: followUpRunIdOf(claim) } : {}),
          ...(followUpReasonOf(claim, state) ? { reason: followUpReasonOf(claim, state) } : {}),
          // What the reader may do with it: only the owner cancels, only while it waits.
          actions: owner === true && state === 'pending' ? ['cancel'] : []
        }
      : {}),
    // A notice (`notify_user`) shows its text; `consumed`/`cancelled` once seen.
    ...(notice ? { text: typeof event.payload?.text === 'string' ? event.payload.text : '' } : {})
  };
}

/**
 * A page of a chat's events, oldest first.
 *
 * @param {string} chatId
 * @param {Object} params
 * @param {string} [params.state] - one of `EVENT_STATES`
 * @param {number} params.limit
 * @param {string} [params.cursor]
 * @param {boolean} [params.owner] - the reader owns the chat
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 * @throws {ServiceError} `BAD_REQUEST` for an unknown state
 */
export async function eventsOfChat(
  chatId,
  { state, limit, cursor, owner = false },
  { queue } = {}
) {
  if (state !== undefined && !EVENT_STATES.includes(state)) {
    throw new ServiceError('BAD_REQUEST', `state must be one of: ${EVENT_STATES.join(', ')}`);
  }
  const store = queue || getEventQueue();
  if (!store.available) return { items: [], nextCursor: null };
  const page = await store.page(chatId, { state, limit, cursor });
  return {
    items: page.items.map(entry => eventView(entry, { owner })),
    nextCursor: page.nextCursor
  };
}

/**
 * Cancel a pending event of a chat. The caller checked that the user owns the
 * chat. A message a person sent is removed as `DELETE
 * /api/runs/{runId}/human-events/{id}` removes it: of the removal and the read
 * exactly one wins.
 *
 * @param {string} chatId
 * @param {string} eventId
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 * @param {Object} [deps.runLog]
 * @param {Function} [deps.cancel] - The removal of a message (`steering.cancelSteer`)
 * @returns {Promise<void>}
 * @throws {ServiceError} `NOT_FOUND` for an unknown event; `STEER_ALREADY_APPLIED` for a
 *   message the answer already read or sent; `FOLLOWUP_NOT_PENDING` for a follow-up that
 *   started; `CONFLICT` for another event that was handled
 */
export async function cancelChatEvent(
  chatId,
  eventId,
  { queue, runLog = defaultRunLog, cancel = cancelSteer } = {}
) {
  const store = queue || getEventQueue();
  const found = store.available ? await store.find(chatId, eventId) : null;
  if (!found) throw new ServiceError('NOT_FOUND', 'Event not found');
  const { event } = found;
  if (event.type === 'steer') {
    const result = await cancel(event.runId || '', eventId, { chatId });
    if (result === 'applied') {
      throw new ServiceError(
        'STEER_ALREADY_APPLIED',
        'iHub has already read or sent this message, so it can no longer be removed'
      );
    }
    if (result !== 'removed') throw new ServiceError('NOT_FOUND', 'Event not found');
    if (event.runId) await recordRemoval(runLog, event);
    return;
  }
  const result = found.claim
    ? { won: false, claim: found.claim }
    : await store.claim(event, {
        outcome: 'cancel',
        by: 'owner'
      });
  if (result.won || result.claim?.outcome === 'cancel') return;
  if (result.claim?.outcome === 'fire' && event.type === 'followup') {
    throw new ServiceError('FOLLOWUP_NOT_PENDING', 'The follow-up has already started');
  }
  if (result.claim?.outcome === 'apply' || result.claim?.outcome === 'fire') {
    throw new ServiceError('CONFLICT', 'This event was already handled');
  }
  throw new ServiceError('NOT_FOUND', 'Event not found');
}

/** The removal on the run's ledger, beside the event that sent the message. */
async function recordRemoval(runLog, event) {
  await runLog
    .appendRecovered(
      event.runId,
      RUN_LOG_EVENTS.HUMAN_EVENT,
      {
        kind: 'steer',
        steerId: event.id,
        removed: true,
        by: event.by,
        at: new Date().toISOString()
      },
      { kind: 'chat' }
    )
    .catch(error =>
      logger.warn('Removal of a queued message not recorded', {
        component: COMPONENT,
        runId: event.runId,
        error: error.message
      })
    );
}
