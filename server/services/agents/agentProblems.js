// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What is wrong with an agent: the one place that decides it. The list for
 * administrators, the notices and the metric all read {@link problemsOf}.
 *
 * Two parts, both without a store or a clock of their own:
 *
 * - {@link applyFact} keeps what is known of an agent's runs and tasks (the
 *   facts), from one event at a time;
 * - {@link problemsOf} says which problems follow from the facts now.
 *
 * | Kind | Follows from |
 * | --- | --- |
 * | `not_moving` | a run whose process shows no sign of life |
 * | `circling` | a run that repeats itself (`circleWatch.js`) |
 * | `waiting` | a run that waits for a person longer than allowed |
 * | `blocked` | the last run ended blocked or in need of attention |
 * | `failing` | runs that failed in a row |
 * | `silent` | a planned run that did not start, or a task iHub put on hold |
 *
 * The facts hold ids of runs and tasks, codes and times. No person, no title
 * and no text of a run.
 *
 * @module services/agents/agentProblems
 */
import { failureCategoryOf } from '../run/failureCategory.js';

/** Every kind, the most urgent first. */
export const PROBLEM_KINDS = Object.freeze([
  'not_moving',
  'blocked',
  'failing',
  'circling',
  'waiting',
  'silent'
]);

const HOUR_MS = 60 * 60_000;

/** How late a planned run may start before it counts as not started. */
export const LATE_MS = 30 * 60_000;

/** The runs that count as an agent's own: not the small model calls around them. */
const COUNTED_KINDS = new Set(['chat', 'workflow', 'agent', 'inference']);

/** Whether a run counts as one of its agent: no run another one started, no helper call. */
export const isCountedRun = ({ kind, parentRunId }) => !parentRunId && COUNTED_KINDS.has(kind);

/** The category of a run that failed, from how it ended. */
export const categoryOfFailedRun = ({ status, failureCode }) =>
  failureCategoryOf(failureCode || (status === 'budget_exhausted' ? 'BUDGET_EXHAUSTED' : null)) ||
  'step';

/** Facts of an agent nothing is known about. */
export const noFacts = () => ({
  waiting: {},
  circling: null,
  stalled: null,
  blocked: null,
  failures: null,
  tasks: {}
});

/** Whether the facts say nothing. */
export function isEmpty(facts) {
  return (
    !facts.circling &&
    !facts.stalled &&
    !facts.blocked &&
    !facts.failures &&
    Object.keys(facts.waiting).length === 0 &&
    Object.keys(facts.tasks).length === 0
  );
}

/** A run ended for good. What a run stopped by a person did says nothing about the agent. */
function applyEnd(facts, { runId, status, failureCode, kind, parentRunId, at }) {
  delete facts.waiting[runId];
  if (!isCountedRun({ kind, parentRunId })) return;
  if (status === 'aborted') {
    if (facts.circling?.runId === runId) facts.circling = null;
    return;
  }
  if (status === 'completed') {
    facts.failures = null;
    facts.circling = null;
    // The end the agent named for this very run arrives beside this event.
    if (facts.blocked?.runId !== runId) facts.blocked = null;
    return;
  }
  facts.failures = {
    count: (facts.failures?.count || 0) + 1,
    since: facts.failures?.since || at,
    category: categoryOfFailedRun({ status, failureCode }),
    runId
  };
}

/**
 * The facts after an event.
 *
 * @param {Object} before - From {@link noFacts} or an earlier call; not changed.
 * @param {Object} event - By `type`: `ended` (`runId`, `status`, `kind`, `parentRunId`,
 *   `failureCode`), `waits` and `resumed` (`runId`), `circling` (`runId`, `cause`), `blocked`
 *   (`runId`, `endState`, `reason`, `ownerTold`), or `checked` (`settled`: runs that no
 *   longer wait; `stalled` and `tasks` in place of what was known). All with `at`.
 * @returns {Object}
 */
export function applyFact(before, event) {
  const facts = structuredClone(before);
  switch (event.type) {
    case 'waits':
      facts.waiting[event.runId] ??= { since: event.at };
      break;
    case 'resumed':
      delete facts.waiting[event.runId];
      break;
    case 'circling':
      facts.circling = { runId: event.runId, cause: event.cause, since: event.at };
      break;
    case 'blocked':
      facts.blocked = {
        runId: event.runId,
        endState: event.endState,
        reason: event.reason || 'other',
        ownerTold: event.ownerTold === true,
        since: event.at
      };
      break;
    case 'checked':
      for (const runId of event.settled || []) delete facts.waiting[runId];
      facts.stalled = event.stalled || null;
      facts.tasks = event.tasks || {};
      break;
    default:
      applyEnd(facts, event);
  }
  return facts;
}

const earliest = list => list.reduce((min, item) => (item.since < min ? item.since : min), '~');

/**
 * The problems of an agent now, the most urgent first.
 *
 * @param {Object} facts
 * @param {{waitingHours: number, failedRuns: number}} settings - 0 switches a check off.
 * @param {number} now - ms
 * @returns {Array<{kind: string, cause: string, since: string, count: number, runId: string|null,
 *   keys: string[], ownerTold: boolean}>} `runId` only when one run stands for the problem; `keys`
 *   are what a notice is sent for once: each waiting run, or the cause.
 */
