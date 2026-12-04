// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The transition table of the job store (`services/run/jobs/lease.js`): every
 * (state, event) pair, the illegal ones included, for a claim and for a
 * holder write; the epoch a claim plans; the observed-sequence rule of
 * `canTakeOver` on a fake clock.
 *
 * Run: node --test server/tests/run/jobs/lease.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CLAIM_INITIAL_STATES,
  CLAIM_REASONS,
  CLAIM_SITUATIONS,
  CLAIM_TABLE,
  EPOCH_STATES,
  FINAL_STATES,
  GROUNDS,
  HOLDER_EVENTS,
  HOLDER_TABLE,
  REFUSALS,
  canTakeOver,
  claimSituation,
  decideClaim,
  decideHolderWrite,
  epochKey,
  epochOfKey,
  jobStateOf,
  nextAttempt,
  observeHeartbeat,
  planClaim,
  stopKey
} from '../../../services/run/jobs/lease.js';
import { createFakeClock } from '../../helpers/fakeClock.js';
import { byCodeUnit } from '../../golden/byCodeUnit.js';

/**
 * The expected answer of every claim, written out: situation → reason →
 * `allow`, `ground` (allowed only with a ground that counts) or a refusal.
 */
const EXPECTED_CLAIMS = {
  queued: {
    start: 'allow',
    wake: REFUSALS.WRONG_STATE,
    pickup: 'allow',
    takeover: REFUSALS.WRONG_STATE,
    settle: 'allow',
    recovered: 'allow'
  },
  waiting: {
    start: REFUSALS.WRONG_STATE,
    wake: 'allow',
    pickup: REFUSALS.WRONG_STATE,
    takeover: REFUSALS.WRONG_STATE,
    settle: 'allow',
    recovered: 'allow'
  },
  'running:other': {
    start: REFUSALS.HELD,
    wake: REFUSALS.HELD,
    pickup: 'ground',
    takeover: 'ground',
    settle: 'ground',
    recovered: REFUSALS.HELD
  },
  'running:self': Object.fromEntries(CLAIM_REASONS.map(r => [r, REFUSALS.HELD_BY_CALLER])),
  done: Object.fromEntries(CLAIM_REASONS.map(r => [r, REFUSALS.FINAL])),
  failed: Object.fromEntries(CLAIM_REASONS.map(r => [r, REFUSALS.FINAL])),
  cancelled: Object.fromEntries(CLAIM_REASONS.map(r => [r, REFUSALS.FINAL]))
};

describe('the claim table', () => {
  it('has a cell for every situation and every reason, and nothing else', () => {
    assert.deepEqual(
      Object.keys(CLAIM_TABLE).sort(byCodeUnit),
      [...CLAIM_SITUATIONS].sort(byCodeUnit)
    );
    for (const situation of CLAIM_SITUATIONS) {
      assert.deepEqual(
        Object.keys(CLAIM_TABLE[situation]).sort(byCodeUnit),
        [...CLAIM_REASONS].sort(byCodeUnit)
      );
    }
  });

  for (const situation of CLAIM_SITUATIONS) {
    for (const reason of CLAIM_REASONS) {
      const expected = EXPECTED_CLAIMS[situation][reason];
      it(`${situation} / ${reason}: ${expected}`, () => {
        if (expected === 'allow') {
          assert.deepEqual(decideClaim(situation, reason), { ok: true });
          // A ground changes nothing where none is needed.
          assert.deepEqual(decideClaim(situation, reason, 'exited'), { ok: true });
        } else if (expected === 'ground') {
          // Without a ground: held, whatever else is true.
          assert.deepEqual(decideClaim(situation, reason), { ok: false, code: REFUSALS.HELD });
          assert.deepEqual(decideClaim(situation, reason, 'exited'), { ok: true });
          // A heartbeat that stood still counts since the holder is fenced.
          assert.deepEqual(decideClaim(situation, reason, 'silent'), { ok: true });
          assert.deepEqual(decideClaim(situation, reason, 'made-up'), {
            ok: false,
            code: REFUSALS.GROUND_NOT_ACCEPTED
          });
        } else {
          assert.deepEqual(decideClaim(situation, reason), { ok: false, code: expected });
          // A ground opens no refused cell.
          assert.deepEqual(decideClaim(situation, reason, 'exited'), { ok: false, code: expected });
        }
      });
    }
  }

  it('counts the grounds exited and silent (the holder is fenced)', () => {
    assert.deepEqual(GROUNDS, { exited: true, silent: true });
  });

  it('throws for a situation or a reason it does not know', () => {
    assert.throws(() => decideClaim('paused', 'start'), TypeError);
    assert.throws(() => decideClaim('queued', 'resume'), TypeError);
    assert.throws(() => planClaim({ latest: null, latestEpoch: 0, reason: 'x', workerId: 'w' }));
  });

  it('creates each reason in its own states only', () => {
    assert.deepEqual(CLAIM_INITIAL_STATES, {
      start: ['running', 'waiting'],
      wake: ['running', 'waiting'],
      pickup: ['running', 'waiting'],
      takeover: ['running', 'waiting'],
      settle: ['failed', 'cancelled', 'done'],
      recovered: ['released']
    });
  });
});

