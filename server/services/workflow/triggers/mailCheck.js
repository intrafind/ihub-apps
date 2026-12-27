// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The mail trigger: a new mail in a mailbox starts the workflow, one run per
 * mail.
 *
 * iHub looks into the inbox at regular intervals (Microsoft offers no change
 * notifications for mail a person reaches through delegated shared access).
 * It looks with the Microsoft sign-in of the trigger's owner, the person the
 * run acts as, so a trigger never sees a mailbox its owner cannot open.
 *
 * What was handled is kept on the trigger's state as `mailCheck`:
 *
 * ```
 * { source,                       // integration and mailbox it belongs to
 *   since,                        // mail received before this never starts a run
 *   seen: [{ id, at }],           // mails handled within the overlap
 *   failing: { id, count }|null,  // the mail whose start failed last
 *   checkedAt, problem }          // for the editor and the admin overview
 * ```
 *
 * Mail received before the trigger was saved starts nothing. A mail is marked
 * as handled after its run started: a server that stops in between starts it
 * twice rather than never. Ids and times are kept, never a subject, an
 * address or text.
 *
 * @module services/workflow/triggers/mailCheck
 */
import logger from '../../../utils/logger.js';
import { withSpan } from '../../../telemetry/spans.js';
import { recordWorkflowMailCheck } from '../../../telemetry/metrics.js';
import { isIntegrationAuthRequired } from '../../integrations/auth/integrationAuthRequired.js';
import { isUnavailableError } from '../../integrations/oauthRefreshError.js';
import { OWN_MAILBOX, getOutlookMailInstallation } from '../../integrations/outlookMailConfig.js';
import { mayUseIntegration } from '../../integrations/integrationAccess.js';
import { currentUserWorkflowSettings } from '../../userWorkflows/userWorkflowSettings.js';
import { mailInput } from './mailInput.js';
import { mailSourceOf, newMailCheck } from './mailState.js';
import { MANUAL_PAUSE_REASONS } from './triggerStore.js';
import { adminTriggerRunner, personalTriggerRunner } from './triggerRunner.js';

const COMPONENT = 'WorkflowMailTrigger';

/** The most runs one look into a mailbox starts; the rest wait for the next look. */
export const MAX_MAILS_PER_CHECK = 10;
/** How far back a look reaches: a mail can arrive with an earlier time than one already handled. */
export const OVERLAP_MS = 15 * 60_000;
/** A mail whose run could not be started this often is left out, so it does not block the others. */
export const MAX_START_ATTEMPTS = 3;

/** Why a look into a mailbox failed, as the editor says it. */
export const MAIL_PROBLEMS = Object.freeze(['not_connected', 'no_access', 'unavailable']);

function problemOf(error) {
  if (error?.code === 'INTEGRATION_AUTH_REQUIRED' || isIntegrationAuthRequired(error)) {
    return 'not_connected';
  }
  const denied = ['MAIL_ACCESS_DENIED', 'MAILBOX_NOT_ALLOWED', 'MAIL_NOT_AVAILABLE'];
  return denied.includes(error?.code) ? 'no_access' : 'unavailable';
}

/**
 * Whether reading one mail failed for a reason that holds for the whole
 * mailbox: the other mails would fail too, so none is left out for it.
 */
function concernsMailbox(error) {
  return (
    problemOf(error) === 'not_connected' ||
    ['MAIL_UNREACHABLE', 'MAIL_BUSY'].includes(error?.code) ||
    isUnavailableError(error)
  );
}

/** Mark a mail as handled and forget those outside the overlap. */
function handled(check, mail) {
  const at = Date.parse(mail.receivedAt) || 0;
  const seen = [...check.seen.filter(item => item.id !== mail.id), { id: mail.id, at }];
  const newest = Math.max(...seen.map(item => item.at));
  return {
    ...check,
    seen: seen.filter(item => item.at >= newest - OVERLAP_MS),
    failing: null
  };
}

/** From when on a look reads the inbox. */
function windowStart(check) {
  const since = Date.parse(check.since) || 0;
  if (check.seen.length === 0) return since;
  return Math.max(since, Math.max(...check.seen.map(item => item.at)) - OVERLAP_MS);
}

async function defaultMail() {
  return (await import('../../integrations/OutlookMailService.js')).default;
}

/**
 * Look into the mailbox of one mail trigger and start a run for each new mail,
 * the oldest first. Never throws.
 *
 * @param {Object} manager - The TriggerManager.
 * @param {string} workflowId
 * @param {string} triggerId
 * @param {Object} [deps] - For tests.
 * @param {() => number} [deps.clock]
 * @param {() => Promise<Object>} [deps.mail] - The Outlook mail service.
 * @param {(workflow: Object, trigger: Object, record: Object|null, state: Object|null) => Object}
 *   [deps.runnerOf]
 * @param {(integration: string, user: Object) => boolean} [deps.mayUse]
 * @returns {Promise<{outcome: string, started: number}>} `outcome` is `ok`, `skipped` or one of
 *   {@link MAIL_PROBLEMS}
 */
export function checkMailTrigger(manager, workflowId, triggerId, deps = {}) {
  return withSpan('workflow.mail_check', { root: true }, async span => {
    const result = await lookForMail(manager, workflowId, triggerId, deps);
    span.setAttributes({ 'ihub.workflow.mail_check_outcome': result.outcome });
    return result;
  });
}

