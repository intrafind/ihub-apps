// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a row of `GET /api/admin/runs` reads on Admin → Runs. Every value comes
 * from the server: this module only picks the words for it, and never works out
 * a state, a kind or a reason from anything else.
 *
 * @module features/admin/components/runs/adminRunFormat
 */
import { runStateLabel } from '../../../../shared/components/RunStateBadge';

/** The states the list can be filtered by, as the server names them (`LIST_STATES`). */
export const RUN_LIST_STATES = Object.freeze([
  'queued',
  'running',
  'waiting',
  'done',
  'failed',
  'cancelled',
  'needs_attention'
]);

/** The kinds of run the list can be filtered by. */
export const RUN_LIST_KINDS = Object.freeze(['chat', 'scheduled', 'workflow', 'subagent']);

/** States in which a stop can still change something. */
const STOPPABLE_STATES = new Set(['queued', 'running', 'waiting']);

/** States after which nothing more happens to the run. */
const ENDED_STATES = new Set(['done', 'failed', 'cancelled', 'needs_attention']);

/**
 * The state the row's badge shows (one of `RUN_STATES` of `RunStateBadge`):
 *
 * - a stopped run (`cancelled`) is "Stopped";
 * - a running run whose server process missed its signs of life is "No progress";
 * - a run that ended because the server stopped (`INTERRUPTED`) is "Interrupted";
 * - an unattended run that waits while unattended runs are paused is "Paused";
 * - any other state as the server sends it.
 *
 * @param {Object} run - A row of the list
 * @param {{paused?: boolean}|null} [pause] - `unattendedPause` of the list
 * @returns {string}
 */
export function runBadgeState(run, pause = null) {
  if (!run) return 'unknown';
  if (run.state === 'cancelled') return 'stopped';
  if (run.state === 'running' && run.stalled) return 'stalled';
  if (run.state === 'failed' && run.endReason === 'INTERRUPTED') return 'interrupted';
  if (run.state === 'queued' && pause?.paused && run.pool === 'unattended') return 'paused';
  return run.state;
}

/**
 * Whether a stop of the run can still change something. A sub-agent the answer waits for has
 * nothing of its own to stop: it runs inside the run that started it and stops with that one.
 * One that works on after the answer is stopped by itself, when the server offers it
 * (`subAgent.actions`).
 */
export function isStoppable(run) {
  if (!run) return false;
  if (run.kind === 'subagent') return canStopSubAgent(run.subAgent);
  return STOPPABLE_STATES.has(run.state) && !run.cancelRequested;
}

/** Whether the server offers a stop of this sub-agent (`subAgents[]`, `subAgent`). */
export function canStopSubAgent(subAgent) {
  return Array.isArray(subAgent?.actions) && subAgent.actions.includes('cancel');
}

/**
 * Where a sub-agent stands, in words, or the state as the server sent it for one this page
 * does not know.
 *
 * @param {Function} t
 * @param {string|null} state - `subAgents[].state`
 * @returns {string}
 */
export function subAgentStateLabel(t, state) {
  switch (state) {
    case 'running':
      return t('admin.runs.subAgents.states.running', 'Running');
    case 'completed':
      return t('admin.runs.subAgents.states.completed', 'Done');
    case 'rounds':
      return t('admin.runs.subAgents.states.rounds', 'Out of steps');
    case 'tokens':
      return t('admin.runs.subAgents.states.tokens', 'Out of tokens');
    case 'time':
      return t('admin.runs.subAgents.states.time', 'Out of time');
    case 'stopped':
      return t('admin.runs.subAgents.states.stopped', 'Stopped');
    case 'failed':
      return t('admin.runs.subAgents.states.failed', 'Failed');
    default:
      return state || '—';
  }
}

/** The tone of the badge of a sub-agent's state (a tone of the shared `Badge`). */
export function subAgentTone(state) {
  switch (state) {
    case 'running':
      return 'info';
    case 'completed':
      return 'success';
    case 'stopped':
      return 'neutral';
    case 'failed':
      return 'danger';
    default:
      // It ended at a limit: out of steps, tokens or time.
      return 'warning';
  }
}

/**
 * Why a sub-agent ended without finishing, in words, or null for one that finished or runs.
 *
 * @param {Function} t
 * @param {string|null} reason - `subAgents[].reason`
 * @returns {string|null}
 */
