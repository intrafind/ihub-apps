// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sharing the projects a personal app links together with the app.
 *
 * An app never gives anyone access to a project: someone the app is shared
 * with gets documents from a linked project only when the project is shared
 * with them too. So the share dialog of an app offers to share its linked
 * projects with the same people and groups, as "Can use". Pure functions; the
 * dialog does the calls.
 *
 * @module features/apps/components/user-app/userAppProjectSharing
 */

const PROJECT_CAPABILITY_PREFIX = 'project:';

/** The key of a share or a member: its type and ID, or `everyone`. */
const keyOf = entry => (entry.type === 'everyone' ? 'everyone' : `${entry.type}:${entry.id}`);

/**
 * The IDs of the projects an app links, as its view lists them in
 * `capabilities` (`project:<id>`), each once, in order.
 *
 * @param {{capabilities?: Array<{id: string}>}} app - The app as the server answered it.
 * @returns {string[]}
 *
 * @example
 * linkedProjectIdsOfApp({ capabilities: [{ id: 'upload' }, { id: 'project:prj_a' }] });
 * // → ['prj_a']
 */
export function linkedProjectIdsOfApp(app) {
  const ids = [];
  for (const entry of Array.isArray(app?.capabilities) ? app.capabilities : []) {
    const id = String(entry?.id || '');
    if (!id.startsWith(PROJECT_CAPABILITY_PREFIX)) continue;
    const projectId = id.slice(PROJECT_CAPABILITY_PREFIX.length);
    if (projectId && !ids.includes(projectId)) ids.push(projectId);
  }
  return ids;
}

/**
 * Whether the caller can share a linked project from the app's dialog, and
 * why not. Only a project of a person has members; a company project is
 * shared by administrators, and a smart collection lives in iFinder.
 *
 * @param {Object|null} project - The project as `GET /api/projects/:id` answered it, or null.
 * @returns {null|'missing'|'company'|'collection'|'notOwner'} `null` when it can be shared.
 */
export function projectShareBlocker(project) {
  if (!project) return 'missing';
  if (project.ownership !== 'user') return 'company';
  if (String(project.id).startsWith('ifc_') || project.tier === 'ifinder') return 'collection';
  if (project.permissions?.canShare !== true || !Array.isArray(project.members)) return 'notOwner';
  return null;
}

/**
 * The member list of a project with the audiences of the app added as "Can
 * use". Members it already has keep their role; the project owner is never
 * added; an audience the installation does not let projects reach is left out
 * and returned in `skipped`.
 *
 * @param {Object} project - With `members` and `owner`.
 * @param {Array<{type: string, id?: string|null}>} shares - The shares of the app's dialog.
 * @param {{user?: boolean, group?: boolean, everyone?: boolean}} [allowed] - The audiences
 *   projects may be shared with (`GET /api/projects/share-targets`).
 * @returns {{members: Array<Object>, added: Array<Object>, skipped: Array<Object>}}
 *
 * @example
 * projectMembersWithAppShares(
 *   { members: [], owner: { id: 'anna' } },
 *   [{ type: 'user', id: 'ben', permission: 'edit' }]
 * ).added; // → [{ type: 'user', id: 'ben', role: 'user' }]
 */
export function projectMembersWithAppShares(project, shares, allowed = {}) {
  const members = (Array.isArray(project?.members) ? project.members : []).map(member => ({
    type: member.type,
    ...(member.type === 'everyone' ? {} : { id: member.id }),
    role: member.role === 'editor' ? 'editor' : 'user'
  }));
  const present = new Set(members.map(keyOf));
  const ownerId = project?.owner?.id || null;
  const added = [];
  const skipped = [];
  for (const share of Array.isArray(shares) ? shares : []) {
    if (!share?.type) continue;
    if (share.type === 'user' && ownerId && share.id === ownerId) continue;
    const key = keyOf(share);
    if (present.has(key)) continue;
    if (allowed[share.type] === false) {
      skipped.push({ type: share.type, ...(share.type === 'everyone' ? {} : { id: share.id }) });
      continue;
    }
    present.add(key);
    const member = {
      type: share.type,
      ...(share.type === 'everyone' ? {} : { id: share.id }),
      role: 'user'
    };
    members.push(member);
    added.push(member);
  }
  return { members, added, skipped };
}
