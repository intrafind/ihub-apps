// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When a follow-up is due (`followups/followUpTime.js`): the grammar of `at`,
 * read in the user's time zone, on a fixed clock, across the daylight-saving
 * days of Europe/Berlin, and the limits.
 *
 * Run: node --test server/tests/followups/followUpTime.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseFollowUpTime, resolveFollowUpTime } from '../../services/followups/followUpTime.js';
import { DEFAULT_FOLLOW_UP_SETTINGS } from '../../services/followups/followUpSettings.js';

const BERLIN = 'Europe/Berlin';
const at = iso => Date.parse(iso);
const parse = (text, nowIso, timezone = BERLIN) =>
  parseFollowUpTime(text, { now: at(nowIso), timezone })?.toISOString() ?? null;

describe('the grammar of a follow-up time', () => {
  const NOW = '2026-12-14T10:00:00.000Z'; // 11:00 in Berlin (CET)

  const table = [
    ['+30m', '2026-12-14T10:30:00.000Z'],
    ['+2h', '2026-12-14T12:00:00.000Z'],
    ['+1d', '2026-12-15T10:00:00.000Z'],
    ['in 3 days', '2026-12-17T10:00:00.000Z'],
    ['in 45 minutes', '2026-12-14T10:45:00.000Z'],
    ['today 14:30', '2026-12-14T13:30:00.000Z'],
    ['tomorrow 09:00', '2026-12-15T08:00:00.000Z'],
    ['Tomorrow at 9:05', '2026-12-15T08:05:00.000Z'],
    ['2026-12-15T09:00', '2026-12-15T08:00:00.000Z'],
    ['2026-12-15 09:00', '2026-12-15T08:00:00.000Z'],
    ['2026-12-15T09:00:00+02:00', '2026-12-15T07:00:00.000Z'],
    ['2026-12-15T09:00:00Z', '2026-12-15T09:00:00.000Z']
  ];
  for (const [text, expected] of table) {
    it(`reads "${text}"`, () => assert.equal(parse(text, NOW), expected));
  }

  for (const text of [
    'next week',
    'today 25:00',
    'tomorrow',
    '+0.5h',
    '+30',
    '2026-12-15',
    '',
    'x'.repeat(65)
  ]) {
    it(`does not read "${text.slice(0, 20)}"`, () => assert.equal(parse(text, NOW), null));
  }

  it('reads a local time in UTC when the zone is unknown', () => {
    assert.equal(parse('tomorrow 09:00', NOW, 'Mars/Olympus'), '2026-12-15T09:00:00.000Z');
  });
});

describe('the daylight-saving days of Europe/Berlin', () => {
  it('keeps the wall-clock time for days across the change to summer time', () => {
    // 2026-03-28 11:00 CET; the clocks go forward on 2026-03-29 at 02:00.
    const now = '2026-03-28T10:00:00.000Z';
    assert.equal(parse('+1d', now), '2026-03-29T09:00:00.000Z', '11:00 CEST');
    assert.equal(parse('+24h', now), '2026-03-29T10:00:00.000Z', '12:00 CEST');
    assert.equal(parse('tomorrow 09:00', now), '2026-03-29T07:00:00.000Z');
  });

  it('puts a time the change skips just after the gap', () => {
    const due = parse('tomorrow 02:30', '2026-03-28T10:00:00.000Z');
    assert.equal(due, '2026-03-29T01:30:00.000Z', '03:30 CEST');
  });

  it('takes the first of a repeated time on the change to winter time', () => {
    // 2026-10-24 12:00 CEST; on 2026-10-25 03:00 CEST becomes 02:00 CET.
    const now = '2026-10-24T10:00:00.000Z';
    assert.equal(parse('tomorrow 02:30', now), '2026-10-25T00:30:00.000Z', '02:30 CEST');
    assert.equal(parse('+1d', now), '2026-10-25T11:00:00.000Z', '12:00 CET');
  });
});

describe('the limits of a follow-up time', () => {
  const NOW = at('2026-12-14T10:00:00.000Z');
  const settings = { ...DEFAULT_FOLLOW_UP_SETTINGS, minDelayMinutes: 5, maxDelayDays: 30 };
  const resolve = text => resolveFollowUpTime(text, { now: NOW, timezone: BERLIN, settings });

  it('takes a time inside the range', () => {
    const result = resolve('+5m');
    assert.equal(result.ok, true);
    assert.equal(result.dueAt.toISOString(), '2026-12-14T10:05:00.000Z');
    assert.equal(resolve('+30d').ok, true);
  });

  it('refuses a time in the past as invalid', () => {
    assert.equal(resolve('2026-12-14T09:00').code, 'FOLLOWUP_TIME_INVALID');
    assert.equal(resolve('today 10:00').code, 'FOLLOWUP_TIME_INVALID');
  });

  it('refuses a time that cannot be read', () => {
    const result = resolve('soon');
    assert.equal(result.ok, false);
    assert.equal(result.code, 'FOLLOWUP_TIME_INVALID');
  });

  it('refuses a time sooner than minDelayMinutes', () => {
    assert.equal(resolve('+4m').code, 'FOLLOWUP_TOO_FAR');
  });

  it('refuses a time further ahead than maxDelayDays', () => {
    assert.equal(resolve('+31d').code, 'FOLLOWUP_TOO_FAR');
    assert.equal(resolve('2027-02-01T09:00').code, 'FOLLOWUP_TOO_FAR');
  });

  it('takes a time a minute ahead when minDelayMinutes is 0', () => {
    const result = resolveFollowUpTime('+1m', {
      now: NOW,
      timezone: BERLIN,
      settings: { ...settings, minDelayMinutes: 0 }
    });
    assert.equal(result.ok, true);
  });
});