export function subAgentReasonLabel(t, reason) {
  switch (reason) {
    case null:
    case undefined:
    case '':
      return null;
    case 'time':
      return t('admin.runs.subAgents.reasons.time', 'It ran out of time before it finished');
    case 'rounds':
      return t('admin.runs.subAgents.reasons.rounds', 'It used all its steps');
    case 'tokens':
      return t('admin.runs.subAgents.reasons.tokens', 'It used all its tokens');
    case 'stopped_by_user':
      return t('admin.runs.subAgents.reasons.stopped_by_user', 'Its owner stopped it');
    case 'stopped_by_admin':
      return t('admin.runs.subAgents.reasons.stopped_by_admin', 'An administrator stopped it');
    case 'stopped_with_answer':
      return t(
        'admin.runs.subAgents.reasons.stopped_with_answer',
        'It was stopped together with the answer'
      );
    case 'restart':
      return t('admin.runs.subAgents.reasons.restart', 'The server restarted before it finished');
    case 'error':
      return t('admin.runs.subAgents.reasons.error', 'It failed');
    default:
      return reason;
  }
}

/** Whether the run has ended. */
export function hasEnded(run) {
  return Boolean(run) && ENDED_STATES.has(run.state);
}

/**
 * The kind of a run in words. One static `t()` call per kind, so the check of
 * the translation keys sees every key.
 *
 * @param {Function} t
 * @param {string|null} kind
 * @returns {string}
 */
export function runKindLabel(t, kind) {
  switch (kind) {
    case 'chat':
      return t('admin.runs.kinds.chat', 'Chat answer');
    case 'scheduled':
      return t('admin.runs.kinds.scheduled', 'Scheduled task');
    case 'workflow':
      return t('admin.runs.kinds.workflow', 'Workflow');
    case 'subagent':
      return t('admin.runs.kinds.subagent', 'Sub-agent');
    default:
      return kind || '—';
  }
}

/**
 * What went wrong in a failed workflow run, in words, from the category the
 * server sends (`failureCategory`).
 *
 * @param {Function} t
 * @param {string|null} category
 * @returns {string|null}
 */
export function failureCategoryLabel(t, category) {
  switch (category) {
    case null:
    case undefined:
    case '':
      return null;
    case 'input':
      return t(
        'admin.runs.failure.input',
        'A file, project or search it was given could not be read'
      );
    case 'model':
      return t('admin.runs.failure.model', 'The AI model failed or refused');
    case 'model_unavailable':
      return t(
        'admin.runs.failure.model_unavailable',
        'The AI model was overloaded or could not be reached'
      );
    case 'no_access':
      return t('admin.runs.failure.no_access', 'A right or a sign-in was missing');
    case 'tool':
      return t('admin.runs.failure.tool', 'A tool or a connected system failed');
    case 'limit':
      return t('admin.runs.failure.limit', 'A limit or a time limit was reached');
    case 'server':
      return t('admin.runs.failure.server', 'The server stopped or lost the run');
    case 'needs_attention':
      return t(
        'admin.runs.failure.needs_attention',
        'A step may have taken effect before the server stopped'
      );
    default:
      return t('admin.runs.failure.step', 'A step failed');
  }
}

/** The badge state of each state of the state filter. */
const FILTER_BADGE_STATES = Object.freeze({ cancelled: 'stopped' });

/**
 * A state of the state filter in words: the text of its badge, so the filter and the table
 * name a state the same way.
 *
 * @param {Function} t
 * @param {string} state - One of {@link RUN_LIST_STATES}
 * @returns {string}
 */
export function runFilterStateLabel(t, state) {
  return runStateLabel(t, FILTER_BADGE_STATES[state] ?? state) ?? state;
}

/**
 * Why a run ended, in words, or the code as the server sent it for a code this
 * page does not know.
 *
 * @param {Function} t
 * @param {string|null} code - `endReason`
 * @returns {string|null}
 */
