// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Under which conditions the steps of a workflow run, read from its Branch
 * steps alone. The engine skips by it, and the editors say by it which steps
 * run whichever way a Branch goes: both must see the same.
 *
 * @module shared/workflowBranches
 */

/** The arms of a Branch step, as the definition and its output name them. */
export const BRANCH_ARMS = Object.freeze(['ifTrue', 'ifFalse']);

/**
 * The Branch whose arm each step is in, and which arm.
 *
 * @param {Object[]} steps
 * @returns {Map<string, {branch: string, arm: 'ifTrue'|'ifFalse'}>}
 */
export function branchArms(steps = []) {
  const arms = new Map();
  for (const step of steps) {
    if (step.kind !== 'branch') continue;
    for (const arm of BRANCH_ARMS) {
      for (const id of step[arm] || []) {
        if (!arms.has(id)) arms.set(id, { branch: step.id, arm });
      }
    }
  }
  return arms;
}

/**
 * The conditions of each step: the arm it is in, those around it, and those of
 * the steps it reads. A step that reads both arms of a Branch runs whichever
 * way it goes, so that Branch is no condition of it.
 *
 * @param {Object[]} steps - The steps of one list.
 * @param {(id: string) => Iterable<string>} readsOf - The steps of the list a step reads.
 * @returns {(id: string) => Map<string, string>} For a step: Branch id → arm.
 */
export function stepConditions(steps, readsOf) {
  const arms = branchArms(steps);
  const found = new Map();
  const conditionsOf = id => {
    if (found.has(id)) return found.get(id);
    const conditions = new Map();
    // Set first: a circle, which the validator refuses anyway, ends here.
    found.set(id, conditions);
    const both = new Set();
    for (const read of readsOf(id)) {
      for (const [branch, arm] of conditionsOf(read)) {
        if (conditions.has(branch) && conditions.get(branch) !== arm) both.add(branch);
        else conditions.set(branch, arm);
      }
    }
    both.forEach(branch => conditions.delete(branch));
    const own = arms.get(id);
    if (own) {
      for (const [branch, arm] of conditionsOf(own.branch)) conditions.set(branch, arm);
      conditions.set(own.branch, own.arm);
    }
    return conditions;
  };
  return conditionsOf;
}

/**
 * Whether two steps sit in different arms of a Branch, so at most one of them runs.
 *
 * @param {Map<string, string>} one - From {@link stepConditions}.
 * @param {Map<string, string>} other
 * @returns {boolean}
 */
export function excludeEachOther(one, other) {
  return [...one].some(([branch, arm]) => other.has(branch) && other.get(branch) !== arm);
}
