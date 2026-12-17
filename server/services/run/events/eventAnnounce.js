// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "A chat event was written" — announced to this process and every other
 * worker, so the scheduler source that looks after its type learns of it at
 * once, wherever it was written, instead of listing every stored event
 * again and again (#3781).
 *
 * The announcement is a hint, not the data: the source re-reads the event
 * from its queue. A lost announcement costs at most the scheduler's periodic
 * rebuild.
 *
 * @module services/run/events/eventAnnounce
 */
import { publish, subscribe } from '../../../clusterBus.js';

const CHANNEL = 'chat-events:written';

/** @type {Set<(written: {chatId: string, eventId: string, type: string}) => void>} */
const listeners = new Set();
let unsubscribeBus = null;

function valid(written) {
  return (
    typeof written?.chatId === 'string' &&
    written.chatId !== '' &&
    typeof written.eventId === 'string' &&
    written.eventId !== '' &&
    typeof written.type === 'string'
  );
}

function deliver(written) {
  for (const listener of listeners) {
    try {
      listener(written);
    } catch {
      // A listener's failure must not keep the others from hearing about it.
    }
  }
}

/**
 * Listen for written events, local and from other workers.
 *
 * @param {(written: {chatId: string, eventId: string, type: string}) => void} listener
 * @returns {() => void} Unsubscribe.
 */
export function onEventWritten(listener) {
  listeners.add(listener);
  if (!unsubscribeBus) {
    unsubscribeBus = subscribe(CHANNEL, payload => {
      if (valid(payload)) {
        deliver({ chatId: payload.chatId, eventId: payload.eventId, type: payload.type });
      }
    });
  }
  return () => listeners.delete(listener);
}

/**
 * Announce that an event was written. Carries ids and the type only.
 *
 * @param {{chatId: string, id: string, type: string}} event
 */
export function announceEventWritten(event) {
  const written = { chatId: event?.chatId, eventId: event?.id, type: event?.type };
  if (!valid(written)) return;
  deliver(written);
  publish(CHANNEL, written);
}

/** Test hook. */
export function resetEventAnnounceForTests() {
  listeners.clear();
  unsubscribeBus?.();
  unsubscribeBus = null;
}
