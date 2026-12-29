// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an admin sets per Jira project, as the page edits it. A project without
 * an own setting follows the default, so only the others are stored.
 */

/** What iHub may do in a project, as the server names it. */
export const PROJECT_ACCESS = ['write', 'read', 'none'];

/** The settings to save: null when nothing differs from how iHub ships. */
export function projectSettingsPayload({ defaultAccess, projects = {} }) {
  const hasProjects = Object.keys(projects).length > 0;
  if (!defaultAccess && !hasProjects) return null;
  return {
    ...(defaultAccess ? { defaultAccess } : {}),
    ...(hasProjects ? { projects } : {})
  };
}

/** The settings with another default; reading and changing is how iHub ships. */
export function withDefaultAccess(settings, access) {
  const { defaultAccess: _defaultAccess, ...rest } = settings;
  return access === 'write' ? rest : { ...rest, defaultAccess: access };
}

/**
 * The key a project's settings are stored under: another one than it has now
 * after somebody renamed the key in Jira. The server finds them the same way.
 */
export function entryKeyOf(settings, project) {
  const byId =
    project.id &&
    Object.keys(settings.projects ?? {}).find(key => settings.projects[key].id === project.id);
  return byId || project.key;
}

/**
 * The settings with one field of a project changed. `undefined` takes the
 * field back; a project without any field goes.
 *
 * @param {Object} settings
 * @param {{key: string, id?: string, name?: string}} project
 * @param {'access'|'content'} field
 * @param {string|undefined} value
 * @returns {Object}
 */
export function withProjectField(settings, project, field, value) {
  const { [entryKeyOf(settings, project)]: entry = {}, ...others } = settings.projects ?? {};
  const { [field]: _old, name: _name, id: storedId, ...kept } = entry;
  const id = project.id ?? storedId;
  const next = value ? { ...kept, [field]: value } : kept;
  const projects =
    Object.keys(next).length > 0
      ? {
          ...others,
          [project.key]: {
            ...(id ? { id } : {}),
            ...(project.name ? { name: project.name } : {}),
            ...next
          }
        }
      : others;
  const { projects: _projects, ...rest } = settings;
  return Object.keys(projects).length > 0 ? { ...rest, projects } : rest;
}

/**
 * The projects to show: those the admin's account can see, and those with a
 * setting that it cannot see (`unseen`), so no setting is hidden.
 *
 * @param {Array<{key: string, name: string}>} listed
 * @param {Object} settings
 * @param {string} query - part of a name or key
 * @returns {Array<{key: string, name: string, unseen?: true}>}
 */
export function projectRows(listed, settings, query) {
  const keys = new Set(listed.map(project => entryKeyOf(settings, project)));
  const unseen = Object.entries(settings.projects ?? {})
    .filter(([key]) => !keys.has(key))
    .map(([key, entry]) => ({ key, name: entry.name || key, unseen: true }));
  const needle = query.trim().toLowerCase();
  return [...listed, ...unseen]
    .filter(({ key, name }) => `${name} ${key}`.toLowerCase().includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name));
}
