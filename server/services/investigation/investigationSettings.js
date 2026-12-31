// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The settings of the investigation workspace for the installation (`platform.investigations`),
 * its limits and the names of its jobs.
 *
 * @module services/investigation/investigationSettings
 */

export const INVESTIGATION_FEATURE = 'investigations';

/** The kind of a case file's job, its recipe source and the pool it runs in. */
export const INVESTIGATION_JOB_KIND = 'investigation';
export const INVESTIGATION_SOURCE = 'investigation';
export const INVESTIGATION_POOL = 'investigation';

export const DEFAULT_INVESTIGATION_SETTINGS = Object.freeze({
  /** Days a case is kept after its last change. */
  retentionDays: 180,
  /** Longest run over one case. */
  maxJobMinutes: 480,
  /** Runs at once in the installation; one per person. */
  maxConcurrentJobs: 1,
  /** Model calls at once per run. */
  callsPerJob: 2,
  /** Whether a run may use a model outside the organisation. */
  allowCloudModels: false,
  /** A larger model that has the last word on each conflict; none means the model of the run. */
  conflictModelId: null
});

/** What one person and one case can hold. */
export const INVESTIGATION_LIMITS = Object.freeze({
  casesPerUser: 100,
  documents: 2000,
  pages: 10_000,
  filesPerRequest: 20,
  fileMB: 100,
  requestMB: 200,
  /** Documents of one iFinder import: each is converted to PDF first. */
  importedPerRequest: 25
});

export const isActiveInvestigation = status => status === 'queued' || status === 'running';

/**
 * @param {Object} [platform]
 * @returns {typeof DEFAULT_INVESTIGATION_SETTINGS}
 */
export function investigationSettings(platform) {
  const configured = platform?.investigations || {};
  const numbers = Object.fromEntries(
    Object.entries(DEFAULT_INVESTIGATION_SETTINGS)
      .filter(([, fallback]) => typeof fallback === 'number')
      .map(([key, fallback]) => [
        key,
        Number.isFinite(configured[key]) && configured[key] > 0 ? configured[key] : fallback
      ])
  );
  return {
    ...numbers,
    allowCloudModels: configured.allowCloudModels === true,
    conflictModelId: configured.conflictModelId || null
  };
}
