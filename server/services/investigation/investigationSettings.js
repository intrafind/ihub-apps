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

export {
  DEFAULT_INVESTIGATION_SETTINGS,
  investigationSettings
} from '../../../shared/investigationSettings.js';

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
