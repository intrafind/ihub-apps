// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One calculation of the workflow `money-finder` on a thread of its own: up to
 * 100,000 payments against 2,000 documents take seconds, and on the event loop
 * every other request would wait for them. It reaches nothing outside.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { CALCULATIONS } from './calculations.js';

const { action, args, documents } = workerData;
try {
  parentPort.postMessage({ result: CALCULATIONS[action](args, documents) });
} catch (error) {
  parentPort.postMessage({ error: { message: error.message, code: error.code } });
}
