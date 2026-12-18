// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Write result step (#3774): renders its template with the variables it
 * names, each bound to one reference, and returns the text as an artifact
 * `{ name, text, bytes }`. The template sees nothing else.
 *
 * Minimal here (slice F PR 59); PR 61 adds delivery targets.
 *
 * @module services/workflow/v2/steps/WriteResultStep
 */
import { renderTemplate } from '../../../templating/renderTemplate.js';
import { resolveReference } from '../references.js';

/**
 * @param {Object} params
 * @param {Object} params.step - The Write result step of the definition.
 * @param {import('../references.js').ReferenceScope} params.scope
 * @returns {Promise<{output: {artifact: {name: string, text: string, bytes: number}}}>}
 */
export async function runWriteResultStep({ step, scope }) {
  const variables = {};
  for (const [name, reference] of Object.entries(step.variables || {})) {
    variables[name] = resolveReference(reference, scope);
  }
  const text = renderTemplate(step.template, variables, { opaqueValues: true });
  return {
    output: {
      artifact: { name: step.name, text, bytes: Buffer.byteLength(text, 'utf8') }
    }
  };
}
