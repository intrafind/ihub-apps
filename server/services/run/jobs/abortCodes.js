// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The codes the run executor aborts a held run with when it puts the run back
 * instead of ending it, and the check a host makes on its abort signal. A
 * module of its own, so a host imports it without the executor.
 *
 * @module services/run/jobs/abortCodes
 */

/** The server process shuts down. */
export const SHUTDOWN = 'SHUTDOWN';

/**
 * The drain time of a pause of unattended runs ended (`unattendedPause.js`)
 * while the run still ran.
 */
export const PARKED = 'PARKED';

/**
 * Whether an abort reason puts a run back instead of ending it: a shutdown, or
 * the end of the drain time of a pause. A host that can stop a run without an
 * end of its own answers `{ release: true }` for these; the executor puts the
 * run back in the queue when it can be continued, and ends it as interrupted
 * otherwise.
 *
 * @param {unknown} reason - `signal.reason`
 * @returns {boolean}
 */
export function releasesRun(reason) {
  return reason?.code === SHUTDOWN || reason?.code === PARKED;
}
