// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Changes a person makes to an agent's plan before approving it, as pure
 * functions on the plan (`{ doneCriteria, steps }`, the format of
 * `server/services/agents/planMode.js`). Every function returns a new plan.
 *
 * They keep a plan that can run: a step is only moved behind what it reads,
 * and a step another one needs is not taken out. The server checks the plan
 * again when it is approved; what it refuses is said in the chat.
 *
 * @module features/chat/components/plan/planEdits
 */

/** What a step of a loop reads the current item as. */
const ITEM = 'item';
/** The results one step reads at most, as the server allows. */
const MAX_USES = 20;

/** The step ids a step cannot work without (not the `uses` of an agent step). */
function needsOf(step) {
  if (step.kind === 'loop') return [step.over];
  if (step.kind === 'branch') return [step.when?.step];
  if (step.kind === 'action') {
    return Object.values(step.with || {})
      .filter(value => value && typeof value === 'object' && value.from !== ITEM)
      .map(value => value.from);
  }
  return [];
}

/** Every step id a step names as coming before it. */
function readsOf(step) {
  return step.kind === 'agent' ? (step.uses || []).filter(id => id !== ITEM) : needsOf(step);
}

/** The ids of the steps a branch decides on. */
function armIdsOf(step) {
  return step.kind === 'branch' ? [...(step.ifTrue || []), ...(step.ifFalse || [])] : [];
}

/** Every step, the steps of a loop after it. */
function allSteps(plan) {
  return plan.steps.flatMap(step => [step, ...(step.kind === 'loop' ? step.steps : [])]);
}

/** The ids of all steps in an arm of a branch. */
function armedIds(plan) {
  return new Set(plan.steps.flatMap(armIdsOf));
}

/**
 * The steps as the card lists them, numbered like the plan of a run ("4." and
 * "4.1." for a step of a loop).
 *
 * @param {Object} plan
 * @returns {{step: Object, number: string, loop: Object|null}[]}
 */
export function planRows(plan) {
  return (plan?.steps || []).flatMap((step, index) => [
    { step, number: `${index + 1}.`, loop: null },
    ...(step.kind === 'loop' ? step.steps : []).map((inner, at) => ({
      step: inner,
      number: `${index + 1}.${at + 1}.`,
      loop: step
    }))
  ]);
}

/** Whether every step comes after what it reads, and the last one can write the answer. */
function canRun(plan) {
  const seen = new Set();
  for (const step of plan.steps) {
    if (readsOf(step).some(id => !seen.has(id))) return false;
    if (armIdsOf(step).some(id => seen.has(id))) return false;
    if (step.kind === 'loop') {
      const inLoop = new Set(seen);
      for (const inner of step.steps) {
        if (readsOf(inner).some(id => !inLoop.has(id))) return false;
        inLoop.add(inner.id);
      }
    }
    seen.add(step.id);
  }
  const last = plan.steps.at(-1);
  return last?.kind === 'agent' && !armedIds(plan).has(last.id);
}

/** The plan with a function applied to the list of steps that holds `id`. */
function withList(plan, id, change) {
  if (plan.steps.some(step => step.id === id)) return { ...plan, steps: change(plan.steps) };
  return {
    ...plan,
    steps: plan.steps.map(step =>
      step.kind === 'loop' && step.steps.some(inner => inner.id === id)
        ? { ...step, steps: change(step.steps) }
        : step
    )
  };
}

/**
 * The plan with some fields of one step changed.
 *
 * @param {Object} plan
 * @param {string} id
 * @param {Object} patch
 * @returns {Object}
 */
export function changeStep(plan, id, patch) {
  return withList(plan, id, steps =>
    steps.map(step => (step.id === id ? { ...step, ...patch } : step))
  );
}

/** Two neighbours in the other order; the one that is now later reads the other. */
function swapped(first, second) {
  if (second.kind !== 'agent' || !second.uses?.includes(first.id)) return [second, first];
  const uses = first.uses || [];
  return [
    { ...second, uses: second.uses.filter(id => id !== first.id) },
    first.kind === 'agent' && uses.length < MAX_USES
      ? { ...first, uses: [...uses, second.id] }
      : first
  ];
}

/**
 * The plan with one step moved one place up or down among its neighbours, or
 * null when it cannot go there. Two agent steps swap what they read, too: the
 * later one reads the earlier one's result.
 *
 * @param {Object} plan
 * @param {string} id
 * @param {-1|1} by
 * @returns {Object|null}
 */
