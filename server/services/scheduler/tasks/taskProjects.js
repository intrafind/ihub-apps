// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The projects a scheduled task works with (`projectIds`): every run reaches
 * them as a chat reaches the projects attached to it, with the documents they
 * hold at that time.
 *
 * A task keeps the ids only. A save checks the ones it adds as the principal
 * the runs act as, and every run checks all of them again: access may have
 * changed since. A project the owner lost does not stop a run; the run goes on
 * without it and is told, like one whose files could not be refreshed.
 *
 * @module services/scheduler/tasks/taskProjects
 */
import { appAllowsUserProjects, appUsesProjects } from '../../../../shared/appProjects.js';
import { mayUseProject } from '../../projects/projectAccess.js';
import { MAX_ATTACHED_PROJECTS } from '../../projects/projectConstants.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { scheduledRunPrincipalOf } from './taskTools.js';

/** Most projects one task may work with: as many as a chat may have attached. */
export const MAX_TASK_PROJECTS = MAX_ATTACHED_PROJECTS;

const issue = (code, message) => ({ projectIds: null, error: { code, message } });

/** Whether an app takes this project: its own switches for projects and personal projects. */
function appTakes(app, project) {
  if (!app) return true;
  return project.ownership === 'user' ? appAllowsUserProjects(app) : appUsesProjects(app);
}

/**
 * The projects a task saves. Only ids the task does not have yet are checked,
 * so a project that went away does not keep its owner from changing the rest
 * of the task. When the app changes, the new app must also take the projects the
 * task keeps.
 *
 * @param {unknown} raw - `projectIds` of the request, or the ones the task has.
 * @param {Object} params
 * @param {Object} params.user - The task's owner.
 * @param {Object|null} params.app - The task's app.
 * @param {string[]|null} [params.previous] - The ids the edited task has.
 * @param {boolean} [params.appChanged=false] - The edit gives the task another app.
 * @returns {Promise<{projectIds: string[]|null, error?: {code: string, message: string}}>}
 *   `projectIds` is null for a task without projects.
 * @throws {ServiceError} `IFINDER_UNAVAILABLE` when a smart collection cannot be checked.
 */
export async function validateTaskProjects(
  raw,
  { user, app, previous = null, appChanged = false }
) {
  if (raw === null || raw === undefined) return { projectIds: null };
  if (!Array.isArray(raw) || raw.some(id => typeof id !== 'string' || !isValidId(id))) {
    return issue('INVALID', 'Projects must be a list of project ids');
  }
  const ids = [...new Set(raw)];
  if (ids.length > MAX_TASK_PROJECTS) {
    return issue('TOO_MANY_PROJECTS', `A task may use at most ${MAX_TASK_PROJECTS} projects`);
  }
  const known = new Set(Array.isArray(previous) ? previous : []);
  const checked = appChanged ? ids : ids.filter(id => !known.has(id));
  if (checked.length > 0) {
    const principal = await scheduledRunPrincipalOf(user);
    for (const id of checked) {
      const usable = await mayUseProject(principal, id, 'use');
      if (!usable) {
        // A project the task keeps and lost: runs go on without it.
        if (known.has(id)) continue;
        return issue(
          'PROJECT_NOT_AVAILABLE',
          'A project does not exist, or a scheduled run may not use it'
        );
      }
      if (!appTakes(app, usable.project)) {
        return issue('PROJECT_NOT_ALLOWED', 'The app does not work with this project');
      }
    }
  }
  return { projectIds: ids.length > 0 ? ids : null };
}

/**
 * The projects one run reaches, checked as the principal it acts as. Never
 * throws: a project that cannot be checked is one the run cannot use.
 *
 * @param {Object} task
 * @param {{user: Object, app: Object}} params - The run's principal and the app
 *   (or agent) it runs.
 * @returns {Promise<{projectIds: string[], unavailable: number}>} `unavailable`:
 *   how many of the task's projects the run goes on without.
 */
export async function resolveRunProjects(task, { user, app }) {
  const ids = Array.isArray(task?.projectIds) ? task.projectIds : [];
  const checks = await Promise.all(
    ids.map(async id => {
      const usable = await mayUseProject(user, id, 'use').catch(() => null);
      return Boolean(usable) && appTakes(app, usable.project);
    })
  );
  const projectIds = ids.filter((_, index) => checks[index]);
  return { projectIds, unavailable: ids.length - projectIds.length };
}
