// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The checks of a whole-plan change (#3788): a run that writes its own plan
 * sends the whole new plan each time, and the server compares it with the last
 * revision. Pure functions; `DefinitionStore.amend` stores what passes.
 *
 * The rules, in the order they are checked:
 *
 * 1. The plan is a valid list of version 2 steps (`PLAN_INVALID`, one entry
 *    in `errors` per problem, each with a JSON pointer into the plan).
 * 2. It stays within `platform.workflows.plan` (`PLAN_LIMIT_REACHED`, with
 *    `details.limit` and `details.value`). A For each without `limit` gets
 *    `maxForEachItems`.
 * 3. A step that has started (any status but pending; a body step has the
 *    status of its For each) is in the new plan unchanged
 *    (`PLAN_STEP_IMMUTABLE`, with `details.steps`). An unchanged finished step
 *    keeps its result; new and changed open steps run.
 *
 * @module services/workflow/v2/planAmend
 */
import { z } from 'zod';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import {
  checkStepGraph,
  resultsSchemaV2,
  stepSchemaV2
} from '../../../validators/workflowStepSchemaV2.js';
import { STEP_STATUS } from './plan.js';

/** A plan as a run sends it: the steps, and optionally the results. */
const planSchema = z
  .object({
    steps: z.array(stepSchemaV2).min(1),
    results: resultsSchemaV2.optional()
  })
  .strict()
  .superRefine(checkStepGraph);

