// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Workflow mail triggers as a scheduler source: every {@link MAIL_CHECK_MS}
 * iHub looks into the mailbox of each mail trigger
 * (`workflow/triggers/mailCheck.js`). Only the process that holds the
 * scheduler lock ticks, so a mailbox is read once per interval in a cluster.
 *
 * The triggers of workflow files come from the config cache, those of personal
 * workflows from the trigger store, where every save writes them. A look that
 * is still running is not started again.
 *
 * @module services/scheduler/mailTriggerSource
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import logger from '../../utils/logger.js';
import { isUserWorkflowsEnabled } from '../userWorkflows/userWorkflowSettings.js';

const COMPONENT = 'MailTriggerSource';

export const MAIL_TRIGGER_SOURCE_ID = 'workflow-mail-triggers';

/** Time between two looks into a mailbox. */
export const MAIL_CHECK_MS = 2 * 60_000;

/** How many mailboxes are read at the same time. */
const CONCURRENCY = 4;

async function defaultPersonal() {
  if (!isUserWorkflowsEnabled()) return [];
  const { getTriggerManager } = await import('../workflow/triggers/TriggerManager.js');
  const states = await getTriggerManager().triggerStore().list();
  return states
    .filter(state => state.personal === true && state.kind === 'mail')
    .map(state => ({ workflowId: state.workflowId, triggerId: state.triggerId }));
}

async function defaultCheck(workflowId, triggerId) {
  const [{ getTriggerManager }, { checkMailTrigger }] = await Promise.all([
    import('../workflow/triggers/TriggerManager.js'),
    import('../workflow/triggers/mailCheck.js')
  ]);
  return checkMailTrigger(getTriggerManager(), workflowId, triggerId);
}

export class MailTriggerSource {
  /**
   * @param {Object} [options]
   * @param {() => {data: Object[]}} [options.getWorkflows] - The enabled workflow files.
   * @param {() => Promise<Array<{workflowId: string, triggerId: string}>>} [options.getPersonal]
   * @param {(workflowId: string, triggerId: string) => Promise<Object>} [options.check]
   * @param {() => boolean} [options.isEnabled]
   */
  constructor({
    getWorkflows = () => configCache.getWorkflows(false),
    getPersonal = defaultPersonal,
    check = defaultCheck,
    isEnabled = () => isFeatureEnabled('workflows', configCache.getFeatures() || {})
  } = {}) {
    this.id = MAIL_TRIGGER_SOURCE_ID;
    this.getWorkflows = getWorkflows;
    this.getPersonal = getPersonal;
    this.check = check;
    this.isEnabled = isEnabled;
    this.nextAt = 0;
    /** @type {Promise<void>|null} The looks that are running. */
    this.running = null;
  }

  async rebuild() {
    this.nextAt = 0;
  }

  clear() {
    this.nextAt = 0;
  }

  async _triggers() {
    const files = (this.getWorkflows()?.data || []).flatMap(workflow =>
      (Array.isArray(workflow?.triggers) ? workflow.triggers : [])
        .filter(trigger => trigger?.type === 'mail' && trigger.id)
        .map(trigger => ({ workflowId: workflow.id, triggerId: trigger.id }))
    );
    return [...files, ...(await this.getPersonal())];
  }

  async _checkAll() {
    const queue = await this._triggers();
    const work = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await this.check(next.workflowId, next.triggerId);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, work));
  }

  async runDue({ now }) {
    if (!this.isEnabled() || this.running || now < this.nextAt) return;
    this.nextAt = now + MAIL_CHECK_MS;
    // Not awaited: a slow mailbox must not hold up the scheduler.
    this.running = this._checkAll()
      .catch(error =>
        logger.error('Mail triggers could not be checked', {
          component: COMPONENT,
          error: error.message
        })
      )
      .finally(() => {
        this.running = null;
      });
  }

  describe() {
    return [];
  }
}

export default MailTriggerSource;
