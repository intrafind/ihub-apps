// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Jira projects an admin sets access and trust for, on the page of the
 * Jira installation.
 *
 * @module services/integrations/jiraProjectsAdmin
 */
import { ServiceError } from '../../utils/ServiceError.js';
import installedIntegrationService from './InstalledIntegrationService.js';
import JiraService from './JiraService.js';
import { JIRA_DEFINITION_ID } from './jiraConfig.js';
import { getIntegrationConnectionService } from './auth/IntegrationConnectionService.js';
import { isIntegrationAuthRequired } from './auth/integrationAuthRequired.js';

/**
 * The installation, once it is known to be Jira.
 * @param {string} id
 * @returns {Object} the stored installation
 * @throws {ServiceError} `INTEGRATION_NOT_FOUND`, `PROJECTS_NOT_SUPPORTED`
 */
export function requireJiraInstallation(id) {
  const instance = installedIntegrationService.get(id);
  if (!instance) throw new ServiceError('INTEGRATION_NOT_FOUND', 'Integration not found');
  if (instance.definition !== JIRA_DEFINITION_ID) {
    throw new ServiceError('PROJECTS_NOT_SUPPORTED', 'Only Jira has settings per project');
  }
  return instance;
}

/**
 * The projects the admin's own Atlassian account can see.
 * Nobody else's account is ever used.
 *
 * @param {string} id
 * @param {Object} user - the admin
 * @returns {Promise<{items: Array<{key: string, name: string, type: string|null}>,
 *   nextCursor: null, truncated: boolean}>}
 * @throws {ServiceError} `INTEGRATION_AUTH_REQUIRED` when the admin is not connected;
 *   `UPSTREAM_ERROR` when Jira cannot be asked
 */
export async function listInstallationProjects(id, user) {
  requireJiraInstallation(id);
  const notConnected = () =>
    new ServiceError('INTEGRATION_AUTH_REQUIRED', 'Connect your own Jira account first');
  const connection = await getIntegrationConnectionService().resolve(
    { type: 'user', id: String(user.id) },
    id
  );
  if (!connection.ok) throw notConnected();
  try {
    const { projects, truncated } = await JiraService.listProjects({ userId: user.id });
    return { items: projects, nextCursor: null, truncated };
  } catch (error) {
    if (isIntegrationAuthRequired(error) || /JIRA authentication/.test(error?.message ?? '')) {
      throw notConnected();
    }
    throw new ServiceError('UPSTREAM_ERROR', 'Jira could not be asked for its projects', {
      status: 502
    });
  }
}
