// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The boot record (`services/run/jobs/processRegister.js`): one server per
 * contents directory. A start probes the previous record when it can (same
 * host, same PID namespace, a pid that is neither 1 nor its own) and observes
 * `renewSeq` for 30 s otherwise; `IHUB_FORCE_BOOT=1` overrides a refusal for
 * one start. An epoch of an earlier start is held by a process that ended
 * when its pid is gone (or was given to a process of this start), or when its
 * record cannot be probed.
 *
 * Run: node --test server/tests/run/jobs/processRegister.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  BootRefusedError,
  OBSERVE_MS,
  canProbe,
  earlierWorkerState,
  isOtherBoot,
  listBootRecords,
  readBootMarker,
  readPidNamespace,
  recordFileName,
  registerBoot
} from '../../../services/run/jobs/processRegister.js';

const SELF = { hostname: 'host-a', pidNs: 'pid:[4026531836]', pid: 5000 };

let root;
let dir;
let counter = 0;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-run-boots-'));
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  counter += 1;
  dir = path.join(root, String(counter));
});

/** A fake clock for the observation: `sleep` moves it and may change the record. */
function observation({ onSleep } = {}) {
  let now = 1_000_000;
  const slept = [];
  return {
    now: () => now,
    slept,
    sleep: async ms => {
      slept.push(ms);
      now += ms;
      await onSleep?.(now);
    }
  };
}

function writeRecord(seq, record) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, recordFileName(seq));
  fs.writeFileSync(file, JSON.stringify({ v: 1, seq, renewSeq: 0, ...record }));
  return file;
}

function register(options = {}) {
  const warnings = [];
  const clock = options.clock || observation();
  return {
    warnings,
    clock,
    result: registerBoot({
      dir,
      ...SELF,
      now: clock.now,
      sleep: clock.sleep,
      probe: () => false,
      log: { info: () => {}, warn: message => warnings.push(message) },
      ...options
    })
  };
}

/** A real process this test can end, for a pid that is alive. */
function helperProcess() {
  // Alive until killed: it waits on a timer far in the future.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2 ** 30)'], {
    stdio: 'ignore'
  });
  return child;
}

