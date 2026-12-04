// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One boot record per server start, so that a start can tell whether the
 * server before it on the same contents directory is gone, and so that a
 * later start can tell which held runs belong to an earlier one (#3777).
 *
 * The process that `server.js` starts first (the cluster primary, or the
 * single process with `WORKERS=1`) creates `contents/data/run-boots/<seq>.json`
 * create-only, before any worker is forked and before anything is written to
 * the run stores:
 *
 *     { bootId, seq, pid, pidNs?, bootMarker?, contentsDir?, hostname, startedAt,
 *       renewSeq, ended?, forced? }
 *
 * Its workers get the boot id as `BOOT_ID`; a worker id is
 * `<bootId>:<workerIndex>:<pid>` (`JobStore.workerIdOf`).
 *
 * Before it creates its own record, the booting process reads the highest
 * one. A record its owner marked `ended` (a clean shutdown) lets the start
 * through. Otherwise:
 *
 * - **Probe.** A pid says something only inside its PID namespace and only
 *   until the machine restarts. When the record carries the hostname, the
 *   `pidNs` and the contents directory (`contentsDir`, a real path) of the
 *   booting process and its pid is neither 1 nor the booting process's own,
 *   the `bootMarker` decides first: a record of an earlier boot of this
 *   machine (Linux: `/proc/sys/kernel/random/boot_id`; elsewhere the boot
 *   time in minutes, give or take two) names a process that is gone, whatever
 *   holds its pid now. Otherwise `process.kill(pid, 0)` decides: a live pid
 *   refuses the start with a message that names the pid and the file; a pid
 *   that is gone lets it through. A record without `bootMarker` or
 *   `contentsDir` (written by an older start) is probed as before.
 * - **Observe.** In every other case (another hostname, another or no
 *   `pidNs`, pid 1, the own pid, a record copied with the contents directory
 *   from another path) the booting process watches `renewSeq`, which
 *   the owner rewrites every 10 s, for 30 s on its own clock: when it moves the
 *   start is refused, otherwise it goes on with a warning.
 *
 * What stays undetected: an instance frozen as a whole (a paused container, a
 * suspended machine) for longer than those 30 s that continues afterwards, and
 * several hosts on one contents directory, which are not supported.
 *
 * `IHUB_FORCE_BOOT=1` lets a start that would be refused go on, for one start:
 * it logs a warning naming the record it overrode, marks its own record
 * `forced`, and the first worker writes an audit entry.
 *
 * Nothing in a record is personal: a pid, a host name and times.
 *
 * @module services/run/jobs/processRegister
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getContentsPath } from '../../../utils/contentsPath.js';

/** The primary announces a worker id whose process exited (the hint). */
export const BUS_WORKER_EXITED = 'run-jobs:worker-exited';
/** A worker asks the primary for the worker ids of this start that ended (the authority). */
export const BUS_ENDED_WORKERS = 'run-jobs:ended-workers';
/** The hint to the holder of a run that a stop was requested (the marker is the authority). */
export const BUS_STOP = 'run-jobs:stop';
/**
 * A run was put back in the queue (a shutdown released it): the other workers
 * look at the queue now instead of at their next sweep. Only the hint; the
 * queue is the admission records.
 */
export const BUS_QUEUED = 'run-jobs:queued';

/** How long a booting process watches a record it cannot probe. */
export const OBSERVE_MS = 30_000;
/** How often the owner of a record rewrites `renewSeq`. */
export const RENEW_MS = 10_000;
/** How often the observation reads the record again. */
export const OBSERVE_POLL_MS = 1_000;
/** Records kept; older ones are removed by the start that creates a new one. */
export const KEEP_RECORDS = 20;

const RECORD_NAME = /^(\d{10})\.json$/;

/** The directory of the boot records of a contents directory. */
export function bootDirectory() {
  return getContentsPath('data', 'run-boots');
}

