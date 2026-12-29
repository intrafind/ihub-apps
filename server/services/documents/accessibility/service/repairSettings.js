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
  /** Files at once per repair, each in a thread of its own. */
  filesAtOnce: 2,
  /** Files of one repair, those in archives included. */
  maxFiles: 2000,
  /** One upload, all its files together. */
  maxUploadMB: 500,
  /** Everything in the archives of an upload, unpacked. */
  maxUnpackedMB: 2048,
  maxFileMB: 100,
  maxPagesPerFile: 2000,
  /** Computing time of one file; waiting for a model does not count. */
  maxMinutesPerFile: 10,
  /** JavaScript memory of the thread that repairs a file. */
  workerMemoryMB: 1024
});

/** Share of the time of a file that reading scans may take. The rest is for the repair. */
export const SCAN_SHARE = 0.6;

/** Repairs one person keeps at most. */
export const MAX_REPAIRS_PER_USER = 20;

const textOf = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * @param {Object} [platform]
 * @returns {typeof DEFAULT_REPAIR_SETTINGS & { readScans: boolean, modelId: string|null,
 *   veraPdfUrl: string|null }} `readScans`: read scanned pages with text recognition. `modelId`: describes pictures; without it a model that reads images. `veraPdfUrl`: the address
 *   of a veraPDF REST service.
 */
export function repairSettings(platform) {
  const configured = platform?.pdfAccessibility || {};
  return {
    ...Object.fromEntries(
      Object.entries(DEFAULT_REPAIR_SETTINGS).map(([key, fallback]) => [
        key,
        Number.isFinite(configured[key]) && configured[key] > 0 ? configured[key] : fallback
      ])
    ),
    readScans: configured.readScans !== false,
    modelId: textOf(configured.modelId),
    veraPdfUrl: textOf(configured.veraPdfUrl)
  };
}
