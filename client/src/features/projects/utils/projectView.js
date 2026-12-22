// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Business rules of the user projects pages (#1036, spec 1 §2, §5.1, §6.3,
 * §9.4), kept out of the React components so they can be unit tested:
 *
 *  - the project list: filters (mine, shared with me, from apps) and search;
 *  - the project picker: the same search, in sections;
 *  - creating and editing: validation and the PATCH body;
 *  - quotas: usage against the limits, and whether a new project or item fits;
 *  - members: the member list as the share dialog's shares and back, and the
 *    caller's own entry (leave);
 *  - chats: where a chat opens, where a chat inside a project starts, and
 *    which apps may start one (a chat belongs to a project from its first
 *    message on; a started chat is never moved).
 *
 * Every function is pure.
 *
 * @module features/projects/utils/projectView
 */

import { appAllowsUserProjects } from '../../../../../shared/appProjects.js';
import { isKnowledgeMode } from '../../../../../shared/knowledgeModes.js';
import { storedChatPath } from '../../agents/utils/chatPath.js';
import { localizedText, usedItemWeight } from './projectItems';

/** Prefix of user project ids (`prj_` + 22 url-safe characters). */
export const USER_PROJECT_ID_PREFIX = 'prj_';

/** Longest name, description and instructions the server accepts (`projectSchema.js`). */
export const MAX_PROJECT_NAME_LENGTH = 200;
export const MAX_PROJECT_DESCRIPTION_LENGTH = 2000;
export const MAX_PROJECT_INSTRUCTIONS_LENGTH = 20000;
export const MAX_ITEM_NAME_LENGTH = 300;

/** The filters of the project list. */
export const PROJECT_LIST_FILTERS = Object.freeze(['all', 'mine', 'shared', 'apps']);

/** The filters of a project's chat list (`GET …/chats?filter=`). */
export const PROJECT_CHAT_FILTERS = Object.freeze(['all', 'mine']);

/** The URL query parameter a chat started from a project page carries. */
export const PROJECT_QUERY_PARAM = 'project';

/**
 * Query parameter of a chat started with a project attached rather than
 * inside it: someone who took the project from the catalog uses it this way.
 */
export const ATTACH_PROJECT_QUERY_PARAM = 'attachProject';

/** Share of a quota from which the usage bar turns amber. */
const QUOTA_WARN_RATIO = 0.8;

/** Prefix of the id of an iFinder smart collection shown as a project (`ifc_` + its UUID). */
export const IFINDER_PROJECT_ID_PREFIX = 'ifc_';

/**
 * Whether a project is the project of an iFinder smart collection the user added
 * (from the catalog, or by creating the collection): a stored project that keeps
 * the default app, the instructions and the chats, while the documents live in
 * the collection. `collection.state` says whether the collection is still there.
 *
 * @param {{id?: string, tier?: string, source?: Object}|null|undefined} project
 * @returns {boolean}
 */
export function isCollectionStub(project) {
  return (
    typeof project?.id === 'string' &&
    !project.id.startsWith(IFINDER_PROJECT_ID_PREFIX) &&
    project.tier === 'ifinder' &&
    project.source?.type === 'smart-collection'
  );
}

/**
 * Whether a project is a smart collection of the iFinder tier: it lives in
 * iFinder, only its owner renames it or adds and removes its documents, and it is
 * never shared. Either the project of a collection the user added
 * ({@link isCollectionStub}), or a collection reached by its own id (`ifc_…`,
 * attached to a chat before collections were added to the projects), which holds
 * no chats.
 *
 * @param {{id?: string, tier?: string, source?: Object}|null|undefined} project
 * @returns {boolean}
 */
export function isIFinderProject(project) {
  return (
    (typeof project?.id === 'string' &&
      project.id.startsWith(IFINDER_PROJECT_ID_PREFIX) &&
      project.tier === 'ifinder') ||
    isCollectionStub(project)
  );
}

/**
 * The state of the collection behind a project of a smart collection: `ok`,
 * `deleted` (deleted in iFinder), `unavailable` (iFinder could not be asked) or
 * `unknown`. `ok` for a collection reached by its own id, which loads or fails.
 *
 * @param {Object|null|undefined} project
 * @returns {'ok'|'deleted'|'unavailable'|'unknown'}
 */
