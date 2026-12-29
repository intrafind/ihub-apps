// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a switch-over accepts. The upload has this limit instead of the
 * installation's `requestBodyLimitMB` (`contentLengthLimit` in `middleware/setup.js`).
 *
 * @module services/switchOver/limits
 */
const MB = 1024 * 1024;

export const SWITCH_OVER_LIMITS = Object.freeze({
  /** One upload, all its files together. */
  uploadBytes: 200 * MB,
  uploadFiles: 20,
  /** What the archives of an upload unpack to (a ZIP bomb states a false size). */
  unpacked: Object.freeze({ files: 5000, bytes: 500 * MB, depth: 3 }),
  /** Switch-overs an installation keeps. */
  stored: 50,
  /** Imports and comparisons that may wait. */
  queuedJobs: 5,
  /** Comparisons kept per switch-over; the oldest ended one makes room. */
  comparisons: 50,
  /** One comparison. */
  questions: 100,
  questionChars: 8000,
  /** An answer kept for a comparison; the rest is cut and said so. */
  answerChars: 40_000
});