describe('a start registers itself', () => {
  it('creates the first record create-only, renews it, and marks it ended at a clean shutdown', async () => {
    const { result } = register();
    const boot = await result;
    assert.equal(boot.seq, 1);
    assert.match(boot.bootId, /^[0-9a-f]{12}$/);
    assert.equal(boot.record.pidNs, SELF.pidNs);
    boot.renew();
    assert.equal(JSON.parse(fs.readFileSync(boot.file, 'utf8')).renewSeq, 1);
    boot.markEnded();
    assert.ok(JSON.parse(fs.readFileSync(boot.file, 'utf8')).ended);
  });

  it('after a clean shutdown the next start goes on at once', async () => {
    writeRecord(1, { bootId: 'old', ...SELF, pid: 4000, ended: '2026-01-01T00:00:00Z' });
    const { result, clock } = register();
    const boot = await result;
    assert.equal(boot.seq, 2);
    assert.equal(boot.how, 'ended');
    assert.deepEqual(clock.slept, []);
  });

  it('refuses at once when the record of this host and namespace names a live pid', async () => {
    const child = helperProcess();
    try {
      const file = writeRecord(1, { bootId: 'old', ...SELF, pid: child.pid });
      const { result, clock } = register({ probe: undefined });
      await assert.rejects(result, error => {
        assert.ok(error instanceof BootRefusedError);
        assert.match(error.message, new RegExp(`process ${child.pid}`));
        assert.ok(error.message.includes(file));
        return true;
      });
      assert.deepEqual(clock.slept, [], 'no wait');
      assert.equal(listBootRecords(dir).length, 1, 'nothing written');
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('goes on at once when that pid is gone (after kill -9), and creates the next record', async () => {
    writeRecord(1, { bootId: 'old', ...SELF, pid: 4000 });
    const { result, clock } = register({ probe: () => false });
    const boot = await result;
    assert.equal(boot.seq, 2);
    assert.equal(boot.how, 'probe');
    assert.deepEqual(clock.slept, []);
  });

  it('observes a record of another host: a moving renewSeq refuses the start', async () => {
    const file = writeRecord(1, { bootId: 'old', ...SELF, hostname: 'host-b', pid: 4000 });
    const clock = observation({
      onSleep: () => {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...record, renewSeq: record.renewSeq + 1 }));
      }
    });
    await assert.rejects(register({ clock }).result, /keeps being renewed/);
  });

  it('a record with pid 1 of another namespace (two containers) is observed, not probed', async () => {
    let probed = 0;
    const probe = () => {
      probed += 1;
      return true;
    };
    // Moving: refused.
    const file = writeRecord(1, { bootId: 'c1', ...SELF, pidNs: 'pid:[1111]', pid: 1 });
    const moving = observation({
      onSleep: () => {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...record, renewSeq: record.renewSeq + 1 }));
      }
    });
    await assert.rejects(register({ clock: moving, probe }).result, BootRefusedError);
    // Standing (the predecessor is gone): the start goes on after 30 s, with a warning.
    const standing = observation();
    const { result, warnings } = register({ clock: standing, probe });
    const boot = await result;
    assert.equal(boot.seq, 2);
    assert.equal(boot.how, 'observe');
    assert.equal(
      standing.slept.reduce((sum, ms) => sum + ms, 0),
      OBSERVE_MS
    );
    assert.equal(warnings.length, 1);
    assert.equal(probed, 0, 'pid 1 of another namespace is never probed');
  });

  it('IHUB_FORCE_BOOT=1 lets a start that would be refused go on, logged and recorded', async () => {
    const child = helperProcess();
    try {
      writeRecord(1, { bootId: 'old', ...SELF, pid: child.pid });
      const { result, warnings } = register({ probe: undefined, force: true });
      const boot = await result;
      assert.equal(boot.forced, true);
      assert.equal(JSON.parse(fs.readFileSync(boot.file, 'utf8')).forced, true);
      assert.match(warnings[0], /IHUB_FORCE_BOOT=1/);
      assert.ok(warnings[0].includes(recordFileName(1)));
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('two starts at the same moment: the second create fails and refuses', async () => {
    fs.mkdirSync(dir, { recursive: true });
    const first = await register().result;
    // A start that read the listing before the first created its record.
    const original = fs.readdirSync;
    let calls = 0;
    fs.readdirSync = (...args) => {
      calls += 1;
      // The listing seen before the first record existed.
      return calls === 1 ? [] : original(...args);
    };
    try {
      await assert.rejects(register().result, /same moment/);
    } finally {
      fs.readdirSync = original;
    }
    assert.equal(first.seq, 1);
  });

  it('reads the PID namespace on Linux and names other platforms `host`', () => {
    assert.equal(readPidNamespace({ platform: 'darwin' }), 'host');
    assert.equal(readPidNamespace({ platform: 'linux', readlink: () => 'pid:[42]' }), 'pid:[42]');
    assert.equal(
      readPidNamespace({
        platform: 'linux',
        readlink: () => {
          throw new Error('EACCES');
        }
      }),
      undefined
    );
  });

  it('probes only the same host and namespace, never pid 1 or its own pid', () => {
    assert.equal(canProbe({ ...SELF, pid: 42 }, SELF), true);
    assert.equal(canProbe({ ...SELF, pid: 1 }, SELF), false);
    assert.equal(canProbe({ ...SELF }, SELF), false, 'own pid');
    assert.equal(canProbe({ ...SELF, pid: 42, hostname: 'other' }, SELF), false);
    assert.equal(canProbe({ ...SELF, pid: 42, pidNs: undefined }, SELF), false);
  });
});

describe('a reboot and a copied contents directory', () => {
  const BOOT = { bootMarker: 'boot-now' };

  it('a record of an earlier boot of this machine names a pid that is gone, whatever holds it now', async () => {
    writeRecord(1, { bootId: 'old', ...SELF, pid: 4000, bootMarker: 'boot-before' });
    const { result, clock } = register({ ...BOOT, probe: () => true });
    const boot = await result;
    assert.equal(boot.seq, 2);
    assert.equal(boot.how, 'reboot');
    assert.deepEqual(clock.slept, [], 'no wait');
    assert.equal(boot.record.bootMarker, 'boot-now');
  });

  it('a record of the same boot whose pid is alive is still refused', async () => {
    writeRecord(1, {
      bootId: 'old',
      ...SELF,
      pid: 4000,
      bootMarker: 'boot-now',
      contentsDir: path.resolve(dir, '..', '..')
    });
    const { result } = register({
      ...BOOT,
      contentsDir: path.resolve(dir, '..', '..'),
      probe: () => true
    });
    await assert.rejects(result, BootRefusedError);
  });

  it('a record copied with the contents directory from another path is not probed and does not refuse', async () => {
    writeRecord(1, {
      bootId: 'old',
      ...SELF,
      pid: 4000,
      bootMarker: 'boot-now',
      contentsDir: '/somewhere/else/contents'
    });
    let probed = 0;
    const { result, warnings } = register({
      ...BOOT,
      contentsDir: '/here/contents',
      probe: () => {
        probed += 1;
        return true;
      }
    });
    const boot = await result;
    assert.equal(boot.seq, 2);
    assert.equal(probed, 0, 'the pid of the original server is never probed');
    assert.equal(boot.record.contentsDir, '/here/contents');
    assert.match(warnings[0], /another contents directory/);
  });

  it('an epoch of an earlier boot or of a copied directory is ended, though its pid is alive', () => {
    const records = [
      { record: { bootId: 'rebooted', ...SELF, pid: 4000, bootMarker: 'boot-before' } },
      { record: { bootId: 'copied', ...SELF, pid: 4000, contentsDir: '/elsewhere' } }
    ];
    const self = { ...SELF, bootMarker: 'boot-now', contentsDir: '/here' };
    for (const bootId of ['rebooted', 'copied']) {
      assert.equal(
        earlierWorkerState(`${bootId}:0:4001`, {
          currentBootId: 'now',
          records,
          self,
          probe: () => true
        }),
        'ended',
        bootId
      );
    }
  });

  it('reads the boot id on Linux and the boot time in minutes elsewhere, with a tolerance', () => {
    assert.equal(readBootMarker({ platform: 'linux', readFile: () => 'abc-123\n' }), 'abc-123');
    assert.equal(
      readBootMarker({ platform: 'darwin', now: () => 600_000, uptime: () => 60 }),
      't:9'
    );
    assert.equal(isOtherBoot('t:100', 't:101'), false, 'clock jitter');
    assert.equal(isOtherBoot('t:100', 't:200'), true);
    assert.equal(isOtherBoot('a', 'b'), true);
    assert.equal(isOtherBoot(undefined, 'b'), false, 'an older record');
  });
});

describe('an epoch of an earlier start', () => {
  const records = [
    { record: { bootId: 'here', ...SELF, pid: 4000 } },
    { record: { bootId: 'elsewhere', ...SELF, hostname: 'host-b', pid: 4000 } }
  ];

  it('is held by a process that ended when its pid is gone on this host', () => {
    const state = pid => probe =>
      earlierWorkerState(`here:0:${pid}`, {
        currentBootId: 'now',
        records,
        self: SELF,
        probe
      });
    assert.equal(
      state(4001)(() => false),
      'ended'
    );
    assert.equal(
      state(4001)(() => true),
      'alive',
      'a worker left behind by a killed primary'
    );
  });

  it('a pid the system gave to a process of this start counts as ended', () => {
    assert.equal(
      earlierWorkerState('here:0:4001', {
        currentBootId: 'now',
        records,
        self: SELF,
        currentPids: new Set([4001]),
        probe: () => true
      }),
      'ended'
    );
  });

  it('a live helper keeps it running; once the helper ended it is settled', async () => {
    const child = helperProcess();
    const workerId = `here:0:${child.pid}`;
    const state = () => earlierWorkerState(workerId, { currentBootId: 'now', records, self: SELF });
    assert.equal(state(), 'alive');
    child.kill('SIGKILL');
    await new Promise(resolve => child.once('exit', resolve));
    assert.equal(state(), 'ended');
  });

  it('a record that cannot be probed (another host, no record): the check of this start stands in', () => {
    assert.equal(
      earlierWorkerState('elsewhere:0:4001', {
        currentBootId: 'now',
        records,
        self: SELF,
        probe: () => true
      }),
      'ended'
    );
    assert.equal(
      earlierWorkerState('pruned:0:4001', { currentBootId: 'now', records, self: SELF }),
      'ended'
    );
    assert.equal(
      earlierWorkerState('now:0:4001', { currentBootId: 'now', records, self: SELF }),
      'current'
    );
  });
});
