// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When a kept chat is deleted, as the server sends it (`deletesAt` on the
 * chat), turned into what the person is shown: nothing until the date is
 * close, then the date, in a warning colour in its last days. The server
 * decides the date from the person's retention; this only formats it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long before the deletion a chat starts to show its date. */
export const DELETION_NOTICE_DAYS = 14;
/** From when on the date is shown as a warning. */
export const DELETION_URGENT_DAYS = 3;

/**
 * @param {string|null|undefined} deletesAt - ISO time from the server
 * @param {number} [now=Date.now()]
 * @returns {{at: Date, urgent: boolean}|null} null while the date is further
 *   away than the notice period, or there is none. A date already passed (the
 *   daily cleanup has not run yet) is shown as today.
 */
export function upcomingDeletion(deletesAt, now = Date.now()) {
  const at = Date.parse(deletesAt);
  if (!Number.isFinite(at)) return null;
  const left = at - now;
  if (left > DELETION_NOTICE_DAYS * DAY_MS) return null;
  return { at: new Date(Math.max(at, now)), urgent: left <= DELETION_URGENT_DAYS * DAY_MS };
}

/**
 * The deletion date as people write it: "12 Jan", with the year when it is
 * not this year's.
 *
 * @param {Date} date
 * @param {string} language
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export function formatDeletionDate(date, language, now = Date.now()) {
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(language || 'en', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(date);
}
