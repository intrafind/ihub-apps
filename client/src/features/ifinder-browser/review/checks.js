// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { FAST_PATH_MAX } from '../config';

/**
 * The checks the review step shows before the user confirms an add (UX 4.9,
 * frontend.md 1.14), and whether an add may skip the review (the fast path,
 * Ctrl/Cmd+Enter or "Add now"). Pure functions.
 *
 * @module features/ifinder-browser/review/checks
 */

/**
 * @typedef {Object} ReviewChecks
 * @property {Object[]} addable - The entries that will be sent: the selection without the
 *   documents the destination holds already.
 * @property {Object[]} duplicates - Selected documents the destination holds already; they are
 *   left out and said so.
 * @property {number} roomLeft - Free places in the destination (`Infinity` without a limit).
 * @property {number} over - How many of `addable` do not fit (0 when all fit).
 * @property {number} sharingMembers - Members the destination is shared with (0: not shared).
 * @property {Array<'over'|'duplicates'|'sharing'>} warnings - What the review would point out.
 */

/**
 * The checks of a selection against a destination.
 *
 * @param {Array<{documentId: string}>} entries - The selection.
 * @param {{room?: {remaining?: number}|null, existingDocumentIds?: Set<string>|null,
 *   sharing?: {members?: number}|null}} destination
 * @returns {ReviewChecks}
 *
 * @example
 * reviewChecksOf([{ documentId: 'a' }, { documentId: 'b' }], {
 *   room: { remaining: 1 }, existingDocumentIds: new Set(), sharing: null
 * });
 * // { addable: [a, b], duplicates: [], roomLeft: 1, over: 1, sharingMembers: 0, warnings: ['over'] }
 */
export function reviewChecksOf(entries, destination) {
  const existing = destination?.existingDocumentIds ?? null;
  const duplicates = [];
  const addable = [];
  for (const entry of entries || []) {
    if (existing?.has(entry.documentId)) duplicates.push(entry);
    else addable.push(entry);
  }
  const remaining = destination?.room?.remaining;
  const roomLeft = Number.isFinite(remaining) ? Math.max(0, remaining) : Infinity;
  const over = Math.max(0, addable.length - roomLeft);
  const members = destination?.sharing?.members;
  const sharingMembers = Number.isInteger(members) && members > 0 ? members : 0;
  const warnings = [];
  if (over > 0) warnings.push('over');
  if (duplicates.length > 0) warnings.push('duplicates');
  if (sharingMembers > 0) warnings.push('sharing');
  return { addable, duplicates, roomLeft, over, sharingMembers, warnings };
}

/**
 * Whether the selection may be added without the review (frontend.md 1.8):
 * one to {@link FAST_PATH_MAX} documents and nothing the review would warn
 * about. Otherwise Ctrl/Cmd+Enter opens the review.
 *
 * @param {Array<{documentId: string}>} entries
 * @param {Object} destination - As {@link reviewChecksOf}.
 * @returns {boolean}
 */
export function canAddWithoutReview(entries, destination) {
  const count = (entries || []).length;
  if (count < 1 || count > FAST_PATH_MAX) return false;
  return reviewChecksOf(entries, destination).warnings.length === 0;
}

/**
 * The selection grouped by the profile each document was found in, in the
 * order the profiles first appear (UX 4.9: "grouped by profile").
 *
 * @param {Array<{documentId: string, profile?: string|null}>} entries
 * @returns {Array<{profile: string|null, entries: Object[]}>}
 */
export function groupByProfile(entries) {
  const groups = new Map();
  for (const entry of entries || []) {
    const profile = entry.profile ?? null;
    if (!groups.has(profile)) groups.set(profile, []);
    groups.get(profile).push(entry);
  }
  return [...groups.entries()].map(([profile, list]) => ({ profile, entries: list }));
}