describe('the holder table', () => {
  const EXPECTED = {
    running: { heartbeat: 'allow', wait: 'allow', release: 'allow', finish: 'allow' },
    waiting: Object.fromEntries(HOLDER_EVENTS.map(e => [e, REFUSALS.NOT_RUNNING])),
    released: Object.fromEntries(HOLDER_EVENTS.map(e => [e, REFUSALS.NOT_RUNNING])),
    done: Object.fromEntries(HOLDER_EVENTS.map(e => [e, REFUSALS.FINAL])),
    failed: Object.fromEntries(HOLDER_EVENTS.map(e => [e, REFUSALS.FINAL])),
    cancelled: Object.fromEntries(HOLDER_EVENTS.map(e => [e, REFUSALS.FINAL]))
  };
  const LEAVES = { heartbeat: 'running', wait: 'waiting', release: 'released', finish: 'done' };

  it('has a cell for every epoch state and every event', () => {
    assert.deepEqual(
      Object.keys(HOLDER_TABLE).sort(byCodeUnit),
      [...EPOCH_STATES].sort(byCodeUnit)
    );
    for (const state of EPOCH_STATES) {
      assert.deepEqual(
        Object.keys(HOLDER_TABLE[state]).sort(byCodeUnit),
        [...HOLDER_EVENTS].sort(byCodeUnit)
      );
    }
  });

  for (const state of EPOCH_STATES) {
    for (const event of HOLDER_EVENTS) {
      const expected = EXPECTED[state][event];
      it(`${state} / ${event}: ${expected}`, () => {
        if (expected === 'allow') {
          assert.deepEqual(decideHolderWrite(state, event), { ok: true, state: LEAVES[event] });
        } else {
          assert.deepEqual(decideHolderWrite(state, event), { ok: false, code: expected });
        }
      });
    }
  }

  it('lets a finish leave each final state and nothing else', () => {
    for (const final of FINAL_STATES) {
      assert.deepEqual(decideHolderWrite('running', 'finish', final), { ok: true, state: final });
    }
    assert.throws(() => decideHolderWrite('running', 'finish', 'running'), TypeError);
    assert.throws(() => decideHolderWrite('running', 'wait', 'done'), TypeError);
    assert.throws(() => decideHolderWrite('running', 'sleep'), TypeError);
  });
});

