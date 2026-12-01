// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The two choices a run's owner has when the run ended at a call whose
 * outcome is unknown (#3777, `services/run/needsAttention.js`):
 *
 * - {@link runAgain}: a new run in the same chat continues the transcript of
 *   the run that stopped, with that call again under a new call id. The call
 *   passes the approval like any other call (an approval the run that stopped
 *   used up is not used again), and the journal of the new run names both
 *   calls (`run/rerun`), which its evidence record lists (`reruns`).
 * - {@link leaveAsIs}: nothing is repeated.
 *
 * Either choice is recorded on the run's summary (`attention.resolution`) and
 * made once. The record is changed under the summary's lock before the new
 * run starts, so two clicks (two tabs) start one run; the chat's run claim
 * (one run per chat) holds the second off as well. A start that is refused
 * takes the choice back, and so does a new run that refuses before anything
 * ran (what it continues changed, or the app no longer offers the call's
 * tool: `RUN_AGAIN_NOT_AVAILABLE`). `rerun` therefore records that a new run
 * started with the call in it; whether the call then ran, failed or paused
 * for an approval is that run's own story (its answer and its journal).
 *
 * A third resolution, `continued`, is not chosen here: the owner wrote a
 * message instead, and the model was told that the outcome is unknown
 * (`services/chat/chatTurnStart.js`, `afterAttention`).
 *
 * The callers decide who may choose: the run's owner (`authorizeRun`, intent
 * `rerun`); an admin may not.
 *
 * @module services/run/runAgain
 */
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import runLog from '../loop/RunLog.js';
import { getRunSummaryRepository } from '../runtime/RunSummaryRepository.js';
import { chatFileLookup, planRunAgain } from './jobs/resume.js';
import { ATTENTION_RESOLUTIONS, unknownOutcomeNeedOf } from './needsAttention.js';

const COMPONENT = 'RunAgain';

/** The code of a choice that cannot be made (nothing is pending, or it was made). */
export const RUN_AGAIN_NOT_AVAILABLE = 'RUN_AGAIN_NOT_AVAILABLE';

function notAvailable(message, details) {
  return new ServiceError(RUN_AGAIN_NOT_AVAILABLE, message, details ? { details } : {});
}

/** The summary of a run that waits for its owner's choice about `callId`, or a refusal. */
async function pendingAttention(runId, callId, summaries) {
  const summary = await summaries.get(runId);
  const attention = summary?.attention ?? null;
  const need =
    callId === undefined ? attention?.needs?.[0] : unknownOutcomeNeedOf(attention, callId);
  if (!summary || !need) {
    throw notAvailable('This run has no action whose outcome is unknown under this id');
  }
  if (attention.resolution) {
    throw notAvailable('What to do about this run was decided already', {
      resolution: attention.resolution
    });
  }
  return { summary, attention, need };
}

/** Record a choice, once: false when somebody chose first. */
async function decide(runId, summaries, resolution) {
  const result = await summaries.changeAttention(runId, attention =>
    !attention || attention.resolution
      ? undefined
      : { ...attention, resolution, resolvedAt: new Date().toISOString() }
  );
  return Boolean(result?.changed);
}

/** Take a choice back (a start that was refused). */
async function undecide(runId, summaries) {
  try {
    await summaries.changeAttention(runId, attention => {
      if (!attention?.resolution) return undefined;
      const {
        resolution: _resolution,
        resolvedAt: _resolvedAt,
        rerunRunId: _rerunRunId,
        ...rest
      } = attention;
      return rest;
    });
  } catch (error) {
    logger.warn('A choice about a run could not be taken back', {
      component: COMPONENT,
      runId,
      error: error.message
    });
  }
}

/**
 * Leave a call whose outcome is unknown as it is: nothing is repeated, and
 * the run no longer waits for its owner.
 *
 * @param {Object} params
 * @param {string} params.runId
 * @param {Object} [params.summaries] - `RunSummaryRepository` (tests)
 * @returns {Promise<void>}
 * @throws {ServiceError} `RUN_AGAIN_NOT_AVAILABLE` (409)
 */
export async function leaveAsIs({ runId, summaries = getRunSummaryRepository() }) {
  await pendingAttention(runId, undefined, summaries);
  if (!(await decide(runId, summaries, ATTENTION_RESOLUTIONS.LEFT))) {
    throw notAvailable('What to do about this run was decided already');
  }
  logger.info('A call whose outcome is unknown was left as it is', {
    component: COMPONENT,
    runId
  });
}

