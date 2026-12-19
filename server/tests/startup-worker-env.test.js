// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The environment the primary forks a worker with (`startup/primary.js`):
 * the flag of a forced start reaches only the first fork of worker 0, which
 * writes the `force_boot` audit entry once per start.
 *
 * Run: node --test server/tests/startup-worker-env.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workerEnv } from '../startup/primary.js';

describe('the environment of a forked worker', () => {
  const env = { IHUB_BOOT_FORCED: '1' };

  it('the first fork of worker 0 carries the flag of a forced start', () => {
    assert.deepEqual(workerEnv(0, { workerCount: 3, env }), {
      WORKER_INDEX: '0',
      WORKERS: '3',
      IHUB_BOOT_FORCED: '1',
      IHUB_GUARDRAILS_UPDATE_PENDING: ''
    });
  });

  it('every worker, a replacement too, learns that the guardrails update is pending', () => {
    const pending = { IHUB_GUARDRAILS_UPDATE_PENDING: '1' };
    for (const [index, respawn] of [
      [0, false],
      [1, false],
      [0, true]
    ]) {
      assert.equal(
        workerEnv(index, { workerCount: 2, respawn, env: pending }).IHUB_GUARDRAILS_UPDATE_PENDING,
        '1'
      );
    }
  });

  it('a respawned worker 0 and the other workers do not, so the start is audited once', () => {
    assert.equal(workerEnv(0, { workerCount: 3, respawn: true, env }).IHUB_BOOT_FORCED, '');
    assert.equal(workerEnv(1, { workerCount: 3, env }).IHUB_BOOT_FORCED, '');
  });

  it('a start that was not forced gives no worker the flag', () => {
    assert.equal(workerEnv(0, { workerCount: 3, env: {} }).IHUB_BOOT_FORCED, '');
  });
});
