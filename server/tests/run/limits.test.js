// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run limits of one run (`services/run/limits.js`): `platform.runs` with
 * its defaults, clamped, and lowered by the groups of the run's principal the
 * way `usageLimits` are resolved.
 *
 * Run: node --test server/tests/run/limits.test.js
 */
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { resolve, runLimitSettings, minutesToMs } from '../../services/run/limits.js';
import {
  ScheduledTaskRunner,
  unattendedPoolLimits
} from '../../services/scheduler/tasks/taskRunner.js';
import configCache from '../../configCache.js';

const groups = {
  users: { id: 'users', inherits: ['authenticated'] },
  authenticated: { id: 'authenticated' },
  interns: {
    id: 'interns',
    runLimits: {
      interactive: { maxWallClockMinutes: 10, maxToolRounds: 5 },
      unattended: { maxConcurrentPerUser: 1, maxWallClockMinutes: 5 }
    }
  },
  researchers: {
    id: 'researchers',
    runLimits: { interactive: { maxWallClockMinutes: 45 } }
  },
  unlimited: { id: 'unlimited', runLimits: { interactive: { maxWallClockMinutes: -1 } } },
  // A group without an entry of its own uses its parent's.
  internsChild: { id: 'internsChild', inherits: ['interns'] },
  disabled: {
    id: 'disabled',
    enabled: false,
    runLimits: { interactive: { maxWallClockMinutes: 1 } }
  },
  tries: { id: 'tries', runLimits: { unattended: { maxConcurrent: 1 } } }
};

/** Let the runner's queued starts run. */
async function settle() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

const at = (platform, origin, principalGroups) =>
  resolve(origin, { id: 'u1', groups: principalGroups }, null, { platform, groups });

describe('run limits: the installation', () => {
  it('applies the defaults when platform.runs sets nothing', () => {
    const interactive = resolve('interactive', null, null, { platform: {}, groups: {} });
    assert.equal(interactive.maxWallClockMinutes, 60);
    assert.equal(interactive.maxToolRounds, 50);
    assert.equal(interactive.maxWaitingPerUser, 50);
    assert.equal(Object.hasOwn(interactive, 'maxConcurrent'), false, 'no default: no limit');
    assert.equal(interactive.sources.maxWallClockMinutes, 'default');

    const unattended = resolve('unattended', null, null, { platform: {}, groups: {} });
    assert.equal(unattended.maxConcurrent, 4);
    assert.equal(unattended.maxConcurrentPerUser, 1);
    assert.equal(unattended.maxWallClockMinutes, 30);
    assert.equal(Object.hasOwn(unattended, 'maxConcurrentPerModel'), false);

    const subAgent = resolve('subAgent', null, null, { platform: {}, groups: {} });
    assert.equal(subAgent.background, false);
  });

  it('reads the values of platform.runs and clamps them into their range', () => {
    const platform = {
      runs: {
        interactive: { maxWallClockMinutes: 500, maxToolRounds: '20' },
        unattended: { maxConcurrent: 0, maxConcurrentPerUser: 3.7, maxWallClockMinutes: 'x' }
      }
    };
    const interactive = resolve('interactive', null, null, { platform, groups: {} });
    assert.equal(interactive.maxWallClockMinutes, 120, 'at most 120 minutes');
    assert.equal(interactive.maxToolRounds, 20);
    assert.equal(interactive.sources.maxWallClockMinutes, 'platform');
    const unattended = resolve('unattended', null, null, { platform, groups: {} });
    assert.equal(unattended.maxConcurrent, 1, 'at least one');
    assert.equal(unattended.maxConcurrentPerUser, 3, 'whole numbers');
    assert.equal(unattended.maxWallClockMinutes, 30, 'not a number: the default');
    assert.equal(unattended.sources.maxWallClockMinutes, 'default');
  });

  it('names the model a per-model limit is for', () => {
    const limits = resolve(
      'unattended',
      null,
      { id: 'gpt' },
      { platform: { runs: { unattended: { maxConcurrentPerModel: 2 } } }, groups: {} }
    );
    assert.equal(limits.modelId, 'gpt');
    assert.equal(limits.maxConcurrentPerModel, 2);
  });

  it('refuses an origin it does not know', () => {
    assert.throws(() => resolve('webhook'), TypeError);
  });

  it('lists the installation limits nested like platform.runs', () => {
    const settings = runLimitSettings({ runs: { unattended: { maxConcurrent: 9 } } });
    assert.equal(settings.unattended.maxConcurrent, 9);
    assert.equal(settings.unattended.maxConcurrentPerUser, 1);
    assert.equal(settings.interactive.maxWallClockMinutes, 60);
    assert.equal(settings.heartbeatMs, 45000);
    assert.equal(Object.hasOwn(settings, 'maxConcurrent'), false);
  });

  it('converts minutes', () => {
    assert.equal(minutesToMs(60), 3_600_000);
    assert.equal(minutesToMs(undefined), null);
    assert.equal(minutesToMs(0), null);
  });
});

