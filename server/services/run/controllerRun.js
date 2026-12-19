// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The controlling run of a new-engine workflow execution (#3788, #3772).
 *
 * Every execution of the new engine is one run from its first event: the run
 * id is the execution id, and the run has one ledger. The plan route, "run
 * again" and the claim rules address it; later pull requests add the model
 * segments of Agent steps to it (`RunService.runSegment`).
 *
 * @module services/run/controllerRun
 */
import defaultRunLog from '../loop/RunLog.js';
import logger from '../../utils/logger.js';

/**
 * Start the controlling run of an execution on the ledger. Never throws: the
 * ledger must not break an execution.
 *
 * @param {string} executionId - Also the run id.
 * @param {Object|null} principal - Who the execution acts as.
 * @param {Object} [options]
 * @param {string} [options.workflowId]
 * @param {string} [options.definitionHash] - `sha256:` of the definition the run executes.
 * @param {boolean} [options.planned] - A run that writes its own plan (`refs.planned`).
 * @param {{chatId?: string, appId?: string}} [options.chat] - The chat it belongs to.
 * @param {{type: string, source?: string}} [options.trigger] - What started it.
 * @param {string} [options.language]
 * @param {Object} [options.runLog] - The ledger (default the shared RunLog).
 * @returns {Promise<{runId: string}>}
 */
export async function startControllerRun(executionId, principal, options = {}) {
  const runLog = options.runLog || defaultRunLog;
  try {
    await runLog.startRun({
      runId: executionId,
      kind: 'workflow',
      user: principal || null,
      trigger: options.trigger || { type: 'user' },
      refs: {
        executionId,
        engine: 'v2',
        ...(options.workflowId ? { workflowId: String(options.workflowId) } : {}),
        ...(options.definitionHash ? { definitionHash: String(options.definitionHash) } : {}),
        ...(options.planned === true ? { planned: true } : {}),
        ...(options.chat?.chatId ? { chatId: String(options.chat.chatId) } : {}),
        ...(options.chat?.appId ? { appId: String(options.chat.appId) } : {})
      },
      ...(options.language ? { language: String(options.language) } : {})
    });
  } catch (error) {
    logger.warn('The controlling run of an execution could not be started on the ledger', {
      component: 'ControllerRun',
      executionId,
      error: error.message
    });
  }
  return { runId: executionId };
}
