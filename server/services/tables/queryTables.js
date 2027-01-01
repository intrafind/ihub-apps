// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs a query over uploaded tables in a process of its own (see
 * `queryProcess.js` for why) and ends that process when it takes too long.
 *
 * @module services/tables/queryTables
 */
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordTableQueryQueued, recordTableQueryWait } from '../../telemetry/metrics.js';

const ENTRY = fileURLToPath(new URL('./queryProcess.js', import.meta.url));
const SERVER_ROOT = path.resolve(path.dirname(ENTRY), '..', '..');
/** How long one query may take, reading the files included. */
export const QUERY_TIMEOUT_MS = 20_000;
/** Queries at the same time in this server process; the others wait. */
const AT_ONCE = 2;
/** Queries that may wait; one more is refused. */
const MAX_WAITING = 20;
const HEAP_MB = 512;

let running = 0;
const waiting = [];

/** A place for one query, or `false` when too many wait already. */
async function place(signal) {
  signal?.throwIfAborted();
  const since = performance.now();
  const ended = outcome => recordTableQueryWait(outcome, (performance.now() - since) / 1000);
  if (running < AT_ONCE) {
    running += 1;
    ended('started');
    return true;
  }
  if (waiting.length >= MAX_WAITING) {
    ended('refused');
    return false;
  }
  recordTableQueryQueued(1);
  try {
    await new Promise((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', leave);
        resolve();
      };
      const leave = () => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(signal.reason);
      };
      signal?.addEventListener('abort', leave, { once: true });
      waiting.push(start);
    });
    ended('started');
    return true;
  } catch (error) {
    ended('cancelled');
    throw error;
  } finally {
    recordTableQueryQueued(-1);
  }
}

/** The place goes straight to the next one, so nobody new slips in between. */
function free() {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

/** The folder of a package, from the address of one of its files. */
function packageFolder(url, name) {
  const file = fileURLToPath(url);
  const marker = path.join('node_modules', name);
  return file.slice(0, file.lastIndexOf(marker) + marker.length);
}

const timedOut = timeoutMs => ({
  error: `The query took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Join tables on a column and filter early.`
});

/**
 * What `loading` gives, or `undefined` once `deadline` is over; a stopped turn throws. The
 * read itself may go on until the storage answers.
 */
async function loadedInTime(loading, { deadline, signal }) {
  signal?.throwIfAborted();
  let timer;
  let onAbort;
  try {
    return await Promise.race([
      loading,
      new Promise(resolve => {
        timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
      }),
      new Promise((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
      })
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** One query in a process of its own. */
function runQuery({ files, sql, maxRows, maxChars, timeoutMs, deadline, signal }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const xlsxUrl = import.meta.resolve('xlsx');
    const child = fork(ENTRY, [], {
      cwd: path.dirname(ENTRY),
      // Nothing of the server's environment: it holds keys.
      env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
      execArgv: [
        '--no-warnings',
        `--max-old-space-size=${HEAP_MB}`,
        '--permission',
        `--allow-fs-read=${path.join(path.dirname(ENTRY), '*')}`,
        `--allow-fs-read=${path.join(SERVER_ROOT, 'package.json')}`,
        `--allow-fs-read=${path.join(packageFolder(xlsxUrl, 'xlsx'), '*')}`
      ],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    });
    let timer = null;
    const end = (settle, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      child.removeAllListeners();
      // A kill of a process that is gone may still report an error.
      child.on('error', () => {});
      child.kill('SIGKILL');
      settle(value);
    };
    const onAbort = () => end(reject, signal.reason);
    timer = setTimeout(
      () => end(resolve, timedOut(timeoutMs)),
      Math.max(0, deadline - performance.now())
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    child.once('message', answer => end(resolve, answer));
    child.once('error', error => end(reject, error));
    child.once('exit', () =>
      end(resolve, { error: 'The query needed too much memory and was stopped.' })
    );
    child.send({ files, sql, maxRows, maxChars, xlsxUrl });
  });
}

/**
 * @param {Object} params
 * @param {(mayGoOn: () => boolean) => Promise<Array<{name: string, bytes: Uint8Array}>>} params.loadFiles -
 *   called once the query has its place, so waiting queries hold no file in memory; it asks
 *   `mayGoOn` before each file and stops reading when the time is over or the turn stopped
 * @param {string} [params.sql] - one SELECT; without it the tables are described
 * @param {number} params.maxRows
 * @param {number} [params.maxChars] - of all rows together, as JSON
 * @param {number} [params.timeoutMs] - for the query, reading the files included
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<Object>} `{ columns, rows, more }`, `{ tables }`, `{ error, tables? }`, or
 *   null when there is no file
 */
export async function queryTables({
  loadFiles,
  maxChars = Infinity,
  timeoutMs = QUERY_TIMEOUT_MS,
  signal,
  ...query
}) {
  if (!(await place(signal))) {
    return { error: 'Too many table queries are running. Try again in a moment.' };
  }
  const deadline = performance.now() + timeoutMs;
  const mayGoOn = () => !signal?.aborted && performance.now() < deadline;
  const loading = (async () => loadFiles(mayGoOn))();
  try {
    const files = await loadedInTime(loading, { deadline, signal });
    if (!files || performance.now() >= deadline) return timedOut(timeoutMs);
    if (files.length === 0) return null;
    return await runQuery({ ...query, files, maxChars, timeoutMs, deadline, signal });
  } finally {
    // Only a read that has ended gives its place back, or slow reads would pile up.
    loading.then(free, free);
  }
}
