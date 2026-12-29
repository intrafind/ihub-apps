// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the Jira actions may do per Jira project, as an admin set it on the
 * installation (`projectSettings`): whether iHub reads and changes a project,
 * only reads it, or leaves it out, and whether its content is trusted.
 *
 * The rights of the person's own Atlassian account always apply first; these
 * settings only take away. They hold for what a model or a workflow does. A
 * person who opens an attachment in the browser uses their own Jira rights.
 *
 * @module services/integrations/jiraProjects
 */
import { getJiraInstallation } from './jiraConfig.js';

/** An issue key, or the number Jira gives an issue: nothing that changes the API path. */
const ISSUE_KEY = /^(?:[A-Za-z][A-Za-z0-9_]*-\d{1,18}|\d{1,18})$/;

/**
 * Whether a value is a Jira issue key (`DEMO-42`) or issue id.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isJiraIssueKey(value) {
  return typeof value === 'string' && ISSUE_KEY.test(value);
}

/**
 * The project of a current issue key.
 * @param {string} issueKey - as Jira returned it, such as `DEMO-42`
 * @returns {string} `DEMO`
 */
export function projectKeyOf(issueKey) {
  const key = String(issueKey ?? '');
  return key.slice(0, Math.max(0, key.lastIndexOf('-'))).toUpperCase();
}

/** The settings of the installation, or null when an admin set none. */
function settingsOf(installation) {
  return installation?.projectSettings ?? null;
}

/** The entry of one project, or undefined. */
function entryOf(settings, projectKey) {
  const key = String(projectKey ?? '').toUpperCase();
  return Object.hasOwn(settings?.projects ?? {}, key) ? settings.projects[key] : undefined;
}

/**
 * Whether an admin set anything per project, so the project of an issue has
 * to be asked before the issue is touched.
 * @param {Object|null} [installation]
 * @returns {boolean}
 */
export function hasProjectSettings(installation = getJiraInstallation()) {
  return settingsOf(installation) !== null;
}

/**
 * What iHub may do in a project.
 * @param {string} projectKey
 * @param {Object|null} [installation]
 * @returns {'write'|'read'|'none'}
 */
export function projectAccess(projectKey, installation = getJiraInstallation()) {
  const settings = settingsOf(installation);
  return entryOf(settings, projectKey)?.access ?? settings?.defaultAccess ?? 'write';
}

/**
 * Whose content a project holds, or null where only the integration's own
 * setting says it (`utils/toolApproval.js` `contentOf`).
 * @param {string} projectKey
 * @param {Object|null} [installation]
 * @returns {'company'|'outside'|null}
 */
export function projectContent(projectKey, installation = getJiraInstallation()) {
  return entryOf(settingsOf(installation), projectKey)?.content ?? null;
}

/**
 * Whose content a result of these projects holds: `outside` as soon as one of
 * them is, `company` when an admin trusts every one, else null.
 * @param {string[]} projectKeys
 * @param {Object|null} [installation]
 * @returns {'company'|'outside'|null}
 */
export function contentOfProjects(projectKeys, installation = getJiraInstallation()) {
  const contents = projectKeys.map(key => projectContent(key, installation));
  if (contents.includes('outside')) return 'outside';
  return contents.length > 0 && contents.every(content => content === 'company') ? 'company' : null;
}
