// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The follow-ups that have not run yet, for Admin → Runs (#3782): every
 * follow-up of the installation that waits for its time (`scheduled`) or is
 * being started (`starting`).
 *
 * A row holds metadata only: the ids, whose it is, when it is due, its
 * generation and whether it was scheduled in a run that read outside
 * content. Never the prompt: it is the chat's content, as a message is.
 *
 * @module services/followups/followUpAdmin
 */
import { getEventQueue } from '../run/events/EventQueue.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { FOLLOWUP_EVENT_TYPE } from './followUps.js';

/** The states of a follow-up that has not run yet, as the list names them. */
export const PENDING_FOLLOWUP_STATES = Object.freeze(['scheduled', 'starting']);

/** The list's name for the queue's state of an event that has not ended. */
const LIST_STATE = Object.freeze({ pending: 'scheduled', claimed: 'starting' });

function encodeCursor(position) {
  return Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return null;
  try {
    const { d, i } = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (typeof d === 'string' && typeof i === 'string') return { d, i };
  } catch {
    // falls through to the refusal
  }
  throw new ServiceError('INVALID_CURSOR', 'The cursor is not valid');
}

/** Order: due time, then id. */
function compareRows(a, b) {
  if (a.dueAt !== b.dueAt) return a.dueAt < b.dueAt ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * One row of the list.
 *
 * @param {{event: Object, state: string}} entry - From `EventQueue.scan`
 * @returns {Object}
 */
export function pendingFollowUpRowOf({ event, state }) {
  return {
    id: event.id,
    chatId: event.chatId,
    ownerId: event.ownerId ?? null,
    state: LIST_STATE[state],
    dueAt: event.dueAt ?? null,
    createdAt: event.createdAt ?? null,
    generation: Number.isInteger(event.generation) ? event.generation : 0,
    tainted: event.taint === true
  };
}

/**
 * A page of the follow-ups that have not run yet, the earliest due first.
 *
 * @param {Object} params
 * @param {string|null} [params.state] - One of {@link PENDING_FOLLOWUP_STATES}; both when absent
 * @param {string|null} [params.user] - Only this owner's
 * @param {number} params.limit
 * @param {string} [params.cursor]
 * @param {Object} [deps]
 * @param {Object} [deps.queue]
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 * @throws {ServiceError} `VALIDATION_FAILED` for an unknown state, `INVALID_CURSOR`
 */
export async function listPendingFollowUps(
  { state = null, user = null, limit, cursor },
  { queue = getEventQueue() } = {}
) {
  if (state !== null && !PENDING_FOLLOWUP_STATES.includes(state)) {
    throw new ServiceError(
      'VALIDATION_FAILED',
      `state: must be one of ${PENDING_FOLLOWUP_STATES.join(', ')}`,
      { details: [{ field: 'state', message: 'is not a state of a waiting follow-up' }] }
    );
  }
  const after = decodeCursor(cursor);
  const rows = (await queue.scan({ type: FOLLOWUP_EVENT_TYPE }))
    .filter(entry => entry.state in LIST_STATE)
    .filter(entry => !user || entry.event.ownerId === user)
    .map(pendingFollowUpRowOf)
    .filter(row => !state || row.state === state)
    .filter(row => typeof row.dueAt === 'string')
    .sort(compareRows)
    .filter(row => !after || compareRows(row, { dueAt: after.d, id: after.i }) > 0);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor({ d: last.dueAt, i: last.id }) : null
  };
}
