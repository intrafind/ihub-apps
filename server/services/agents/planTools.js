// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tools of planned mode (feature `agentPlannedMode`): `plan_set` and
 * `plan_close_step` (`planMode.js` has the plan format).
 *
 * - **In the chat** of an agent in planned mode, `plan_set` takes the first
 *   plan. A plan that is not valid comes back as a tool error that names
 *   each problem, and the model writes it again; after
 *   {@link MAX_PLAN_REPAIRS} failed repairs the model is told to stop
 *   planning: it has only its read tools in this turn, so it answers with
 *   what it found, says that nothing was changed, and asks the user to try
 *   again. A valid plan starts as a version 2 workflow run that
 *   writes its own plan (`engine.start(…, { planned: true })`), in the chat
 *   like a workflow tool: the run's steps show in the answer, and its answer
 *   is the turn's answer. With plan approval on, its first step asks the
 *   owner to approve the plan.
 * - **In a step** of that run, `plan_set` revises the whole plan and
 *   `plan_close_step` takes out a step that is no longer needed. Each is one
 *   revision of the run's definition (`DefinitionStore.amend`), with the
 *   rules of `planAmend.js`: a step that has started stays as it is. When
 *   the owner's approval does not cover later changes, the plan cannot
 *   change while it runs (a new approval of a revision comes with slice G
 *   "G5").
 * - A run that follows a fixed definition (an agent in fixed mode, any
 *   workflow) is offered neither tool, and a call is refused with
 *   `PLAN_LOCKED`.
 *
 * @module services/agents/planTools
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { readShippedToolDefinitions } from '../tools/shippedToolDefinitions.js';
import { localizeTools, platformDefaultLanguage } from '../../utils/toolLocalization.js';
import {
  PLAN_CLOSE_STEP_TOOL_ID,
  PLAN_SET_TOOL_ID,
  PLAN_TOOL_IDS,
  PLANNED_MODE_FEATURE
} from './planToolIds.js';
import {
  approvalTextOf,
  buildPlanDefinition,
  checkModelPlan,
  grantedStepTools,
  MAX_APPROVAL_CHARS,
  modelPlanOf,
  PLAN_APPROVAL_STEP_ID,
  PLAN_CHECK_STEP_ID,
  PLAN_START_STEP_ID,
  planContextOf,
  planToolGrantOf,
  renderPlan
} from './planMode.js';

const COMPONENT = 'PlanTools';

const DEFINITIONS = readShippedToolDefinitions(PLAN_TOOL_IDS);

/** Failed repairs of a first plan before the model goes on without one. */
export const MAX_PLAN_REPAIRS = 2;

/** The steps the server adds to every plan: Start, approval and Check. */
const SERVER_STEPS = 3;

/** The chat id of a step's run (`RunService.runSegment`): `workflow:<executionId>`. */
const STEP_CHAT_PREFIX = 'workflow:';

/** Failed first plans by run, so the repairs can be counted. */
const failedPlans = new Map();
const MAX_TRACKED_RUNS = 500;

/**
 * A refusal the model can act on: in the chat the passthrough seam hands it
 * to the model as the tool's result and the turn goes on
 * (`loop/seams/passthroughSeam.js`); in a step it is the result itself.
 */
function refusal(code, message, extra = {}) {
  return { error: true, code, message, ...extra };
}

/** A refusal of a passthrough call, which does not end the turn. */
function passthroughRefusal(result) {
  return { passthroughRefused: true, result };
}

/** Whether planned mode is on for this installation. */
export function isPlannedModeEnabled(features = configCache.getFeatures?.() || {}) {
  return isFeatureEnabled(PLANNED_MODE_FEATURE, features);
}

/**
 * `plan_set` for the chat of an agent in planned mode, localized, with the
 * tools the agent's steps may use named in its description.
 *
 * @param {Object} params
 * @param {Object} params.agent - The stored agent.
 * @param {string|null} [params.language]
 * @returns {Object[]} The tool, or none when planned mode is off.
 */
export function planSetToolFor({ agent, language = null }) {
  if (!isPlannedModeEnabled()) return [];
  const [tool] = localizeTools(
    [DEFINITIONS.get(PLAN_SET_TOOL_ID)],
    language || platformDefaultLanguage()
  );
  if (!tool) return [];
  const allowed = grantedStepTools(planToolGrantOf(agent?.content?.tools));
  return [
    {
      ...tool,
      // The plan runs as the turn's answer, like a workflow tool.
      passthrough: true,
      description: `${tool.description} ${
        allowed.length
          ? `Tools an agent step can name: ${allowed.join(', ')}.`
          : 'This agent has no tools: its steps work with the model alone.'
      }`
    }
  ];
}

/**
 * The tools of planned mode for a step of a planned run, localized.
 *
 * @param {Object} [options]
 * @param {string|null} [options.language]
 * @returns {Object[]}
 */
export function planToolsForStep({ language = null } = {}) {
  return localizeTools(
    PLAN_TOOL_IDS.map(id => DEFINITIONS.get(id)),
    language || platformDefaultLanguage()
  );
}

