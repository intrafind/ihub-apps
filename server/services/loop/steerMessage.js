// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Send a person's message into a running answer: the one path of a steer,
 * whichever route took it.
 *
 * - `POST /api/runs/{runId}/human-events { kind: 'steer' }` names the run.
 * - `POST /api/chats/{chatId}/messages { onBusy: 'steer' | 'queue' }` names
 *   the chat; a chat that has a run hands the message to that run
 *   (`queue` is the mode `afterwards`: sent as the next message once the
 *   answer ended).
 *
 * Both check the same things in the same order, mint the message's id here,
 * record the `human/event` on the run's ledger, store the message as an event
 * of a stored chat (`steerQueue.js`: it survives a restart) and route it to
 * the loop that owns the run (`steering.steerRun`). A message no loop took is
 * claimed `drop`.
 *
 * @module services/loop/steerMessage
 */
import { ServiceError } from '../../utils/ServiceError.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { personEnvelope } from '../run/events/envelope.js';
import runLog from './RunLog.js';
import interactionService from './InteractionService.js';
import { resolveActorId } from './runIdentity.js';
import { newSteerId, steerRun } from './steering.js';
import { claimSteerEvent, recordSteerEvent } from './steerQueue.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import logger from '../../utils/logger.js';

/**
 * The stored chat a message is sent into, or null (no chat, or one that is not stored).
 *
 * @param {string|null} chatId
 * @returns {Promise<Object|null>}
 */
async function storedChatOf(chatId) {
  if (!chatId) return null;
  try {
    return await getChatRepository().getChat(chatId);
  } catch {
    return null;
  }
}

/**
 * The 404 of a finished run whose journal was deleted after its grace period.
 *
 * @returns {ServiceError}
 */
export function journalNotKept() {
  return new ServiceError(
    'JOURNAL_NOT_KEPT',
    'The events of this run are no longer kept; read its evidence record instead'
  );
}

/**
 * Refuse a message while the run waits for an approval. A message is never the
 * answer to an approval: nothing is queued and nothing is written, the approval
 * stays pending and is answered where it is shown. A caller that counts the
 * message (the messages route) asks this first, so a refused message is not
 * counted.
 *
 * @param {string} runId
 * @param {Object} [deps] - Test seams
 * @returns {Promise<void>}
 * @throws {ServiceError} `RUN_NOT_ACTIVE` while the run waits for an approval
 */
export async function assertNoPendingApproval(runId, { interactions = interactionService } = {}) {
  if ((await interactions.listPending({ runId, kind: 'approval' })).length > 0) {
    throw new ServiceError(
      'RUN_NOT_ACTIVE',
      'This run waits for an approval; answer the approval before sending a message'
    );
  }
}

/**
 * Send a message into a running answer.
 *
 * The caller has checked that `user` may steer the run (`authorizeRun` with
 * the intent `steer`) and hands the result in as `auth`.
 *
 * @param {string} runId
 * @param {Object} params
 * @param {{meta: Object}} params.auth - The run access the caller was given
 * @param {Object} params.user - `req.user`
 * @param {string} params.message - What the person wrote
 * @param {string} [params.messageId] - The client's id of the message
 * @param {'steer'|'afterwards'} [params.mode='steer']
 * @param {boolean} [params.recordUnrouted=true] - Record the message on the run's
 *   ledger also when no running answer takes it (the human-events route: recorded
 *   either way). False routes it first and records it only when an answer took it
 *   (the messages route, which answers `CHAT_BUSY` for a message nothing took)
 * @param {Object} [deps] - Test seams
 * @returns {Promise<{runId: string, seq: number|null, id: string|null, effect: string|null,
 *   chatId: string|null}>} `id` and `effect` only when a running answer took the message
 * @throws {ServiceError} `RUN_NOT_ACTIVE` while the run waits for an approval;
 *   `BAD_REQUEST` for `afterwards` to a run that is not a chat answer;
 *   `JOURNAL_NOT_KEPT` when the run finished and its journal is gone
 */
