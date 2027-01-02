// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Calls to a model that reads images, for the repair of PDFs.
 *
 * As for a translation: no run in the log (it would outlive the file), and a
 * refused request is neither saved nor quoted. Usage, quota and guardrails
 * count as for every other call.
 *
 * @module services/documents/accessibility/service/askAboutImages
 */
import { answerTokensFor } from '../../../../utils/answerRoom.js';
import logger from '../../../../utils/logger.js';

const CALLS_AT_ONCE = 3;
/** After this many failed calls in a row nobody is asked any more. */
const MOST_FAILURES = 3;

/** Does the work for every item, a few at once. */
export async function atOnce(items, work) {
  const queue = [...items];
  const next = async () => {
    while (queue.length) await work(queue.shift());
  };
  await Promise.all(Array.from({ length: CALLS_AT_ONCE }, next));
}

/**
 * @param {Object} options
 * @param {{ complete: Function }} options.llmClient
 * @param {Object} options.model
 * @param {Object} options.user - Whom usage and quota count for.
 * @param {string} [options.appId]
 * @param {AbortSignal} [options.signal]
 * @param {string} options.purpose - For telemetry.
 * @param {number} options.maxTokens - At most; less in a small context window.
 * @param {number} options.fewestTokens - With less room for the answer nobody is asked.
 * @param {Object} options.schema - Of the answer.
 * @param {string} options.failure - What the log says about a failed call.
 * @returns {(messages: Object[]) => Promise<{ content: string|null }|null>} `content` is null when
 *   a guardrail stopped the call; null when nobody answered or the question leaves no room for it.
 */
export function createImageAsker({
  llmClient,
  model,
  user,
  appId,
  signal,
  purpose,
  maxTokens,
  fewestTokens,
  schema,
  failure
}) {
  let failures = 0;
  let isToldOf = false;
  return async messages => {
    if (failures >= MOST_FAILURES) return null;
    const room = answerTokensFor(model, messages, maxTokens);
    if (room < fewestTokens) {
      if (!isToldOf) {
        logger.warn(`${failure}: the context window of the model is too small for the question`, {
          component: 'PdfAccessibility',
          modelId: model.id,
          contextWindow: model.contextWindow
        });
      }
      isToldOf = true;
      return null;
    }
    try {
      const response = await llmClient.complete({
        model,
        messages,
        options: {
          maxTokens: room,
          thinkingEnabled: false,
          responseFormat: 'json',
          responseSchema: schema,
          user
        },
        signal,
        telemetry: { autoRun: false, confidential: true, kind: 'utility', purpose, user, appId }
      });
      failures = 0;
      return { content: response?.finishReason === 'guardrail' ? null : response?.content };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      failures = error?.code === 'QUOTA_EXCEEDED' ? MOST_FAILURES : failures + 1;
      logger.warn(failure, {
        component: 'PdfAccessibility',
        errorType: error?.code || error?.name
      });
      return null;
    }
  };
}
