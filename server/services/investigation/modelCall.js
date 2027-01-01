// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `complete` function of the investigation pipeline for a configured model.
 *
 * No run id, `autoRun: false` and `confidential`: the text of a case reaches no ledger, no log, no
 * debug file and no span. Usage and the person's limit count, and guardrails check the call as
 * every other.
 *
 * @module services/investigation/modelCall
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { resolveMaxOutputTokens } from '../../../shared/outputTokens.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { runPlainTurn } from '../inference/plainTurn.js';

/** Waits before a call is tried again: a model server that restarts must not cost a long run. */
export const RETRY_WAITS_MS = Object.freeze([2_000, 15_000, 60_000, 180_000]);

/** So many answers may be unusable before the run is given up. */
const UNUSABLE_AT_LEAST = 5;
const UNUSABLE_SHARE = 0.25;

const blocked = () =>
  new ServiceError(
    'INVESTIGATION_BLOCKED',
    'A safety rule of this installation blocked a text of this case'
  );

/**
 * @param {Object} options
 * @param {Object} options.llmClient
 * @param {Object} options.model - A model from the configuration.
 * @param {Object} options.user - Whom usage and quota count for.
 * @param {AbortSignal} options.signal
 * @param {{ get: Function, put: Function }} options.answers - Answers of this run so far.
 * @param {boolean} [options.allowCloudModels] - Whether a guardrail may check the text with a model
 *   outside the organisation.
 * @param {readonly number[]} [options.waits]
 * @returns {{ complete: Function, unusable: () => Object<string, number> }} `unusable`: how many
 *   answers of each step could not be read, even when asked again.
 */
export function createCaseCall({
  llmClient,
  model,
  user,
  signal,
  answers,
  allowCloudModels = false,
  waits = RETRY_WAITS_MS
}) {
  const unusable = {};
  let asked = 0;
  let failed = 0;

  const askOnce = ({ messages, schema, maxTokens }) =>
    runPlainTurn({
      llmClient,
      model,
      messages,
      options: {
        maxTokens: Math.min(maxTokens, resolveMaxOutputTokens(model)),
        temperature: 0,
        thinkingEnabled: false,
        user
      },
      format: { kind: 'json_schema', name: 'answer', schema, source: 'investigation' },
      signal,
      telemetry: {
        surface: 'investigation',
        purpose: 'investigation',
        autoRun: false,
        confidential: true,
        ownModelsOnly: !allowCloudModels,
        user
      }
    });

  const ask = async request => {
    for (let attempt = 0; ; attempt += 1) {
      signal.throwIfAborted();
      try {
        const answer = await askOnce(request);
        if (answer.finishReason === 'guardrail') throw blocked();
        return answer.structuredOutput?.valid ? answer.structuredOutput.value : null;
      } catch (error) {
        if (signal.aborted || error instanceof ServiceError) throw error;
        if (error?.code === 'GUARDRAIL_BLOCKED') throw blocked();
        // This one text is too long for the model; the others are not.
        if (error?.code === 'CONTEXT_WINDOW_EXCEEDED') return null;
        if (error?.retryable !== true || attempt >= waits.length) throw error;
        await sleep(waits[attempt], undefined, { signal });
      }
    }
  };

  const complete = async ({ step, messages, schema, maxTokens }) => {
    signal.throwIfAborted();
    const request = { model: model.id, messages, schema, maxTokens };
    // Kept answers count too: a run that goes on asks only the unusable ones again, and their share
    // is of all answers.
    asked += 1;
    const known = await answers.get(request);
    if (known) return known;
    const answer = await ask(request);
    if (answer) {
      await answers.put(request, answer);
      return answer;
    }
    failed += 1;
    unusable[step] = (unusable[step] || 0) + 1;
    if (failed >= UNUSABLE_AT_LEAST && failed > asked * UNUSABLE_SHARE) {
      throw new ServiceError(
        'INVESTIGATION_MODEL_FAILED',
        'The model did not give usable answers. Try another model.'
      );
    }
    // The pipeline goes on without this answer; the result says how many are missing.
    return {};
  };

  return { complete, unusable: () => ({ ...unusable }) };
}
