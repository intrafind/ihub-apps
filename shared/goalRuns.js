// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Work until done (feature `goalRuns`): the values the server and the chat
 * share. The server decides every verdict and every ending; the chat only
 * shows them (`goal/checked` frames).
 *
 * @module shared/goalRuns
 */

/** The feature flag. */
export const GOAL_RUNS_FEATURE = 'goalRuns';

/** Characters of the "done when" text a message may carry. */
export const MAX_GOAL_DONE_WHEN_CHARS = 2000;

/** What a goal check can find. `failed`: the check got no usable verdict. */
export const GOAL_VERDICTS = Object.freeze(['not_met', 'met', 'impossible', 'failed']);

/**
 * The stable codes of a run that worked until done and reached a limit of
 * `runs.autonomous` with its goal open: its token budget, its time, its tool
 * rounds.
 */
export const GOAL_BUDGET_REASONS = Object.freeze(['budget_tokens', 'budget_time', 'budget_rounds']);

/**
 * Why a run that worked until done stopped without its goal met, as the
 * reason of its end (`agents.reason.*` in the chat): the check found the goal
 * impossible; turns without progress; the checks ran out; the check failed;
 * a limit of the run ({@link GOAL_BUDGET_REASONS}).
 */
export const GOAL_END_REASONS = Object.freeze([
  'goal_impossible',
  'no_progress',
  'goal_not_met',
  'goal_check_failed',
  ...GOAL_BUDGET_REASONS
]);
