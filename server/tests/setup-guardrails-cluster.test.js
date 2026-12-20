// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An update whose guardrails.json could not be written, in a cluster: the
 * primary runs setup, the workers run none. Every worker, a replacement for
 * one that died too, must load the shipped secrets guardrail switched off, and
 * the next start writes the file and the workers then read it.
 *
 * Run: node --test server/tests/setup-guardrails-cluster.test.js
 */
import cluster from 'node:cluster';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-guardrails-')));
const DEFAULTS = path.join(ROOT, 'server', 'defaults', 'config');
fsSync.mkdirSync(DEFAULTS, { recursive: true });
fsSync.writeFileSync(path.join(DEFAULTS, 'platform.json'), '{}');
const SHIPPED = fsSync.readFileSync(
  new URL('../defaults/config/guardrails.json', import.meta.url),
  'utf8'
);
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';
delete process.env.IHUB_GUARDRAILS_UPDATE_PENDING;

const { performInitialSetup } = await import('../utils/setupUtils.js');
const { workerEnv } = await import('../startup/primary.js');

const CONTENTS = path.join(ROOT, 'contents');
const WORKER = fileURLToPath(new URL('./fixtures/guardrails-cluster/worker.js', import.meta.url));

cluster.setupPrimary({ exec: WORKER, silent: true });

/** Fork a worker the way the primary does and return the guardrails it loaded. */
function forkWorker(workerIndex, { respawn = false } = {}) {
  return new Promise((resolve, reject) => {
    const worker = cluster.fork(workerEnv(workerIndex, { workerCount: 2, respawn }));
    let report = null;
    worker.on('message', message => {
      report = message;
    });
    worker.on('error', reject);
    worker.on('exit', code => {
      if (report) resolve(report.guardrails);
      else reject(new Error(`worker ${workerIndex} exited with ${code} and no report`));
    });
  });
}

const enabledOf = (guardrails, id) => guardrails.find(g => g.id === id)?.enabled;

describe('a failed guardrails update in a cluster', () => {
  afterEach(() => fsSync.writeFileSync(path.join(DEFAULTS, 'guardrails.json'), SHIPPED));
  after(() => fsSync.rmSync(ROOT, { recursive: true, force: true }));

  it('keeps the secrets guardrail off in every worker until the next start writes it', async () => {
    // An existing installation that gets guardrails.json with an update.
    await fs.mkdir(path.join(CONTENTS, 'config'), { recursive: true });
    await fs.writeFile(path.join(CONTENTS, 'config', 'platform.json'), '{}');

    // The update's adjustment fails: no file is written.
    await fs.writeFile(path.join(DEFAULTS, 'guardrails.json'), '{ not json');
    await performInitialSetup();
    await assert.rejects(fs.access(path.join(CONTENTS, 'config', 'guardrails.json')), {
      code: 'ENOENT'
    });

    // The first workers and a replacement for one that died.
    for (const [index, respawn] of [
      [0, false],
      [1, false],
      [0, true]
    ]) {
      const guardrails = await forkWorker(index, { respawn });
      assert.equal(
        enabledOf(guardrails, 'installation-secrets'),
        false,
        `worker ${index}${respawn ? ' (replacement)' : ''} turned the secrets guardrail on`
      );
    }

    // The next start retries and writes the file with the guardrail off.
    await fs.writeFile(path.join(DEFAULTS, 'guardrails.json'), SHIPPED);
    await performInitialSetup();
    assert.equal(workerEnv(0, { workerCount: 2 }).IHUB_GUARDRAILS_UPDATE_PENDING, '');
    const guardrails = await forkWorker(0);
    assert.equal(enabledOf(guardrails, 'installation-secrets'), false);
    assert.equal(enabledOf(guardrails, 'personal-data'), false);
  });

  it('a new installation still gets the secrets guardrail on in its workers', async () => {
    await fs.rm(CONTENTS, { recursive: true, force: true });
    await performInitialSetup();
    const guardrails = await forkWorker(1);
    assert.equal(enabledOf(guardrails, 'installation-secrets'), true);
  });
});
