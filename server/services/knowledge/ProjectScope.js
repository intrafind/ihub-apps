// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * ProjectScope — which projects a request reaches, in which mode (spec 2
 * §4.2). Built once per request from the app's `projects` links (admin
 * pinning), the chat's container project, the projects attached from the
 * chat-input picker and, for workflows, the node's or workflow's links; each
 * resolved and filtered by what the user may use. A tool call never widens
 * the scope: the model cannot name a project the request did not bring.
 *
 * The request hands the ids over on the app object, the way skills travel
 * (`_activeSkills`): `_projectId` (container), `_attachedProjectIds`
 * (picker), `_workflowProjects` (executor), beside the configured
 * `projects`.
 *
 * Each entry carries the knowledge mode it is used in, decided here once
 * (`resolveKnowledgeMode`: link → project default → `auto`), so the
 * planner and the tools never decide it again.
 *
 * @module services/knowledge/ProjectScope
 */
import configCache from '../../configCache.js';
import { callerContext, permissionsFor } from '../../middleware/projectAccess.js';
import { getProjectRepository } from '../projects/ProjectRepository.js';
import { loadProjectFor } from '../projects/projectLoader.js';
import logger from '../../utils/logger.js';
import {
  appAllowsUserProjects,
  appUsesProjects,
  isProjectsConfigured,
  isUserProjectsConfigured,
  projectSettings
} from '../projects/projectSettings.js';
import { resolveKnowledgeMode } from '../../../shared/knowledgeModes.js';
import { withoutExcludedItems } from '../projects/aiAccess.js';
import { normalizeProjectLink } from '../../validators/projectSchema.js';
import { isUserAppId } from '../../../shared/userAppContent.js';
import { projectDescription, projectName } from '../projects/projectView.js';

/**
 * @typedef {Object} ScopeEntry
 * @property {Object} project - The stored project.
 * @property {'auto'|'context'|'relevant'|'tools'|'pinned'} mode - The knowledge mode.
 * @property {'link'|'project'|'default'} [modeSource] - Which level decided it.
 * @property {boolean} write
 * @property {'container'|'app'|'attached'|'workflow'} origin
 * @property {boolean} instructions - Whether its instructions apply to the prompt.
 * @property {string} [unavailable] - Set on an entry that stands in for a project that could
 *   not be loaded (`IFINDER_UNAVAILABLE`); its `project` holds no items.
 */

/**
 * The scope of a request.
 *
 * @param {Object} options
 * @param {Object} options.appConfig - The app (or node config) with its link fields.
 * @param {Object} options.user - The requesting user with resolved permissions.
 * @param {boolean} [options.forAi=true] - Leave out the items marked "Not for AI"
 *   (`excludedFromAi`): the scope feeds a prompt or the knowledge tools. A workflow
 *   project node works on the documents themselves and asks for them all.
 * @param {boolean} [options.includeUnavailable=false] - Keep a smart collection of the
 *   iFinder tier that iFinder could not be asked about as an entry flagged `unavailable`
 *   (an empty stand-in, named as the user last saw it), instead of leaving it out. The
 *   chat prompt asks for it so the answer can say which collection is missing; the
 *   tools and workflow nodes work on what can be read and do not.
 * @returns {Promise<ScopeEntry[]>} In order: container, app links, attachments, workflow links.
 */
