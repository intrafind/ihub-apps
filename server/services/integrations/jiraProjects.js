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
 * What a log line says about a failed call: Jira's own message can quote content.
 * @param {unknown} error
 * @returns {string}
 */
export function errorTypeOf(error) {
  return String(error?.code ?? error?.name ?? 'Error');
}

/**
 * A project as Jira names it in an answer. The id stays when an admin of Jira
 * renames the key, so the settings are found by it first.
 * @typedef {{key: string, id?: string}} JiraProject
 */

/**
 * @param {Object|undefined} project - `project` of an answer of Jira
 * @returns {JiraProject}
 * @throws {Error} when the answer names none: its settings cannot be checked then
 */
export function projectRefOf(project) {
  if (!project?.key) throw new Error('Jira did not say which project this belongs to');
  return { key: project.key, ...(project.id ? { id: String(project.id) } : {}) };
}

/** The settings of the installation, or null when an admin set none. */
function settingsOf(installation) {
  return installation?.projectSettings ?? null;
}

/** The entry of one project, or undefined: by its id, else by its key. */
function entryOf(settings, project) {
  const projects = settings?.projects ?? {};
  const byId = project.id && Object.values(projects).find(entry => entry.id === project.id);
  if (byId) return byId;
  const key = project.key.toUpperCase();
  return Object.hasOwn(projects, key) ? projects[key] : undefined;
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
 * @param {JiraProject} project
 * @param {Object|null} [installation]
 * @returns {'write'|'read'|'none'}
 */
export function projectAccess(project, installation = getJiraInstallation()) {
  const settings = settingsOf(installation);
  return entryOf(settings, project)?.access ?? settings?.defaultAccess ?? 'write';
}

/**
 * Whose content a project holds, or null where only the integration's own
 * setting says it (`utils/toolApproval.js` `contentOf`).
 * @param {JiraProject} project
 * @param {Object|null} [installation]
 * @returns {'company'|'outside'|null}
 */
export function projectContent(project, installation = getJiraInstallation()) {
  return entryOf(settingsOf(installation), project)?.content ?? null;
}

/**
 * Whose content a result of these projects holds: `outside` as soon as one of
 * them is, `company` when an admin trusts every one, else null.
 * @param {JiraProject[]} projects
 * @param {Object|null} [installation]
 * @returns {'company'|'outside'|null}
 */
export function contentOfProjects(projects, installation = getJiraInstallation()) {
  const contents = projects.map(project => projectContent(project, installation));
  if (contents.includes('outside')) return 'outside';
  return contents.length > 0 && contents.every(content => content === 'company') ? 'company' : null;
}
