// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs the repair of one file in a process with a limit for time and memory.
 *
 * The engine does nothing but compute, and a PDF from outside can be made to
 * keep it busy for ever, or to fill the memory. A process of its own per file:
 * what one file breaks is gone with it, and the server goes on. A thread would
 * share the memory of the server.
 *
 * @module services/documents/accessibility/service/repairInWorker
 */
import { fork } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { getContentsPath } from '../../../../utils/contentsPath.js';
import { OCR_LANGUAGE_DIR } from '../../ocr/textRecognition.js';
import { SCAN_SHARE } from './repairSettings.js';

const WORKER = fileURLToPath(new URL('./repairWorker.js', import.meta.url));
const ENGINE = new URL('../repairPdf.js', import.meta.url).href;
const FONTS = new URL('../fontPrograms.js', import.meta.url).href;
const MB = 1024 * 1024;
/**
 * What the process may hold in all, as a multiple of its JavaScript memory. Real files of 20 MB with
 * hundreds of pages take 1.9 GB.
 */
const MEMORY_SHARE = 2;
/** A result is about the size of its file, and its plan is small: room for both, but not without end. */
const RESULT_SHARE = 2;
const PLAN_MB = 100;
/** Scanned pages of one file that are read side by side when processors are free. */
const MOST_SCANS_AT_ONCE = 2;

/** Why a file has no result, as the person sees it. */
export class FileFailure extends Error {
  /** @param {'timed-out'|'crashed'} code */
  constructor(code, options) {
    super(`The file could not be repaired: ${code}`, options);
    this.name = 'FileFailure';
    this.code = code;
  }
}

/**
 * Whose turn it is, of everybody who asks in this process: repairs and files
 * written again. In the order they came, but nobody has more than their share.
 */
const waiting = [];
const running = new Set();

/** Every running file gets its share of the processors, and one at least. */
const scansAtOnce = () =>
  Math.max(1, Math.min(MOST_SCANS_AT_ONCE, Math.floor(os.availableParallelism() / running.size)));

function canStart({ atOnce, share, isAlone }) {
  if (isAlone) return running.size === 0;
  const own = [...running].filter(entry => entry.share?.of === share?.of).length;
  return (
    running.size < atOnce &&
    ![...running].some(entry => entry.isAlone) &&
    (!share || own < share.most)
  );
}

function startNext() {
  for (const entry of [...waiting]) {
    if (canStart(entry)) {
      waiting.splice(waiting.indexOf(entry), 1);
      running.add(entry);
      entry.start();
    } else if (entry.isAlone) return; // Or those behind it would keep it waiting for ever.
  }
}

async function inTurn(place, signal, work) {
  signal?.throwIfAborted();
  const entry = { ...place };
  await new Promise((resolve, reject) => {
    const abort = () => {
      waiting.splice(waiting.indexOf(entry), 1);
      reject(signal.reason);
      startNext();
    };
    entry.start = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    signal?.addEventListener('abort', abort, { once: true });
    waiting.push(entry);
    startNext();
  });
  try {
    return await work();
  } finally {
    running.delete(entry);
    startNext();
  }
}