/**
 * The identity of this process's PID namespace: the target of
 * `/proc/self/ns/pid` on Linux, `host` on a platform without PID namespaces,
 * undefined when the link cannot be read.
 *
 * @param {Object} [options]
 * @param {string} [options.platform]
 * @param {(p: string) => string} [options.readlink]
 * @returns {string|undefined}
 */
export function readPidNamespace({ platform = process.platform, readlink = fs.readlinkSync } = {}) {
  if (platform !== 'linux') return 'host';
  try {
    return String(readlink('/proc/self/ns/pid'));
  } catch {
    return undefined;
  }
}

/** How far two boot times (in minutes) may differ for the same boot. */
export const BOOT_MINUTES_TOLERANCE = 2;

/**
 * What tells this boot of the machine from the one before: the kernel's boot
 * id on Linux, else `t:<boot time in minutes>` (from the uptime), undefined
 * when neither can be read.
 *
 * @param {Object} [options]
 * @param {string} [options.platform]
 * @param {(p: string, enc: string) => string} [options.readFile]
 * @param {() => number} [options.now]
 * @param {() => number} [options.uptime] - Seconds
 * @returns {string|undefined}
 */
export function readBootMarker({
  platform = process.platform,
  readFile = fs.readFileSync,
  now = Date.now,
  uptime = os.uptime
} = {}) {
  if (platform === 'linux') {
    try {
      const id = String(readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
      if (id) return id;
    } catch {
      // Fall back to the boot time.
    }
  }
  try {
    const seconds = Number(uptime());
    if (!Number.isFinite(seconds)) return undefined;
    return `t:${Math.round((now() - seconds * 1000) / 60_000)}`;
  } catch {
    return undefined;
  }
}

/**
 * Whether two boot markers name different boots of the machine. Unknown
 * (either missing): false, so that an older record is judged as before.
 */
export function isOtherBoot(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const minutes = marker => (/^t:-?\d+$/.test(marker) ? Number(marker.slice(2)) : null);
  const ma = minutes(a);
  const mb = minutes(b);
  if (ma !== null && mb !== null) return Math.abs(ma - mb) > BOOT_MINUTES_TOLERANCE;
  return a !== b;
}

/** The real path of a directory, or its resolved path when it cannot be read. */
export function realDirectory(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** The contents directory a boot directory (`<contents>/data/run-boots`) belongs to. */
export function contentsDirectoryOf(dir) {
  return realDirectory(path.resolve(dir, '..', '..'));
}

/**
 * Whether a record was written for another contents directory than this
 * one (a copy of the directory). Unknown (either missing): false.
 */
export function isOtherDirectory(record, self) {
  return (
    typeof record?.contentsDir === 'string' &&
    typeof self?.contentsDir === 'string' &&
    record.contentsDir !== self.contentsDir
  );
}

/**
 * Whether a record that names this host and PID namespace was written in an
 * earlier boot of the machine: its pid is gone, whatever holds it now.
 */
export function isEarlierBoot(record, self) {
  return (
    Boolean(record) &&
    record.hostname === self.hostname &&
    typeof record.pidNs === 'string' &&
    record.pidNs === self.pidNs &&
    isOtherBoot(record.bootMarker, self.bootMarker)
  );
}

/**
 * This process as a boot record sees it.
 *
 * @param {Object} [options]
 * @param {number} [options.pid]
 * @param {string} [options.dir] - The boot directory
 * @returns {{hostname: string, pidNs?: string, pid: number, bootMarker?: string, contentsDir: string}}
 */
export function selfIdentity({ pid = process.pid, dir = bootDirectory() } = {}) {
  return {
    hostname: os.hostname(),
    pidNs: readPidNamespace(),
    pid,
    bootMarker: readBootMarker(),
    contentsDir: contentsDirectoryOf(dir)
  };
}

/** Whether a process with this pid exists on this host (EPERM: it does). */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** The file name of record `seq`. */
export function recordFileName(seq) {
  return `${String(seq).padStart(10, '0')}.json`;
}

/**
 * The boot records of a directory, ascending.
 *
 * @param {string} dir
 * @returns {Array<{seq: number, file: string, record: Object|null}>}
 */
export function listBootRecords(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const out = [];
  for (const name of names) {
    const match = RECORD_NAME.exec(name);
    if (!match) continue;
    const file = path.join(dir, name);
    out.push({ seq: Number(match[1]), file, record: readRecord(file) });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

function readRecord(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Whether a record can be probed by this process: same host, same PID
 * namespace (both known), the same contents directory (when both are known),
 * and a pid that is neither 1 nor this process's own.
 *
 * @param {Object} record
 * @param {{hostname: string, pidNs?: string, pid: number, contentsDir?: string}} self
 * @returns {boolean}
 */
export function canProbe(record, self) {
  return (
    Boolean(record) &&
    !isOtherDirectory(record, self) &&
    record.hostname === self.hostname &&
    typeof record.pidNs === 'string' &&
    typeof self.pidNs === 'string' &&
    record.pidNs === self.pidNs &&
    Number.isInteger(record.pid) &&
    record.pid !== 1 &&
    record.pid !== self.pid
  );
}

/** A start that may not go on. */
export class BootRefusedError extends Error {
  constructor(message, { file, pid } = {}) {
    super(message);
    this.name = 'BootRefusedError';
    this.code = 'BOOT_REFUSED';
    this.file = file;
    this.pid = pid;
  }
}

const sleepFor = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Decide whether the server of the highest record is gone.
 *
 * @returns {Promise<{verdict: 'ended'|'gone'|'alive'|'moving'|'still', how: string}>}
 */
async function judge(previous, self, { probe, now, sleep, observeMs, pollMs }) {
  const record = previous.record;
  if (!record) return { verdict: 'gone', how: 'unreadable' };
  if (record.ended) return { verdict: 'ended', how: 'ended' };
  if (canProbe(record, self)) {
    if (isEarlierBoot(record, self)) return { verdict: 'gone', how: 'reboot' };
    return probe(record.pid)
      ? { verdict: 'alive', how: 'probe' }
      : { verdict: 'gone', how: 'probe' };
  }
  const first = record.renewSeq;
  const start = now();
  while (now() - start < observeMs) {
    await sleep(pollMs);
    const current = readRecord(previous.file);
    if (current?.ended) return { verdict: 'ended', how: 'observe' };
    if (current && current.renewSeq !== first) return { verdict: 'moving', how: 'observe' };
  }
  return { verdict: 'still', how: 'observe' };
}

/**
 * A boot record this process created and keeps.
 */
export class BootRegistration {
  constructor({ dir, seq, file, record, previous, how, now }) {
    this.dir = dir;
    this.seq = seq;
    this.file = file;
    this.record = record;
    /** The record before this one, as it was read, or null. */
    this.previous = previous;
    /** How the previous record was judged: `none`, `ended`, `reboot`, `probe`, `observe`, `forced`. */
    this.how = how;
    this._now = now;
    this._timer = null;
  }

  get bootId() {
    return this.record.bootId;
  }

  get forced() {
    return this.record.forced === true;
  }

  _write() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.record, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** Rewrite `renewSeq` now. */
  renew() {
    if (this.record.ended) return;
    this.record = { ...this.record, renewSeq: (this.record.renewSeq || 0) + 1 };
    this._write();
  }

  /**
   * Rewrite `renewSeq` every `renewMs`, so that a start that cannot probe this
   * process sees it alive.
   */
  startRenewal(renewMs = RENEW_MS) {
    this.stopRenewal();
    this._timer = setInterval(() => {
      try {
        this.renew();
      } catch {
        // The next renewal tries again; a start that observes sees it stand still.
      }
    }, renewMs);
    this._timer.unref?.();
  }

  stopRenewal() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  /** A clean shutdown: the next start does not wait. Synchronous, for `process.on('exit')`. */
  markEnded() {
    this.stopRenewal();
    if (this.record.ended) return;
    this.record = { ...this.record, ended: new Date(this._now()).toISOString() };
    try {
      this._write();
    } catch {
      // The next start probes or observes instead.
    }
  }
}

/**
 * Register this server start, or refuse it.
 *
 * @param {Object} [options]
 * @param {string} [options.dir] - Default: `contents/data/run-boots`
 * @param {string} [options.hostname]
 * @param {number} [options.pid]
 * @param {string} [options.pidNs]
 * @param {string} [options.bootMarker] - {@link readBootMarker}
 * @param {string} [options.contentsDir] - The real path of the contents directory
 * @param {boolean} [options.force] - `IHUB_FORCE_BOOT=1`
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {(pid: number) => boolean} [options.probe]
 * @param {number} [options.observeMs]
 * @param {number} [options.pollMs]
 * @param {Object} [options.log] - `{ info, warn }`
 * @returns {Promise<BootRegistration>}
 * @throws {BootRefusedError}
 */
export async function registerBoot({
  dir = bootDirectory(),
  hostname = os.hostname(),
  pid = process.pid,
  pidNs = readPidNamespace(),
  bootMarker = readBootMarker(),
  contentsDir,
  force = false,
  now = Date.now,
  sleep = sleepFor,
  probe = isPidAlive,
  observeMs = OBSERVE_MS,
  pollMs = OBSERVE_POLL_MS,
  log = { info: () => {}, warn: () => {} }
} = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const ownDir = contentsDir ?? contentsDirectoryOf(dir);
  const self = { hostname, pidNs, pid, bootMarker, contentsDir: ownDir };
  const records = listBootRecords(dir);
  const previous = records.length > 0 ? records[records.length - 1] : null;
  let how = 'none';
  let forced = false;
  if (previous) {
    const decision = force
      ? previous.record?.ended
        ? { verdict: 'ended', how: 'ended' }
        : canProbe(previous.record, self)
          ? isEarlierBoot(previous.record, self)
            ? { verdict: 'gone', how: 'reboot' }
            : { verdict: probe(previous.record.pid) ? 'alive' : 'gone', how: 'probe' }
          : { verdict: 'unknown', how: 'forced' }
      : await judge(previous, self, { probe, now, sleep, observeMs, pollMs });
    how = decision.how;
    const refuse = decision.verdict === 'alive' || decision.verdict === 'moving';
    if (force && (refuse || decision.verdict === 'unknown')) {
      forced = true;
      how = 'forced';
      log.warn(
        `IHUB_FORCE_BOOT=1: starting although the server of ${previous.file} (pid ${previous.record?.pid}) may still run on this contents directory`,
        { file: previous.file, pid: previous.record?.pid, verdict: decision.verdict }
      );
    } else if (refuse) {
      const where =
        decision.how === 'probe'
          ? `process ${previous.record.pid} is still running on this host`
          : `its record keeps being renewed (pid ${previous.record?.pid} on ${previous.record?.hostname})`;
      throw new BootRefusedError(
        `Another iHub server uses this contents directory: ${where} (${previous.file}). ` +
          'Stop it first, or start with IHUB_FORCE_BOOT=1 if you are sure no other server uses this directory.',
        { file: previous.file, pid: previous.record?.pid }
      );
    } else if (decision.verdict === 'still' && isOtherDirectory(previous.record, self)) {
      log.warn(
        `The record ${previous.file} was written for another contents directory (a copy of it); it stood still for ${Math.round(observeMs / 1000)} s, so this start goes on`,
        { file: previous.file, pid: previous.record?.pid }
      );
    } else if (decision.verdict === 'still') {
      log.warn(
        `The server of ${previous.file} did not shut down cleanly; its record stood still for ${Math.round(observeMs / 1000)} s, so this start goes on`,
        { file: previous.file, pid: previous.record?.pid }
      );
    }
  }

  const seq = (previous?.seq || 0) + 1;
  const record = {
    v: 1,
    bootId: randomBytes(6).toString('hex'),
    seq,
    pid,
    ...(typeof pidNs === 'string' ? { pidNs } : {}),
    ...(typeof bootMarker === 'string' ? { bootMarker } : {}),
    ...(typeof ownDir === 'string' ? { contentsDir: ownDir } : {}),
    hostname,
    startedAt: new Date(now()).toISOString(),
    renewSeq: 0,
    ...(forced ? { forced: true } : {})
  };
  const file = path.join(dir, recordFileName(seq));
  try {
    fs.writeFileSync(file, JSON.stringify(record, null, 2), { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new BootRefusedError(
        `Another iHub server started on this contents directory at the same moment (${file}).`,
        { file }
      );
    }
    throw error;
  }
  // Keep the newest records; an epoch of a start older than that is judged
  // without its record (as one that cannot be probed).
  for (const old of records.slice(0, Math.max(0, records.length + 1 - KEEP_RECORDS))) {
    try {
      fs.unlinkSync(old.file);
    } catch {
      // Removed by another start, or not ours to remove.
    }
  }
  log.info('Server start registered', { bootId: record.bootId, seq, previous: how });
  return new BootRegistration({
    dir,
    seq,
    file,
    record,
    previous: previous ? { seq: previous.seq, ...(previous.record || {}) } : null,
    how,
    now
  });
}

/**
 * The parts of a worker id: `<bootId>:<workerIndex>:<pid>`.
 *
 * @param {string} workerId
 * @returns {{bootId: string, workerIndex: number, pid: number}|null}
 */
export function parseWorkerId(workerId) {
  const match = /^([A-Za-z0-9._-]{1,64}):(\d{1,4}):(\d{1,10})$/.exec(String(workerId || ''));
  if (!match) return null;
  return { bootId: match[1], workerIndex: Number(match[2]), pid: Number(match[3]) };
}

/**
 * Whether the process that held an epoch under a worker id of an **earlier**
 * start has ended (the ground `exited` of section 2.8 for case (b)).
 *
 * When the record of that start can be probed, the epoch's pid must be gone
 * on this host, or be the pid of a process of the current start (the system
 * gave it again). A record of an earlier boot of this machine, or one written
 * for another contents directory (a copy), names no process that holds a run
 * here: ended. When it cannot (another host or namespace, pid 1, no record
 * any more), the check that let the current start through stands in for the
 * probe.
 *
 * @param {string} workerId
 * @param {Object} params
 * @param {string} params.currentBootId
 * @param {Array<{record: Object|null}>} params.records - {@link listBootRecords}
 * @param {{hostname: string, pidNs?: string, pid: number, bootMarker?: string, contentsDir?: string}} params.self
 * @param {Set<number>} [params.currentPids] - Processes of the current start
 * @param {(pid: number) => boolean} [params.probe]
 * @returns {'ended'|'alive'|'current'|'unknown'} `current`: the id is of this start
 */
export function earlierWorkerState(
  workerId,
  { currentBootId, records, self, currentPids = new Set(), probe = isPidAlive }
) {
  const parts = parseWorkerId(workerId);
  if (!parts) return 'unknown';
  if (parts.bootId === currentBootId) return 'current';
  const entry = records.find(item => item.record?.bootId === parts.bootId);
  const record = entry?.record || null;
  if (record && (isOtherDirectory(record, self) || isEarlierBoot(record, self))) return 'ended';
  if (record && canProbe(record, self)) {
    if (!probe(parts.pid)) return 'ended';
    return currentPids.has(parts.pid) ? 'ended' : 'alive';
  }
  if (record && record.hostname === self.hostname && record.pidNs && record.pidNs === self.pidNs) {
    // The same namespace with pid 1 or the own pid: the namespace's pid 1
    // ended with that start, and every process of it with it.
    if (!probe(parts.pid) || currentPids.has(parts.pid)) return 'ended';
    return 'alive';
  }
  return 'ended';
}

export default registerBoot;
