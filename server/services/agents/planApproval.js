// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The approval of an agent's plan in its chat (feature `agentPlannedMode`).
 *
 * The plan comes first and the run second: `plan_set` of an agent whose plans
 * need approval is held in the chat, like a tool call that needs approval
 * (`chat/chatToolApproval.js`), and no workflow run exists until the person
 * approves. The person can:
 *
 * - **approve** the plan, as the agent wrote it or as they changed it on the
 *   card: the server checks the changed plan ({@link checkEditedPlan}), and
 *   the run starts with it;
 * - **ask for changes**: their message goes back to the agent as the call's
 *   result, in the same conversation, and the agent writes a new plan;
 * - **cancel**: nothing runs.
 *
 * The seam runs only where a person can answer in the chat. A run nobody
 * watches (a scheduled task) starts the plan with an approval step inside the
 * run instead (`planMode.js#approvalStepOf`).
 *
 * @module services/agents/planApproval
 */
import { splitProjectExcerpts } from '../../../shared/projectExcerpts.js';
import logger from '../../utils/logger.js';
import { PLAN_SET_TOOL_ID } from './planToolIds.js';
import { rememberRunEnd } from './agentRunEnd.js';
import { END_RESULTS } from './endTexts.js';

const COMPONENT = 'PlanApproval';

/** Longest plan (serialized) an answer may carry: every step at its longest fits. */
export const MAX_EDITED_PLAN_CHARS = 512 * 1024;

/** The codes the agent reads when its plan did not run. */
export const PLAN_ANSWER_CODES = Object.freeze({
  changes: 'PLAN_CHANGES_REQUESTED',
  rejected: 'PLAN_NOT_APPROVED'
});

/** Whether a stored approval of the chat holds a plan. */
export function isPlanCall(call) {
  return call?.toolId === PLAN_SET_TOOL_ID;
}

/** A grant's actions as an app binds them (`app.integrations`). */
function bindingsOf(grant) {
  return Object.fromEntries(
    Object.entries(grant.actions).map(([id, actions]) => [id, { actions }])
  );
}

/**
 * The tools a step of the plan may use, each with the name a person knows it
 * by. An action nobody can name now keeps its id.
 *
 * @param {string[]} entries - {@link grantedStepTools}
 * @param {Object} context - `user`, `chatId`, `language`
 * @param {Function} [toolsForApp] - tests
 * @returns {Promise<{id: string, title: string}[]>}
 */
async function namedTools(entries, { user, chatId, language }, toolsForApp) {
  const { WEB_SEARCH_STEP_TOOL, grantOfStepTools } = await import('./planMode.js');
  const actions = entries.filter(entry => entry !== WEB_SEARCH_STEP_TOOL);
  const titles = new Map();
  if (actions.length > 0) {
    try {
      const [{ getToolsForApp }, { toolDisplayOf }] = await Promise.all([
        toolsForApp ? { getToolsForApp: toolsForApp } : import('../tools/appTools.js'),
        import('../../utils/toolDisplay.js')
      ]);
      const offered = await getToolsForApp(
        { id: 'plan-approval', integrations: bindingsOf(grantOfStepTools(actions)) },
        language,
        { user, chatId, language }
      );
      for (const tool of offered || []) {
        const of = tool?._integration;
        if (!of?.instanceId || !of.action) continue;
        const shown = toolDisplayOf(tool);
        const title = [...new Set([shown.integration, shown.title || of.action])]
          .filter(Boolean)
          .join(': ');
        if (title) titles.set(`${of.instanceId}:${of.action}`, title);
      }
    } catch (error) {
      logger.warn('The tools of a plan could not be named', {
        component: COMPONENT,
        error: error.message
      });
    }
  }
  return entries.map(id => ({ id, title: titles.get(id) || id }));
}

/**
 * The seam that holds a plan for the person in the chat.
 *
 * A plan that is not valid goes back to the agent, as without approval: the
 * person sees only plans that can run.
 *
 * @param {Object} options
 * @param {string} options.chatId
 * @param {Object} options.app - The agent's app (`plannedMode`).
 * @param {Object} options.user
 * @param {string} [options.language]
 * @param {(info: Object, ctx: Object, policy: Object) => Promise<Object>} options.raise - Raises
 *   the approval of a call in the chat (`chatApprovalOptions`).
 * @param {(info: Object) => boolean} options.isApproved - The call the person approved, once.
 * @param {Function} [options.onRefused] - `(result, info, ctx)`: a plan went back to the agent.
 * @param {Object} [options.deps] - Tests: the deps of `prepareFirstPlan`, `toolsForApp`.
 * @returns {Object} the seam
 */
