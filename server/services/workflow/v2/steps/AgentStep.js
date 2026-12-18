// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Agent step (#3772): a model works on the step's instructions with the
 * tools the step names, on the run service (`RunService.runSegment`).
 *
 * By default the step is a segment of the execution's controlling run: it
 * reads the earlier Agent steps of the run (their instructions and answers,
 * in the order of the definition) and its calls are recorded in that run.
 * With `freshContext`, and always inside a For each, it is a sub-agent of
 * that run instead and reads nothing earlier. The workflow's `delegation` decides whether a segment may hand
 * work to a sub-agent (`off`: no `delegate` tool).
 *
 * The step's `variables` are the values it reads; a `{{name}}` of the
 * instructions names one, and the values reach the model as data, never as
 * instructions (`assemble/fromStep.js`). With an `outputSchema` the answer
 * must match it: the output then has `data` too, and an answer that does not
 * match fails the step with `STEP_OUTPUT_INVALID`.
 *
 * Output: `{ text, sources, data? }`.
 *
 * @module services/workflow/v2/steps/AgentStep
 */
import { resolveValue } from '../references.js';
import { budgetOf, modelError, stepError, stepPrincipal, structuredCheck } from './modelStep.js';

/** The values a step reads, by name. */
export function valuesOf(variables, scope) {
  const values = {};
  for (const [name, value] of Object.entries(variables || {})) {
    values[name] = resolveValue(value, scope);
  }
  return values;
}

/**
 * The earlier segments of the controlling run a segment step reads: every
 * Agent step before it in the definition that ran as a segment, outside a
 * For each, and has an answer.
 *
 * @param {Object|null} definition
 * @param {Object} scope
 * @param {Object} step
 * @returns {Array<{instructions: string, text: string}>}
 */
export function transcriptOf(definition, scope, step) {
  const transcript = [];
  for (const earlier of definition?.steps || []) {
    if (earlier.id === step.id) break;
    if (earlier.kind !== 'agent-step' || earlier.freshContext || earlier.parent) continue;
    const text = scope?.steps?.[earlier.id]?.output?.text;
    if (typeof text !== 'string') continue;
    transcript.push({ instructions: earlier.instructions, text });
  }
  return transcript;
}

/**
 * Make the Agent step with the run service it runs on (tests pass their own).
 *
 * @param {Object} [deps]
 * @param {{runSegment: Function}} [deps.runService]
 * @returns {Function}
 */
export function createAgentStep({ runService = null } = {}) {
  return async function runAgentStep({
    step,
    scope,
    user,
    executionId,
    definition = null,
    loop = null,
    language = 'en',
    signal
  }) {
    const principal = stepPrincipal(user, 'An Agent step');
    if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
    const service = runService ?? (await import('../../../run/RunService.js')).runService;
    // Inside a For each every item is a run of its own: items may run side by
    // side, and one item never reads another's conversation.
    const fresh = step.freshContext === true || loop !== null;
    const segment = `step:${step.id}`;
    const result = await service.runSegment(executionId, {
      stepId: step.id,
      segment,
      principal,
      mode: fresh ? 'fresh' : 'segment',
      instructions: step.instructions,
      system: step.system,
      transcript: fresh ? [] : transcriptOf(definition, scope, step),
      values: valuesOf(step.variables, scope),
      schema: step.outputSchema || null,
      tools: step.tools || [],
      modelId: step.model || null,
      delegation: definition?.delegation || 'normal',
      language,
      budget: budgetOf(step),
      signal
    });
    if (result?.status !== 'ok') throw modelError(result, 'The Agent step could not answer');
    const text = String(result.text ?? '');
    const output = { text, sources: result.sources ?? [] };
    if (step.outputSchema) {
      const verdict = structuredCheck(step.outputSchema)(text);
      if (!verdict.valid) {
        throw stepError(
          'STEP_OUTPUT_INVALID',
          `The answer does not match the step's output schema: ${verdict.errors
            .map(error => `${error.path} ${error.message}`)
            .join('; ')}`
        );
      }
      output.data = verdict.value;
    }
    return {
      output,
      evidence: {
        runId: result.runId,
        ...(fresh ? {} : { segment }),
        ...(result.model ? { model: result.model } : {}),
        ...(result.usage ? { usage: result.usage } : {})
      }
    };
  };
}

/** The Agent step on the server's run service. */
export const runAgentStep = createAgentStep();