export function moveStep(plan, id, by) {
  let moved = false;
  const next = withList(plan, id, steps => {
    const from = steps.findIndex(step => step.id === id);
    const to = from + by;
    if (to < 0 || to >= steps.length) return steps;
    moved = true;
    const at = Math.min(from, to);
    const out = [...steps];
    out.splice(at, 2, ...swapped(steps[at], steps[at + 1]));
    return out;
  });
  return moved && canRun(next) ? next : null;
}

/**
 * The plan without one step. A branch takes the steps it decides on with it;
 * steps that read the result of a removed one no longer do.
 *
 * @param {Object} plan
 * @param {string} id
 * @returns {{plan: Object}|{neededBy: string}|{last: true}} The new plan; or the number of
 *   the step that needs this one; or that the plan would have no step left to write the answer.
 */
export function removeStep(plan, id) {
  const target = allSteps(plan).find(step => step.id === id);
  if (!target) return { plan };
  const gone = new Set([id, ...armIdsOf(target)]);
  for (const step of plan.steps) {
    if (gone.has(step.id) && step.kind === 'loop') step.steps.forEach(inner => gone.add(inner.id));
  }
  for (const { step, number } of planRows(plan)) {
    if (gone.has(step.id)) continue;
    const emptied =
      (step.kind === 'branch' && step.ifTrue.every(armId => gone.has(armId))) ||
      (step.kind === 'loop' && step.steps.every(inner => gone.has(inner.id)));
    if (emptied || needsOf(step).some(need => gone.has(need))) {
      return { neededBy: number.replace(/\.$/, '') };
    }
  }
  const clean = steps =>
    steps
      .filter(step => !gone.has(step.id))
      .map(step => {
        if (step.kind === 'agent' && step.uses?.some(used => gone.has(used))) {
          return { ...step, uses: step.uses.filter(used => !gone.has(used)) };
        }
        if (step.kind === 'branch') {
          return {
            ...step,
            ifTrue: step.ifTrue.filter(armId => !gone.has(armId)),
            ...(step.ifFalse ? { ifFalse: step.ifFalse.filter(armId => !gone.has(armId)) } : {})
          };
        }
        return step.kind === 'loop' ? { ...step, steps: clean(step.steps) } : step;
      });
  const next = { ...plan, steps: clean(plan.steps) };
  return canRun(next) ? { plan: next } : { last: true };
}

/** An id no step of the plan has. */
function freeId(plan) {
  const taken = new Set(allSteps(plan).map(step => step.id));
  let n = taken.size + 1;
  while (taken.has(`step_${n}`)) n += 1;
  return `step_${n}`;
}

/**
 * The plan with a new step before the last one. It reads the results of the
 * steps before it, and the last step reads its result.
 *
 * @param {Object} plan
 * @returns {{plan: Object, id: string}}
 */
export function addStep(plan) {
  const id = freeId(plan);
  const before = plan.steps.slice(0, -1);
  const last = plan.steps.at(-1);
  const arms = armedIds(plan);
  const uses = before
    .filter(step => step.kind !== 'branch' && !arms.has(step.id))
    .map(step => step.id)
    .slice(-MAX_USES);
  const step = {
    id,
    title: '',
    kind: 'agent',
    instructions: '',
    ...(uses.length > 0 ? { uses } : {})
  };
  const lastUses = last.uses || [];
  return {
    id,
    plan: {
      ...plan,
      steps: [
        ...before,
        step,
        lastUses.length < MAX_USES ? { ...last, uses: [...lastUses, id] } : last
      ]
    }
  };
}

/** How many steps the plan has, the steps of its loops included. */
export function stepCount(plan) {
  return allSteps(plan).length;
}

/**
 * The fields a person left empty: `<step id>.<field>` and `criteria.<index>`.
 *
 * @param {Object} plan
 * @returns {Set<string>}
 */
export function emptyFields(plan) {
  const out = new Set();
  const blank = text => !String(text ?? '').trim();
  for (const step of allSteps(plan)) {
    if (blank(step.title)) out.add(`${step.id}.title`);
    if (step.kind === 'agent' && blank(step.instructions)) out.add(`${step.id}.instructions`);
    if (step.kind === 'ask' && blank(step.question)) out.add(`${step.id}.question`);
  }
  plan.doneCriteria.forEach((text, index) => {
    if (blank(text)) out.add(`criteria.${index}`);
  });
  return out;
}
