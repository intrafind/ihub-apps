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
  /**
   * Reading one upload, in a process of its own: 200 MB of chats take about 1 GB and 20 seconds.
   * A smaller container gives it less memory (`convertProcess.js`).
   */
  convert: Object.freeze({ memoryMb: 1536, timeoutMs: 300_000 }),
  /** Uploads one worker takes in side by side, and how long each may stand still. */
  receiving: Object.freeze({ uploads: 3, idleMs: 60_000 }),
  /** How long a received upload waits for the one being read. */
  readingWaitMs: 60_000,
  /** Switch-overs an installation keeps. */
  stored: 50,
  /** Imports and comparisons that may wait. */
  queuedJobs: 5,
  /** Comparisons kept per switch-over; the oldest ended one makes room. */
  comparisons: 50,
  /** One comparison. */
  questions: 100,
  questionChars: 8000,
  /** The time an app has for one answer; one call of a model has that of the chat. */
  answerMs: 600_000,
  /** An answer kept for a comparison; the rest is cut, and the question does not count. */
  answerChars: 40_000
});
