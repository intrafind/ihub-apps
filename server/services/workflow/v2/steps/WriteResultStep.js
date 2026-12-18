// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Write result step (#3774): renders its template with the variables it
 * names, each bound to one reference, and returns the text as an artifact
 * `{ name, text, bytes }`, with `format` when the step sets one. The template
 * sees nothing else, and a value that holds `{{…}}` is written as it is.
 *
 * Where a result goes is the workflow's own: its `results` name the artifacts
 * a caller (the run page, the API, MCP, A2A) gets back. Nothing the run reads
 * (an input, a document, a model's answer) can name another target.
 *
 * @module services/workflow/v2/steps/WriteResultStep
 */
import { renderTemplate } from '../../../templating/renderTemplate.js';
import { resolveReference } from '../references.js';

/**
 * @param {Object} params
 * @param {Object} params.step - The Write result step of the definition.
 * @param {import('../references.js').ReferenceScope} params.scope
 * @returns {Promise<{output: {artifact: {name: string, text: string, bytes: number, format?: string}}}>}
 */
export async function runWriteResultStep({ step, scope }) {
  const variables = {};
  for (const [name, reference] of Object.entries(step.variables || {})) {
    variables[name] = resolveReference(reference, scope);
  }
  const text = renderTemplate(step.template, variables, { opaqueValues: true });
  return {
    output: {
      artifact: {
        name: step.name,
        text,
        bytes: Buffer.byteLength(text, 'utf8'),
        ...(step.format ? { format: step.format } : {})
      }
    }
  };
}
