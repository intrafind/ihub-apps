// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

function locale(language) {
  return language?.startsWith('de') ? 'de-DE' : 'en-GB';
}

/** The calendar day of a time in the browser's zone, as `YYYY-M-D`. */
function dayOf(date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * When a follow-up is due, short: "today 14:30", "tomorrow 09:00", or
 * "Tue, 16 Dec, 09:00", in the browser's time zone.
 *
 * @param {Function} t
 * @param {string} iso - the due time
 * @param {string} language
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export function followUpWhen(t, iso, language, now = Date.now()) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const time = new Intl.DateTimeFormat(locale(language), {
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (dayOf(date) === dayOf(today)) {
    return t('chat.followUp.today', 'today {{time}}', { time });
  }
  if (dayOf(date) === dayOf(tomorrow)) {
    return t('chat.followUp.tomorrow', 'tomorrow {{time}}', { time });
  }
  return new Intl.DateTimeFormat(locale(language), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
}

/**
 * The full due time with its zone: "Tuesday, 16 December 2026 at 09:00 CET".
 *
 * @param {string} iso
 * @param {string} language
 * @returns {string}
 */
export function followUpExactTime(iso, language) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale(language), {
    dateStyle: 'full',
    timeStyle: 'short'
  })
    .format(date)
    .concat(' ', zoneName(date, language));
}

/** The short name of the browser's zone at a time ("CET", "GMT+1"). */
function zoneName(date, language) {
  const part = new Intl.DateTimeFormat(locale(language), { timeZoneName: 'short' })
    .formatToParts(date)
    .find(p => p.type === 'timeZoneName');
  return part?.value || '';
}

/**
 * The time of day of a stored time, with the date when it is not today.
 *
 * @param {string} iso
 * @param {string} language
 * @param {number} [now=Date.now()]
 * @returns {string}
 */
export function wakeTime(iso, language, now = Date.now()) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const sameDay = dayOf(date) === dayOf(new Date(now));
  return new Intl.DateTimeFormat(locale(language), {
    ...(sameDay ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
}