/** A Zod path as a JSON pointer (`/steps/2/prompt`). */
function pointerOf(path) {
  return `/${path.map(part => String(part).replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
}

/**
 * The plan, parsed, or the problems that make it invalid.
 *
 * @param {unknown} plan
 * @returns {{plan: {steps: Object[], results?: Object}}|{errors: {pointer: string, message: string}[]}}
 */
export function parsePlan(plan) {
  const parsed = planSchema.safeParse(plan);
  if (parsed.success) return { plan: parsed.data };
  return {
    errors: parsed.error.issues.slice(0, 50).map(issue => ({
      pointer: pointerOf(issue.path),
      message: issue.message
    }))
  };
}

/**
 * The first limit a parsed plan exceeds, or null. Fills in the `limit` of a
 * For each that has none, in place: the limit the same For each had in the
 * last revision, so an unchanged plan stays unchanged after an admin changed
 * the default, or the default of this installation for a new one.
 *
 * @param {{steps: Object[]}} plan - A parsed plan.
 * @param {ReturnType<import('./planLimits.js').planLimits>} limits
 * @param {Object[]} [before] - The steps of the last revision.
 * @returns {{limit: string, value: number, max: number}|null}
 */
export function exceededLimitOf(plan, limits, before = []) {
  if (plan.steps.length > limits.maxSteps) {
    return { limit: 'maxSteps', value: plan.steps.length, max: limits.maxSteps };
  }
  const depth = plan.steps.some(step => step.parent !== undefined) ? 2 : 1;
  if (depth > limits.maxDepth) return { limit: 'maxDepth', value: depth, max: limits.maxDepth };
  for (const step of plan.steps) {
    if (step.kind !== 'for-each') continue;
    if (step.limit === undefined) {
      const was = before.find(entry => entry.id === step.id && entry.kind === 'for-each');
      step.limit = Number.isInteger(was?.limit) ? was.limit : limits.maxForEachItems;
    }
    if (step.limit > limits.maxForEachItems) {
      return { limit: 'maxForEachItems', value: step.limit, max: limits.maxForEachItems };
    }
    if ((step.parallel ?? 1) > limits.maxForEachWidth) {
      return { limit: 'maxForEachWidth', value: step.parallel, max: limits.maxForEachWidth };
    }
  }
  return null;
}

/**
 * The status of a step for what a plan may change: `pending` only for a step
 * that has not started. A For each that waits to go on (an answer resumed it,
 * a restart) is pending again but keeps the items it worked on: it counts as
 * `started`.
 *
 * @param {Object|undefined} entry - The step's entry.
 * @returns {string}
 */
export function startedStatusOf(entry) {
  const status = entry?.status ?? STEP_STATUS.PENDING;
  if (status !== STEP_STATUS.PENDING) return status;
  const progressed = entry?.startedAt || Object.keys(entry?.items || {}).length > 0;
  return progressed ? 'started' : STEP_STATUS.PENDING;
}

/**
 * A step as its schema reads it, so defaults the schema fills in do not count
 * as a change. A step the schema refuses is compared as it is.
 */
function sameStep(a, b) {
  const read = step => {
    const parsed = stepSchemaV2.safeParse(step);
    return canonicalJson(parsed.success ? parsed.data : step);
  };
  return read(a) === read(b);
}

/**
 * What a new plan changes against the last revision, and which started steps
 * it would change or remove.
 *
 * @param {Object[]} before - The steps of the last revision.
 * @param {Object[]} after - The steps of the new plan.
 * @param {Object<string, {status?: string}>} [stepStates] - The run's step entries.
 * @returns {{added: string[], changed: string[], removed: string[], kept: string[],
 *   immutable: {id: string, status: string, change: 'added'|'changed'|'removed'}[]}}
 */
export function diffPlan(before, after, stepStates = {}) {
  const old = new Map(before.map(step => [step.id, step]));
  const next = new Map(after.map(step => [step.id, step]));
  const statusOf = step => startedStatusOf(stepStates?.[step.parent ?? step.id]);
  const out = { added: [], changed: [], removed: [], kept: [], immutable: [] };
  for (const step of after) {
    const was = old.get(step.id);
    if (!was) out.added.push(step.id);
    else if (sameStep(was, step)) out.kept.push(step.id);
    else out.changed.push(step.id);
  }
  for (const step of before) {
    if (!next.has(step.id)) out.removed.push(step.id);
  }
  for (const step of before) {
    const status = statusOf(step);
    if (status === STEP_STATUS.PENDING) continue;
    if (out.removed.includes(step.id))
      out.immutable.push({ id: step.id, status, change: 'removed' });
    else if (out.changed.includes(step.id)) {
      out.immutable.push({ id: step.id, status, change: 'changed' });
    }
  }
  // A step that comes under a For each that has started, new or moved there,
  // would run for some of its items only: the For each stays as it started.
  const listed = new Set(out.immutable.map(entry => entry.id));
  for (const step of after) {
    if (!step.parent || listed.has(step.id)) continue;
    const status = startedStatusOf(stepStates?.[step.parent]);
    if (status === STEP_STATUS.PENDING) continue;
    const was = old.get(step.id);
    if (!was) out.immutable.push({ id: step.id, status, change: 'added' });
    else if (was.parent !== step.parent) {
      out.immutable.push({ id: step.id, status, change: 'changed' });
    }
  }
  return out;
}

/**
 * A plan, parsed and within the limits, with the defaults the limits fill in.
 *
 * @param {unknown} plan
 * @param {ReturnType<import('./planLimits.js').planLimits>} limits
 * @returns {{steps: Object[], results?: Object}}
 * @throws {ServiceError} `PLAN_INVALID` or `PLAN_LIMIT_REACHED`.
 */
function checkedPlanOf(plan, limits, before = []) {
  const parsed = parsePlan(plan);
  if (parsed.errors) {
    throw new ServiceError('PLAN_INVALID', 'The plan is not valid', { details: parsed.errors });
  }
  const exceeded = exceededLimitOf(parsed.plan, limits, before);
  if (exceeded) {
    throw new ServiceError(
      'PLAN_LIMIT_REACHED',
      `The plan exceeds ${exceeded.limit} (${exceeded.value}, at most ${exceeded.max})`,
      { details: exceeded }
    );
  }
  return parsed.plan;
}

/**
 * The first plan of a run that writes its own plan, checked as every later
 * revision is: the same schema, the same limits, the same filled-in defaults,
 * so sending it again unchanged changes nothing.
 *
 * @param {Object} definition - The definition the run starts with.
 * @param {Object} options
 * @param {ReturnType<import('./planLimits.js').planLimits>} options.limits
 * @returns {Object} The definition with the checked steps and results.
 * @throws {ServiceError} `PLAN_INVALID` or `PLAN_LIMIT_REACHED`.
 */
export function checkFirstPlan(definition, { limits }) {
  const plan = checkedPlanOf(
    {
      steps: definition.steps || [],
      ...(definition.results !== undefined ? { results: definition.results } : {})
    },
    limits
  );
  const checked = { ...definition, steps: plan.steps };
  if (plan.results !== undefined) checked.results = plan.results;
  return checked;
}

/**
 * Check a whole new plan against the last revision.
 *
 * @param {Object} current - The definition of the last revision.
 * @param {unknown} plan - The new plan (`{ steps, results? }`).
 * @param {Object} options
 * @param {ReturnType<import('./planLimits.js').planLimits>} options.limits
 * @param {Object<string, Object>} [options.stepStates] - The run's step entries.
 * @returns {{definition: Object, changes: {added: string[], changed: string[],
 *   removed: string[], kept: string[]}}} The new definition and what it changes.
 * @throws {ServiceError} `PLAN_INVALID`, `PLAN_LIMIT_REACHED` or `PLAN_STEP_IMMUTABLE`.
 */
export function checkPlanChange(current, plan, { limits, stepStates = {} }) {
  const parsed = { plan: checkedPlanOf(plan, limits, current.steps || []) };
  const diff = diffPlan(current.steps || [], parsed.plan.steps, stepStates);
  if (diff.immutable.length > 0) {
    const names = diff.immutable.map(entry => `"${entry.id}" (${entry.change})`).join(', ');
    throw new ServiceError(
      'PLAN_STEP_IMMUTABLE',
      `A step that has started cannot be changed or removed, nor get new steps: ${names}`,
      { details: { steps: diff.immutable } }
    );
  }
  const definition = { ...structuredClone(current), steps: parsed.plan.steps };
  if (parsed.plan.results !== undefined) definition.results = parsed.plan.results;
  else delete definition.results;
  const { immutable: _none, ...changes } = diff;
  return { definition, changes };
}