export async function resolveProjectScope({
  appConfig,
  user,
  includeUnavailable = false,
  forAi = true
}) {
  if (!appConfig || !user) return [];
  // The master switch darkens every project, admin ones included: a chat
  // must not inject or search knowledge the Projects API itself refuses.
  const features = configCache.getFeatures();
  if (!isProjectsConfigured(features)) return [];
  const wanted = [];
  const seen = new Set();
  const add = (id, mode, write, origin, instructions) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    wanted.push({
      id,
      mode,
      write,
      origin,
      instructions
    });
  };
  // An app the admin switched projects off for (`features.projects: false`)
  // reaches none of its own: no container, no linked or attached project.
  // A workflow's links are the workflow's, not the app's.
  // A personal app runs inside the project its runner chose and takes the projects they attach,
  // like any other app: the runner picked them and must be allowed to use each one (below). The
  // instructions of a project the app links do not apply: they are written by the project's
  // editors, who are not the app's owner, and they change without a revision of the app (design
  // 07, section 2.4). Those of the chat's own project do, as in every other app.
  const personal = isUserAppId(appConfig.id);
  if (appUsesProjects(appConfig)) {
    if (typeof appConfig._projectId === 'string')
      add(appConfig._projectId, null, false, 'container', true);
    for (const link of Array.isArray(appConfig.projects) ? appConfig.projects : []) {
      const { id, mode, write } = normalizeProjectLink(link);
      add(id, mode, personal ? false : write, 'app', !personal);
    }
    for (const id of Array.isArray(appConfig._attachedProjectIds)
      ? appConfig._attachedProjectIds
      : []) {
      if (typeof id === 'string') add(id, null, false, 'attached', false);
    }
  }
  for (const link of Array.isArray(appConfig._workflowProjects)
    ? appConfig._workflowProjects
    : []) {
    const { id, mode, write } = normalizeProjectLink(link);
    add(id, mode, write, 'workflow', true);
  }
  if (!wanted.length) return [];

  const repository = getProjectRepository();
  const context = callerContext(user);
  // User projects are reached only while their feature is on, here and for
  // this app: a saved container or attachment stays on the chat, dark until
  // the feature returns. Admin projects linked to apps keep working as long
  // as the master switch is on.
  const userProjectsOn = isUserProjectsConfigured(features) && appAllowsUserProjects(appConfig);
  // Every project is loaded at once: a smart collection of the iFinder tier is a
  // round trip to iFinder (with the user's own rights), a stored project a read
  // of the repository. The scope keeps the order of `wanted`.
  const loads = await Promise.all(
    wanted.map(entry => loadProjectFor(user, entry.id, { repository }))
  );
  const allowedModes = projectSettings(configCache.getPlatform() || {}).knowledgeModes;
  const scope = [];
  for (const [index, entry] of wanted.entries()) {
    const loaded = loads[index];
    if (loaded.status === 'unavailable') {
      logger.warn(
        'A project of the iFinder tier could not be loaded for a chat: iFinder is unavailable',
        {
          component: 'ProjectScope',
          projectId: entry.id
        }
      );
      // An iFinder collection is a user project: it stays dark while those are off.
      if (includeUnavailable && userProjectsOn) {
        scope.push({
          project: {
            id: entry.id,
            ownership: 'user',
            tier: 'ifinder',
            name: loaded.name || '',
            description: '',
            instructions: '',
            items: []
          },
          mode: entry.mode,
          write: false,
          origin: entry.origin,
          instructions: false,
          unavailable: 'IFINDER_UNAVAILABLE'
        });
      }
      continue;
    }
    const loadedProject = loaded.project;
    if (!loadedProject) continue;
    // The links of a personal app are its own: the feature `userProjects` and the app switch
    // decide whether people chat inside their projects and attach them, not whether the app
    // answers from the user project its owner linked. The runner must still be allowed to use it.
    // The platform feature still decides: with user projects off nothing of them is reached.
    const linkedByPersonalApp =
      personal && entry.origin === 'app' && isUserProjectsConfigured(features);
    if (loadedProject.ownership === 'user' && !userProjectsOn && !linkedByPersonalApp) continue;
    const permissions = permissionsFor(loadedProject, user, context);
    if (!permissions.canUse) continue;
    // "Not for AI" items stay in the project for people; the model never sees them.
    const project = forAi ? withoutExcludedItems(loadedProject) : loadedProject;
    // The platform's list is what users may choose for their own projects. An
    // administrator's choice, on a link or on an admin project, is not narrowed
    // by it, and a user's chat cannot change the mode of any project.
    const { mode, source } = resolveKnowledgeMode({
      link: entry.mode,
      project: loadedProject.knowledgeMode,
      allowed: allowedModes,
      allowedForProject: loadedProject.ownership === 'user'
    });
    scope.push({
      project,
      mode,
      modeSource: source,
      write: entry.write && (permissions.canEdit || project.ownership === 'admin'),
      origin: entry.origin,
      instructions: entry.instructions
    });
  }
  return scope;
}

/**
 * One line per project for the model: id, name, size and how it is reached.
 *
 * @param {Array<{project: Object, effective?: 'loaded'|'searched', mode: string}>} scope
 * @param {string} [language]
 * @returns {string}
 */
export function describeScope(scope, language = 'en') {
  return scope
    .map(entry => {
      const ready = (entry.project.items || []).filter(
        item => item.status === 'ready' || item.status === 'stale'
      ).length;
      const how = entry.effective === 'loaded' ? 'loaded in full' : 'search it';
      // The tool descriptions are a higher-trust channel than the prompt's
      // project block: only what an admin wrote goes there, not the text of a
      // user project that an editor may change.
      const holds =
        entry.project.ownership === 'admin' ? projectDescription(entry.project, language, 200) : '';
      return `${entry.project.id} ("${projectName(entry.project, language)}", ${ready} documents, ${how}${holds ? `; ${holds}` : ''})`;
    })
    .join('; ');
}
