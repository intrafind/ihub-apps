// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How far a chat may continue by itself (#3785, `run/events/wakeLimits.js`):
 * the generation of a chain of events no person typed is capped at
 * `platform.runs.maxGenerations`, a person's message starts the count again,
 * and a chat is woken at most `maxWakesPerChatPerHour` times an hour.
 *
 * Run: node --test server/tests/run/events/wakeLimits.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WAKE_REFUSAL_CODES,
  WakeCounter,
  checkWake,
  wakeLimitsOf
} from '../../../services/run/events/wakeLimits.js';
import { createEnvelope, personEnvelope } from '../../../services/run/events/envelope.js';

const LIMITS = { maxGenerations: 3, maxWakesPerChatPerHour: 10 };

/** A clock the test moves. */
function fakeClock(start = Date.parse('2026-12-14T10:00:00Z')) {
  let now = start;
  return { now: () => now, advance: ms => (now += ms) };
}

describe('the defaults', () => {
  it('are 3 generations and 10 wakes per chat and hour; an admin value is read', () => {
    assert.deepEqual(wakeLimitsOf({}), LIMITS);
    assert.deepEqual(wakeLimitsOf({ runs: { maxGenerations: 5, maxWakesPerChatPerHour: 0 } }), {
      maxGenerations: 5,
      maxWakesPerChatPerHour: 0
    });
  });
});

describe('the generation', () => {
  it('a chain report, wake, delegate, report stops at generation 3', () => {
    const clock = fakeClock();
    const counter = new WakeCounter({ now: clock.now });
    const asked = personEnvelope({ type: 'message', chatId: 'c1', text: 'Check the claims' });
    // The parent delegates; the sub-agent's report wakes it (generation 1),
    // it delegates again and the next report wakes it (2), and again (3).
    let cause = asked;
    const outcomes = [];
    for (let round = 0; round < 4; round += 1) {
      const report = createEnvelope({
        type: 'delegate.report',
        origin: 'child_report',
        chatId: 'c1',
        causedBy: cause.id,
        generation: cause.generation + 1
      });
      outcomes.push([report.generation, counter.admit('c1', report.generation, LIMITS)]);
      clock.advance(60_000);
      cause = report;
    }
    assert.deepEqual(
      outcomes.map(([generation, decision]) => [generation, decision.ok]),
      [
        [1, true],
        [2, true],
        [3, true],
        [4, false]
      ]
    );
    assert.equal(outcomes[3][1].code, WAKE_REFUSAL_CODES.GENERATION);
  });

  it('a person’s message starts the count again', () => {
    const asked = personEnvelope({ type: 'message', chatId: 'c1', text: 'Go on' });
    assert.equal(asked.generation, 0);
    const report = createEnvelope({
      type: 'delegate.report',
      origin: 'child_report',
      chatId: 'c1',
      causedBy: asked.id,
      generation: asked.generation + 1
    });
    assert.equal(report.generation, 1);
    assert.deepEqual(checkWake({ generation: report.generation, recentWakes: 0, limits: LIMITS }), {
      ok: true
    });
  });
});

describe('the rate', () => {
  it('at most 10 wakes in any hour; the oldest falls out after an hour', () => {
    const clock = fakeClock();
    const counter = new WakeCounter({ now: clock.now });
    for (let i = 0; i < 10; i += 1) {
      assert.equal(counter.admit('c1', 1, LIMITS).ok, true, `wake ${i + 1}`);
      clock.advance(5 * 60_000);
    }
    assert.deepEqual(counter.admit('c1', 1, LIMITS), {
      ok: false,
      code: WAKE_REFUSAL_CODES.RATE
    });
    // Another chat has its own count.
    assert.equal(counter.admit('c2', 1, LIMITS).ok, true);
    // The first wake was 50 minutes ago; ten more minutes and it falls out.
    clock.advance(10 * 60_000 + 1);
    assert.equal(counter.admit('c1', 1, LIMITS).ok, true);
  });

  it('0 lets no event wake the chat; a refused wake is not counted', () => {
    const counter = new WakeCounter({ now: fakeClock().now });
    const closed = { ...LIMITS, maxWakesPerChatPerHour: 0 };
    assert.equal(counter.admit('c1', 1, closed).code, WAKE_REFUSAL_CODES.RATE);
    assert.equal(counter.recent('c1'), 0);
    assert.equal(counter.admit('c1', 9, LIMITS).code, WAKE_REFUSAL_CODES.GENERATION);
    assert.equal(counter.recent('c1'), 0);
  });

  it('when full, forgets chats an hour quiet, and refuses a new chat rather than drop live history', () => {
    const clock = fakeClock();
    const counter = new WakeCounter({ now: clock.now, maxChats: 2 });
    const once = { ...LIMITS, maxWakesPerChatPerHour: 1 };
    assert.equal(counter.admit('a', 1, once).ok, true);
    assert.equal(counter.admit('b', 1, once).ok, true);
    // Full of live history: a third chat waits, and 'a' keeps its count.
    assert.equal(counter.admit('c', 1, once).code, WAKE_REFUSAL_CODES.RATE);
    assert.equal(counter.admit('a', 1, once).code, WAKE_REFUSAL_CODES.RATE);
    // An hour later both are quiet: they are forgotten and 'c' is tracked.
    clock.advance(60 * 60_000 + 1);
    assert.equal(counter.admit('c', 1, once).ok, true);
    assert.equal(counter.wakes.size, 1);
  });
});
