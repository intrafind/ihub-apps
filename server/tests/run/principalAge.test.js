// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The age rule of a scheduled task's owner snapshot (#3783): an owner of an
 * identity provider whose snapshot is older than `principalMaxAgeDays` has
 * the task paused; `0` switches the rule off; a local owner never ages; a
 * snapshot an earlier version wrote (no `capturedAt`) is not judged, and the
 * job of such a task counts from its submit (`recipes.scheduledRunSpec`), so
 * the claim (`claim.isPrincipalStale`) applies the same rule.
 *
 * Run: node --test server/tests/run/principalAge.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isOwnerSnapshotStale } from '../../services/scheduler/tasks/ownerPrincipal.js';
import { isTaskOwnerStale } from '../../services/scheduler/tasks/taskSource.js';
import { scheduledRunSpec } from '../../services/run/jobs/recipes.js';
import { isPrincipalStale } from '../../services/run/jobs/claim.js';

const DAY = 24 * 60 * 60 * 1000;
const CAPTURED = Date.parse('2026-12-01T08:00:00.000Z');

const taskOf = (owner = {}) => ({
  id: 'st-00000000-0000-4000-8000-000000000001',
  ownerId: 'ana',
  updatedAt: '2026-09-01T08:00:00.000Z',
  createdAt: '2026-09-01T08:00:00.000Z',
  owner: {
    userId: 'ana',
    authMode: 'oidc',
    groups: ['users'],
    capturedAt: new Date(CAPTURED).toISOString(),
    ...owner
  }
});

describe('isOwnerSnapshotStale', () => {
  const stale = (task, days, maxAgeDays = 30) =>
    isOwnerSnapshotStale(task, { now: CAPTURED + days * DAY, maxAgeDays });

  it('an OIDC owner is not stale at 29 and 30 days, and is at 31', () => {
    assert.equal(stale(taskOf(), 29), false);
    assert.equal(stale(taskOf(), 30), false);
    assert.equal(stale(taskOf(), 30.5), true, 'more than 30 days');
    assert.equal(stale(taskOf(), 31), true);
  });

  it('a proxy owner ages the same way', () => {
    assert.equal(stale(taskOf({ authMode: 'proxy' }), 30), false);
    assert.equal(stale(taskOf({ authMode: 'proxy' }), 31), true);
  });

  it('0 switches the rule off', () => {
    assert.equal(stale(taskOf(), 400, 0), false);
    assert.equal(stale(taskOf(), 400, -1), false);
  });

  it('a local owner never ages: iHub reads their groups at every run', () => {
    assert.equal(stale(taskOf({ authMode: 'local' }), 400), false);
  });

  it('a snapshot without capturedAt (an earlier version) is not judged', () => {
    const task = taskOf();
    delete task.owner.capturedAt;
    assert.equal(stale(task, 400), false);
  });

  it('a capturedAt that cannot be read counts as too old', () => {
    assert.equal(stale(taskOf({ capturedAt: 'yesterday' }), 0), true);
  });
});

describe('isTaskOwnerStale (the due-finder)', () => {
  it('reads principalMaxAgeDays from the platform; 0 lets a day-31 task run', () => {
    const now = CAPTURED + 31 * DAY;
    const task = taskOf();
    assert.equal(isTaskOwnerStale(task, { now, platform: { runs: {} } }), true, 'default 30');
    assert.equal(
      isTaskOwnerStale(task, { now, platform: { runs: { principalMaxAgeDays: 0 } } }),
      false
    );
    assert.equal(
      isTaskOwnerStale(task, { now, platform: { runs: { principalMaxAgeDays: 60 } } }),
      false
    );
  });
});

describe('the job of a task whose snapshot has no capturedAt', () => {
  it('counts from its submit, so its claim does not pause it for the age of an old edit', () => {
    const task = taskOf();
    delete task.owner.capturedAt;
    const now = Date.parse('2026-12-02T08:00:00.000Z');
    const run = { id: 'r1', jobRunId: `${task.id}.r1` };
    const spec = scheduledRunSpec(task, run, { now });
    assert.equal(spec.principalRef.capturedAt, new Date(now).toISOString());
    const head = { origin: spec.origin, principalRef: spec.principalRef };
    assert.equal(isPrincipalStale(head, { now, maxAgeDays: 30 }), false);
    assert.equal(isOwnerSnapshotStale(task, { now, maxAgeDays: 30 }), false, 'the same verdict');
  });

  it('a snapshot with capturedAt keeps it', () => {
    const spec = scheduledRunSpec(taskOf(), { id: 'r1' }, { now: CAPTURED + 31 * DAY });
    assert.equal(spec.principalRef.capturedAt, new Date(CAPTURED).toISOString());
    const head = { origin: spec.origin, principalRef: spec.principalRef };
    assert.equal(isPrincipalStale(head, { now: CAPTURED + 31 * DAY, maxAgeDays: 30 }), true);
  });
});
