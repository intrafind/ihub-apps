// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Room for the answer: other languages need more tokens than English, plus the tags. */
const ANSWER_TOKENS_PER_SOURCE_TOKEN = 4;
const ANSWER_TOKENS_BASE = 1024;

/**
 * The `complete` function of `translateSegments` for a configured model.
 *
 * `autoRun: false` and no run id: the call carries the text of the document,
 * and a run in the log would outlive the file. Usage and quota still count.
 * Guardrails stay on, as for every other call.
 *
 * @param {Object} options
 * @param {{ complete: Function }} options.llmClient
 * @param {Object} options.model - A model from the configuration.
 * @param {Object} [options.user] - Whom usage and quota count for.
 * @param {string} [options.appId]
 * @param {AbortSignal} [options.signal]
 */
export function createTranslationCall({ llmClient, model, user, appId, signal }) {
  return async ({ messages, sourceTokens }) => {
    const wanted = ANSWER_TOKENS_BASE + sourceTokens * ANSWER_TOKENS_PER_SOURCE_TOKEN;
    const maxTokens = Math.min(wanted, model.maxOutputTokens || wanted);
    const response = await llmClient.complete({
      model,
      messages,
      options: { maxTokens, thinkingEnabled: false, user },
      signal,
      telemetry: {
        autoRun: false,
        kind: 'translation',
        purpose: 'document-translation',
        user,
        appId
      }
    });
    return response?.content || '';
  };
}
