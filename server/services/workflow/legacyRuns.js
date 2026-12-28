// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs of the old workflow engine that were not finished when it was removed
 * (#3784).
 *
 * No engine continues a run on nodes and edges any more. A starting server
 * therefore ends every one that is not finished (running, pending, or waiting
 * for a person) as failed with the reason {@link WORKFLOW_FORMAT_REMOVED},
 * before it resumes interrupted runs. The question or approval such a run
 * waited on leaves the list of pending interactions. What the run stored so far
 * stays readable until its retention ends.
 *
 * A question of such a run that is answered before that is refused, and stays
 * open until its run is ended ({@link refuseLegacyAnswers}).
 *
 * Runs of the removed Agent Factory are runs of the old engine too; they are
 * cancelled first, with their own reason (`agentFactoryRuns.js`).
 *
 * @module services/workflow/legacyRuns
 */
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import interactionService from '../loop/InteractionService.js';
import runLog from '../loop/RunLog.js';
import { getExecutionRegistry } from './ExecutionRegistry.js';
import { WorkflowStatus } from './StateManager.js';
import { getWorkflowStateRepository, workflowStateOwnerId } from './WorkflowStateRepository.js';
import { isHeldByAnotherWorker } from './orphanSweeper.js';
import { isSchedulerOwner } from './triggers/schedulerLock.js';
import { isV2State } from './v2/engine.js';

const COMPONENT = 'LegacyWorkflowRuns';

/** The reason an unfinished run of the old engine ends with. */
export const WORKFLOW_FORMAT_REMOVED = 'WORKFLOW_FORMAT_REMOVED';

/** What the run's page says about it. */
const MESSAGE =
  'This run used the old workflow engine, which was removed. It cannot continue. Build the workflow again with steps and start it again.';

/**
 * Whether an interaction is one a run of the old engine waits on: such a run
 * paused at a checkpoint and the interaction names it. No other interaction
 * does; a question of an MCP server is answered on its own path.
 *
 * @param {Object|null|undefined} interaction
 * @returns {boolean}
 */
export function isCheckpointInteraction(interaction) {
  const source = interaction?.source;
  if (!source || source.mcpElicitation) return false;
  return [source.checkpointId, source.executionId].every(
    id => typeof id === 'string' && id.length > 0
  );
}

/** Take what the run waited on out of the pending interactions. */
async function cancelInteractions(executionId, interactions) {
  const pending = (await interactions.listPending()).filter(item => item.runId === executionId);
  for (const interaction of pending) await interactions.cancel(interaction.id, 'run_cancelled');
}

/** End the run on the ledger, unless it ended there already. */
async function endOnLedger(executionId, ledger) {
  if (await ledger.hasEnded(executionId)) return;
  await ledger.appendRecovered(
    executionId,
    RUN_LOG_EVENTS.RUN_END,
    {
      status: 'error',
      finishReason: 'error',
      error: { code: WORKFLOW_FORMAT_REMOVED, message: MESSAGE }
    },
    { kind: 'workflow' }
  );
}

/**
 * Refuse every answer to a question or approval a run of the old engine waits
 * on, before it is stored. A question of the new engine has no checkpoint and
 * passes.
 *
 * @param {import('../loop/InteractionService.js').InteractionService} [service]
 * @returns {() => void} unregister
 */
export function refuseLegacyAnswers(service = interactionService) {
  return service.onAnswer(async interaction => {
    if (!isCheckpointInteraction(interaction)) return;
    throw new ServiceError(
      'CONFLICT',
      'This run used the old workflow engine, which was removed. It cannot continue with an answer.',
      { details: { reason: WORKFLOW_FORMAT_REMOVED } }
    );
  });
}

/**
 * End every unfinished run of the old engine.
 *
 * Only the scheduler-lock owner does this, like the resume and the orphan
 * sweep it runs before: the execution records are shared by the workers.
 *
 * @param {Object} [params]
 * @param {import('./WorkflowStateRepository.js').WorkflowStateRepository} [params.repository]
 * @param {boolean} [params.requireSchedulerOwner=true]
 * @param {Object} [params.registry] - The execution registry.
 * @param {Object} [params.interactions] - The interaction service.
 * @param {Object} [params.ledger] - The run ledger.
 * @param {(executionId: string, state: Object) => boolean} [params.heldByAnotherWorker]
 * @returns {Promise<{ scanned: number, ended: string[], failed: string[] }>}
 */
export async function endLegacyExecutions({
  repository = null,
  requireSchedulerOwner = true,
  registry = getExecutionRegistry(),
  interactions = interactionService,
  ledger = runLog,
  heldByAnotherWorker = isHeldByAnotherWorker
} = {}) {
  if (requireSchedulerOwner && !isSchedulerOwner()) return { scanned: 0, ended: [], failed: [] };

  const store = repository || getWorkflowStateRepository();
  const { items, truncated } = await store.listActive();
  if (truncated) {
    logger.warn('Stopped scanning for runs of the old workflow engine at the cap', {
      component: COMPONENT,
      scanned: items.length
    });
  }

  const ended = [];
  const failed = [];
  for (const { executionId } of items) {
    try {
      const state = await store.read(executionId);
      if (!(await store.confirmActive(executionId, state)) || isV2State(state)) continue;
      // A server of the version before may still run it during a rolling update.
      if (heldByAnotherWorker(executionId, state)) continue;

      // First what depends on the run: once its state is final, no later start finds it.
      await cancelInteractions(executionId, interactions);
      await endOnLedger(executionId, ledger);

      const now = new Date().toISOString();
      const next = {
        ...state,
        status: WorkflowStatus.FAILED,
        completedAt: now,
        currentNodes: [],
        errors: [
          ...(state.errors || []),
          { type: WORKFLOW_FORMAT_REMOVED, message: MESSAGE, timestamp: now }
        ],
        history: [
          ...(state.history || []),
          {
            nodeId: null,
            type: 'workflow_failed',
            data: { reason: WORKFLOW_FORMAT_REMOVED },
            timestamp: now
          }
        ]
      };
      await store.write(executionId, next, { ownerId: workflowStateOwnerId(next) });
      ended.push(executionId);
      registry.updateStatus(executionId, WorkflowStatus.FAILED, { currentNode: null });
    } catch (error) {
      failed.push(executionId);
      logger.warn('A run of the old workflow engine could not be ended completely', {
        component: COMPONENT,
        executionId,
        code: error?.code || 'END_FAILED'
      });
    }
  }

  if (ended.length > 0) {
    logger.info('Ended the unfinished runs of the removed workflow engine', {
      component: COMPONENT,
      ended: ended.length,
      incomplete: failed.length
    });
  }
  return { scanned: items.length, ended, failed };
}
