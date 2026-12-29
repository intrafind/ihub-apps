// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a run read content from outside iHub's control in its steps (#3785).
 * Each step works in a run context of its own, so a step's taint does not
 * reach the next one by itself: what the engine stored of the steps says it.
 *
 * @module services/workflow/v2/outsideContent
 */

/**
 * Whether a step brought content from outside into the run: an Agent or an
 * Action step that read it and Find documents (their evidence), an Extract
 * step (its records are untrusted).
 *
 * @param {Object|null|undefined} entry - A step's stored entry, or its result.
 * @returns {boolean}
 */
export function stepReadOutsideContent(entry) {
  return entry?.evidence?.tainted === true || entry?.output?.tainted === true;
}

/**
 * Whether an item of a For each read content from outside, in this round or
 * an earlier one.
 *
 * @param {Object|null|undefined} item
 * @returns {boolean}
 */
export function itemReadOutsideContent(item) {
  return item?.tainted === true || Object.values(item?.steps || {}).some(stepReadOutsideContent);
}

/**
 * Whether a step of the run so far read content from outside, inside a For
 * each too.
 *
 * @param {Object<string, Object>} stepStates
 * @returns {boolean}
 */
export function runReadOutsideContent(stepStates = {}) {
  return Object.values(stepStates || {}).some(
    entry =>
      stepReadOutsideContent(entry) ||
      Object.values(entry?.items || {}).some(itemReadOutsideContent)
  );
}
