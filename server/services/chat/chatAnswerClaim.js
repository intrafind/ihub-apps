// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The fence of the chat lock section that stores an answer, for a turn that
 * runs as a job (#3777).
 *
 * From the takeover on, two processes can come to store the answer of one
 * run: the holder that was taken over while it stood still, and the one that
 * continued it. Which answer the chat keeps is decided by a create, not by
 * the chat lock (an advisory lock a stalled writer can outlive):
 *
 * 1. The holder flushes the run's journal, so the answer is on disk with the
 *    holder's epoch.
 * 2. It passes `assertHolder` (`materializeAssistantTurn`). A holder that was
 *    taken over stops here and writes nothing.
 * 3. It creates the answer claim `<runId>__answer` create-only, naming the
 *    ledger record that is the answer (`JobStore.claimAnswer`, no text).
 *    Losing the create means the answer is decided; the loser reads the claim.
 * 4. The chat gets the content of the claimed record, under a message id
 *    derived from the run id, and only when the run has no answer stored yet.
 *
 * So every writer of a run's answer writes the same content: the creator, a
 * later holder that completes the materialisation after a restart or a
 * takeover, and a holder that resumes after its pause; a late write changes
 * nothing. A holder that continues a run whose journal already ended with an
 * answer has nothing to ask the model: it claims that record (or loses the
 * create to the old holder, which names the same record).
 *
 * Only a run's own final answer is claimed: a turn that paused (an approval,
 * a question) is not over, and code outside a job has no hold and is not
 * fenced.
 *
 * @module services/chat/chatAnswerClaim
 */
import logger from '../../utils/logger.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { currentHold, isLeaseLost } from '../run/jobs/fencing.js';
import { finalAnswerRecord } from '../run/jobs/resume.js';
import defaultRunLog from '../loop/RunLog.js';

const COMPONENT = 'chatAnswerClaim';

/** The id the answer of a run is stored under in its chat. */
export function answerMessageIdOf(runId) {
  return `${runId}-answer`;
}

/** The content of the ledger record an answer claim names, or null. */
async function claimedContent(runLog, runId, claim) {
  if (!Number.isInteger(claim?.recordSeq)) return null;
  const events = await runLog.readEvents(runId, { afterSeq: claim.recordSeq - 1 });
  const record = events.find(
    event =>
      event.seq === claim.recordSeq &&
      event.type === RUN_LOG_EVENTS.MESSAGE_ASSISTANT &&
      (Number.isInteger(event.epoch) ? event.epoch : null) === (claim.recordEpoch ?? null)
  );
  if (!record) return null;
  return {
    content: typeof record.data?.content === 'string' ? record.data.content : '',
    finishReason: record.data?.finishReason ?? null
  };
}

/** The answer the chat gets from a claimed record. */
function summaryOfRecord(record, summary) {
  return {
    status: 'completed',
    content: record.content,
    finishReason: record.finishReason || 'stop',
    ...(summary?.resumedAfterRestart ? { resumedAfterRestart: summary.resumedAfterRestart } : {})
  };
}

/**
 * Fence the storing of an answer (see the module description).
 *
 * @param {Object} params
 * @param {string} params.runId
 * @param {Object} params.summary - What the caller would store
 * @param {Object} [params.runLog] - The run ledger (`flushRun`, `readEvents`); default the shared one
 * @returns {Promise<{write: boolean, summary?: Object, claimed?: boolean, leaseLost?: boolean}>}
 *   `write: false` stores nothing (`leaseLost`: this process no longer holds
 *   the run); `claimed`: the answer is the claimed one, stored under its id
 *   and only when the run has none yet
 */
export async function fenceAnswer({ runId, summary, runLog: givenRunLog }) {
  const hold = currentHold();
  const runLog = givenRunLog || defaultRunLog;
  if (!hold || hold.ended) return { write: true, summary };
  const own = hold.runId === runId && summary?.status !== 'paused';
  const ledger = own && runLog && runLog.isEnabled?.() !== false && runLog.readEvents;
  let record = null;
  if (ledger) {
    try {
      // The answer is on disk, with this holder's epoch, before the check.
      await runLog.flushRun?.(runId);
      record = finalAnswerRecord(await runLog.readEvents(runId));
    } catch (error) {
      logger.warn('The journal of an answer could not be read before it is stored', {
        component: COMPONENT,
        runId,
        error: error.message
      });
    }
  }
  try {
    await hold.check('materializeAssistantTurn');
  } catch (error) {
    if (isLeaseLost(error)) return { write: false, leaseLost: true };
    throw error;
  }
  if (!own) return { write: true, summary };
  await hold.stall('answer.beforeClaim');
  let result;
  try {
    result = await hold.store.claimAnswer(runId, {
      epoch: hold.epoch,
      recordSeq: record?.seq ?? null,
      recordEpoch: record?.epoch ?? null,
      ownerId: hold.ownerId ?? null
    });
  } catch (error) {
    logger.warn('The answer of a run could not be claimed; it is stored as before', {
      component: COMPONENT,
      runId,
      error: error.code || error.message
    });
    return { write: true, summary };
  }
  await hold.stall('answer.beforeWrite', { won: result.won });
  const claim = result.claim;
  // This holder's own answer, claimed by this holder.
  if (result.won && (!record || record.epoch === hold.epoch)) {
    return { write: true, summary, claimed: true };
  }
  // A record the claim names: the old holder's, or one this holder found in
  // the journal it continued from. Its content is the answer.
  let named = null;
  if (claim && ledger) {
    try {
      named = await claimedContent(runLog, runId, claim);
    } catch (error) {
      logger.warn('The claimed answer of a run could not be read', {
        component: COMPONENT,
        runId,
        error: error.message
      });
    }
  }
  if (named) return { write: true, summary: summaryOfRecord(named, summary), claimed: true };
  // The claim names no record that can be read: its creator stores its own.
  if (!result.won) return { write: false };
  return { write: true, summary, claimed: true };
}
