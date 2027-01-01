// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A model picked by hand that is not approved for how sensitive the chat is
 * (`409 ROUTING_MODEL_NOT_CLEARED`, enforce mode of automatic model routing):
 * reading the refusal, and the message masked for "Mask and edit".
 *
 * @module features/chat/utils/clearanceRefusal
 */
import { detectPatterns } from '../../../../../shared/guardrails/detect.js';
import { maskText } from '../../../../../shared/guardrails/mask.js';
import { FILE_FIELDS } from '../../workflows/utils/workflowChatStart';

/**
 * The `details` of a refusal of the model picked by hand, which is not
 * approved for how sensitive the chat is (enforce mode of model routing), or null.
 *
 * @param {Error} error - As `enhanceApiError` makes it
 * @returns {Object|null}
 */
export function clearanceRefusalOf(error) {
  if (error?.code !== 'ROUTING_MODEL_NOT_CLEARED') return null;
  const details = error.originalError?.response?.data?.details ?? error.details;
  return details && typeof details === 'object' ? details : null;
}

/**
 * The `details` of a send the server turned into a request for an
 * administrator's approval (`409 ROUTING_REVIEW_REQUESTED`: nothing was sent,
 * `details.review` is the filed request), or null.
 *
 * @param {Error} error - As `enhanceApiError` makes it
 * @returns {Object|null}
 */
export function reviewRequestOf(error) {
  if (error?.code !== 'ROUTING_REVIEW_REQUESTED') return null;
  const details = error.originalError?.response?.data?.details ?? error.details;
  return details && typeof details === 'object' ? details : null;
}

/** Every text in an answer, masked. */
function maskedAnswer(value, mask) {
  if (typeof value === 'string') return mask(value);
  if (Array.isArray(value)) return value.map(entry => maskedAnswer(entry, mask));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, maskedAnswer(entry, mask)])
  );
}

/**
 * The filled-in form of a workflow with its answers masked. Files stay as they
 * are, as the files of a message do: the steps of the workflow check them.
 */
function maskedForm(form, mask) {
  const files = form[FILE_FIELDS] || [];
  const inputs = Object.entries(form.inputs).map(([name, value]) => [
    name,
    files.includes(name) ? value : maskedAnswer(value, mask)
  ]);
  return { ...form, inputs: Object.fromEntries(inputs) };
}

/**
 * The refused send with its text, and the answers of a workflow's form, masked: what the detectors find of the
 * given kinds becomes placeholders (`<pii type='iban' id='1'/>`), as the browser check masks.
 *
 * @param {Object} args - The arguments of the refused send
 * @param {string[]} kinds
 * @returns {Object}
 */
export function maskedSendArgs(args, kinds) {
  const text = args?.displayMessage?.meta?.rawContent ?? args?.apiMessage?.content;
  if (typeof text !== 'string' || !text || !Array.isArray(kinds) || kinds.length === 0) {
    return args;
  }
  const mask = value =>
    maskText(value, detectPatterns(value, [{ type: 'builtin', patterns: kinds }]).findings);
  const masked = mask(text);
  const form = args.displayMessage?.meta?.workflowStart ?? args.apiMessage?.workflowStart;
  const workflowStart = form?.inputs ? { workflowStart: maskedForm(form, mask) } : {};
  return {
    ...args,
    apiMessage: { ...args.apiMessage, content: masked, ...workflowStart },
    ...(args.displayMessage && typeof args.displayMessage === 'object'
      ? {
          displayMessage: {
            ...args.displayMessage,
            meta: { ...args.displayMessage.meta, rawContent: masked, ...workflowStart }
          }
        }
      : {})
  };
}
