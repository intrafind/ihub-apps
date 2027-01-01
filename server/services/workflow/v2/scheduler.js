// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The order of the steps of a new-engine execution (#3788), derived from the
 * definition alone: a stored definition has no edges and no `assign`. A step
 * depends on
 *
 * - the Start step, which checks the inputs,
 * - every step it reads (a reference `steps.<id>…` in any of its fields),
 * - every step its `after` list names (order only, nothing is read), and
 * - the Branch whose arm it is in.
 *
 * A step is **ready** when it has not run and every step it depends on has
 * completed or was skipped. A step is **skipped** when it is in the arm of a
 * Branch that took the other arm (or was skipped itself), or when it reads a
 * step that was skipped: what it would read does not exist. A step named only
 * in `after` orders and is never read, so a step after a skipped one still
 * runs (the join after a Branch).
 *
 * A step that reads steps of both arms of a Branch joins them: one of them is
 * always skipped, so it runs with what the other one gave, and the skipped one
 * reads as missing. It is skipped only when no step it reads from the arms ran.
 *
 * A Branch says which arm it took in its output: `{ arm: 'ifTrue' | 'ifFalse' }`.
 *
 * A For each also depends on the top-level steps its body steps read or
 * name in `after`: its items read them while it runs.
 *
 * The engine runs the ready steps one at a time, in the order of the
 * definition. The steps inside a For each body run in the order of
 * `forEach.js#bodyOf`, per item; {@link skippedAmong} skips them as here.
 *
 * @module services/workflow/v2/scheduler
 */
import {
  BRANCH_ARMS,
  excludeEachOther,
  stepConditions
} from '../../../../shared/workflowBranches.js';
import { dependenciesOfStep, referencesOfStep } from '../../../validators/workflowStepSchemaV2.js';
import { parseReference } from './references.js';
import { STEP_STATUS, branchMapOf } from './plan.js';

/** Statuses after which a step that depends on this one may run. */
const SETTLED = new Set([STEP_STATUS.COMPLETED, STEP_STATUS.SKIPPED]);

/** Statuses with which the step has not started. */
function isPending(entry) {
  return (entry?.status ?? STEP_STATUS.PENDING) === STEP_STATUS.PENDING;
}

/** The top-level steps of a definition, in its order. */
function topLevelOf(definition) {
  return (definition?.steps || []).filter(step => step.parent === undefined);
}

