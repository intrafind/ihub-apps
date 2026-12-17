// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The plan of a new-engine execution (#3788): the steps of the definition the
 * run executes, each with its title, its place and its status. The plan route
 * (`GET /api/runs/{runId}/plan`) and the execution page show it.
 *
 * @module services/workflow/v2/plan
 */
import { dependenciesOfStep } from '../../../validators/workflowStepSchemaV2.js';
import { getStepKind } from './steps/index.js';

/** The statuses a step can have in the state of an execution. */
export const STEP_STATUS = Object.freeze({
  PENDING: 'pending',
  RUNNING: 'running',
  WAITING: 'waiting',
  COMPLETED: 'completed',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  /**
   * A step that may change something was in flight when its server stopped:
   * whether it took effect is not known, and the engine does not run it again.
   */
  UNKNOWN: 'unknown'
});

/**
 * Step id to the id of the Branch that routes to it.
 *
 * @param {Object[]} steps
 * @returns {Map<string, string>}
 */
export function branchMapOf(steps = []) {
  const branchOf = new Map();
  for (const step of steps) {
    if (step.kind !== 'branch') continue;
    for (const target of [...(step.ifTrue || []), ...(step.ifFalse || [])]) {
      if (!branchOf.has(target)) branchOf.set(target, step.id);
    }
  }
  return branchOf;
}

/** A localized text in the reader's language, else English, else the first one. */
function localized(text, language) {
  if (typeof text === 'string') return text;
  if (!text || typeof text !== 'object') return null;
  return text[language] || text.en || Object.values(text)[0] || null;
}

/**
 * The title of a step: its own, else the title of its kind.
 *
 * @param {Object} step
 * @param {string} [language]
 * @returns {string}
 */
export function stepTitleOf(step, language = 'en') {
  return (
    localized(step.title, language) || localized(getStepKind(step.kind)?.title, language) || step.id
  );
}

/**
 * The plan of an execution.
 *
 * @param {Object} record - The definition record (`DefinitionStore.get`).
 * @param {Object|null} state - The execution state.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @returns {{revision: number, definitionHash: string, locked: boolean, steps: Object[]}}
 */
export function planOf(record, state, { language = 'en' } = {}) {
  const steps = record.definition?.steps || [];
  const branchOf = branchMapOf(steps);
  const known = new Set(steps.map(step => step.id));
  return {
    revision: record.revision,
    definitionHash: record.definitionHash,
    locked: record.source?.locked !== false,
    steps: steps.map(step => ({
      id: step.id,
      kind: step.kind,
      title: stepTitleOf(step, language),
      // A body step runs once per item: it shows the status of its For each.
      status: state?.steps?.[step.parent ?? step.id]?.status || STEP_STATUS.PENDING,
      parent: step.parent ?? null,
      after: [...dependenciesOfStep(step, branchOf)].filter(id => known.has(id))
    }))
  };
}
