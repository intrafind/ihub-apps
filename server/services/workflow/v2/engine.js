// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The workflow engine (#3788). It runs a workflow with `schemaVersion: 2`;
 * `../startWorkflow.js` refuses any other. Stored runs of the engine before it
 * have no `engine: 'v2'` in their state: they can be read, cancelled and
 * deleted, never continued (`../legacyRuns.js`).
 *
 * At start the engine stores the definition the execution runs on
 * (`DefinitionStore.js`) and from then on reads only that copy: at every
 * step, after a pause and after a restart. An admin who edits the workflow
 * changes new runs, never one that started. The execution state keeps one
 * entry per step (`state.steps[id]`: status, output, error).
 *
 * The order of the steps is derived from the references between them
 * (`scheduler.js`): a step runs once every step it reads, waits for or is
 * routed by has completed or was skipped. A step kind without an executor
 * (`steps/executors.js`) fails the run with `STEP_NOT_AVAILABLE`. An executor
 * may ask to wait (a question to a person): the execution pauses, and
 * `resume` continues it with the answer.
 *
 * Every execution is one run on the ledger from its first event (run id ===
 * execution id), started through `RunService.startControllerRun`.
 *
 * **Jobs.** An execution a signed-in person starts runs as a job of the run
 * executor (recipe `{ source: 'workflow', executionId }`, `jobHost.js`): it
 * restarts through the executor after a server restart and is taken over
 * when its server process stands still. The state of the steps is kept per
 * epoch of that job (`stepState.js`): a holder writes only the document of its
 * epoch, and a new holder starts from a copy of the one before. Every write a
 * holder makes is preceded by `assertHolder` (the chokepoint `step`). An
 * execution without a person (a trigger, an anonymous caller) runs in the
 * process that starts it.
 *
 * **Durable step start.** A step that may change something (not `readOnly`
 * in `steps/index.js`) is started in this order: its state `running` with a
 * call id is written, its `tool/call` is flushed to the ledger, the holder is
 * checked, and only then the step runs. The engine never runs such a step
 * twice: one found `running` after a restart or a takeover gets the status
 * `unknown`, and the run ends as "needs attention" (`UNKNOWN_OUTCOME`), with
 * the choices of `services/run/needsAttention.js`. "Run again" runs the step
 * once more under a new call id; a read-only step found `running` simply runs
 * again.
 *
 * **Telemetry.** Every stretch the loop runs without a pause is one segment
 * (`_segment`): a `workflow.run` span with a `workflow.node` span per step. The
 * end of a run is counted once, where it is stored (`_storeEnd`), also when no
 * segment runs. See `runTelemetry.js` and `docs/telemetry.md`.
 *
 * @module services/workflow/v2/engine
 */
import { auditAgentToolCall } from '../../run/runAudit.js';
import { v4 as uuidv4 } from 'uuid';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import { actionTracker } from '../../../actionTracker.js';
import {
  endWorkflowRunSpan,
  startWorkflowRunSpan,
  withWorkflowNodeSpan,
  workflowTraceparent
} from '../../../telemetry/traces.js';
import {
  recordHitlWait,
  recordWorkflowAbandoned,
  recordWorkflowExecution,
  recordWorkflowStart
} from '../../../telemetry/metrics.js';
import logger from '../../../utils/logger.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { killPoint } from '../../../utils/killPoint.js';
import { workflowFormatProblem } from '../../../validators/workflowConfigSchema.js';
import { runAgentIdOf } from '../../agents/runAgentRef.js';
import { planApprovalStopOf } from '../../agents/planMode.js';
import runLog from '../../loop/RunLog.js';
import { isAnonymousUser } from '../../loop/runIdentity.js';
import { installedIntegrationById } from '../../integrations/installedRefs.js';
import { localized } from '../../integrations/definitions/installedValues.js';
import { SERVICE_AUTH_MODE, principalTypeOf } from '../../run/principalTypes.js';
import { withoutAdminRights } from '../../run/principalResolver.js';
import { releasesRun } from '../../run/jobs/abortCodes.js';
import { personPrincipalRefOf } from '../../run/jobs/JobStore.js';
import { WORKFLOW_JOB_KIND, WORKFLOW_SOURCE } from '../../run/jobs/recipes.js';
import { resetStream } from '../../loop/RunStream.js';
import { notifyWorkflowEnded } from '../../notifications/producers.js';
import { getExecutionRegistry } from '../ExecutionRegistry.js';
import { actorSnapshot, resolveExecutionActor } from '../executionActor.js';
import { getStateManager, WorkflowStatus } from '../StateManager.js';
import { getDefinitionStore } from './DefinitionStore.js';
import {
  DEFAULT_PARALLEL,
  ITEM_STATUS,
  bodyOf,
  itemCallIdOf,
  itemScopeOf,
  itemsOf,
  loopOutputOf,
  outputsOf,
  recoverLoopEntry,
  restartLoopEntry,
  triesOf,
  unknownItemSteps,
  rerunLoopEntry
} from './forEach.js';
import { STEP_STATUS, itemLabelOf, leftOutOf, stepTitleOf } from './plan.js';
import { TIME_LIMIT_CODE, startWorkClock } from './workClock.js';
import { BUILT_IN_ACTIONS } from './steps/ActionStep.js';
import { isUnloaded, loadDocumentText } from './steps/FindDocumentsStep.js';
import { failedStepOf } from './failure.js';
import { resolveReference } from './references.js';
import { getContext } from '../../../utils/requestContext.js';
import { chatRootOf } from './chatContext.js';
import { evaluateCondition } from './conditions.js';
import { answerOf, outputOfAnswer, raiseQuestion, waitingQuestionsOf } from './questions.js';
import {
  ITEM_PARKED,
  LOOP_GATE,
  LOOP_TOO_LARGE,
  TOO_MANY_ANSWERS,
  answerValueOf,
  coverageFor,
  coverageOf,
  isModelWrittenRun,
  itemsPrompt,
  loopApprovalWords,
  tooManyPrompt
} from './loopApproval.js';
import {
  allSettled,
  dependencyMapAmong,
  readySteps,
  skippedAmong,
  skippedSteps
} from './scheduler.js';
import {
  itemReadOutsideContent,
  runReadOutsideContent,
  stepReadOutsideContent
} from './outsideContent.js';
import { UNATTENDED_STARTS, endOfStep, startedByOf, stepOriginOf } from './runTelemetry.js';
import { sumWorkUsage, withWorkUsage } from '../../usage/workUsage.js';
import { getStepStateStore } from './stepState.js';
import { executorFor as defaultExecutorFor } from './steps/executors.js';
import { isReadOnlyKind } from './steps/index.js';
import {
  BUSY_RETRY_DELAYS_MS,
  isBusyError,
  isRepeatableStep,
  pauseFor,
  waitMessage
} from './repeat.js';
import { MAX_FOR_EACH_PARALLEL } from '../../../validators/workflowStepSchemaV2.js';
import { resolveInputSources } from './inputSources.js';
import { keepInputOriginals, withStepFiles } from './runFiles.js';
import { workflowUsesSkills } from '../../../../shared/workflowFiles.js';
import { removeRunResults, storeRunResults } from './resultArtifacts.js';
import { getArtifactRepository } from '../../artifacts/ArtifactRepository.js';

const COMPONENT = 'WorkflowEngine';

/** The waits for a busy system are used up: each item of a For each tries once. */
const WAITS_USED_UP = Symbol('waits used up');

/** A wait for a busy system that others can share: `over` resolves when `end` is called. */
function openWait() {
  const wait = {};
  wait.over = new Promise(resolve => (wait.end = resolve));
  return wait;
}

/** The value of `state.engine` for an execution of this engine. */
export const ENGINE_V2 = 'v2';

/** The `schemaVersion` of a workflow this engine runs. */
export const SCHEMA_VERSION_V2 = 2;

/** How long to wait before each new try of a loop whose stored state could not be read. */
const READ_RETRY_DELAYS_MS = [1000, 5000, 30000];

/**
 * How long to wait before each new try of an end (completed, failed, needs
 * attention) that could not be stored, for a run without a job. A job's end
 * fails its job instead, and the run executor's sweep writes it again.
 */
const END_RETRY_DELAYS_MS = [1000, 5000, 30000, 120000, 600000];

const TERMINAL = new Set([
  WorkflowStatus.COMPLETED,
  WorkflowStatus.FAILED,
  WorkflowStatus.CANCELLED
]);

/**
 * Whether a workflow definition is one for this engine.
 *
 * @param {Object} workflow - The stored workflow definition.
 * @returns {boolean}
 */
export function isV2Workflow(workflow) {
  return workflow?.schemaVersion === SCHEMA_VERSION_V2;
}

/**
 * Whether an execution state was started by this engine.
 *
 * @param {Object} state - The stored execution state.
 * @returns {boolean}
 */
export function isV2State(state) {
  return state?.engine === ENGINE_V2;
}

/**
 * Whether an execution is a test run: started from the workflow editor on the
 * workflow as it stands there, saved or not. An Action step of a test run asks
 * before it calls anything that is not a trusted read, a For each keeps what
 * each item read and returned, and a test that ended is not started again.
 *
 * @param {Object} state - The stored execution state.
 * @returns {boolean}
 */
export function isTestRun(state) {
  return state?.data?._workflow?.test === true;
}

/** An error with a code, as the routes map them. */
function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** The most waiting times for a person one execution keeps. */
const MAX_RUN_WAITS = 20;

/**
 * What started an execution with nobody present (`schedule`, `webhook` or `mail`), or
 * null for a run a person started. Read from the start options, or from the
 * stored state of a run that goes on.
 *
 * @param {Object|null} [options] - Start options.
 * @param {Object|null} [state] - The stored execution state.
 * @returns {'schedule'|'webhook'|'mail'|null}
 */
export function unattendedStartOf(options, state = null) {
  const kind = options?.triggeredBy ?? state?.data?._workflow?.triggeredBy;
  return UNATTENDED_STARTS.has(kind) ? kind : null;
}

/**
 * Whom a run acts as. A run nobody is present for never has admin rights,
 * whoever owns its trigger: the origin rule of scheduled work
 * (`run/principalResolver.js`).
 */
function principalOfRun(user, unattended) {
  return unattended && user && typeof user === 'object' ? withoutAdminRights(user) : user;
}

/**
 * Whether a stored execution acts without admin rights: its trigger started
 * it, or a run without them did (an agent's step that runs a workflow).
 */
function actsWithoutAdminRights(state) {
  const run = state?.data?._workflow;
  return Boolean(unattendedStartOf(null, state)) || run?.actor?.adminRightsRemoved === true;
}

/**
 * The trigger of the execution's run on the ledger, as the legacy engine
 * records it.
 */
function triggerOf(initialData, options) {
  const unattended = unattendedStartOf(options);
  if (unattended) return { type: unattended };
  if (initialData?._chatHistory !== undefined || options.chat?.chatId) {
    return { type: 'tool', source: 'chat' };
  }
  return { type: 'user' };
}

/** Statuses from which `resumeFromTerminated` starts an execution again. */
const RESTARTABLE = new Set([WorkflowStatus.FAILED, WorkflowStatus.CANCELLED]);

/** Cancel reasons that are a person's explicit stop: such a run is not started again. */
const USER_STOPS = new Set(['user_cancelled', 'user_requested']);

/**
 * The controlling run comes from the run service, loaded on demand: it pulls
 * in the chat stack, which a process that never starts a run need not load.
 */
async function defaultController() {
  const { runService } = await import('../../run/RunService.js');
  return runService;
}

/** The evidence of an ended run, loaded on demand like the controlling run. */
async function defaultEvidence(params) {
  const { recordRunEvidence } = await import('../../chat/evidenceRecord.js');
  return recordRunEvidence(params);
}

/**
 * The run executor of this process, loaded on demand; null before it started
 * (a test, a process that runs no jobs).
 */
async function defaultJobs() {
  const { getRunExecutor } = await import('../../run/jobs/RunExecutor.js');
  return getRunExecutor();
}

/** The interaction service (the questions of Ask a person), loaded on demand. */
async function defaultInteractions() {
  const { default: interactionService } = await import('../../loop/InteractionService.js');
  return interactionService;
}

/** Whether an action asks for a person before it is called (`RunService.actionApprovalOf`). */
async function defaultActionApproval(executionId, params) {
  const { runService } = await import('../../run/RunService.js');
  return runService.actionApprovalOf(executionId, params);
}

/** The installed actions (`integration:action`) that are trusted to only read. */
async function defaultReadActions() {
  const { discoverIntegrationTools } = await import('../../integrations/integrationTools.js');
  const { isTrustedReadOnly } = await import('../../../utils/toolApproval.js');
  const reading = new Set();
  for (const tool of await discoverIntegrationTools()) {
    const { instanceId, action } = tool._integration || {};
    if (isTrustedReadOnly(tool, installedIntegrationById(instanceId))) {
      reading.add(`${instanceId}:${action}`);
    }
  }
  return reading;
}

/** The run summaries, loaded on demand. */
async function defaultSummaries() {
  const { getRunSummaryRepository } = await import('../../runtime/RunSummaryRepository.js');
  return getRunSummaryRepository();
}

/** The start data without the server's own entries (`_workflow`, `_chatId`, …). */
function startDataOf(state) {
  const data = {};
  for (const [key, value] of Object.entries(state?.data || {})) {
    if (!key.startsWith('_')) data[key] = value;
  }
  return data;
}

/** The state entry of each step of a definition before the run starts. */
function initialStepsOf(definition) {
  const steps = {};
  for (const step of definition.steps || []) steps[step.id] = { status: STEP_STATUS.PENDING };
  return steps;
}

/**
 * What references of a top-level step can read: the workflow inputs (the
 * Start step's output), the outputs of the finished steps and the chat the
 * run started from.
 */
export function scopeOf(definition, state, steps = state?.steps) {
  const outputs = {};
  for (const [id, entry] of Object.entries(steps || {})) {
    if (entry?.status === STEP_STATUS.COMPLETED) outputs[id] = { output: entry.output ?? null };
  }
  const start = (definition.steps || []).find(step => step.kind === 'start');
  const input = start ? outputs[start.id]?.output : undefined;
  return { input: input ?? startDataOf(state), steps: outputs, chat: chatRootOf(state?.data) };
}

/** The error of a step as it is stored and sent: a code and a message, nothing else. */
function stepErrorOf(error) {
  return {
    code: String(error?.code || 'STEP_FAILED'),
    message: String(error?.message || 'The step failed'),
    // The item of a For each, and the step inside it, that failed.
    ...(error?.itemStepId ? { item: error.item, itemStepId: error.itemStepId } : {})
  };
}

/** Why a run with a step whose outcome is unknown is not restarted. */
const UNKNOWN_STEP_RESTART_MESSAGE =
  'A step of this run may have taken effect before the server stopped. Choose "Run again" or "Leave as is" for it.';

/** The code of a run whose step may have taken effect before its server stopped. */
export const UNKNOWN_OUTCOME = 'UNKNOWN_OUTCOME';

/** The `toolId` a step's call carries on the ledger and in what the run needs. */
export function stepToolIdOf(step) {
  return `workflow-step.${step.kind}`;
}

/**
 * The call id of one attempt of a step that may change something: the step id
 * and the attempt, so "Run again" gets a new one.
 */
export function stepCallIdOf(stepId, attempt) {
  return `${stepId}.${attempt}`;
}

/** The call id of the next attempt of an item's body step (`<loop>.<n>.<step>.<attempt>`). */
function nextItemCallId(callId) {
  const at = callId.lastIndexOf('.');
  return `${callId.slice(0, at)}.${Number(callId.slice(at + 1)) + 1}`;
}

/**
 * What a body step of one item reads (`forEach.js#itemScopeOf`), with the
 * round and last round's outputs in repeat mode.
 *
 * @param {Object} loop - The loop of `_runForEach`.
 * @param {number} index
 * @returns {Object}
 */
function scopeOfItem(loop, index) {
  const entry = loop.entries[String(index)] || {};
  return itemScopeOf(loop.scope, {
    item: loop.loaded?.get(index) ?? loop.listing.items[index],
    index,
    total: loop.listing.total,
    steps: entry.steps || {},
    ...(loop.step.repeat ? { round: entry.round ?? 1, previous: entry.previous } : {})
  });
}

/** Whether a step reads the item itself or its text, not only its title or link. */
function readsItemText(step) {
  return /"item(?:\.(?:text|length))?"/.test(JSON.stringify(step));
}

/**
 * What the author wrote for the run page to show while a step runs (its
 * `progress`), or nothing: there is none, or its condition does not hold.
 *
 * @param {Object} step
 * @param {Object} scope - What the step reads.
 * @returns {{note?: string}} Part of the step's entry.
 */
export function noteOf({ progress }, scope) {
  if (typeof progress === 'string') return { note: progress };
  if (!progress?.message) return {};
  return !progress.when || evaluateCondition(progress.when, scope)
    ? { note: progress.message }
    : {};
}

/** What a For each says while it runs, in the run's language. */
const LOOP_MESSAGES = Object.freeze({
  en: {
    progress: (done, total, failed) =>
      `${done} of ${total} done${failed > 0 ? `, ${failed} failed` : ''}`,
    itemFailed: (number, title, message) => `Item ${number} failed at "${title}": ${message}`,
    itemQuestion: (title, number, total) => `${title} (item ${number} of ${total})`
  },
  de: {
    progress: (done, total, failed) =>
      `${done} von ${total} erledigt${failed > 0 ? `, ${failed} fehlgeschlagen` : ''}`,
    itemFailed: (number, title, message) =>
      `Eintrag ${number} ist bei „${title}“ fehlgeschlagen: ${message}`,
    itemQuestion: (title, number, total) => `${title} (Eintrag ${number} von ${total})`
  }
});

/**
 * Whether an execution a user starts runs as a job: a signed-in person, whom
 * the executor can rebuild at its claim. A trigger, an anonymous caller and a
 * program run in the process that starts them, and so does a run that acts
 * without admin rights: a claim rebuilds a person, with all their rights.
 *
 * @param {Object|undefined} user
 * @returns {boolean}
 */
export function runsAsJob(user) {
  if (!user || typeof user.id !== 'string' || !user.id || user.id === 'system') return false;
  if (isAnonymousUser(user) || user.adminRightsRemoved === true) return false;
  return principalTypeOf(user) === 'user';
}