async function lookForMail(
  manager,
  workflowId,
  triggerId,
  {
    clock = Date.now,
    mail = defaultMail,
    runnerOf = (workflow, trigger, record, state) =>
      record
        ? personalTriggerRunner(record, trigger, { settings: currentUserWorkflowSettings() })
        : adminTriggerRunner(workflow, trigger, { state }),
    mayUse = (integration, user) => {
      const instance = getOutlookMailInstallation(integration);
      return Boolean(instance && mayUseIntegration(instance, user));
    }
  }
) {
  const startedAt = clock();
  const store = manager.triggerStore();
  let started = 0;
  const done = outcome => {
    recordWorkflowMailCheck({ outcome, seconds: Math.max(0, clock() - startedAt) / 1000 });
    return { outcome, started };
  };
  try {
    const loaded = await manager.loadTriggerWorkflow(workflowId, triggerId);
    const trigger = loaded?.trigger;
    if (trigger?.type !== 'mail') return done('skipped');
    const { workflow, record } = loaded;
    const state = await store.get(workflow.id, trigger.id);
    // Paused: the mail waits and starts its runs once the trigger goes on.
    if (MANUAL_PAUSE_REASONS.has(state?.paused?.reason) || (await manager.isUnattendedPaused())) {
      return done('skipped');
    }

    let check = state?.mailCheck;
    const save = async next => {
      check = next;
      await store.update(
        workflow.id,
        trigger.id,
        (current, { created }) =>
          // Removed meanwhile: its state stays gone. Saved with another
          // mailbox meanwhile: that save's state stands.
          created || (current.mailCheck && current.mailCheck.source !== next.source)
            ? null
            : { ...current, mailCheck: next },
        { kind: 'mail', personal: Boolean(record) }
      );
    };
    if (!check || check.source !== mailSourceOf(trigger)) {
      // A trigger that was not saved in iHub (a copied file): it starts looking now.
      check = newMailCheck(trigger, clock());
      await store.update(workflow.id, trigger.id, current => ({ ...current, mailCheck: check }), {
        kind: 'mail',
        personal: Boolean(record)
      });
      return done('ok');
    }

    const problem = async reason => {
      await save({ ...check, checkedAt: new Date(clock()).toISOString(), problem: reason });
      return done(reason);
    };

    const runner = runnerOf(workflow, trigger, record, state);
    if (!runner.ok) {
      // Recorded once: a look every few minutes is no fire of its own.
      if (runner.pause && state?.paused?.reason !== runner.pause) {
        await store.recordFire(workflow.id, trigger.id, {
          outcome: 'paused',
          kind: 'mail',
          pause: { reason: runner.pause },
          owner: runner.owner
        });
      }
      return done('skipped');
    }
    if (!mayUse(trigger.integration, runner.user)) return problem('no_access');

    const service = await mail();
    const where = {
      installationId: trigger.integration,
      user: runner.user,
      mailbox: trigger.mailbox || OWN_MAILBOX
    };
    let fresh;
    try {
      fresh = await service.newMessages({
        ...where,
        since: windowStart(check),
        known: new Set(check.seen.map(item => item.id)),
        limit: MAX_MAILS_PER_CHECK
      });
    } catch (error) {
      return problem(problemOf(error));
    }

    /** Count a failure of one mail: true while it is tried again, false once it is left out. */
    const waitsAfterFailure = async item => {
      const count = check.failing?.id === item.id ? check.failing.count + 1 : 1;
      if (count < MAX_START_ATTEMPTS) {
        await save({ ...check, failing: { id: item.id, count } });
        return true;
      }
      logger.warn('A mail started no workflow run and is left out', {
        component: COMPONENT,
        workflowId: workflow.id,
        triggerId: trigger.id,
        attempts: count
      });
      await save(handled(check, item));
      return false;
    };

    const limit = record ? currentUserWorkflowSettings().triggers.webhookRunsPerHour : 0;
    for (const item of fresh) {
      let message;
      try {
        message = await service.readMessage({ ...where, messageId: item.id });
      } catch (error) {
        const reason = problemOf(error);
        if (error?.code === 'MAIL_NOT_FOUND') {
          // Deleted since it was listed.
          await save(handled(check, item));
          continue;
        }
        if (concernsMailbox(error)) return problem(reason);
        // Something about this mail, such as one that is gone from a shared
        // mailbox, which reads like one without access.
        if (await waitsAfterFailure(item)) return problem(reason);
        continue;
      }
      if (limit > 0) {
        const counted = await store.countWebhookCall(workflow.id, trigger.id, limit);
        // The hour's runs are used up: the mail waits.
        if (!counted.allowed) break;
      }
      const fired = await manager.fireTrigger(workflow.id, {
        ...trigger,
        initialData: mailInput(message)
      });
      if (fired?.fired) {
        started += 1;
        await save(handled(check, item));
        continue;
      }
      if (limit > 0) await store.releaseWebhookCall(workflow.id, trigger.id);
      // Another process runs the scheduler now and looks itself: its state stands.
      if (!fired) return done('skipped');
      // Paused or gone meanwhile: the mail waits. A failed start is tried again a few times.
      if (fired.outcome !== 'failed') break;
      if (await waitsAfterFailure(item)) break;
    }
    await save({ ...check, checkedAt: new Date(clock()).toISOString(), problem: null });
    return done('ok');
  } catch (error) {
    logger.error('A mailbox could not be checked for new mail', {
      component: COMPONENT,
      workflowId,
      triggerId,
      code: error?.code,
      error: error?.name
    });
    return done('unavailable');
  }
}
