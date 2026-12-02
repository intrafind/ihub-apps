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

/** A share of the app's dialog as a project member with "Can use". */
const memberOf = share => ({
  type: share.type,
  ...(share.type === 'everyone' ? {} : { id: share.id }),
  role: 'user'
});

/**
 * The audiences of the app a project does not have yet, as members to add
 * with "Can use". The project owner is never added; an audience the
 * installation does not let projects reach is left out and returned in
 * `skipped`. The server adds them to the list stored at that moment, so a
 * project read a while ago loses nothing.
 *
 * @param {Object} project - With `members` and `owner`.
 * @param {Array<{type: string, id?: string|null}>} shares - The shares of the app's dialog.
 * @param {{user?: boolean, group?: boolean, everyone?: boolean}} [allowed] - The audiences
 *   projects may be shared with (`GET /api/projects/share-targets`).
 * @returns {{added: Array<Object>, skipped: Array<Object>}}
 *
 * @example
 * projectMembersToAdd(
 *   { members: [], owner: { id: 'anna' } },
 *   [{ type: 'user', id: 'ben', permission: 'edit' }]
 * ).added; // → [{ type: 'user', id: 'ben', role: 'user' }]
 */
export function projectMembersToAdd(project, shares, allowed = {}) {
  const present = new Set((Array.isArray(project?.members) ? project.members : []).map(keyOf));
  const ownerId = project?.owner?.id || null;
  const isOwner = share => share.type === 'user' && Boolean(ownerId) && share.id === ownerId;
  const added = [];
  const skipped = [];
  for (const share of Array.isArray(shares) ? shares : []) {
    if (!share?.type || isOwner(share) || present.has(keyOf(share))) continue;
    present.add(keyOf(share));
    if (allowed[share.type] === false) skipped.push({ type: share.type });
    else added.push(memberOf(share));
  }
  return { added, skipped };
}
