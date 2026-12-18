// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The executors of the step kinds that run so far. A kind of the registry
 * (`./index.js`) without an executor can be saved but not run: a run that
 * reaches it fails with `STEP_NOT_AVAILABLE`.
 *
 * @module services/workflow/v2/steps/executors
 */
import { runActionStep } from './ActionStep.js';
import { runAgentStep } from './AgentStep.js';
import { runAskPersonStep } from './AskPersonStep.js';
import { runBranchStep } from './BranchStep.js';
import { runCheckStep } from './CheckStep.js';
import { runExtractStep } from './ExtractStep.js';
import { runFindDocumentsStep } from './FindDocumentsStep.js';
import { runStartStep } from './StartStep.js';
import { runWriteResultStep } from './WriteResultStep.js';

const EXECUTORS = Object.freeze({
  start: runStartStep,
  'agent-step': runAgentStep,
  'find-documents': runFindDocumentsStep,
  extract: runExtractStep,
  check: runCheckStep,
  'ask-person': runAskPersonStep,
  branch: runBranchStep,
  action: runActionStep,
  'write-result': runWriteResultStep
});

/**
 * The executor of a step kind, or null when it does not run yet.
 *
 * @param {string} kind
 * @returns {Function|null}
 */
export function executorFor(kind) {
  return Object.hasOwn(EXECUTORS, kind) ? EXECUTORS[kind] : null;
}
