// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When a call of `finish_run` ends the turn (feature `agents`).
 *
 * The tool asks for the answer after the call. Many models write the answer
 * next to the call instead: asked for it again, they write it a second time,
 * and some call the tool again with it, round after round. So the turn ends
 * with the call when its message holds the answer: the model says so
 * (`answered`), or it calls the tool again, with text, right after a first call.
 *
 * An answer without any call is followed by one question to the model how the
 * task ended (`endQuestion.js`).
 *
 * @module services/agents/finishRunSeam
 */
import { FINISH_RUN_TOOL_ID } from './agentToolIds.js';

/**
 * The seam of one turn of an agent chat.
 *
 * @param {Object} [options]
 * @param {boolean} [options.endsTurn] - False for a goal, whose answers are checked first
 *   (`goalCheck.js`): the tool is then only withheld when it is called again.
 * @param {((ctx: Object, answer: string) => Promise<void>)|null} [options.askEnd] - Asks how the
 *   task ended, after an answer that did not name it. Not for a goal: its check says it.
 * @returns {Object}
 */
export function finishRunSeam({ endsTurn = true, askEnd = null } = {}) {
  let hasText = false;
  let alone = false;
  let named = false;

  return {
    name: 'finish-run',
    stepEnd(ctx, step) {
      const calls = Array.isArray(step?.toolCalls) ? step.toolCalls : [];
      const text = step?.result?.content;
      hasText = typeof text === 'string' && text.trim() !== '';
      alone = calls.length === 1;
      // More work after the end was named: the next call names it anew.
      if (calls.some(call => call?.function?.name !== FINISH_RUN_TOOL_ID)) named = false;
    },
    postTool(ctx, info, outcome) {
      if (info?.toolId !== FINISH_RUN_TOOL_ID || outcome?.rawResult?.recorded !== true) return;
      if (endsTurn && alone && hasText && (named || info.args?.answered === true)) {
        outcome.terminate = { status: 'completed', finishReason: 'stop' };
        return;
      }
      if (named) ctx.disabledTools?.add(FINISH_RUN_TOOL_ID);
      named = true;
    },
    async onAnswer(ctx, info) {
      // The run may go on after this answer (a goal that is not met yet).
      named = false;
      ctx.disabledTools?.delete(FINISH_RUN_TOOL_ID);
      // A run that used up its tokens makes no further model call.
      if (!endsTurn || !askEnd || info?.budgetReason === 'tokens') return;
      await askEnd(ctx, info?.stepText || info?.content || '');
    }
  };
}