export function collectionState(project) {
  if (!isCollectionStub(project)) return 'ok';
  return project.collection?.state || 'unknown';
}

/**
 * Whether the caller may change a smart collection from iHub: they are its owner
 * (`permissions.canEdit`) and this installation can serialize writes to it
 * (`_config.ifinder.writable`, which is off where no lock reaches every iHub
 * instance). Drives the add, remove and rename controls of the tier.
 *
 * @param {Object|null|undefined} project
 * @param {Object|null|undefined} config - `GET /api/projects/_config`.
 * @returns {boolean}
 */
export function canManageCollection(project, config) {
  return (
    isIFinderProject(project) &&
    collectionState(project) === 'ok' &&
    project.permissions?.canEdit === true &&
    project.permissions?.readOnly !== true &&
    config?.ifinder?.writable === true
  );
}

/**
 * Whether an id names a user project.
 *
 * @param {string} id
 * @returns {boolean}
 */
export function isUserProjectId(id) {
  return typeof id === 'string' && id.startsWith(USER_PROJECT_ID_PREFIX);
}

/**
 * A project's display name (admin projects are localized records).
 *
 * @param {{id?: string, name?: string|Object}|null} project
 * @param {string} [language='en']
 * @returns {string}
 */
export function projectDisplayName(project, language = 'en') {
  return localizedText(project?.name, language) || project?.id || '';
}

/**
 * Whether a project is in the viewer's own list: a user project they own, are
 * a member of or added from the catalog, or an admin project they added from
 * the catalog. An admin project that only comes with an app is not.
 *
 * @param {{ownership?: string, subscribed?: boolean}|null} project
 * @returns {boolean}
 */
export function isInMyProjects(project) {
  return project?.ownership === 'user' || project?.subscribed === true;
}

/**
 * Which list filter a project belongs to. An admin project the viewer added
 * from the catalog counts as shared with them, like a user project added
 * from there.
 *
 * @param {{ownership?: string, subscribed?: boolean, permissions?: {isOwner?: boolean}}} project
 * @returns {'mine'|'shared'|'apps'}
 */
export function projectListGroup(project) {
  if (project?.ownership === 'admin') return project.subscribed === true ? 'shared' : 'apps';
  return project?.permissions?.isOwner ? 'mine' : 'shared';
}