export function planApprovalSeam({
  chatId,
  app,
  user,
  language = 'en',
  raise,
  isApproved,
  onRefused,
  deps = {}
}) {
  const answerWith = (info, payload) => ({
    role: 'tool',
    tool_call_id: info.call?.id,
    name: info.name || info.toolId,
    content: JSON.stringify(payload)
  });
  return {
    name: 'plan-approval',
    mayTakeOver(_ctx, info) {
      return info?.toolDef?.id === PLAN_SET_TOOL_ID;
    },
    async preTool(ctx, info) {
      if (info.toolDef?.id !== PLAN_SET_TOOL_ID) return null;
      if (isApproved(info)) {
        info.planApproved = true;
        return null;
      }
      const [{ prepareFirstPlan }, { estimatePlan, grantedStepTools }] = await Promise.all([
        import('./planTools.js'),
        import('./planMode.js')
      ]);
      const prepared = await prepareFirstPlan(
        { ...info.args, user, chatId, appConfig: app, language },
        { run: { runId: ctx.runId } },
        deps,
        { inChat: true }
      );
      if (prepared.refused) {
        const result = prepared.refused.result || prepared.refused;
        await onRefused?.(result, info, ctx);
        const message = answerWith(info, result);
        return {
          handled: true,
          execution: 'passthrough',
          message,
          refusal: { content: message.content, code: result.code }
        };
      }
      const { plan, context, maxSteps } = prepared;
      // The owner switched the approval off meanwhile: the plan just runs.
      if (context.approval.required !== true) return null;
      const interaction = await raise({ ...info, args: plan }, ctx, {
        approval: 'always',
        approvalSource: 'agent',
        sideEffect: 'write',
        dataFlow: 'internal',
        noGrant: true,
        card: {
          title: 'Approve the plan',
          message: 'The agent wrote a plan. Nothing runs before you approve it.',
          displayData: {
            plan: {
              tools: await namedTools(
                grantedStepTools(context.grant),
                { user, chatId, language },
                deps.toolsForApp
              ),
              maxSteps,
              estimate: estimatePlan(plan),
              coversLaterChanges: context.approval.coversLaterChanges
            }
          }
        }
      });
      return {
        handled: true,
        execution: 'clarification',
        message: answerWith(info, {
          status: 'awaiting_approval',
          message: 'The plan waits for the user’s approval. Nothing of it ran.'
        }),
        terminate: {
          status: 'paused',
          finishReason: 'approval',
          pendingInteraction: interaction
        }
      };
    }
  };
}

/**
 * The plan as the person changed it on the card, checked by the rules a plan
 * of the agent passes. It may use only the tools the card offered.
 *
 * @param {unknown} edited
 * @param {{args: Object, plan: {tools: {id: string}[], maxSteps: number}}} shown - What the
 *   card showed (`prompt.displayData`).
 * @returns {Promise<{ok: true, args: Object, changed: string[]}|{ok: false, reason: string}>}
 */
export async function checkEditedPlan(edited, shown) {
  const { checkModelPlan, grantOfStepTools } = await import('./planMode.js');
  const checked = checkModelPlan(edited, {
    grant: grantOfStepTools((shown?.plan?.tools || []).map(tool => tool.id)),
    ...(Number.isInteger(shown?.plan?.maxSteps) ? { maxSteps: shown.plan.maxSteps } : {})
  });
  if (!checked.ok) {
    const [first] = checked.errors;
    const at = /^\/steps\/(\d+)/.exec(first.pointer);
    const title = at ? edited?.steps?.[Number(at[1])]?.title : null;
    const where = typeof title === 'string' && title ? `"${title.slice(0, 120)}": ` : '';
    return { ok: false, reason: `The changed plan cannot run. ${where}${first.message}` };
  }
  const same = JSON.stringify(checked.plan) === JSON.stringify(shown?.args);
  return { ok: true, args: checked.plan, changed: same ? [] : ['plan'] };
}

/** The text of a message, also of one with pictures. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
}

/**
 * What the agent reads as the result of a plan that did not run.
 *
 * @param {'changes'|'rejected'|'expired'} outcome
 * @param {Object[]} messages - The prepared messages of the turn: the last one of the
 *   person says what to change.
 * @returns {Object}
 */
export function planAnswerPayload(outcome, messages = []) {
  if (outcome === 'changes') {
    const last = (messages || []).findLast(message => message?.role === 'user');
    const said = splitProjectExcerpts(last, textOf(last?.content)).rest;
    return {
      error: true,
      code: PLAN_ANSWER_CODES.changes,
      message:
        'The user did not approve the plan yet and asks for changes. Nothing of it ran. ' +
        'Call plan_set again with the whole plan, changed as they ask. Keep what they did not mention. ' +
        'If their message is a question or drops the task, answer it instead.',
      requestedChanges: said.trim()
    };
  }
  if (outcome === 'expired') {
    return {
      error: true,
      code: PLAN_ANSWER_CODES.rejected,
      message:
        'Nobody approved the plan in time. Nothing of it ran. Tell the user, and ask whether to plan again.'
    };
  }
  return {
    error: true,
    code: PLAN_ANSWER_CODES.rejected,
    message:
      'The user cancelled the plan. Nothing of it ran. Do not call plan_set again in this turn. ' +
      'Say in one sentence that nothing was done, and that they can give you another task.'
  };
}

/**
 * A cancelled plan ends the agent's run with nothing done, unless the agent
 * names another end: without this it would count as done.
 *
 * @param {string} runId
 * @param {{outcome: string, call: Object}|null} resume - The answered approval of the turn.
 */
export function noteDeclinedPlan(runId, resume) {
  if (!isPlanCall(resume?.call) || !['rejected', 'expired'].includes(resume.outcome)) return;
  rememberRunEnd(String(runId), {
    endState: 'no_change',
    result: END_RESULTS.plan_declined,
    open: []
  });
}