/** The steps inside a For each, at any depth. */
function bodyStepsOf(all, loopId) {
  const out = [];
  const parents = new Set([loopId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of all) {
      if (parents.has(step.parent) && !out.includes(step)) {
        out.push(step);
        if (step.kind === 'for-each') parents.add(step.id);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * What each top-level step depends on, and how.
 *
 * @param {Object} definition - The definition the execution runs on.
 * @returns {Map<string, {all: Set<string>, reads: Set<string>, branch: string|null}>}
 *   `all`: every step it waits for; `reads`: the steps it reads; `branch`: the
 *   Branch whose arm it is in.
 */
export function dependencyMapOf(definition) {
  const steps = topLevelOf(definition);
  const start = steps.find(step => step.kind === 'start');
  return dependencyMapAmong(steps, start?.id ?? null, definition?.steps || []);
}

/**
 * What each step of a list (the top-level steps, or the body of a For each)
 * depends on among the steps of that list.
 *
 * @param {Object[]} steps
 * @param {string|null} [startId] - A step every other one comes after (the Start step).
 * @param {Object[]} [allSteps] - Every step of the definition, to find the body of a For each.
 * @returns {Map<string, {all: Set<string>, reads: Set<string>, branch: string|null}>}
 */
export function dependencyMapAmong(steps, startId = null, allSteps = steps) {
  const known = new Set(steps.map(step => step.id));
  const branchOf = branchMapOf(steps);
  const map = new Map();
  for (const step of steps) {
    const reads = new Set();
    for (const { ref } of referencesOfStep(step)) {
      const parsed = parseReference(ref);
      if (parsed?.root === 'steps' && known.has(parsed.name) && parsed.name !== step.id) {
        reads.add(parsed.name);
      }
    }
    const all = new Set([...dependenciesOfStep(step, branchOf)].filter(id => known.has(id)));
    if (step.kind === 'for-each') {
      // What the body reads from outside the loop must be there before the
      // first item runs.
      for (const bodyStep of bodyStepsOf(allSteps, step.id)) {
        for (const { ref } of referencesOfStep(bodyStep)) {
          const parsed = parseReference(ref);
          if (parsed?.root === 'steps' && known.has(parsed.name) && parsed.name !== step.id) {
            reads.add(parsed.name);
            all.add(parsed.name);
          }
        }
        for (const id of bodyStep.after || []) {
          if (known.has(id) && id !== step.id) all.add(id);
        }
      }
    }
    // The Start step checks the inputs: every other step comes after it.
    if (startId && step.id !== startId) all.add(startId);
    map.set(step.id, { all, reads, branch: branchOf.get(step.id) ?? null });
  }
  return map;
}

/** The arm of `branch` a step is in, or null. */
function armOf(branch, stepId) {
  return BRANCH_ARMS.find(arm => (branch?.[arm] || []).includes(stepId)) ?? null;
}

/**
 * The steps that are skipped now: pending steps in an arm that was not taken
 * (or of a Branch that was skipped), or that read a skipped step without
 * reading one of the other arm that was not skipped. Skipping is applied until
 * nothing more changes, so a chain of readers is skipped at once.
 *
 * @param {Object} definition
 * @param {Object<string, Object>} steps - The state entry of each step.
 * @returns {string[]} Step ids, in the order of the definition.
 */
export function skippedSteps(definition, steps = {}) {
  return skippedAmong(topLevelOf(definition), steps, dependencyMapOf(definition));
}

/**
 * {@link skippedSteps} among the steps of a list: the top-level steps, or the
 * body of a For each with the entries of one item.
 *
 * @param {Object[]} list
 * @param {Object<string, Object>} steps - The state entry of each step.
 * @param {Map} [deps] - {@link dependencyMapAmong} of the list.
 * @returns {string[]} Step ids, in the order of the list.
 */
export function skippedAmong(list, steps = {}, deps = dependencyMapAmong(list)) {
  const byId = new Map(list.map(step => [step.id, step]));
  const status = id => steps[id]?.status ?? STEP_STATUS.PENDING;
  const conditionsOf = stepConditions(list, id => deps.get(id)?.reads ?? []);
  const skipped = new Set();
  const isSkipped = id => skipped.has(id) || status(id) === STEP_STATUS.SKIPPED;
  // A skipped step leaves a gap, unless a step of the other arm fills it.
  const leavesGap = (id, reads) =>
    isSkipped(id) &&
    ![...reads].some(
      other => !isSkipped(other) && excludeEachOther(conditionsOf(id), conditionsOf(other))
    );
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of list) {
      if (skipped.has(step.id) || !isPending(steps[step.id])) continue;
      const { reads, branch } = deps.get(step.id);
      let skip = [...reads].some(id => leavesGap(id, reads));
      if (!skip && branch) {
        if (isSkipped(branch)) skip = true;
        else if (status(branch) === STEP_STATUS.COMPLETED) {
          const taken = steps[branch]?.output?.arm;
          skip = armOf(byId.get(branch), step.id) !== taken;
        }
      }
      if (skip) {
        skipped.add(step.id);
        changed = true;
      }
    }
  }
  return list.filter(step => skipped.has(step.id)).map(step => step.id);
}

/**
 * The steps that may run now: pending, and every step they depend on has
 * completed or was skipped. Call {@link skippedSteps} first: a step that is to
 * be skipped can also look ready.
 *
 * @param {Object} definition
 * @param {Object<string, Object>} steps - The state entry of each step.
 * @returns {string[]} Step ids, in the order of the definition.
 */
export function readySteps(definition, steps = {}) {
  const deps = dependencyMapOf(definition);
  return topLevelOf(definition)
    .filter(step => isPending(steps[step.id]))
    .filter(step =>
      [...deps.get(step.id).all].every(id => SETTLED.has(steps[id]?.status ?? STEP_STATUS.PENDING))
    )
    .map(step => step.id);
}

/**
 * Whether every top-level step has completed or was skipped.
 *
 * @param {Object} definition
 * @param {Object<string, Object>} steps
 * @returns {boolean}
 */
export function allSettled(definition, steps = {}) {
  return topLevelOf(definition).every(step =>
    SETTLED.has(steps[step.id]?.status ?? STEP_STATUS.PENDING)
  );
}