/** Whether a project matches a lower-cased search: its name, description or owner. */
function matchesProjectSearch(project, query, language) {
  if (!query) return true;
  return [
    projectDisplayName(project, language),
    localizedText(project.description, language),
    project.owner?.name
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .includes(query);
}

/**
 * Filter and search the project list.
 *
 * @param {Array<Object>} projects - From `GET /api/projects`.
 * @param {{filter?: string, search?: string, language?: string}} [options]
 * @returns {Array<Object>}
 */
export function filterProjectList(projects, { filter = 'all', search = '', language = 'en' } = {}) {
  const query = search.trim().toLowerCase();
  return (projects || []).filter(project => {
    if (filter !== 'all' && projectListGroup(project) !== filter) return false;
    return matchesProjectSearch(project, query, language);
  });
}

/** The sections of the project picker, in the order they are shown. */
export const PROJECT_PICKER_SECTIONS = Object.freeze(['mine', 'shared', 'admin']);

/**
 * The project picker's list: the projects matching the search, in sections —
 * the viewer's own, those shared with them (or added from the catalog), and
 * those from the administrators. Each section keeps the order it was given
 * (the list comes most recently active first); empty sections are left out.
 *
 * @param {Array<Object>} projects
 * @param {{search?: string, language?: string}} [options]
 * @returns {Array<{id: 'mine'|'shared'|'admin', projects: Array<Object>}>}
 */
export function projectPickerSections(projects, { search = '', language = 'en' } = {}) {
  const query = search.trim().toLowerCase();
  const sections = Object.fromEntries(PROJECT_PICKER_SECTIONS.map(id => [id, []]));
  for (const project of projects || []) {
    if (!project || !matchesProjectSearch(project, query, language)) continue;
    const section =
      project.ownership === 'admin' ? 'admin' : project.permissions?.isOwner ? 'mine' : 'shared';
    sections[section].push(project);
  }
  return PROJECT_PICKER_SECTIONS.filter(id => sections[id].length > 0).map(id => ({
    id,
    projects: sections[id]
  }));
}

/**
 * How many projects fall under each list filter.
 *
 * @param {Array<Object>} projects
 * @returns {{all: number, mine: number, shared: number, apps: number}}
 */
export function countProjectGroups(projects) {
  const counts = { all: 0, mine: 0, shared: 0, apps: 0 };
  for (const project of projects || []) {
    counts.all += 1;
    counts[projectListGroup(project)] += 1;
  }
  return counts;
}

// --- create and edit -----------------------------------------------------------

/**
 * The editable fields of a project, as strings. `defaultAppId` is the app
 * a chat of the project starts in; an empty string means none is set.
 *
 * @param {Object|null} project
 * @returns {{name: string, description: string, instructions: string, defaultAppId: string,
 *   knowledgeMode: string}}
 */
export function projectFormFrom(project) {
  return {
    name: typeof project?.name === 'string' ? project.name : '',
    description: typeof project?.description === 'string' ? project.description : '',
    instructions: typeof project?.instructions === 'string' ? project.instructions : '',
    defaultAppId: typeof project?.defaultAppId === 'string' ? project.defaultAppId : '',
    // How the project reaches the model (#3538); '' is the default, `auto`.
    knowledgeMode: isKnowledgeMode(project?.knowledgeMode) ? project.knowledgeMode : ''
  };
}

/**
 * Validate the project form.
 *
 * @param {{name?: string, description?: string, instructions?: string}} form
 * @returns {Object<string, 'required'|'tooLong'>} Field → error code; empty when valid.
 */
export function validateProjectForm(form) {
  const errors = {};
  const name = (form?.name || '').trim();
  if (!name) errors.name = 'required';
  else if (name.length > MAX_PROJECT_NAME_LENGTH) errors.name = 'tooLong';
  if ((form?.description || '').trim().length > MAX_PROJECT_DESCRIPTION_LENGTH) {
    errors.description = 'tooLong';
  }
  if ((form?.instructions || '').length > MAX_PROJECT_INSTRUCTIONS_LENGTH) {
    errors.instructions = 'tooLong';
  }
  return errors;
}

/**
 * The body of `POST /api/projects`: the name, and the other fields when set.
 *
 * @param {{name: string, description?: string, instructions?: string, defaultAppId?: string}} form
 * @param {{tier?: 'ihub'|'ifinder'}} [options] - `ifinder` creates a smart collection.
 * @returns {{name: string, description?: string, instructions?: string, defaultAppId?: string,
 *   tier?: 'ifinder'}}
 */
export function buildCreateProjectBody(form, { tier = 'ihub' } = {}) {
  const description = (form.description || '').trim();
  const instructions = form.instructions || '';
  // A smart collection gets the name and the description in iFinder; its
  // project in iHub keeps the instructions and the default app.
  return {
    name: (form.name || '').trim(),
    ...(description ? { description } : {}),
    ...(instructions.trim() ? { instructions } : {}),
    ...(form.defaultAppId ? { defaultAppId: form.defaultAppId } : {}),
    ...(isKnowledgeMode(form.knowledgeMode) ? { knowledgeMode: form.knowledgeMode } : {}),
    ...(tier === 'ifinder' ? { tier } : {})
  };
}

/**
 * The body of `PATCH /api/projects/:id`: only what changed.
 *
 * @param {{name: string, description: string, instructions: string, defaultAppId?: string}} form
 * @param {Object} project - What the form started from: the project as
 *   loaded, or a form baseline (see {@link reconcileProjectForm}).
 * @returns {Object|null} `null` when nothing changed. Clearing the default
 *   app sends `defaultAppId: null`.
 */
export function buildProjectChanges(form, project) {
  const before = projectFormFrom(project);
  const changes = {};
  const name = (form.name || '').trim();
  if (name !== before.name) changes.name = name;
  const description = (form.description || '').trim();
  if (description !== before.description.trim()) changes.description = description;
  if ((form.instructions || '') !== before.instructions) changes.instructions = form.instructions;
  if ((form.defaultAppId || '') !== before.defaultAppId) {
    changes.defaultAppId = form.defaultAppId || null;
  }
  if ((form.knowledgeMode || '') !== before.knowledgeMode) {
    changes.knowledgeMode = isKnowledgeMode(form.knowledgeMode) ? form.knowledgeMode : null;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

/**
 * Bring a settings draft up to date with a newer copy of the same project
 * (a poll, or another editor's save): each field the user has not touched —
 * still equal to the copy the draft started from — takes the incoming value,
 * in the draft and in its baseline; a touched field keeps the user's text and
 * its old baseline, so it still counts as a change. Comparing the draft with
 * this baseline (not with the latest project) keeps an untouched field out of
 * the next PATCH, which would otherwise undo the other editor's update.
 *
 * @param {Object} form - The draft, as {@link projectFormFrom} builds it.
 * @param {Object} base - What the draft started from.
 * @param {Object} project - The newer copy of the project.
 * @returns {{form: Object, base: Object}}
 *
 * @example
 * const base = projectFormFrom(loaded);
 * const next = reconcileProjectForm({ ...base, name: 'Renamed' }, base, polled);
 * buildProjectChanges(next.form, next.base); // { name: 'Renamed' }
 */
export function reconcileProjectForm(form, base, project) {
  const incoming = projectFormFrom(project);
  const nextForm = { ...form };
  const nextBase = { ...base };
  for (const field of Object.keys(incoming)) {
    if (form[field] === base[field]) {
      nextForm[field] = incoming[field];
      nextBase[field] = incoming[field];
    }
  }
  return { form: nextForm, base: nextBase };
}

// --- quotas --------------------------------------------------------------------------

/**
 * One quota as the usage bar shows it.
 *
 * @param {number} used
 * @param {number} limit
 * @returns {{used: number, limit: number|null, ratio: number, level: 'ok'|'warn'|'full'}}
 */
export function quotaState(used, limit) {
  const value = Number.isFinite(used) && used > 0 ? used : 0;
  if (!Number.isFinite(limit) || limit <= 0)
    return { used: value, limit: null, ratio: 0, level: 'ok' };
  const ratio = Math.min(1, value / limit);
  const level = value >= limit ? 'full' : ratio >= QUOTA_WARN_RATIO ? 'warn' : 'ok';
  return { used: value, limit, ratio, level };
}

/**
 * A quota with items that are chosen but not added yet ("14 + 12 of 50"), as
 * the usage bar's second, hatched segment shows them. The pending segment
 * fills at most the room left in the bar; `over` says that adding all of
 * them would pass the limit (then, and only then, the segment turns red).
 *
 * @param {ReturnType<typeof quotaState>} state - The quota as it is now.
 * @param {number} pending - Items chosen but not added; anything that is not
 *   a positive number counts as none.
 * @returns {{pending: number, total: number, pendingRatio: number, over: boolean}}
 *   `pendingRatio` is the pending segment's share of the bar (0 without a limit).
 *
 * @example
 * pendingQuotaState(quotaState(14, 50), 12); // => { pending: 12, total: 26, pendingRatio: 0.24, over: false }
 * pendingQuotaState(quotaState(14, 50), 38); // => { pending: 38, total: 52, pendingRatio: 0.72, over: true }
 */
export function pendingQuotaState(state, pending) {
  const count = Number.isFinite(pending) && pending > 0 ? Math.floor(pending) : 0;
  const total = state.used + count;
  if (state.limit === null) return { pending: count, total, pendingRatio: 0, over: false };
  const pendingRatio = Math.max(0, Math.min(1 - state.ratio, count / state.limit));
  return { pending: count, total, pendingRatio, over: total > state.limit };
}

/**
 * The widths of the usage bar's two segments in whole percent: the items
 * added, and the items chosen but not added yet. Each is rounded on its own,
 * and the pending one is cut so that the two never add up to more than 100
 * (28.5 % + 71.5 % would otherwise round to 29 + 72).
 *
 * @param {ReturnType<typeof quotaState>} state - The quota as it is now.
 * @param {ReturnType<typeof pendingQuotaState>|null} [pending] - The pending items, if any.
 * @returns {{used: number, pending: number}} Percentages from 0 to 100.
 *
 * @example
 * quotaSegmentWidths(quotaState(57, 200), pendingQuotaState(quotaState(57, 200), 143));
 * // => { used: 29, pending: 71 }
 */
export function quotaSegmentWidths(state, pending = null) {
  const used = Math.round(state.ratio * 100);
  const pendingWidth = pending ? Math.round(pending.pendingRatio * 100) : 0;
  return { used, pending: Math.max(0, Math.min(pendingWidth, 100 - used)) };
}

/**
 * The quota that binds a project: the one of items and bytes that is closer
 * to its limit once the `pending` items are added (UI brief 16, "one usage
 * meter"). The usage meter fills to this quota and says its state in words.
 *
 * - Items are compared as `(used + pending) / limit`, bytes as `used / limit`:
 *   pending items are linked documents, which weigh 0 bytes, so they only
 *   ever add to items.
 * - A tie goes to items. A quota without a limit is ignored; with no limit at
 *   all, `key` is `null` and no bar is drawn.
 * - `level` is the state of the meter, from the projected ratio:
 *   `ok` below {@link QUOTA_WARN_RATIO} (80 %), `near` from there up to but
 *   not including 100 %, `full` at exactly the limit, `over` above it.
 *
 * @param {ReturnType<typeof projectUsage>} usage - From {@link projectUsage}.
 * @param {number} [pending=0] - Items chosen but not added yet; anything that
 *   is not a positive number counts as none, fractions count whole items.
 * @returns {{
 *   key: 'items'|'bytes'|null,
 *   state: ReturnType<typeof quotaState>|null,
 *   pending: ReturnType<typeof pendingQuotaState>|null,
 *   level: 'ok'|'near'|'full'|'over',
 *   percent: number,
 *   remaining: number,
 *   excess: number
 * }} `state` is the binding quota as it is now (it sizes the solid segment);
 *   `pending` is set only when items bind and something is pending (the
 *   hatched segment); `percent` is the projected share of the limit in whole
 *   percent, rounded down and capped at 100 (the meter's `aria-valuenow`;
 *   it reads 100 only when full or over); `remaining` is what
 *   is left after the pending items (items, or bytes) and `excess` how far
 *   the projection passes the limit, both 0 where they do not apply.
 *
 * @example
 * bindingQuota(projectUsage({ usage: { weight: 3, bytes: 212 } },
 *   { limits: { maxFiles: 6, maxProjectBytes: 524288000 } }), 3);
 * // => { key: 'items', level: 'full', percent: 100, remaining: 0, excess: 0, … }
 */
export function bindingQuota(usage, pending = 0) {
  const items = usage.items;
  const bytes = usage.bytes;
  const itemsPending = pendingQuotaState(items, pending);
  const itemsRatio = items.limit === null ? null : itemsPending.total / items.limit;
  const bytesRatio = bytes.limit === null ? null : bytes.used / bytes.limit;

  let key = null;
  if (itemsRatio !== null && (bytesRatio === null || itemsRatio >= bytesRatio)) key = 'items';
  else if (bytesRatio !== null) key = 'bytes';
  if (key === null) {
    return { key, state: null, pending: null, level: 'ok', percent: 0, remaining: 0, excess: 0 };
  }

  const state = key === 'items' ? items : bytes;
  const projected = key === 'items' ? itemsPending.total : bytes.used;
  const ratio = key === 'items' ? itemsRatio : bytesRatio;
  let level = 'ok';
  if (projected > state.limit) level = 'over';
  else if (projected === state.limit) level = 'full';
  else if (ratio >= QUOTA_WARN_RATIO) level = 'near';

  return {
    key,
    state,
    pending: key === 'items' && itemsPending.pending > 0 ? itemsPending : null,
    level,
    // Rounded down below the limit, so a meter that is not full never says 100.
    // `projected * 100 / limit`, not `ratio * 100`: 29 / 100 * 100 is 28.999….
    percent:
      level === 'full' || level === 'over' ? 100 : Math.floor((projected * 100) / state.limit),
    remaining: Math.max(0, state.limit - projected),
    excess: Math.max(0, projected - state.limit)
  };
}

/**
 * The project's usage against the installation's limits (spec 1 §9.4).
 *
 * A user or admin project is measured by `usage.weight`, the share of
 * `limits.maxFiles` the server's quota checks count: a saved iFinder search
 * weighs its `maxResults` hits, every other item one. `usage.items` is the
 * plain count the cards show and is not compared with the limit, so a project
 * of five saved searches of 20 hits reads 100 of 100, as the server sees it.
 * A smart collection counts its documents against iFinder's cap.
 *
 * `replaces` takes an item's weight out of the used amount: the weight of a
 * saved search that is being edited, which saving replaces rather than adds
 * to (D-4). The meter then shows the project as it would be after the save.
 *
 * @param {{usage?: {items?: number, weight?: number, bytes?: number}, items?: Array}} project
 * @param {{limits?: {maxFiles?: number, maxProjectBytes?: number},
 *   ifinder?: {maxDocuments?: number}}|null} config
 * @param {Object} [options]
 * @param {number} [options.replaces=0] - Item weight that the pending items replace.
 * @returns {{items: ReturnType<typeof quotaState>, bytes: ReturnType<typeof quotaState>}}
 *
 * @example
 * projectUsage({ usage: { items: 5, weight: 100, bytes: 0 } }, { limits: { maxFiles: 100 } })
 *   .items; // { used: 100, limit: 100, ratio: 1, level: 'full' }
 * // Editing a saved search of 20 hits: its 20 are not counted.
 * projectUsage({ usage: { items: 5, weight: 100 } }, { limits: { maxFiles: 100 } }, { replaces: 20 })
 *   .items; // { used: 80, limit: 100, ratio: 0.8, level: 'warn' }
 */
export function projectUsage(project, config, { replaces = 0 } = {}) {
  const usage = project?.usage || {};
  // A smart collection is bounded by iFinder's cap, not by the local limits, and
  // holds no bytes in iHub.
  if (isIFinderProject(project)) {
    const documents = Number.isFinite(usage.items) ? usage.items : (project?.items || []).length;
    return {
      items: quotaState(documents, config?.ifinder?.maxDocuments),
      bytes: quotaState(0, null)
    };
  }
  return {
    items: quotaState(
      Math.max(0, usedItemWeight(usage) - (Number.isFinite(replaces) ? replaces : 0)),
      config?.limits?.maxFiles
    ),
    bytes: quotaState(usage.bytes || 0, config?.limits?.maxProjectBytes)
  };
}

/**
 * Whether the caller may create a project now, and why not.
 *
 * @param {Object|null} config - From `GET /api/projects/_config`.
 * @returns {{allowed: boolean, reason: null|'disabled'|'permission'|'quota',
 *   used: number, limit: number|null}}
 */
export function projectCreation(config) {
  const user = config?.userProjects || {};
  const used = Number.isFinite(user.used) ? user.used : 0;
  const limit = Number.isFinite(user.maxProjects) ? user.maxProjects : null;
  if (!user.enabled) return { allowed: false, reason: 'disabled', used, limit };
  if (!user.canCreate) return { allowed: false, reason: 'permission', used, limit };
  if (limit !== null && used >= limit) return { allowed: false, reason: 'quota', used, limit };
  return { allowed: true, reason: null, used, limit };
}

/**
 * Whether the project can take another item.
 *
 * @param {Object} project
 * @param {Object|null} config
 * @returns {boolean}
 */
export function canAddItem(project, config) {
  return projectUsage(project, config).items.level !== 'full';
}

// --- members ---------------------------------------------------------------------------

/**
 * The project's members as the shares the share dialog edits (`role` →
 * `permission`: an editor can edit, a user can use).
 *
 * @param {Array<{type: string, id?: string|null, name?: string, role: string}>} members
 * @returns {Array<{type: string, id: string|null, name?: string, permission: 'use'|'edit'}>}
 */
export function membersToShares(members) {
  return (members || []).map(member => ({
    type: member.type,
    id: member.type === 'everyone' ? null : member.id,
    ...(member.name ? { name: member.name } : {}),
    permission: member.role === 'editor' ? 'edit' : 'use'
  }));
}

/**
 * The share dialog's shares as the body of `PUT …/members`.
 *
 * @param {Array<{type: string, id?: string|null, permission: string}>} shares
 * @returns {Array<{type: string, id?: string, role: 'user'|'editor'}>}
 */
export function sharesToMembers(shares) {
  return (shares || []).map(share => ({
    type: share.type,
    ...(share.type === 'everyone' ? {} : { id: share.id }),
    role: share.permission === 'edit' ? 'editor' : 'user'
  }));
}

/**
 * The caller's own direct member entry, when there is one — the one a
 * "Leave" removes. Memberships through a group or "everyone" cannot be left
 * by the member; the owner never appears in the list.
 *
 * @param {Object} project - With `members` (sent to those who may share).
 * @param {string|null} userId
 * @returns {Object|null}
 */
export function ownMemberEntry(project, userId) {
  if (!userId || !Array.isArray(project?.members)) return null;
  return (
    project.members.find(
      member => member.type === 'user' && String(member.id) === String(userId)
    ) || null
  );
}

/**
 * The member list without the caller (the body of a "Leave").
 *
 * @param {Object} project
 * @param {string} userId
 * @returns {Array<{type: string, id?: string, role: string}>}
 */
export function membersWithout(project, userId) {
  return sharesToMembers(
    membersToShares(
      (project?.members || []).filter(
        member => !(member.type === 'user' && String(member.id) === String(userId))
      )
    )
  );
}

/**
 * How many members a project has, whichever way the server sent them.
 *
 * @param {{members?: Array, memberCount?: number}} project
 * @returns {number}
 */
export function memberCountOf(project) {
  if (Array.isArray(project?.members)) return project.members.length;
  return Number.isFinite(project?.memberCount) ? project.memberCount : 0;
}

// --- chats -------------------------------------------------------------------------------

/**
 * Where a chat opens: inside its app or agent, or the chat list when it has none.
 *
 * @param {{id: string, appId?: string|null}} chat
 * @returns {string}
 */
export function chatPath(chat) {
  return chat?.appId ? storedChatPath(chat.appId, chat.id) : '/chats';
}

/**
 * Where a chat inside a project starts: the app, with the project as a
 * query parameter the chat sends as `projectId` on its first turn (spec 1
 * §5.2, §6.3). With a `message` the chat sends it at once (the chat page's
 * `prefill` + `send` parameters).
 *
 * @param {string} appId
 * @param {string} projectId
 * @param {{attach?: boolean, message?: string}} [options] - `attach: true` starts a chat
 *   outside the project with the project attached (its documents, not its chat list);
 *   `message` is the first message, an empty one starts an empty chat.
 * @returns {string}
 */
export function projectChatStartPath(appId, projectId, { attach = false, message = '' } = {}) {
  const query = new URLSearchParams({
    [attach ? ATTACH_PROJECT_QUERY_PARAM : PROJECT_QUERY_PARAM]: projectId
  });
  const text = (message || '').trim();
  if (text) {
    query.set('prefill', text);
    query.set('send', 'true');
  }
  return `/apps/${encodeURIComponent(appId)}?${query}`;
}

/**
 * The apps a chat inside a project can start in: chat apps (`type` omitted
 * counts, the app router defaults it to chat) that do not opt out with
 * `features.projects: false` or `features.userProjects: false` (spec 1
 * §6.1). An iframe or redirect app
 * would open an embedded page or an external site instead of a chat.
 *
 * @param {Array<{id: string, type?: string, features?: Object}>} apps
 * @returns {Array<Object>}
 */
export function appsForProjectChats(apps) {
  return (apps || []).filter(app => (app?.type || 'chat') === 'chat' && appAllowsUserProjects(app));
}

/**
 * The app a chat of the project starts in unless the user picks another: the
 * project's default app while the viewer can still use it, else the first of
 * the installation's fallbacks the viewer can use — the default app the
 * administrator set for project chats (`platform.projects.defaultAppId`), then
 * the start page's default app (`ui.startPage.defaultAppId`), so one setting
 * serves both — else the first of the list. A default the viewer has no access
 * to (or an app that was removed) falls back silently; the project keeps it
 * for those who can use it.
 *
 * @param {Array<{id: string}>} choices - Apps from {@link appsForProjectChats}, in display order.
 * @param {string|null|undefined} defaultAppId - The project's.
 * @param {...(string|null|undefined)} fallbackAppIds - The installation's, most specific first.
 * @returns {string|null} The app id, or null when no app can chat in projects.
 */
export function resolveProjectChatApp(choices, defaultAppId, ...fallbackAppIds) {
  const list = choices || [];
  for (const id of [defaultAppId, ...fallbackAppIds]) {
    if (id && list.some(app => app.id === id)) return id;
  }
  return list[0]?.id ?? null;
}