describe('job state and planning', () => {
  const epoch = (state, workerId = 'boot:0:1', attempt = 1) => ({ state, workerId, attempt });

  it('reads a job without an epoch and a released one as queued', () => {
    assert.equal(jobStateOf(null), 'queued');
    assert.equal(jobStateOf(epoch('released')), 'queued');
    for (const state of ['running', 'waiting', ...FINAL_STATES]) {
      assert.equal(jobStateOf(epoch(state)), state);
    }
  });

  it('tells its own running epoch from another worker one', () => {
    assert.equal(claimSituation(epoch('running', 'boot:0:1'), 'boot:0:1'), 'running:self');
    assert.equal(claimSituation(epoch('running', 'boot:0:1'), 'boot:1:2'), 'running:other');
    assert.equal(claimSituation(null, 'boot:0:1'), 'queued');
  });

  it('plans the next epoch over the highest one', () => {
    assert.deepEqual(
      planClaim({ latest: null, latestEpoch: 0, reason: 'start', workerId: 'boot:0:1' }),
      { ok: true, epoch: 1, attempt: 1, situation: 'queued' }
    );
    assert.deepEqual(
      planClaim({
        latest: epoch('waiting', 'boot:0:1', 2),
        latestEpoch: 4,
        reason: 'wake',
        workerId: 'boot:0:1'
      }),
      { ok: true, epoch: 5, attempt: 2, situation: 'waiting' }
    );
    assert.deepEqual(
      planClaim({
        latest: epoch('running', 'boot:0:1', 1),
        latestEpoch: 1,
        reason: 'takeover',
        workerId: 'boot:1:2'
      }),
      { ok: false, code: REFUSALS.HELD, situation: 'running:other' }
    );
  });

  it('counts attempts: a start is the first, a wake and a settle carry, a pickup and a takeover raise', () => {
    assert.equal(nextAttempt('start', null), 1);
    assert.equal(nextAttempt('start', { attempt: 0 }), 1);
    assert.equal(nextAttempt('start', { attempt: 2 }), 2);
    assert.equal(nextAttempt('wake', { attempt: 2 }), 2);
    assert.equal(nextAttempt('settle', { attempt: 2 }), 2);
    assert.equal(nextAttempt('recovered', { attempt: 2 }), 2);
    assert.equal(nextAttempt('recovered', null), 0);
    assert.equal(nextAttempt('pickup', { attempt: 1 }), 2);
    // Put back at a shutdown: the attempt is kept.
    assert.equal(nextAttempt('pickup', { attempt: 1, state: 'released' }), 1);
    assert.equal(nextAttempt('pickup', { attempt: 0, state: 'released' }), 1);
    // The sweep's fence is released too, but not by its holder: nothing is kept.
    assert.equal(nextAttempt('pickup', { attempt: 1, state: 'released', reason: 'recovered' }), 2);
    assert.equal(nextAttempt('takeover', { attempt: 1 }), 2);
  });

  it('a fence over a holder release covers it: the pickup after it keeps the attempt', () => {
    const release = { state: 'released', reason: 'pickup', attempt: 1, workerId: 'boot:0:1' };
    const fence = planClaim({
      latest: release,
      latestEpoch: 1,
      reason: 'recovered',
      workerId: 'boot:2:3'
    });
    assert.equal(fence.ok, true);
    assert.equal(fence.coversRelease, true);
    assert.equal(fence.attempt, 1);
    const fenced = { state: 'released', reason: 'recovered', attempt: 1, coversRelease: true };
    assert.equal(nextAttempt('pickup', fenced), 1);
    // A fence over a fence that covers a release covers it as well.
    assert.equal(
      planClaim({ latest: fenced, latestEpoch: 2, reason: 'recovered', workerId: 'w' })
        .coversRelease,
      true
    );
    // A fence over a wait covers nothing.
    const overWait = planClaim({
      latest: { state: 'waiting', reason: 'start', attempt: 1 },
      latestEpoch: 1,
      reason: 'recovered',
      workerId: 'w'
    });
    assert.equal(overWait.coversRelease, undefined);
  });

  it('keys epochs so that they sort as numbers, apart from the stop marker', () => {
    assert.equal(epochKey('run-1', 7), 'run-1__00000007');
    assert.ok(epochKey('run-1', 10) > epochKey('run-1', 9));
    assert.equal(stopKey('run-1'), 'run-1__stop');
    assert.equal(epochOfKey('run-1', 'run-1__00000012'), 12);
    assert.equal(epochOfKey('run-1', 'run-1__stop'), null);
    assert.equal(epochOfKey('run-1', 'run-10__00000001'), null);
    assert.equal(epochOfKey('run-1', 'run-1__12'), null);
  });
});

describe('canTakeOver', () => {
  const TAKEOVER_MS = 180_000;

  it('needs the same sequence seen for takeoverMs on the observer clock', () => {
    const clock = createFakeClock();
    const running = { epoch: 3, state: 'running', heartbeatSeq: 7 };
    let seen = observeHeartbeat(null, running, clock.now());
    assert.equal(canTakeOver(seen, running, { now: clock.now(), takeoverMs: TAKEOVER_MS }), false);

    clock.advance(TAKEOVER_MS - 1);
    seen = observeHeartbeat(seen, running, clock.now());
    assert.equal(canTakeOver(seen, running, { now: clock.now(), takeoverMs: TAKEOVER_MS }), false);

    clock.advance(1);
    assert.equal(canTakeOver(seen, running, { now: clock.now(), takeoverMs: TAKEOVER_MS }), true);
  });

  it('starts over when the sequence moved, whatever the holder clock says', () => {
    const clock = createFakeClock();
    const before = { epoch: 3, state: 'running', heartbeatSeq: 7, heartbeatAt: '2000-01-01' };
    let seen = observeHeartbeat(null, before, clock.now());
    clock.advance(TAKEOVER_MS);
    const moved = { ...before, heartbeatSeq: 8 };
    assert.equal(canTakeOver(seen, moved, { now: clock.now(), takeoverMs: TAKEOVER_MS }), false);
    seen = observeHeartbeat(seen, moved, clock.now());
    assert.equal(seen.seenAt, clock.now());
    assert.equal(canTakeOver(seen, moved, { now: clock.now(), takeoverMs: TAKEOVER_MS }), false);
  });

  it('never answers yes for another epoch, a state other than running, or no limit', () => {
    const clock = createFakeClock();
    const running = { epoch: 3, state: 'running', heartbeatSeq: 7 };
    const seen = observeHeartbeat(null, running, clock.now());
    clock.advance(TAKEOVER_MS * 2);
    const now = clock.now();
    assert.equal(
      canTakeOver(seen, { ...running, epoch: 4 }, { now, takeoverMs: TAKEOVER_MS }),
      false
    );
    assert.equal(
      canTakeOver(seen, { ...running, state: 'waiting' }, { now, takeoverMs: TAKEOVER_MS }),
      false
    );
    assert.equal(canTakeOver(seen, running, { now, takeoverMs: 0 }), false);
    assert.equal(canTakeOver(null, running, { now, takeoverMs: TAKEOVER_MS }), false);
  });
});
