// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The fixed texts of a run's end: what iHub writes itself when a run failed,
 * waits, reached a limit or had its plan stopped, as opposed to what the agent
 * wrote with `finish_run`.
 *
 * The English text is what the agent reads in its next prompt and what the
 * chat index stores. A person reads it in their own language: the routes send
 * the code of a fixed text along (`resultCode`, `actionCode`), and the client
 * translates it (`agents.endText.*`). The code is found from the text, so an
 * end restored from the journal or stored before this module has one too.
 *
 * Every producer of a fixed end takes its text from here; a text written
 * anywhere else reaches German users in English.
 */

/** What a run achieved or found, by code. */
export const END_RESULTS = Object.freeze({
  run_failed: 'The run failed before it ended.',
  run_waits: 'The run waits for an answer.',
  run_ended: 'The run ended.',
  budget_tokens: 'The run used up its token budget before the goal was met.',
  budget_rounds: 'The run used up its tool rounds before the goal was met.',
  budget_time: 'The run reached its time limit before the goal was met.',
  no_progress: 'The agent stopped making progress toward the goal.',
  goal_check_failed: 'The goal could not be checked.',
  goal_checks_used: 'The goal is not met yet, and the run used up its checks.',
  goal_impossible: 'The goal cannot be reached.',
  plan_declined: 'The plan was not approved, so nothing of it ran.',
  plan_failed: 'The plan stopped before it was done.',
  plan_changes_requested: 'You asked for changes to the plan.',
  plan_not_approved: 'The plan was not approved.',
  plan_stopped: 'The plan was stopped.'
});

/** What the person is asked to do, by code. */
export const END_ACTIONS = Object.freeze({
  send_task_again: 'Open the chat and send the task again.',
  answer_in_chat: 'Answer the question in the chat.',
  change_goal: 'Change the goal, or give the agent what it is missing, and send it again.',
  say_how_to_go_on: 'Read the answer and tell the agent how to go on.',
  read_open_and_say: 'Read what is still open and tell the agent how to go on.',
  check_yourself: 'Check the answer yourself, or send the goal again.',
  send_goal_again: 'Read what is still open and send the goal again to go on.',
  goes_on_by_itself: 'Nothing yet: the agent goes on in a new run of this chat.',
  see_plan_stop: 'Open the chat to see where the plan stopped.',
  say_plan_changes: 'Tell the agent in the chat what to change.'
});

const invert = texts => new Map(Object.entries(texts).map(([code, text]) => [text, code]));
const RESULT_CODES = invert(END_RESULTS);
const ACTION_CODES = invert(END_ACTIONS);

/**
 * The code of a result that is one of the fixed texts, or null for a text the
 * agent wrote.
 *
 * @param {string} [text]
 * @returns {string|null}
 */
export function resultCodeOf(text) {
  return RESULT_CODES.get(typeof text === 'string' ? text.trim() : '') || null;
}

/**
 * The code of an action that is one of the fixed texts, or null.
 *
 * @param {string} [text]
 * @returns {string|null}
 */
export function actionCodeOf(text) {
  return ACTION_CODES.get(typeof text === 'string' ? text.trim() : '') || null;
}
