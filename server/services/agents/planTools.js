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
 *   is the turn's answer. With plan approval on, the chat holds the plan until
 *   its owner approved it (`planApproval.js`): no run exists before that.
 *   Where nobody can answer in the chat (a scheduled run), the run starts and
 *   its first step asks.
 * - **In a step** of that run, `plan_set` revises the whole plan and
 *   `plan_close_step` takes out a step that is no longer needed. Each is one
 *   revision of the run's definition (`DefinitionStore.amend`), with the
 *   rules of `planAmend.js`: a step that has started stays as it is, and so
 *   do the steps of a loop that has started. When the owner's approval does
 *   not cover later changes, and when a run that read content from outside
 *   adds an action, the revision carries an approval of its own before the
 *   first step that has not started (`planMode.js#reapprovalStepOf`).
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
import { startedStatusOf } from '../workflow/v2/planAmend.js';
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
  gateAnchorOf,
  gatesOf,
  grantedStepTools,
  isPlanApprovalStepId,
  planStepCount,
  MAX_APPROVAL_CHARS,
  modelPlanOf,
  PLAN_CHECK_STEP_ID,
  PLAN_START_STEP_ID,
  planChangesOf,
  planContextOf,
  planReadsOf,
  narrowPlanGrant,
  planToolGrantOf,
  reapprovalStepOf,
  reapprovalTextOf,
  renderPlan
} from './planMode.js';
import { rememberRunEnd } from './agentRunEnd.js';
import { END_ACTIONS, END_RESULTS } from './endTexts.js';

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
 * Check the first plan of a chat, as the agent and the person who chats may
 * use it now, and build the workflow it becomes. Starts nothing.
 *
 * @param {Object} params - The call's arguments plus iHub's context (`user`, `chatId`, …).
 * @param {Object} [options] - The tool runner's options: `run`.
 * @param {Object} [deps] - See {@link runPlanTool}.
 * @param {Object} [mode]
 * @param {boolean} [mode.inChat] - The plan is approved in the chat, before a
 *   run exists: the workflow gets no approval step.
 * @returns {Promise<{refused: Object}|{plan: Object, context: Object, workflow: Object,
 *   maxSteps: number, language: string}>} `refused` is what the call answers with.
 */
export async function prepareFirstPlan(params, options = {}, deps = {}, { inChat = false } = {}) {
  const { ownAgentChat } = await import('./agentTools.js');
  const own = await ownAgentChat(params.user, params.chatId, deps);
  if (!own) {
    return { refused: refusal('NOT_AVAILABLE', 'plan_set works only in a chat of an agent.') };
  }
  const repository = deps.agents || (await import('./AgentRepository.js')).getAgentRepository();
  const agent = await repository.get(own.agent.id);
  if (!agent || agent.content?.mode !== 'planned' || !isPlannedModeEnabled(deps.features)) {
    return {
      refused: passthroughRefusal(
        refusal('NOT_AVAILABLE', 'This agent does not work with a plan. Do the task directly.')
      )
    };
  }
  const limits = await limitsOf(deps);
  // What the chat may use decides too: for someone the agent is shared with,
  // a tool the owner's side refuses stays out of the plan.
  const grant = narrowPlanGrant(planToolGrantOf(agent.content?.tools), params.appConfig);
  const maxSteps = Math.max(1, limits.maxSteps - SERVER_STEPS);
  const checked = checkModelPlan(stripContext(params), { grant, maxSteps });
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
      return {
        refused: passthroughRefusal(
          refusal(
            'PLAN_FALLBACK',
            'The plan could not be written in a valid form. Do not call plan_set again in this turn. You have only your read tools here, so do not try to do the task. Answer the user with what you found so far, say that the plan could not be made and that nothing was changed, and ask them to try again.',
            { fallback: true, errors }
          )
        )
      };
    }
    return { refused: passthroughRefusal(refusal('PLAN_INVALID', message, { errors })) };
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
  const context = planContextOf({ agent, plan: checked.plan, modelId, language, grant, inChat });
  // The owner approves what the approval step shows: a plan too long for its
  // question is refused, never cut. The card in the chat has no such limit.
  if (
    context.approvalStep &&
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
  return { plan: checked.plan, context, workflow, maxSteps, language };
}

/**
 * How a planned run that did not finish ends the chat's run: the answer is the
 * plan's words, so without this the run would count as done.
 *
 * @param {{status: string, code?: string|null}} outcome - From the workflow runner.
 * @returns {Object|null} The end of the agent's run, or null for a finished plan.
 */