describe('run limits: group overrides', () => {
  it("lower a member's limits", () => {
    const limits = at({}, 'interactive', ['users', 'interns']);
    assert.equal(limits.maxWallClockMinutes, 10);
    assert.equal(limits.maxToolRounds, 5);
    assert.equal(limits.sources.maxWallClockMinutes, 'group:interns');
    const unattended = at({}, 'unattended', ['interns']);
    assert.equal(unattended.maxWallClockMinutes, 5);
  });

  it('leave a user in no group with an entry at the installation value', () => {
    assert.equal(at({}, 'interactive', ['users']).maxWallClockMinutes, 60);
    assert.equal(at({}, 'interactive', []).maxWallClockMinutes, 60);
  });

  it('take the most generous entry across the groups of a user', () => {
    assert.equal(at({}, 'interactive', ['interns', 'researchers']).maxWallClockMinutes, 45);
  });

  it('let -1 lift the lower values of other groups, up to the installation value', () => {
    const limits = at({}, 'interactive', ['interns', 'unlimited']);
    assert.equal(limits.maxWallClockMinutes, 60);
    assert.notEqual(limits.sources.maxWallClockMinutes, 'group:interns');
  });

  it('never raise a limit above the installation value', () => {
    const platform = { runs: { interactive: { maxWallClockMinutes: 30 } } };
    const limits = at(platform, 'interactive', ['researchers']);
    assert.equal(limits.maxWallClockMinutes, 30);
    assert.equal(limits.sources.maxWallClockMinutes, 'platform');
  });

  it('are inherited from a parent group', () => {
    assert.equal(at({}, 'interactive', ['internsChild']).maxWallClockMinutes, 10);
  });

  it('are ignored for a disabled group', () => {
    assert.equal(at({}, 'interactive', ['disabled']).maxWallClockMinutes, 60);
  });

  it('cannot change a limit of the whole installation', () => {
    assert.equal(at({}, 'unattended', ['tries']).maxConcurrent, 4);
  });

  it('read the cached groups.json when none are given', () => {
    const limits = resolve('interactive', { groups: ['nobody'] });
    assert.equal(typeof limits.maxWallClockMinutes, 'number');
  });
});

describe('the scheduled-task runner uses the unattended pool', () => {
  /** A runner whose runs never finish, so the queue shows what the pool allows. */
  function blockedRunner(limits) {
    const started = [];
    const runner = new ScheduledTaskRunner({
      execute: job => {
        started.push(job.runId);
        return new Promise(() => {});
      },
      limits
    });
    return { runner, started };
  }

  it('starts at most maxConcurrent runs, and per owner what their groups allow', async () => {
    const platform = { runs: { unattended: { maxConcurrent: 3, maxConcurrentPerUser: 2 } } };
    const pool = () => ({
      maxConcurrent: resolve('unattended', null, null, { platform, groups }).maxConcurrent,
      maxConcurrentPerUser: job =>
        resolve('unattended', { groups: job.ownerGroups }, null, { platform, groups })
          .maxConcurrentPerUser
    });
    const { runner, started } = blockedRunner(pool);
    runner.enqueue({ taskId: 't1', runId: 'i1', ownerId: 'intern', ownerGroups: ['interns'] });
    runner.enqueue({ taskId: 't2', runId: 'i2', ownerId: 'intern', ownerGroups: ['interns'] });
    runner.enqueue({ taskId: 't3', runId: 'u1', ownerId: 'user', ownerGroups: ['users'] });
    runner.enqueue({ taskId: 't4', runId: 'u2', ownerId: 'user', ownerGroups: ['users'] });
    runner.enqueue({ taskId: 't5', runId: 'u3', ownerId: 'user', ownerGroups: ['users'] });
    await settle();
    assert.deepEqual(started, ['i1', 'u1', 'u2'], 'the intern group allows one, others two');
    assert.deepEqual(
      runner.queue.map(job => job.runId),
      ['i2', 'u3']
    );
  });

  it('still takes a fixed per-owner number', async () => {
    const { runner, started } = blockedRunner(() => ({
      maxConcurrent: 2,
      maxConcurrentPerUser: 1
    }));
    runner.enqueue({ taskId: 't1', runId: 'a1', ownerId: 'a' });
    runner.enqueue({ taskId: 't2', runId: 'a2', ownerId: 'a' });
    runner.enqueue({ taskId: 't3', runId: 'b1', ownerId: 'b' });
    await settle();
    assert.deepEqual(started, ['a1', 'b1']);
  });
});

describe('the scheduled-task runner as shipped (its default pool, read from the config cache)', () => {
  afterEach(() => mock.restoreAll());

  function cached(platform) {
    mock.method(configCache, 'getPlatform', () => platform);
    mock.method(configCache, 'getGroups', () => ({ data: { groups } }));
  }

  it("holds a member of a lowering group at the group's cap", async () => {
    cached({ runs: { unattended: { maxConcurrent: 10, maxConcurrentPerUser: 3 } } });
    const started = [];
    const runner = new ScheduledTaskRunner({
      execute: job => {
        started.push(job.runId);
        return new Promise(() => {});
      }
    });
    for (const runId of ['i1', 'i2', 'i3']) {
      runner.enqueue({ taskId: runId, runId, ownerId: 'intern', ownerGroups: ['interns'] });
    }
    for (const runId of ['u1', 'u2', 'u3', 'u4']) {
      runner.enqueue({ taskId: runId, runId, ownerId: 'user', ownerGroups: ['users'] });
    }
    await settle();
    assert.deepEqual(started, ['i1', 'u1', 'u2', 'u3'], 'interns: 1; others: the installation 3');
    assert.deepEqual(
      runner.queue.map(job => job.runId),
      ['i2', 'i3', 'u4']
    );
  });

  it('reads the caps when a run starts, so a change applies without a restart', () => {
    cached({ runs: { unattended: { maxConcurrent: 2, maxConcurrentPerUser: 2 } } });
    const pool = unattendedPoolLimits();
    assert.equal(pool.maxConcurrent, 2);
    assert.equal(pool.maxConcurrentPerUser({ ownerGroups: ['users'] }), 2);
    assert.equal(pool.maxConcurrentPerUser({ ownerGroups: ['internsChild'] }), 1, 'inherited');
    assert.equal(pool.maxConcurrentPerUser({}), 2, 'a job without groups');
  });
});
