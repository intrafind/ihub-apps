// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The settings of document translation for the installation
 * (`platform.documentTranslation`), and the names of its jobs.
 *
 * @module services/translation/translationSettings
 */

/** The kind of a translation's job, and the pool it runs in. */
export const TRANSLATION_JOB_KIND = 'translation';
export const TRANSLATION_POOL = 'translation';

export const DEFAULT_TRANSLATION_SETTINGS = Object.freeze({
  /** Hours a translation is kept after its last change. */
  retentionHours: 168,
  /** Longest run of one translation. */
  maxJobMinutes: 120,
  /** Translations that run at once in the installation; one per person. */
  maxConcurrentJobs: 4,
  /** Model calls at once per translation. */
  callsPerJob: 2
});

/** Translations one person keeps at most. */
export const MAX_TRANSLATIONS_PER_USER = 20;

export const DEFAULT_MAX_FILE_SIZE_MB = 25;
export const DEFAULT_MAX_WORDS = 50_000;

/**
 * @param {Object} [platform]
 * @returns {typeof DEFAULT_TRANSLATION_SETTINGS}
 */
export function translationSettings(platform) {
  const configured = platform?.documentTranslation || {};
  return Object.fromEntries(
    Object.entries(DEFAULT_TRANSLATION_SETTINGS).map(([key, fallback]) => [
      key,
      Number.isFinite(configured[key]) && configured[key] > 0 ? configured[key] : fallback
    ])
  );
}
