// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A period a member of Governance chooses: days in UTC, both included, each optional.
 *
 * @module services/chat/chatPeriod
 */
import { ServiceError } from '../../utils/ServiceError.js';

/** A day as `YYYY-MM-DD`, or null when none was given. */
function dayOf(value, name) {
  if (value === undefined || value === null || value === '') return null;
  const isDay =
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value);
  if (!isDay) throw new ServiceError('BAD_REQUEST', `${name} must be a day such as 2026-01-31`);
  return value;
}

/**
 * The period of a request.
 *
 * @returns {{from: string|null, to: string|null}}
 * @throws {ServiceError} `BAD_REQUEST` for a malformed day, or a first day after the last
 */
export function periodFrom({ from, to } = {}) {
  const period = { from: dayOf(from, 'from'), to: dayOf(to, 'to') };
  if (period.from && period.to && period.from > period.to) {
    throw new ServiceError('BAD_REQUEST', 'from must not be after to');
  }
  return period;
}

/** The period in the summary of an audit entry: `from 2026-01-01 to 2026-01-31`, or nothing. */
export const periodText = ({ from, to }) =>
  [from && `from ${from}`, to && `to ${to}`].filter(Boolean).join(' ');

/** Whether a chat saw something between `from` and `to` (`YYYY-MM-DD`, both days included, UTC). */
export function isInPeriod(chat, { from, to }) {
  const first = String(chat.createdAt || '').slice(0, 10);
  const last = String(chat.lastMessageAt || chat.createdAt || '').slice(0, 10);
  // A chat without a time is never left out unnoticed.
  if (!first) return true;
  return (!from || last >= from) && (!to || first <= to);
}
