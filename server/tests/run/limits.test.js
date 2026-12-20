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
import { RunExecutor } from '../../services/run/jobs/RunExecutor.js';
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

describe('the run executor reads the unattended pool when it claims a run', () => {
  const executorWith = platform =>
    new RunExecutor({ store: {}, admission: {}, platform: () => platform, workerId: 'b:0:1' });

  it('allows maxConcurrent runs at once, and per owner what their groups allow', () => {
    const platform = { runs: { unattended: { maxConcurrent: 3, maxConcurrentPerUser: 2 } } };
    const executor = executorWith(platform);
    executor.limits = (origin, principal, model, options) =>
      resolve(origin, principal, model, { ...options, groups });
    assert.equal(executor.caps('unattended', { groups: ['interns'] }).perUser, 1);
    assert.equal(executor.caps('unattended', { groups: ['users'] }).perUser, 2);
    assert.equal(executor.caps('unattended', { groups: ['users'] }).poolMax, 3);
    // No queue quota and no share per model until an admin sets one.
    assert.equal(executor.caps('unattended', { groups: ['users'] }).maxQueued, Infinity);
    assert.equal(executor.caps('unattended', { groups: ['users'] }).perModel, Infinity);
  });
});

describe('the run executor as shipped (its pool read from the config cache)', () => {
  afterEach(() => mock.restoreAll());

  function cached(platform) {
    mock.method(configCache, 'getPlatform', () => platform);
    mock.method(configCache, 'getGroups', () => ({ data: { groups } }));
  }

  it('reads the caps when a run is claimed, so a change applies without a restart', () => {
    cached({ runs: { unattended: { maxConcurrent: 2, maxConcurrentPerUser: 2 } } });
    const executor = new RunExecutor({ store: {}, admission: {}, workerId: 'b:0:1' });
    assert.equal(executor.caps('unattended', { groups: ['users'] }).poolMax, 2);
    assert.equal(executor.caps('unattended', { groups: ['users'] }).perUser, 2);
    assert.equal(executor.caps('unattended', { groups: ['internsChild'] }).perUser, 1, 'inherited');
    assert.equal(executor.caps('unattended', {}).perUser, 2, 'a principal without groups');
    cached({ runs: { unattended: { maxConcurrent: 5 } } });
    assert.equal(executor.caps('unattended', { groups: ['users'] }).poolMax, 5);
  });
});

describe('run limits: a run that works until its goal is met', () => {
  it('has larger limits of its own, and the queue limits of an answer', () => {
    const limits = resolve('autonomous', null, null, { platform: {}, groups: {} });
    assert.equal(limits.maxWallClockMinutes, 240);
    assert.equal(limits.maxToolRounds, 1000);
    assert.equal(limits.maxTokensPerRun, 2_000_000);
    assert.equal(limits.maxWaitingPerUser, 50);
  });

  it('clamps an admin value into the ceiling and lets a group lower it', () => {
    const platform = {
      runs: { autonomous: { maxWallClockMinutes: 5000, maxTokensPerRun: 50_000_000 } }
    };
    const installation = resolve('autonomous', null, null, { platform, groups: {} });
    assert.equal(installation.maxWallClockMinutes, 1440, 'at most 24 hours');
    assert.equal(installation.maxTokensPerRun, 10_000_000);
    const lowered = resolve('autonomous', { id: 'u1', groups: ['small'] }, null, {
      platform,
      groups: { small: { id: 'small', runLimits: { autonomous: { maxToolRounds: 100 } } } }
    });
    assert.equal(lowered.maxToolRounds, 100);
  });

  it('is listed with the installation limits', () => {
    const settings = runLimitSettings({});
    assert.equal(settings.autonomous.maxToolRounds, 1000);
  });
});
