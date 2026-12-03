// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Legacy workflow triggers while unattended runs are paused (#3782,
 * `services/workflow/triggers/TriggerManager.js`): a schedule trigger is held
 * (once per trigger) and fires at the resume; a webhook is answered `held`
 * (its route answers 503); a trigger a person fires (a user is given) runs.
 *
 * Run: node --test server/tests/workflow-trigger-pause.test.js
 */
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TriggerManager } from '../services/workflow/triggers/TriggerManager.js';
import {
  _resetForTest,
  tryAcquireSchedulerLock,
  releaseSchedulerLock
} from '../services/workflow/triggers/schedulerLock.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-trigger-pause-'));
const lockPath = path.join(lockDir, 'scheduler.lock');

let manager;
let started;
let paused;

beforeEach(() => {
  _resetForTest();
  // This process owns the scheduler: schedule triggers fire here.
  assert.equal(tryAcquireSchedulerLock({ lockPath }), true);
  started = [];
  paused = true;
  manager = new TriggerManager();
  manager.engine = {
    start: async (workflow, initialData, options) => {
      started.push([workflow.id, options.user.id]);
    }
  };
  manager.workflowLoader = async () => [{ id: 'wf-report' }, { id: 'wf-hook' }];
  manager.readPause = async () => ({ paused });
});

after(() => {
  releaseSchedulerLock({ lockPath });
  _resetForTest();
  fs.rmSync(lockDir, { recursive: true, force: true });
});

describe('legacy triggers while unattended runs are paused', () => {
  it('holds a schedule trigger once and fires it at the resume', async () => {
    const trigger = { id: 'nightly', type: 'schedule' };
    assert.deepEqual(await manager.fireTrigger('wf-report', trigger), { held: true });
    assert.deepEqual(await manager.fireTrigger('wf-report', trigger), { held: true });
    assert.deepEqual(started, [], 'nothing started while paused');
    assert.equal(manager.heldTriggers.size, 1, 'one per trigger');

    paused = false;
    assert.equal(await manager.fireHeldTriggers(), 1);
    assert.deepEqual(started, [['wf-report', 'system']]);
    assert.equal(manager.heldTriggers.size, 0);
    assert.equal(await manager.fireHeldTriggers(), 0, 'fired once');
  });

  it('answers a webhook as held and keeps nothing of it', async () => {
    const fired = await manager.fireTrigger('wf-hook', {
      id: 'push',
      type: 'webhook',
      initialData: { ref: 'main' }
    });
    assert.deepEqual(fired, { held: true });
    assert.deepEqual(started, []);
    assert.equal(manager.heldTriggers.size, 0);
  });

  it('starts what a person fires', async () => {
    await manager.fireTrigger(
      'wf-report',
      { id: 'manual', type: 'manual' },
      { user: { id: 'ada', groups: ['users'] } }
    );
    assert.deepEqual(started, [['wf-report', 'ada']]);
  });

  it('fires as before when unattended runs are not paused, or the pause cannot be read', async () => {
    paused = false;
    assert.equal(await manager.fireTrigger('wf-report', { id: 'a', type: 'schedule' }), undefined);
    manager.readPause = async () => {
      throw new Error('storage down');
    };
    await manager.fireTrigger('wf-hook', { id: 'b', type: 'webhook' });
    assert.deepEqual(started, [
      ['wf-report', 'system'],
      ['wf-hook', 'system']
    ]);
  });
});
