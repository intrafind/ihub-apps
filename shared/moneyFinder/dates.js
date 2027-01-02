// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Dates as `YYYY-MM-DD` strings. They compare as text, so no time zone can
 * move an invoice to another day.
 *
 * @module shared/moneyFinder/dates
 */

const DAY = 86_400_000;
const at = date => Date.parse(`${date}T00:00:00Z`);

export const isDate = value =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(at(value)) &&
  new Date(at(value)).toISOString().startsWith(value);

export const addDays = (date, days) => new Date(at(date) + days * DAY).toISOString().slice(0, 10);

/** Whole days from `a` to `b`; the same day is 0. */
export const daysBetween = (a, b) => Math.round((at(b) - at(a)) / DAY);

/**
 * The last day of the regular German limitation period (§§ 195, 199 BGB):
 * three years from the end of the year of the payment. It is a reminder for
 * the reader, not advice: another law or the contract can set another day.
 */
export const limitationDate = date => `${Number(date.slice(0, 4)) + 3}-12-31`;
