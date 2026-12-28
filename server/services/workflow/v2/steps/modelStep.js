// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the steps that call a model share (#3772): who they act for, their
 * budget, the check of a structured answer, and the error of a model call
 * that failed. A step reaches a model only through the run service
 * (`RunService.runSegment`); nothing under `workflow/v2/` imports the LLM
 * client or the tool runner.
 *
 * @module services/workflow/v2/steps/modelStep
 */
import { appOutputFormat, createOutputValidator } from '../../../inference/structuredOutput.js';

/** The most bytes a structured answer of a step may have, unless its token limit allows more. */
export const MAX_STRUCTURED_BYTES = 100_000;

/** About how many bytes a token of an answer takes. */
const BYTES_PER_TOKEN = 4;

/** An error with a code. */
export function stepError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * The segment name of a step: its id, and inside a For each the loop, the
 * item's number and the round after the first, so two items or rounds never
 * share one.
 *
 * @param {Object} step
 * @param {{id: string, index: number, round?: number}|null} loop
 * @returns {string}
 */
export function segmentNameOf(step, loop) {
  if (!loop) return step.id;
  const round = loop.round > 1 ? `:r${loop.round}` : '';
  return `${loop.id}:${loop.index + 1}${round}:${step.id}`;
}

/**
 * The person a step acts for. A step that calls a model does so with that
 * person's rights: a run without one (a schedule) cannot run it yet.
 *
 * @param {Object|null} user
 * @param {string} title - What the step is, for the message.
 * @returns {Object}
 * @throws {Error} `STEP_NEEDS_SIGNED_IN_USER`
 */
export function stepPrincipal(user, title) {
  if (!user || typeof user.id !== 'string' || user.id === 'anonymous' || user.id === 'system') {
    throw stepError(
      'STEP_NEEDS_SIGNED_IN_USER',
      `${title} runs with the rights of a signed-in person`
    );
  }
  return user;
}

/**
 * The budget of a step's model work, from its `limits`.
 *
 * @param {Object} step
 * @returns {{maxTokens?: number, maxWallClockMs?: number}}
 */
export function budgetOf(step) {
  const limits = step?.limits || {};
  return {
    ...(limits.maxTokens ? { maxTokens: limits.maxTokens } : {}),
    ...(limits.timeoutSeconds ? { maxWallClockMs: limits.timeoutSeconds * 1000 } : {})
  };
}

/**
 * The error of model work that did not answer.
 *
 * @param {Object} result - What the run service returned.
 * @param {string} message - The message when the result has none.
 * @returns {Error}
 */
export function modelError(result, message) {
  if (result?.aborted) return stepError('STEP_CANCELLED', 'The run was stopped');
  const error = stepError(
    result?.error?.code || 'STEP_MODEL_FAILED',
    result?.error?.message || message
  );
  // What the provider called it: a busy provider is worth another try (`repeat.js`).
  if (result?.error?.providerCode) error.providerCode = result.error.providerCode;
  if (result?.error?.status) error.status = result.error.status;
  return error;
}

/**
 * Check an answer against a schema: parsed, valid and within
 * {@link MAX_STRUCTURED_BYTES}. A step whose `limits.maxTokens` asks for a
 * longer answer gets the room for it.
 *
 * @param {Object} schema
 * @param {{maxTokens?: number}} [limits] - The step's limits.
 * @returns {(text: string) => {valid: true, value: unknown} | {valid: false, errors: Array}}
 */
export function structuredCheck(schema, limits = {}) {
  const maxBytes = Math.max(MAX_STRUCTURED_BYTES, (limits.maxTokens || 0) * BYTES_PER_TOKEN);
  const format = appOutputFormat({ outputSchema: schema });
  if (!format || format.compileError) {
    const message = format?.compileError || 'not a schema';
    return () => ({ valid: false, errors: [{ path: '/', message }] });
  }
  const validate = createOutputValidator(format);
  return text => {
    const verdict = validate(String(text ?? ''));
    if (!verdict.valid) return { valid: false, errors: verdict.errors || [] };
    if (Buffer.byteLength(verdict.text, 'utf8') > maxBytes) {
      return {
        valid: false,
        errors: [{ path: '/', message: `is larger than ${maxBytes} bytes` }]
      };
    }
    return { valid: true, value: verdict.value };
  };
}
