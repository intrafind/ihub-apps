// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Counts how the runs of agents end and what people refuse them, as usage
 * records (`usage/usageRecorder.js`): the tracking switch, the tracking mode
 * and the retention of the usage data hold for them too.
 *
 * @module services/agents/agentRunCount
 */
import { getRunSummaryRepository } from '../runtime/RunSummaryRepository.js';
import runLog from '../loop/RunLog.js';
import logger from '../../utils/logger.js';
import { recordAgentRejection, recordAgentRun } from '../usage/usageRecorder.js';
import { isAgentsEnabled } from './agentAccess.js';
import { categoryOfFailedRun, isCountedRun } from './agentProblems.js';
import { runAgentIdOf } from './runAgentRef.js';

const END_OF_STATE = Object.freeze({
  no_change: 'nothing',
  blocked: 'person',
  needs_attention: 'person'
});

/**
 * How a run ended, for the count; null for one that only waits.
 *
 * @param {string} status - Of the run's end on the ledger.
 * @param {{endState: string, continues?: boolean}|null} named - The end the agent named.
 * @returns {string|null} One of `AGENT_RUN_ENDS` (`usage/callRecord.js`)
 */
export function endOfRun(status, named) {
  if (status === 'paused') return null;
  if (status === 'aborted') return 'stopped';
  if (named?.continues === true) return 'continued';
  if (status !== 'completed') return 'failed';
  return END_OF_STATE[named?.endState] || 'done';
}

/**
 * Count a run of an agent that ended.
 *
 * @param {{agentId: string, kind: string, parentRunId?: string|null, status: string,
 *   failureCode?: string|null, at: string}} run
 * @param {Object|null} named - The end the agent named (`agentRunEnd.js`).
 * @returns {Promise<void>}
 */
export async function countRunEnd({ agentId, status, failureCode, at, ...run }, named) {
  const end = isCountedRun(run) ? endOfRun(status, named) : null;
  if (!end) return;
  await recordAgentRun({
    agentId,
    end,
    cause: end === 'failed' ? categoryOfFailedRun({ status, failureCode }) : null,
    ts: at
  });
}

async function countRejection({ kind, answer, runId }) {
  if (kind !== 'approval' || answer?.decision !== 'reject' || !runId) return;
  if (!isAgentsEnabled()) return;
  const run = runLog.getRunMeta(runId) || (await getRunSummaryRepository().get(runId));
  await recordAgentRejection({ agentId: runAgentIdOf(run?.refs || {}) });
}

/**
 * Count what a person refuses an agent. Each answer is told by the process
 * that took it, so nothing counts twice.
 *
 * @param {import('node:events').EventEmitter} interactions
 */
export function countRejectedApprovals(interactions) {
  interactions.on('answered', interaction => {
    void countRejection(interaction).catch(error =>
      logger.warn('A refused approval was not counted', {
        component: 'AgentRunCount',
        error: error.message
      })
    );
  });
}
