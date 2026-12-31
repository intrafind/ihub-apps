// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { parentPort, workerData } from 'node:worker_threads';
import { PARLIAMENT_TASKS } from './parliamentTasks.js';

/** Thread entry of `parliamentThread.js`: one task, one answer, then it ends. */
try {
  const result = PARLIAMENT_TASKS[workerData.task](workerData.args);
  parentPort.postMessage({ result });
} catch (error) {
  // Only an error a task raised on purpose has a code and a message for a person.
  parentPort.postMessage({
    error: error.code ? { code: error.code, message: error.message } : { code: null }
  });
}