/** Count a failed first plan of a run; the count. */
function countFailure(key) {
  const count = (failedPlans.get(key) || 0) + 1;
  failedPlans.delete(key);
  failedPlans.set(key, count);
  while (failedPlans.size > MAX_TRACKED_RUNS) failedPlans.delete(failedPlans.keys().next().value);
  return count;
}

/** The plan limits of this installation. */
async function limitsOf(deps) {
  if (deps.limits) return deps.limits;
  const { currentPlanLimits } = await import('../workflow/v2/planLimits.js');
  return currentPlanLimits();
}

/** A ServiceError of the amend as a refusal the model reads. */
function refusalOfError(error) {
  if (typeof error?.code === 'string' && error.code.startsWith('PLAN_')) {
    return refusal(error.code, error.message, error.details ? { details: error.details } : {});
  }
  if (error?.code === 'VERSION_CONFLICT') {
    return refusal(
      error.code,
      'The plan changed meanwhile. Read the current plan and send the change again.'
    );
  }
  throw error;
}

/**
 * Start the first plan, from the chat of an agent in planned mode.
 * @private
 */
async function startPlan(params, options, deps) {
  const { ownAgentChat } = await import('./agentTools.js');
  const own = await ownAgentChat(params.user, params.chatId, deps);
  if (!own) return refusal('NOT_AVAILABLE', 'plan_set works only in a chat of an agent.');
  const repository = deps.agents || (await import('./AgentRepository.js')).getAgentRepository();
  const agent = await repository.get(own.agent.id);
  if (!agent || agent.content?.mode !== 'planned' || !isPlannedModeEnabled(deps.features)) {
    return passthroughRefusal(
      refusal('NOT_AVAILABLE', 'This agent does not work with a plan. Do the task directly.')
    );
  }
  const limits = await limitsOf(deps);
  const checked = checkModelPlan(stripContext(params), {
    grant: planToolGrantOf(agent.content?.tools),
    maxSteps: Math.max(1, limits.maxSteps - SERVER_STEPS)
  });
  const key = String(options.run?.runId || params.chatId);
  // Every refusal of a first plan counts toward the fallback, whichever check
  // refused it; the count is cleared once a plan passes them all.
  const invalid = (message, errors) => {
    const failures = countFailure(key);
    if (failures > MAX_PLAN_REPAIRS) {
      logger.info('A first plan stayed invalid; the turn ends without a plan', {
        component: COMPONENT,
        failures
      });
      return passthroughRefusal(
        refusal(
          'PLAN_FALLBACK',
          'The plan could not be written in a valid form. Do not call plan_set again in this turn. You have only your read tools here, so do not try to do the task. Answer the user with what you found so far, say that the plan could not be made and that nothing was changed, and ask them to try again.',
          { fallback: true, errors }
        )
      );
    }
    return passthroughRefusal(refusal('PLAN_INVALID', message, { errors }));
  };
  if (!checked.ok) {
    return invalid(
      'The plan is not valid. Fix each problem and call plan_set again.',
      checked.errors
    );
  }
  const language = typeof params.language === 'string' ? params.language : 'en';
  const modelId =
    agent.content?.model ||
    (typeof params.appConfig?.preferredModel === 'string' ? params.appConfig.preferredModel : null);
  const context = planContextOf({ agent, plan: checked.plan, modelId, language });
  // The owner approves what the approval shows: a plan too long to show whole
  // is refused, never cut.
  if (
    context.approval?.required &&
    approvalTextOf(checked.plan, { language }).length > MAX_APPROVAL_CHARS
  ) {
    return invalid('The plan is too long to show for approval. Write a shorter plan.', [
      {
        pointer: '/steps',
        message: 'Use fewer steps, shorter titles or fewer tools per step'
      }
    ]);
  }
  const workflow = buildPlanDefinition(checked.plan, context, { name: agent.content?.name });
  // The workflow the plan became is checked like any revision before it starts.
  const { parsePlan, exceededLimitOf } = await import('../workflow/v2/planAmend.js');
  const parsed = parsePlan({ steps: workflow.steps, results: workflow.results });
  const exceeded = parsed.plan ? exceededLimitOf(parsed.plan, limits) : null;
  if (parsed.errors || exceeded) {
    return invalid(
      'The plan could not become steps. Write a simpler plan.',
      parsed.errors || [{ pointer: '/steps', message: `Exceeds ${exceeded.limit}` }]
    );
  }
  failedPlans.delete(key);
  const runner = deps.workflowRunner || (await import('../../tools/workflowRunner.js')).default;
  return runner({
    workflowId: workflow.id,
    chatId: params.chatId,
    user: params.user,
    appConfig: params.appConfig,
    _chatStored: params._chatStored === true,
    passthrough: true,
    input: '',
    language,
    _plan: { workflow, context }
  });
}

/** The model's arguments without iHub's context. */
function stripContext(params) {
  // A step sees the plan with each step's status (`currentPlanOf`) and may
  // send it back so; the status is the server's, not part of the plan.
  const steps = Array.isArray(params.steps)
    ? params.steps.map(step => {
        if (!step || typeof step !== 'object' || Array.isArray(step)) return step;
        const { status: _status, ...rest } = step;
        return rest;
      })
    : params.steps;
  return { doneCriteria: params.doneCriteria, steps };
}