export async function sendSteer(
  runId,
  { auth, user, message, messageId, mode = 'steer', recordUnrouted = true },
  {
    log = runLog,
    interactions = interactionService,
    route = steerRun,
    chatOf = storedChatOf,
    store = { record: recordSteerEvent, claim: claimSteerEvent }
  } = {}
) {
  await assertNoPendingApproval(runId, { interactions });
  const chatId = auth.meta?.refs?.chatId || log.getRunMeta(runId)?.refs?.chatId || null;
  // Only a chat turn has a next turn to send a message with afterwards; a
  // workflow, an agent or an API run would hold it until it expired unseen.
  if (mode === 'afterwards' && !(chatId && (auth.meta?.kind || 'chat') === 'chat')) {
    throw new ServiceError(
      'BAD_REQUEST',
      "Only a chat answer takes a message to send afterwards; send it with mode 'steer'"
    );
  }
  // The message gets its id here, before it is relayed to the worker that
  // runs the answer: the caller removes it by this id.
  const steer = { id: newSteerId(), mode };
  // The sender as the run's ledger names it; a removal is checked against it.
  const by = await resolveActorId(user, {
    mode: auth.meta?.identityMode || log.identityMode()
  });
  const at = new Date().toISOString();
  // The run may live on another worker: continue its persisted sequence.
  const record = async () => {
    const event = await log.appendRecovered(
      runId,
      RUN_LOG_EVENTS.HUMAN_EVENT,
      {
        kind: 'steer',
        message,
        ...(messageId !== undefined ? { messageId } : {}),
        steerId: steer.id,
        mode: steer.mode,
        by,
        at
      },
      { kind: auth.meta?.kind || 'chat' }
    );
    // Not written because the run finished and its journal is gone.
    if (!event && (await log.isJournalDeleted(runId))) throw journalNotKept();
    return event;
  };
  // A person's event: its origin is set here, whatever the request held.
  const envelope = personEnvelope({
    type: 'steer',
    chatId,
    by: typeof by === 'string' ? by : null,
    text: message,
    createdAt: at
  });
  // It reaches the running loop at its next step boundary (queued on the
  // worker that owns the run, asked there in a cluster); without an active
  // loop it is recorded only, and there is no id.
  // Stored before it is routed: a loop that finds it in the store before the
  // relay brings it reads the same message, once.
  const stored = await store.record({
    chat: (auth.meta?.kind || 'chat') === 'chat' ? await chatOf(chatId) : null,
    id: steer.id,
    mode,
    message,
    by: typeof by === 'string' ? by : null,
    runId
  });
  const send = () =>
    route(runId, {
      ...steer,
      message,
      by,
      at,
      chatId,
      origin: envelope.origin,
      ...(stored ? { durable: true } : {})
    });
  let event = null;
  let routed;
  try {
    if (recordUnrouted) {
      event = await record();
      routed = await send();
    } else {
      // Nothing on the ledger for a message no answer took: the caller is told
      // it was refused. The loop reads it at its next step boundary, after this.
      routed = await send();
      if (routed) event = await record();
    }
  } catch (error) {
    // The caller is told the message failed: the stored event must not be read
    // later (a retry would send it twice). A loop that claimed it already keeps
    // it: its `apply` came first, and this drop loses.
    if (stored) {
      await store
        .claim(chatId, steer.id, { outcome: 'drop', by: 'steering:failed' })
        .catch(dropError =>
          logger.warn('A message that failed was not dropped from the store', {
            component: 'steerMessage',
            runId,
            error: dropError.code || dropError.message
          })
        );
    }
    throw error;
  }
  if (stored && !routed) {
    await store
      .claim(chatId, steer.id, { outcome: 'drop', by: 'steering:not_taken' })
      .catch(error =>
        logger.warn('A message no answer took was not dropped from the store', {
          component: 'steerMessage',
          runId,
          error: error.code || error.message
        })
      );
  }
  return {
    runId,
    seq: event?.seq ?? null,
    id: routed ? steer.id : null,
    effect: routed ? `steer_${routed}` : null,
    chatId
  };
}
