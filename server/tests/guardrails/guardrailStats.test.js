// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the Safety tab and the hit counts of Admin → Guardrails read
 * (`services/guardrails/guardrailStats.js`).
 *
 * Pinned here: events count by action (an override, a failure on their own),
 * against the previous period; per guardrail with the number of people; the
 * series has a bucket for every day; the event list pages newest first with
 * a cursor, filters by guardrail, action and request, refuses unknown filter
 * values, and never carries offsets or groups.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-guardrail-stats-')));
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { getGuardrailSummary, queryGuardrailEvents, clearGuardrailStatsCache } =
  await import('../../services/guardrails/guardrailStats.js');
const { getGuardrailEventsDir } = await import('../../services/guardrails/guardrailEvents.js');

const NOW = Date.parse('2026-12-19T12:00:00.000Z');

function event(ts, fields = {}) {
  return {
    v: 1,
    ts,
    type: 'hit',
    rid: null,
    run: null,
    cid: 'c1',
    uid: 'u1',
    grp: ['users'],
    surf: 'chat',
    app: 'chat',
    model: 'gpt',
    stage: 'input',
    parts: ['userMessage'],
    src: 'server',
    gid: 'personal-data',
    det: 'builtin',
    kinds: { iban: 1 },
    spans: [{ kind: 'iban', part: 'userMessage', start: 0, end: 22 }],
    mode: 'observe',
    act: 'observe',
    ms: 1.2,
    ...fields
  };
}

function writeDay(day, events) {
  const dir = getGuardrailEventsDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${day}.jsonl`),
    events.map(entry => JSON.stringify(entry)).join('\n') + '\n'
  );
}

before(() => {
  writeDay('2026-12-19', [
    event('2026-12-19T08:00:00.000Z'),
    event('2026-12-19T09:00:00.000Z', { uid: 'u2', cid: 'c2' }),
    event('2026-12-19T10:00:00.000Z', {
      gid: 'installation-secrets',
      kinds: { secret: 1 },
      mode: 'block',
      act: 'block',
      rid: 'req-1',
      stage: 'output',
      app: 'helper'
    }),
    event('2026-12-19T11:00:00.000Z', { type: 'timeout', kinds: {}, act: 'pass' })
  ]);
  writeDay('2026-12-17', [
    event('2026-12-17T10:00:00.000Z', { type: 'overridden', mode: 'warn', act: 'warn' })
  ]);
  // The previous seven days.
  writeDay('2026-12-10', [event('2026-12-10T10:00:00.000Z', { act: 'block', mode: 'block' })]);
  clearGuardrailStatsCache();
});

describe('guardrail summary', () => {
  it('counts events by action against the previous period', async () => {
    const summary = await getGuardrailSummary({ range: '7d' }, NOW);
    assert.deepEqual(summary.totals, {
      events: 5,
      blocked: 1,
      warned: 0,
      masked: 0,
      observed: 2,
      overridden: 1,
      errors: 1,
      people: 2,
      conversations: 2
    });
    assert.equal(summary.previous.events, 1);
    assert.equal(summary.previous.blocked, 1);
  });

  it('serves a range that ends now from the cache a second later', async () => {
    clearGuardrailStatsCache();
    const first = await getGuardrailSummary({ range: '7d' }, NOW);
    const second = await getGuardrailSummary({ range: '7d' }, NOW + 1000);
    assert.equal(second, first);
  });

  it('lists every guardrail with its people and every day of the range', async () => {
    const summary = await getGuardrailSummary({ range: '7d' }, NOW);
    const personal = summary.byGuardrail.find(row => row.key === 'personal-data');
    assert.equal(personal.events, 4);
    assert.equal(personal.observed, 2);
    assert.equal(personal.people, 2);
    assert.equal(personal.lastTs, '2026-12-19T11:00:00.000Z');
    assert.equal(summary.series.length, 7);
    const today = summary.series.at(-1);
    assert.deepEqual(
      { block: today.block, observe: today.observe, error: today.error },
      { block: 1, observe: 2, error: 1 }
    );
    assert.deepEqual(
      summary.byKind.map(row => row.key),
      ['iban', 'secret']
    );
    assert.deepEqual(
      summary.byApp.map(row => [row.key, row.events]),
      [
        ['chat', 4],
        ['helper', 1]
      ]
    );
  });

  it('counts masked values in the totals and over time', async () => {
    writeDay('2026-12-18', [
      event('2026-12-18T10:00:00.000Z', { gid: 'contact', mode: 'mask', act: 'mask' })
    ]);
    clearGuardrailStatsCache();
    try {
      const summary = await getGuardrailSummary({ range: '7d' }, NOW);
      assert.equal(summary.totals.masked, 1);
      const day = summary.series.find(point => point.t.startsWith('2026-12-18'));
      // A day bucket is a date, as the chart and the usage series expect.
      if (summary.granularity !== 'hour') assert.match(day.t, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(day.mask, 1);
      assert.equal(day.observe, 0);
    } finally {
      fs.rmSync(path.join(getGuardrailEventsDir(), '2026-12-18.jsonl'), { force: true });
      clearGuardrailStatsCache();
    }
  });

  it('refuses an unknown range', async () => {
    await assert.rejects(() => getGuardrailSummary({ range: 'forever' }, NOW), /Unknown range/);
  });
});

describe('guardrail events', () => {
  it('pages newest first with a cursor and never carries offsets or groups', async () => {
    const first = await queryGuardrailEvents({ range: '7d', limit: '2' }, NOW);
    assert.deepEqual(
      first.items.map(item => item.ts),
      ['2026-12-19T11:00:00.000Z', '2026-12-19T10:00:00.000Z']
    );
    assert.ok(first.nextCursor);
    assert.ok(!('spans' in first.items[0]));
    assert.ok(!('grp' in first.items[0]));
    const second = await queryGuardrailEvents(
      { range: '7d', limit: '2', cursor: first.nextCursor },
      NOW
    );
    assert.deepEqual(
      second.items.map(item => item.ts),
      ['2026-12-19T09:00:00.000Z', '2026-12-19T08:00:00.000Z']
    );
    const third = await queryGuardrailEvents(
      { range: '7d', limit: '2', cursor: second.nextCursor },
      NOW
    );
    assert.deepEqual(
      third.items.map(item => item.type),
      ['overridden']
    );
    assert.equal(third.nextCursor, null);
  });

  it('filters by guardrail, action and request', async () => {
    const blocked = await queryGuardrailEvents({ range: '7d', action: 'block' }, NOW);
    assert.deepEqual(
      blocked.items.map(item => item.guardrailId),
      ['installation-secrets']
    );
    const byRequest = await queryGuardrailEvents({ range: '7d', requestId: 'req-1' }, NOW);
    assert.equal(byRequest.items.length, 1);
    assert.equal(byRequest.items[0].requestId, 'req-1');
    const byGuardrail = await queryGuardrailEvents(
      { range: '7d', guardrail: 'personal-data' },
      NOW
    );
    assert.equal(byGuardrail.items.length, 4);
  });

  it('refuses unknown filter values and cursors', async () => {
    await assert.rejects(() => queryGuardrailEvents({ type: 'nope' }, NOW), /Unknown event type/);
    await assert.rejects(() => queryGuardrailEvents({ action: 'nope' }, NOW), /Unknown action/);
    await assert.rejects(() => queryGuardrailEvents({ stage: 'tool' }, NOW), /Unknown stage/);
    await assert.rejects(() => queryGuardrailEvents({ cursor: 'x' }, NOW), /Invalid cursor/);
  });
});
