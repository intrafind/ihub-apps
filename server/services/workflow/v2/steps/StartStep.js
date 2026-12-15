// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Start step (#3774): its output is the workflow inputs it declares,
 * read from the start data. A default also applies to an empty value; a file
 * input is always a list. A required input without a value fails the step.
 *
 * Minimal here (slice F PR 59); PR 61 completes it.
 *
 * @module services/workflow/v2/steps/StartStep
 */

/** Whether a value counts as empty, so a default applies. */
function isEmpty(value) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** An error with a code. */
function stepError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * @param {Object} params
 * @param {Object} params.step - The Start step of the definition.
 * @param {Object} params.startData - What the run was started with.
 * @returns {Promise<{output: Object}>}
 */
export async function runStartStep({ step, startData = {} }) {
  const output = {};
  for (const [name, input] of Object.entries(step.inputs || {})) {
    let value = Object.hasOwn(startData, name) ? startData[name] : undefined;
    if (isEmpty(value) && input.default !== undefined) value = structuredClone(input.default);
    if (input.type === 'files' && value !== undefined && value !== null && !Array.isArray(value)) {
      value = [value];
    }
    if (isEmpty(value) && input.required) {
      throw stepError('STEP_INPUT_MISSING', `The input "${name}" is required`);
    }
    output[name] = value === undefined ? null : value;
  }
  return { output };
}
