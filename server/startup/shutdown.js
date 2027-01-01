// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import logger from '../utils/logger.js';
import { getShutdownExitCode } from '../utils/processRestart.js';
import { stopChatRetentionSweep } from '../services/chat/chatRetention.js';
import { stopOwnerlessAgentSweep } from '../services/agents/agentOwnership.js';
import { stopOwnerlessUserWorkflowSweep } from '../services/userWorkflows/userWorkflowOwnership.js';
import { stopNotificationRetentionSweep } from '../services/notifications/notificationRetention.js';
import { stopProjectRetentionSweep } from '../services/projects/projectRetention.js';
import { stopWorkflowStateRetention } from '../services/workflow/workflowRetention.js';
import conversationStateManager from '../services/integrations/ConversationStateManager.js';
import { shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { shutdownTelemetry } from '../telemetry.js';

/**
 * Flush and stop everything a worker owns, then exit. Registered for SIGTERM and
 * SIGINT by {@link startWorker}.
 */
export async function shutdown() {
  // Telemetry flushes first and alongside the rest, within its own budget: it
  // used to run last, after the waits below, and the primary's 5 s force-exit
  // cut it off, losing the last export interval of every rollout.
  const telemetryFlushed = shutdownTelemetry({ timeoutMs: 1500 });
  // Stop the scheduler first, so no new run starts while the rest shuts down.
  try {
    const { stopScheduler } = await import('../services/scheduler/index.js');
    stopScheduler();
  } catch {
    // The scheduler may not have started
  }
  // Background sub-agents end with what they have and report to their chat,
  // within their own budget and alongside the run executor's shutdown.
  const subAgentsEnded = import('../services/delegation/childRun.js')
    .then(({ endBackgroundAtShutdown }) => endBackgroundAtShutdown())
    .catch(error => {
      logger.error('Could not end the background sub-agents', {
        component: 'Server',
        error: error?.message
      });
    });
  // The run executor stops claiming, aborts the runs it holds and lets each
  // write its end once it has returned; a run that does not return within
  // the grace is settled after this process ended (RunExecutor.js).
  try {
    const { shutdownRunExecutor } = await import('../services/run/jobs/RunExecutor.js');
    await shutdownRunExecutor();
  } catch (error) {
    logger.error('Could not stop the run executor', { component: 'Server', error: error?.message });
  }
  await subAgentsEnded;
  // Stop all workflow triggers before shutdown
  try {
    const { resetTriggerManager } = await import('../services/workflow/triggers/TriggerManager.js');
    resetTriggerManager();
  } catch {
    // Triggers may not have been initialized
  }
  // Flush any buffered audit entries so we don't lose them on shutdown.
  try {
    const { flushAuditLog } = await import('../services/AuditLogService.js');
    await flushAuditLog();
  } catch {
    // Audit flush failures are logged within the service
  }
  // The entries of agents' changes still being written.
  try {
    const { settleAgentToolCallRecords } = await import('../services/run/runAudit.js');
    await settleAgentToolCallRecords();
  } catch {
    // A failed write is logged and counted where it happened
  }
  // Stop the retention sweeps before storage goes away, so a tick cannot
  // start against a provider that is being torn down.
  stopChatRetentionSweep();
  stopProjectRetentionSweep();
  stopNotificationRetentionSweep();
  stopOwnerlessAgentSweep();
  stopOwnerlessUserWorkflowSweep();
  import('../services/projects/bootstrap.js')
    .then(({ shutdownProjects }) => shutdownProjects())
    .catch(() => {});
  stopWorkflowStateRetention();
  // The extraction threads: a file read in flight is dropped with the process.
  try {
    const { shutdownExtractionPool } = await import('../services/projects/extractionPool.js');
    await shutdownExtractionPool();
  } catch {
    // The pool may never have been loaded
  }
  try {
    const { shutdownSearchPool } = await import('../services/knowledge/searchPool.js');
    await shutdownSearchPool();
  } catch {
    // The pool may never have been loaded
  }
  // Conversation state coalesces its writes on a timer to keep document I/O
  // off the streaming path; drain what is still buffered, or a chat resumes
  // after the restart threaded onto a stale parent message.
  await conversationStateManager.flush();
  // Usage records and quota counts wait in memory for their next flush;
  // write them now rather than losing up to one flush interval.
  // Each flush on its own, so a failed usage write cannot cost quota counts.
  try {
    const { flushQueue } = await import('../services/UsageEventLog.js');
    await flushQueue();
  } catch (error) {
    logger.error('Could not flush usage records on shutdown', {
      component: 'Server',
      error: error?.message
    });
  }
  try {
    const { flushGuardrailEvents } = await import('../services/guardrails/guardrailEvents.js');
    await flushGuardrailEvents();
  } catch (error) {
    logger.error('Could not flush guardrail events on shutdown', {
      component: 'Server',
      error: error?.message
    });
  }
  try {
    const { getQuotaLedger } = await import('../services/quota/QuotaLedger.js');
    await getQuotaLedger().flush();
  } catch (error) {
    logger.error('Could not flush usage-limit counters on shutdown', {
      component: 'Server',
      error: error?.message
    });
  }
  // Provenance records wait in memory while a write of the same hash runs;
  // write them now, within a budget like the evidence records below.
  try {
    const { getProvenanceStore } = await import('../services/provenance/ProvenanceStore.js');
    await Promise.race([
      getProvenanceStore().flush(),
      new Promise(r => setTimeout(r, 2000).unref())
    ]);
  } catch (error) {
    logger.error('Could not flush provenance records on shutdown', {
      component: 'Server',
      error: error?.message
    });
  }
  // Evidence records of answers stored just before the signal are written in
  // the background; let them land before storage closes, within a budget
  // (the force-exit timer bounds the whole shutdown anyway).
  try {
    const { evidenceWritesSettled } = await import('../services/chat/ChatEvidenceRepository.js');
    await Promise.race([evidenceWritesSettled(), new Promise(r => setTimeout(r, 2000).unref())]);
  } catch (error) {
    logger.error('Could not wait for evidence records on shutdown', {
      component: 'Server',
      error: error?.message
    });
  }
  // Flush buffered storage writes (chat documents, append-log entries) and
  // release the provider's handles before the process goes away.
  await shutdownStorageBootstrap();
  await telemetryFlushed;
  process.exit(getShutdownExitCode());
}
