// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The four wrap-up nudges the loop injects as `role: 'user'` messages with a
 * `[system]` prefix. Wording is prompt-sensitive and intentionally identical
 * to the former in-executor loop.
 *
 * @module services/loop/nudges
 */

export function toolDisabledNudge({ toolId, reason, count, message, isSearch }) {
  const detail =
    reason === 'rate_limited' ? `rate-limited, failed ${count}×` : `failed ${count}× in a row`;
  return (
    `[system] The tool "${toolId}" is unavailable for the rest of this step ` +
    `(${detail}: ${message || 'tool error'}). ` +
    `Do NOT call it again. ` +
    (isSearch
      ? `Web search/fetch is unavailable — do NOT invent or guess URLs, sources, or quotes. `
      : '') +
    `Produce your best final answer now using only what you have already gathered, and ` +
    `explicitly note anything you could not verify because the tool was unavailable.`
  );
}

export const ALL_TOOLS_DEAD_NUDGE =
  '[system] All tools are currently unavailable (rate-limited or repeatedly failing). ' +
  'Do NOT call any more tools and do NOT invent URLs, sources, or quotes. Produce your ' +
  'COMPLETE final response now using everything you have gathered, and briefly note any ' +
  'gaps you could not close because tools were unavailable.';

export function tokenBudgetNudge({ spent, max }) {
  return (
    `[system] Token budget for this run is exhausted (${spent}/${max}). ` +
    `Stop calling tools. Produce your best final answer now using what you already have. ` +
    `Be concise and note any gaps you could not close.`
  );
}

/**
 * After tool calls, the model ended without writing its answer: only
 * reasoning, or nothing (Qwen3.6 on vLLM, a workflow step). Asked once.
 */
export const EMPTY_ANSWER_NUDGE =
  '[system] You ended without writing your answer. Write your COMPLETE final answer ' +
  'now, in full, exactly as instructed, from what you have gathered. Do not describe ' +
  'what you did or what you will do; give the answer itself.';

export const ROUND_CAP_NUDGE =
  '[system] You have reached the tool-use round limit for this step. Do NOT call any ' +
  'more tools. Using everything you have gathered so far, produce your COMPLETE final ' +
  'response now, in full, exactly as instructed — not a summary of what you did. If ' +
  'some details are missing, state them briefly but still deliver the best complete ' +
  'answer you can.';

/**
 * The round limit while the provider searches the web itself: that search runs
 * inside the answer's own call and costs no round, so it stays on.
 */
export const ROUND_CAP_SEARCH_NUDGE =
  '[system] You have reached the tool-use round limit for this step. Do NOT call any ' +
  'more functions. The built-in web search still works: use it for this answer where ' +
  'you need current facts. Produce your COMPLETE final response now, in full, exactly ' +
  'as instructed, not a summary of what you did. If some details are missing, state ' +
  'them briefly but still deliver the best complete answer you can.';

export const TIME_WRAP_UP_NUDGE =
  '[system] Your time for this task is almost used up. Do NOT call any more tools. ' +
  'Using everything you have gathered so far, produce your COMPLETE final response ' +
  'now, in full, exactly as instructed. Say clearly which parts of the task you did ' +
  'not get to.';

/**
 * The context is nearly full (#3819): the earlier results are condensed into
 * notes, searching and reading pages are withdrawn, and the room that is left
 * goes to the answer and the files the user asked for.
 */
export const CONTEXT_WRAP_UP_NUDGE =
  '[system] The context is nearly full. The tool results so far are condensed in the notes ' +
  'above, and searching and reading more pages is no longer available. Produce your COMPLETE ' +
  'final response now from those notes, including any file the user asked for (use the tools ' +
  'that create it). Take every figure, date and name from the notes or from a result you read ' +
  'back with recall_tool_result; when one is not there, state that it is not available. Never ' +
  'fill a gap from memory, not even approximately.';

/**
 * The context is full and nothing more can be condensed (#3819): the tools
 * are gone for this answer, which is written from what the notes hold.
 */
export const CONTEXT_FULL_NUDGE =
  '[system] The context is full. Tools are no longer available. Write your COMPLETE final ' +
  'answer now from the notes and results above. Take every figure, date and name from them; ' +
  'when one is not there, state that it is not available. Never fill a gap from memory.';

/** Build the nudge message object the loop appends to the transcript. */
export function nudgeMessage(content) {
  return { role: 'user', content, _nudge: true };
}
