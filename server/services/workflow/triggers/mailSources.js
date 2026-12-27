// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The mailboxes a person can choose for a mail trigger, for the workflow
 * editors.
 *
 * @module services/workflow/triggers/mailSources
 */
import configCache from '../../../configCache.js';
import { getIntegrationConnectionService } from '../../integrations/auth/IntegrationConnectionService.js';
import { mayUseIntegration } from '../../integrations/integrationAccess.js';
import {
  OUTLOOK_MAIL_DEFINITION_ID,
  isOutlookMailConfigured,
  mailboxesOf,
  outlookMailConfigFromInstance
} from '../../integrations/outlookMailConfig.js';

/**
 * @param {Object} user - `req.user`
 * @param {Object} [deps] - For tests.
 * @returns {Promise<Array<{id: string, name: string|Object, mailboxes: string[], connected: boolean}>>}
 */
export async function listMailSources(
  user,
  { connections = getIntegrationConnectionService(), mayUse = mayUseIntegration } = {}
) {
  if (!user?.id || user.id === 'anonymous') return [];
  const installed = configCache.getIntegrations?.()?.data?.installed || [];
  const sources = installed
    .filter(entry => entry?.definition === OUTLOOK_MAIL_DEFINITION_ID && mayUse(entry, user))
    .map(entry => ({ entry, cfg: outlookMailConfigFromInstance(entry) }))
    .filter(({ cfg }) => isOutlookMailConfigured(cfg) && mailboxesOf(cfg).length > 0);
  return Promise.all(
    sources.map(async ({ entry, cfg }) => ({
      id: cfg.id,
      name: entry.name || entry.label || 'Outlook Mail',
      mailboxes: mailboxesOf(cfg),
      connected:
        (await connections.resolve({ type: 'user', id: String(user.id) }, cfg.id)).ok === true
    }))
  );
}
