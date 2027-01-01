// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The settings of the investigation workspace for the installation (`platform.investigations`):
 * their defaults, the values the server accepts, and how they are read. The server and
 * Admin → Features use the same ones.
 *
 * @module shared/investigationSettings
 */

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

/** The whole numbers each setting accepts. */
export const INVESTIGATION_SETTING_RANGES = Object.freeze({
  retentionDays: Object.freeze({ min: 1, max: 3650 }),
  maxJobMinutes: Object.freeze({ min: 10, max: 2880 }),
  maxConcurrentJobs: Object.freeze({ min: 1, max: 100 }),
  callsPerJob: Object.freeze({ min: 1, max: 32 })
});

/**
 * The settings in force. `platform.json` can be edited by hand, so a number is brought into the
 * range of {@link INVESTIGATION_SETTING_RANGES} here; what is no number above 0 means the default.
 *
 * @param {Object} [platform]
 * @returns {typeof DEFAULT_INVESTIGATION_SETTINGS}
 */
export function investigationSettings(platform) {
  const configured = platform?.investigations || {};
  const numbers = Object.fromEntries(
    Object.entries(INVESTIGATION_SETTING_RANGES).map(([key, { min, max }]) => [
      key,
      Number.isFinite(configured[key]) && configured[key] > 0
        ? Math.min(max, Math.max(min, Math.round(configured[key])))
        : DEFAULT_INVESTIGATION_SETTINGS[key]
    ])
  );
  return {
    ...numbers,
    allowCloudModels: configured.allowCloudModels === true,
    conflictModelId: configured.conflictModelId || null
  };
}
