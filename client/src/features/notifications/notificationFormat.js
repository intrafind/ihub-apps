// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a notification looks: its icon and tone by the kind the server sent,
 * its title in the reader's language, its time and the day group it is in.
 * The kind is the server's; nothing here guesses one from a link or a text.
 */

/** Where all notifications are listed (the Activity tab). */
export const NOTIFICATIONS_PATH = '/activity/notifications';

/** Icon and tone of each kind (`shared/notifications/kinds.js`). */
const KIND_LOOKS = {
  'run.finished': { icon: 'check-circle', tone: 'success' },
  'run.failed': { icon: 'x-circle', tone: 'danger' },
  'workflow.finished': { icon: 'check-circle', tone: 'success' },
  'workflow.failed': { icon: 'x-circle', tone: 'danger' },
  'subagent.reported': { icon: 'chat-bubble-left-right', tone: 'info' },
  'followup.woke': { icon: 'clock', tone: 'info' },
  notice: { icon: 'chat', tone: 'info' },
  'chat.answered': { icon: 'chat', tone: 'success' },
  'share.received': { icon: 'share', tone: 'accent' },
  'project.added': { icon: 'folder', tone: 'neutral' },
  'project.documents_changed': { icon: 'folder', tone: 'neutral' },
  'project.default_app_changed': { icon: 'folder', tone: 'neutral' },
  'review.requested': { icon: 'clipboard', tone: 'neutral' },
  'review.approved': { icon: 'shield-check', tone: 'success' },
  'review.rejected': { icon: 'shield-exclamation', tone: 'neutral' },
  'agent.problem': { icon: 'exclamation-triangle', tone: 'maintenance' },
  'agent.handed_over': { icon: 'user', tone: 'accent' },
  'agent.no_owner': { icon: 'exclamation-triangle', tone: 'maintenance' },
  'export.started': { icon: 'exclamation-triangle', tone: 'maintenance' },
  'export.finished': { icon: 'check-circle', tone: 'success' },
  'export.failed': { icon: 'x-circle', tone: 'danger' }
};

/** Kinds that report a failure (the "Failures" filter). */
export const FAILURE_KINDS = new Set(['run.failed', 'workflow.failed', 'export.failed']);

/** Classes of the round icon square, per tone. */
export const TONE_CLASSES = {
  success: 'bg-success-subtle text-success',
  danger: 'bg-danger-subtle text-danger-strong',
  info: 'bg-info-subtle text-info',
  accent: 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300', // palette-ok: shares get their own purple tone; no token has the role
  neutral: 'bg-sunken text-fg-secondary',
  waiting: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300', // palette-ok: waiting-for-you icon square amber like the needs-you badge; bg-warning-subtle is too pale behind the amber row
  maintenance: 'bg-warning-subtle text-warning'
};

/**
 * @param {string} kind
 * @returns {{icon: string, tone: string}}
 */
export function kindLook(kind) {
  return KIND_LOOKS[kind] || { icon: 'bell', tone: 'neutral' };
}

/**
 * The title of a notification in the reader's language: the server's text key
 * with its parameters, its English text when the key is unknown.
 *
 * @param {Function} t
 * @param {{textKey?: string, params?: Object, text?: string}} item
 * @returns {string}
 */
export function notificationTitle(t, item) {
  const fallback = item?.text || '';
  if (!item?.textKey) return fallback;
  return t(item.textKey, { ...(item.params || {}), defaultValue: fallback });
}

/**
 * The text of the button that opens a notification.
 *
 * @param {Function} t
 * @param {{kind: string, link?: string|null}} item
 * @returns {string|null} null when it has nowhere to go
 */
export function openLabel(t, item) {
  if (!item?.link) return null;
  if (item.link.startsWith('/apps/')) return t('notifications.open.chat', 'Open chat');
  switch (item.kind) {
    case 'run.finished':
    case 'run.failed':
      return t('notifications.open.task', 'Open task');
    case 'workflow.finished':
    case 'workflow.failed':
      return t('notifications.open.run', 'Open run');
    case 'agent.problem':
    case 'agent.handed_over':
    case 'agent.no_owner':
      return t('notifications.open.agent', 'Open agent');
    case 'share.received':
      return t('notifications.open.share', 'Open');
    case 'project.added':
    case 'project.documents_changed':
    case 'project.default_app_changed':
      return t('notifications.open.project', 'Open project');
    default:
      return t('notifications.open.default', 'Open');
  }
}

/**
 * What a notification is about, for its mute choice: a task, a project, a
 * chat. Null when it cannot be muted (a share, an announcement).
 *
 * @param {{source?: {type: string, id: string}}} item
 * @returns {{type: string, id: string}|null}
 */
export function mutableSource(item) {
  const source = item?.source;
  if (!source?.type || !source?.id) return null;
  return ['task', 'project', 'chat'].includes(source.type) ? source : null;
}

/**
 * A short time: the time today, "Yesterday", or the date.
 *
 * @param {Function} t
 * @param {string} at - ISO time
 * @param {string} [language]
 * @param {number} [now]
 * @returns {string}
 */
export function shortTime(t, at, language, now = Date.now()) {
  const date = new Date(at || '');
  if (!Number.isFinite(date.getTime())) return '';
  const day = dayOf(date.getTime(), now);
  try {
    if (day === 'today') {
      return date.toLocaleTimeString(language || [], { hour: '2-digit', minute: '2-digit' });
    }
    if (day === 'yesterday') return t('notifications.yesterday', 'Yesterday');
    return date.toLocaleDateString(language || [], { day: 'numeric', month: 'short' });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * @param {number} at
 * @param {number} now
 * @returns {'today'|'yesterday'|'earlier'}
 */
function dayOf(at, now) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return 'today';
  // The calendar day before, which is 23 or 25 hours long when the clocks change.
  const yesterday = new Date(start);
  yesterday.setDate(yesterday.getDate() - 1);
  if (at >= yesterday.getTime()) return 'yesterday';
  return 'earlier';
}

/**
 * Split the list into "Today" and "Earlier", in the server's order.
 *
 * @param {Object[]} items
 * @param {number} [now]
 * @returns {{today: Object[], earlier: Object[]}}
 */
export function groupByDay(items, now = Date.now()) {
  const today = [];
  const earlier = [];
  for (const item of items || []) {
    const at = Date.parse(item?.createdAt || '');
    (Number.isFinite(at) && dayOf(at, now) === 'today' ? today : earlier).push(item);
  }
  return { today, earlier };
}

/**
 * The text of an announcement (or its title) in the reader's language: theirs,
 * then English, then any.
 *
 * @param {Object<string,string>|null|undefined} texts
 * @param {string} [language]
 * @returns {string}
 */
export function localized(texts, language) {
  if (!texts || typeof texts !== 'object') return '';
  const lang = (language || 'en').slice(0, 2);
  return texts[lang] || texts.en || Object.values(texts).find(Boolean) || '';
}

/**
 * Whether a link leaves iHub (an announcement may link to an https page).
 *
 * @param {string} url
 * @returns {boolean}
 */
export function isExternal(url) {
  return /^https?:\/\//i.test(url || '');
}
