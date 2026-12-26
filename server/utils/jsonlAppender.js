// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs/promises';
import path from 'node:path';
import logger from './logger.js';
import { lockStats, recordTiming } from '../telemetry/waitDiagnostics.js';

/**
 * Flush the entries of a directory to stable storage; best effort where a
 * directory cannot be fsynced (Windows, some network filesystems).
 *
 * @param {string} dir
 * @returns {Promise<void>}
 */
async function syncDirectory(dir) {
  let handle;
  try {
    handle = await fs.open(dir, 'r');
    await handle.sync();
  } catch {
    // Not supported here: the file itself is synced either way.
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Create an append-only JSONL queue: entries are buffered in memory,
 * debounce-flushed to disk (grouped by resolved file path), with an unref'd
 * periodic safety-net flush, an optional overflow cap, and a write lock that
 * callers can use to serialize a flush against a read-modify-rewrite
 * (e.g. retention cleanup).
 *
 * Shared by feedbackStorage.js, services/UsageEventLog.js and
 * services/AuditLogService.js, which all queue entries and flush them to one
 * or more JSONL files on an interval.
 *
 * @param {Object} options
 * @param {(entry: any) => string} options.getFilePath - Resolves the target file for an entry (e.g. a fixed path, or a per-date path)
 * @param {number} [options.flushIntervalMs=10000] - Debounce/periodic-safety-net interval
 * @param {number|null} [options.maxQueueSize=null] - Drop-oldest cap; null disables the cap
 * @param {string} [options.component] - Logger component name for error messages
 */
export function createJsonlAppender({
  getFilePath,
  flushIntervalMs = 10000,
  maxQueueSize = null,
  component = 'JsonlAppender'
}) {
  let queue = [];
  let flushTimer = null;
  let overflowed = false;

  /**
   * Files this process has already checked for a torn tail.
   *
   * A file we have appended to ends in a newline by construction, so the check
   * is worth making once per file per process. Bounded, because a run ledger
   * opens one file per run: past the cap the oldest entries are forgotten and
   * re-checked, which costs a `stat` and nothing else.
   */
  const terminated = new Set();
  const MAX_TERMINATOR_MEMO = 10_000;

  /**
   * Give a file a final newline if it is missing one.
   *
   * `drainToDisk` writes `entries.join('\n') + '\n'`, which assumes whatever
   * is already in the file ends in a newline. A process killed mid-`appendFile`
   * breaks that assumption: the file ends in a partial line with no terminator,
   * and the next batch is concatenated onto it. The torn record is expected to
   * be lost — `_eachRecord` skips a line it cannot parse — but the *first
   * record written after the restart* is glued to it and dies with it, silently
   * and completely, even though it was written cleanly. For a run ledger that
   * is the event the crash was about.
   *
   * Here rather than in one caller: all four consumers — the run ledger,
   * feedback, usage events and the audit log — write through this function and
   * inherit the same assumption. One `stat`, and a one-byte read only when the
   * file is not empty, per file per process.
   *
   * @param {string} filePath - File about to be appended to.
   * @returns {Promise<void>}
   */
  async function ensureTerminated(filePath) {
    if (terminated.has(filePath)) return;
    // Marked before the check, so two overlapping drains cannot both append a
    // newline. A failed check is not worth retrying every flush either.
    terminated.add(filePath);
    while (terminated.size > MAX_TERMINATOR_MEMO) {
      terminated.delete(terminated.values().next().value);
    }
    let handle;
    try {
      const { size } = await fs.stat(filePath);
      if (size === 0) return;
      handle = await fs.open(filePath, 'r');
      const buffer = Buffer.alloc(1);
      await handle.read(buffer, 0, 1, size - 1);
      if (buffer[0] !== 0x0a) await fs.appendFile(filePath, '\n', 'utf8');
    } catch (error) {
      // No file yet is the ordinary case; anything else leaves the append to
      // fail on its own terms rather than being masked here.
      if (error.code !== 'ENOENT') {
        logger.warn('Could not check the last byte of a JSONL file', {
          component,
          filePath,
          error: error.message
        });
      }
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  /**
   * Files a batched drain appended to and nobody has fsynced since:
   * `filePath -> { created, firstCreated }`, where `created` says that a drain
   * created the file and `firstCreated` is the first directory its `mkdir`
   * created (undefined when the directory was there).
   *
   * `flushFile` promises that a file's entries are on stable storage when it
   * returns. A batched drain queued on the write lock before it can take that
   * file's entries and write them without an fsync; `flushFile` then finds
   * nothing buffered for the file, and this map tells it that the file still
   * has to be synced (and, for a file the drain created, its directory
   * entries). Bounded like `terminated`: past the cap the oldest files are
   * forgotten, which only loses the sync of a file nobody flushed for a long
   * time.
   */
  const unsynced = new Map();
  const MAX_UNSYNCED = 10_000;

  function noteUnsynced(filePath, { created, firstCreated }) {
    const prior = unsynced.get(filePath);
    // Re-inserted, so the cap forgets the file synced longest ago, not this one.
    unsynced.delete(filePath);
    unsynced.set(filePath, {
      created: Boolean(prior?.created || created),
      // The earlier drain's directory sits higher: it was created first.
      firstCreated: prior?.firstCreated ?? firstCreated
    });
    while (unsynced.size > MAX_UNSYNCED) {
      unsynced.delete(unsynced.keys().next().value);
    }
  }

  // In-process lock: reported as `mem:<component>` next to the file locks.
  const lockPrefix = `mem:${component}`;
  const flushKey = `appendLog.flush:${component}`;
  let writeLock = Promise.resolve();
  function withWriteLock(fn) {
    const prev = writeLock;
    let release;
    writeLock = new Promise(r => {
      release = r;
    });
    const diag = lockStats(lockPrefix);
    const queuedAt = performance.now();
    let acquiredAt = queuedAt;
    diag.waiters += 1;
    return prev
      .then(() => {
        diag.waiters -= 1;
        diag.acquisitions += 1;
        acquiredAt = performance.now();
        diag.wait.record(acquiredAt - queuedAt);
        return fn();
      })
      .finally(() => {
        diag.hold.record(performance.now() - acquiredAt);
        release();
      });
  }

  // Drains the current queue to disk, grouped by resolved file path. Writes
  // each group independently and re-buffers only the groups that failed, so a
  // partial failure can't re-write (and thereby duplicate) entries that
  // already landed. Does NOT acquire the write lock itself — callers that need
  // to serialize a drain against a read-modify-rewrite (cleanup) should wrap
  // both in a single withWriteLock() call.
  async function drainToDisk() {
    if (queue.length === 0) return 0;
    const pending = queue;
    queue = [];

    const byPath = new Map();
    for (const entry of pending) {
      const filePath = getFilePath(entry);
      if (!byPath.has(filePath)) byPath.set(filePath, []);
      byPath.get(filePath).push(entry);
    }

    let count = 0;
    let firstError = null;
    for (const [filePath, entries] of byPath) {
      try {
        const firstCreated = await fs.mkdir(path.dirname(filePath), { recursive: true });
        const existed = await exists(filePath);
        await ensureTerminated(filePath);
        const lines = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
        await fs.appendFile(filePath, lines, 'utf8');
        noteUnsynced(filePath, { created: !existed, firstCreated });
        count += entries.length;
      } catch (error) {
        firstError = firstError || error;
        // Re-buffer only this group's entries so the next flush retries just them.
        queue = entries.concat(queue);
      }
    }
    if (firstError) throw firstError;
    return count;
  }

  async function exists(filePath) {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Fsync the directory entries of a file that did not exist before: the
   * file's in its directory, and a created directory's in the directory above
   * it, up to the directory above `firstCreated`.
   *
   * @param {string} filePath
   * @param {string|undefined} firstCreated - The first directory `mkdir` created
   * @returns {Promise<void>}
   */
  async function syncNew(filePath, firstCreated) {
    const dir = path.dirname(filePath);
    const top = firstCreated ? path.dirname(firstCreated) : dir;
    for (let current = dir; ; current = path.dirname(current)) {
      await syncDirectory(current);
      if (current === top || current === path.dirname(current)) break;
    }
  }

  /**
   * Fsync a file a batched drain wrote without a sync, when nothing of it is
   * buffered any more. A file that is gone (retention deleted it) has nothing
   * left to sync.
   *
   * @param {string} filePath
   * @returns {Promise<void>}
   */
  async function syncDrained(filePath) {
    const pending = unsynced.get(filePath);
    if (!pending) return;
    let handle;
    try {
      handle = await fs.open(filePath, 'r');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      unsynced.delete(filePath);
      return;
    }
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (pending.created) await syncNew(filePath, pending.firstCreated);
    unsynced.delete(filePath);
  }

  async function flush() {
    return withWriteLock(() => {
      // Only flushes that write something; an empty queue is a no-op.
      if (queue.length === 0) return 0;
      const startedAt = performance.now();
      return drainToDisk().finally(() => recordTiming('storage', flushKey, startedAt));
    });
  }

  /**
   * Append `text` to `filePath` and wait until it is on stable storage: the
   * file is fsynced; a file that did not exist before also gets its directory
   * entry fsynced, and so does every directory `mkdir` created for it. A file
   * an unsynced batched drain created counts as new.
   *
   * An error thrown once `text` is in the file (the fsync or the close
   * failed) carries `appended: true`: the caller must not write `text` again.
   *
   * @param {string} filePath
   * @param {string} text
   * @returns {Promise<void>}
   */
  async function appendDurably(filePath, text) {
    // The first directory mkdir created, or undefined when the directory was there.
    const firstCreated = await fs.mkdir(path.dirname(filePath), { recursive: true });
    const existed = await exists(filePath);
    await ensureTerminated(filePath);
    const handle = await fs.open(filePath, 'a');
    try {
      await handle.appendFile(text, 'utf8');
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
    // In the file now: until the sync succeeds, the next flushFile syncs it.
    noteUnsynced(filePath, { created: !existed, firstCreated });
    let syncError = null;
    try {
      await handle.sync();
    } catch (error) {
      syncError = error;
    }
    try {
      await handle.close();
    } catch (error) {
      syncError = syncError || error;
    }
    if (syncError) {
      syncError.appended = true;
      throw syncError;
    }
    const pending = unsynced.get(filePath);
    if (pending?.created) await syncNew(filePath, pending.firstCreated);
    unsynced.delete(filePath);
  }

  /**
   * Write the buffered entries of one file and leave every other entry
   * buffered: a run ledger flushes one run's stream before a call that
   * changes something (`RunLog.flushRun`), and the streams of the other runs
   * keep their batching.
   *
   * Under the write lock, so a drain that is in flight (it may hold entries of
   * this file in its local array) has finished before this returns, and a
   * drain that took this file's entries without an fsync is synced here.
   * Entries that could not be written are buffered again, in front of the
   * others, and the error is thrown: the caller has to know that its entries
   * are not on disk. Entries that reached the file but could not be fsynced
   * are not buffered again — the next drain would write them twice — but the
   * error is thrown all the same, and the next `flushFile` syncs the file.
   *
   * The entries are on stable storage when this returns, not only in the
   * operating system's cache: the file is fsynced, and so is the directory
   * entry of a file (and of directories) this call created. The rule it
   * serves has to hold when the machine is lost, not only the process. The
   * batched drains do not pay for this.
   *
   * @param {string} filePath - The file, as `getFilePath` resolves it
   * @returns {Promise<number>} How many entries were written
   */
  async function flushFile(filePath) {
    return withWriteLock(async () => {
      const mine = [];
      const rest = [];
      for (const entry of queue) (getFilePath(entry) === filePath ? mine : rest).push(entry);
      if (mine.length === 0) {
        await syncDrained(filePath);
        return 0;
      }
      queue = rest;
      const startedAt = performance.now();
      try {
        await appendDurably(filePath, mine.map(e => JSON.stringify(e)).join('\n') + '\n');
        return mine.length;
      } catch (error) {
        if (!error.appended) queue = mine.concat(queue);
        throw error;
      } finally {
        recordTiming('storage', flushKey, startedAt);
      }
    });
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(async () => {
      flushTimer = null;
      try {
        await flush();
      } catch (error) {
        logger.error(`Failed to flush ${component}`, { component, error });
      }
    }, flushIntervalMs);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
  }

  /** Entries the queue limit threw away before they were written. */
  const dropped = new WeakSet();

  /** Whether an entry was thrown away: `flushFile` cannot tell, it finds nothing to write. */
  const wasDropped = entry => dropped.has(entry);

  function append(entry) {
    queue.push(entry);
    if (maxQueueSize && queue.length > maxQueueSize) {
      for (const entry of queue.splice(0, queue.length - maxQueueSize)) dropped.add(entry);
      if (!overflowed) {
        overflowed = true;
        logger.error(`${component} buffer overflow — dropping oldest entries`, {
          component,
          max: maxQueueSize
        });
      }
    } else {
      overflowed = false;
    }
    scheduleFlush();
  }

  // Periodic safety-net flush: the debounced timer above clears itself before
  // running, so if a flush throws and re-buffers, nothing re-arms it — this
  // interval guarantees re-buffered entries eventually drain even with no
  // further activity.
  const periodicFlush = setInterval(() => {
    if (queue.length > 0) {
      flush().catch(error =>
        logger.error(`${component} periodic flush error`, { component, error })
      );
    }
  }, flushIntervalMs);
  if (typeof periodicFlush.unref === 'function') periodicFlush.unref();

  function stop() {
    clearInterval(periodicFlush);
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  }

  function queueLength() {
    return queue.length;
  }

  return {
    append,
    flush,
    flushFile,
    wasDropped,
    drainToDisk,
    withWriteLock,
    stop,
    queueLength
  };
}
