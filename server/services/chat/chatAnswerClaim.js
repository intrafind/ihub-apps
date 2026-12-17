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
 *    holder's epoch: the `run/end` of a completed run carries the answer as
 *    the chat stores it (`answer`: every step's text with its citation
 *    markers, the sources and the structured output; {@link answerRecordOf}),
 *    beside its basis and provenance (`ChatHost`).
 * 2. It passes `assertHolder` (`materializeAssistantTurn`). A holder that was
 *    taken over stops here and writes nothing. A check that cannot be read
 *    (`HolderUnknownError`) goes on to the claim, which alone decides; when
 *    the claim cannot be made either, nothing is written.
 * 3. It creates the answer claim `<runId>__answer` create-only, naming the
 *    ledger record that is the answer (`JobStore.claimAnswer`, no text).
 *    Losing the create means the answer is decided; the loser reads the claim.
 * 4. The chat gets the content of the claimed record, under a message id
 *    derived from the run id, and only when the run has no answer stored yet.
 *    A writer that did not produce the answer stores the text, sources,
 *    structured output, basis and provenance of the record; pictures the
 *    model generated, and the activity, are stored only by the holder that
 *    recorded them.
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
import { insertSupportMarkers } from '../../../shared/sources/index.js';
import { boundStoredSources } from './chatSources.js';
import { HOLDER_UNKNOWN, currentHold, isLeaseLost } from '../run/jobs/fencing.js';
import { answerOfRecord, finalAnswerRecord } from '../run/jobs/resume.js';
import defaultRunLog from '../loop/RunLog.js';

const COMPONENT = 'chatAnswerClaim';

/** The id the answer of a run is stored under in its chat. */
export function answerMessageIdOf(runId) {
  return `${runId}-answer`;
}

/**
 * The answer of the ledger record an answer claim names, or null: its
 * `run/end` with the answer the chat stores, or (a journal written before the
 * end carried it) its last model answer with the sources of its end.
 */
async function claimedAnswer(runLog, runId, claim) {
  if (!Number.isInteger(claim?.recordSeq)) return null;
  const events = await runLog.readEvents(runId, { afterSeq: claim.recordSeq - 1 });
  const epochOf = event => (Number.isInteger(event?.epoch) ? event.epoch : null);
  const at = events.findIndex(
    event => event.seq === claim.recordSeq && epochOf(event) === (claim.recordEpoch ?? null)
  );
  if (at === -1) return null;
  const record = events[at];
  const end = events
    .slice(at + 1)
    .find(event => event.type === RUN_LOG_EVENTS.RUN_END && epochOf(event) === epochOf(record));
  return answerOfRecord(record, end || null);
}

/**
 * What the `run/end` of a completed job run carries as its answer (`answer`),
 * from the turn's summary: the text as the chat stores it (the citation
 * markers of the sources' supports placed, as `chatMaterializer` places
 * them), the stored sources and the structured output. A writer that stores
 * the answer from this record stores the same message as the holder that
 * produced it.
 *
 * @param {Object} summary - The turn's summary (`ChatHost._finishTurn`)
 * A tainted turn's record says so (`tainted`): a writer that stores the
 * answer from it marks the chat as the holder would have (`run/chatTaint.js`).
 *
 * @returns {{content: string, sources?: Object, output?: *, tainted?: true}}
 */
export function answerRecordOf(summary) {
  const text = typeof summary?.content === 'string' ? summary.content : '';
  const sources = boundStoredSources(summary?.sources);
  const content =
    sources && Array.isArray(summary?.sources?.supports)
      ? insertSupportMarkers(text, summary.sources.supports)
      : text;
  const structured = summary?.structuredOutput;
  return {
    content,
    ...(sources ? { sources } : {}),
    ...(structured?.valid === true && structured.value !== undefined
      ? { output: structured.value }
      : {}),
    ...(summary?.tainted === true ? { tainted: true } : {})
  };
}

/**
 * The answer the chat gets from a claimed record (`answerOfRecord`): its
 * text, sources and provenance, as the holder that wrote it stored them.
 *
 * @param {Object} record - From `answerOfRecord` / `finalAnswerRecord`
 * @param {Object} [summary] - What the caller would store (its resume marker is kept)
 * @returns {Object}
 */
export function summaryOfAnswer(record, summary) {
  return {
    status: 'completed',
    content: record.content,
    finishReason: record.finishReason || 'stop',
    knowledgeSources: Array.isArray(record.knowledgeSources) ? record.knowledgeSources : [],
    ...(Array.isArray(record.answerBasis) ? { answerBasis: record.answerBasis } : {}),
    ...(record.provenance ? { provenance: record.provenance } : {}),
    ...(record.sources ? { sources: record.sources } : {}),
    ...(record.output === undefined
      ? {}
      : { structuredOutput: { valid: true, value: record.output } }),
    ...(record.tainted === true || summary?.tainted === true ? { tainted: true } : {}),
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
 * @returns {Promise<{write: boolean, summary?: Object, claimed?: boolean, leaseLost?: boolean,
 *   holderUnknown?: boolean}>}
 *   `write: false` stores nothing (`leaseLost`: this process no longer holds
 *   the run; `holderUnknown`: neither the hold nor the claim could be read);
 *   `claimed`: the answer is the claimed one, stored under its id and only
 *   when the run has none yet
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
  // Whether this process still holds the run could not be read: its own
  // answer goes on to the create-only claim, which alone decides which answer
  // the chat keeps (the case of a holder that stalled after its check).
  let holderUnknown = false;
  try {
    await hold.check('materializeAssistantTurn');
  } catch (error) {
    if (isLeaseLost(error)) return { write: false, leaseLost: true };
    if (error?.code !== HOLDER_UNKNOWN || !own) throw error;
    holderUnknown = true;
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
    // On an unknown hold nothing is written unclaimed: the holder that
    // continues the run (or its resume) stores the journaled answer.
    if (holderUnknown) {
      logger.warn(
        'The answer of a run was not stored: neither its hold nor its claim could be read',
        {
          component: COMPONENT,
          runId,
          error: error.code || error.message
        }
      );
      return { write: false, holderUnknown: true };
    }
    logger.warn('The answer of a run could not be claimed; it is stored as before', {
      component: COMPONENT,
      runId,
      error: error.code || error.message
    });
    return { write: true, summary };
  }
  await hold.stall('answer.beforeWrite', { won: result.won });
  const claim = result.claim;
  // This holder's own answer, claimed by this holder. When the journal holds
  // its completed answer and the caller would store something else (a crash
  // after the answer was journaled), the journaled answer is stored.
  if (result.won && (!record || record.epoch === hold.epoch)) {
    if (record && summary?.status !== 'completed') {
      return { write: true, summary: summaryOfAnswer(record, summary), claimed: true };
    }
    return { write: true, summary, claimed: true };
  }
  // A record the claim names: the old holder's, or one this holder found in
  // the journal it continued from. Its content is the answer.
  let named = null;
  if (claim && ledger) {
    try {
      named = await claimedAnswer(runLog, runId, claim);
    } catch (error) {
      logger.warn('The claimed answer of a run could not be read', {
        component: COMPONENT,
        runId,
        error: error.message
      });
    }
  }
  if (named) return { write: true, summary: summaryOfAnswer(named, summary), claimed: true };
  // The claim names no record that can be read: its creator stores its own.
  if (!result.won) return { write: false };
  return { write: true, summary, claimed: true };
}
