// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a run read content from outside iHub's control in its steps (#3785).
 * Each step works in a run context of its own, so a step's taint does not
 * reach the next one by itself: what the engine stored of the steps says it.
 *
 * @module services/workflow/v2/outsideContent
 */

import { installedIntegrationById } from '../../integrations/installedRefs.js';

/**
 * Whether the documents of a Find documents source come from outside. A
 * project and iFinder hold the company's own; an admin can say otherwise for
 * iFinder (`approval.content` of its installation).
 *
 * @param {string} source - `step.source`
 * @returns {boolean}
 */
export function sourceIsOutside(source) {
  if (source === 'project') return false;
  if (source === 'ifinder') {
    return installedIntegrationById('ifinder')?.approval?.content === 'outside';
  }
  return true;
}

/**
 * Whether a step brought content from outside into the run (its evidence): an
 * Agent or an Action step that read it, or Find documents in a source from
 * outside. An Extract step reads only what earlier steps brought.
 *
 * @param {Object|null|undefined} entry - A step's stored entry, or its result.
 * @returns {boolean}
 */
export function stepReadOutsideContent(entry) {
  return entry?.evidence?.tainted === true;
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
