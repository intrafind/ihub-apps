// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { branchNotesOf } from './branchNotes';
import { listOf } from './stepListModel';

/**
 * How the step list shows the steps of one list: the steps below a Branch
 * indented under it by the way it must go, a place to add a step after each of
 * them, and a line for a way of a Branch that runs nothing. The order stays
 * the order of the list, which is the run order.
 *
 * @module features/workflows/editor/steps/stepListLayout
 */

/**
 * The Branches a step depends on, the outermost first.
 *
 * @returns {Array<{branch: string, arm: 'ifTrue'|'ifFalse'}>}
 */
function pathOf(steps, step, positions) {
  return [...branchNotesOf(steps, step).only].sort(
    (a, b) => positions.get(a.branch) - positions.get(b.branch)
  );
}

/**
 * The rows of one list.
 *
 * @param {Object[]} steps - All steps of the workflow.
 * @param {string|null} [parent=null] - A For each id, or null for the top level.
 * @returns {Array<{step: Object, path: Array<{branch: string, arm: string}>, apart: boolean,
 *   below: Array<{type: 'add'|'empty', depth: number, before: string|null,
 *   arm: {branch: string, arm: string}|null}>}>} `apart`: the step stands away from the other
 *   steps of its Branch, so its row must name the Branch. `below`: what stands under the step,
 *   a place to add one (`add`) or a way of a Branch without steps (`empty`). A step added there
 *   goes before the step `before` (null: to the end) and into `arm`.
 */
export function rowsOf(steps, parent = null) {
  const list = listOf(steps, parent);
  const positions = new Map(list.map((step, index) => [step.id, index]));
  const paths = list.map(step => pathOf(steps, step, positions));
  const armIn = (path, branch) => path?.find(entry => entry.branch === branch)?.arm;
  const isUsed = (branch, arm) => paths.some(path => armIn(path, branch) === arm);

  return list.map((step, index) => {
    const path = paths[index];
    const next = paths[index + 1];
    const before = list[index + 1]?.id ?? null;
    const below = [];
    const place = (type, depth, arm) => below.push({ type, depth, before, arm });
    const isLastOf = branch => !paths.slice(index + 1).some(later => armIn(later, branch));
    const row = { step, path, apart: isApart(index), below };

    if (step.kind === 'branch') {
      const depth = path.length + 1;
      const yes = isUsed(step.id, 'ifTrue');
      const no = isUsed(step.id, 'ifFalse');
      if (!yes) place('empty', depth, { branch: step.id, arm: 'ifTrue' });
      if (!yes && !no) place('empty', depth, { branch: step.id, arm: 'ifFalse' });
      const arm = armIn(next, step.id);
      if (arm) {
        place('add', depth, { branch: step.id, arm });
        return row;
      }
    }
    // From the innermost Branch outwards, until the next step is in the same one.
    for (let depth = path.length; depth > 0; depth -= 1) {
      const own = path[depth - 1];
      place('add', depth, own);
      const nextArm = armIn(next, own.branch);
      if (nextArm === own.arm) return row;
      if (own.arm === 'ifTrue' && isLastOf(own.branch) && !isUsed(own.branch, 'ifFalse')) {
        place('empty', depth, { branch: own.branch, arm: 'ifFalse' });
      }
      if (nextArm) return row;
    }
    // The end of the list has its own button.
    if (before) place('add', 0, null);
    return row;
  });

  function isApart(index) {
    const inner = paths[index].at(-1);
    if (!inner) return false;
    return list[index - 1]?.id !== inner.branch && !armIn(paths[index - 1], inner.branch);
  }
}
