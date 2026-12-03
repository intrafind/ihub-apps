// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Kill during a scheduled run: the server dies right after the run's write
 * tool wrote, and a new server is started on the same contents directory.
 *
 * The run is picked up by the new start (one worker: every other worker id is
 * of an earlier start, and the boot record shows its process gone) and
 * continues from its journal (`services/run/jobs/resume.js`): the write is on
 * disk without a result, so its outcome is not known and it is never repeated.
 * The counter stays at 1, and the run ends failed with `UNKNOWN_OUTCOME`.
 *
 * A second server started on the same contents directory while the first runs
 * refuses to start, and writes nothing into the run stores.
 *
 * With two workers the kill point ends the worker that ran it: the primary saw
 * its exit and announces it, and a worker that lives picks the run up at its
 * next sweep (the ground `exited`), without a restart of the server, and ends
 * it the same way.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CASE_TIMEOUT_MS,
  COUNTER_WRITE,
  MODELS,
  SETUP_TIMEOUT_MS,
  TOOLS_APP,
  startStack,
  until
} from './harness.mjs';
import { byCodeUnit } from '../golden/byCodeUnit.js';

const CASE = { timeout: CASE_TIMEOUT_MS };

/** The highest epoch of a stored run as the disk holds it, when it is final; otherwise null. */
function finalEpoch(stack, jobRunId) {
  const dir = path.join(stack.contentsPath, 'data', 'run-claims');
  if (!fs.existsSync(dir)) return null;
  const keys = fs
    .readdirSync(dir)
    .filter(name => name.startsWith(`${jobRunId}__`) && /__\d{8}\.json$/.test(name))
    .sort(byCodeUnit);
  if (keys.length === 0) return null;
  const epoch = stack.stored('run-claims', keys.at(-1).slice(0, -'.json'.length));
  return ['done', 'failed', 'cancelled'].includes(epoch?.state) ? epoch : null;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('a scheduled run whose server is killed', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({
        seed: { features: { chatPersistence: true, scheduledTasks: true } },
        killPoint: 'e2e-counter-after-write'
      });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test(
    'the write is not repeated: the counter stays at 1, the run ends with UNKNOWN_OUTCOME',
    CASE,
    async () => {
      const api = await stack.api();
      const created = await api.post('/api/scheduled-tasks', {
        name: 'Counter',
        instructions: `e2e-tool:${COUNTER_WRITE}:{"key":"scheduled"}`,
        appId: TOOLS_APP,
        modelId: MODELS.tools,
        schedule: { type: 'manual' },
        notify: 'never'
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const taskId = created.body.id;
      const started = await api.post(`/api/scheduled-tasks/${taskId}/_run`, {});
      assert.equal(started.status, 202, JSON.stringify(started.body));
      const runId = started.body.id;

      await stack.waitKilledAt('e2e-counter-after-write');
      assert.equal(stack.counter.count('scheduled'), 1);

      await stack.restart();
      const again = await stack.api();
      let run = null;
      await until(
        async () => {
          const response = await again.get(`/api/scheduled-tasks/${taskId}/runs/${runId}`);
          run = response.body?.run || response.body;
          return run?.status === 'failed';
        },
        { what: 'the run to end', detail: () => JSON.stringify(run) }
      );
      assert.equal(run.reason?.code, 'UNKNOWN_OUTCOME');
      // The task lets go of the run, and the stored run ends, right after the
      // run's own record (three writes): wait for both.
      let task = null;
      await until(
        async () => {
          task = (await again.get(`/api/scheduled-tasks/${taskId}`)).body;
          return (task?.activeRun ?? null) === null && finalEpoch(stack, `${taskId}.${runId}`);
        },
        { what: 'the task and the stored run to end', detail: () => JSON.stringify(task) }
      );
      // A later sweep and a tick of the scheduler start nothing.
      assert.equal(finalEpoch(stack, `${taskId}.${runId}`).endState?.code, 'UNKNOWN_OUTCOME');
      assert.equal(stack.counter.count('scheduled'), 1);
    }
  );

  test('a second server on the same contents directory refuses to start', CASE, async () => {
    // Every file of the run stores, with its size and time: a boot scan, a
    // sweep or an admission write of the second server would change one.
    const stores = ['run-jobs', 'run-claims', 'run-admission', 'run-pools'];
    const listing = () =>
      stores.flatMap(store => {
        const dir = path.join(stack.contentsPath, 'data', store);
        if (!fs.existsSync(dir)) return [];
        return fs
          .readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter(entry => entry.isFile())
          .map(entry => {
            const file = path.join(entry.parentPath, entry.name);
            const stat = fs.statSync(file);
            return `${path.relative(stack.contentsPath, file)} ${stat.size} ${stat.mtimeMs}`;
          })
          .sort(byCodeUnit);
      });
    // Whether the first server is done with run-admission and run-pools.
    const admissionSettled = () => {
      for (const [store, field] of [
        ['run-admission', 'entries'],
        ['run-pools', 'slots']
      ]) {
        const dir = path.join(stack.contentsPath, 'data', store);
        if (!fs.existsSync(dir)) continue;
        const entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
        // A write in flight: its temporary file or its compare-and-set lock.
        if (
          entries.some(e => e.isFile() && (e.name.startsWith('.tmp_') || e.name.endsWith('.lock')))
        ) {
          return false;
        }
        const versions = new Map();
        for (const name of fs.readdirSync(dir)) {
          const match = /^(.+)__(\d+)\.json$/.exec(name);
          if (!match) continue;
          versions.set(match[1], [...(versions.get(match[1]) || []), name].sort(byCodeUnit));
        }
        for (const names of versions.values()) {
          // More than two: the prune after the last write has not run yet.
          if (names.length > 2) return false;
          let data = null;
          try {
            data = JSON.parse(fs.readFileSync(path.join(dir, names.at(-1)), 'utf8')).data;
          } catch {
            return false;
          }
          if ((data?.[field] || []).length > 0) return false;
        }
      }
      return true;
    };
    // The run of the first case shows failed before the first server gave
    // back its place: the release of its slot and the removal of its quota
    // entry (with the prune of the older versions) come after the run's own
    // record. A listing taken in between sees the first server's writes, not
    // the second's. So the listing is taken once that is done: no record of
    // run-admission or run-pools names a run, every record is down to its
    // two versions, no write is half done, and two looks in a row agree.
    let previous = null;
    const before = await until(
      () => {
        const now = listing();
        const settled =
          admissionSettled() && previous !== null && now.join('\n') === previous.join('\n');
        previous = now;
        return settled ? now : null;
      },
      { what: 'the first server to finish its writes', detail: () => `\n${previous?.join('\n')}` }
    );
    assert.ok(before.length > 0, 'the first case left records to compare');
    const second = spawn(process.execPath, ['server.js'], {
      cwd: path.join(ROOT, 'server'),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        WORKERS: '1',
        CONTENTS_DIR: stack.contentsDir,
        HOST: '127.0.0.1',
        PORT: '0'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    second.stdout.on('data', chunk => (output += chunk));
    second.stderr.on('data', chunk => (output += chunk));
    const code = await new Promise(resolve => second.once('exit', resolve));
    assert.equal(code, 1, output.slice(-2000));
    assert.match(output, /Another iHub server uses this contents directory/);
    assert.deepEqual(
      listing(),
      before,
      'it wrote nothing into run-jobs, run-claims, run-admission or run-pools'
    );
    assert.equal(stack.running, true, 'the first server still runs');
  });
});

describe('a scheduled run whose worker is killed, with two workers', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({
        workers: 2,
        seed: { features: { chatPersistence: true, scheduledTasks: true } },
        killPoint: 'e2e-counter-after-write'
      });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test('another worker picks it up and does not repeat the write', CASE, async () => {
    const api = await stack.api();
    const created = await api.post('/api/scheduled-tasks', {
      name: 'Counter',
      instructions: `e2e-tool:${COUNTER_WRITE}:{"key":"two-workers"}`,
      appId: TOOLS_APP,
      modelId: MODELS.tools,
      schedule: { type: 'manual' },
      notify: 'never'
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const taskId = created.body.id;
    const started = await api.post(`/api/scheduled-tasks/${taskId}/_run`, {});
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.id;

    await stack.waitKilledAt('e2e-counter-after-write');
    assert.equal(stack.counter.count('two-workers'), 1);
    assert.equal(stack.running, true, 'the primary lives');
    await stack.healthy();

    let run = null;
    await until(
      async () => {
        const response = await api.get(`/api/scheduled-tasks/${taskId}/runs/${runId}`);
        run = response.body?.run || response.body;
        return run?.status === 'failed';
      },
      { what: 'the run to be settled by a sweep', detail: () => JSON.stringify(run) }
    );
    assert.equal(run.reason?.code, 'UNKNOWN_OUTCOME');
    assert.equal(stack.counter.count('two-workers'), 1);
  });
});