/**
 * Steps found `running` when a holder takes an execution up (a pickup after a
 * restart, a takeover, a recovery in process): one that changes nothing
 * outside the run runs again (`repeat.js`), a step that may change something
 * gets the status `unknown`.
 *
 * @param {Object} definition
 * @param {Object<string, Object>} steps
 * @param {(step: Object|undefined) => boolean} [isRepeatable]
 * @returns {{steps: Object<string, Object>, unknown: Object[], cutOff: Array<Object|null>, repeated: Object[]}}
 *   `unknown`: the needs, ids only; `cutOff`: the step of each need, null for one the
 *   definition does not have; `repeated`: the recorded calls that run again
 */
export function recoverSteps(definition, steps, isRepeatable = step => isRepeatableStep(step)) {
  const byId = new Map((definition?.steps || []).map(step => [step.id, step]));
  const out = {};
  const unknown = [];
  const cutOff = [];
  const repeated = [];
  for (const [id, entry] of Object.entries(steps || {})) {
    if (entry?.status !== STEP_STATUS.RUNNING) {
      out[id] = entry;
      continue;
    }
    const step = byId.get(id);
    if (step?.kind === 'for-each' && entry.items) {
      // Finished items stay finished; only the items that ran are looked at.
      const body = bodyOf(definition, id);
      const kinds = new Map(body.map(bodyStep => [bodyStep.id, bodyStep]));
      const recovered = recoverLoopEntry(entry, body, isRepeatable, id);
      out[id] = recovered.entry;
      for (const { stepId, callId, startedAt } of recovered.repeated) {
        repeated.push({ step: kinds.get(stepId), callId, startedAt });
      }
      for (const need of recovered.unknown) {
        unknown.push({
          kind: 'unknown_outcome',
          callId: need.callId,
          toolId: stepToolIdOf(kinds.get(need.stepId) || { kind: need.kind }),
          action: id
        });
        cutOff.push(kinds.get(need.stepId) || null);
      }
      continue;
    }
    if (isRepeatable(step)) {
      if (entry.callId) {
        repeated.push({ step, callId: entry.callId, startedAt: entry.startedAt });
      }
      out[id] = {
        status: STEP_STATUS.PENDING,
        ...(entry.attempt ? { attempt: entry.attempt } : {})
      };
      continue;
    }
    out[id] = { ...entry, status: STEP_STATUS.UNKNOWN };
    unknown.push({
      kind: 'unknown_outcome',
      callId: entry.callId || stepCallIdOf(id, entry.attempt || 1),
      toolId: stepToolIdOf(step || { kind: 'unknown' }),
      action: id
    });
    cutOff.push(step || null);
  }
  return { steps: out, unknown, cutOff, repeated };
}

/**
 * The tool an Action step calls, as far as its definition names it, for the
 * record of a step a stopped server cut off. Null for a step of another kind.
 */
function toolOfActionStep(step) {
  const [, instanceId, action] = /^([^:.]+)[:.](.+)$/.exec(step?.action || '') || [];
  if (step?.kind !== 'action' || !action) return null;
  // The one action that belongs to no installation, and only reads.
  if (step.action === 'memory.read-section') return { id: step.action, sideEffect: 'read' };
  const instanceLabel = localized(installedIntegrationById(instanceId)?.label) || instanceId;
  return {
    id: `${instanceId}__${action}`,
    _integration: { instanceId, instanceLabel, action, actionTitle: action }
  };
}

/** Whether a value is the artifact of a Write result step. */
function isArtifact(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.name === 'string' &&
    typeof value.text === 'string'
  );
}

/**
 * A waiting step once its person answered. A question completes the step with
 * the answer as its output. An approval (an Action step whose action asks for
 * a person) puts the step back to run again with the answer, which decides
 * whether the action is called.
 *
 * @param {Object} waiting - The step's entry while it waited.
 * @param {unknown} answer
 * @param {string|null} interactionId
 * @param {string} completedAt
 * @returns {Object} The step's new entry.
 */
export function answeredEntry(waiting, answer, interactionId, completedAt) {
  if (waiting?.wait?.kind === 'approval') {
    return {
      status: STEP_STATUS.PENDING,
      ...(waiting.attempt ? { attempt: waiting.attempt } : {}),
      ...(waiting.keyCallId ? { keyCallId: waiting.keyCallId } : {}),
      // What a loop's approval asked (`loopApproval.js`): the next run of the
      // loop reads the answer against it.
      ...(waiting.gate ? { gate: waiting.gate } : {}),
      // The items a loop finished before it asked: they never run again.
      ...(waiting.startedAt && waiting.gate ? { startedAt: waiting.startedAt } : {}),
      ...(waiting.items ? { items: waiting.items } : {}),
      approval: {
        answer,
        interactionId,
        answeredAt: completedAt,
        // The defaults the card showed (an Action step): the approved call keeps them.
        ...(waiting.wait.filled ? { filled: waiting.wait.filled } : {}),
        // Where an Agent step stood when it asked: it goes on from there.
        ...(waiting.wait.paused ? { paused: waiting.wait.paused } : {})
      }
    };
  }
  return {
    status: STEP_STATUS.COMPLETED,
    output: outputOfAnswer(answer),
    startedAt: waiting?.startedAt,
    completedAt
  };
}

/**
 * The answer of a finished run, from its named results: the one result as it
 * is (an artifact as its text), or every result by name when there are
 * several. Null when the workflow names none.
 *
 * @param {Object<string, unknown>} results
 * @returns {unknown}
 */
export function answerOfResults(results) {
  const names = Object.keys(results || {});
  if (names.length === 0) return null;
  if (names.length === 1) {
    const value = results[names[0]];
    return isArtifact(value) ? value.text : (value ?? null);
  }
  return results;
}

/** The results the workflow names itself, without the files added to them. */
function namedResults(results, named) {
  return Object.fromEntries(Object.keys(named).map(name => [name, results[name]]));
}

/** Raised inside a loop whose holder lost its job: the loop stops and writes nothing more. */
class HoldLost extends Error {
  constructor(cause) {
    super('This process no longer holds the execution');
    // A stop, not a failure, for the spans it passes through.
    this.code = 'ABORTED';
    this.cause = cause;
  }
}

/**
 * The stored state of an execution is gone (a user deletion) or ended
 * elsewhere while this process ran a step: nothing more is written.
 */
class ExecutionGone extends Error {
  constructor() {
    super('The stored state of the execution is gone or has ended');
    this.code = 'ABORTED';
  }
}

/** The job outcome of an execution state the loop stopped on. */
function outcomeOfState(state) {
  if (!state || !isV2State(state)) return { state: 'cancelled', code: 'EXECUTION_GONE' };
  switch (state.status) {
    case WorkflowStatus.COMPLETED:
      return { state: 'done', code: 'DONE' };
    case WorkflowStatus.CANCELLED:
      return { state: 'cancelled', code: 'CANCELLED' };
    case WorkflowStatus.FAILED: {
      const code = state.attention?.code || state.errors?.at(-1)?.code || 'WORKFLOW_FAILED';
      return {
        state: 'failed',
        code: /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'WORKFLOW_FAILED',
        ...(Array.isArray(state.attention?.needs) && state.attention.needs.length > 0
          ? { needs: state.attention.needs }
          : {})
      };
    }
    case WorkflowStatus.PAUSED: {
      const waiting = Object.entries(state.steps || {}).find(
        ([, entry]) => entry?.status === STEP_STATUS.WAITING
      );
      return { wait: { kind: 'interaction', ...(waiting ? { id: waiting[0] } : {}) } };
    }
    default:
      return { state: 'cancelled', code: 'CANCELLED' };
  }
}

export class WorkflowEngineV2 {
  /**
   * @param {Object} [options]
   * @param {import('../StateManager.js').StateManager} [options.stateManager] - Default: the
   *   shared one.
   * @param {{emit: Function}} [options.events] - Where workflow events go (default `actionTracker`).
   * @param {Object} [options.ledger] - The run ledger (default `RunLog`).
   * @param {() => Object} [options.registry] - The execution registry (default the shared one).
   * @param {(fn: () => Promise<void>) => void} [options.defer] - Runs the loop after the caller
   *   got the started state (default `setImmediate`); `fn` returns the loop's promise.
   * @param {import('./DefinitionStore.js').DefinitionStore} [options.definitions] - Where the
   *   definition of each execution is kept (default the shared store).
   * @param {import('./stepState.js').StepStateStore} [options.stepStates] - Where the state of
   *   the steps is kept per epoch (default the shared store).
   * @param {() => Promise<{startControllerRun: Function}>} [options.controller] - The run
   *   service that starts the controlling run (default `RunService`).
   * @param {(kind: string) => Function|null} [options.executorFor] - The executor of a step kind.
   * @param {Function} [options.evidence] - Records the evidence of an ended run
   *   (default `recordRunEvidence`).
   * @param {() => Promise<Object|null>} [options.jobs] - The run executor of this process, or
   *   null when executions run in process (default the process-wide executor).
   * @param {() => Promise<Object>} [options.interactions] - The interaction service, where an
   *   Ask a person step raises its question (default the shared one).
   * @param {Function} [options.actionApproval] - Whether an action asks for a person before
   *   it is called, for the approval of a loop of a model-written plan (default
   *   `RunService.actionApprovalOf`).
   * @param {() => Promise<Object>} [options.summaries] - The run summaries (default
   *   `RunSummaryRepository`), for the choice about a step whose outcome is unknown.
   */
  constructor(options = {}) {
    this.stateManager = options.stateManager || getStateManager();
    // The state in memory may be behind what another process stored, also for
    // an execution that ran here: a read takes the newer of the two.
    this.stateManager.setLocalRunCheck?.(() => false);
    this.events = options.events || actionTracker;
    this.ledger = options.ledger || runLog;
    this.registry = options.registry || getExecutionRegistry;
    this.defer = options.defer || (fn => setImmediate(fn));
    this.definitions = options.definitions || getDefinitionStore();
    this.stepStates = options.stepStates || getStepStateStore();
    /**
     * The writes of each execution this process has started and not yet
     * finished, so a cancel can wait for them (see {@link WorkflowEngineV2#cancel}).
     * @type {Map<string, Set<Promise<unknown>>>}
     * @private
     */
    this._writing = new Map();
    this.controller = options.controller || defaultController;
    this.executorFor = options.executorFor || defaultExecutorFor;
    /** Loads the text of a document found with `content: on-demand`. */
    this.loadText = options.loadText || loadDocumentText;
    this.evidence = options.evidence || defaultEvidence;
    this.jobs = options.jobs || defaultJobs;
    this.summaries = options.summaries || defaultSummaries;
    /** Where the files a run produced are kept (`() => ArtifactRepository`). */
    this.artifacts = options.artifacts || getArtifactRepository;
    this.interactions = options.interactions || defaultInteractions;
    /** Whether an action asks for a person before it is called (`RunService.actionApprovalOf`). */
    this.actionApproval = options.actionApproval || defaultActionApproval;
    /** The loops running in this process, by execution id. @type {Map<string, Promise<void>>} */
    this.loops = new Map();
    /**
     * Who the executions running in this process act for: the person who
     * started, restarted or answered one that runs here. A job's holder gets
     * its principal from the run executor, rebuilt against today's groups.
     * @type {Map<string, Object>}
     */
    this.principals = new Map();
    /**
     * The segment of each execution that runs in this process: what its end
     * was, once it is stored (`_storeEnd`).
     * @type {Map<string, {end: string|null, code: string|null}>}
     */
    this.segments = new Map();
    /**
     * What the steps of each execution that runs in this process used so far,
     * by step id: stored with the state (`usage`) and read by the plan route.
     * @type {Map<string, Object<string, Object>>}
     */
    this.usage = new Map();
    /** Rebuilds whom a stored run acts for (`executionActor.js`). */
    this.resolveActor = options.resolveActor || resolveExecutionActor;
    this.readRetryDelaysMs = options.readRetryDelaysMs || READ_RETRY_DELAYS_MS;
    /** Tries of a loop whose stored state could not be read, by execution id. @type {Map<string, number>} */
    this.readRetries = new Map();
    /** The waits before a step runs again whose model or source was busy. */
    this.busyRetryDelaysMs = options.busyRetryDelaysMs || BUSY_RETRY_DELAYS_MS;
    /** What ends the waits of an execution for its next try, by execution id. */
    this.pauses = new Map();
    /** The installed actions that only read (`() => Promise<Set<string>>`). */
    this.readActions = options.readActions || defaultReadActions;
    this.endRetryDelaysMs = options.endRetryDelaysMs || END_RETRY_DELAYS_MS;
    /** Tries of an end that could not be stored, by execution id. @type {Map<string, number>} */
    this.endRetries = new Map();
    /** How long an execution that runs here has worked, by execution id (`workClock.js`). */
    this.clocks = new Map();
  }

  /**
   * Run one step's work and count what it uses.
   * @private
   */
  _counted(executionId, stepId, work) {
    const usage = this.usage.get(executionId);
    if (!usage) return work();
    usage[stepId] ??= sumWorkUsage();
    return withWorkUsage(usage[stepId], work);
  }

  /** The part of a state write that keeps what the steps used and how long the run worked so far. @private */
  _usageUpdate(executionId) {
    const usage = this.usage.get(executionId);
    const clock = this.clocks.get(executionId);
    return {
      ...(usage ? { usage: structuredClone(usage) } : {}),
      ...(clock ? { activeMs: clock.spent() } : {})
    };
  }

  /** What an execution used in all, for the run list, as its state says. @private */
  _usageTotal(executionId) {
    const usage = this.stateManager.activeStates?.get?.(executionId)?.usage;
    return usage ? sumWorkUsage(...Object.values(usage)) : undefined;
  }

  /**
   * What each step of an execution used so far, by step id: the tokens of its
   * model calls and its tool calls, every try and every item included. As it
   * counts, for an execution that runs in this process; else as last stored.
   *
   * @param {string} executionId
   * @returns {Promise<Object<string, {inputTokens: number, outputTokens: number,
   *   toolCalls: number}>|null>}
   */
  async usageOf(executionId) {
    const live = this.usage.get(executionId);
    if (live) return structuredClone(live);
    return (await this.stateManager.get(executionId))?.usage ?? null;
  }

  /** Forget what this process keeps for an execution that ended here. @private */
  _release(executionId) {
    this.definitions.forget(executionId);
    this.principals.delete(executionId);
  }

  /**
   * Remember who an execution that runs in this process acts for. On a
   * restart, only the person who started it: an admin who restarts someone
   * else's run does not lend it their rights.
   * @private
   */
  _actFor(executionId, user, state = null) {
    if (!user || typeof user.id !== 'string' || !user.id) return;
    const startedBy = state?.data?._workflow?.startedBy;
    if (state && startedBy !== user.id) return;
    // A run its trigger started stays without admin rights when its owner
    // restarts it or decides about a step.
    this.principals.set(executionId, principalOfRun(user, actsWithoutAdminRights(state)));
  }

  /**
   * Rebuild whom a run without admin rights acts for before it goes on in this
   * process, against today's groups: after an answer or a restart of the server
   * this may be another process than the one that started it, and its owner may
   * have lost groups while it waited. The person who answered is never adopted.
   * An owner who cannot act any more ends the run, with the reason.
   * @private
   * @returns {Promise<boolean>} Whether the run goes on.
   */
  async _restorePrincipal(executionId, state) {
    if (!actsWithoutAdminRights(state)) return true;
    const actor = state.data._workflow.actor;
    // A service account is not rebuilt from a snapshot: its groups are the
    // admin's to say. A trigger without an owner has no account to look up.
    if (!actor || actor.kind !== 'user' || actor.authMode === SERVICE_AUTH_MODE) return true;
    if (!actor.authMode && actor.groups.length === 0) {
      this.principals.set(
        executionId,
        principalOfRun({ id: actor.userId, name: actor.name, groups: [] }, true)
      );
      return true;
    }
    const resolved = this.resolveActor(actor);
    if (resolved.ok) {
      this.principals.set(executionId, principalOfRun(resolved.user, true));
      return true;
    }
    await this._fail(
      this._contextOf(executionId),
      await this.stateManager.get(executionId),
      null,
      codedError(resolved.code, resolved.message)
    );
    return false;
  }

