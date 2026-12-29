// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sub-agents working for a person, counted for every server process
 * (#4666): two stores over one document store stand for two workers.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FilesystemDocumentStore } from '../../storage/providers/filesystem/FilesystemDocumentStore.js';
import {
  AdmissionStore,
  POOL_NAMESPACE,
  QUOTA_NAMESPACE
} from '../../services/run/jobs/admission.js';
import {
  DEFAULT_TTL_MS,
  GRACE_MS,
  SUB_AGENT_POOL_SCOPE,
  SubAgentPool,
  WorkingStore,
  ttlOf,
  workingScope
} from '../../services/delegation/workingStore.js';

let baseDir;
let documents;
let clock;
const now = () => clock;

/** A worker: its own count, the shared records. */
const worker = (options = {}) =>
  new WorkingStore({
    store: new AdmissionStore({ documents, now }),
    now,
    shared: () => true,
    ...options
  });

before(() => {
  baseDir = mkdtempSync(path.join(os.tmpdir(), 'working-store-'));
  documents = new FilesystemDocumentStore({ baseDir });
  clock = Date.parse('2026-01-01T00:00:00Z');
});

after(() => rmSync(baseDir, { recursive: true, force: true }));

describe('the sub-agents working for a person, across workers', () => {
  it('holds the cap when two workers take places at once', async () => {
    const [one, two] = [worker(), worker()];
    const outcomes = await Promise.all(
      [0, 1, 2, 3, 4, 5].map(index =>
        (index % 2 ? one : two).take('ada', `sub-${index}`, { cap: 3 })
      )
    );
    assert.equal(outcomes.filter(outcome => outcome.ok).length, 3);
    assert.equal(await one.count('ada'), 3);
    assert.equal(await two.count('ada'), 3);
    assert.equal(one.localCount('ada') + two.localCount('ada'), 3);
    // Another person is not counted with her.
    assert.equal((await one.take('bob', 'sub-b', { cap: 1 })).ok, true);
  });

  it('gives a place back for the other worker to take', async () => {
    const [one, two] = [worker(), worker()];
    assert.equal((await one.take('carl', 'sub-1', { cap: 1 })).ok, true);
    assert.equal((await two.take('carl', 'sub-2', { cap: 1 })).ok, false);
    assert.equal(two.localCount('carl'), 0);
    await one.release('carl', 'sub-1');
    assert.equal((await two.take('carl', 'sub-2', { cap: 1 })).ok, true);
    // Giving back twice, or a place never held, changes nothing.
    await one.release('carl', 'sub-1');
    await one.release('carl', 'sub-9');
    assert.equal(await one.count('carl'), 1);
  });

  it('takes the same run once, however often it asks', async () => {
    const one = worker();
    assert.equal((await one.take('dora', 'sub-1', { cap: 1 })).ok, true);
    assert.deepEqual(await one.take('dora', 'sub-1', { cap: 1 }), { ok: true, count: 1 });
  });

  it('forgets the place of a worker that died, once its time limit is over', async () => {
    const [dead, alive] = [worker(), worker()];
    assert.equal((await dead.take('eve', 'sub-1', { cap: 1, ttlMs: ttlOf(10) })).ok, true);
    assert.equal((await alive.take('eve', 'sub-2', { cap: 1 })).ok, false);
    clock += 10 * 60 * 1000 + GRACE_MS + 1;
    assert.equal(await alive.count('eve'), 0);
    assert.equal((await alive.take('eve', 'sub-2', { cap: 1 })).ok, true);
  });

  it('files the record under the person, beside the run quota, without a name in its key', async () => {
    const one = worker();
    await one.take('frank@example.com', 'sub-1', { cap: 2 });
    const page = await documents.list(QUOTA_NAMESPACE, {
      prefix: `${workingScope('frank@example.com')}__`,
      includeData: true
    });
    assert.equal(page.items.length > 0, true);
    for (const doc of page.items) {
      assert.equal(doc.key.includes('frank'), false);
      assert.equal(doc.ownerId, 'frank@example.com');
      assert.deepEqual(Object.keys(doc.data.subAgents[0]).sort(), ['runId', 'until']);
    }
  });
});

describe('the count without a shared store', () => {
  it('is the count of the process', async () => {
    const one = worker({ shared: () => false });
    assert.equal((await one.take('gil', 'sub-1', { cap: 1 })).ok, true);
    assert.equal((await one.take('gil', 'sub-2', { cap: 1 })).ok, false);
    assert.equal(await one.count('gil'), 1);
    await one.release('gil', 'sub-1');
    assert.equal(await one.count('gil'), 0);
  });

  it('never refuses a sub-agent because the store failed', async () => {
    const broken = {
      transition: async () => {
        throw new Error('disk gone');
      },
      read: async () => {
        throw new Error('disk gone');
      }
    };
    const one = new WorkingStore({ store: broken, now, shared: () => true });
    assert.deepEqual(await one.take('hal', 'sub-1', { cap: 1 }), { ok: true, count: 1 });
    assert.equal((await one.take('hal', 'sub-2', { cap: 1 })).ok, false);
    assert.equal(await one.count('hal'), 1);
  });

  it('counts an entry for the time limit plus a grace period, an hour without one', () => {
    assert.equal(ttlOf(10), 10 * 60 * 1000 + GRACE_MS);
    assert.equal(ttlOf(undefined), DEFAULT_TTL_MS);
    assert.equal(ttlOf(0), DEFAULT_TTL_MS);
  });
});

describe('the sub-agents of the installation and of one model', () => {
  const pool = (options = {}) =>
    new SubAgentPool({
      store: new AdmissionStore({ documents, now }),
      now,
      shared: () => true,
      ...options
    });

  it('holds the caps over two workers, and writes nothing while no cap is set', async () => {
    const a = pool();
    const b = pool();
    assert.deepEqual(await a.take('free-1', { modelId: 'm1' }), { ok: true });
    const store = new AdmissionStore({ documents, now });
    assert.equal((await store.read(POOL_NAMESPACE, SUB_AGENT_POOL_SCOPE)).data, null);

    const caps = { cap: 3, capPerModel: 2 };
    assert.equal((await a.take('p-1', { modelId: 'm1', ...caps })).ok, true);
    assert.equal((await b.take('p-2', { modelId: 'm1', ...caps })).ok, true);
    assert.deepEqual(await a.take('p-3', { modelId: 'm1', ...caps }), {
      ok: false,
      reason: 'per_model'
    });
    assert.equal((await b.take('p-4', { modelId: 'm2', ...caps })).ok, true);
    assert.deepEqual(await a.take('p-5', { modelId: 'm3', ...caps }), {
      ok: false,
      reason: 'installation'
    });
    // The same run takes its place once.
    assert.equal((await a.take('p-1', { modelId: 'm1', ...caps })).ok, true);
    await b.release('p-2');
    assert.equal((await a.take('p-6', { modelId: 'm1', ...caps })).ok, true);
    await Promise.all([a.release('p-1'), b.release('p-4'), a.release('p-6')]);
  });

  it('gives one of two takes at once the last place', async () => {
    const results = await Promise.all([
      pool().take('q-1', { modelId: 'm1', cap: 1 }),
      pool().take('q-2', { modelId: 'm1', cap: 1 })
    ]);
    assert.equal(results.filter(result => result.ok).length, 1);
    clock += DEFAULT_TTL_MS + 1;
    // Entries of a worker that stopped end by themselves.
    assert.equal((await pool().take('q-3', { modelId: 'm1', cap: 1 })).ok, true);
    clock += DEFAULT_TTL_MS + 1;
  });

  it('counts in the process when the store fails', async () => {
    const failing = pool({
      store: {
        transition: async () => {
          throw new Error('storage is down');
        }
      }
    });
    assert.equal((await failing.take('r-1', { cap: 1 })).ok, true);
    assert.deepEqual(await failing.take('r-2', { cap: 1 }), { ok: false, reason: 'installation' });
  });
});
