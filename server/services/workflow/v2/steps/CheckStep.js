// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Check step (#3774, #3788): a model grades a value against criteria, in
 * one answer without tools, and the step returns
 *
 * - `verdict`: `pass` when every criterion is met, else `fail`. The code
 *   decides it from the criteria, never the model's own summary;
 * - `criteria`: `{ id, text, met, reason }` for each criterion, in order;
 * - `value`: what was graded last: the target, or its last revision;
 * - `revised`: whether `value` is a revision;
 * - `rounds`: the verdict and criteria of every grading, the first included.
 *
 * A Branch routes on the verdict: `{ "equals": [{ "ref": "steps.check.output.verdict" }, "pass"] }`.
 *
 * **Check rounds.** With `rounds` (0 to 2, default 0) a failed grading is
 * followed by a revise segment: the model rewrites the text so that it meets
 * the failed criteria, and the revision is graded again. The ceiling of
 * {@link MAX_CHECK_ROUNDS} holds in code whatever a file says. Only a text
 * is revised; any other target is graded once. Every grading and every
 * revision is a segment of the controlling run (`step:<id>:grade:<n>`,
 * `step:<id>:revise:<n>`), named after the item inside a For each.
 *
 * @module services/workflow/v2/steps/CheckStep
 */
import { MAX_CHECK_ROUNDS } from '../../../../validators/workflowStepSchemaV2.js';
import { resolveReference } from '../references.js';
import {
  budgetOf,
  modelError,
  segmentNameOf,
  stepError,
  stepPrincipal,
  structuredCheck
} from './modelStep.js';

/** The most characters of the target the model reads. */
export const MAX_TARGET_CHARS = 200_000;

/** What the grader is asked. Fixed in code; the step's `instructions` come after. */
export const GRADE_INSTRUCTIONS = [
  'Grade the text in the data block "target" against each criterion in the data block "criteria".',
  'For each criterion say whether the text meets it (met) and why, in one or two sentences (reason).',
  'Answer for every criterion, with its id.'
].join(' ');

/** What the reviser is asked. Fixed in code. */
export const REVISE_INSTRUCTIONS = [
  'Revise the text in the data block "target" so that it meets the criteria in the data block',
  '"failed", which say why it did not. Keep everything that already meets the other criteria.',
  'Answer with the whole revised text.'
].join(' ');

/** The shape of a grading. */
export const GRADE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          met: { type: 'boolean' },
          reason: { type: 'string' }
        },
        required: ['id', 'met', 'reason']
      }
    }
  },
  required: ['criteria']
});

/** The shape of a revision. */
export const REVISE_SCHEMA = Object.freeze({
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text']
});

/**
 * The criteria of a step with their ids: the given id, or `c1`, `c2`, … by
 * position.
 *
 * @param {Array<string|{id: string, text: string}>} criteria
 * @returns {Array<{id: string, text: string}>}
 */
export function criteriaOf(criteria = []) {
  return criteria.map((entry, index) =>
    typeof entry === 'string' ? { id: `c${index + 1}`, text: entry } : { ...entry }
  );
}

/**
 * The graded criteria, in the step's order, from the model's answer. A
 * criterion the answer leaves out is not met.
 *
 * @param {Array<{id: string, text: string}>} criteria
 * @param {{criteria?: Array<{id: string, met: boolean, reason: string}>}} answer
 * @returns {Array<{id: string, text: string, met: boolean, reason: string}>}
 */
export function gradedOf(criteria, answer) {
  const byId = new Map();
  for (const entry of answer?.criteria || []) {
    if (entry && typeof entry.id === 'string' && !byId.has(entry.id)) byId.set(entry.id, entry);
  }
  return criteria.map(({ id, text }) => {
    const graded = byId.get(id);
    return graded
      ? { id, text, met: graded.met === true, reason: String(graded.reason ?? '') }
      : { id, text, met: false, reason: 'The grading did not answer for this criterion.' };
  });
}

/** The text the model reads of a target. */
function textOfTarget(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2);
  return text.length > MAX_TARGET_CHARS ? text.slice(0, MAX_TARGET_CHARS) : text;
}

/**
 * @param {Object} [deps]
 * @param {Object} [deps.runService] - Has `runSegment` (default the shared RunService).
 * @returns {Function} The executor.
 */
export function createCheckStep({ runService = null } = {}) {
  return async function runCheckStep({
    step,
    scope,
    user,
    executionId,
    origin = 'person',
    loop = null,
    language = 'en',
    signal
  }) {
    const principal = stepPrincipal(user, 'Check');
    const service = runService ?? (await import('../../../run/RunService.js')).runService;
    const target = resolveReference(step.target, scope);
    if (target === undefined || target === null) {
      throw stepError('STEP_INPUT_MISSING', `The Check found nothing to grade at "${step.target}"`);
    }
    const criteria = criteriaOf(step.criteria);
    const segmentOf = segmentNameOf(step, loop);
    const budget = budgetOf(step);
    const check = structuredCheck(GRADE_SCHEMA);
    const reviseCheck = structuredCheck(REVISE_SCHEMA);
    // A text is revised; any other value is graded once.
    const maxRounds = typeof target === 'string' ? Math.min(step.rounds ?? 0, MAX_CHECK_ROUNDS) : 0;
    const segment = (mode, params) =>
      service.runSegment(executionId, {
        stepId: step.id,
        principal,
        origin,
        mode: 'structured',
        modelId: step.model || null,
        language,
        budget,
        signal,
        ...params,
        segment: `step:${segmentOf}:${mode}`
      });

    let value = target;
    const rounds = [];
    for (let round = 0; ; round += 1) {
      if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
      const graded = await segment(`grade:${round + 1}`, {
        instructions: step.instructions
          ? `${GRADE_INSTRUCTIONS}\n\n${step.instructions}`
          : GRADE_INSTRUCTIONS,
        values: { criteria },
        documents: [{ name: 'target', text: textOfTarget(value) }],
        schema: GRADE_SCHEMA
      });
      if (graded?.status !== 'ok') throw modelError(graded, 'The Check could not grade');
      const answer = check(graded.text);
      if (!answer.valid) {
        throw stepError('STEP_OUTPUT_INVALID', 'The grading does not have the shape of a grading');
      }
      const result = gradedOf(criteria, answer.value);
      const verdict = result.every(entry => entry.met) ? 'pass' : 'fail';
      rounds.push({ verdict, criteria: result });
      if (verdict === 'pass' || round >= maxRounds) {
        return {
          output: { verdict, criteria: result, value, revised: round > 0, rounds }
        };
      }
      const revision = await segment(`revise:${round + 1}`, {
        instructions: REVISE_INSTRUCTIONS,
        values: {
          failed: result.filter(entry => !entry.met).map(({ text, reason }) => ({ text, reason }))
        },
        documents: [{ name: 'target', text: textOfTarget(value) }],
        schema: REVISE_SCHEMA
      });
      if (revision?.status !== 'ok') throw modelError(revision, 'The Check could not revise');
      const revised = reviseCheck(revision.text);
      if (!revised.valid || typeof revised.value?.text !== 'string') {
        throw stepError(
          'STEP_OUTPUT_INVALID',
          'The revision does not have the shape of a revision'
        );
      }
      value = revised.value.text;
    }
  };
}

export const runCheckStep = createCheckStep();
