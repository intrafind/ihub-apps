// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Branch step (#3774): evaluates its condition and says which arm it
 * took, `{ arm: 'ifTrue' | 'ifFalse' }`. The scheduler skips the steps of the
 * other arm (`../scheduler.js`); inside a For each body the engine does the
 * same per item. A condition is JSON of the grammar in `../conditions.js`:
 * there are no expressions, and a value the run read cannot change it.
 *
 * @module services/workflow/v2/steps/BranchStep
 */
import { evaluateCondition } from '../conditions.js';

/**
 * @param {Object} params
 * @param {Object} params.step - The Branch step of the definition.
 * @param {import('../references.js').ReferenceScope} params.scope
 * @returns {Promise<{output: {arm: 'ifTrue'|'ifFalse'}}>}
 */
export async function runBranchStep({ step, scope }) {
  return { output: { arm: evaluateCondition(step.when, scope) ? 'ifTrue' : 'ifFalse' } };
}
