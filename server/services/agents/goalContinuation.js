// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Work until done, across runs (slice G "G2b"): a goal run that reaches a
 * limit of `runs.autonomous` (its time, tool rounds or tokens) with its goal
 * open goes on in a new run of the same chat, up to
 * `runs.autonomous.maxContinuations` times in a row.
 *
 * 1. The goal seam settles the run with its budget code and asks
 *    {@link continuationDecider} whether the goal goes on. When it does, the
 *    end of the run says so (`continues`), and no notice goes out.
 * 2. {@link scheduleGoalContinuation} writes a `goal.continue` event to the
 *    chat's queue, due at once: the handover note (the goal, what the run
 *    reached, what is still open, where to read what it found) as its text,
 *    the goal and the count as server-set fields, and the owner as recorded.
 * 3. {@link GoalContinuationSource} fires it like a follow-up
 *    (`followups/followUpFire.js`): it waits for the chat's run claim, so it
 *    starts only after the run that wrote it stored its answer.
 * 4. The woken turn (`followups/followUpTurn.js`) runs with the goal again,
 *    under the `autonomous` limits and with the goal checks; the note enters
 *    its transcript as data, never as the person's message. The run before's
 *    answer and its condensed results are in the chat, and
 *    `recall_tool_result` reads them.
 *
 * Nothing here pauses on a quota: a run that hits one fails as before.
 *
 * @module services/agents/goalContinuation
 */
import logger from '../../utils/logger.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { GOAL_CONTINUE_EVENT_TYPE, GOAL_RUNS_FEATURE } from '../../../shared/goalRuns.js';
import { getEventQueue } from '../run/events/EventQueue.js';
import { announceEventWritten } from '../run/events/eventAnnounce.js';
import { resolve as resolveRunLimits } from '../run/limits.js';
import { chatJobs, chatOnRunService } from '../run/RunService.js';
import { FollowUpSource } from '../followups/followUpFire.js';
import { withdrawContinuation } from './agentRunEnd.js';

const COMPONENT = 'GoalContinuation';

/** The id of the source on the scheduler. */
export const GOAL_CONTINUATION_SOURCE_ID = 'goal-continuations';

/** Characters of the goal and of each open item the note repeats. */
const MAX_GOAL_CHARS = 4000;
const MAX_OPEN_CHARS = 500;
const MAX_OPEN_ITEMS = 10;

/** What a limit is called in the note. */
const LIMIT_WORDS = Object.freeze({
  budget_tokens: 'its token budget',
  budget_time: 'its time limit',
  budget_rounds: 'its tool rounds'
});