  /**
   * Start an execution of a version 2 workflow.
   *
   * Stores the definition first, then the state and the state of its steps,
   * then starts the controlling run, and returns the started state. The loop
   * runs right after: as a job of the run executor when a signed-in person
   * starts it ({@link runsAsJob}), else in this process. A caller that listens
   * for `workflow.complete` after this returns does not miss it.
   *
   * @param {Object} workflow - The stored workflow definition (`schemaVersion: 2`).
   * @param {Object} [initialData] - Start data.
   * @param {Object} [options]
   * @param {Object} [options.user] - Who starts the execution.
   * @param {string} [options.executionId] - An id chosen by the server (a chat run id).
   * @param {{chatId?: string, appId?: string|null}} [options.chat] - The chat it belongs to.
   * @param {string} [options.triggeredBy] - `schedule`, `webhook` or `mail` for a trigger: the run
   *   then acts without admin rights. The server sets it, never a caller's data.
   * @param {boolean} [options.planned] - A run that writes its own plan: its
   *   definition is not locked. The server sets it, never a caller's data.
   * @param {Object} [options.plan] - The plan context of a planned agent run
   *   (`agents/planMode.js`), kept with the definition.
   * @param {boolean} [options.test] - A test run from the workflow editor
   *   ({@link isTestRun}). The server sets it, never a caller's data.
   * @param {boolean} [options.withoutAsking] - The owner of the trigger lets the run change
   *   other systems without asking. Counts only with `triggeredBy`.
   * @returns {Promise<Object>} The started state.
   */
  async start(workflow, initialData = {}, givenOptions = {}) {
    // A run its trigger started acts as the trigger's owner without admin
    // rights, from its first read on.
    const unattendedStart = unattendedStartOf(givenOptions);
    const options = unattendedStart
      ? { ...givenOptions, user: principalOfRun(givenOptions.user, true) }
      : givenOptions;
    if (!isV2Workflow(workflow)) {
      throw codedError(
        'WORKFLOW_ENGINE_MISMATCH',
        'The new workflow engine runs only workflows with schemaVersion 2'
      );
    }
    // A file that skipped the save (copied in by hand, or written by a later
    // version) is refused here when it is in a format this engine cannot run:
    // nodes or edges, or a step kind it does not know.
    const formatProblem = workflowFormatProblem(workflow);
    if (formatProblem) throw codedError('WORKFLOW_FORMAT_UNSUPPORTED', formatProblem);
    if (options.executionId !== undefined && !isValidId(options.executionId)) {
      throw codedError(
        'INVALID_EXECUTION_ID',
        'Invalid executionId: only letters, digits, dots, underscores and hyphens are allowed'
      );
    }
    const executionId = options.executionId || `wf-exec-${uuidv4()}`;
    const workflowId = workflow.id || 'unknown';
    const startedBy = options.user?.id || 'anonymous';
    const ownerId = startedBy === 'anonymous' ? null : startedBy;

    // The new engine never reads a definition from the start data: the copy a
    // legacy caller puts there is dropped, and so are chat refs a caller
    // claims (the chat an execution belongs to is the server's to say).
    const {
      // Agent metadata names the owner account cleanup looks for: the server
      // sets it, never a caller.
      _agent: _claimedAgent,
      _workflowDefinition: _ignoredDefinition,
      _chatId: _claimedChat,
      _appId: _claimedApp,
      _chat: _claimedChatContext,
      ...given
    } = initialData || {};
    // Files from a storage, a project or iFinder are read now, with the rights
    // of the person who starts the run, and kept: a resumed run reads them again
    // from its start data, never from their source.
    const sourced = await resolveInputSources(workflow, given, options.user, {
      signal: options.signal
    });
    const data = await keepInputOriginals({
      workflow,
      data: sourced,
      executionId,
      chatId: options.chat?.chatId || null,
      store: this._artifactStore()
    });
    // What the run reads of the chat it started from: read by the caller with
    // the rights of the person who starts it, and kept for a resumed run.
    if (options.chatContext && typeof options.chatContext === 'object') {
      data._chat = chatRootOf({ _chat: options.chatContext });
    }
    if (typeof options.chat?.chatId === 'string' && options.chat.chatId) {
      data._chatId = options.chat.chatId;
      if (typeof options.chat.appId === 'string' && options.chat.appId) {
        data._appId = options.chat.appId;
      }
    }
    const startedAt = new Date().toISOString();
    const requestId = getContext()?.requestId;

    // The definition first: an execution never exists without the one it runs on.
    // A planned run (`options.planned`) writes its own plan: its definition is
    // not locked and changes by revisions (`DefinitionStore.amend`) between steps.
    const define = () =>
      this.definitions.create(executionId, workflow, {
        ownerId,
        locked: options.planned !== true,
        ...(options.planned === true && options.plan ? { plan: options.plan } : {})
      });
    let record;
    try {
      record = await define();
    } catch (error) {
      // An id the server chose (a webhook call): an earlier start of this run
      // stopped before it had a state. It never ran, so this start takes over.
      if (error?.code !== 'CONFLICT' || !options.executionId) throw error;
      if (await this.stateManager.get(executionId)) throw error;
      await this.definitions.remove(executionId);
      record = await define();
    }
    const steps = initialStepsOf(record.definition);
    const asJob = !unattendedStart && runsAsJob(options.user) && Boolean(await this.jobs());

    await this.stateManager.create({
      executionId,
      workflowId,
      data: {
        ...data,
        _workflow: {
          // The page heading: the name as the workflow had it at the start.
          name: workflow.name ?? null,
          startedBy,
          startedAt,
          actor: actorSnapshot(options.user),
          // Kept for a run that goes on after a pause or a restart.
          ...(unattendedStart ? { triggeredBy: unattendedStart } : {}),
          ...(unattendedStart && options.withoutAsking === true ? { withoutAsking: true } : {}),
          // For the metrics of every segment, in whichever process it runs.
          origin: startedByOf({ ...options, triggeredBy: unattendedStart }),
          ...(options.test === true ? { test: true } : {}),
          // What an admin finds the log lines of this start by.
          ...(requestId ? { requestId } : {})
        }
      },
      currentNodes: []
    });
    await this.stepStates.create(executionId, steps, { ownerId });
    let state = await this.stateManager.update(executionId, {
      engine: ENGINE_V2,
      schemaVersion: SCHEMA_VERSION_V2,
      status: WorkflowStatus.RUNNING,
      startedAt,
      definitionHash: record.definitionHash,
      definitionRevision: record.revision,
      steps,
      results: null,
      ...(workflowUsesSkills(workflow) ? { keepsFiles: true } : {}),
      // Restarts and takeovers go through the run executor (`jobHost.js`).
      job: asJob
    });
    await this.stateManager.checkpoint(executionId, 'workflow_start');

    await this._startControllerRun(executionId, workflowId, record, data, options);

    logger.info('Workflow execution started on the new engine', {
      component: COMPONENT,
      executionId,
      workflowId,
      job: asJob
    });
    recordWorkflowStart(originOf(state));
    this._emit('workflow.start', {
      executionId,
      workflowId,
      startNodes: [],
      definitionHash: record.definitionHash
    });

    if (asJob) {
      state = await this._submitJob(executionId, options.user, state, {
        agentId: runAgentIdOf({ appId: data._appId })
      });
    } else {
      this._actFor(executionId, options.user);
      void this._schedule(executionId);
    }
    return state;
  }

