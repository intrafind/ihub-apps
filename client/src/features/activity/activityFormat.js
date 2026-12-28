// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a row of the Notifications page shows, from what the server sent
 * (`GET /api/runs`). Nothing here works out a kind, a state, a reason or an
 * action: the server decides them and words them as a key, parameters and an
 * English fallback; the page translates and links.
 */

import { scheduledTaskPath } from '../tasks/routes';

/**
 * The text of a server-worded field: its key, its parameters, its English
 * fallback. Empty for no field.
 *
 * @param {Function} t
 * @param {{labelKey?: string, params?: Object, text?: string}|null|undefined} field
 * @returns {string}
 */
export function serverText(t, field) {
  if (!field) return '';
  if (!field.labelKey) return field.text || '';
  return t(field.labelKey, { ...(field.params || {}), defaultValue: field.text || '' });
}

/**
 * The page a row opens: the card in its chat, its scheduled task, or its
 * workflow run. Null for a row that has nowhere to go.
 *
 * @param {{type: string, appId?: string, chatId?: string, runId?: string,
 *   taskId?: string, executionId?: string}|null|undefined} target
 * @returns {string|null}
 */
export function targetPath(target) {
  const enc = encodeURIComponent;
  if (!target || typeof target !== 'object') return null;
  if (target.type === 'chat' && target.appId && target.chatId) {
    const hash = target.runId ? `#run-${enc(target.runId)}` : '';
    return `/apps/${enc(target.appId)}/c/${enc(target.chatId)}${hash}`;
  }
  if (target.type === 'task' && target.taskId) return scheduledTaskPath(target.taskId);
  if (target.type === 'workflow' && target.executionId) {
    return `/workflows/runs/${enc(target.executionId)}`;
  }
  return null;
}

/**
 * A time the server sent, in the reader's locale: the time, with the date when
 * it was not today. Empty for a value that is not a time.
 *
 * @param {string|null|undefined} at - ISO time
 * @param {string} [language]
 * @param {number} [now]
 * @returns {string}
 */
export function formatActivityTime(at, language, now = Date.now()) {
  const date = new Date(at || '');
  if (!Number.isFinite(date.getTime())) return '';
  const time = { hour: '2-digit', minute: '2-digit' };
  const today = new Date(now).toDateString() === date.toDateString();
  try {
    return today
      ? date.toLocaleTimeString(language || [], time)
      : date.toLocaleString(language || [], { ...time, day: '2-digit', month: '2-digit' });
  } catch {
    return today ? date.toLocaleTimeString([], time) : date.toLocaleString();
  }
}

/**
 * The title of a row: the chat's or task's name, or a word for the kind when
 * it has none.
 *
 * @param {Function} t
 * @param {Object} row
 * @param {string} [language] - The reader's language, for a localized workflow name (`titles`)
 * @returns {string}
 */
export function rowTitle(t, row, language) {
  // A workflow's name in the reader's language, when the server sent it localized.
  const localized = language ? row?.titles?.[language] : null;
  if (typeof localized === 'string' && localized.trim()) return localized.trim();
  if (typeof row?.title === 'string' && row.title.trim()) return row.title.trim();
  switch (row?.kind) {
    case 'scheduled':
      return t('activity.untitled.scheduled', 'Untitled task');
    case 'workflow':
      return t('activity.untitled.workflow', 'Workflow run');
    default:
      return t('activity.untitled.chat', 'Untitled chat');
  }
}

/**
 * The kind of a row, as the server named it.
 *
 * @param {Function} t
 * @param {Object} row
 * @returns {string}
 */
export function kindText(t, row) {
  return serverText(t, { labelKey: row?.kindLabelKey, text: row?.kindLabel || '' });
}

/**
 * The badge state of a row: the server's state, `stalled` for a run whose
 * process shows no progress.
 *
 * @param {Object} row
 * @returns {string}
 */
export function badgeStateOf(row) {
  return row?.stalled ? 'stalled' : row?.state;
}

/**
 * The rows of one section, in the order the server sent them.
 *
 * @param {Object[]} items
 * @param {'needs_you'|'running'} section
 * @returns {Object[]}
 */
export function rowsOf(items, section) {
  return (Array.isArray(items) ? items : []).filter(item => item?.section === section);
}