export function runEndReasonLabel(t, code) {
  switch (code) {
    case null:
    case undefined:
    case '':
      return null;
    case 'DONE':
      return t('admin.runs.endReasons.DONE', 'It finished');
    case 'CANCELLED':
    case 'ABORTED':
      return t('admin.runs.endReasons.CANCELLED', 'It was stopped');
    case 'PAUSED':
      return t('admin.runs.endReasons.PAUSED', 'It waits for an answer');
    case 'INTERRUPTED':
      return t(
        'admin.runs.endReasons.INTERRUPTED',
        'The server stopped while it ran, and it could not be continued'
      );
    case 'PICKUP_LIMIT':
      return t(
        'admin.runs.endReasons.PICKUP_LIMIT',
        'The server stopped while it ran more often than it allows'
      );
    case 'UNKNOWN_OUTCOME':
      return t(
        'admin.runs.endReasons.UNKNOWN_OUTCOME',
        'The server stopped during an action whose outcome is not known; its owner decides what happens'
      );
    case 'RUN_FAILED':
    case 'RUN_CRASHED':
      return t('admin.runs.endReasons.RUN_FAILED', 'It ended with an error');
    case 'BUDGET_EXHAUSTED':
      return t('admin.runs.endReasons.BUDGET_EXHAUSTED', 'It used up its limit');
    case 'PRINCIPAL_DELETED':
      return t('admin.runs.endReasons.PRINCIPAL_DELETED', 'The user it ran as was deleted');
    case 'TASK_DELETED':
      return t('admin.runs.endReasons.TASK_DELETED', 'Its scheduled task was deleted');
    default:
      return code;
  }
}

/**
 * The parts of the id of the server process that picked a run up
 * (`<start>:<number>:<pid>`), or null for an id of another shape.
 *
 * @param {string|null} worker
 * @returns {{start: string, number: string, pid: string}|null}
 */
export function processParts(worker) {
  if (typeof worker !== 'string') return null;
  const match = /^([^:]+):(\d+):(\d+)$/.exec(worker);
  return match ? { start: match[1], number: match[2], pid: match[3] } : null;
}

/**
 * A duration in words: "45 s", "12 min", "2 h 5 min", "3 d 4 h".
 *
 * @param {number} ms
 * @returns {string} empty for a value that is not a duration
 */
export function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

/**
 * How long a run took, or runs so far: from its creation to now, or to its last
 * sign of life once it ended.
 *
 * @param {Object} run
 * @param {number} [now]
 * @returns {number|null} ms
 */
export function elapsedMs(run, now = Date.now()) {
  const created = Date.parse(run?.createdAt || '');
  if (!Number.isFinite(created)) return null;
  const end = hasEnded(run) ? Date.parse(run.lastActivityAt || '') : now;
  if (!Number.isFinite(end)) return null;
  return Math.max(0, end - created);
}

/**
 * The agent of a run in words: its name, "Deleted agent" for one that is gone,
 * or its id when its name could not be read. Empty for a run of no agent.
 *
 * @param {Function} t
 * @param {{agentId?: string|null, agentName?: string|null, agentKind?: string|null}|null} run
 * @returns {string}
 */
export function runAgentLabel(t, run) {
  if (!run?.agentId) return '';
  if (run.agentKind === 'deleted') return t('admin.runs.agent.deleted', 'Deleted agent');
  return run.agentName || run.agentId;
}

/**
 * Who can use the agent of a run, in words, or null when not known.
 *
 * @param {Function} t
 * @param {string|null|undefined} kind - `agentKind`
 * @returns {string|null}
 */
export function agentKindLabel(t, kind) {
  switch (kind) {
    case 'provided':
      return t('admin.runs.agent.provided', 'Provided');
    case 'shared':
      return t('admin.runs.agent.shared', 'Shared');
    case 'private':
      return t('admin.runs.agent.private', 'Private');
    default:
      return null;
  }
}

/**
 * Who a run acts as: the agent itself when it runs as its own identity, else
 * the person or account it runs as.
 *
 * @param {Function} t
 * @param {Object} run - A row of the list
 * @returns {string}
 */
export function runsAsLabel(t, run) {
  if (run?.actsAs === 'agent') {
    return t('admin.runs.agent.itself', '{{agent}} (the agent itself)', {
      agent: runAgentLabel(t, run)
    });
  }
  return principalLabel(t, run?.principal);
}

/**
 * Who a run runs as, in words.
 *
 * @param {Function} t
 * @param {{type: string|null, id: string|null}|null} principal
 * @returns {string}
 */
export function principalLabel(t, principal) {
  if (!principal?.id) return '—';
  switch (principal.type) {
    case 'user':
      return principal.id;
    case 'anonymous':
      return t('admin.runs.principal.anonymous', 'Anonymous visitor ({{id}})', {
        id: principal.id
      });
    default:
      return principal.type ? `${principal.id} (${principal.type})` : principal.id;
  }
}