/**
 * Change the plan of the planned run a step belongs to.
 * @private
 */
async function revisePlan(toolId, params, options, deps) {
  const executionId = String(params.chatId).slice(STEP_CHAT_PREFIX.length);
  // Only a step's own run changes its plan: the call runs in that run.
  if (!executionId || String(options.run?.runId || '') !== executionId) {
    return refusal('PLAN_LOCKED', 'Only a step of a running plan can change it.');
  }
  const engine = deps.engine || (await import('../workflow/v2/engine.js')).getWorkflowEngineV2();
  const definitions = deps.definitions || engine.definitions;
  let record;
  try {
    record = await definitions.get(executionId, { cache: false });
  } catch (error) {
    if (error?.code === 'WORKFLOW_DEFINITION_MISSING') {
      return refusal('PLAN_LOCKED', 'This run has no plan that can change.');
    }
    throw error;
  }
  const context = record.source?.plan;
  if (record.source?.locked !== false || !context) {
    return refusal('PLAN_LOCKED', 'This run follows a fixed definition: its plan cannot change.');
  }
  if (context.approval?.required && context.approval.coversLaterChanges === false) {
    return refusal(
      'PLAN_LOCKED',
      'The owner approved this plan as it is, so it cannot change while it runs. Do your step as planned and say in your answer what does not fit.'
    );
  }
  const limits = await limitsOf(deps);
  let input;
  if (toolId === PLAN_SET_TOOL_ID) {
    input = stripContext(params);
  } else {
    const stepId = typeof params.stepId === 'string' ? params.stepId : '';
    const current = modelPlanOf(record.definition);
    if ([PLAN_START_STEP_ID, PLAN_APPROVAL_STEP_ID, PLAN_CHECK_STEP_ID].includes(stepId)) {
      return refusal('PLAN_INVALID', `"${stepId}" is a step of the server and stays.`);
    }
    if (!current.steps.some(step => step.id === stepId)) {
      return refusal('PLAN_INVALID', `The plan has no step "${stepId}".`);
    }
    const users = current.steps.filter(step => (step.uses || []).includes(stepId));
    if (users.length > 0) {
      return refusal(
        'PLAN_INVALID',
        `Step "${users[0].id}" uses "${stepId}". Revise the plan with plan_set instead.`
      );
    }
    input = { ...current, steps: current.steps.filter(step => step.id !== stepId) };
  }
  const checked = checkModelPlan(input, {
    grant: context.grant,
    maxSteps: Math.max(1, limits.maxSteps - SERVER_STEPS)
  });
  if (!checked.ok) {
    return refusal('PLAN_INVALID', 'The plan is not valid. Fix each problem and try again.', {
      errors: checked.errors
    });
  }
  const workflow = buildPlanDefinition(checked.plan, context);
  const callId = String(options.idempotencyKey || `${executionId}:${Date.now()}`);
  try {
    const result = await definitions.amend(
      executionId,
      { steps: workflow.steps, results: workflow.results },
      {
        cause: { callId, toolId },
        // Closing a step changes the plan read above: a change stored in
        // between is not overwritten.
        ...(toolId === PLAN_CLOSE_STEP_TOOL_ID && Number.isInteger(record.revision)
          ? { expectedRevision: record.revision }
          : {}),
        stepStates: (await engine.stepsOf(executionId)) || {},
        limits
      }
    );
    return {
      revision: result.revision,
      ...(result.changes ? { changes: result.changes } : {}),
      ...(result.unchanged ? { unchanged: true } : {}),
      ...(toolId === PLAN_CLOSE_STEP_TOOL_ID && typeof params.reason === 'string'
        ? { reason: params.reason.slice(0, 500) }
        : {}),
      plan: renderPlan(checked.plan),
      message: result.unchanged
        ? 'The plan is unchanged.'
        : `Stored as revision ${result.revision}. Go on with your step.`
    };
  } catch (error) {
    return refusalOfError(error);
  }
}

/**
 * Run a call of a tool of planned mode (`runTool` dispatches the ids here).
 *
 * @param {string} toolId
 * @param {Object} params - The model's arguments plus iHub's context (`user`, `chatId`, …).
 * @param {Object} [options] - The tool runner's options: `run`, `idempotencyKey`.
 * @param {Object} [deps] - Tests: `agents`, `engine`, `definitions`, `limits`,
 *   `features`, `workflowRunner`, `repository`.
 * @returns {Promise<unknown>}
 */
export async function runPlanTool(toolId, params = {}, options = {}, deps = {}) {
  if (typeof params.chatId === 'string' && params.chatId.startsWith(STEP_CHAT_PREFIX)) {
    return revisePlan(toolId, params, options, deps);
  }
  if (toolId !== PLAN_SET_TOOL_ID) {
    return refusal('NOT_AVAILABLE', 'plan_close_step works only in a step of a running plan.');
  }
  return startPlan(params, options, deps);
}

/** Tests: forget the counted repairs. */
export function resetPlanRepairs() {
  failedPlans.clear();
}