export function problemsOf(facts, { waitingHours, failedRuns }, now) {
  const problems = [];
  const add = (
    kind,
    cause,
    since,
    { count = 1, runId = null, keys = [cause], ownerTold = false } = {}
  ) => problems.push({ kind, cause, since, count, runId, keys, ownerTold });
  if (facts.stalled) {
    const { since, count } = facts.stalled;
    add('not_moving', 'no_sign_of_life', since, { count });
  }
  if (facts.blocked) {
    const { reason, since, runId, ownerTold } = facts.blocked;
    add('blocked', reason, since, { runId, ownerTold });
  }
  if (facts.failures && failedRuns > 0 && facts.failures.count >= failedRuns) {
    const { category, since, count, runId } = facts.failures;
    add('failing', category, since, { count, runId });
  }
  if (facts.circling) {
    const { cause, since, runId } = facts.circling;
    add('circling', cause, since, { runId });
  }
  const overdue = Object.entries(facts.waiting).filter(
    ([, wait]) => waitingHours > 0 && now - Date.parse(wait.since) >= waitingHours * HOUR_MS
  );
  if (overdue.length > 0) {
    add('waiting', 'person', earliest(overdue.map(([, wait]) => wait)), {
      count: overdue.length,
      runId: overdue.length === 1 ? overdue[0][0] : null,
      keys: overdue.map(([runId]) => runId)
    });
  }
  const tasks = Object.values(facts.tasks);
  if (tasks.length > 0) {
    add('silent', tasks[0].cause, earliest(tasks), { count: tasks.length });
  }
  return problems;
}

/** Why iHub holds a task, as a word of a closed set. */
const HOLD_CAUSES = Object.freeze({
  TOO_MANY_FAILURES: 'too_many_failures',
  INTEGRATION_AUTH_REQUIRED: 'sign_in_needed',
  PRINCIPAL_STALE: 'owner_away',
  PERMISSION_REVOKED: 'no_permission'
});

/** Holds a person chose: the agent is quiet because somebody wanted it. */
const CHOSEN_HOLDS = new Set([
  'PAUSED_BY_OWNER',
  'PAUSED_BY_ADMIN',
  'DISABLED_BY_ADMIN',
  // The agent is gone, so there is none to have a problem.
  'AGENT_DELETED'
]);

/**
 * Why a scheduled task of an agent stays silent, or null.
 *
 * @param {Object} task - The stored task.
 * @param {number} now - ms
 * @param {{unattendedPaused?: boolean}} [options] - No unattended run starts at the moment, so
 *   a late one says nothing.
 * @returns {{cause: string, since: string}|null}
 */
export function silenceOf(task, now, { unattendedPaused = false } = {}) {
  if (task.status === 'paused' || task.status === 'disabled') {
    const { code, at } = task.statusReason || {};
    if (!code || CHOSEN_HOLDS.has(code)) return null;
    return {
      cause: HOLD_CAUSES[code] || 'task_on_hold',
      since: at || task.updatedAt || new Date(now).toISOString()
    };
  }
  if (task.status !== 'active' || task.activeRun || !task.nextRunAt || unattendedPaused)
    return null;
  const planned = Date.parse(task.nextRunAt);
  if (!(now - planned >= LATE_MS)) return null;
  return { cause: 'not_started', since: new Date(planned).toISOString() };
}

/**
 * Who can solve a problem: the people who run iHub, the person a run asked, or
 * who is responsible for the agent.
 *
 * @param {string} kind
 * @param {string} agentKind - `provided`, `shared` or `private`.
 * @returns {'operations'|'asked'|'administrators'|'owner'}
 */
export function solverOf(kind, agentKind) {
  if (kind === 'not_moving') return 'operations';
  if (kind === 'waiting') return 'asked';
  return agentKind === 'provided' ? 'administrators' : 'owner';
}

/**
 * What to tell whom, and the marks that say it was told. A kind keeps its mark
 * until no problem of that kind is left, so each cause (or waiting run) is told once.
 *
 * - The person who can solve it hears at once; administrators do for a provided
 *   agent and for a run without a sign of life.
 * - For an agent shared with others, administrators hear too when nothing
 *   changed for `adminNoticeHours`. Never for a private one.
 *
 * @param {Object} marks - By kind: `{ since, told, adminsAt }`.
 * @param {Object[]} problems - From {@link problemsOf}.
 * @param {{agentKind: string, settings: {adminNoticeHours: number}, now: number}} context
 * @returns {{marks: Object, notices: Array<{problem: Object, to: string, keys: string[]}>, begun: string[]}}
 *   `begun` are the kinds that were not there before.
 */
export function noticesOf(marks, problems, { agentKind, settings, now }) {
  const at = new Date(now).toISOString();
  const next = {};
  const notices = [];
  const begun = [];
  for (const problem of problems) {
    const { kind, cause, keys } = problem;
    const before = marks[kind];
    const mark = before
      ? { ...before, told: [...before.told] }
      : { since: at, told: [], adminsAt: null };
    next[kind] = mark;
    if (!before) begun.push(kind);
    const solver = solverOf(kind, agentKind);
    const forAdmins = solver === 'operations' || solver === 'administrators';
    const fresh = keys.filter(key => !mark.told.includes(key));
    // Runs that no longer wait are forgotten; a cause stays told until the kind is gone.
    if (kind === 'waiting') mark.told = [...keys];
    else mark.told.push(...fresh);
    if (fresh.length > 0) {
      const to = forAdmins ? 'administrators' : solver;
      // The runs that failed were told as failing already, and a run that ended
      // blocked told the person of its chat.
      const known =
        (kind === 'silent' && cause === 'too_many_failures' && next.failing) ||
        (to === 'owner' && problem.ownerTold);
      if (!known) notices.push({ problem, to, keys: fresh });
      if (forAdmins) mark.adminsAt = at;
    }
    if (
      !mark.adminsAt &&
      agentKind === 'shared' &&
      settings.adminNoticeHours > 0 &&
      now - Date.parse(mark.since) >= settings.adminNoticeHours * HOUR_MS
    ) {
      mark.adminsAt = at;
      notices.push({ problem, to: 'administrators', keys });
    }
  }
  return { marks: next, notices, begun };
}