export function endOfPlanRun({ status, code = null } = {}) {
  if (status === 'failed') {
    return {
      endState: 'needs_attention',
      result: END_RESULTS.plan_failed,
      open: [],
      reason: 'tool_failed',
      action: END_ACTIONS.see_plan_stop
    };
  }
  if (status !== 'cancelled') return null;
  if (code === 'PLAN_CHANGES_REQUESTED') {
    return {
      endState: 'needs_attention',
      result: END_RESULTS.plan_changes_requested,
      open: [],
      reason: 'needs_input',
      action: END_ACTIONS.say_plan_changes
    };
  }
  return {
    endState: 'no_change',
    result: code === 'PLAN_NOT_APPROVED' ? END_RESULTS.plan_not_approved : END_RESULTS.plan_stopped,
    open: []
  };
}

/**
 * Start the first plan, from the chat of an agent in planned mode.
 * @private
 */
async function startPlan(params, options, deps) {
  const prepared = await prepareFirstPlan(params, options, deps, {
    inChat: params._planApproved === true
  });
  if (prepared.refused) return prepared.refused;
  const { workflow, context, language } = prepared;
  const chatRunId = options.run?.runId;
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
    _plan: {
      workflow,
      context,
      onEnd: outcome => {
        const end = endOfPlanRun(outcome);
        if (end && chatRunId) rememberRunEnd(String(chatRunId), end);
      }
    }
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
 * The plan without one of its steps, for `plan_close_step`: a step of a loop
 * leaves the loop, a step in an arm leaves the arm, a loop goes with its
 * steps. Refused while another step reads it, or when a loop or an arm would
 * be left empty.
 *
 * @param {{doneCriteria: string[], steps: Object[]}} plan
 * @param {string} stepId
 * @returns {{plan: Object}|{error: string}}
 */
export function withoutStep(plan, stepId) {
  const loop = plan.steps.find(
    step => step.kind === 'loop' && step.steps.some(inner => inner.id === stepId)
  );
  const top = plan.steps.find(step => step.id === stepId);
  if (!top && !loop) return { error: `The plan has no step "${stepId}".` };
  const gone = new Set([stepId, ...(top?.kind === 'loop' ? top.steps.map(step => step.id) : [])]);
  const everyStep = plan.steps.flatMap(step =>
    step.kind === 'loop' ? [step, ...step.steps] : [step]
  );
  const user = everyStep.find(
    step => !gone.has(step.id) && planReadsOf(step).some(id => gone.has(id))
  );
  if (user) {
    return { error: `Step "${user.id}" uses "${stepId}". Revise the plan with plan_set instead.` };
  }
  // Without the branch, the steps of both its arms would run.
  if (top?.kind === 'branch') {
    return {
      error: `"${stepId}" decides which of its steps run: closing it would run both arms. Revise the plan with plan_set instead.`
    };
  }
  if (loop && loop.steps.length === 1) {
    return {
      error: `"${stepId}" is the only step of the loop "${loop.id}": close the loop instead.`
    };
  }
  const branch = plan.steps.find(
    step => step.kind === 'branch' && step.ifTrue.length === 1 && step.ifTrue[0] === stepId
  );
  if (branch) {
    return {
      error: `"${stepId}" is the only step of an arm of "${branch.id}". Revise the plan with plan_set instead.`
    };
  }
  const steps = plan.steps
    .filter(step => step.id !== stepId)
    .map(step => {
      if (step.kind === 'loop') {
        return { ...step, steps: step.steps.filter(inner => inner.id !== stepId) };
      }
      if (step.kind === 'branch') {
        const out = { ...step, ifTrue: step.ifTrue.filter(id => id !== stepId) };
        if (step.ifFalse) out.ifFalse = step.ifFalse.filter(id => id !== stepId);
        if (out.ifFalse?.length === 0) delete out.ifFalse;
        return out;
      }
      return step;
    });
  return { plan: { ...plan, steps } };
}

/**
 * Whether an earlier step of the run read content from outside: an Agent step
 * whose segment became tainted (its evidence), an Extract step (its records
 * are untrusted), or such a step of an item of a loop. Each step runs in a
 * context of its own, so the calling step's context does not know of them.
 *
 * @param {Object<string, Object>} stepStates
 * @returns {boolean}
 */
export function runReadOutsideContent(stepStates = {}) {
  const readOutside = entry => entry?.evidence?.tainted === true || entry?.output?.tainted === true;
  for (const entry of Object.values(stepStates || {})) {
    if (readOutside(entry)) return true;
    for (const item of Object.values(entry?.items || {})) {
      if (Object.values(item?.steps || {}).some(readOutside)) return true;
    }
  }
  return false;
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
  const limits = await limitsOf(deps);
  const current = modelPlanOf(record.definition);
  const gates = gatesOf(record.definition);
  let input;
  if (toolId === PLAN_SET_TOOL_ID) {
    input = stripContext(params);
  } else {
    const stepId = typeof params.stepId === 'string' ? params.stepId : '';
    if ([PLAN_START_STEP_ID, PLAN_CHECK_STEP_ID].includes(stepId) || isPlanApprovalStepId(stepId)) {
      return refusal('PLAN_INVALID', `"${stepId}" is a step of the server and stays.`);
    }
    const closed = withoutStep(current, stepId);
    if (closed.error) return refusal('PLAN_INVALID', closed.error);
    input = closed.plan;
  }
  // A revision that asks the owner again adds an approval step: its slot is
  // reserved only once that is known (below).
  const maxSteps = Math.max(1, limits.maxSteps - SERVER_STEPS - gates.length);
  const checked = checkModelPlan(input, { grant: context.grant, maxSteps });
  if (!checked.ok) {
    return refusal('PLAN_INVALID', 'The plan is not valid. Fix each problem and try again.', {
      errors: checked.errors
    });
  }
  const stepStates = (await engine.stepsOf(executionId)) || {};
  // The revised plan as the definition will read back, so defaults do not count as changes.
  // A step that has started keeps the list shape a loop gave it, also when
  // the loop is taken out: a started step never changes.
  const listSteps = (record.definition?.steps || [])
    .filter(step => step.kind === 'agent-step' && step.outputSchema)
    .filter(step => startedStatusOf(stepStates[step.id]) !== 'pending')
    .map(step => step.id);
  const revised = modelPlanOf(buildPlanDefinition(checked.plan, context, { listSteps }));
  // A loop that has started works through its items with the steps it began with.
  for (const loop of current.steps.filter(step => step.kind === 'loop')) {
    if (startedStatusOf(stepStates[loop.id]) === 'pending') continue;
    const next = revised.steps.find(step => step.id === loop.id);
    if (next && JSON.stringify(next) !== JSON.stringify(loop)) {
      return refusal(
        'PLAN_STEP_IMMUTABLE',
        `The loop "${loop.id}" has started: it keeps its steps. Change what comes after it.`
      );
    }
  }
  const changes = planChangesOf(current, revised);
  const unchanged = JSON.stringify(current) === JSON.stringify(revised);
  // The owner approves the change before anything that has not started runs:
  // when their approval of the plan does not cover changes, and when a run
  // that read content from outside adds an action.
  const approval = context.approval || {};
  const tainted = options.run?.taint === true || runReadOutsideContent(stepStates);
  const needsApproval =
    !unchanged &&
    ((approval.required === true && approval.coversLaterChanges === false) ||
      (tainted && changes.addedActions.length > 0));
  if (needsApproval && planStepCount(checked.plan) > maxSteps - 1) {
    return refusal('PLAN_INVALID', 'The plan is not valid. Fix each problem and try again.', {
      errors: [
        {
          pointer: '/steps',
          message: `This change needs the owner's approval, which takes a step: the plan has at most ${Math.max(1, maxSteps - 1)} steps, the steps of its loops included`
        }
      ]
    });
  }
  const allGates = [...gates];
  if (needsApproval) {
    const statuses = {};
    for (const step of checked.plan.steps) {
      statuses[step.id] = stepStates[step.id]?.status || 'pending';
    }
    const shown = {
      changes,
      statuses,
      language: typeof params.language === 'string' ? params.language : 'en'
    };
    // The owner approves every step and tool the revision lists: a text too
    // long for the question is refused, never cut.
    if (reapprovalTextOf(checked.plan, shown).length > MAX_APPROVAL_CHARS) {
      return refusal('PLAN_INVALID', 'The plan is not valid. Fix each problem and try again.', {
        errors: [
          {
            pointer: '/steps',
            message: 'The changed plan is too long to show for approval. Write a shorter plan.'
          }
        ]
      });
    }
    allGates.push({
      after: gateAnchorOf(checked.plan, stepStates, context, gates),
      step: reapprovalStepOf(checked.plan, { number: gates.length + 1, ...shown })
    });
  }
  const workflow = buildPlanDefinition(checked.plan, context, { gates: allGates, listSteps });
  const callId = String(options.idempotencyKey || `${executionId}:${Date.now()}`);
  try {
    const result = await definitions.amend(
      executionId,
      { steps: workflow.steps, results: workflow.results },
      {
        cause: {
          callId,
          toolId,
          ...(typeof params.reason === 'string' ? { reason: params.reason } : {})
        },
        // Closing a step changes the plan read above: a change stored in
        // between is not overwritten.
        ...(toolId === PLAN_CLOSE_STEP_TOOL_ID && Number.isInteger(record.revision)
          ? { expectedRevision: record.revision }
          : {}),
        stepStates,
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
      ...(needsApproval && !result.unchanged ? { awaitsApproval: true } : {}),
      message: result.unchanged
        ? 'The plan is unchanged.'
        : needsApproval
          ? `Stored as revision ${result.revision}. The owner approves the changed plan before its next step runs. Go on with your step.`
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
