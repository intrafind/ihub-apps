// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scheduler bootstrap — one call from `server.js` in every worker.
 *
 * Registers the job sources on the process-wide scheduler (workflow
 * schedule triggers, user scheduled tasks, follow-ups in chats), connects scheduled-run approvals
 * to the interaction service, and starts ticking. Every worker ticks; only
 * the scheduler-lock owner acts on a tick.
 *
 * @module services/scheduler
 */
import logger from '../../utils/logger.js';
import interactionService from '../loop/InteractionService.js';
import { startSchedulerLockHeartbeat } from '../workflow/triggers/schedulerLock.js';
import { getTriggerManager } from '../workflow/triggers/TriggerManager.js';
import { getScheduler, resetScheduler } from './SchedulerService.js';
import { WorkflowTriggerSource } from './workflowTriggerSource.js';
import { MailTriggerSource } from './mailTriggerSource.js';
import { ScheduledTaskSource } from './tasks/taskSource.js';
import { applyApprovalAnswer, applyApprovalExpiry } from './tasks/taskService.js';
import { FollowUpSource, setFollowUpSource } from '../followups/followUpFire.js';
import { ReportWakeSource, setReportWakeSource } from '../delegation/reportWake.js';
import { GoalContinuationSource, setGoalContinuationSource } from '../agents/goalContinuation.js';
import { AgentHealthSource } from '../agents/agentHealth.js';
import { onEventWritten } from '../run/events/eventAnnounce.js';

const COMPONENT = 'Scheduler';

let initialized = false;
let unregisterAnswer = null;
let expiredListener = null;
let unwatchEvents = null;

/**
 * Start the scheduler in this process. Idempotent.
 *
 * @returns {import('./SchedulerService.js').SchedulerService}
 */
export function initScheduler() {
  const scheduler = getScheduler();
  if (initialized) return scheduler;
  initialized = true;

  // The lock decides which process ticks. The TriggerManager starts the same
  // heartbeat once the workflow engine is attached; starting it here too
  // keeps scheduled tasks working when workflow initialization fails.
  startSchedulerLockHeartbeat();

  const workflowSource = new WorkflowTriggerSource();
  scheduler.registerSource(workflowSource);
  getTriggerManager().setScheduleSource(workflowSource);

  // New mail that starts a workflow (`mailTriggerSource.js`).
  scheduler.registerSource(new MailTriggerSource());

  scheduler.registerSource(new ScheduledTaskSource({ poke: () => scheduler.poke() }));

  // Follow-ups that came due wake their chat (`followups/followUpFire.js`).
  const followUps = new FollowUpSource({ poke: () => scheduler.poke() });
  setFollowUpSource(followUps);
  scheduler.registerSource(followUps);

  // Reports of background sub-agents wake their parent chat (`delegation/reportWake.js`).
  const reports = new ReportWakeSource({ poke: () => scheduler.poke() });
  setReportWakeSource(reports);
  scheduler.registerSource(reports);

  // A goal run that reached a limit goes on in a new run (`agents/goalContinuation.js`).
  const continuations = new GoalContinuationSource({ poke: () => scheduler.poke() });
  setGoalContinuationSource(continuations);
  scheduler.registerSource(continuations);

  // Agents that wait too long, did not start or show no sign of life (`agents/agentHealth.js`).
  scheduler.registerSource(new AgentHealthSource());

  // Events written on another worker reach the source that holds the lock.
  unwatchEvents = onEventWritten(written => {
    for (const source of [followUps, reports, continuations]) {
      source.noteWritten(written).catch(error =>
        logger.warn('An event written elsewhere could not be looked at', {
          component: COMPONENT,
          source: source.id,
          error: error.code || error.message
        })
      );
    }
  });

  // An approval of a scheduled run is answered on whichever worker got the
  // request (the run page, the chat, the generic answer endpoint): apply it
  // there, before the answer is stored, so a refused state change refuses
  // the answer too.
  unregisterAnswer = interactionService.onAnswer(interaction => applyApprovalAnswer(interaction));
  expiredListener = interaction => {
    applyApprovalExpiry(interaction).catch(error =>
      logger.warn('Could not fail a scheduled run whose approval expired', {
        component: COMPONENT,
        error: error.message
      })
    );
  };
  interactionService.on('expired', expiredListener);

  scheduler.start();
  logger.info('Scheduler started', {
    component: COMPONENT,
    sources: [...scheduler.sources.keys()]
  });
  return scheduler;
}

/** Stop the scheduler (shutdown). */
export function stopScheduler() {
  if (!initialized) return;
  initialized = false;
  unregisterAnswer?.();
  if (expiredListener) interactionService.off?.('expired', expiredListener);
  unregisterAnswer = null;
  expiredListener = null;
  unwatchEvents?.();
  unwatchEvents = null;
  setFollowUpSource(null);
  setReportWakeSource(null);
  setGoalContinuationSource(null);
  resetScheduler();
}

export { getScheduler };
