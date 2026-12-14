// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The stored side of a message a person sends into a running chat answer
 * (#3197): each one is an event of the chat (`run/events/EventQueue.js`, type
 * `steer`), and what becomes of it is its claim, decided once.
 *
 * - **Sent.** The event is stored before the message is routed to the loop
 *   ({@link recordSteerEvent}); a message no loop took is claimed `drop`.
 * - **Read at a step.** The loop claims `apply` with its run before it reads
 *   the message, and adds `done` after the message is on the run's ledger.
 * - **Sent as the next turn.** The leftover of an answer claims `fire` with the
 *   next turn's run (`chat/chatSteering.js`).
 * - **Removed.** The removal claims `cancel`. Of a removal and a read exactly
 *   one wins; the loser reads the winner (409 `STEER_ALREADY_APPLIED` for a
 *   removal that came too late).
 * - **Dropped.** Expired, over the limit, or left when the answer stopped:
 *   claimed `drop`.
 *
 * The queue in memory (`loop/steering.js`) stays the live structure of the
 * worker that runs the answer. What it lost in a restart or a takeover comes
 * back from here ({@link storedSteersFor}): every message still pending, and a
 * message this run claimed whose read is not on its ledger.
 *
 * A message of a run without a stored chat (an API run, a temporary chat) is
 * held in memory only, as before.
 *
 * @module services/loop/steerQueue
 */
import logger from '../../utils/logger.js';
import { getEventQueue, isQueueableChatId } from '../run/events/EventQueue.js';

const COMPONENT = 'steerQueue';

/** The queue, or null when no store is there (a test without storage). */
function queueOf(queue) {
  const found = queue || getEventQueue();
  return found.available ? found : null;
}

/**
 * Store a message sent into a running answer, before it is routed to the loop.
 *
 * @param {Object} params
 * @param {Object|null} params.chat - The chat as stored; null or temporary stores nothing
 * @param {string} params.id - The message id
 * @param {'steer'|'afterwards'} params.mode
 * @param {string} params.message
 * @param {string|null} params.by - The sender's actor id
 * @param {string} params.runId - The run it is sent to
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 * @returns {Promise<Object|null>} The stored event, or null when it is held in memory only
 */
export async function recordSteerEvent({ chat, id, mode, message, by, runId }, { queue } = {}) {
  const store = queueOf(queue);
  if (!store || !chat || chat.temporary === true || !chat.ownerId) return null;
  if (!isQueueableChatId(chat.id)) return null;
  try {
    return await store.create({
      id,
      chatId: chat.id,
      ownerId: chat.ownerId,
      type: 'steer',
      origin: 'person',
      by,
      runId,
      payload: { text: message, mode: mode === 'afterwards' ? 'afterwards' : 'steer' }
    });
  } catch (error) {
    // Held in memory as before: only a restart can lose it.
    logger.warn('A message sent into a running answer was not stored', {
      component: COMPONENT,
      chatId: chat.id,
      runId,
      error: error.code || error.message
    });
    return null;
  }
}

/**
 * Decide what becomes of a stored message.
 *
 * @param {string} chatId
 * @param {string} id - The message id
 * @param {Object} decision
 * @param {'apply'|'fire'|'cancel'|'drop'} decision.outcome
 * @param {string|null} [decision.runId]
 * @param {string|null} [decision.by]
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 * @param {(event: Object) => boolean} [deps.accept] - Asked before the claim: a message it
 *   refuses is not claimed (`refused: true`)
 * @returns {Promise<{won: boolean, claim: Object|null, event: Object, refused?: boolean}|null>}
 *   null when no stored message has this id (one held in memory only)
 */
export async function claimSteerEvent(chatId, id, decision, { queue, accept } = {}) {
  const store = queueOf(queue);
  if (!store || !isQueueableChatId(chatId)) return null;
  const found = await store.find(chatId, id);
  if (!found || found.event.type !== 'steer') return null;
  if (accept && !accept(found.event)) {
    return { won: false, claim: null, event: found.event, refused: true };
  }
  if (found.claim) return { won: false, claim: found.claim, event: found.event };
  if (found.state === 'cancelled') return { won: false, claim: null, event: found.event };
  const result = await store.claim(found.event, decision);
  return { ...result, event: found.event };
}

/**
 * {@link claimSteerEvent}, for the paths that cannot wait on it (an expired or
 * dropped message): the outcome is logged when it cannot be written.
 *
 * @param {string} chatId
 * @param {string} id
 * @param {Object} decision
 */
export function claimSteerEventLater(chatId, id, decision) {
  claimSteerEvent(chatId, id, decision).catch(error =>
    logger.warn('What became of a stored message was not written', {
      component: COMPONENT,
      chatId,
      outcome: decision?.outcome,
      error: error.code || error.message
    })
  );
}

/**
 * Mark a message the loop read as consumed (`done` on its claim).
 *
 * @param {Object} claim
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 */
export async function markSteerDone(claim, { queue } = {}) {
  const store = queueOf(queue);
  if (!store || !claim) return;
  try {
    await store.markDone(claim);
  } catch (error) {
    // The claim names the run: a later holder looks in the ledger before it reads it again.
    logger.warn('A read message was not marked consumed', {
      component: COMPONENT,
      chatId: claim.chatId,
      error: error.code || error.message
    });
  }
}

/**
 * What a run finds stored for its chat when it reads its messages: every
 * message still pending, and every one this run claimed whose read is not on
 * its ledger (a holder that claimed it and ended before it read it).
 *
 * @param {string} chatId
 * @param {string} runId
 * @param {Object} params
 * @param {() => Promise<Set<string>>} params.readIds - The message ids on this run's ledger
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 * @returns {Promise<{pending: Object[], resumed: Object[]}>} each `{ event, claim }`
 */
export async function storedSteersFor(chatId, runId, { readIds }, { queue } = {}) {
  const store = queueOf(queue);
  if (!store || !isQueueableChatId(chatId)) return { pending: [], resumed: [] };
  const entries = await store.entries(chatId, { type: 'steer' });
  const pending = [];
  const resumed = [];
  let known = null;
  for (const entry of entries) {
    if (entry.state === 'pending') {
      pending.push(entry);
      continue;
    }
    const { claim } = entry;
    if (entry.state !== 'claimed' || claim?.outcome !== 'apply' || claim.runId !== runId) continue;
    known ??= await readIds();
    if (known.has(entry.event.id)) await markSteerDone(claim, { queue: store });
    else resumed.push(entry);
  }
  return { pending, resumed };
}

/**
 * The stored messages still waiting in a chat, oldest first.
 *
 * @param {string} chatId
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 * @returns {Promise<Object[]|null>} the events; null when nothing is stored for chats here
 */
export async function pendingSteerEvents(chatId, { queue } = {}) {
  const store = queueOf(queue);
  if (!store || !isQueueableChatId(chatId)) return null;
  return (await store.entries(chatId, { state: 'pending', type: 'steer' })).map(
    entry => entry.event
  );
}
