// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sections a question brings from a searched project
 * (`platform.projects.excerpts`) in Admin → Projects → Project settings. The
 * score is a share (0.2) on the server and a percentage (20) in the form.
 */

/** Where the sections go, with the English label of each choice. */
export const EXCERPT_PLACEMENTS = Object.freeze([
  { value: 'system', label: 'In the system prompt' },
  { value: 'message', label: 'Next to the question' }
]);

/** How much of a matching section is sent, with the English label of each choice. */
export const EXCERPT_UNITS = Object.freeze([
  { value: 'section', label: 'Whole sections' },
  { value: 'passage', label: 'Matching paragraphs' }
]);

/** Bounds the server takes (`server/services/projects/projectSettings.js`). */
export const EXCERPT_SECTIONS_RANGE = Object.freeze({ min: 1, max: 50 });
export const EXCERPT_SCORE_PERCENT_RANGE = Object.freeze({ min: 0, max: 100 });

/**
 * What a save sends: only the values that changed.
 *
 * @param {{placement: string, unit: string, maxSections: number, minRelativeScore: number}|undefined} draft
 * @param {Object|undefined} stored
 * @returns {{excerpts?: Object}}
 */
export function excerptsPatch(draft, stored) {
  if (!draft) return {};
  const changed = Object.entries(draft).filter(([key, value]) => value !== stored?.[key]);
  return changed.length ? { excerpts: Object.fromEntries(changed) } : {};
}
