// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { branchArms, stepConditions } from '../../../../../../shared/workflowBranches.js';
import { holderOf, listOf, readsOf, updateStep } from './stepListModel';

/**
 * What the editors say about the Branch steps above a step: which way each must
 * go for the step to run, and which one makes no difference to it although the
 * step waits for a step of its arms. The second is easy to get wrong: a step
 * below an approval that is in no arm also runs after a refusal.
 *
 * @module features/workflows/editor/steps/branchNotes
 */

/**
 * Reads the notes of many steps of one workflow: what the steps read and the
 * conditions of a list are worked out once, not once per step.
 *
 * @param {Object[]} steps
 * @returns {(step: Object) => {only: Array<{branch: string, arm: 'ifTrue'|'ifFalse'}>, either: string|null, movable: boolean}}
 *   `either` is the outermost Branch the step runs after whichever way it goes;
 *   `movable` says whether the step can be put in an arm of it.
 */
export function branchNotesReader(steps) {
  const byId = new Map(steps.map(entry => [entry.id, entry]));
  const lists = new Map();
  const listInfo = parent => {
    if (!lists.has(parent)) {
      const list = listOf(steps, parent);
      const reads = new Map();
      const readsIn = id => {
        if (!reads.has(id)) {
          const holders = [...readsOf(byId.get(id) || {})]
            .map(read => holderOf(byId, read, parent))
            .filter(holder => holder && holder !== id);
          reads.set(id, holders);
        }
        return reads.get(id);
      };
      lists.set(parent, {
        readsIn,
        conditionsOf: stepConditions(list, readsIn),
        arms: branchArms(list)
      });
    }
    return lists.get(parent);
  };
  return step => notesOf(step, byId, listInfo(step.parent ?? null));
}

/**
 * The notes of one step, see `branchNotesReader`.
 *
 * @param {Object[]} steps
 * @param {Object} step
 */
export function branchNotesOf(steps, step) {
  return branchNotesReader(steps)(step);
}

function notesOf(step, byId, { readsIn, conditionsOf, arms }) {
  const parent = step.parent ?? null;
  const own = conditionsOf(step.id);
  const before = [...(step.after || []), ...readsIn(step.id)].filter(
    id => byId.has(id) && (byId.get(id).parent ?? null) === parent
  );
  const open = new Set(before.flatMap(id => [...conditionsOf(id).keys()]));
  own.forEach((_arm, branch) => open.delete(branch));
  const either =
    [...open].find(branch => ![...conditionsOf(branch).keys()].some(outer => open.has(outer))) ??
    null;
  return {
    only: [...own].map(([branch, arm]) => ({ branch, arm })),
    either,
    // A step is in the arm of at most one Branch.
    movable: either !== null && !arms.has(step.id)
  };
}

/**
 * Puts a step in an arm of a Branch, so it runs only when the Branch goes that way.
 *
 * @param {Object} workflow
 * @param {string} id - The step.
 * @param {string} branchId
 * @param {'ifTrue'|'ifFalse'} arm
 * @param {Object} [options] - See `normalizeStepWorkflow`.
 * @returns {Object} The workflow
 */
export function putInArm(workflow, id, branchId, arm, options = {}) {
  const branch = workflow.steps.find(step => step.id === branchId);
  return updateStep(
    workflow,
    branchId,
    { ...branch, [arm]: [...new Set([...(branch[arm] || []), id])] },
    options
  );
}
