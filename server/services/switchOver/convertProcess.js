// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads an export in a process of its own, with a limit of memory and of
 * time: other requests go on meanwhile, and a large or a crafted file ends that
 * process, not the server. A worker thread is not enough for the second: V8
 * ends the whole process when one large allocation does not fit in the thread.
 *
 * The process is a fresh Node with the permission model on (it reads the code
 * of the converter, and has no network, no writes and no children) and an empty
 * environment. One per upload; `upload.js` lets one run at a time. Its span and
 * its counts are those of the upload (`switch_over.convert`).
 *
 * @module services/switchOver/convertProcess
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExportError } from '../../../shared/switchover/exportFiles.js';
import { readContainerMemoryLimit } from '../../utils/workerSizing.js';
import { receive, send } from './convertPipe.js';
import { SWITCH_OVER_LIMITS } from './limits.js';

const require = createRequire(import.meta.url);
const HOST = fileURLToPath(new URL('./convertHost.js', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MB = 1024 * 1024;
const STDERR_CHARS = 20_000;

/**
 * The heap of the process in MB. In a container it takes a third of the memory
 * at most, so that a large export does not end the server beside it.
 *
 * @param {number|null} [containerBytes] - Memory limit of the container, or `null`
 */
export function processMemoryMb(containerBytes = readContainerMemoryLimit()) {
  const { memoryMb } = SWITCH_OVER_LIMITS.convert;
  if (!containerBytes) return memoryMb;
  return Math.max(256, Math.min(memoryMb, Math.floor(containerBytes / MB / 3)));
}

/** The `node_modules` folder a package is installed in. */
function modulesOf(name) {
  const main = require.resolve(name);
  const marker = `${path.sep}node_modules${path.sep}`;
  return main.slice(0, main.lastIndexOf(marker) + marker.length - 1);
}

function processArguments(memoryMb) {
  const readable = [
    path.dirname(HOST),
    path.join(ROOT, 'shared'),
    // What says that the code is made of ES modules.
    path.join(ROOT, 'package.json'),
    path.join(ROOT, 'server', 'package.json'),
    modulesOf('jszip'),
    modulesOf('js-yaml')
  ];
  return [
    '--permission',
    ...new Set(readable.map(entry => `--allow-fs-read=${entry}`)),
    `--max-old-space-size=${memoryMb}`,
    HOST
  ];
}

const tooMuch = (reason, what) =>
  new ExportError(reason, `Reading this export takes too much ${what}.`);

/** An error the process reported, or the way it ended, as an error of this one. */
function failureOf({ error, signal, stderr }) {
  if (error?.code === 'memory') return tooMuch('memory', 'memory');
  if (error?.name === 'ExportError') return new ExportError(error.code, error.message);
  if (error) return Object.assign(new Error(error.message), { name: error.name || 'Error' });
  // Nobody here sent that signal: the system ran out of memory.
  if (signal === 'SIGKILL' || /heap out of memory|allocation failed/i.test(stderr)) {
    return tooMuch('memory', 'memory');
  }
  return new Error('The process that reads exports ended without an answer');
}

/**
 * `convertUpload` in a process of its own.
 *
 * @param {{name: string, bytes: Uint8Array}[]} uploads
 * @param {object} options - See `convertUpload`; plain data
 * @param {{memoryMb?: number, timeoutMs?: number}} [limits]
 * @returns {Promise<object>} See `convertUpload`
 * @throws {ExportError} Also with the code `memory` or `timeout`
 */
export async function convertInProcess(uploads, options, limits = {}) {
  const { memoryMb = processMemoryMb(), timeoutMs = SWITCH_OVER_LIMITS.convert.timeoutMs } = limits;
  const child = spawn(process.execPath, processArguments(memoryMb), {
    env: {},
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  const stop = () => child.kill('SIGKILL');
  process.once('exit', stop);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  let stderr = '';
  child.stderr.on('data', chunk => {
    if (stderr.length < STDERR_CHARS) stderr += chunk;
  });
  const ended = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (_code, signal) => resolve(signal));
  });
  try {
    const names = uploads.map(({ name }) => name);
    const [signal, , answer] = await Promise.all([
      ended,
      // A process that ended takes nothing more; how it ended says why.
      send(
        child.stdin,
        { names, options },
        uploads.map(({ bytes }) => bytes)
      ).catch(() => {}),
      receive(child.stdout).catch(() => null)
    ]);
    if (timedOut) throw tooMuch('timeout', 'time');
    if (!answer?.head.ok) throw failureOf({ error: answer?.head.error, signal, stderr });
    const { result, blobs } = answer.head;
    const [content, ...files] = answer.files;
    return { ...result, content, files: new Map(blobs.map((name, at) => [name, files[at]])) };
  } finally {
    clearTimeout(timer);
    process.off('exit', stop);
    stop();
  }
}
