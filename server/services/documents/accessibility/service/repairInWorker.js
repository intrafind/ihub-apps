// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs the repair of one file in a thread with a limit for time and memory.
 *
 * The engine does nothing but compute, and a PDF from outside can be made to
 * keep it busy for ever. A thread of its own per file: what one file breaks
 * is gone with its thread.
 *
 * @module services/documents/accessibility/service/repairInWorker
 */
import { Worker } from 'node:worker_threads';
import { threadResourceLimits } from '../../../../utils/workerSizing.js';
import { getContentsPath } from '../../../../utils/contentsPath.js';
import { OCR_LANGUAGE_DIR } from '../../ocr/textRecognition.js';
import { SCAN_SHARE } from './repairSettings.js';

const WORKER = new URL('./repairWorker.js', import.meta.url);
const ENGINE = new URL('../repairPdf.js', import.meta.url).href;
const FONTS = new URL('../fontPrograms.js', import.meta.url).href;

/** Why a file has no result, as the person sees it. */
export class FileFailure extends Error {
  /** @param {'timed-out'|'crashed'} code */
  constructor(code, options) {
    super(`The file could not be repaired: ${code}`, options);
    this.name = 'FileFailure';
    this.code = code;
  }
}

/** Threads that run at once in this process, whoever asks: repairs and files written again. */
const waiting = [];
let running = 0;

async function inTurn(atOnce, work) {
  while (running >= atOnce) await new Promise(resolve => waiting.push(resolve));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

function run(bytes, options, { settings, signal, onProgress, describe, engine, fonts }) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, {
      workerData: { engine, fonts, languageDir: getContentsPath(...OCR_LANGUAGE_DIR) },
      // The thread opens files of strangers: none of the server's settings and keys go with it.
      env: Object.fromEntries(
        ['TMPDIR', 'TMP', 'TEMP'].flatMap(key =>
          process.env[key] ? [[key, process.env[key]]] : []
        )
      ),
      resourceLimits: threadResourceLimits(settings.workerMemoryMB)
    });
    let timer = null;
    let left = settings.maxMinutesPerFile * 60_000;
    let since = 0;
    let isOver = false;
    const stopClock = () => {
      clearTimeout(timer);
      left -= Date.now() - since;
    };
    const startClock = () => {
      if (isOver) return;
      since = Date.now();
      timer = setTimeout(() => end(reject, new FileFailure('timed-out')), Math.max(left, 1));
    };
    const abort = () => end(reject, signal.reason);
    const end = (settle, value) => {
      isOver = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      settle(value);
      worker.terminate().catch(() => {});
    };
    const crashed = cause => end(reject, new FileFailure('crashed', { cause }));

    worker.on('message', async ({ type, ...message }) => {
      if (type === 'progress') return onProgress?.(message.progress);
      if (type === 'done') return end(resolve, message);
      if (type === 'failed') return crashed(new Error(message.message || message.name));
      // Pictures: the thread waits for a model, which is not its fault.
      stopClock();
      try {
        const descriptions = await describe(message);
        startClock();
        worker.postMessage({ descriptions: [...descriptions] });
      } catch (error) {
        end(reject, error);
      }
      return undefined;
    });
    worker.once('error', crashed);
    worker.once('exit', code => crashed(new Error(`The thread ended with ${code}`)));
    signal?.addEventListener('abort', abort, { once: true });
    startClock();
    worker.postMessage({ bytes, options });
  });
}

/**
 * @param {Uint8Array} bytes
 * @param {Object} options - Of `repairPdf`, and `descriptions`: words for figures by their id.
 * @param {Object} context
 * @param {Object} context.settings - `repairSettings()`
 * @param {AbortSignal} [context.signal]
 * @param {(progress: Object) => void} [context.onProgress]
 * @param {(message: { pictures: Object[], language: string }) => Promise<Map>} [context.describe]
 * @returns {Promise<{ bytes?: Uint8Array, plan?: Object, language?: string, title?: string,
 *   descriptions?: Array, report: Object }>}
 * @throws {FileFailure}
 */
export function repairInWorker(
  bytes,
  options,
  { settings, signal, onProgress, describe, engine = ENGINE, fonts = FONTS }
) {
  return inTurn(settings.filesAtOnce * settings.maxConcurrentJobs, async () => {
    signal?.throwIfAborted();
    return run(
      bytes,
      {
        ...options,
        maxPages: settings.maxPagesPerFile,
        askForWords: Boolean(describe),
        scanBudgetMs: settings.readScans ? settings.maxMinutesPerFile * 60_000 * SCAN_SHARE : 0
      },
      { settings, signal, onProgress, describe, engine, fonts }
    );
  });
}
