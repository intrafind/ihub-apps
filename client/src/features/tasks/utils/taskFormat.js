// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Formatting and form helpers for scheduled tasks.
 *
 * The server owns the schedule semantics (validation, next runs, the sentence
 * describing it — see `POST /api/schedules/_preview`); this module only
 * converts between the form's flat state and the schedule object, and formats
 * times for display.
 */
import { isAgentId } from '../../../../../shared/agentDefinition.js';
import { agentChatPath } from '../../agents/utils/agentRoutes';
import { abortCauseText } from '../../../shared/utils/abortCause';

export const SCHEDULE_TYPES = [
  'manual',
  'once',
  'interval',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
  'cron'
];

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Weekdays in display order, Monday first. */
export const WEEKDAYS_MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];

function locale(language) {
  return language?.startsWith('de') ? 'de-DE' : 'en-GB';
}

/**
 * A date-time for display, in the given timezone (the browser's by default).
 *
 * @param {string|number|Date} value
 * @param {string} language
 * @param {Object} [options]
 * @param {string} [options.timeZone]
 * @param {boolean} [options.weekday=false]
 * @returns {string}
 */
export function formatDateTime(value, language, { timeZone, weekday = false } = {}) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale(language), {
      ...(weekday ? { weekday: 'short' } : {}),
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {})
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

/**
 * "in 5 minutes" / "3 hours ago".
 *
 * @param {string|number|Date} value
 * @param {string} language
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export function formatRelative(value, language, now = Date.now()) {
  if (!value) return '';
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return '';
  const diff = at - now;
  const abs = Math.abs(diff);
  const units = [
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000]
  ];
  let rtf;
  try {
    rtf = new Intl.RelativeTimeFormat(locale(language), { numeric: 'auto' });
  } catch {
    return formatDateTime(value, language);
  }
  for (const [unit, ms] of units) {
    if (abs >= ms || unit === 'minute') {
      return rtf.format(Math.round(diff / ms), unit);
    }
  }
  return '';
}

/** A duration in ms as "1 min 20 s". */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** Every IANA zone the browser knows, or a short list when it cannot say. */
export function timezoneOptions() {
  try {
    if (typeof Intl.supportedValuesOf === 'function') return Intl.supportedValuesOf('timeZone');
  } catch {
    // fall through
  }
  return ['UTC', 'Europe/Berlin', 'Europe/London', 'America/New_York', 'Asia/Tokyo'];
}

/** The wall-clock parts of an instant in a timezone. */
function zonedParts(date, timeZone) {
  const parts = {};
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return parts;
}

/**
 * An instant as the value of a `datetime-local` input, in a timezone.
 *
 * @param {string|null} iso
 * @param {string} timeZone
 * @returns {string} `YYYY-MM-DDTHH:MM`, or ''.
 */
export function toLocalInput(iso, timeZone) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const p = zonedParts(date, timeZone || 'UTC');
    return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
  } catch {
    return '';
  }
}

/**
 * The form state for a schedule.
 *
 * @param {Object|null} schedule
 * @param {string} defaultTimezone
 * @returns {Object}
 */
export function scheduleToForm(schedule, defaultTimezone) {
  const s = schedule || { type: 'daily', time: '08:00' };
  const timezone = s.timezone || defaultTimezone || 'UTC';
  const numbers = (s.daysOfMonth || []).filter(d => d !== 'last');
  return {
    type: s.type || 'daily',
    timezone,
    time: s.time || '08:00',
    days: Array.isArray(s.days) && s.days.length ? s.days : [1],
    daysOfMonth: numbers.length ? numbers : s.daysOfMonth?.includes('last') ? [] : [1],
    lastDay: Array.isArray(s.daysOfMonth) && s.daysOfMonth.includes('last'),
    every: s.every || 1,
    unit: s.unit || 'hours',
    intervalTime: s.unit === 'days' ? s.time || '' : '',
    at: toLocalInput(s.at, timezone),
    cron: s.cron || '',
    startAt: toLocalInput(s.startAt, timezone),
    endAt: toLocalInput(s.endAt, timezone),
    maxRuns: s.maxRuns ?? '',
    anchorAt: s.anchorAt || null
  };
}

/**
 * The schedule object the API takes, from the form state. Local times are
 * sent without an offset; the server reads them in `timezone`.
 *
 * @param {Object} form
 * @returns {Object}
 */
export function formToSchedule(form) {
  const type = form.type || 'manual';
  if (type === 'manual') return { type };
  const out = { type, timezone: form.timezone || 'UTC' };
  switch (type) {
    case 'once':
      out.at = form.at;
      break;
    case 'interval':
      out.every = Number(form.every);
      out.unit = form.unit;
      if (form.unit === 'days' && form.intervalTime) out.time = form.intervalTime;
      if (form.anchorAt) out.anchorAt = form.anchorAt;
      break;
    case 'daily':
    case 'weekdays':
      out.time = form.time;
      break;
    case 'weekly':
      out.time = form.time;
      out.days = form.days;
      break;
    case 'monthly':
      out.time = form.time;
      out.daysOfMonth = [...(form.daysOfMonth || []), ...(form.lastDay ? ['last'] : [])];
      break;
    case 'cron':
      out.cron = form.cron;
      break;
    default:
      break;
  }
  if (type !== 'once') {
    if (form.startAt) out.startAt = form.startAt;
    if (form.endAt) out.endAt = form.endAt;
    if (form.maxRuns !== '' && form.maxRuns !== null && form.maxRuns !== undefined) {
      out.maxRuns = Number(form.maxRuns);
    }
  }
  return out;
}

