// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The settings of the PDF accessibility repair for the installation
 * (`platform.pdfAccessibility`), and the names of its jobs.
 *
 * @module services/documents/accessibility/service/repairSettings
 */

/** The kind of a repair's job, the pool it runs in and the source of its recipe. */
export const REPAIR_JOB_KIND = 'pdfAccessibility';
export const REPAIR_POOL = 'pdfAccessibility';
export const REPAIR_SOURCE = 'pdfAccessibility';

export const DEFAULT_REPAIR_SETTINGS = Object.freeze({
  /** Hours a repair is kept after its last change. */
  retentionHours: 168,
  /** Repairs that run at once in the installation; one per person. */
  maxConcurrentJobs: 2,
  /** Files at once per repair, each in a process of its own. */
  filesAtOnce: 2,
  /** Files of one repair, those in archives included. */
  maxFiles: 2000,
  /** One upload, all its files together. */
  maxUploadMB: 500,
  maxFileMB: 100,
  maxPagesPerFile: 2000,
  /** Computing time of one file; waiting for a model does not count. */
  maxMinutesPerFile: 10
});

/** JavaScript memory of the process that repairs a file. It may hold twice as much in all. */
const WORKER_MEMORY_MB = 1024;
/** The archives of an upload may hold so many times the size of the largest upload. */
const UNPACKED_SHARE = 4;

/** Share of the time of a file that reading scans may take. The rest is for the repair. */
export const SCAN_SHARE = 0.6;

/** After this many files in a row that took too long, the next ones get a tenth of the time. */
export const SLOW_FILES_IN_A_ROW = 3;
export const SHORT_SHARE = 0.1;
/**
 * Computing time of a repair as a whole: that of six files at their limit, and
 * more for every page that was repaired. An archive of slow files ends here;
 * one with real work does not notice it.
 */
export const BUDGET_FILES = 6;
export const BUDGET_SECONDS_PER_PAGE = 15;
/** So long a repair runs before it lets that of somebody else go first. */
export const TURN_MS = 10 * 60_000;

/** Repairs one person keeps at most. */
export const MAX_REPAIRS_PER_USER = 20;

const textOf = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * @param {Object} [platform]
 * @returns {typeof DEFAULT_REPAIR_SETTINGS & { maxUnpackedMB: number, workerMemoryMB: number, readScans: boolean, reviewPages: boolean, modelId: string|null,
 *   veraPdfUrl: string|null }} `readScans`: read scanned pages with text recognition.
 *   `reviewPages`: a model may look at how pages are read. `modelId`: describes pictures and looks at
 *   pages; without it a model that reads images. `veraPdfUrl`: the address
 *   of a veraPDF REST service.
 */
export function repairSettings(platform) {
  const configured = platform?.pdfAccessibility || {};
  const numbers = Object.fromEntries(
    Object.entries(DEFAULT_REPAIR_SETTINGS).map(([key, fallback]) => [
      key,
      Number.isFinite(configured[key]) && configured[key] > 0 ? configured[key] : fallback
    ])
  );
  return {
    ...numbers,
    maxUnpackedMB: numbers.maxUploadMB * UNPACKED_SHARE,
    workerMemoryMB: WORKER_MEMORY_MB,
    readScans: configured.readScans !== false,
    reviewPages: configured.reviewPages !== false,
    modelId: textOf(configured.modelId),
    veraPdfUrl: textOf(configured.veraPdfUrl)
  };
}
