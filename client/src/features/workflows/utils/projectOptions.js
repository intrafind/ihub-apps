// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The project picker of the run dialog and the step editor: the user's
 * projects grouped like the project list (mine, shared with me, from apps).
 * Every function is pure.
 *
 * @module features/workflows/utils/projectOptions
 */

import { projectDisplayName, projectListGroup } from '../../projects/utils/projectView';

/** Start input type whose value is a project id. */
export const PROJECT_INPUT_TYPE = 'project';

/** Group order of the run dialog's project picker (the project list's filters). */
export const PROJECT_PICKER_GROUPS = Object.freeze(['mine', 'shared', 'apps']);

/**
 * The projects a user may pick for a workflow input, grouped like the project
 * list and sorted by name within each group. Empty groups are left out.
 *
 * @param {Array<Object>|undefined} projects - From `GET /api/projects`.
 * @param {string} [language='en']
 * @returns {Array<{group: 'mine'|'shared'|'apps', options: Array<{id: string, name: string}>}>}
 */
export function groupProjectOptions(projects, language = 'en') {
  const groups = new Map(PROJECT_PICKER_GROUPS.map(group => [group, []]));
  for (const project of projects || []) {
    if (!project?.id) continue;
    groups.get(projectListGroup(project)).push({
      id: project.id,
      name: projectDisplayName(project, language)
    });
  }
  return PROJECT_PICKER_GROUPS.map(group => ({
    group,
    options: groups.get(group).sort((a, b) => a.name.localeCompare(b.name, language))
  })).filter(entry => entry.options.length > 0);
}

/**
 * The display name of a project id among the user's projects, or the id
 * itself when the project is not (or no longer) in the list.
 *
 * @param {string} projectId
 * @param {Array<Object>|undefined} projects
 * @param {string} [language='en']
 * @returns {string}
 */
export function projectNameFor(projectId, projects, language = 'en') {
  const project = (projects || []).find(entry => entry?.id === projectId);
  return project ? projectDisplayName(project, language) : String(projectId ?? '');
}
