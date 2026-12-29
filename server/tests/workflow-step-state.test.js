// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The step state of a new-engine execution per epoch of its job (#3788 PR 4,
 * `services/workflow/v2/stepState.js`): epoch 0 at start; a holder opens its
 * epoch as a copy of the highest one below; a late write of a holder that was
 * taken over lands in its own document, which nobody reads again.
 *
 * Run: node --test server/tests/workflow-step-state.test.js
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import {
  StepStateStore,
  WORKFLOW_STEP_STATES_NAMESPACE,
  executionIdOfKey
} from '../services/workflow/v2/stepState.js';

async function withStore(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-steps-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    await fn(new StepStateStore({ documents: () => provider.documents }), provider.documents);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

const ID = 'wf-exec-steps';

describe('the step state per epoch', () => {
  it('a holder starts from a copy of the epoch before and writes only its own', async () => {
    await withStore(async store => {
      await store.create(ID, { a: { status: 'pending' } }, { ownerId: 'ada' });
      await assert.rejects(store.create(ID, {}), { code: 'CONFLICT' });

      const first = await store.open(ID, 1);
      assert.deepEqual(first.steps, { a: { status: 'pending' } });
      assert.equal(first.copiedFrom, 0);
      await store.write(ID, 1, { a: { status: 'running', callId: 'a.1', attempt: 1 } });

      // A takeover: epoch 2 copies epoch 1 as it stands now.
      const second = await store.open(ID, 2);
      assert.equal(second.copiedFrom, 1);
      assert.equal(second.steps.a.status, 'running');
      await store.write(ID, 2, { a: { status: 'unknown', callId: 'a.1', attempt: 1 } });

      // The holder of epoch 1 goes on and writes late: into its own document only.
      await store.write(ID, 1, { a: { status: 'completed', output: 'late' } });
      const latest = await store.latest(ID);
      assert.equal(latest.epoch, 2);
      assert.deepEqual(latest.record.steps.a, { status: 'unknown', callId: 'a.1', attempt: 1 });
      // Opening epoch 2 again reads the same document, not a new copy.
      assert.equal((await store.open(ID, 2)).steps.a.status, 'unknown');
    });
  });

  it('an execution stored without step states starts from the fallback; a change goes to the highest epoch', async () => {
    await withStore(async store => {
      const opened = await store.open(ID, 3, { fallback: { a: { status: 'pending' } } });
      assert.equal(opened.copiedFrom, null);
      await store.changeLatest(ID, steps => ({ ...steps, a: { status: 'completed' } }));
      assert.equal((await store.latest(ID)).epoch, 3);
      assert.equal((await store.latest(ID)).record.steps.a.status, 'completed');
    });
  });

  it('what a waiting step keeps is read by its id, is no epoch, and goes with the execution', async () => {
    await withStore(async store => {
      await store.create(ID, { a: { status: 'waiting' } }, { ownerId: 'ada' });
      const kept = await store.keepPause(ID, { messages: ['a'] }, { ownerId: 'ada' });
      const other = await store.keepPause(ID, { messages: ['b'] }, { ownerId: 'ada' });
      assert.deepEqual(await store.readPause(ID, kept), { messages: ['a'] });
      assert.equal(await store.readPause(ID, '../secret'), null);
      assert.equal((await store.latest(ID)).epoch, 0);
      assert.equal(executionIdOfKey(`${ID}__p${kept}`), ID);

      assert.equal(await store.dropPause(ID, kept), true);
      assert.equal(await store.readPause(ID, kept), null);
      assert.equal(await store.removeAll(ID), 2);
      assert.equal(await store.readPause(ID, other), null);
    });
  });

  it('documents are filed under the owner and removed together', async () => {
    await withStore(async (store, documents) => {
      await store.create(ID, {}, { ownerId: 'ada' });
      await store.open(ID, 1);
      await store.open(`${ID}-other`, 1, { ownerId: 'bob' });
      const doc = await documents.get(WORKFLOW_STEP_STATES_NAMESPACE, `${ID}__00000001`);
      assert.equal(doc.ownerId, 'ada', 'a copy keeps the owner of the epoch it copies');
      assert.equal(await store.removeAll(ID), 2);
      assert.equal(await store.latest(ID), null);
      assert.equal((await store.latest(`${ID}-other`)).epoch, 1, 'another execution stays');
      assert.equal(executionIdOfKey(`${ID}__00000004`), ID);
      assert.equal(executionIdOfKey('no-epoch'), null);
    });
  });
});