/** Plain text of at most `max` characters. */
function clip(value, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Which continuation a turn is: 0 for a turn a person sent, n for the n-th
 * new run of a goal (the `continuation` field of the event that woke it).
 *
 * @param {Object|null} [wake] - the turn's wake
 * @returns {number}
 */
export function continuationOf(wake) {
  if (wake?.type !== GOAL_CONTINUE_EVENT_TYPE) return 0;
  const n = Number(wake.fields?.continuation);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Whether goal runs can go on in a new run on this installation: the features
 * `agents` and `goalRuns` are on, and chat turns run as jobs on the run service.
 *
 * @param {Object} [features]
 * @param {Object} [platform]
 * @returns {boolean}
 */
export function areGoalContinuationsConfigured(features, platform) {
  if (!isFeatureEnabled('agents', features || {})) return false;
  if (!isFeatureEnabled(GOAL_RUNS_FEATURE, features || {})) return false;
  return Boolean(chatJobs(platform) && chatOnRunService(platform));
}

/**
 * The note a new run starts from: data the server writes from the goal and
 * the end of the run before, never a model's words beyond its open items.
 *
 * @param {Object} params
 * @param {string} params.goal
 * @param {string|null} [params.doneWhen]
 * @param {string} params.reason - the budget code the run before ended with
 * @param {string[]} [params.open] - what the last check found still open
 * @param {number} params.continuation - which new run this is (1 for the first)
 * @param {number} params.max - how many new runs the goal may take
 * @returns {string}
 */
export function handoverNote({ goal, doneWhen = null, reason, open = [], continuation, max }) {
  const items = (Array.isArray(open) ? open : [])
    .map(item => clip(item, MAX_OPEN_CHARS))
    .filter(Boolean)
    .slice(0, MAX_OPEN_ITEMS);
  return [
    `Continuation ${continuation} of at most ${max}: the run before reached ${LIMIT_WORDS[reason] || 'a limit'} with the goal not met yet.`,
    `Goal: ${clip(goal, MAX_GOAL_CHARS)}`,
    ...(doneWhen ? [`Done when: ${clip(doneWhen, MAX_GOAL_CHARS)}`] : []),
    ...(items.length > 0
      ? ['Still open, as the last goal check found:', ...items.map(item => `- ${item}`)]
      : []),
    'What the run before did and found is above in this chat. Read a condensed tool result in full with recall_tool_result instead of running the call again.',
    'Go on from where it stopped. Do not repeat finished steps; check the current state with your tools where it matters.'
  ].join('\n');
}

/**
 * Write the event that wakes the chat in a new run with the goal.
 *
 * @param {Object} params
 * @param {Object} params.user - the expanded principal of the run
 * @param {string} params.chatId
 * @param {string} params.ownerId - the chat's owner
 * @param {{text: string, doneWhen?: string|null}} params.goal
 * @param {number} params.continuation - which new run this is (1 for the first)
 * @param {number} params.max
 * @param {string} params.reason - the budget code
 * @param {string[]} [params.open]
 * @param {string|null} [params.runId] - the run that reached the limit
 * @param {Object} [deps] - injected services (tests)
 * @returns {Promise<Object>} the stored event
 */
export async function scheduleGoalContinuation(params, deps = {}) {
  const queue = deps.queue || getEventQueue();
  const now = deps.now ? deps.now() : Date.now();
  const principalRefOf =
    deps.principalRefOf || (await import('../chat/chatTurnJob.js')).personPrincipalRef;
  const { user, chatId, ownerId, goal, continuation, max, reason, open = [] } = params;
  const event = await queue.create({
    chatId,
    ownerId,
    type: GOAL_CONTINUE_EVENT_TYPE,
    origin: 'followup',
    by: String(user.id),
    // Not a chain of the model's follow-ups: the count of new runs is the limit.
    generation: 1,
    // The chat carries the taint of the run before (`chatTaint.js`).
    taint: false,
    payload: {
      text: handoverNote({
        goal: goal.text,
        doneWhen: goal.doneWhen,
        reason,
        open,
        continuation,
        max
      }),
      fields: {
        goal: clip(goal.text, MAX_GOAL_CHARS),
        ...(goal.doneWhen ? { doneWhen: clip(goal.doneWhen, MAX_GOAL_CHARS) } : {}),
        continuation,
        reason,
        ...(params.runId ? { continuesRun: String(params.runId) } : {})
      },
      owner: principalRefOf(user, now)
    },
    dueAt: new Date(now).toISOString()
  });
  try {
    if (deps.onScheduled) deps.onScheduled(event);
    else {
      source?.note(event);
      announceEventWritten(event);
    }
  } catch (error) {
    logger.warn('The source of goal continuations was not told of a new one', {
      component: COMPONENT,
      error: error.message
    });
  }
  logger.info('Goal continues in a new run', { component: COMPONENT, continuation, reason });
  return event;
}

/**
 * The `continueGoal` of a turn's goal seam: whether its goal may go on in a
 * new run, and if so, the call that starts the hand-over. Null when it may
 * not (the setting is 0, the count is used up, a temporary chat, a run of
 * someone other than the chat's owner, the feature or the run service is off), so the run ends as before.
 *
 * @param {Object} turn - the turn: `user`, `chatId`, `goal`, `wake`, `persistence`
 * @param {Object} [deps]
 * @returns {((handover: {reason: string, open: string[]}) => boolean)|null}
 */
export function continuationDecider(turn, deps = {}) {
  const features = deps.features || {};
  const platform = deps.platform || {};
  if (!turn?.goal || !turn.chatId || !turn.user?.id) return null;
  if (turn.temporary === true || turn.persistence?.temporary === true) return null;
  // The new run acts as the person of this one, so only the chat's owner's
  // goal goes on: a run of someone else in the chat (a shared agent, an
  // editor) ends at its limit as before.
  const ownerId = String(turn.persistence?.ownerId ?? turn.ownerId ?? turn.user.id);
  if (ownerId !== String(turn.user.id)) return null;
  if (!areGoalContinuationsConfigured(features, platform)) return null;
  const limits = resolveRunLimits('autonomous', turn.user, null, {
    platform,
    groups: deps.groups
  });
  const max = Number.isInteger(limits?.maxContinuations) ? limits.maxContinuations : 0;
  const next = continuationOf(turn.wake) + 1;
  if (next > max) return null;
  const schedule = deps.schedule || scheduleGoalContinuation;
  return ({ reason, open = [] }) => {
    schedule(
      {
        user: turn.user,
        chatId: turn.chatId,
        ownerId,
        goal: turn.goal,
        continuation: next,
        max,
        reason,
        open,
        runId: turn.runId || null
      },
      deps.scheduleDeps
    ).catch(error => {
      logger.warn('The new run of a goal could not be scheduled', {
        component: COMPONENT,
        error: error.code || error.message
      });
      return (deps.withdraw || withdrawContinuation)({
        chatId: turn.chatId,
        runId: turn.runId || null,
        reason
      });
    });
    return true;
  };
}

/**
 * Fire goal continuations: a follow-up source of its own event type. One per
 * process; it acts only while its process holds the scheduler lock.
 */
export class GoalContinuationSource extends FollowUpSource {
  /**
   * @param {Object} [deps] - see `EventWakeSource`
   */
  constructor(deps = {}) {
    super(deps, { id: GOAL_CONTINUATION_SOURCE_ID, type: GOAL_CONTINUE_EVENT_TYPE });
  }

  defaultConfigured(features, platform) {
    return areGoalContinuationsConfigured(features, platform);
  }

  /** Cancelled before it fired: the run before tells the person after all. */
  async _cancel(event, code) {
    await super._cancel(event, code);
    await noticeLostContinuation(event);
  }

  /** Fired, but no run started. */
  async _endCancelled(event, claim, code, runId) {
    await super._endCancelled(event, claim, code, runId);
    await noticeLostContinuation(event);
  }
}

/**
 * A goal continuation that ends without its new run: the run that reached
 * the limit was ended as "goes on" and told nobody, so it does now
 * (`agentRunEnd.withdrawContinuation`). Never throws.
 *
 * @param {Object} event - the stored continuation event
 * @param {Object} [deps] - `withdraw` (tests)
 * @returns {Promise<void>}
 */
export async function noticeLostContinuation(event, deps = {}) {
  if (event?.type !== GOAL_CONTINUE_EVENT_TYPE || !event.chatId) return;
  const fields = event.payload?.fields || {};
  try {
    await (deps.withdraw || withdrawContinuation)({
      chatId: event.chatId,
      runId: fields.continuesRun || null,
      reason: fields.reason
    });
  } catch (error) {
    logger.warn('A lost goal continuation was not reported', {
      component: COMPONENT,
      error: error.message
    });
  }
}

let source = null;

/** The source of this process (registered on the scheduler at boot). */
export function getGoalContinuationSource() {
  return source;
}

/** Register the source of this process (`scheduler/index.js`); tests pass their own. */
export function setGoalContinuationSource(next) {
  source = next;
}
