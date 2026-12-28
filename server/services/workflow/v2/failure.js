// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which step a failed execution stopped at, and why, as ids, titles and codes
 * (#4654). The run page and Admin → Runs name the step by it; what the step
 * read, was told or answered is not in it.
 *
 * @module services/workflow/v2/failure
 */
import { stepTitleOf } from './plan.js';
import { failureCategoryOf } from '../../run/failureCategory.js';

/** The title of a step in both languages of the interface. */
const titlesOf = step => ({ en: stepTitleOf(step, 'en'), de: stepTitleOf(step, 'de') });

/**
 * The step an error of an execution belongs to. For an item of a For each it
 * is the step inside it, with the number of the item.
 *
 * @param {Object|null|undefined} definition - The definition the execution ran.
 * @param {{stepId?: string|null, item?: number, itemStepId?: string}|null|undefined} error - An
 *   entry of the execution's `errors`.
 * @returns {{id: string, kind: string, title: {en: string, de: string}, item?: number}|null}
 */
export function failedStepOf(definition, error) {
  const id = error?.itemStepId || error?.stepId;
  const step = (definition?.steps || []).find(entry => entry.id === id);
  if (!step) return null;
  return {
    id: step.id,
    kind: step.kind,
    title: titlesOf(step),
    ...(error.itemStepId && Number.isInteger(error.item) ? { item: error.item } : {})
  };
}

/**
 * Why an execution failed, for its page.
 *
 * @param {Object} state - The execution state.
 * @param {Object|null|undefined} definition
 * @returns {{step: Object|null, code: string, category: string}|null} null when it did not fail
 */
export function failureOf(state, definition) {
  if (state?.status !== 'failed') return null;
  const error = state.errors?.at(-1);
  const code = String(error?.code || 'WORKFLOW_FAILED');
  return { step: failedStepOf(definition, error), code, category: failureCategoryOf(code) };
}
