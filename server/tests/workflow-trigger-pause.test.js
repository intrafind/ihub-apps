// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Legacy workflow triggers while unattended runs are paused (#3782,
 * `services/workflow/triggers/TriggerManager.js`): a schedule trigger is held
 * (once per trigger) and fires at the resume, through the resume event or the
 * stored pause the scheduler reads on its tick (a resume on another server),
 * unless the workflow no longer has it; a webhook is answered `held` (its
 * route answers 503); a trigger a person fires (a user is given) runs.
 *
 * Run: node --test server/tests/workflow-trigger-pause.test.js
 */
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TriggerManager } from '../services/workflow/triggers/TriggerManager.js';
import { pauseUnattended, resumeUnattended } from '../services/run/unattendedPause.js';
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

/** The pause record in memory, as `Admission` keeps it in storage. */
function pauseStore() {
  let record = null;
  return {
    pauseRecord: async () => record,
    changePause: async fn => {
      const next = fn(record ? structuredClone(record) : null);
      if (next !== undefined) record = next;
      return { ok: true, record };
    }
  };
}

let manager;
let started;
let paused;
let workflows;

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
  workflows = [
    {
      id: 'wf-report',
      schemaVersion: 2,
      steps: [],
      triggers: [
        { id: 'nightly', type: 'schedule', cron: '0 2 * * *' },
        { id: 'weekly', type: 'schedule', cron: '0 3 * * 1' }
      ]
    },
    {
      id: 'wf-hook',
      schemaVersion: 2,
      steps: [],
      triggers: [{ id: 'b', type: 'webhook', secret: 'a-secret-of-sixteen' }]
    }
  ];
  manager.workflowLoader = async () => workflows;
  manager.readPause = async () => ({ paused });
});

after(() => {
  releaseSchedulerLock({ lockPath });
  _resetForTest();
  fs.rmSync(lockDir, { recursive: true, force: true });
});

describe('workflow triggers while unattended runs are paused', () => {
  it('holds a schedule trigger once and fires it at the resume', async () => {
    const trigger = { id: 'nightly', type: 'schedule' };
    assert.equal((await manager.fireTrigger('wf-report', trigger)).held, true);
    assert.equal((await manager.fireTrigger('wf-report', trigger)).held, true);
    assert.deepEqual(started, [], 'nothing started while paused');
    assert.equal(manager.heldTriggers.size, 1, 'one per trigger');

    paused = false;
    assert.equal(await manager.fireHeldTriggers(), 1);
    assert.deepEqual(started, [['wf-report', 'system']]);
    assert.equal(manager.heldTriggers.size, 0);
    assert.equal(await manager.fireHeldTriggers(), 0, 'fired once');
  });

  it('fires the held triggers when the resume is announced (setEngine listens for it)', async () => {
    const admission = pauseStore();
    await pauseUnattended({ drainMinutes: 0 }, { admission, bus: {} });
    manager.readPause = async () => ({ paused: (await admission.pauseRecord())?.paused === true });
    manager.listenForResume();
    try {
      assert.equal(
        (await manager.fireTrigger('wf-report', { id: 'nightly', type: 'schedule' })).held,
        true
      );
      assert.deepEqual(started, []);
      await resumeUnattended({ admission, bus: {} });
      for (let round = 0; round < 20 && started.length === 0; round += 1) {
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.deepEqual(started, [['wf-report', 'system']]);
      assert.equal(manager.heldTriggers.size, 0);
    } finally {
      manager.unregisterAll();
    }
  });

  it('fires the held triggers on a tick once the stored pause is lifted (a resume elsewhere)', async () => {
    await manager.fireTrigger('wf-report', { id: 'nightly', type: 'schedule' });
    assert.equal(await manager.fireHeldIfResumed(), 0, 'still paused');
    assert.equal(manager.heldTriggers.size, 1);
    manager.readPause = async () => {
      throw new Error('storage down');
    };
    assert.equal(await manager.fireHeldIfResumed(), 0, 'an unknown pause fires nothing');
    assert.equal(manager.heldTriggers.size, 1);

    let reads = 0;
    manager.readPause = async () => {
      reads += 1;
      return { paused: false };
    };
    assert.equal(await manager.fireHeldIfResumed(), 1);
    assert.deepEqual(started, [['wf-report', 'system']]);
    const readsBefore = reads;
    assert.equal(await manager.fireHeldIfResumed(), 0);
    assert.equal(reads, readsBefore, 'nothing held: the pause is not read');
  });

  it('does not fire a held trigger the workflow no longer has, and fires the rest as configured now', async () => {
    await manager.fireTrigger('wf-report', {
      id: 'nightly',
      type: 'schedule',
      initialData: { stale: true }
    });
    await manager.fireTrigger('wf-report', { id: 'weekly', type: 'schedule' });
    assert.equal(manager.heldTriggers.size, 2);
    // The admin removes the nightly trigger during the pause.
    workflows = [
      {
        id: 'wf-report',
        schemaVersion: 2,
        steps: [],
        triggers: [{ id: 'weekly', type: 'schedule', cron: '0 3 * * 1' }]
      }
    ];
    paused = false;
    const data = [];
    manager.engine.start = async (workflow, initialData, options) => {
      started.push([workflow.id, options.user.id]);
      data.push(initialData);
    };
    assert.equal(await manager.fireHeldTriggers(), 1);
    assert.deepEqual(started, [['wf-report', 'system']]);
    assert.deepEqual(data, [{}], 'the current configuration, not the one held');
    assert.equal(manager.heldTriggers.size, 0);
  });

  it('answers a webhook as held and keeps nothing of it', async () => {
    const fired = await manager.fireTrigger('wf-hook', {
      id: 'push',
      type: 'webhook',
      initialData: { ref: 'main' }
    });
    assert.equal(fired.held, true);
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
    assert.equal(
      (await manager.fireTrigger('wf-report', { id: 'nightly', type: 'schedule' })).fired,
      true
    );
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