/** Tailwind classes of a task status. */
export const TASK_STATUS_CLASSES = {
  active: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300',
  paused: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  completed: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
  disabled: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300'
};

/** Whether a run is still going. */
const ACTIVE_RUN_STATUSES = new Set([
  'queued',
  'running',
  'awaiting_approval',
  'waiting_for_model'
]);

export function isRunActive(status) {
  return ACTIVE_RUN_STATUSES.has(status);
}

/** Where a run's chat opens. */
/**
 * Reason codes the server words the same way every time, so the client can
 * say them in the viewer's language. Anything else — an error's own message,
 * an administrator's note, an integration's reconnect hint — is shown as it
 * came.
 */
const TRANSLATED_REASONS = new Set([
  'ABORTED',
  'AGENT_DELETED',
  'AGENT_NOT_AVAILABLE',
  'AGENTS_OFF',
  'APP_NOT_ACCESSIBLE',
  'APP_NOT_AVAILABLE',
  'APPROVAL_REJECTED',
  'APPROVAL_TIMED_OUT',
  'AUTHENTICATION_REQUIRED',
  'AWAITING_APPROVAL',
  'CANCELLED_BY_OWNER',
  'INTERRUPTED',
  'MAX_RUNS',
  'MISSED',
  'MODEL_NOT_ACCESSIBLE',
  'MODEL_NOT_AVAILABLE',
  'MODEL_WAIT_EXPIRED',
  'NEWER_RUN_WAITS',
  'NO_FUTURE_RUNS',
  'ONCE',
  'OWNER_DEACTIVATED',
  'OWNER_DELETED',
  'OWNER_LOOKUP_FAILED',
  'OWNER_MISSING',
  'PAUSED_BY_OWNER',
  'PERMISSION_REVOKED',
  'PICKUP_LIMIT',
  'PREVIOUS_RUN_ACTIVE',
  'PRINCIPAL_STALE',
  'RESUME_EXPIRED',
  'RESUME_FILE_MISSING',
  'RESUME_FORMAT_OUTDATED',
  'RESUME_TRANSCRIPT_CHANGED',
  'RUN_QUEUE_FULL',
  'TASK_DELETED',
  'TASK_NOT_ACTIVE',
  'TOO_MANY_APPROVALS',
  'TOO_MANY_FAILURES',
  'TOO_MANY_WAITING',
  'TOOL_NOT_AVAILABLE',
  'UNKNOWN_OUTCOME',
  'WAITING_FOR_MODEL'
]);

/**
 * A task's or run's reason, in the viewer's language where the code allows.
 *
 * @param {Function} t - i18next `t`.
 * @param {{code?: string, message?: string, missedSlots?: number, cause?: Object}|null} reason
 * @param {{userId?: string, isAdmin?: boolean}} [viewer] - Who is reading, for who stopped a run.
 * @returns {string}
 */
export function reasonText(t, reason, viewer) {
  if (!reason) return '';
  // A stopped run says what stopped it and who, not just that it was stopped.
  const caused = reason.cause ? abortCauseText(t, reason.cause, viewer) : '';
  return caused || translatedReason(t, reason);
}

function translatedReason(t, reason) {
  const fallback = reason.message || '';
  if (!TRANSLATED_REASONS.has(reason.code)) return fallback;
  return t(`scheduledTasks.reasons.${reason.code}`, {
    defaultValue: fallback,
    ...(Number.isFinite(reason.missedSlots) ? { count: reason.missedSlots } : {})
  });
}

/**
 * The run whose card a task run shows when it stopped at a call whose outcome
 * is unknown (`needs`, ids only): the last run of its chat, which is the one
 * that stopped (a run continued after a restart keeps its id, a later run is
 * appended). Null for a task run that needs nothing.
 *
 * @param {Object|null|undefined} run - A task run as `GET /api/schedules/{taskId}/runs` lists it
 * @returns {string|null}
 */
export function attentionRunIdOf(run) {
  if (!Array.isArray(run?.needs) || run.needs.length === 0) return null;
  const ids = Array.isArray(run.ledgerRunIds) ? run.ledgerRunIds : [];
  const last = ids[ids.length - 1];
  return typeof last === 'string' && last ? last : null;
}

export function runChatLink(appId, chatId) {
  if (!appId || !chatId) return null;
  // A run as an agent (`agt_…`) opened in the agent's chat.
  if (isAgentId(appId)) return agentChatPath(appId, chatId);
  return `/apps/${appId}/c/${chatId}`;
}

/** The API error's message, or a fallback. */
export function errorMessage(error, fallback) {
  return (
    responseData(error)?.detail ||
    error?.userFriendlyMessage ||
    error?.message ||
    fallback ||
    'Something went wrong'
  );
}

/** The response body behind an API error (raw axios or `handleApiResponse`'s). */
export function responseData(error) {
  return error?.originalError?.response?.data || error?.response?.data || null;
}

/** The machine-readable code of an API error. */
export function errorCode(error) {
  return error?.code || responseData(error)?.code || null;
}

/** The per-field problems of a 400 `INVALID_TASK` from the task API (`details.issues`). */
export function fieldErrors(error) {
  const issues = (responseData(error)?.details || error?.details)?.issues;
  if (!Array.isArray(issues)) return {};
  const out = {};
  for (const entry of issues) {
    if (entry?.field && !out[entry.field]) out[entry.field] = entry.message;
  }
  return out;
}
