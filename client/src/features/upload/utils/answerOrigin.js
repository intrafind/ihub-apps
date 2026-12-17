// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where an attached file comes from when it is an answer of another chat
 * ("Use in app…" on an answer): the app, the chat and when it was answered.
 *
 * The server records it on the stored file (`meta.answer`) and on a sent
 * message's attachment descriptor (`answer`); the composer keeps it on the
 * attachment as `answerOrigin`. This module reads whichever is there and says
 * it in one line, for the composer chip and the attachment card.
 *
 * @module features/upload/utils/answerOrigin
 */

import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * @typedef {Object} AnswerOrigin
 * @property {string} [appId]
 * @property {string|Object} [appName] - A string or a map of languages to strings.
 * @property {string} [chatTitle]
 * @property {string} [answeredAt] - ISO time.
 * @property {boolean} [shared] - The answer came from a chat shared with the user.
 */

/**
 * The origin of an attachment that is an answer of another chat, or `null`.
 *
 * @param {Object|null|undefined} entry - A composer attachment, a stored descriptor or a stored
 *   file descriptor.
 * @returns {AnswerOrigin|null}
 */
export function answerOriginOf(entry) {
  const origin = entry?.answerOrigin || entry?.answer || entry?.meta?.answer;
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) return null;
  return origin;
}

/**
 * The time of an answer as the page's language writes it, or `''`.
 *
 * @param {string|undefined} iso
 * @param {string} language
 * @returns {string}
 */
function answeredAtText(iso, language) {
  if (typeof iso !== 'string' || !iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleString(language || undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return date.toISOString();
  }
}

/**
 * "Answer from Summarizer · “Quarterly figures” · 16 Dec 2026, 18:02": where the file
 * comes from, in one line.
 *
 * @param {AnswerOrigin|null} origin
 * @param {Function} t - i18next `t`.
 * @param {string} [language] - The page's language, for the app name and the time.
 * @returns {string|null}
 */
export function answerOriginLabel(origin, t, language = 'en') {
  if (!origin) return null;
  const app =
    (origin.appName ? getLocalizedContent(origin.appName, language) : '') || origin.appId || '';
  const parts = [
    app
      ? t('answerOrigin.fromApp', 'Answer from {{app}}', { app })
      : t('answerOrigin.fromChat', 'Answer from a chat')
  ];
  if (origin.chatTitle) parts.push(`“${origin.chatTitle}”`);
  const when = answeredAtText(origin.answeredAt, language);
  if (when) parts.push(when);
  if (origin.shared === true) parts.push(t('answerOrigin.shared', 'shared with you'));
  return parts.join(' · ');
}
