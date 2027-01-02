// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { PAGE_IMAGE_TOKENS } from '../../shared/historyFileBudget.js';
import { resolveMaxOutputTokens } from '../../shared/outputTokens.js';
import { estimateTokens } from '../../shared/tokenEstimator.js';

/** Kept free in the context window: the token count is an estimate. */
const WINDOW_MARGIN = 1.2;

/**
 * The output tokens to ask for: what is wanted, but no more than the model can write and a known
 * context window leaves. Servers such as vLLM refuse a request that does not fit.
 *
 * @param {Object} model - A model from the configuration.
 * @param {Array<{ content: string, imageData?: Object[] }>} messages
 * @param {number} wanted
 * @returns {number} At least 1.
 */
export function answerTokensFor(model, messages, wanted) {
  const most = Math.min(wanted, resolveMaxOutputTokens(model));
  const contextWindow = Number(model.contextWindow);
  if (!(contextWindow > 0)) return most;
  const images = messages.reduce((sum, { imageData = [] }) => sum + imageData.length, 0);
  const question =
    estimateTokens(messages.map(({ content }) => content).join('\n')) + images * PAGE_IMAGE_TOKENS;
  return Math.max(1, Math.min(most, Math.floor(contextWindow - question * WINDOW_MARGIN)));
}