/**
 * Run a call whose outcome is unknown again, in a new run of the same chat.
 *
 * @param {Object} params
 * @param {string} params.runId - The run that stopped
 * @param {string} params.callId - The call it stopped at
 * @param {Object} params.user - The run's owner (req.user)
 * @param {(request: Object, ctx: Object) => Promise<Object>} params.startTurn - `startChatTurn`
 * @param {Object} params.turnContext - What `startChatTurn` is given beside the user
 * @param {Object} params.request - What the turn request takes from the HTTP request
 *   (`principalRef`, `language`, `client`)
 * @param {Object} [params.summaries] - `RunSummaryRepository` (tests)
 * @param {Object} [params.ledger] - `RunLog` (tests)
 * @param {Object} [params.chats] - `{ getChat }` (tests)
 * @returns {Promise<{runId: string, chatId: string, done: Promise<Object>|null}>}
 * @throws {ServiceError} `RUN_AGAIN_NOT_AVAILABLE` (409), or the refusal of the turn
 */
export async function runAgain({
  runId,
  callId,
  user,
  startTurn,
  turnContext,
  request,
  summaries = getRunSummaryRepository(),
  ledger = runLog,
  chats = null
}) {
  const { summary } = await pendingAttention(runId, callId, summaries);
  const chatId = typeof summary.refs?.chatId === 'string' ? summary.refs.chatId : null;
  const appId = typeof summary.refs?.appId === 'string' ? summary.refs.appId : null;
  if (!chatId || !appId) throw notAvailable('This run has no chat to run it again in');
  const repository = chats ?? (await import('../chat/ChatRepository.js')).getChatRepository();
  const chat = await repository.getChat(chatId);
  if (!chat) throw notAvailable('The chat of this run is gone');
  // The files of a scheduled run's chat are the task's too.
  const fileScopes =
    typeof chat.origin?.taskId === 'string' ? [{ type: 'task', id: chat.origin.taskId }] : [];
  // What the new run continues must still be there and unchanged: checked here,
  // so a refusal is the answer to this request, and once more by the run.
  const plan = await planRunAgain({
    events: await ledger.readEvents(runId),
    files: chatFileLookup({ scopes: [{ type: 'chat', id: chatId }, ...fileScopes] }),
    // The tools of the new run are known only to the run: it checks that the
    // call names one of them (`ChatHost._planRunAgain`), and refuses otherwise.
    readSpill: ref => ledger.readSpill(runId, ref),
    callId,
    newCallId: 'check'
  });
  if (plan.kind !== 'continue') {
    throw notAvailable('What this run did so far cannot be read back unchanged', {
      reason: plan.code
    });
  }
  if (!(await decide(runId, summaries, ATTENTION_RESOLUTIONS.RERUN))) {
    throw notAvailable('What to do about this run was decided already');
  }
  let started;
  try {
    started = await startTurn(
      {
        chatId,
        appId,
        principalRef: request.principalRef,
        messageId: null,
        // No message of the person: the turn continues the transcript of the run.
        message: { content: '' },
        clientHistory: 0,
        runAgain: { runId, callId: String(callId), fileScopes },
        language: request.language,
        clientTimezone: request.clientTimezone ?? null,
        // The person is at the screen: an approval the call needs is asked in the chat.
        toolApprovalCapable: true,
        origin: 'person',
        ...(request.client ? { client: request.client } : {})
      },
      { ...turnContext, user, settleClarifications: async () => null }
    );
  } catch (error) {
    await undecide(runId, summaries);
    throw error;
  }
  if (started.refusal || started.answer || !started.runId) {
    await undecide(runId, summaries);
    if (started.refusal) {
      throw new ServiceError(started.refusal.code || 'CONFLICT', started.refusal.message, {
        status: started.refusal.status,
        ...(started.refusal.details ? { details: started.refusal.details } : {})
      });
    }
    throw notAvailable('The run could not be started');
  }
  await summaries
    .changeAttention(runId, attention =>
      attention ? { ...attention, rerunRunId: started.runId } : undefined
    )
    .catch(error =>
      logger.warn('The new run of a call run again was not noted on the run', {
        component: COMPONENT,
        runId,
        error: error.message
      })
    );
  logger.info('A call whose outcome was unknown is run again', {
    component: COMPONENT,
    runId,
    newRunId: started.runId
  });
  // Refused by the new run before anything ran (what it continues changed in
  // the meantime): the choice is taken back, and the card offers it again.
  const done = started.done
    ? started.done.then(async outcome => {
        if (outcome?.status === 'refused' && outcome.refusal?.code === RUN_AGAIN_NOT_AVAILABLE) {
          await undecide(runId, summaries);
        }
        return outcome;
      })
    : null;
  return { runId: started.runId, chatId, done };
}
