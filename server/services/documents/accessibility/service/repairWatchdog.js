// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A thread beside the repair in its process. The repair computes without a
 * pause, so nothing else in the process can look at its memory. This thread
 * ends the process when it holds too much, or when the server is gone.
 *
 * `resourceLimits` and `--max-old-space-size` count JavaScript objects only;
 * the pages a PDF library draws and unpacks lie outside of them.
 */
import { workerData } from 'node:worker_threads';

const LOOK_MS = 100;
const LOOKS_PER_PARENT = 20;

/** Not SIGKILL, which is how the system ends a process: the server tells them apart. */
const END = process.platform === 'win32' ? 'SIGKILL' : 'SIGALRM';

const { maxBytes, parentPid } = workerData;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

let looks = 0;
setInterval(() => {
  looks += 1;
  const isTooLarge = process.memoryUsage.rss() > maxBytes;
  if (isTooLarge || (looks % LOOKS_PER_PARENT === 0 && !isAlive(parentPid))) {
    process.kill(process.pid, END);
  }
}, LOOK_MS);
