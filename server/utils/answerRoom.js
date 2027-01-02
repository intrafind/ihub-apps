// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { PAGE_IMAGE_TOKENS } from '../../shared/historyFileBudget.js';
import { resolveMaxOutputTokens } from '../../shared/outputTokens.js';
import { estimateTokens } from '../../shared/tokenEstimator.js';

/** Pixels a token stands for, in the models that see the most of a picture. */
const PIXELS_PER_TOKEN = 28 * 28;
/** Of a PNG: its signature, and where its width and height stand. */
const PNG_HEAD = { base64: 32, width: 16, height: 20 };

/** What a picture takes of the context window: from its size when it is a PNG. */
function imageTokens({ base64, fileType }) {
  if (fileType !== 'image/png') return PAGE_IMAGE_TOKENS;
  const head = Buffer.from(base64.slice(0, PNG_HEAD.base64), 'base64');
  if (head.length < PNG_HEAD.height + 4) return PAGE_IMAGE_TOKENS;
  const pixels = head.readUInt32BE(PNG_HEAD.width) * head.readUInt32BE(PNG_HEAD.height);
  return Math.ceil(pixels / PIXELS_PER_TOKEN);
}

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
  const images = messages
    .flatMap(({ imageData = [] }) => imageData)
    .reduce((sum, image) => sum + imageTokens(image), 0);
  const question = estimateTokens(messages.map(({ content }) => content).join('\n')) + images;
  return Math.max(1, Math.min(most, Math.floor(contextWindow - question * WINDOW_MARGIN)));
}
