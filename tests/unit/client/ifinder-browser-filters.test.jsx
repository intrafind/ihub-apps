// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The date presets of the filter rail (frontend.md 1.6; review N9): a preset
 * is a range open at the end, counted back from today in the user's time
 * zone. Months and years that land on a day the target month does not have
 * end on that month's last day, never in the month after.
 */
const { datePresetRange } = require('../../../client/src/features/ifinder-browser/filters');

/** Local noon of a day, so no time zone moves it to another date. */
const day = (year, month, date) => new Date(year, month - 1, date, 12);

describe('datePresetRange', () => {
  test.each([
    ['1m', day(2026, 3, 31), '2026-02-28'],
    ['1m', day(2028, 3, 31), '2028-02-29'],
    ['1m', day(2026, 5, 31), '2026-04-30'],
    ['3m', day(2026, 5, 31), '2026-02-28'],
    ['1y', day(2028, 2, 29), '2027-02-28'],
    ['12m', day(2028, 2, 29), '2027-02-28']
  ])(
    'Given %s on a day the target month does not have (%s), then the range starts on the last day of that month (%s)',
    (preset, now, from) => {
      expect(datePresetRange(preset, now)).toEqual({ from });
    }
  );

  test.each([
    ['1m', day(2026, 12, 3), '2026-11-03'],
    ['1y', day(2026, 12, 3), '2025-12-03'],
    ['30d', day(2026, 12, 3), '2026-11-03'],
    ['7d', day(2026, 1, 3), '2025-12-27']
  ])('Given %s on %s, then the range starts on %s', (preset, now, from) => {
    expect(datePresetRange(preset, now)).toEqual({ from });
  });

  test('Given a preset the browser does not know, then there is no range', () => {
    expect(datePresetRange('1w', day(2026, 12, 3))).toBeNull();
    expect(datePresetRange(undefined, day(2026, 12, 3))).toBeNull();
  });
});
