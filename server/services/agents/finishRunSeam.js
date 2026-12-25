// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a turn of an agent ends (feature `agents`).
 *
 * `finish_run` asks for the answer after the call. Many models write the
 * answer next to the call instead: asked for it again, they write it a second
 * time, and some call the tool again with it, round after round. So a text
 * next to the call is judged (`endQuestion.js`): when it is the whole answer,
 * the turn ends with the call; when it only says what comes next, the agent
 * goes on.
 *
 * An answer without any call is followed by one question to the model how the
 * task ended.
 *
 * @module services/agents/finishRunSeam
 */
import { FINISH_RUN_TOOL_ID } from './agentToolIds.js';

/**
 * The seam of one turn of an agent chat.
 *
 * @param {Object} [options]
 * @param {{isAnswer: Function, askEnd: Function}|null} [options.question] - From
 *   `endQuestion.js`. Null for a goal, whose answers are checked by `goalCheck.js`: the tool is
 *   then only withheld when it is called again.
 * @returns {Object}
 */
export function finishRunSeam({ question = null } = {}) {
  let text = '';
  let alone = false;
  let named = false;

  return {
    name: 'finish-run',
    stepEnd(ctx, step) {
      const calls = Array.isArray(step?.toolCalls) ? step.toolCalls : [];
      text = typeof step?.result?.content === 'string' ? step.result.content.trim() : '';
      alone = calls.length === 1;
      // More work after the end was named: the next call names it anew.
      if (calls.some(call => call?.function?.name !== FINISH_RUN_TOOL_ID)) named = false;
    },
    async postTool(ctx, info, outcome) {
      if (info?.toolId !== FINISH_RUN_TOOL_ID || outcome?.rawResult?.recorded !== true) return;
      // A run that used up its tokens makes no further model call for a question.
      const mayAsk = question && !ctx?.tokensUsedUp;
      if (mayAsk && alone && text && (await question.isAnswer(ctx, text))) {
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
      // As above.
      if (!question || ctx?.tokensUsedUp || info?.budgetReason === 'tokens') return;
      await question.askEnd(ctx, info?.stepText || info?.content || '');
    }
  };
}
