// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How much of a prompt a server with a prefix cache can reuse from the turn
 * before: the prompt laid out in the order a chat template writes it (tools and
 * system prompt first, then the messages) and compared byte by byte.
 */
import { estimateTokens } from '../../../shared/tokenEstimator.js';

/**
 * The segments of a provider request, in prompt order.
 *
 * @param {{tools?: Array, messages: Array<{role: string, content: *}>}} body
 * @returns {Array<{name: string, text: string}>}
 */
export function promptSegments(body) {
  return [
    { name: 'tools', text: JSON.stringify(body.tools || []) },
    ...body.messages.map((message, index) => ({
      name: `${message.role}[${index}]`,
      text: `<|im_start|>${message.role}\n${
        typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
      }<|im_end|>\n`
    }))
  ];
}

/**
 * Compare the prompts of two consecutive turns.
 *
 * @param {Object} before - Request body of the earlier turn.
 * @param {Object} after - Request body of the later turn.
 * @returns {{sharedTokens: number, beforeTokens: number, afterTokens: number,
 *   appendOnly: boolean, brokenBy: string|null}} `appendOnly`: the later prompt starts
 *   with every byte of the earlier one; `brokenBy`: the first segment that differs.
 */
export function comparePrompts(before, after) {
  const first = promptSegments(before);
  const second = promptSegments(after);
  const a = first.map(segment => segment.text).join('');
  const b = second.map(segment => segment.text).join('');
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  const differs = first.findIndex((segment, index) => segment.text !== second[index]?.text);
  return {
    sharedTokens: estimateTokens(a.slice(0, at)),
    beforeTokens: estimateTokens(a),
    afterTokens: estimateTokens(b),
    appendOnly: at === a.length,
    brokenBy: differs === -1 ? null : first[differs].name
  };
}
