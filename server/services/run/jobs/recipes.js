// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a job's recipe turns into when it runs: the host that builds the run
 * (its `RunSpec`, through `assemble/fromApp.js`) and drives it, and how the
 * end of the job is recorded where the user sees it (#3777).
 *
 * A recipe holds ids only (`JobStore.recipeOf`); its `source` names the host.
 * A host is
 *
 *     {
 *       execute({ head, handle, principal, signal, executor }) → outcome,
 *       onEnded(head, { state, code, message }),   // ended without the host
 *       onPaused(head, { code, message }, executor) // a claim paused it
 *       principalRefreshFor(head) → { id, groups, capturedAt } | null
 *                                                   // optional: the principal's
 *                                                   // newest groups, for every claim
 *     }
 *
 * where an outcome is `{ state: 'done'|'failed'|'cancelled', code }`, or
 * `{ wait: { kind, id } }` for a run that waits (an approval). `signal`
 * aborts the run: a stop request, or the server shutting down.
 *
 * Four sources exist: a scheduled run (`scheduledTask`), the turn of a kept
 * chat (`app`, `services/chat/chatTurnJob.js`), the turn an event wakes in a
 * chat (`event`, `services/followups/followUpTurn.js`) and an execution of the
 * new workflow engine (`workflow`, `services/workflow/v2/engine.js`).
 * A fifth translates an uploaded file (`translation`, `services/translation/translationJob.js`).
 * A sixth writes an export of chats (`chatExport`, `services/chatExport/chatExportJob.js`).
 * A seventh works through a case file (`investigation`, `services/investigation/investigationJob.js`).
 * Sub-agents follow.
 *
 * @module services/run/jobs/recipes
 */
import logger from '../../../utils/logger.js';
import runLog from '../../loop/RunLog.js';
import { jobRunIdOf } from '../../scheduler/tasks/taskModel.js';
import { CHAT_EXPORT_SOURCE } from '../../chatExport/chatExportSettings.js';
import { INVESTIGATION_SOURCE } from '../../investigation/investigationSettings.js';

const COMPONENT = 'RunRecipes';

/** The source of a scheduled run's recipe. */
export const SCHEDULED_TASK_SOURCE = 'scheduledTask';

/** The kind of a scheduled run's job. */
export const SCHEDULED_TASK_KIND = 'scheduled';

const hosts = new Map();

/**
 * Register the host of a recipe source (tests register their own).
 *
 * @param {string} source
 * @param {Object} host
 * @returns {() => void} Unregister
 */
export function registerRecipe(source, host) {
  const before = hosts.get(source);
  hosts.set(source, host);
  return () => {
    if (before) hosts.set(source, before);
    else hosts.delete(source);
  };
}

/** The host of a job, or null for a source nothing runs. */
export function recipeFor(head) {
  return hosts.get(head?.recipe?.source) || null;
}

/** The task run statuses and the job end states they are. */
const RUN_STATE = Object.freeze({
  succeeded: 'done',
  failed: 'failed',
  skipped: 'cancelled',
  cancelled: 'cancelled'
});

/**
 * The outcome of a scheduled run as the job records it.
 *
 * @param {Object|null} run - The run document as `executeTaskRun` left it
 * @returns {Object}
 */
export function outcomeOfTaskRun(run) {
  if (!run) return { state: 'cancelled', code: 'TASK_DELETED' };
  // Stopped for a shutdown and put back: the next process continues it.
  if (run.released === true) return { release: true };
  if (run.status === 'awaiting_approval') {
    return {
      wait: {
        kind: 'approval',
        ...(run.approval?.interactionId ? { id: String(run.approval.interactionId) } : {})
      }
    };
  }
  if (run.status === 'waiting_for_model') return { wait: { kind: 'model' } };
  const state = RUN_STATE[run.status];
  if (!state) return { state: 'cancelled', code: 'NOT_STARTED' };
  return {
    state,
    code: run.reason?.code || (state === 'done' ? 'DONE' : 'RUN_FAILED'),
    // A call whose outcome is unknown: the job records what it needs (ids only).
    ...(Array.isArray(run.needs) && run.needs.length > 0 ? { needs: run.needs } : {})
  };
}

/** The status a task run gets when its job ended without the host. */
function runStatusOf(state) {
  if (state === 'done') return 'succeeded';
  if (state === 'cancelled') return 'cancelled';
  return 'failed';
}

/**
 * The host of a scheduled run: one headless turn of the task's app
 * (`taskExecution.js`).
 *
 * @param {Object} [options]
 * @param {() => Object} [options.deps] - What `executeTaskRun` is given beside the abort
 *   signal (tests pass a scripted chat service); default nothing
 * @returns {Object} The host
 */
export function createScheduledTaskHost({ deps = () => ({}) } = {}) {
  return Object.freeze({
    async execute({ head, signal, resume }) {
      const { executeTaskRun } = await import('../../scheduler/tasks/taskExecution.js');
      const run = await executeTaskRun(
        { taskId: head.recipe.taskId, runId: head.recipe.taskRunId },
        {
          ...deps(),
          signal,
          // Picked up after a restart: the run continues from its journal.
          ...(resume ? { resume } : {}),
          releasable: head.resumable === true
        }
      );
      // Still `running`, and not put back: a run in progress that could not be
      // continued (it ran before resume existed). It ends as interrupted.
      if (run?.status === 'running' && run.released !== true) {
        const { closeTaskRun } = await import('../../scheduler/tasks/taskExecution.js');
        const { describeEndState } = await import('./claim.js');
        await closeTaskRun(head.recipe.taskId, head.recipe.taskRunId, {
          status: 'failed',
          code: 'INTERRUPTED',
          message: describeEndState('INTERRUPTED')
        });
        return { state: 'failed', code: 'INTERRUPTED' };
      }
      return outcomeOfTaskRun(run);
    },

    async onEnded(head, { state, code, message }) {
      const { closeTaskRun } = await import('../../scheduler/tasks/taskExecution.js');
      await closeTaskRun(head.recipe.taskId, head.recipe.taskRunId, {
        status: runStatusOf(state),
        code,
        message
      });
    },

    async onPaused(head, { code, message }, executor) {
      // A scheduled run does not wait for its owner to sign in: the run is
      // skipped and the task pauses with the reason, until the next sign-in
      // resumes it (`principalRefresh.js`).
      await executor.cancel(head.runId, { by: 'system', code });
      const { pauseTaskForSignIn } = await import('../../scheduler/tasks/taskExecution.js');
      await pauseTaskForSignIn(head.recipe.taskId, head.recipe.taskRunId, { code, message });
    },

    async principalRefreshFor(head) {
      // The owner's sign-ins refresh the task's snapshot, not the job: a job
      // held past the owner age (a full pool, a wait) is judged by the task.
      const [{ getScheduledTaskRepository }, { principalRefreshOf }] = await Promise.all([
        import('../../scheduler/tasks/ScheduledTaskRepository.js'),
        import('../../scheduler/tasks/taskSource.js')
      ]);
      const task = await getScheduledTaskRepository().getTask(head.recipe.taskId);
      return principalRefreshOf(task, { head });
    }
  });
}

/** The host every scheduled run's job runs with. */
export const scheduledTaskHost = createScheduledTaskHost();

registerRecipe(SCHEDULED_TASK_SOURCE, scheduledTaskHost);

/** The source of a chat turn's recipe: `{ source: 'app', appId, chatId, messageId }`. */
export const APP_TURN_SOURCE = 'app';

/**
 * The host of a chat turn's job: the turn is rebuilt from its stored question
 * and the turn snapshot on it (`prepareTurn`) and run (`runPreparedTurn`).
 */
export const appTurnHost = Object.freeze({
  async execute(params) {
    const { executeChatTurnJob } = await import('../../chat/chatTurnJob.js');
    return executeChatTurnJob(params);
  },

  async onEnded(head, end) {
    const { chatTurnJobEnded } = await import('../../chat/chatTurnJob.js');
    await chatTurnJobEnded(head, end);
  },

  async onPaused(head, { code }, executor) {
    // A person's turn never waits for a sign-in: the person is there. A claim
    // that would pause it ends it instead.
    await executor.cancel(head.runId, { by: 'system', code });
    const { chatTurnJobEnded } = await import('../../chat/chatTurnJob.js');
    await chatTurnJobEnded(head, { state: 'cancelled', code });
  }
});

registerRecipe(APP_TURN_SOURCE, appTurnHost);

/** The source of a new-engine workflow execution's recipe: `{ source: 'workflow', executionId }`. */
export const WORKFLOW_SOURCE = 'workflow';

/** The kind of a new-engine workflow execution's job. */
export const WORKFLOW_JOB_KIND = 'workflow';

/** The engine that runs a workflow job, loaded on demand (it is not loaded by a process that runs none). */
async function defaultWorkflowEngine() {
  const { getWorkflowEngineV2 } = await import('../../workflow/v2/engine.js');
  return getWorkflowEngineV2();
}

/**
 * The host of a new-engine workflow execution: the engine runs the execution
 * as the holder of its job, with the step state of the holder's epoch
 * (`services/workflow/v2/stepState.js`). A pickup or a takeover continues it;
 * a step that may have changed something and was in flight ends it as needs
 * attention.
 *
 * @param {Object} [options]
 * @param {() => Promise<Object>} [options.engine] - The engine (tests pass one per worker)
 * @returns {Object} The host
 */
export function createWorkflowHost({ engine = defaultWorkflowEngine } = {}) {
  return Object.freeze({
    async execute({ head, handle, principal, signal, resume }) {
      const { currentHold } = await import('./fencing.js');
      return (await engine()).runJob(head.recipe.executionId, {
        epoch: handle.epoch,
        hold: currentHold(),
        signal,
        resume: resume ?? null,
        // Rebuilt by the executor against today's groups: a step that reads
        // or changes another system acts with these rights.
        principal: principal ?? null
      });
    },

    async onEnded(head, end) {
      await (await engine()).jobEnded(head.recipe.executionId, end);
    },

    async onPaused(head, { code, message }, executor) {
      // A person's workflow does not wait for a sign-in: the run ends instead,
      // as a chat turn does.
      await executor.cancel(head.runId, { by: 'system', code });
      await (
        await engine()
      ).jobEnded(head.recipe.executionId, {
        state: 'cancelled',
        code,
        message
      });
    }
  });
}

/** The host every new-engine workflow execution's job runs with. */
export const workflowHost = createWorkflowHost();

registerRecipe(WORKFLOW_SOURCE, workflowHost);

/**
 * The source of the turn an event wakes in a chat:
 * `{ source: 'event', appId, chatId, eventId, modelId? }`.
 */
export const EVENT_TURN_SOURCE = 'event';

/**
 * The host of a woken chat turn (a follow-up that came due): the turn is
 * rebuilt from the chat and the stored event (`followups/followUpTurn.js`).
 */
export const eventTurnHost = Object.freeze({
  async execute(params) {
    const { executeFollowUpJob } = await import('../../followups/followUpTurn.js');
    return executeFollowUpJob(params);
  },

  async onEnded(head, end) {
    const { followUpJobEnded } = await import('../../followups/followUpTurn.js');
    await followUpJobEnded(head, end);
  },

  async onPaused(head, end, executor) {
    const { followUpTurnHost } = await import('../../followups/followUpTurn.js');
    await followUpTurnHost.onPaused(head, end, executor);
  }
});

registerRecipe(EVENT_TURN_SOURCE, eventTurnHost);

/** The source of a translation's recipe: `{ source: 'translation', translationId, appId, modelId }`. */
export const TRANSLATION_SOURCE = 'translation';

/** The host of the translation of an uploaded file. */
export const translationHost = Object.freeze({
  async execute(params) {
    const { executeTranslationJob } = await import('../../translation/translationJob.js');
    return executeTranslationJob(params);
  },

  async onEnded(head, end) {
    const { translationJobEnded } = await import('../../translation/translationJob.js');
    await translationJobEnded(head, end);
  },

  async onPaused(head, { code }, executor) {
    // The person starts it again after signing in; what is translated is kept.
    await executor.cancel(head.runId, { by: 'system', code });
    const { translationJobEnded } = await import('../../translation/translationJob.js');
    await translationJobEnded(head, { state: 'cancelled', code });
  }
});

registerRecipe(TRANSLATION_SOURCE, translationHost);

/** The host of an export of chats: `{ source: 'chatExport', exportId }`. */
export const chatExportHost = Object.freeze({
  async execute(params) {
    const { executeChatExportJob } = await import('../../chatExport/chatExportJob.js');
    return executeChatExportJob(params);
  },

  async onEnded(head, end) {
    const { chatExportJobEnded } = await import('../../chatExport/chatExportJob.js');
    await chatExportJobEnded(head, end);
  }
});

registerRecipe(CHAT_EXPORT_SOURCE, chatExportHost);

/** The host of a case file's run: `{ source: 'investigation', investigationId, modelId }`. */
export const investigationHost = Object.freeze({
  async execute(params) {
    const { executeInvestigationJob } = await import('../../investigation/investigationJob.js');
    return executeInvestigationJob(params);
  },

  async onEnded(head, end) {
    const { investigationJobEnded } = await import('../../investigation/investigationJob.js');
    await investigationJobEnded(head, end);
  },

  async onPaused(head, { code }, executor) {
    // The person starts it again after signing in.
    await executor.cancel(head.runId, { by: 'system', code });
    const { investigationJobEnded } = await import('../../investigation/investigationJob.js');
    await investigationJobEnded(head, { state: 'cancelled', code });
  }
});

registerRecipe(INVESTIGATION_SOURCE, investigationHost);

/**
 * The job of a scheduled run: one per run document, under an id derived from
 * the task and the run, so a run submitted twice (two due-finders, a restart)
 * is one job.
 *
 * @param {string} taskId
 * @param {string} runId - The run document's id
 * @returns {string}
 */
export function scheduledJobRunId(taskId, runId) {
  return jobRunIdOf(taskId, runId);
}

/**
 * The spec a scheduled run is submitted with.
 *
 * An owner snapshot without `capturedAt` (written by an earlier version, and
 * not yet given the time of the first start) counts from now: the same rule
 * as `ownerPrincipal.isOwnerSnapshotStale`, which does not judge it, so no
 * run pauses at the upgrade for the age of a task's last edit.
 *
 * @param {Object} task - The task document
 * @param {Object} run - The run document
 * @param {Object} [options]
 * @param {number} [options.now] - ms
 * @param {boolean} [options.resumable] - Whether a restart continues the run; default: when
 *   the run ledger records it (`RunLog.isEnabled`)
 * @param {string|null} [options.actsAs] - `agent` when it runs as the agent's own identity
 *   (`agents/runAgent.js` `scheduledActsAs`)
 * @returns {Object} For `RunExecutor.submit`
 */
export function scheduledRunSpec(task, run, { now = Date.now(), resumable, actsAs } = {}) {
  const owner = task.owner || {};
  const capturedAt = owner.capturedAt || new Date(now).toISOString();
  return {
    runId: run.jobRunId || scheduledJobRunId(task.id, run.id),
    kind: SCHEDULED_TASK_KIND,
    origin: 'schedule',
    // The app, the model and the tools are checked by the run itself, as the
    // owner (`taskExecution.js`): a lost app skips the run and pauses the task,
    // which a refused claim would not. The claim checks whom it runs as.
    recipe: {
      source: SCHEDULED_TASK_SOURCE,
      taskId: task.id,
      taskRunId: run.id
    },
    principalRef: {
      type: 'user',
      id: String(owner.userId || task.ownerId),
      authMode: owner.authMode || null,
      provider: owner.provider || null,
      groups: Array.isArray(owner.groups) ? owner.groups : [],
      recorded: owner.recorded === true,
      capturedAt
    },
    principal: { id: owner.userId || task.ownerId, groups: owner.groups || [] },
    ownerId: task.ownerId,
    agentId: run.agentId || null,
    actsAs: actsAs || null,
    pool: 'unattended',
    model: task.modelId || null,
    // Continued after a restart from what the run ledger recorded.
    resumable: typeof resumable === 'boolean' ? resumable : runLog.isEnabled() === true
  };
}

/** Log a host failure without failing the caller. */
export function reportHostFailure(what, runId, error) {
  logger.warn(`The host of a run could not ${what}`, {
    component: COMPONENT,
    runId,
    error: error?.message
  });
}

export default recipeFor;
