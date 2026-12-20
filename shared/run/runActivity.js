// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a run did before it answered — its provenance — in the message fields
 * the chat renders beside the answer.
 *
 *   buildRunActivity(run, childRuns) → { toolActivity, searchSummary, activeSkills,
 *     answerSource, workflowSteps, workflowResult, outputFormat } | null
 *
 * One projection for two moments. While a turn streams, the client projects
 * its live run state with these builders (`runToMessage.js`). When the turn
 * ends, the server folds the same frames with the same reducer and stores
 * this object on the answer (`services/chat/runActivity.js`), so a chat
 * reopened a week later shows the searches, tool calls and workflow steps the
 * user watched live — rendered by the same components, from the same shapes.
 *
 * The sources behind the answer are not part of it: they are stored as the
 * message's `sources` (`shared/sources`); each tool call lists its own here.
 *
 * Pure and dependency-free apart from its siblings, so both sides import it.
 *
 * @module shared/run/runActivity
 */
import { buildToolActivity } from './toolActivity.js';

/** progress/node status → chat step status (WorkflowStepIndicator vocabulary). */
const NODE_STATUS_TO_STEP_STATUS = Object.freeze({ failed: 'error' });

/**
 * Chat step list from the run's `progress/node` entries:
 *   - status 'running'  → every other running step becomes 'completed'; the
 *     step is appended, and a step with the same node id is taken out (a step
 *     that reports its progress keeps one row; one that starts again moves
 *     to the end)
 *   - any other status  → replaces the step with the same node id, else the
 *     one with the same nodeName, else appended
 *
 * @param {Object} run - RunState
 * @returns {Array<{nodeId, nodeName, nodeType, status, workflowName, chatVisible}>}
 */
export function buildWorkflowSteps(run) {
  let steps = [];
  for (const entry of run?.progress || []) {
    if (entry.kind !== 'progress/node') continue;
    const step = {
      ...(entry.nodeId ? { nodeId: entry.nodeId } : {}),
      nodeName: entry.nodeName,
      nodeType: entry.nodeType,
      status: NODE_STATUS_TO_STEP_STATUS[entry.status] || entry.status,
      workflowName: entry.progress?.workflowName,
      chatVisible: entry.progress?.chatVisible
    };
    const sameId = s => !!step.nodeId && s.nodeId === step.nodeId;
    if (step.status === 'running') {
      // A running step is the last row: a step that reports its progress
      // keeps one row there, and a step that starts again (a legacy cycle)
      // moves there from its earlier place.
      steps = [
        ...steps
          .filter(s => !sameId(s))
          .map(s => (s.status === 'running' ? { ...s, status: 'completed' } : s)),
        step
      ];
    } else {
      const same = steps.some(s => sameId(s)) ? sameId : s => s.nodeName === step.nodeName;
      const exists = steps.some(s => same(s));
      steps = exists ? steps.map(s => (same(s) ? step : s)) : [...steps, step];
    }
  }
  return steps;
}

/**
 * The steps of a workflow that has reported its result: a step still marked
 * running finished with the workflow — completed, or failed with it.
 *
 * @param {Array<Object>} steps - see {@link buildWorkflowSteps}
 * @param {string} status - the workflow's result status
 * @returns {Array<Object>}
 */
export function settleWorkflowSteps(steps, status) {
  return steps.map(s =>
    s.status === 'running' ? { ...s, status: status === 'failed' ? 'error' : 'completed' } : s
  );
}

/**
 * The result a chat-launched workflow reported (`meta.extra.workflow`), in the
 * shape the step indicator and the answer badge read, or null while it runs.
 *
 * @param {Object} run - RunState
 * @returns {{status: string, executionId?: string, workflowName?: string}|null}
 */
export function workflowResultOf(run) {
  const workflow = run?.meta?.extra?.workflow;
  if (!workflow) return null;
  return {
    status: workflow.status,
    executionId: run.meta?.executionId,
    workflowName: workflow.workflowName
  };
}

/**
 * The run id of the plan the message shows: the first of its runs that writes
 * its own plan (`refs.planned`, a planned agent's run), or null. The chat
 * reads that run's plan and its revisions (`GET /api/runs/{runId}/plan`).
 *
 * @param {Object|null} run - RunState of the message's own run
 * @param {Object[]} [childRuns] - Workflow runs a tool launched inside it
 * @returns {string|null}
 */
export function planRunIdOf(run, childRuns = []) {
  for (const candidate of [run, ...(childRuns || [])]) {
    if (candidate?.refs?.planned === true && candidate.runId) return candidate.runId;
  }
  return null;
}

/**
 * The tool activity kept with a stored answer: the rows, and nothing that is
 * only true while the turn runs. `reading` is the page a search is fetching
 * right now: never true of a finished run, and meaningless once stored. The
 * idle line is live-only too, so a run with no rows has nothing to keep.
 */
function storedToolActivity(run) {
  const toolActivity = buildToolActivity(run);
  return toolActivity?.items.length ? { items: toolActivity.items, reading: null } : null;
}

/**
 * The provenance of a finished message: the chat run behind it and the
 * workflow runs a tool launched inside it (`parentRunId === run.runId`), or
 * the workflow run itself for an `@mention` launch.
 *
 * Every field is left out when the run has nothing for it, and null comes
 * back when the run did nothing worth showing. A chat turn that answered
 * always has its answer source, even one from the model's own knowledge.
 *
 * @param {Object|null} run - RunState of the message's own run
 * @param {Object[]} [childRuns] - workflow runs started inside it
 * @returns {Object|null}
 */
export function buildRunActivity(run, childRuns = []) {
  if (!run) return null;
  const activity = {};

  const toolActivity = storedToolActivity(run);
  if (toolActivity) activity.toolActivity = toolActivity;
  if (run.searchSummary) activity.searchSummary = { ...run.searchSummary, searching: false };
  if (run.skills?.length) activity.activeSkills = run.skills;
  if (run.knowledgeScope?.projects?.length) activity.knowledgeScope = run.knowledgeScope;
  if (run.guardrailNotices?.length) activity.guardrailNotices = run.guardrailNotices;

  let steps = [];
  for (const workflowRun of [run, ...(childRuns || [])]) {
    const result = workflowResultOf(workflowRun);
    const own = buildWorkflowSteps(workflowRun);
    // Each workflow settles its own steps. One that never reported a result
    // (the run was stopped or failed around it) did not leave a step running,
    // whatever another workflow of the same turn reported.
    steps = [
      ...steps,
      ...(result
        ? settleWorkflowSteps(own, result.status)
        : own.map(s => (s.status === 'running' ? { ...s, status: 'stopped' } : s)))
    ];
    if (result) {
      activity.workflowResult = result;
      if (!activity.outputFormat) {
        activity.outputFormat = workflowRun.meta.extra.workflow.outputFormat || 'markdown';
      }
    }
  }
  if (steps.length) activity.workflowSteps = steps;
  const planRunId = planRunIdOf(run, childRuns);
  if (planRunId) activity.planRunId = planRunId;

  return Object.keys(activity).length ? activity : null;
}