function run(bytes, options, { settings, signal, onProgress, describe, review, engine, fonts }) {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, {
      // Not the flags of the server: they load its telemetry.
      execArgv: [`--max-old-space-size=${settings.workerMemoryMB}`],
      // It opens files of strangers: none of the server's settings and keys go with it.
      env: Object.fromEntries(
        ['TMPDIR', 'TMP', 'TEMP'].flatMap(key =>
          process.env[key] ? [[key, process.env[key]]] : []
        )
      ),
      cwd: os.tmpdir(),
      // As structured data: a file as text would take a multiple of its size.
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true
    });
    let timer = null;
    let computingMs = 0;
    let since = 0;
    let isOver = false;
    const stopClock = () => {
      clearTimeout(timer);
      computingMs += Date.now() - since;
    };
    const startClock = () => {
      if (isOver) return;
      since = Date.now();
      timer = setTimeout(
        () => fail(new FileFailure('timed-out')),
        Math.max(settings.maxMinutesPerFile * 60_000 - computingMs, 1)
      );
    };
    const end = (settle, value) => {
      if (isOver) return;
      isOver = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      child.kill('SIGKILL');
      settle(value);
    };
    const fail = error => {
      if (isOver) return;
      stopClock();
      end(reject, Object.assign(error, { computingMs }));
    };
    const abort = () => end(reject, signal.reason);
    const crashed = (cause, more) =>
      fail(Object.assign(new FileFailure('crashed', { cause }), more));

    child.on('message', async ({ type, ...message }) => {
      if (isOver) return undefined;
      if (type === 'progress') return onProgress?.(message.progress);
      if (type === 'done') {
        stopClock();
        return end(resolve, { ...message, computingMs });
      }
      if (type === 'failed') {
        return crashed(Object.assign(new Error(message.message), { name: message.name }));
      }
      // Pictures or pages: the process waits for a model, which is not its fault.
      stopClock();
      try {
        const answer =
          type === 'pages'
            ? { answers: [...(await review(message))] }
            : { descriptions: [...(await describe(message))] };
        startClock();
        if (!isOver) child.send(answer, () => {});
      } catch (error) {
        end(reject, error);
      }
      return undefined;
    });
    child.on('error', crashed);
    child.once('exit', (code, killedBy) =>
      crashed(
        Object.assign(new Error(`The process ended with ${killedBy || code}`), {
          name: killedBy === 'SIGALRM' ? 'MemoryLimit' : 'ProcessEnded'
        }),
        // Not by us and not by its watchdog: the system was out of memory.
        { isKilledBySystem: killedBy === 'SIGKILL' }
      )
    );
    signal?.addEventListener('abort', abort, { once: true });
    startClock();
    child.send(
      {
        bytes,
        options,
        engine,
        fonts,
        languageDir: getContentsPath(...OCR_LANGUAGE_DIR),
        maxMemoryBytes: settings.workerMemoryMB * MEMORY_SHARE * MB,
        maxResultBytes: (settings.maxFileMB * RESULT_SHARE + PLAN_MB) * MB
      },
      // An error here is an end of the process, which is told above.
      () => {}
    );
  });
}

/**
 * @param {() => Promise<Uint8Array>} read - Called when it is this file's turn, so that files
 *   that wait take no memory.
 * @param {Object} options - Of `repairPdf`, and `descriptions`: words for figures by their id.
 * @param {Object} context
 * @param {Object} context.settings - `repairSettings()`
 * @param {AbortSignal} [context.signal]
 * @param {(progress: Object) => void} [context.onProgress]
 * @param {{ of: string, most: number }} [context.share] - Whose file it is, and how many of
 *   theirs run at once.
 * @param {boolean} [context.isAlone] - Nothing runs beside it: a file that may have ended the server.
 * @param {(message: { pictures: Object[], language: string }) => Promise<Map>} [context.describe]
 * @param {(message: { requests: Object[] }) => Promise<Map>} [context.review] - See `reviewPages.js`.
 * @returns {Promise<{ bytes?: Uint8Array, plan?: Object, blocks?: Object[], language?: string, title?: string,
 *   descriptions?: Array, report: Object, computingMs: number }>} `computingMs`: without the time
 *   it waited for its turn or a model. A `FileFailure` has it too.
 * @throws {FileFailure}
 */
export async function repairInWorker(
  read,
  options,
  {
    settings,
    signal,
    onProgress,
    describe,
    review,
    share = null,
    isAlone = false,
    engine = ENGINE,
    fonts = FONTS
  }
) {
  const place = { atOnce: settings.filesAtOnce * settings.maxConcurrentJobs, share };
  const work = async () =>
    run(
      await read(),
      {
        ...options,
        maxPages: settings.maxPagesPerFile,
        askForWords: Boolean(describe),
        askForReview: Boolean(review),
        scanBudgetMs: settings.readScans ? settings.maxMinutesPerFile * 60_000 * SCAN_SHARE : 0,
        scansAtOnce: scansAtOnce()
      },
      { settings, signal, onProgress, describe, review, engine, fonts }
    );
  try {
    return await inTurn({ ...place, isAlone }, signal, work);
  } catch (error) {
    // The system ends the largest process, which need not be the one that filled the memory.
    if (!error?.isKilledBySystem || isAlone) throw error;
    return inTurn({ ...place, isAlone: true }, signal, work);
  }
}
