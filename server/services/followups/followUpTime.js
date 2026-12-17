// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When a follow-up is due: the `at` of `schedule_followup`, read in the
 * user's time zone.
 *
 * | Form | Example | Meaning |
 * | --- | --- | --- |
 * | `+<n><unit>` or `in <n> <unit>` | `+30m`, `+2h`, `in 3 days` | that long from now; days keep the wall-clock time across a daylight-saving change |
 * | `today <HH:MM>`, `tomorrow <HH:MM>` | `tomorrow 09:00` | that time of that day, in the user's zone |
 * | a local date and time | `2026-12-15T09:00` | in the user's zone |
 * | RFC 3339 with an offset | `2026-12-15T09:00:00+01:00` | as written |
 *
 * A wall-clock time that a daylight-saving change skips lands just after the
 * gap; a repeated one is its first occurrence (`schedule.zonedTimeToInstant`).
 *
 * @module services/followups/followUpTime
 */
import {
  isValidTimezone,
  parseInstant,
  zonedParts,
  zonedTimeToInstant
} from '../scheduler/schedule.js';

/** The codes a time is refused with. */
export const FOLLOW_UP_TIME_CODES = Object.freeze({
  INVALID: 'FOLLOWUP_TIME_INVALID',
  TOO_FAR: 'FOLLOWUP_TOO_FAR'
});

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const UNIT_MINUTES = Object.freeze({ m: 1, h: 60, d: 24 * 60 });

const RELATIVE =
  /^(?:\+|in\s+)(\d{1,5})\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i;
const DAY_AND_TIME = /^(today|tomorrow)\s+(?:at\s+)?(\d{1,2}):(\d{2})$/i;
const RFC3339_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

/**
 * {@link zonedTimeToInstant}, with a repeated wall-clock time (the hour the
 * change to winter time repeats) resolved to its first occurrence.
 */
function wallClockInstant(local, zone) {
  const instant = zonedTimeToInstant(local, zone);
  const earlier = new Date(instant.getTime() - 60 * MINUTE_MS);
  const p = zonedParts(earlier, zone);
  const same =
    p.year === local.year &&
    p.month === local.month &&
    p.day === local.day &&
    p.hour === (local.hour || 0) &&
    p.minute === (local.minute || 0);
  return same ? earlier : instant;
}

function unitOf(word) {
  return word.toLowerCase()[0];
}

/** The calendar day `days` after the day of `instant` in `zone`. */
function dayAfter(instant, zone, days) {
  const p = zonedParts(instant, zone);
  const shifted = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: p.hour,
    minute: p.minute,
    second: p.second
  };
}

/**
 * The instant an `at` denotes, or null when it cannot be read.
 *
 * @param {unknown} at
 * @param {Object} options
 * @param {number} options.now - ms
 * @param {string} [options.timezone='UTC'] - the user's IANA zone
 * @returns {Date|null}
 */
export function parseFollowUpTime(at, { now, timezone = 'UTC' }) {
  if (typeof at !== 'string') return null;
  const text = at.trim().replace(/\s+/g, ' ');
  if (!text || text.length > 64) return null;
  const zone = isValidTimezone(timezone) ? timezone : 'UTC';

  const relative = RELATIVE.exec(text);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = unitOf(relative[2]);
    if (unit !== 'd') return new Date(now + amount * UNIT_MINUTES[unit] * MINUTE_MS);
    return wallClockInstant(dayAfter(now, zone, amount), zone);
  }

  const dayAndTime = DAY_AND_TIME.exec(text);
  if (dayAndTime) {
    const hour = Number(dayAndTime[2]);
    const minute = Number(dayAndTime[3]);
    if (hour > 23 || minute > 59) return null;
    const day = dayAfter(now, zone, dayAndTime[1].toLowerCase() === 'tomorrow' ? 1 : 0);
    return wallClockInstant({ ...day, hour, minute, second: 0 }, zone);
  }

  if (RFC3339_WITH_OFFSET.test(text) || LOCAL_DATE_TIME.test(text)) {
    return parseInstant(text, zone);
  }
  return null;
}

/**
 * Read an `at` and check it against the limits.
 *
 * @param {unknown} at
 * @param {Object} options
 * @param {number} options.now - ms
 * @param {string} [options.timezone]
 * @param {{minDelayMinutes: number, maxDelayDays: number}} options.settings
 * @returns {{ok: true, dueAt: Date} | {ok: false, code: string, message: string}}
 */
export function resolveFollowUpTime(at, { now, timezone, settings }) {
  const dueAt = parseFollowUpTime(at, { now, timezone });
  if (!dueAt || !Number.isFinite(dueAt.getTime())) {
    return {
      ok: false,
      code: FOLLOW_UP_TIME_CODES.INVALID,
      message:
        'The time could not be read. Use "+30m", "+2h", "+1d", "today 14:30", "tomorrow 09:00", ' +
        'a local date and time such as 2026-12-15T09:00, or an RFC 3339 time with an offset.'
    };
  }
  const ms = dueAt.getTime();
  if (ms <= now) {
    return { ok: false, code: FOLLOW_UP_TIME_CODES.INVALID, message: 'The time is in the past.' };
  }
  if (ms < now + settings.minDelayMinutes * MINUTE_MS) {
    return {
      ok: false,
      code: FOLLOW_UP_TIME_CODES.TOO_FAR,
      message: `A follow-up must be at least ${settings.minDelayMinutes} minutes ahead.`
    };
  }
  if (ms > now + settings.maxDelayDays * DAY_MS) {
    return {
      ok: false,
      code: FOLLOW_UP_TIME_CODES.TOO_FAR,
      message: `A follow-up can be at most ${settings.maxDelayDays} days ahead.`
    };
  }
  return { ok: true, dueAt };
}
