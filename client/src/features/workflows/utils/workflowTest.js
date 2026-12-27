// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the test panel of the workflow editors needs to know about a workflow.
 *
 * @module features/workflows/utils/workflowTest
 */
import { WEB_SEARCH_TOOL } from '../editor/steps/stepCatalog';

/** The id the server gives a test of a workflow that was never saved. */
export const UNSAVED_WORKFLOW_ID = 'unsaved-draft';

/** Tools of an Agent step that only read public pages, or only ask the person. */
const HARMLESS_TOOLS = new Set([WEB_SEARCH_TOOL, 'ihub:ask_user']);

/**
 * The steps that can reach a connected system in a test. The server asks
 * before an Action step does; an Agent step uses its tools without asking.
 *
 * @param {Object} workflow
 * @returns {{asking: Object[], unasked: Object[]}}
 */
export function stepsThatAct(workflow) {
  const steps = Array.isArray(workflow?.steps) ? workflow.steps : [];
  return {
    asking: steps.filter(step => step.kind === 'action'),
    unasked: steps.filter(
      step =>
        step.kind === 'agent-step' && (step.tools || []).some(tool => !HARMLESS_TOOLS.has(tool))
    )
  };
}

/** What decides how a run goes: a changed name or trigger does not make a test out of date. */
export function testedShapeOf(workflow) {
  return JSON.stringify([
    workflow?.steps || [],
    workflow?.results || null,
    workflow?.config || null
  ]);
}

/** Whether an execution is a test run (the engine marks it). */
export function isTestExecution(state) {
  return state?.data?._workflow?.test === true;
}