  /**
   * Admit the execution as a job; the executor claims it at once. A job that
   * cannot be admitted (over the user's quota) fails the execution with the
   * refusal's code; any other failure runs it in this process instead.
   * @private
   */
  async _submitJob(executionId, user, state, { agentId = null } = {}) {
    const executor = await this.jobs();
    try {
      await executor.submit({
        runId: executionId,
        kind: WORKFLOW_JOB_KIND,
        origin: 'person',
        recipe: { source: WORKFLOW_SOURCE, executionId },
        principalRef: personPrincipalRefOf(user),
        principal: user,
        agentId,
        pool: 'interactive',
        resumable: true
      });
      return state;
    } catch (error) {
      if (error?.code === 'RUN_QUEUE_FULL') {
        await this._fail(
          this._contextOf(executionId),
          await this.stateManager.get(executionId),
          null,
          error
        );
        return this.stateManager.get(executionId);
      }
      logger.warn('A workflow execution could not be admitted as a job; it runs in process', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
      await this.stateManager.update(executionId, { job: false });
      // The run goes on in this process, still for the person who started it
      this._actFor(executionId, user);
      void this._schedule(executionId);
      return this.stateManager.get(executionId);
    }
  }

  /**
   * A promise that settles when the loop of an execution in this process
   * stops (it ended, paused or failed). Resolved at once when none runs.
   *
   * @param {string} executionId
   * @returns {Promise<void>}
   */
  settled(executionId) {
    return this.loops.get(executionId) || Promise.resolve();
  }

  /**
   * Run an execution as the holder of its job (`jobHost.js`). Opens the step
   * state of the holder's epoch (a copy of the one before), takes over the
   * run on the ledger, and runs the loop. Steps found `running` are recovered
   * first ({@link recoverSteps}): one that may have changed something ends the
   * run as "needs attention".
   *
   * @param {string} executionId
   * @param {Object} params
   * @param {number} params.epoch - The epoch of the job this process holds.
   * @param {Object|null} [params.hold] - The hold (`fencing.js`); null in tests without one.
   * @param {AbortSignal} [params.signal] - Aborts the run (a stop, a shutdown, a lost hold).
   * @param {{attempt: number, reason: string}|null} [params.resume] - A pickup or a takeover.
   * @returns {Promise<Object>} The job outcome.
   */
  async runJob(executionId, { epoch, hold = null, signal, resume = null, principal = null } = {}) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) return { state: 'cancelled', code: 'EXECUTION_GONE' };
    if (TERMINAL.has(state.status) || state.status === WorkflowStatus.PAUSED) {
      return outcomeOfState(state);
    }
    const ctx = this._contextOf(executionId, { epoch, hold, signal, job: true, principal });
    let finish;
    const loop = new Promise(resolve => (finish = resolve));
    // `settled()` waits for the loop; a holder that was taken over in this
    // process keeps its own entry until it returns.
    const tracked = !this.loops.has(executionId);
    if (tracked) this.loops.set(executionId, loop);
    try {
      this.definitions.forget(executionId);
      const opened = await this.stepStates.open(executionId, epoch, {
        fallback: state.steps || {},
        ownerId: ownerOf(state)
      });
      ctx.steps = opened.steps;
      return await this._segment(ctx, state, { resumed: Boolean(resume) }, async () => {
        try {
          await this._takeOverLedgerRun(executionId, resume);
          const recovered = await this._recover(ctx, state);
          if (recovered) return recovered;
          return await this._drive(ctx);
        } catch (error) {
          return await this._jobError(ctx, error);
        }
      });
    } catch (error) {
      return await this._jobError(ctx, error);
    } finally {
      if (tracked) this.loops.delete(executionId);
      finish();
    }
  }

  /**
   * The job of an execution ended without its host having ended the
   * execution (the executor settled it: the process stopped and the run could
   * not be continued, the principal could not be rebuilt, a stop while it
   * waited). The execution ends with the job's code.
   *
   * @param {string} executionId
   * @param {{state: string, code?: string, message?: string}} end
   * @returns {Promise<void>}
   */
  async jobEnded(executionId, { state: jobState, code, message } = {}) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state) || TERMINAL.has(state.status)) return;
    const ctx = this._contextOf(executionId);
    if (jobState === 'done') return;
    const userStop = jobState === 'cancelled' && code === 'CANCELLED';
    // A step that may change something and was running when the job ended
    // has an unknown outcome: the owner decides, nothing repeats it.
    if (!userStop && (await this._endWithUnknownSteps(executionId, state))) return;
    if (jobState === 'cancelled') {
      await this.cancel(executionId, userStop ? 'user_cancelled' : 'system');
      return;
    }
    await this._fail(
      ctx,
      state,
      null,
      codedError(code || 'WORKFLOW_FAILED', message || 'The run ended')
    );
  }

  /**
   * Continue an execution that waits at a step, with the answer to the step.
   * Inside a For each the step is a body step of one item: that item goes on,
   * and the For each runs again for the items that did not finish (an item
   * whose question is still open keeps waiting).
   *
   * @param {string} executionId
   * @param {Object} params
   * @param {string} params.stepId - The step that waits.
   * @param {string} [params.loopId] - The For each the step is in.
   * @param {number} [params.index] - The item, from 0.
   * @param {unknown} [params.answer] - Becomes the step's output (`{ answer }`).
   * @returns {Promise<Object>} The state after the step was answered.
   */
  async resume(executionId, { stepId, loopId, index = null, answer = null } = {}) {
    // A step at the top level, or one inside a For each.
    const inLoop = typeof loopId === 'string' && loopId !== '';
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) {
      throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    }
    const notWaiting = () =>
      codedError('INVALID_STATE_FOR_RESUME', `Step "${stepId}" does not wait for an answer`);
    if (state.status !== WorkflowStatus.PAUSED) throw notWaiting();
    const completedAt = new Date().toISOString();
    // The answered question, for the ledger's `run/resumed`.
    let answeredId = null;
    // Nobody holds a waiting execution: the answer goes into the highest epoch,
    // from which the next holder copies.
    const written = await this.stepStates.changeLatest(
      executionId,
      steps => {
        if (!inLoop) {
          if (steps[stepId]?.status !== STEP_STATUS.WAITING) throw notWaiting();
          answeredId = steps[stepId].wait?.interactionId ?? null;
          return {
            ...steps,
            [stepId]: answeredEntry(steps[stepId], answer, answeredId, completedAt)
          };
        }
        const loop = steps[loopId];
        const key = String(index);
        const item = loop?.items?.[key];
        if (
          loop?.status !== STEP_STATUS.WAITING ||
          item?.steps?.[stepId]?.status !== STEP_STATUS.WAITING
        ) {
          throw notWaiting();
        }
        answeredId = item.steps[stepId].wait?.interactionId ?? null;
        // The For each runs again: finished items stay, this one goes on.
        return {
          ...steps,
          [loopId]: {
            ...loop,
            status: STEP_STATUS.PENDING,
            items: {
              ...loop.items,
              [key]: {
                ...item,
                status: ITEM_STATUS.RUNNING,
                steps: {
                  ...item.steps,
                  [stepId]: answeredEntry(item.steps[stepId], answer, answeredId, completedAt)
                }
              }
            }
          }
        };
      },
      { fallback: state.steps || {}, ownerId: ownerOf(state) }
    );
    // An answered approval runs its step again; only an answer completes one.
    const done =
      inLoop || written.steps?.[stepId]?.status !== STEP_STATUS.COMPLETED ? null : stepId;
    const waitedSeconds = Number.isFinite(state.pausedAt)
      ? Math.max(0, (Date.now() - state.pausedAt) / 1000)
      : null;
    const waits =
      waitedSeconds === null
        ? state.waits
        : [...(state.waits || []), Math.round(waitedSeconds)].slice(-MAX_RUN_WAITS);
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.RUNNING,
      pausedAt: null,
      ...(waits ? { waits } : {}),
      steps: written.steps,
      completedNodes: done
        ? [...new Set([...(state.completedNodes || []), done])]
        : state.completedNodes || [],
      currentNodes: []
    });
    await this.stateManager.checkpoint(executionId, 'workflow_resumed');
    // Stored with the pause, so a restart in between does not lose it.
    if (waitedSeconds !== null) recordHitlWait(waitedSeconds);
    this.registry().updateStatus(executionId, WorkflowStatus.RUNNING, {
      currentNode: null,
      ...(waits ? { waits } : {})
    });
    await this._reopenLedgerRun(executionId, answeredId ? { interactionId: answeredId } : {});
    this._emit('workflow.resumed', { executionId, workflowId: state.workflowId, stepId });
    await this._continue(executionId, state);
    return this.stateManager.get(executionId);
  }

  /**
   * Bring an execution of this engine back after a restart of the server,
   * when it runs in process (an execution that runs as a job is picked up by
   * the run executor and is left alone here). A read-only step that was
   * running starts again; one that may have changed something ends the run as
   * "needs attention". A waiting execution keeps waiting.
   *
   * @param {Object|null} _definition - Unused: the new engine reads its own copy.
   * @param {string} executionId
   * @returns {Promise<Object|null>} The state, or null when there is none.
   */
  async resumeFromCheckpoint(_definition, executionId) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) return null;
    if (TERMINAL.has(state.status) || state.status === WorkflowStatus.PAUSED) return state;
    if (state.job === true) return state;
    if (this.loops.has(executionId)) return state;
    this.definitions.forget(executionId);
    const latest = await this.stepStates.latest(executionId);
    const ctx = this._contextOf(executionId, { epoch: latest?.epoch ?? 0 });
    ctx.steps = latest?.record.steps ?? structuredClone(state.steps || {});
    await this._reopenLedgerRun(executionId, null);
    const recovered = await this._recover(ctx, state);
    if (recovered) return this.stateManager.get(executionId);
    await this.stateManager.checkpoint(executionId, 'workflow_recovered');
    if (await this._restorePrincipal(executionId, state)) void this._schedule(executionId);
    return this.stateManager.get(executionId);
  }

  /**
   * Start an execution that failed or was cancelled again, from the step that
   * did not finish. Finished steps keep their output. A run a person stopped
   * is not started again, and neither is one with a step whose outcome is
   * unknown: its owner chooses "Run again" or "Leave as is" for that step.
   * The restart runs in this process.
   *
   * @param {string} executionId
   * @param {Object} [options]
   * @param {Object} [options.user] - Who asks; the run acts for them only if they started it.
   * @returns {Promise<Object>} The state after the restart.
   */
  async resumeFromTerminated(executionId, { user = null } = {}) {
    const state = await this.stateManager.get(executionId);
    if (!state) throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    if (!RESTARTABLE.has(state.status)) {
      throw codedError(
        'INVALID_STATE_FOR_RESUME',
        `Cannot resume execution with status '${state.status}'. Only cancelled or failed executions can be resumed.`
      );
    }
    if (isTestRun(state)) {
      throw codedError(
        'INVALID_STATE_FOR_RESUME',
        'A test run is not started again. Start a new test from the workflow editor.'
      );
    }
    if (USER_STOPS.has(state.cancelReason)) {
      throw codedError(
        'USER_CANCELLED',
        'Cannot resume a workflow that was cancelled by the user.'
      );
    }
    // The fenced step state decides, not the mirror in the execution state,
    // which a stalled holder may still have written to.
    const latest = await this.stepStates.latest(executionId);
    if (hasUnknownStep(latest?.record.steps ?? state.steps)) {
      throw codedError('INVALID_STATE_FOR_RESUME', UNKNOWN_STEP_RESTART_MESSAGE);
    }
    // The definition must still be there: a run never continues on another one.
    await this.definitions.get(executionId);
    // A run that ended while a step that may change something was running (the
    // orphan sweep, a job that could not be picked up) needs its owner first.
    if (await this._endWithUnknownSteps(executionId, state, { reopen: true })) {
      throw codedError('INVALID_STATE_FOR_RESUME', UNKNOWN_STEP_RESTART_MESSAGE);
    }
    let restartable = false;
    const written = await this.stepStates.changeLatest(
      executionId,
      steps => {
        const out = {};
        for (const [id, entry] of Object.entries(steps)) {
          if (entry?.status === STEP_STATUS.COMPLETED || entry?.status === STEP_STATUS.SKIPPED) {
            out[id] = entry;
          } else if (entry?.items) {
            // A For each keeps its finished items: they are never run again.
            out[id] = restartLoopEntry(entry);
            restartable = true;
          } else {
            out[id] = {
              status: STEP_STATUS.PENDING,
              ...(entry?.attempt ? { attempt: entry.attempt } : {})
            };
            restartable = true;
          }
        }
        return out;
      },
      { fallback: state.steps || {}, ownerId: ownerOf(state) }
    );
    if (!restartable) {
      throw codedError('NO_RESUME_POINT', 'This execution has no step to start again from');
    }
    this._actFor(executionId, user, state);
    await this._restartInProcess(executionId, state, written.steps, 'workflow_restarted');
    return this.stateManager.get(executionId);
  }

  /**
   * "Run again" for a step whose outcome is unknown: the owner chose to run
   * it once more. The step runs under a new call id, and the execution goes
   * on from there, in this process. The choice is recorded on the run's
   * summary once; a second choice is refused.
   *
   * @param {string} executionId
   * @param {Object} params
   * @param {string} params.callId - The call id of the step's attempt that is unknown.
   * @param {Object} [params.user] - Who asks; the run acts for them only if they started it.
   * @returns {Promise<{runId: string, stepId: string, callId: string}>}
   * @throws {Error} `RUN_AGAIN_NOT_AVAILABLE` when nothing waits for this choice
   */
  async runAgain(executionId, { callId, user = null } = {}) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) {
      throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    }
    const need = (state.attention?.needs || []).find(item => String(item.callId) === callId);
    const stepId = need?.action;
    // The fenced step state decides, not the mirror (see resumeFromTerminated).
    const latest = await this.stepStates.latest(executionId);
    const steps = latest?.record.steps ?? state.steps;
    if (!need || steps?.[stepId]?.status !== STEP_STATUS.UNKNOWN) {
      throw codedError(
        'RUN_AGAIN_NOT_AVAILABLE',
        'This run has no step whose outcome is unknown under this id'
      );
    }
    await this.definitions.get(executionId);
    const summaries = await this.summaries();
    const decided = await summaries.changeAttention(executionId, attention =>
      !attention || attention.resolution
        ? undefined
        : {
            ...attention,
            resolution: 'rerun',
            resolvedAt: new Date().toISOString(),
            rerunRunId: executionId
          }
    );
    if (!decided?.changed) {
      throw codedError('RUN_AGAIN_NOT_AVAILABLE', 'What to do about this run was decided already');
    }
    // In a For each, the body step of one item runs again; finished items stay.
    const loopEntry = steps?.[stepId]?.items ? rerunLoopEntry(steps[stepId], callId) : null;
    const attempt = loopEntry ? null : steps?.[stepId]?.attempt || 1;
    // The same change once more: the other system sees the first call's key,
    // so one that knows such keys does not carry it out twice.
    const keyCallId = steps?.[stepId]?.keyCallId || callId;
    const written = await this.stepStates.changeLatest(
      executionId,
      steps => ({
        ...steps,
        [stepId]: loopEntry ?? { status: STEP_STATUS.PENDING, attempt, keyCallId }
      }),
      { fallback: state.steps || {}, ownerId: ownerOf(state) }
    );
    const nextCallId = loopEntry ? nextItemCallId(callId) : stepCallIdOf(stepId, attempt + 1);
    this._actFor(executionId, user, state);
    await this._restartInProcess(executionId, state, written.steps, 'workflow_run_again', {
      rerun: {
        callId: nextCallId,
        toolId: need.toolId,
        of: { runId: executionId, callId }
      }
    });
    logger.info('A step whose outcome was unknown runs again', {
      component: COMPONENT,
      executionId,
      stepId
    });
    return { runId: executionId, stepId, callId: nextCallId };
  }

  /**
   * Run an execution that ended again in this process, with the steps given.
   * @private
   */
  async _restartInProcess(executionId, state, steps, checkpoint, { rerun = null } = {}) {
    await this.stateManager.update(executionId, {
      status: WorkflowStatus.RUNNING,
      steps,
      completedAt: null,
      cancelReason: null,
      attention: null,
      failedNodes: [],
      currentNodes: [],
      errors: [],
      // The person who starts it again gives it its whole time again.
      activeMs: 0,
      // A restart runs here; the job of the execution ended.
      job: false
    });
    await this.stateManager.checkpoint(executionId, checkpoint);
    // The run ended on the ledger, and a ledger run ends once: the restart
    // takes the run over in this process; its frames go to the execution's
    // listeners.
    await this._reopenLedgerRun(executionId, null);
    if (rerun) this._ledgerAppend(executionId, RUN_LOG_EVENTS.RUN_RERUN, rerun);
    this.registry().updateStatus(executionId, WorkflowStatus.RUNNING, { currentNode: null });
    this._emit('workflow.resumed', {
      executionId,
      workflowId: state.workflowId,
      completedNodes: state.completedNodes || [],
      currentNodes: []
    });
    void this._schedule(executionId);
  }

  /**
   * Cancel an execution. One that has ended stays as it is. A step that runs
   * finishes, and its output is not kept. The job of an execution that runs
   * as one is stopped too.
   *
   * @param {string} executionId
   * @param {string} [reason]
   * @returns {Promise<Object>} The state after the cancel.
   */
  async cancel(executionId, reason = 'user_cancelled') {
    try {
      return await this._cancelHere(executionId, reason);
    } finally {
      // A step save or an end this process started before the cancel may
      // still be on its way to storage. A caller that removes the state
      // next (a user deletion) must not have it written back afterwards:
      // every later write sees the end in memory and stops before it starts.
      await this._writesSettled(executionId);
    }
  }

  /** @private */
  async _cancelHere(executionId, reason, message = null) {
    const state = await this.stateManager.get(executionId);
    if (!state) throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    if (TERMINAL.has(state.status)) return state;
    // Checked with no await before the write: an execution that ended
    // meanwhile keeps its end.
    if (!this._openInMemory(executionId)) return this.stateManager.get(executionId);

    const completedAt = new Date().toISOString();
    const stored = await this._commitEnd(
      executionId,
      {
        status: WorkflowStatus.CANCELLED,
        cancelReason: String(reason),
        completedAt,
        currentNodes: []
      },
      'workflow_cancelled'
    );
    if (!stored) return this.stateManager.get(executionId);
    for (const stop of this.pauses.get(executionId) ?? []) stop.abort();
    this._release(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.CANCELLED, {
      currentNode: null,
      usage: this._usageTotal(executionId)
    });
    this._emit('workflow.cancelled', { executionId, reason, ...(message ? { message } : {}) });
    await this._cancelOpenQuestions(executionId, 'run_cancelled');
    if (state.job === true) await this._cancelJob(executionId);
    return this.stateManager.get(executionId);
  }

  /**
   * Cancel the questions a run still has open, so none stays in its owner's
   * activity once the run can no longer use the answer. A failure is logged
   * and changes nothing else. Never throws.
   * @private
   */
  async _cancelOpenQuestions(executionId, reason) {
    try {
      const interactions = await this.interactions();
      if (!interactions?.listPending) return;
      // The whole list, not the run's mirror: a question may have been
      // raised on another worker.
      const pending = await interactions.listPending();
      for (const interaction of pending) {
        if (interaction.runId !== executionId) continue;
        await interactions.cancel(interaction.id, reason);
      }
    } catch (error) {
      logger.warn('The open questions of an ended workflow execution could not be cancelled', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
    }
  }

  /** Stop the job of an execution, wherever it is held. Never throws. @private */
  async _cancelJob(executionId) {
    try {
      const executor = await this.jobs();
      await executor?.cancel(executionId, { by: 'owner', code: 'CANCELLED' });
    } catch (error) {
      logger.warn('The job of a cancelled workflow execution could not be stopped', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
    }
  }

  /**
   * Cancel an execution wherever it runs. The job of an execution another
   * process holds is asked to stop, and that process, which owns the run,
   * writes its end (`_aborted`): this one writes nothing, so two processes
   * never end the same run. Every other execution is cancelled here.
   *
   * @param {string} executionId
   * @param {string} [reason]
   * @returns {Promise<Object>} The state; `cancelRelayed: true` when the
   *   process that holds the job ends it.
   */
  async cancelAnywhere(executionId, reason = 'user_cancelled') {
    const state = await this.stateManager.get(executionId);
    if (!state) throw codedError('EXECUTION_NOT_FOUND', `Execution not found: ${executionId}`);
    if (state.job === true && !TERMINAL.has(state.status)) {
      const relayed = await this._stopHolderElsewhere(executionId);
      if (relayed) {
        logger.info('Asked the process that holds a workflow execution to stop it', {
          component: COMPONENT,
          executionId,
          reason
        });
        return { ...state, cancelRelayed: true };
      }
    }
    return this.cancel(executionId, reason);
  }

  /**
   * Ask the process that holds the job of an execution to stop it, when that
   * is another process. False when this process holds it, nobody does (a job
   * that is queued or waits is settled by the cancel here), or the job cannot
   * be read or stopped: the caller then cancels here. Never throws.
   * @private
   */
  async _stopHolderElsewhere(executionId) {
    if (this.loops.has(executionId)) return false;
    try {
      const executor = await this.jobs();
      if (!executor?.store?.read || typeof executor.cancel !== 'function') return false;
      const job = await executor.store.read(executionId);
      if (!job || job.state !== 'running') return false;
      const outcome = await executor.cancel(executionId, { by: 'owner', code: 'CANCELLED' });
      return outcome?.stopRequested === true;
    } catch (error) {
      logger.warn('The stop of a workflow execution held elsewhere could not be requested', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
      return false;
    }
  }

  /**
   * Whether another process still holds the job of an execution, so writes
   * of its loop may still land. False for one this process runs, and for a
   * job that is queued, waiting for a person or ended. True when the job
   * cannot be read: a caller about to remove the state waits or defers.
   *
   * @param {string} executionId
   * @returns {Promise<boolean>}
   */
  async runningElsewhere(executionId) {
    if (this.loops.has(executionId)) return false;
    let executor;
    try {
      executor = await this.jobs();
    } catch {
      return false;
    }
    if (!executor?.store?.read) return false;
    try {
      const job = await executor.store.read(executionId);
      return Boolean(job) && job.state === 'running';
    } catch {
      return true;
    }
  }

  /**
   * Wait until no other process holds the job of an execution any more. Its
   * holder stops at a requested stop, and a stop waits for the writes the
   * loop started (see {@link WorkflowEngineV2#cancel}) before the job ends.
   *
   * @param {string} executionId
   * @param {Object} [options]
   * @param {number} [options.timeoutMs=30000]
   * @param {number} [options.pollMs=200]
   * @returns {Promise<boolean>} false when it still ran at the deadline.
   */
  async waitUntilStoppedElsewhere(executionId, { timeoutMs = 30_000, pollMs = 200 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (!(await this.runningElsewhere(executionId))) return true;
      if (Date.now() >= deadline) return false;
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  }

  /**
   * The executions this process holds in memory, as short summaries.
   *
   * @returns {Promise<Object[]>}
   */
  async listActiveExecutions() {
    return this.stateManager.getActiveSummaries();
  }

  /**
   * @param {string} executionId
   * @returns {Promise<Object|null>}
   */
  async getState(executionId) {
    return this.stateManager.get(executionId);
  }

  /**
   * The state of the steps as the newest holder keeps it, or the state's own
   * copy when no step state is stored.
   *
   * @param {string} executionId
   * @returns {Promise<Object<string, Object>|null>}
   */
  async stepsOf(executionId) {
    try {
      const latest = await this.stepStates.latest(executionId);
      if (latest) return latest.record.steps;
    } catch (error) {
      logger.debug('The step state of an execution could not be read', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
    return (await this.stateManager.get(executionId))?.steps ?? null;
  }

  /**
   * Delete the stored state of an execution that has ended, with the
   * definition it ran on and the state of its steps.
   *
   * @param {string} executionId
   * @returns {Promise<void>}
   */
  async deleteExecution(executionId) {
    const state = await this.stateManager.get(executionId);
    if (this.loops.has(executionId) || (state && !TERMINAL.has(state.status))) {
      throw codedError(
        'EXECUTION_ACTIVE',
        `Cannot delete execution ${executionId} while it is active. Cancel it first.`
      );
    }
    await this.stateManager.cleanup(executionId, false);
    await this._assertRemoved(executionId);
    await this.definitions.remove(executionId);
    await this.stepStates.removeAll(executionId);
  }

  /**
   * Go on with an execution that was answered: its job is woken (a claim in
   * any process), or its loop runs here.
   * @private
   */
  async _continue(executionId, state) {
    if (state.job === true) {
      const executor = await this.jobs();
      if (executor) {
        await executor.wake(executionId);
        return;
      }
    }
    if (await this._restorePrincipal(executionId, state)) void this._schedule(executionId);
  }

  /**
   * The cleanup logs a storage error and goes on, so a delete reads the state
   * back: a document still stored is an error, never a deleted run. One that
   * was already gone counts as deleted.
   * @private
   */
  async _assertRemoved(executionId) {
    const repository = this.stateManager.repository;
    if (!repository?.read) return;
    if (await repository.read(executionId, { strict: true })) {
      throw codedError('STORAGE_ERROR', `The state of execution ${executionId} is still stored`);
    }
  }

  /**
   * Run the loop of an execution in this process, after the caller's turn. A
   * second call while it runs joins it.
   * @private
   */
  _schedule(executionId) {
    if (this.loops.has(executionId)) return this.loops.get(executionId);
    const loop = new Promise(resolve => {
      this.defer(() =>
        this._runInProcess(executionId)
          .catch(error => {
            logger.error('Workflow execution on the new engine stopped unexpectedly', {
              component: COMPONENT,
              executionId,
              error
            });
          })
          .finally(() => {
            this.loops.delete(executionId);
            resolve();
          })
      );
    });
    this.loops.set(executionId, loop);
    return loop;
  }

  /** The loop of an execution without a job, on the highest step state. @private */
  async _runInProcess(executionId) {
    const state = await this.stateManager.get(executionId);
    if (!state || !isV2State(state)) return;
    const latest = await this.stepStates.latest(executionId);
    const ctx = this._contextOf(executionId, { epoch: latest?.epoch ?? 0 });
    ctx.steps = latest?.record.steps ?? structuredClone(state.steps || {});
    await this._segment(ctx, state, {}, () => this._drive(ctx));
  }

  /**
   * Run one segment of an execution: what the loop does without a pause,
   * inside its `workflow.run` span. A segment ends as the run's end that was
   * stored while it ran, as `paused`, or as `interrupted` when the run goes on
   * elsewhere (a shutdown, a takeover) or its end could not be stored yet.
   * @private
   * @param {Object} ctx
   * @param {Object} state - The execution state the segment starts from.
   * @param {{resumed?: boolean}} options - The run ran before, as far as the caller knows.
   * @param {() => Promise<Object>} run - Returns the job outcome.
   * @returns {Promise<Object>} The job outcome.
   */
  async _segment(ctx, state, { resumed = false }, run) {
    const { executionId } = ctx;
    const previous = state.traceparent ?? null;
    const span = startWorkflowRunSpan({
      executionId,
      workflowId: state.workflowId,
      userId: ownerOf(state),
      startedBy: originOf(state),
      resumed:
        resumed ||
        previous !== null ||
        Object.values(ctx.steps || {}).some(entry => entry?.status !== STEP_STATUS.PENDING),
      previous
    });
    // Stored with the steps, so the next segment links to this one wherever it runs.
    ctx.traceparent = workflowTraceparent(span);
    const segment = { end: null, code: null };
    this.segments.set(executionId, segment);
    const usage = structuredClone(state.usage || {});
    this.usage.set(executionId, usage);
    let paused = false;
    let clock = null;
    try {
      clock = await this._startClock(ctx, state);
      const outcome = await span.run(run);
      paused = Boolean(outcome?.wait);
      return outcome;
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      if (this.segments.get(executionId) === segment) this.segments.delete(executionId);
      if (this.usage.get(executionId) === usage) this.usage.delete(executionId);
      clock?.stop();
      if (clock && this.clocks.get(executionId) === clock) this.clocks.delete(executionId);
      const end = segment.end ?? (paused ? WorkflowStatus.PAUSED : 'interrupted');
      if (end === WorkflowStatus.FAILED) span.fail({ code: segment.code || 'WORKFLOW_FAILED' });
      endWorkflowRunSpan(span, end, executionId);
      span.end();
    }
  }

  /**
   * Start the clock of a segment: the run stops with {@link TIME_LIMIT_CODE}
   * once it worked as long as its workflow allows. The time it waited for a
   * person is in no segment, so it does not count.
   * @private
   */
  async _startClock(ctx, state) {
    // A definition that is missing ends the run in the loop, which says so.
    const record = await this.definitions.get(ctx.executionId).catch(() => null);
    const clock = startWorkClock({
      limitMs: record?.definition?.config?.maxExecutionTime,
      spentMs: state.activeMs || 0
    });
    this.clocks.set(ctx.executionId, clock);
    if (clock.signal) {
      ctx.signal = ctx.signal ? AbortSignal.any([ctx.signal, clock.signal]) : clock.signal;
    }
    return clock;
  }

  /**
   * Count the end of an execution, once it is stored: with the segment that
   * runs here, or alone when none does (a run cancelled while it waited, a job
   * that was refused).
   * @private
   */
  _countEnd(executionId, updates, state) {
    const segment = this.segments.get(executionId);
    if (!segment) {
      recordWorkflowExecution(updates.status, undefined, { startedBy: originOf(state) });
      return;
    }
    segment.end = updates.status;
    segment.code = updates.attention?.code ?? updates.errors?.at(-1)?.code ?? null;
  }

  /** The outcome of a job whose loop threw. @private */
  async _jobError(ctx, error) {
    if (error instanceof HoldLost) return { state: 'cancelled', code: 'LEASE_LOST' };
    // An error outside a step (a storage that cannot be read): the run
    // fails where its owner sees it and can run it again, rather than stay
    // `running` behind a job that crashed.
    return this._failJob(ctx, error);
  }

  /**
   * An execution nobody holds (its job ended, or it ended in process) that
   * has a step found `running` which may change something: the step becomes
   * `unknown` and the run ends as "needs attention". Read-only running steps
   * become pending on the way. Decided on the fenced step state.
   * @private
   * @param {string} executionId
   * @param {Object} state - The execution state.
   * @param {{reopen?: boolean}} [options] - Reopen the ledger run first (it had ended).
   * @returns {Promise<boolean>} Whether the run now needs attention.
   */
  async _endWithUnknownSteps(executionId, state, { reopen = false } = {}) {
    const latest = await this.stepStates.latest(executionId);
    const current = latest?.record.steps ?? state.steps ?? {};
    if (!Object.values(current).some(entry => entry?.status === STEP_STATUS.RUNNING)) return false;
    let record;
    try {
      record = await this.definitions.get(executionId, { cache: false });
    } catch (error) {
      if (error.code === 'WORKFLOW_DEFINITION_MISSING') return false;
      throw error;
    }
    const repeatable = await this._repeatable(record, current);
    if (recoverSteps(record.definition, current, repeatable).unknown.length === 0) return false;
    let unknown = [];
    let cutOff = [];
    const written = await this.stepStates.changeLatest(
      executionId,
      steps => {
        const recovered = recoverSteps(record.definition, steps, repeatable);
        unknown = recovered.unknown;
        cutOff = recovered.cutOff;
        return recovered.steps;
      },
      { fallback: state.steps || {}, ownerId: ownerOf(state) }
    );
    if (unknown.length === 0) return false;
    await this.stateManager.update(executionId, { steps: written.steps, currentNodes: [] });
    if (reopen) await this._reopenLedgerRun(executionId, null);
    const ctx = this._contextOf(executionId, { epoch: latest?.epoch ?? 0 });
    ctx.steps = written.steps;
    this._auditUnknown(ctx, state, unknown, cutOff);
    await this._needsAttention(ctx, await this.stateManager.get(executionId), unknown);
    return true;
  }

  /** The context of one loop. @private */
  _contextOf(
    executionId,
    { epoch = 0, hold = null, signal = null, job = false, principal = null } = {}
  ) {
    return { executionId, epoch, hold, signal, job, principal, steps: null };
  }

  /**
   * Which steps of an execution may run again after its server stopped. The
   * installed actions are looked at only when an Action step was cut off.
   * @private
   * @returns {Promise<(step: Object|undefined) => boolean>}
   */
  async _repeatable(record, steps) {
    const planned = isModelWrittenRun(record);
    const cutOff = new Set();
    for (const [id, entry] of Object.entries(steps || {})) {
      if (entry?.status !== STEP_STATUS.RUNNING) continue;
      cutOff.add(id);
      for (const item of Object.values(entry.items || {})) {
        for (const [bodyId, bodyEntry] of Object.entries(item?.steps || {})) {
          if (bodyEntry?.status === STEP_STATUS.RUNNING) cutOff.add(bodyId);
        }
      }
    }
    const actions = (record.definition?.steps || []).some(
      step => step.kind === 'action' && cutOff.has(step.id)
    );
    let readActions = null;
    if (actions) {
      try {
        readActions = await this.readActions();
      } catch (error) {
        // Not known to only read: its owner decides.
        logger.warn('The installed actions could not be read for a recovery', {
          component: COMPONENT,
          error: error.message
        });
      }
    }
    return step => isRepeatableStep(step, { planned, readActions });
  }

  /**
   * Run a step's work; when its model or source was busy, wait and try again.
   * Only for a step that changes nothing outside the run. The items of a For
   * each share the waits of a step: one item waits, the others that found the
   * system busy too go on with its outcome. Once the waits are used up, each
   * item tries once, until that step succeeds.
   * @private
   * @param {Object} ctx
   * @param {Object} step
   * @param {{planned: boolean, language: string, loop?: Object, note?: Function}} options
   * @param {() => Promise<Object>} work
   */
  async _patiently(ctx, step, { planned, language, loop = null, note = null }, work) {
    const delays = isRepeatableStep(step, { planned }) ? this.busyRetryDelaysMs : [];
    const waits = loop?.busy ?? new Map();
    const stopped = () => ctx.signal?.aborted || !this._openInMemory(ctx.executionId);
    let own = null;
    let usedUp = false;
    try {
      for (let tries = 0; ;) {
        try {
          const result = await work();
          if (waits.get(step.id) === WAITS_USED_UP) waits.delete(step.id);
          return result;
        } catch (error) {
          if (!isBusyError(error) || delays.length === 0 || stopped()) throw error;
          const held = waits.get(step.id);
          if (held === WAITS_USED_UP) throw error;
          if (held && held !== own) {
            await held.over;
            if (waits.get(step.id) === WAITS_USED_UP || stopped()) throw error;
            continue;
          }
          if (tries >= delays.length) {
            usedUp = true;
            throw error;
          }
          if (!own) {
            own = openWait();
            waits.set(step.id, own);
          }
          note?.(waitMessage(delays[tries], tries + 1, delays.length, language));
          logger.info('A workflow step waits for a busy model or service', {
            component: COMPONENT,
            executionId: ctx.executionId,
            stepKind: step.kind,
            code: error.code,
            delayMs: delays[tries]
          });
          await this._pause(ctx, delays[tries]);
          tries += 1;
          if (stopped()) throw error;
        }
      }
    } finally {
      if (own) {
        if (usedUp) waits.set(step.id, WAITS_USED_UP);
        else waits.delete(step.id);
        own.end();
      }
    }
  }

  /**
   * Wait before another try. A stop of the run ends the wait, also in a run
   * without a job, which has no signal of its own.
   * @private
   */
  async _pause(ctx, ms) {
    const { executionId } = ctx;
    const stop = new AbortController();
    const pauses = this.pauses.get(executionId) ?? new Set();
    this.pauses.set(executionId, pauses.add(stop));
    try {
      await pauseFor(ms, ctx.signal ? AbortSignal.any([ctx.signal, stop.signal]) : stop.signal);
    } finally {
      pauses.delete(stop);
      if (pauses.size === 0) this.pauses.delete(executionId);
    }
  }

  /**
   * Recover the steps found `running` when an execution is taken up. Returns
   * the outcome when the run ended as "needs attention", else null.
   * @private
   */
  async _recover(ctx, state) {
    const running = Object.values(ctx.steps || {}).some(
      entry => entry?.status === STEP_STATUS.RUNNING
    );
    if (!running) return null;
    let record;
    try {
      record = await this.definitions.get(ctx.executionId);
    } catch (error) {
      if (error.code !== 'WORKFLOW_DEFINITION_MISSING') throw error;
      await this._fail(ctx, state, null, error);
      return outcomeOfState(await this.stateManager.get(ctx.executionId));
    }
    const { steps, unknown, cutOff, repeated } = recoverSteps(
      record.definition,
      ctx.steps,
      await this._repeatable(record, ctx.steps)
    );
    await this._saveSteps(ctx, steps, { currentNodes: [] });
    // The calls a stopped server cut off have ended; each step runs again as a new one.
    for (const { step, callId, startedAt } of repeated) {
      this._ledgerResult(
        ctx.executionId,
        step,
        callId,
        startedAt,
        codedError('STEP_INTERRUPTED', 'The server stopped while the step ran; it runs again')
      );
    }
    if (unknown.length === 0) return null;
    this._auditUnknown(ctx, state, unknown, cutOff);
    await this._needsAttention(ctx, await this.stateManager.get(ctx.executionId), unknown);
    return outcomeOfState(await this.stateManager.get(ctx.executionId));
  }

  /**
   * The loop: read the stored definition, skip what is to be skipped, run the
   * next ready step, keep its outcome, until every step is settled, a step
   * waits or fails, or the execution was cancelled or stopped.
   * @private
   * @returns {Promise<Object>} The job outcome.
   */
  async _drive(ctx) {
    const { executionId } = ctx;
    try {
      for (;;) {
        if (ctx.signal?.aborted) return await this._aborted(ctx);
        const state = await this.stateManager.get(executionId);
        if (!state || !isV2State(state) || state.status !== WorkflowStatus.RUNNING) {
          return outcomeOfState(state);
        }
        // Never write an execution back that was removed meanwhile (a user
        // deletion) or ended elsewhere: the stored state decides, not the copy
        // in memory. A storage that cannot be read decides nothing: a job
        // fails (it can be run again); a loop in process tries again later.
        let open;
        try {
          open = await this._stillStoredAndOpen(executionId);
        } catch (error) {
          if (ctx.job) throw error;
          this._retryRun(executionId, error);
          return outcomeOfState(state);
        }
        this.readRetries.delete(executionId);
        if (!open) return { state: 'cancelled', code: 'EXECUTION_GONE' };

        let record;
        try {
          record = await this.definitions.get(executionId);
        } catch (error) {
          if (error.code !== 'WORKFLOW_DEFINITION_MISSING') throw error;
          await this._fail(ctx, state, null, error);
          return outcomeOfState(await this.stateManager.get(executionId));
        }

        // A planned agent's run whose owner did not approve its plan stops
        // before the plan's first step (`agents/planMode.js`). The owner's
        // choice ends it as cancelled, not failed.
        const notApproved = planApprovalStopOf(record, ctx.steps);
        if (notApproved) {
          await this._declinePlan(ctx, notApproved.code, notApproved.message);
          return outcomeOfState(await this.stateManager.get(executionId));
        }

        const skipped = skippedSteps(record.definition, ctx.steps);
        if (skipped.length > 0) {
          const steps = { ...ctx.steps };
          for (const id of skipped) steps[id] = { status: STEP_STATUS.SKIPPED };
          await this._saveSteps(ctx, steps);
          continue;
        }

        const [nextId] = readySteps(record.definition, ctx.steps);
        if (!nextId) {
          if (allSettled(record.definition, ctx.steps)) {
            await this._complete(ctx, record, state);
          } else {
            await this._fail(
              ctx,
              state,
              null,
              codedError('STEP_ORDER_BLOCKED', 'No step of this workflow can run next')
            );
          }
          return outcomeOfState(await this.stateManager.get(executionId));
        }
        const step = record.definition.steps.find(entry => entry.id === nextId);
        const outcome = await withWorkflowNodeSpan(
          {
            type: step.kind,
            // The step ids of a plan its model wrote may say what the run is about.
            ...(isModelWrittenRun(record) ? {} : { id: step.id }),
            attempt: ctx.steps?.[step.id]?.attempt ?? 0
          },
          () =>
            step.kind === 'for-each'
              ? this._runForEach(ctx, record, state, step)
              : this._runStep(ctx, record, state, step),
          status => endOfStep(status, ctx.steps?.[step.id]?.error)
        );
        if (outcome !== STEP_STATUS.COMPLETED) {
          if (ctx.signal?.aborted) return await this._aborted(ctx);
          return outcomeOfState(await this.stateManager.get(executionId));
        }
      }
    } catch (error) {
      if (error instanceof HoldLost) return { state: 'cancelled', code: 'LEASE_LOST' };
      if (error instanceof ExecutionGone) {
        this.stateManager.activeStates?.delete?.(executionId);
        this._release(executionId);
        return { state: 'cancelled', code: 'EXECUTION_GONE' };
      }
      throw error;
    }
  }

  /**
   * End a run stopped by its time limit as "needs attention" when it cut off a
   * step that may have changed something.
   * @private
   * @returns {Promise<boolean>} Whether it did.
   */
  async _cutOffUnknown(ctx, state, record, current) {
    const repeatable = await this._repeatable(record, current);
    const { steps, unknown, cutOff } = recoverSteps(record.definition, current, repeatable);
    if (unknown.length === 0) return false;
    await this._saveSteps(ctx, steps, { currentNodes: [] });
    this._auditUnknown(ctx, state, unknown, cutOff);
    await this._needsAttention(ctx, await this.stateManager.get(ctx.executionId), unknown);
    return true;
  }

  /**
   * The run's signal aborted between two steps: a shutdown puts the job back
   * (the next process continues it), a run that took too long fails, a stop
   * cancels the execution.
   * @private
   */
  async _aborted(ctx) {
    const reason = ctx.signal?.reason;
    if (reason?.code === TIME_LIMIT_CODE) {
      const late = await this.stateManager.get(ctx.executionId);
      if (late && !TERMINAL.has(late.status)) {
        const steps = ctx.steps || late.steps || {};
        const record = await this.definitions.get(ctx.executionId).catch(() => null);
        // A step that may have changed something has an unknown outcome: its
        // owner decides, as after a stop of the server.
        if (record && (await this._cutOffUnknown(ctx, late, record, steps))) {
          return outcomeOfState(await this.stateManager.get(ctx.executionId));
        }
        // It fails at the step it cut off, so a resume goes on there.
        const cutOff = record?.definition?.steps?.find(
          step => steps[step.id]?.status === STEP_STATUS.RUNNING
        );
        await this._fail(ctx, late, cutOff ?? null, reason);
      }
      return outcomeOfState(await this.stateManager.get(ctx.executionId));
    }
    if (releasesRun(reason)) return { release: true };
    if (reason?.code === 'LEASE_LOST' || reason?.code === 'JOB_GONE') {
      return { state: 'cancelled', code: reason.code };
    }
    const state = await this.stateManager.get(ctx.executionId);
    if (state && !TERMINAL.has(state.status)) {
      await this.cancel(ctx.executionId, 'user_cancelled');
    }
    return { state: 'cancelled', code: 'CANCELLED' };
  }

  /**
   * Check that this process still holds the execution's job; nothing outside
   * a job. A holder that lost it stops and writes nothing more.
   * @private
   */
  async _check(ctx, point = 'step') {
    if (!ctx.hold) return;
    try {
      await ctx.hold.check(point);
    } catch (error) {
      // A lost hold, or one that could not be read: either way nothing more
      // is written (the check fails closed).
      throw new HoldLost(error);
    }
  }

  /**
   * Write the steps: the document of this loop's epoch first (what the next
   * holder copies), then the execution state that pages and routes read.
   * @private
   */
  async _saveSteps(ctx, steps, extra = {}) {
    await this._check(ctx);
    // A step can run for long: the stored state may have been removed (a
    // user deletion) or ended elsewhere meanwhile. Writing now would bring
    // it back.
    if (!(await this._stillStoredAndOpen(ctx.executionId))) throw new ExecutionGone();
    // Checked with no await before the write starts: a cancel here ends the
    // state in memory first, then waits for the writes already started.
    if (!this._openInMemory(ctx.executionId)) throw new ExecutionGone();
    ctx.steps = steps;
    await this._track(ctx.executionId, async () => {
      await this.stepStates.write(ctx.executionId, ctx.epoch, steps);
      await this.stateManager.update(ctx.executionId, {
        ...extra,
        ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
        ...this._usageUpdate(ctx.executionId),
        steps
      });
    });
  }

  /**
   * Run a write of an execution and keep it among the writes a cancel waits
   * for. `write` starts before this returns.
   * @private
   */
  _track(executionId, write) {
    const pending = write();
    let writes = this._writing.get(executionId);
    if (!writes) {
      writes = new Set();
      this._writing.set(executionId, writes);
    }
    writes.add(pending);
    const done = () => {
      writes.delete(pending);
      if (writes.size === 0 && this._writing.get(executionId) === writes) {
        this._writing.delete(executionId);
      }
    };
    pending.then(done, done);
    return pending;
  }

  /** Wait until the writes of an execution started so far have ended. @private */
  async _writesSettled(executionId) {
    const writes = this._writing.get(executionId);
    if (writes) await Promise.allSettled([...writes]);
  }

  /**
   * Run one step and keep its outcome.
   * @private
   * @returns {Promise<string>} The step's status after it ran, or `stopped`.
   */
  async _runStep(ctx, record, state, step) {
    const { executionId } = ctx;
    const language = state.data?.language || 'en';
    const title = stepTitleOf(step, language);
    const readOnly = isReadOnlyKind(step.kind);

    const executor = this.executorFor(step.kind);
    if (!executor) {
      const error = codedError(
        'STEP_NOT_AVAILABLE',
        `The step "${title}" cannot run yet: its kind is not available in this version`
      );
      await this._fail(ctx, await this.stateManager.get(executionId), step, error);
      return STEP_STATUS.FAILED;
    }

    const startedAt = new Date().toISOString();
    // The answer of the approval the step waited for, when it asked for one.
    const approval = ctx.steps?.[step.id]?.approval ?? null;
    const entry = {
      status: STEP_STATUS.RUNNING,
      startedAt,
      ...noteOf(step, scopeOf(record.definition, state, ctx.steps))
    };
    let callId = null;
    const keyCallId = ctx.steps?.[step.id]?.keyCallId ?? null;
    if (!readOnly) {
      const attempt = (ctx.steps?.[step.id]?.attempt || 0) + 1;
      callId = stepCallIdOf(step.id, attempt);
      Object.assign(entry, { callId, attempt, ...(keyCallId ? { keyCallId } : {}) });
    }
    // The state says the step runs before it does: what a holder that comes
    // after reads.
    await this._saveSteps(ctx, { ...ctx.steps, [step.id]: entry }, { currentNodes: [step.id] });
    await this.stateManager.checkpoint(executionId, 'step_running');
    if (!readOnly) {
      // The durable start: the call on the ledger's disk, then the holder, then the step.
      this._ledgerAppend(executionId, RUN_LOG_EVENTS.TOOL_CALL, {
        step: 0,
        callId,
        toolId: stepToolIdOf(step),
        name: step.id,
        title,
        args: {}
      });
      if (!(await this._flushLedger(executionId))) {
        const error = codedError(
          'STEP_NOT_RECORDED',
          `The step "${title}" was not started: its start could not be recorded`
        );
        await this._fail(ctx, await this.stateManager.get(executionId), step, error);
        return STEP_STATUS.FAILED;
      }
      await this._check(ctx);
      await ctx.hold?.stall('step.started', { stepId: step.id, callId });
      killPoint('workflow-write-step-started');
    }
    this.registry().updateStatus(executionId, WorkflowStatus.RUNNING, { currentNode: step.id });
    this._emit('workflow.node.start', {
      executionId,
      nodeId: step.id,
      nodeType: step.kind,
      stepType: step.kind,
      title
    });

    let result;
    try {
      const options = {
        planned: isModelWrittenRun(record),
        language,
        note: message => this._stepActivity(executionId, step, title, { message })
      };
      const work = async () =>
        executor({
          step,
          startData: startDataOf(state),
          ...stepOrigin(state, () => runReadOutsideContent(ctx.steps)),
          scope: scopeOf(record.definition, state, ctx.steps),
          // The definition the run executes: an Agent step reads the earlier
          // segments and the workflow's delegation level from it.
          definition: record.definition,
          // A planned agent's run: its Agent steps may change the plan, and read
          // where each step stands.
          ...(record.source?.locked === false && record.source?.plan
            ? { planned: true, stepStates: ctx.steps || {} }
            : {}),
          executionId,
          language,
          // Who the step acts for: a step that reads or changes another system
          // does so with this person's rights, never more. None for a run whose
          // person this process does not know (one it picked up in process).
          user: ctx.principal ?? this.principals.get(executionId) ?? null,
          ...(isTestRun(state) ? { test: true } : {}),
          activity: note => this._stepActivity(executionId, step, title, note),
          ...(approval ? { approval: await this._approvalWithState(executionId, approval) } : {}),
          ...(state.data?._workflow?.withoutAsking === true ? { withoutAsking: true } : {}),
          ...(callId ? { callId } : {}),
          ...(keyCallId ? { keyCallId } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {})
        });
      result = await this._counted(executionId, step.id, () =>
        this._patiently(ctx, step, options, work)
      );
    } catch (error) {
      // A stop, a shutdown or a lost hold ended the step, not a fault of its
      // own: `_drive` decides what becomes of the run.
      if (ctx.signal?.aborted) return 'stopped';
      const current = await this.stateManager.get(executionId);
      if (current?.status !== WorkflowStatus.RUNNING) return 'stopped';
      if (!readOnly) this._ledgerResult(executionId, step, callId, startedAt, error);
      await this._fail(ctx, current, step, error);
      return STEP_STATUS.FAILED;
    }
    if (!readOnly) killPoint('workflow-write-step-done');

    // A cancel that came while the step ran wins: its output is not kept.
    const current = await this.stateManager.get(executionId);
    if (current?.status !== WorkflowStatus.RUNNING) return 'stopped';

    // Its answer was used: a step that asks again keeps where it stands now.
    await this._dropPause(executionId, approval?.paused);
    if (result?.wait) {
      // Nothing was called: the step's call ends here and starts again after the answer.
      if (!readOnly) this._ledgerResult(executionId, step, callId, startedAt, null);
      let wait = result.wait;
      if (wait.prompt) {
        try {
          wait = await this._ask(current, { at: { stepId: step.id }, title, wait });
        } catch (error) {
          await this._fail(
            ctx,
            current,
            step,
            codedError(
              'STEP_QUESTION_NOT_RAISED',
              `The question could not be asked: ${error.message}`
            )
          );
          return STEP_STATUS.FAILED;
        }
      }
      await this._wait(ctx, current, step, wait, startedAt);
      return STEP_STATUS.WAITING;
    }

    const output = result?.output ?? null;
    const evidence = result?.evidence ?? null;
    await this._saveSteps(
      ctx,
      {
        ...ctx.steps,
        [step.id]: {
          status: STEP_STATUS.COMPLETED,
          output,
          startedAt,
          completedAt: new Date().toISOString(),
          ...(evidence ? { evidence } : {}),
          ...(callId ? { callId, attempt: entry.attempt } : {})
        }
      },
      {
        currentNodes: [],
        completedNodes: [...new Set([...(current.completedNodes || []), step.id])]
      }
    );
    await this.stateManager.checkpoint(executionId, 'step_completed');
    if (!readOnly) this._ledgerResult(executionId, step, callId, startedAt, null);
    this._emit('workflow.node.complete', {
      executionId,
      nodeId: step.id,
      nodeType: step.kind,
      stepType: step.kind,
      title,
      result: output
    });
    return STEP_STATUS.COMPLETED;
  }

  /**
   * Run a For each: its body once per item, up to `parallel` items at a time,
   * keeping the state of every item in the For each's own step entry. A
   * restart, a takeover or "Run again" goes on with the items that did not
   * finish; a finished item is never run again.
   *
   * An item whose body step asks a person waits; the other items go on. When
   * no item can go on and one waits, the For each waits and the execution
   * pauses; an answer given meanwhile is taken first. In repeat mode each
   * item runs its body round by round (`_runItem`).
   * @private
   * @returns {Promise<string>} The step's status after it ran, or `stopped`.
   */
  async _runForEach(ctx, record, state, step) {
    const { executionId } = ctx;
    const language = state.data?.language || 'en';
    const say = Object.hasOwn(LOOP_MESSAGES, language) ? LOOP_MESSAGES[language] : LOOP_MESSAGES.en;
    const title = stepTitleOf(step, language);
    const scope = scopeOf(record.definition, state, ctx.steps);
    let body;
    let listing;
    try {
      body = bodyOf(record.definition, step.id);
      listing = itemsOf(step, scope);
    } catch (error) {
      await this._fail(ctx, state, step, error);
      return STEP_STATUS.FAILED;
    }
    const previous = ctx.steps?.[step.id] || {};
    // "Run again" resets one body step whose outcome was unknown. Another one
    // still unknown stops the loop again: only its owner may repeat it.
    const stillUnknown = unknownItemSteps(previous, step.id);
    if (stillUnknown.length > 0) {
      const kinds = new Map(body.map(bodyStep => [bodyStep.id, bodyStep]));
      await this._saveSteps(
        ctx,
        { ...ctx.steps, [step.id]: { ...previous, status: STEP_STATUS.UNKNOWN } },
        { currentNodes: [] }
      );
      await this._needsAttention(
        ctx,
        await this.stateManager.get(executionId),
        stillUnknown.map(need => ({
          kind: 'unknown_outcome',
          callId: need.callId,
          toolId: stepToolIdOf(kinds.get(need.stepId) || { kind: 'unknown' }),
          action: step.id
        }))
      );
      return 'stopped';
    }
    const startedAt = previous.startedAt || new Date().toISOString();
    // A loop of a model-written plan whose actions ask for a person asks once
    // for all its items, before the first one runs (`loopApproval.js`).
    let coverage = previous.loopApproval ?? null;
    if (!coverage && isModelWrittenRun(record)) {
      const gate = await this._loopApproval(ctx, step, body, listing, previous, title, language);
      if (gate.waiting) return STEP_STATUS.WAITING;
      if (gate.stopped) return 'stopped';
      if (gate.error) {
        await this._fail(ctx, await this.stateManager.get(executionId), step, gate.error);
        return STEP_STATUS.FAILED;
      }
      coverage = gate.coverage;
      if (gate.listing) listing = gate.listing;
    }
    const entries = structuredClone(previous.items || {});
    const loop = {
      step,
      body,
      deps: dependencyMapAmong(body),
      listing,
      entries,
      scope,
      title,
      language,
      coverage,
      // The texts loaded for the items in work: in memory only, never saved.
      loaded: new Map(),
      // Per step of the body: who waits for a busy system, or that the waits are used up.
      busy: new Map()
    };
    const note = noteOf(step, scope);
    const entryNow = (status = STEP_STATUS.RUNNING) => ({
      status,
      startedAt,
      total: listing.total,
      ...(listing.cut > 0 ? { cut: listing.cut } : {}),
      ...(coverage ? { loopApproval: coverage } : {}),
      ...note,
      items: entries
    });
    // Items save one after another: each save writes the whole entry as it
    // is at that moment, so a later save never loses an earlier item.
    let saving = Promise.resolve();
    loop.save = (extra = {}) => {
      const next = saving.then(() =>
        this._saveSteps(ctx, { ...ctx.steps, [step.id]: structuredClone(entryNow()) }, extra)
      );
      saving = next.catch(() => {});
      return next;
    };

    await loop.save({ currentNodes: [step.id] });
    await this.stateManager.checkpoint(executionId, 'step_running');
    this.registry().updateStatus(executionId, WorkflowStatus.RUNNING, { currentNode: step.id });
    this._emit('workflow.node.start', {
      executionId,
      nodeId: step.id,
      nodeType: step.kind,
      stepType: step.kind,
      title
    });

    const settled = entry =>
      entry?.status === ITEM_STATUS.COMPLETED || entry?.status === ITEM_STATUS.FAILED;
    const report = () => {
      const values = Object.values(entries);
      const done = values.filter(settled).length;
      const failed = values.filter(entry => entry?.status === ITEM_STATUS.FAILED).length;
      this._stepActivity(executionId, step, title, {
        message: say.progress(done, listing.total, failed)
      });
    };
    report();

    let stop = null;
    for (;;) {
      const todo = listing.items.map((_, index) => index).filter(i => !settled(entries[String(i)]));
      const parallel = Math.max(
        1,
        Math.min(step.parallel ?? DEFAULT_PARALLEL, MAX_FOR_EACH_PARALLEL, todo.length || 1)
      );
      let next = 0;
      const worker = async () => {
        while (!stop && next < todo.length) {
          if (ctx.signal?.aborted || !this._openInMemory(executionId)) {
            stop = stop || { stopped: true };
            return;
          }
          const index = todo[next];
          next += 1;
          const outcome = await this._runItem(ctx, record, loop, index).finally(() =>
            loop.loaded.delete(index)
          );
          // A held-back item is listed as such; the other items go on.
          if (outcome.stopped) stop = stop || { stopped: true };
          else if (outcome.error && (step.onItemError || 'fail') === 'fail') {
            stop = stop || { error: outcome.error };
          }
          report();
        }
      };
      try {
        await Promise.all(Array.from({ length: parallel }, worker));
      } finally {
        await saving;
      }
      if (stop) break;
      // An item that waits goes on when its question was answered while the
      // other items ran; otherwise the For each waits.
      const asking = waitingQuestionsOf({
        [step.id]: { status: STEP_STATUS.WAITING, items: entries }
      });
      let answered = false;
      for (const question of asking) {
        if (await this._answeredQuestion(question.interactionId)) {
          answered = true;
          break;
        }
      }
      if (!answered) break;
    }

    const current = await this.stateManager.get(executionId);
    if (stop?.stopped || ctx.signal?.aborted || current?.status !== WorkflowStatus.RUNNING) {
      return 'stopped';
    }
    if (stop?.error) {
      await this._fail(ctx, current, step, stop.error);
      return STEP_STATUS.FAILED;
    }
    if (Object.values(entries).some(entry => entry?.status === ITEM_STATUS.WAITING)) {
      await this._saveSteps(
        ctx,
        { ...ctx.steps, [step.id]: structuredClone(entryNow(STEP_STATUS.WAITING)) },
        { status: WorkflowStatus.PAUSED, pausedAt: Date.now(), currentNodes: [step.id] }
      );
      await this._paused(ctx, step);
      return STEP_STATUS.WAITING;
    }

    const output = loopOutputOf(step, body, listing.items, entries, { scope, cut: listing.cut });
    await this._saveSteps(
      ctx,
      {
        ...ctx.steps,
        [step.id]: {
          // A test run keeps what each item read and returned, so the person
          // who tests the workflow can look at every item afterwards.
          ...(isTestRun(state) ? structuredClone(entryNow()) : {}),
          status: STEP_STATUS.COMPLETED,
          output,
          startedAt,
          completedAt: new Date().toISOString(),
          // The items go; that one of them read content from outside stays.
          ...(Object.values(entries).some(itemReadOutsideContent)
            ? { evidence: { tainted: true } }
            : {})
        }
      },
      {
        currentNodes: [],
        completedNodes: [...new Set([...(current.completedNodes || []), step.id])]
      }
    );
    await this.stateManager.checkpoint(executionId, 'step_completed');
    this._emit('workflow.node.complete', {
      executionId,
      nodeId: step.id,
      nodeType: step.kind,
      stepType: step.kind,
      title,
      result: { count: output.count, failed: output.failed }
    });
    return STEP_STATUS.COMPLETED;
  }

  /**
   * The approval of a loop of a model-written plan (`loopApproval.js`): what
   * it covers once approved, or that the loop waits for it, or why it stops.
   * Nothing to approve (no action of the loop asks for a person) gives no
   * coverage: each call follows its own policy.
   * @private
   * @returns {Promise<{coverage?: Object|null, listing?: Object, waiting?: true, stopped?: true, error?: Error}>}
   */
  async _loopApproval(ctx, step, body, listing, previous, title, language) {
    const { executionId } = ctx;
    const words = loopApprovalWords(language);
    const principal = ctx.principal ?? this.principals.get(executionId) ?? null;
    const asking = [];
    for (const bodyStep of body) {
      if (bodyStep.kind !== 'action' || BUILT_IN_ACTIONS.includes(bodyStep.action)) continue;
      const answer = await this.actionApproval(executionId, {
        stepId: bodyStep.id,
        principal,
        action: bodyStep.action,
        language
      });
      if (answer?.needsApproval)
        asking.push({ step: bodyStep, title: answer.title || bodyStep.action });
    }
    if (asking.length === 0) return { coverage: null };
    const actions = asking.map(entry => entry.title);
    const gate = previous.approval && previous.gate ? previous.gate : null;
    const value = gate ? answerValueOf(previous.approval.answer) : null;
    if (gate?.purpose === LOOP_GATE.items) {
      if (value !== 'yes')
        return { error: codedError('STEP_ACTION_NOT_APPROVED', words.notApproved) };
      const items = listing.items.slice(0, gate.count ?? listing.items.length);
      return {
        coverage: coverageOf({
          items,
          actions: asking.map(entry => entry.step),
          interactionId: previous.approval.interactionId,
          approvedAt: previous.approval.answeredAt || new Date().toISOString()
        }),
        listing: {
          ...listing,
          items,
          total: items.length,
          cut: listing.cut + (listing.items.length - items.length)
        }
      };
    }
    if (gate?.purpose === LOOP_GATE.tooMany && value !== TOO_MANY_ANSWERS.first) {
      return { error: codedError(LOOP_TOO_LARGE, words.tooLarge) };
    }
    const tooMany = listing.cut > 0 && gate?.purpose !== LOOP_GATE.tooMany;
    const prompt = tooMany
      ? tooManyPrompt({
          actions,
          total: listing.total + listing.cut,
          max: listing.total,
          language
        })
      : itemsPrompt({ actions, items: listing.items, language });
    let question;
    try {
      question = await raiseQuestion({
        interactions: await this.interactions(),
        ledger: this.ledger,
        executionId,
        at: { stepId: step.id },
        title: tooMany ? words.tooManyTitle(title) : words.title(title),
        prompt
      });
    } catch (error) {
      return {
        error: codedError(
          'STEP_QUESTION_NOT_RAISED',
          `The question could not be asked: ${error.message}`
        )
      };
    }
    const current = await this.stateManager.get(executionId);
    if (current?.status !== WorkflowStatus.RUNNING) return { stopped: true };
    this._emit('workflow.human.asked', { executionId, interaction: question });
    await this._saveSteps(
      ctx,
      {
        ...ctx.steps,
        [step.id]: {
          status: STEP_STATUS.WAITING,
          startedAt: previous.startedAt || new Date().toISOString(),
          ...(previous.attempt ? { attempt: previous.attempt } : {}),
          // A restarted loop keeps the items it finished: they never run again.
          ...(previous.items && Object.keys(previous.items).length
            ? { items: previous.items }
            : {}),
          wait: { kind: 'approval', interactionId: question.id },
          gate: tooMany
            ? { purpose: LOOP_GATE.tooMany }
            : { purpose: LOOP_GATE.items, count: prompt.count ?? listing.items.length }
        }
      },
      { status: WorkflowStatus.PAUSED, pausedAt: Date.now(), currentNodes: [step.id] }
    );
    await this._paused(ctx, step);
    return { waiting: true };
  }

  /**
   * Run the body of a For each for one item, from the first body step that
   * has not finished. A step in the arm a Branch did not take is skipped. A
   * failed item is tried again `retries` times from the step that failed. A
   * step that asks a person leaves the item waiting; once answered, the item
   * goes on after it.
   *
   * In repeat mode the body runs again, round by round, until `repeat.until`
   * holds after a round or `maxRounds` rounds ran. A round reads the one
   * before as `previous`; the item keeps the round it is in, so a restart or
   * an answer goes on in that round.
   * @private
   * @returns {Promise<{done?: true, error?: Error, stopped?: true, waiting?: true}>}
   */
  async _runItem(ctx, record, loop, index) {
    const { executionId } = ctx;
    const { step, body, deps, entries, language } = loop;
    const key = String(index);
    const say = Object.hasOwn(LOOP_MESSAGES, language) ? LOOP_MESSAGES[language] : LOOP_MESSAGES.en;
    const retries = step.retries ?? 0;
    entries[key] = {
      steps: {},
      tries: 0,
      ...(step.repeat ? { round: 1 } : {}),
      ...entries[key],
      status: ITEM_STATUS.RUNNING
    };
    const waits = async () => {
      entries[key] = { ...entries[key], status: ITEM_STATUS.WAITING };
      await loop.save();
      return { waiting: true };
    };

    for (;;) {
      for (const bodyStep of body) {
        const current = entries[key].steps[bodyStep.id];
        if (current?.status === STEP_STATUS.COMPLETED || current?.status === STEP_STATUS.SKIPPED) {
          continue;
        }
        if (current?.status === STEP_STATUS.WAITING) {
          const answered = await this._answeredQuestion(current.wait?.interactionId);
          if (!answered) return waits();
          const next = answeredEntry(
            current,
            answerOf(answered),
            current.wait?.interactionId ?? null,
            new Date().toISOString()
          );
          entries[key].steps = { ...entries[key].steps, [bodyStep.id]: next };
          await loop.save();
          if (next.status === STEP_STATUS.COMPLETED) continue;
        }
        if (skippedAmong(body, entries[key].steps, deps).includes(bodyStep.id)) {
          entries[key].steps = {
            ...entries[key].steps,
            [bodyStep.id]: { status: STEP_STATUS.SKIPPED }
          };
          await loop.save();
          continue;
        }
        for (;;) {
          const outcome = await withWorkflowNodeSpan(
            {
              type: bodyStep.kind,
              ...(isModelWrittenRun(record) ? {} : { id: bodyStep.id }),
              attempt: entries[key].steps[bodyStep.id]?.attempt ?? 0,
              item: index + 1,
              ...(step.repeat ? { round: entries[key].round ?? 1 } : {})
            },
            () => this._runItemStep(ctx, record, loop, index, bodyStep),
            ({ error, stopped }) =>
              endOfStep(
                error ? STEP_STATUS.FAILED : stopped ? 'stopped' : STEP_STATUS.COMPLETED,
                error
              )
          );
          if (outcome.stopped) return outcome;
          if (outcome.waiting) return waits();
          if (outcome.parked) {
            // The loop's approval does not cover this item: its action is not
            // called, and the item is listed as held back.
            const words = loopApprovalWords(language);
            entries[key] = {
              ...entries[key],
              status: ITEM_STATUS.FAILED,
              step: bodyStep.id,
              error: { code: ITEM_PARKED, message: words.parked },
              label: itemLabelOf(loop.listing.items[index])
            };
            await loop.save();
            return { parked: true };
          }
          if (!outcome.error) break;
          // A "no" to an action is the person's answer, not a fault: asking
          // again on a retry would show them the same card once more.
          if (entries[key].tries < retries && outcome.error.code !== 'STEP_ACTION_NOT_APPROVED') {
            entries[key] = { ...entries[key], tries: entries[key].tries + 1 };
            continue;
          }
          const stepTitle = stepTitleOf(bodyStep, language);
          const error = codedError(
            outcome.error.code || 'STEP_FAILED',
            say.itemFailed(index + 1, stepTitle, outcome.error.message || 'The step failed')
          );
          Object.assign(error, { item: index + 1, itemStepId: bodyStep.id });
          entries[key] = {
            ...entries[key],
            status: ITEM_STATUS.FAILED,
            step: bodyStep.id,
            error: stepErrorOf(outcome.error),
            // What the run view names the item by in its failed-items list.
            label: itemLabelOf(loop.listing.items[index])
          };
          await loop.save();
          logger.info('An item of a For each failed', {
            component: COMPONENT,
            executionId,
            stepId: step.id,
            item: index + 1,
            code: entries[key].error.code
          });
          return { error };
        }
      }
      if (!step.repeat) break;
      const round = entries[key].round ?? 1;
      if (
        round >= step.repeat.maxRounds ||
        evaluateCondition(step.repeat.until, scopeOfItem(loop, index))
      ) {
        entries[key] = { ...entries[key], rounds: round };
        break;
      }
      // The next round reads this one as `previous`.
      entries[key] = {
        ...entries[key],
        previous: outputsOf(entries[key].steps),
        tried: triesOf(entries[key]),
        steps: {},
        round: round + 1,
        tries: 0
      };
      await loop.save();
    }
    entries[key] = { ...entries[key], status: ITEM_STATUS.COMPLETED };
    await loop.save();
    return { done: true };
  }

  /**
   * Run one body step for one item: the item's own scope, its own call id
   * when the step may change something, and the same durable start as a
   * top-level step. A step that asks a person raises its question and waits.
   * @private
   * @returns {Promise<{done?: true, error?: Error, stopped?: true, waiting?: true}>}
   */
  async _runItemStep(ctx, record, loop, index, bodyStep) {
    const { executionId } = ctx;
    const { step, listing, entries, language } = loop;
    const key = String(index);
    const round = step.repeat ? (entries[key].round ?? 1) : null;
    const say = Object.hasOwn(LOOP_MESSAGES, language) ? LOOP_MESSAGES[language] : LOOP_MESSAGES.en;
    const readOnly = isReadOnlyKind(bodyStep.kind);
    const executor = this.executorFor(bodyStep.kind);
    if (!executor) {
      return {
        error: codedError(
          'STEP_NOT_AVAILABLE',
          `The step "${stepTitleOf(bodyStep, language)}" cannot run yet: its kind is not available in this version`
        )
      };
    }
    const state = await this.stateManager.get(executionId);
    const startedAt = new Date().toISOString();
    const before = entries[key].steps[bodyStep.id];
    let approval = before?.approval ?? null;
    if (bodyStep.kind === 'action') {
      // The loop's one approval covers this call, or holds it back.
      const covered = coverageFor(loop.coverage, bodyStep, listing.items[index]);
      if (covered === 'parked') return { parked: true };
      if (covered === 'covered') {
        approval = {
          answer: 'yes',
          interactionId: loop.coverage.interactionId,
          answeredAt: loop.coverage.approvedAt
        };
      }
    }
    const entry = { status: STEP_STATUS.RUNNING, startedAt };
    let callId = null;
    const keyCallId = before?.keyCallId ?? null;
    if (!readOnly) {
      const attempt = (before?.attempt || entries[key].attemptsBefore?.[bodyStep.id] || 0) + 1;
      callId = itemCallIdOf(step.id, index, bodyStep.id, attempt, round ?? 1);
      Object.assign(entry, { callId, attempt, ...(keyCallId ? { keyCallId } : {}) });
    }
    entries[key].steps = { ...entries[key].steps, [bodyStep.id]: entry };
    await loop.save();
    if (!readOnly) {
      this._ledgerAppend(executionId, RUN_LOG_EVENTS.TOOL_CALL, {
        step: 0,
        callId,
        toolId: stepToolIdOf(bodyStep),
        name: bodyStep.id,
        title: stepTitleOf(bodyStep, language),
        args: {}
      });
      if (!(await this._flushLedger(executionId))) {
        return {
          error: codedError(
            'STEP_NOT_RECORDED',
            'The step was not started: its start could not be recorded'
          )
        };
      }
      await this._check(ctx);
      await ctx.hold?.stall('step.started', { stepId: bodyStep.id, callId });
      killPoint('workflow-item-step-started');
    }

    let result;
    const principal = ctx.principal ?? this.principals.get(executionId) ?? null;
    try {
      const item = listing.items[index];
      if (!loop.loaded.has(index) && isUnloaded(item) && readsItemText(bodyStep)) {
        const { signal } = ctx;
        loop.loaded.set(index, await this.loadText(item, { user: principal, executionId, signal }));
      }
      const options = {
        planned: isModelWrittenRun(record),
        language,
        loop,
        note: message => this._stepActivity(executionId, step, loop.title, { message })
      };
      const work = async () =>
        executor({
          step: bodyStep,
          startData: startDataOf(state),
          ...stepOrigin(
            state,
            () => runReadOutsideContent(ctx.steps) || itemReadOutsideContent(entries[key])
          ),
          scope: scopeOfItem(loop, index),
          definition: record.definition,
          // The item the step runs for: a model step names its segment after it.
          loop: { id: step.id, index, ...(round ? { round } : {}) },
          executionId,
          language,
          user: principal,
          ...(isTestRun(state) ? { test: true } : {}),
          activity: () => {},
          ...(approval ? { approval: await this._approvalWithState(executionId, approval) } : {}),
          ...(state.data?._workflow?.withoutAsking === true ? { withoutAsking: true } : {}),
          ...(callId ? { callId } : {}),
          ...(keyCallId ? { keyCallId } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {})
        });
      result = await this._counted(executionId, bodyStep.id, () =>
        this._patiently(ctx, bodyStep, options, work)
      );
    } catch (error) {
      if (!this._openInMemory(executionId) || ctx.signal?.aborted) return { stopped: true };
      if (!readOnly) this._ledgerResult(executionId, bodyStep, callId, startedAt, error);
      entries[key].steps = {
        ...entries[key].steps,
        [bodyStep.id]: {
          ...entry,
          status: STEP_STATUS.FAILED,
          error: stepErrorOf(error),
          completedAt: new Date().toISOString()
        }
      };
      await loop.save();
      return { error };
    }
    // Its answer was used: a step that asks again keeps where it stands now.
    await this._dropPause(executionId, approval?.paused);
    if (result?.wait) {
      if (!this._openInMemory(executionId)) return { stopped: true };
      if (!readOnly) this._ledgerResult(executionId, bodyStep, callId, startedAt, null);
      let wait = { kind: result.wait.kind || 'question' };
      if (result.wait.prompt) {
        try {
          wait = await this._ask(state, {
            at: { stepId: bodyStep.id, loopId: step.id, index, round },
            title: say.itemQuestion(stepTitleOf(bodyStep, language), index + 1, listing.total),
            wait: result.wait
          });
        } catch (error) {
          const failed = codedError(
            'STEP_QUESTION_NOT_RAISED',
            `The question could not be asked: ${error.message}`
          );
          entries[key].steps = {
            ...entries[key].steps,
            [bodyStep.id]: {
              ...entry,
              status: STEP_STATUS.FAILED,
              error: stepErrorOf(failed),
              completedAt: new Date().toISOString()
            }
          };
          await loop.save();
          return { error: failed };
        }
      }
      entries[key].steps = {
        ...entries[key].steps,
        [bodyStep.id]: {
          status: STEP_STATUS.WAITING,
          startedAt,
          wait,
          ...(entry.attempt ? { attempt: entry.attempt } : {}),
          ...(keyCallId ? { keyCallId } : {})
        }
      };
      await loop.save();
      return { waiting: true };
    }
    if (!readOnly) killPoint('workflow-item-step-done');
    // A cancel that came while the step ran wins: its output is not kept.
    if (!this._openInMemory(executionId)) return { stopped: true };
    // Kept for the item's next round, which starts without these steps.
    if (stepReadOutsideContent(result)) entries[key].tainted = true;
    entries[key].steps = {
      ...entries[key].steps,
      [bodyStep.id]: {
        status: STEP_STATUS.COMPLETED,
        output: result?.output ?? null,
        startedAt,
        completedAt: new Date().toISOString(),
        ...(result?.evidence ? { evidence: result.evidence } : {}),
        ...(callId ? { callId, attempt: entry.attempt } : {})
      }
    };
    await loop.save();
    if (!readOnly) this._ledgerResult(executionId, bodyStep, callId, startedAt, null);
    return { done: true };
  }

  /**
   * What a running step reports: a note for the run page, with the step's
   * title and kind from here. The note's `message` is the step's own text in
   * the run's language; it names counts, never what was searched for.
   * @private
   */
  _stepActivity(executionId, step, title, note) {
    if (!note || typeof note.message !== 'string') return;
    this._emit('workflow.node.progress', {
      executionId,
      nodeId: step.id,
      nodeType: step.kind,
      stepType: step.kind,
      title,
      status: 'running',
      message: note.message
    });
  }

  /**
   * Raise the question of a step that waits. What an Agent step kept of its
   * work (`wait.state`) is stored first. A question found again (a restart
   * while it was asked) keeps its own: its card shows that call, not a new one.
   * @private
   * @returns {Promise<{kind: string, interactionId: string, filled?: Object, paused?: string}>}
   */
  async _ask(state, { at, title, wait }) {
    const { executionId } = state;
    const kept = wait.state
      ? await this.stepStates.keepPause(executionId, wait.state, { ownerId: ownerOf(state) })
      : null;
    const question = await raiseQuestion({
      interactions: await this.interactions(),
      ledger: this.ledger,
      executionId,
      at,
      title,
      prompt: wait.prompt,
      ...(wait.policy ? { policy: wait.policy } : {}),
      ...(wait.filled ? { filled: wait.filled } : {}),
      ...(kept ? { paused: kept } : {})
    });
    const { filled, paused } = question.source?.workflowStep ?? {};
    if (kept && paused !== kept) await this._dropPause(executionId, kept);
    this._emit('workflow.human.asked', { executionId, interaction: question });
    return {
      kind: wait.kind || 'question',
      interactionId: question.id,
      ...(filled ? { filled } : {}),
      ...(paused ? { paused } : {})
    };
  }

  /**
   * An approval as the step gets it, with what an Agent step kept of its work.
   * @private
   */
  async _approvalWithState(executionId, approval) {
    if (!approval?.paused) return approval;
    const state = await this.stepStates.readPause(executionId, approval.paused);
    if (!state) {
      throw codedError(
        'STEP_PAUSE_LOST',
        'What the step did before it asked is no longer stored, so the approved action was not run'
      );
    }
    return { ...approval, state };
  }

  /** The step is done: what it kept while it waited goes. Best effort. @private */
  async _dropPause(executionId, id) {
    if (!id) return;
    try {
      await this.stepStates.dropPause(executionId, id);
    } catch (error) {
      logger.warn('What a waiting workflow step kept could not be deleted', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
  }

  /**
   * A step waits for an answer: the execution pauses.
   * @private
   */
  async _wait(ctx, state, step, wait, startedAt) {
    // The attempt stays: a step that runs again after an approval is a new call.
    const { attempt, keyCallId } = ctx.steps?.[step.id] ?? {};
    await this._saveSteps(
      ctx,
      {
        ...ctx.steps,
        [step.id]: {
          status: STEP_STATUS.WAITING,
          startedAt,
          wait,
          ...(attempt ? { attempt } : {}),
          ...(keyCallId ? { keyCallId } : {})
        }
      },
      { status: WorkflowStatus.PAUSED, pausedAt: Date.now(), currentNodes: [step.id] }
    );
    await this._paused(ctx, step);
  }

  /**
   * The execution was written paused at a step (a question, or a For each
   * whose items ask): tell the registry, the ledger and the page. An answer
   * that comes while the pause is being written waits for it
   * (`questions.js#continueWithAnswer`).
   * @private
   */
  async _paused(ctx, step) {
    const { executionId } = ctx;
    await this.stateManager.checkpoint(executionId, 'workflow_paused');
    this.registry().updateStatus(executionId, WorkflowStatus.PAUSED, { currentNode: step.id });
    this._ledgerAppend(executionId, RUN_LOG_EVENTS.RUN_PAUSED, {
      reason: 'interaction',
      pausedAt: new Date().toISOString()
    });
    this._emit('workflow.paused', {
      executionId,
      nodeId: step.id,
      checkpoint: { id: step.id, type: step.kind }
    });
  }

  /**
   * The interaction of a question when it was answered, else null. A service
   * that cannot be read answers nothing: the question keeps waiting.
   * @private
   */
  async _answeredQuestion(interactionId) {
    try {
      const interaction = await (await this.interactions()).get(interactionId);
      return interaction?.status === 'answered' ? interaction : null;
    } catch {
      return null;
    }
  }

  /**
   * A job's loop threw outside a step: the execution fails. When even that
   * cannot be written, the job crashes with the first error.
   * @private
   */
  async _failJob(ctx, error) {
    try {
      // A declined plan whose end could not be stored: the end is tried once
      // more as the decline, so the run keeps the owner's choice as its reason
      // instead of ending as failed.
      if (error?.planDecline) {
        const { code, message } = error.planDecline;
        await this._declinePlan(ctx, code, message);
        return outcomeOfState(await this.stateManager.get(ctx.executionId));
      }
      const state = await this.stateManager.get(ctx.executionId);
      if (state && !TERMINAL.has(state.status)) await this._fail(ctx, state, null, error);
      return outcomeOfState(await this.stateManager.get(ctx.executionId));
    } catch (failError) {
      if (failError instanceof HoldLost) return { state: 'cancelled', code: 'LEASE_LOST' };
      throw error;
    }
  }

  /**
   * The execution fails: at a step, or before one (its definition is gone).
   * @private
   */
  async _fail(ctx, state, step, error) {
    const { executionId } = ctx;
    await this._check(ctx, 'runEnd');
    // Checked with no await before the write: a cancel that came meanwhile
    // keeps its end.
    if (!this._openInMemory(executionId)) return;
    const stepError = stepErrorOf(error);
    const language = state?.data?.language || 'en';
    const completedAt = new Date().toISOString();
    const updates = {
      status: WorkflowStatus.FAILED,
      completedAt,
      currentNodes: [],
      errors: [...(state?.errors || []), { ...stepError, stepId: step?.id ?? null }]
    };
    if (step) {
      const steps = {
        ...(ctx.steps || state?.steps || {}),
        [step.id]: {
          ...(ctx.steps?.[step.id] || state?.steps?.[step.id] || {}),
          status: STEP_STATUS.FAILED,
          error: stepError,
          completedAt
        }
      };
      if (ctx.steps) {
        ctx.steps = steps;
        await this._track(executionId, () => this.stepStates.write(executionId, ctx.epoch, steps));
      }
      updates.steps = steps;
      updates.failedNodes = [...new Set([...(state?.failedNodes || []), step.id])];
    }
    const stored = await this._commitEndOrRetry(ctx, updates, 'workflow_failed', () =>
      this._fail(ctx, state, step, error)
    );
    if (!stored) return;
    this._release(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.FAILED, {
      currentNode: null,
      usage: this._usageTotal(executionId)
    });
    logger.warn('Workflow execution failed on the new engine', {
      component: COMPONENT,
      executionId,
      stepId: step?.id ?? null,
      code: stepError.code,
      ...(state?.data?._workflow?.requestId
        ? { startRequestId: state.data._workflow.requestId }
        : {})
    });
    if (step) {
      this._emit('workflow.node.error', { executionId, nodeId: step.id, error: stepError });
    }
    await this._cancelOpenQuestions(executionId, 'run_failed');
    this._emit('workflow.failed', {
      executionId,
      error: {
        message: step
          ? `Step "${stepTitleOf(step, language)}" failed: ${stepError.message}`
          : stepError.message,
        nodeId: step?.id ?? null,
        code: stepError.code
      },
      failure: await this._failureFacts(
        executionId,
        state,
        step ? { ...stepError, stepId: step.id } : null
      )
    });
    notifyRunEnded(state, executionId, true);
  }

  /**
   * The owner did not approve the plan of a planned agent's run: it ends as
   * cancelled, with the owner's choice as the reason, before the plan's first
   * step. An end that cannot be stored is tried again like any other end, so
   * the run never stays running nor ends as failed in process.
   * @private
   */
  async _declinePlan(ctx, code, message) {
    const { executionId } = ctx;
    const state = await this.stateManager.get(executionId);
    if (!state || TERMINAL.has(state.status)) return;
    // Checked with no await before the write: a run that ended meanwhile keeps its end.
    if (!this._openInMemory(executionId)) return;
    let stored;
    try {
      stored = await this._commitEndOrRetry(
        ctx,
        {
          status: WorkflowStatus.CANCELLED,
          cancelReason: String(code),
          completedAt: new Date().toISOString(),
          currentNodes: []
        },
        'workflow_cancelled',
        async () => {
          if (this._openInMemory(executionId)) await this._declinePlan(ctx, code, message);
        }
      );
    } catch (error) {
      // A job rethrows an end it could not store; `_failJob` then tries the
      // decline again rather than storing a failure.
      if (error && typeof error === 'object' && !error.planDecline) {
        error.planDecline = { code, message };
      }
      throw error;
    }
    if (!stored) return;
    this._release(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.CANCELLED, {
      currentNode: null,
      usage: this._usageTotal(executionId)
    });
    this._emit('workflow.cancelled', {
      executionId,
      reason: code,
      ...(message ? { message } : {})
    });
    await this._cancelOpenQuestions(executionId, 'run_cancelled');
    if (state.job === true) await this._cancelJob(executionId);
  }

  /**
   * The steps a stopped server left without an outcome, in the record of what
   * an agent changed: whether they took effect is not known.
   * @private
   */
  _auditUnknown(ctx, state, needs, cutOff) {
    const { executionId } = ctx;
    // A process that did not start the run knows only who did, by id.
    const startedBy = ownerOf(state);
    const principal =
      ctx.principal ?? this.principals.get(executionId) ?? (startedBy ? { id: startedBy } : null);
    for (const [index, { toolId }] of needs.entries()) {
      const toolDef = toolOfActionStep(cutOff[index]);
      auditAgentToolCall({
        run: principal ? { principal } : null,
        refs: { chatId: `workflow:${executionId}` },
        runId: executionId,
        toolDef,
        toolId: toolDef?.id ?? toolId,
        result: 'unknown'
      });
    }
  }

  /**
   * What the run's summary keeps of a failure for an admin: the step and the
   * request that started the run. No values. A plan its model wrote may say in
   * its titles what the run is about: of its steps only the kind is kept.
   * @private
   */
  async _failureFacts(executionId, state, error) {
    const requestId = state?.data?._workflow?.requestId ?? null;
    const record = await this.definitions.get(executionId, { cache: false }).catch(() => null);
    const step = failedStepOf(record?.definition, error);
    if (!step && !requestId) return null;
    const planned = isModelWrittenRun(record);
    return {
      ...(step ? { stepKind: step.kind } : {}),
      ...(step && !planned ? { stepId: step.id, stepTitle: step.title } : {}),
      ...(requestId ? { requestId } : {})
    };
  }

  /**
   * A step that may have changed something was in flight when its server
   * stopped: the run ends as "needs attention". Nothing is repeated; the
   * owner chooses on the run's card.
   * @private
   */
  async _needsAttention(ctx, state, needs) {
    const { executionId } = ctx;
    await this._check(ctx, 'runEnd');
    const message =
      'The run stopped while a step that may change something was in progress. Whether it took effect is not known, so it was not repeated.';
    const completedAt = new Date().toISOString();
    const attention = { code: UNKNOWN_OUTCOME, needs };
    const stored = await this._commitEndOrRetry(
      ctx,
      {
        status: WorkflowStatus.FAILED,
        completedAt,
        currentNodes: [],
        attention,
        errors: [
          ...(state?.errors || []),
          ...needs.map(need => ({ code: UNKNOWN_OUTCOME, message, stepId: need.action }))
        ]
      },
      'workflow_needs_attention',
      // A cancel stored meanwhile keeps its end.
      async () => {
        if (this._openInMemory(executionId)) await this._needsAttention(ctx, state, needs);
      }
    );
    if (!stored) return;
    this._release(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.FAILED, {
      currentNode: null,
      usage: this._usageTotal(executionId)
    });
    logger.warn('Workflow execution needs attention: a step may have taken effect', {
      component: COMPONENT,
      executionId,
      steps: needs.map(need => need.action)
    });
    this._emit('workflow.failed', {
      executionId,
      error: { message, nodeId: needs[0]?.action ?? null, code: UNKNOWN_OUTCOME },
      failure: await this._failureFacts(executionId, state, { stepId: needs[0]?.action }),
      attention
    });
    notifyRunEnded(state, executionId, true);
  }

  /**
   * Every step ran: resolve the results, end the execution and record the
   * evidence, which names the definition the run executed.
   * @private
   */
  async _complete(ctx, record, state) {
    const { executionId } = ctx;
    await this._check(ctx, 'runEnd');
    if (!this._openInMemory(executionId)) return;
    const scope = scopeOf(record.definition, state, ctx.steps);
    const resolved = {};
    for (const [name, reference] of Object.entries(record.definition.results || {})) {
      resolved[name] = resolveReference(reference, scope) ?? null;
    }
    // The files the run produced are kept as its artifacts before its end is
    // written, so the end names them.
    const store = this._artifactStore();
    const files = await storeRunResults({
      executionId,
      results: withStepFiles(resolved, ctx.steps),
      store
    });
    const { results } = files;
    // Checked with no await before the write: a cancel that came meanwhile
    // keeps its end, and the files stored for this end go.
    if (!this._openInMemory(executionId)) {
      await removeRunResults({ executionId, artifactIds: files.stored, store });
      return;
    }
    const stored = await this._commitEndOrRetry(
      ctx,
      {
        status: WorkflowStatus.COMPLETED,
        completedAt: new Date().toISOString(),
        currentNodes: [],
        steps: ctx.steps,
        results
      },
      'workflow_complete',
      () => this._complete(ctx, record, state)
    );
    if (!stored) {
      await removeRunResults({ executionId, artifactIds: files.stored, store });
      return;
    }
    this._release(executionId);
    this.registry().updateStatus(executionId, WorkflowStatus.COMPLETED, {
      currentNode: null,
      usage: this._usageTotal(executionId),
      leftOut: leftOutOf(record.definition, ctx.steps)
    });
    logger.info('Workflow execution completed on the new engine', {
      component: COMPONENT,
      executionId
    });
    this._emit('workflow.complete', {
      executionId,
      status: WorkflowStatus.COMPLETED,
      // In the shape callers read an answer from (`shared/workflowChatOutput.js`):
      // the chat, the API, MCP and A2A get the answer; `results` keeps each by name.
      // The files its steps made go along in `results`, they are not the answer.
      output: { output: answerOfResults(namedResults(results, resolved)), results }
    });
    notifyRunEnded(state, executionId, false);

    const startedBy = state.data?._workflow?.startedBy;
    if (startedBy && startedBy !== 'anonymous') {
      Promise.resolve()
        .then(() =>
          this.evidence({
            runId: executionId,
            user: { id: startedBy },
            summary: {
              status: 'completed',
              workflow: {
                id: record.source?.workflowId,
                definition: record.definitionHash,
                revision: record.revision
              }
            },
            runLog: this.ledger
          })
        )
        .catch(error => {
          logger.debug('The evidence record of an execution could not be written', {
            component: COMPONENT,
            executionId,
            error: error.message
          });
        });
    }
  }

  /**
   * The execution is one run on the ledger (run id === execution id), the
   * controlling run, from its first event. Never throws: the ledger must not
   * break an execution.
   * @private
   */
  async _startControllerRun(executionId, workflowId, record, data, options) {
    try {
      const controller = await this.controller();
      await controller.startControllerRun(executionId, options.user || null, {
        workflowId,
        definitionHash: record.definitionHash,
        // A run that writes its own plan: the chat shows its plan card.
        ...(record.source?.locked === false ? { planned: true } : {}),
        trigger: triggerOf(data, options),
        chat: {
          ...(typeof data._chatId === 'string' ? { chatId: data._chatId } : {}),
          ...(typeof data._appId === 'string' ? { appId: data._appId } : {})
        },
        ...(data.language ? { language: String(data.language) } : {}),
        runLog: this.ledger
      });
    } catch (error) {
      logger.warn('The controlling run of an execution could not be started', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
  }

  /**
   * Take the execution's run on the ledger over in this process, and record
   * that it continues (`run/resumed`) unless `resumed` is null. Never throws.
   * @private
   */
  async _reopenLedgerRun(executionId, resumed) {
    try {
      await this.ledger.resumeRun?.(executionId, { kind: 'workflow' });
    } catch (error) {
      logger.debug('Ledger resumeRun failed', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
    if (resumed) this._ledgerAppend(executionId, RUN_LOG_EVENTS.RUN_RESUMED, resumed);
  }

  /**
   * The holder of a job takes the run's sequence on the ledger over: the
   * process that started it may be gone (a pickup, a takeover), or it may be
   * this one. A pickup or a takeover records that the run continues
   * (`run/resumed` with the attempt and the reason). Never throws.
   * @private
   */
  async _takeOverLedgerRun(executionId, resume) {
    if (!resume) {
      await this._reopenLedgerRun(executionId, null);
      return;
    }
    const reason = resume.reason === 'takeover' ? 'takeover' : 'pickup';
    let continued = null;
    try {
      continued = await this.ledger.resumeAfterRestart?.(executionId, {
        attempt: resume.attempt,
        reason
      });
    } catch (error) {
      logger.debug('Ledger resumeAfterRestart failed', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
    }
    // This process owned the run already, or the ledger is off: the marker is
    // written as on any continue.
    if (!continued) {
      await this._reopenLedgerRun(executionId, {
        ...(Number.isInteger(resume.attempt) ? { attempt: resume.attempt } : {}),
        reason
      });
    }
    logger.info('A workflow execution continues in this process', {
      component: COMPONENT,
      executionId,
      reason
    });
  }

  /** Write the run's events to disk now; false when they could not be written. @private */
  async _flushLedger(executionId) {
    if (typeof this.ledger.flushRun !== 'function') return true;
    try {
      await this.ledger.flushRun(executionId);
      return true;
    } catch (error) {
      logger.warn('The start of a step could not be recorded', {
        component: COMPONENT,
        executionId,
        error: error.message
      });
      return false;
    }
  }

  /** The end of a step that may change something, on the ledger. Never throws. @private */
  _ledgerResult(executionId, step, callId, startedAt, error) {
    this._ledgerAppend(executionId, RUN_LOG_EVENTS.TOOL_RESULT, {
      step: 0,
      callId,
      toolId: stepToolIdOf(step),
      name: step.id,
      resultPreview: null,
      durationMs: Math.max(0, Date.now() - Date.parse(startedAt)),
      ...(error ? { error: stepErrorOf(error) } : {})
    });
  }

  /**
   * Whether the end `status` may be stored for an execution: its stored state
   * still exists, and it is open or already ended the same way (a failed run
   * that turns out to need attention). A stored cancel or completion stays.
   * @private
   */
  async _mayStoreEnd(executionId, status) {
    const repository = this.stateManager.repository;
    if (!repository?.read) return true;
    const stored = await repository.read(executionId, { strict: true });
    if (!stored) return false;
    return !TERMINAL.has(stored.status) || stored.status === status;
  }

  /**
   * Whether the stored state of an execution still exists and has not ended.
   * @private
   */
  async _stillStoredAndOpen(executionId) {
    const repository = this.stateManager.repository;
    if (!repository?.read) return true;
    const stored = await repository.read(executionId, { strict: true });
    return Boolean(stored) && !TERMINAL.has(stored.status);
  }

  /**
   * Write the end of an execution: the state in memory and its checkpoint.
   * The end counts only once it is stored. When the write fails, the state in
   * memory goes back to what it was, so the execution is still open here and
   * a retry (a second cancel, the run's failure) can write its end; nothing
   * is announced for an end that was not stored.
   *
   * @returns {Promise<boolean>} false when nothing was written: the stored
   *   state is gone or has ended; the caller then announces nothing.
   *
   * Call it with no await between the `_openInMemory` check and the call: the
   * state in memory changes before the first await, so a completion and a
   * cancel cannot both write their end.
   * @private
   */
  _commitEnd(executionId, updates, reason) {
    return this._track(executionId, () => this._storeEnd(executionId, updates, reason));
  }

  /**
   * {@link WorkflowEngineV2#_commitEnd} for the end of a run's loop. When the
   * end cannot be stored (the storage fails), a job's loop throws: its job
   * fails and the run executor writes the end again. A loop without a job has
   * nobody who would: the state stays `running` here and in storage. `again`
   * (the whole end, from its first check) runs a little later, a few times;
   * the state in memory went back to open, so a cancel meanwhile still wins.
   *
   * Call it like `_commitEnd`, with no await after the `_openInMemory` check.
   *
   * @returns {Promise<boolean>} false when nothing was stored now (also when a
   *   try was scheduled); the caller then announces nothing.
   * @private
   */
  async _commitEndOrRetry(ctx, updates, reason, again) {
    const { executionId } = ctx;
    try {
      const stored = await this._commitEnd(executionId, updates, reason);
      this.endRetries.delete(executionId);
      return stored;
    } catch (error) {
      if (ctx.job) throw error;
      this._retryEnd(executionId, error, again);
      return false;
    }
  }

  /**
   * Run `again` (an end that could not be stored) a little later. The try
   * counts as the execution's loop here, so a cancel and `settled()` wait for
   * it, and a loop that runs meanwhile ends the run itself.
   * @private
   */
  _retryEnd(executionId, error, again) {
    const attempt = this.endRetries.get(executionId) ?? 0;
    if (attempt >= this.endRetryDelaysMs.length) {
      this.endRetries.delete(executionId);
      logger.error('The end of a workflow execution could not be stored; it stays running', {
        component: COMPONENT,
        executionId,
        attempts: attempt,
        error: error?.code || error?.message
      });
      return;
    }
    this.endRetries.set(executionId, attempt + 1);
    logger.warn('The end of a workflow execution could not be stored; trying again', {
      component: COMPONENT,
      executionId,
      attempt: attempt + 1,
      error: error?.code || error?.message
    });
    const timer = setTimeout(() => {
      if (this.loops.has(executionId)) return;
      const run = Promise.resolve()
        .then(again)
        .catch(failure => {
          logger.error('A new try to store the end of a workflow execution failed', {
            component: COMPONENT,
            executionId,
            error: failure?.code || failure?.message
          });
        })
        .finally(() => {
          if (this.loops.get(executionId) === run) this.loops.delete(executionId);
        });
      this.loops.set(executionId, run);
    }, this.endRetryDelaysMs[attempt]);
    timer.unref?.();
  }

  /** @private */
  async _storeEnd(executionId, updates, reason) {
    const active = this.stateManager.activeStates;
    const before = active?.get?.(executionId);
    // `checkpoint` adds to the list in place; the copy keeps the old list.
    const snapshot = before ? { ...before, checkpoints: [...(before.checkpoints || [])] } : null;
    const restore = () => {
      if (snapshot && active.get(executionId)?.status === updates.status) {
        active.set(executionId, snapshot);
      }
    };
    try {
      await this.stateManager.update(executionId, {
        ...updates,
        ...this._usageUpdate(executionId)
      });
      // The stored state went away (its owner was deleted) or another worker
      // stored a different end meanwhile: writing now would bring the state
      // back or overwrite that end.
      if (!(await this._mayStoreEnd(executionId, updates.status))) {
        if (snapshot) active.delete?.(executionId);
        this._release(executionId);
        return false;
      }
      await this.stateManager.checkpoint(executionId, reason);
      // A failed run that turns out to need attention had its end counted.
      if (!TERMINAL.has(before?.status)) this._countEnd(executionId, updates, before);
      // An answer sets the run running first: this one ended without it.
      if (before?.status === WorkflowStatus.PAUSED) recordWorkflowAbandoned(originOf(before));
      return true;
    } catch (error) {
      restore();
      throw error;
    }
  }

  /** The artifact store, or null when it cannot be had. @private */
  _artifactStore() {
    try {
      return this.artifacts() || null;
    } catch {
      return null;
    }
  }

  /**
   * Whether the state in memory of an execution has not ended. Read with no
   * await before a terminal write, so a completion and a cancel cannot both
   * write their end.
   * @private
   */
  _openInMemory(executionId) {
    const cached = this.stateManager.activeStates?.get?.(executionId);
    return !cached || !TERMINAL.has(cached.status);
  }

  /**
   * The stored state could not be read: run the loop again a little later, a
   * few times, rather than leave the execution running for good.
   * @private
   */
  _retryRun(executionId, error) {
    const attempt = this.readRetries.get(executionId) ?? 0;
    if (attempt >= this.readRetryDelaysMs.length) {
      this.readRetries.delete(executionId);
      logger.error('Workflow execution on the new engine stopped: storage unreadable', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
      return;
    }
    this.readRetries.set(executionId, attempt + 1);
    logger.warn('Storage unreadable in a workflow execution; trying again', {
      component: COMPONENT,
      executionId,
      attempt: attempt + 1
    });
    const timer = setTimeout(() => this._schedule(executionId), this.readRetryDelaysMs[attempt]);
    timer.unref?.();
  }

  /** Append an event to the execution's run on the ledger. Never throws. @private */
  _ledgerAppend(executionId, type, data) {
    try {
      this.ledger.append?.(executionId, type, data);
    } catch (error) {
      logger.debug('Ledger append failed', {
        component: COMPONENT,
        executionId,
        type,
        error: error.message
      });
    }
  }

  /**
   * Record the end of an execution's run on the ledger. The worker that owns
   * the run's sequence writes it; another worker (a cancel that reached it
   * from elsewhere) hands it to the owner, or continues from the stored
   * ledger under its lock when no worker owns the run, so two workers never
   * write the same sequence number. Never throws.
   * @private
   */
  _ledgerEnd(executionId, eventType, end) {
    const fail = error =>
      logger.debug('Ledger mirror failed', {
        component: COMPONENT,
        executionId,
        eventType,
        error: error?.message
      });
    try {
      const remote =
        this.ledger.isEnabled?.() !== false &&
        typeof this.ledger.appendRecovered === 'function' &&
        typeof this.ledger.ownsRun === 'function' &&
        !this.ledger.ownsRun(executionId);
      if (!remote) {
        this.ledger.endRun(executionId, end);
        return;
      }
      Promise.resolve(
        this.ledger.appendRecovered(executionId, RUN_LOG_EVENTS.RUN_END, end, {
          kind: 'workflow'
        })
      ).catch(fail);
    } catch (error) {
      fail(error);
    }
  }

  /**
   * Send a workflow event to the execution's listeners and mirror its end
   * onto the ledger run.
   * @private
   */
  _emit(eventType, data) {
    const { attention, failure, ...frame } = data;
    this.events.emit('fire-sse', { event: eventType, chatId: frame.executionId, ...frame });
    let end = null;
    if (eventType === 'workflow.complete') {
      end = { status: 'completed', finishReason: null };
    } else if (eventType === 'workflow.failed') {
      end = {
        status: 'error',
        finishReason: 'error',
        error: {
          code: String(frame.error?.code || 'WORKFLOW_FAILED'),
          message: frame.error?.message
        },
        ...(failure ? { failure } : {}),
        // What the run needs from its owner (`services/run/needsAttention.js`).
        ...(attention ? { attention } : {})
      };
    } else if (eventType === 'workflow.cancelled') {
      end = { status: 'aborted', finishReason: 'cancelled' };
    }
    if (end) this._ledgerEnd(frame.executionId, eventType, end);
    if (
      eventType === 'workflow.complete' ||
      eventType === 'workflow.failed' ||
      eventType === 'workflow.cancelled'
    ) {
      resetStream(frame.executionId);
    }
  }
}

/** Whether a step of an execution has the status `unknown`. */
function hasUnknownStep(steps) {
  return Object.values(steps || {}).some(entry => entry?.status === STEP_STATUS.UNKNOWN);
}

/** Tell the person who started a run that it ended (the notification center); not awaited. */
function notifyRunEnded(state, executionId, failed, completedAt = new Date().toISOString()) {
  // The person who tests a workflow has its editor open and sees the end there.
  if (isTestRun(state)) return;
  void notifyWorkflowEnded({
    ownerId: ownerOf(state),
    executionId,
    workflowName: state?.data?._workflow?.name ?? null,
    failed,
    completedAt,
    fromChat: typeof state?.data?._chatId === 'string' && state.data._chatId !== ''
  });
}

/** What started an execution, for its metrics; a run stored before this was kept has none. */
function originOf(state) {
  return state?.data?._workflow?.origin ?? 'other';
}

/**
 * What a step's model work starts from: the origin of the run and, in a run
 * nobody started, whether an earlier step read content from outside.
 *
 * @param {Object} state
 * @param {() => boolean} readOutside
 * @returns {{origin: string, readOutside?: true}}
 */
function stepOrigin(state, readOutside) {
  const origin = stepOriginOf(originOf(state));
  return { origin, ...(origin !== 'person' && readOutside() ? { readOutside: true } : {}) };
}

/** Whom an execution's records are filed under. */
function ownerOf(state) {
  const startedBy = state?.data?._workflow?.startedBy;
  return startedBy && startedBy !== 'anonymous' ? String(startedBy) : null;
}

let instance = null;

/**
 * The process-wide new engine.
 *
 * @returns {WorkflowEngineV2}
 */
export function getWorkflowEngineV2() {
  if (!instance) instance = new WorkflowEngineV2();
  return instance;
}

/** Forget the process-wide new engine (tests only). */
export function resetWorkflowEngineV2() {
  instance = null;
}
