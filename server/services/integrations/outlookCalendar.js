// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Days and events of an Outlook calendar: which span of time "tomorrow" is in a
 * person's time zone, and what iHub hands on of an event.
 *
 * Graph is asked for UTC and the times are converted here, because Graph knows
 * only some of the IANA time zones a browser can report.
 *
 * @module services/integrations/outlookCalendar
 */
import { formatZonedIso, isValidTimezone, parseInstant } from '../scheduler/schedule.js';
import { personOf } from './outlookGraphText.js';

export const MAX_EVENTS = 100;
export const DEFAULT_EVENTS = 50;
export const MAX_DAYS = 31;
/** The most attendees one event names; `attendeeCount` has the real number. */
const MAX_ATTENDEES = 50;

/** Every field an event is made of, except its text. */
export const EVENT_FIELDS =
  'id,subject,start,end,isAllDay,isCancelled,location,organizer,attendees,responseStatus,showAs,sensitivity,seriesMasterId,onlineMeeting,hasAttachments,bodyPreview,webLink';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar day some days after another; plain dates, no time zone involved. */
function dayAfter(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * The time zone of a call: the one it names, else the person's, else UTC.
 *
 * @param {unknown} wanted
 * @param {unknown} own
 * @returns {string|null} null when the named one is no time zone
 */
export function timeZoneOf(wanted, own) {
  if (wanted) return isValidTimezone(wanted) ? wanted : null;
  return isValidTimezone(own) ? own : 'UTC';
}

/**
 * The days asked for as a span of time.
 *
 * @param {Object} params
 * @param {string} [params.date='today'] - `today`, `tomorrow` or `YYYY-MM-DD`
 * @param {number} [params.days=1]
 * @param {boolean} [params.upcomingOnly] - Start now when that is later
 * @param {string} params.timeZone
 * @param {Date} [params.now]
 * @returns {{start: Date, end: Date, firstDay: string, lastDay: string, opens: Date}|null}
 *   `opens` is the midnight before `start`; null when `date` is no day
 *
 * @example
 * eventWindow({ date: '2026-03-29', timeZone: 'Europe/Berlin' });
 * // 23 hours long: the clocks go forward that night
 */
export function eventWindow({
  date = 'today',
  days = 1,
  upcomingOnly = false,
  timeZone,
  now = new Date()
}) {
  const wanted = String(date || 'today')
    .trim()
    .toLowerCase();
  const today = formatZonedIso(now, timeZone).slice(0, 10);
  const offset = { today: 0, tomorrow: 1 }[wanted];
  const firstDay = offset === undefined ? wanted : dayAfter(today, offset);
  const midnight = DAY.test(firstDay) ? parseInstant(firstDay, timeZone) : null;
  if (!midnight) return null;
  const end = parseInstant(dayAfter(firstDay, days), timeZone);
  const start = upcomingOnly && now > midnight ? now : midnight;
  const from = upcomingOnly && today > firstDay ? today : firstDay;
  return {
    start,
    end,
    firstDay: from,
    lastDay: dayAfter(firstDay, days - 1),
    opens: parseInstant(from, timeZone)
  };
}

/** A Graph time in UTC, which it writes without a `Z`. */
const instantOf = value => parseInstant(String(value?.dateTime || '').slice(0, 19), 'UTC');

/**
 * An event as the actions return it. An all-day event has days, not times: the
 * last day is included, while Graph names the day after it.
 *
 * @param {Object} event - The Graph event, times in UTC
 * @param {string} timeZone
 * @returns {Object}
 */
export function eventOf(event, timeZone) {
  const allDay = event.isAllDay === true;
  const day = value => String(value?.dateTime || '').slice(0, 10);
  const attendees = Array.isArray(event.attendees) ? event.attendees : [];
  return {
    id: event.id,
    subject: event.subject || '',
    start: allDay ? day(event.start) : formatZonedIso(instantOf(event.start), timeZone),
    end: allDay ? dayAfter(day(event.end), -1) : formatZonedIso(instantOf(event.end), timeZone),
    allDay,
    location: event.location?.displayName || '',
    organizer: personOf(event.organizer),
    attendees: attendees.slice(0, MAX_ATTENDEES).map(attendee => ({
      person: personOf(attendee),
      type: attendee.type,
      response: attendee.status?.response
    })),
    attendeeCount: attendees.length,
    myResponse: event.responseStatus?.response,
    showAs: event.showAs,
    private: ['private', 'confidential', 'personal'].includes(event.sensitivity),
    recurring: Boolean(event.seriesMasterId),
    cancelled: event.isCancelled === true,
    joinUrl: event.onlineMeeting?.joinUrl || '',
    hasAttachments: event.hasAttachments === true,
    preview: event.bodyPreview || '',
    webLink: event.webLink
  };
}

/**
 * Whether an event belongs to the time asked for. Graph compares an all-day
 * event as if its days were UTC days. So it is asked from midnight on, which
 * keeps today's all-day events, and what is over or on a neighbouring day is
 * left out here.
 *
 * @param {Object} event - From {@link eventOf}
 * @param {{firstDay: string, lastDay: string, start: Date}} window
 * @returns {boolean}
 */
export function isInWindow(event, { firstDay, lastDay, start }) {
  if (event.allDay) return event.start <= lastDay && event.end >= firstDay;
  return Date.parse(event.end) > start.getTime() || Date.parse(event.start) >= start.getTime();
}
