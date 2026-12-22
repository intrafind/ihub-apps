// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isIFinderProject, projectUsage } from '../../projects/utils/projectView';
import {
  MAX_IFINDER_ITEMS,
  SAVED_SEARCH_KIND,
  buildItemChanges,
  itemWeightOf,
  localizedText
} from '../../projects/utils/projectItems';
import { browserErrorOf } from '../contract';
import { batchItemsOf } from '../review/outcome';

/**
 * How often a smart collection's add is sent again without the documents the
 * user cannot read. Each round drops at least one document, so it ends anyway;
 * the cap keeps a collection whose rights change under the add from looping.
 */
const MAX_UNREADABLE_ROUNDS = 3;

/**
 * Where the iFinder browser adds documents to: a project (frontend.md 1.7).
 * The browser knows nothing about projects; it reads this plain object. It is
 * the one module of the feature that imports from `features/projects`
 * (frontend.md FD-1), so a later destination (the chat, v1.1) is a sibling
 * file and the browser stays as it is.
 *
 * @module features/ifinder-browser/destinations/projectDestination
 */

/**
 * @typedef {Object} ProjectDestination
 * @property {'project'|'collection'} kind - `collection`: a smart collection from
 *   iFinder (the review offers only "Add to this collection").
 * @property {string} key - Storage namespace of the selection: `project:<id>` or
 *   `adminProject:<id>` (plan decision 10).
 * @property {string} projectId - Sent with each search, so hits already in the project
 *   come back marked `inProject`.
 * @property {{used: number, limit: number|null, remaining: number}} room - Free places;
 *   `remaining` is `Infinity` without a limit.
 * @property {Array<'documents'|'collection'|'search'>} modes - The review modes offered:
 *   `'search'` ("Keep this search", S7) when the project takes saved searches.
 * @property {string} name - The project's name in the user's language.
 * @property {{members: number}|null} sharing - Set when the project is shared: the review
 *   shows the sharing notice (UX 4.9 "Rights").
 * @property {Set<string>} existingDocumentIds - Document ids the project links already; a
 *   selected one is left out of the add and said so.
 * @property {(entries: Array<{documentId: string, profile?: string|null}>,
 *   options?: {signal?: AbortSignal}) => Promise<Object>} add - Sends one batch (E5 or E6)
 *   and resolves with the server's answer `{ items, added, alreadyMember, skipped }`. For a
 *   smart collection see {@link addSkippingUnreadable}.
 * @property {{itemId: string, name: string, ref: Object, weight: number}|null} editing - Set
 *   while a saved search is edited ("Edit search"): the browser opens with its definition and
 *   saves into that item. `weight` is what the search counts now (its best N, D-4): saving
 *   replaces it, so the usage meter does not count it on top. It is read from the item as
 *   this project snapshot holds it, so a reload after someone else changed the search (and
 *   the project's usage with it) keeps the two in step; the weight captured when the edit
 *   started is used only while the snapshot does not list the item.
 * @property {number} searchRoom - How many documents a kept search may read: the room
 *   left, plus what the edited search weighs now (D-4: a search counts as its best N).
 * @property {(search: {ref: Object, name: string}) => Promise<SearchSaved>} [saveSearch] -
 *   Keeps the search: adds an `ifinder-query` item, or changes the edited one.
 * @property {(error: unknown) => string} [errorMessage] - The text of a failed save.
 */

/**
 * What keeping a search did.
 *
 * @typedef {Object} SearchSaved
 * @property {'added'|'updated'|'unchanged'} kind - `unchanged`: an edit that changed
 *   nothing sent no request.
 * @property {Object} item - The item as it is now.
 */

/**
 * The documents of `entries` a `DOCUMENT_NOT_READABLE` refusal names; `null`
 * for any other error, or one that names none of them.
 *
 * @param {unknown} error
 * @param {Array<{documentId: string}>} entries
 * @returns {Set<string>|null}
 */
function unreadableOf(error, entries) {
  const problem = browserErrorOf(error);
  if (problem?.code !== 'DOCUMENT_NOT_READABLE') return null;
  const named = new Set(problem.details?.documentIds ?? []);
  const unreadable = new Set(entries.map(entry => entry.documentId).filter(id => named.has(id)));
  return unreadable.size > 0 ? unreadable : null;
}

/**
 * A smart collection's add, made to answer like a project's (frontend.md 1.11).
 *
 * The collection writer refuses a whole batch when the user cannot read one of
 * its documents (`403 DOCUMENT_NOT_READABLE` with `details.documentIds`) and
 * adds nothing; a project skips such a document and adds the rest. So the rest
 * is sent again, and the answer lists the unreadable documents in `skipped`
 * with that code: the review shows "11 of 12 added" and "You can no longer
 * open this document." on the row. Any other failure, or a refusal that names
 * none of the documents sent, is thrown as it came.
 *
 * @param {(entries: Object[]) => Promise<Object>} send - One request.
 * @param {Array<{documentId: string}>} entries
 * @returns {Promise<Object>} `{ items, added, alreadyMember, skipped }`.
 *
 * @example
 * // 12 sent, 1 unreadable: the 11 others are sent again.
 * await addSkippingUnreadable(send, entries);
 * // { items: [...11], added: [...11], alreadyMember: [],
 * //   skipped: [{ documentId: 'doc-7', code: 'DOCUMENT_NOT_READABLE' }] }
 */
export async function addSkippingUnreadable(send, entries) {
  const skipped = [];
  let rest = entries;
  for (let round = 0; ; round += 1) {
    try {
      const answer = await send(rest);
      return { ...answer, skipped: [...(answer?.skipped ?? []), ...skipped] };
    } catch (error) {
      const unreadable = round < MAX_UNREADABLE_ROUNDS ? unreadableOf(error, rest) : null;
      if (!unreadable) throw error;
      for (const documentId of unreadable) {
        skipped.push({ documentId, code: 'DOCUMENT_NOT_READABLE' });
      }
      rest = rest.filter(entry => !unreadable.has(entry.documentId));
      if (rest.length === 0) return { items: [], added: [], alreadyMember: [], skipped };
    }
  }
}

/**
 * The project's members as a count for the sharing notice; `null` when it is
 * not shared (or the caller may not see its members).
 *
 * @param {{members?: unknown}} project
 * @returns {{members: number}|null}
 */
function sharingOf(project) {
  const members = Array.isArray(project?.members) ? project.members.length : 0;
  return members > 0 ? { members } : null;
}

/**
 * The document ids of the iFinder documents a project links.
 *
 * @param {{items?: Array<{kind?: string, ref?: {documentId?: string}}>}} project
 * @returns {Set<string>}
 */
function linkedDocumentIdsOf(project) {
  const ids = new Set();
  for (const item of project?.items || []) {
    const documentId = item?.ref?.documentId;
    if (item?.kind === 'ifinder-document' && typeof documentId === 'string') ids.add(documentId);
  }
  return ids;
}

/**
 * The free places for iFinder documents: those of the project's (or the
 * collection's) limit, or of the 200 iFinder documents a project may hold when
 * that leaves fewer.
 *
 * @param {Object} project
 * @param {Object|null} config
 * @param {boolean} collection
 * @returns {{used: number, limit: number|null, remaining: number}}
 */
function roomOf(project, config, collection) {
  const usage = projectUsage(project, config).items;
  const limit = usage.limit ?? null;
  const used = usage.used ?? 0;
  const remaining = limit === null ? Infinity : Math.max(0, limit - used);
  if (collection) return { used, limit, remaining };
  const fromIFinder = (project?.items || [])
    .filter(item => item?.kind === 'ifinder-document' || item?.kind === SAVED_SEARCH_KIND)
    .reduce((sum, item) => sum + itemWeightOf(item), 0);
  const left = Math.max(0, MAX_IFINDER_ITEMS - fromIFinder);
  return left < remaining
    ? { used: fromIFinder, limit: MAX_IFINDER_ITEMS, remaining: left }
    : { used, limit, remaining };
}

/**
 * The add modes of a destination: a smart collection takes documents only, as
 * a collection; a project takes documents, and searches when it keeps them.
 *
 * @param {{collection: boolean, searches: boolean}} kind
 * @returns {string[]}
 */
function addModesOf({ collection, searches }) {
  if (collection) return ['collection'];
  return searches ? ['documents', 'search'] : ['documents'];
}

/**
 * The destination object of a project for the iFinder browser.
 *
 * @param {Object} options
 * @param {Object} options.project - The project with `id`, `name`, `items`, `usage`
 *   (and `members` on the user page).
 * @param {Object|null} options.config - `_config` (user) or the admin config: `limits`,
 *   `ifinder.maxDocuments`.
 * @param {(projectId: string, items: Object[], options: {signal?: AbortSignal}) => Promise<Object>} options.addItems -
 *   The batch call: `addProjectItems` (E5) on the project page, `addAdminProjectItems` (E6)
 *   in the admin editor. Passed in by the caller's item API rather than imported here, so
 *   the user page never loads the admin API module.
 * @param {(projectId: string, body: Object) => Promise<Object>} [options.addItem] - The
 *   single add (`addProjectItem`, `addAdminProjectItem`); with `keepSearches` the review
 *   offers "Keep this search".
 * @param {boolean} [options.keepSearches=false] - The project takes saved searches (the
 *   `ifinder-query` kind is enabled). Never for a smart collection.
 * @param {{item: Object, save: (changes: Object) => Promise<Object|undefined>}|null} [options.editSearch] -
 *   "Edit search": the saved search being edited, and the caller's `PATCH` of it.
 * @param {(error: unknown) => string} [options.errorMessage] - The text of a failed save.
 * @param {boolean} [options.admin=false] - The admin project editor: stores the selection
 *   under `adminProject:<id>`, apart from the same project's user page.
 * @param {string} [options.language='en'] - For the project's name.
 * @returns {ProjectDestination}
 *
 * @example
 * const destination = buildProjectDestination({
 *   project, config, addItems: addProjectItems, language: 'de'
 * });
 * const answer = await destination.add(selection.entries, { signal });
 */
export function buildProjectDestination({
  project,
  config,
  addItems,
  addItem,
  keepSearches = false,
  editSearch = null,
  errorMessage,
  admin = false,
  language = 'en'
}) {
  if (typeof addItems !== 'function') {
    throw new TypeError('buildProjectDestination needs the batch call addItems');
  }
  const collection = isIFinderProject(project);
  const { used, limit, remaining } = roomOf(project, config, collection);
  const projectId = project.id;
  const edited = editSearch?.item ?? null;
  const editedWeight = edited ? itemWeightOf(currentItemOf(project, edited)) : 0;
  const searches = !collection && (edited ? typeof editSearch.save === 'function' : keepSearches);
  const saveSearch = searches
    ? ({ ref, name }) => saveSearchInto({ projectId, addItem, editSearch, ref, name })
    : undefined;
  return {
    kind: collection ? 'collection' : 'project',
    key: `${admin ? 'adminProject' : 'project'}:${projectId}`,
    projectId,
    room: { used, limit, remaining },
    modes: addModesOf({ collection, searches }),
    editing: edited
      ? {
          itemId: edited.id,
          name: localizedText(edited.name, language),
          ref: edited.ref ?? {},
          weight: editedWeight
        }
      : null,
    // The edited search's own weight is freed when it changes (D-4).
    searchRoom: remaining + editedWeight,
    saveSearch,
    errorMessage,
    name: localizedText(project.name, language),
    sharing: sharingOf(project),
    existingDocumentIds: linkedDocumentIdsOf(project),
    // A smart collection holds document ids only: no profile goes with them.
    add: (entries, { signal } = {}) => {
      const send = list =>
        addItems(projectId, batchItemsOf(list, { withProfile: !collection }), { signal });
      return collection ? addSkippingUnreadable(send, entries) : send(entries);
    }
  };
}

/**
 * The item as the project snapshot holds it now, found by id; the given item
 * when the snapshot does not list it (not loaded yet, or removed meanwhile).
 *
 * @param {{items?: Object[]}} project
 * @param {{id: string}} item - The item as it was when the edit started.
 * @returns {Object}
 */
function currentItemOf(project, item) {
  return (project.items ?? []).find(candidate => candidate.id === item.id) ?? item;
}

/**
 * Keep a search in a project: a new `ifinder-query` item, or the changes of
 * the edited one. An edit that changes nothing sends nothing (plan S7 AC 4);
 * references are compared member by member (`buildItemChanges`), so a search
 * with filters saved unchanged is not a change.
 *
 * @param {Object} options
 * @param {string} options.projectId
 * @param {(projectId: string, body: Object) => Promise<Object>} [options.addItem]
 * @param {{item: Object, save: (changes: Object) => Promise<Object|undefined>}|null} options.editSearch
 * @param {Object} options.ref - From `savedSearchRefOf`.
 * @param {string} options.name
 * @returns {Promise<SearchSaved>}
 */
async function saveSearchInto({ projectId, addItem, editSearch, ref, name }) {
  const edited = editSearch?.item;
  if (edited) {
    const { changes } = buildItemChanges(edited, { name, searchRef: ref });
    if (!changes) return { kind: 'unchanged', item: edited };
    const updated = await editSearch.save(changes);
    return { kind: 'updated', item: updated ?? { ...edited, ...changes } };
  }
  if (typeof addItem !== 'function') {
    throw new TypeError('Keeping a search needs the single add addItem');
  }
  const item = await addItem(projectId, { kind: SAVED_SEARCH_KIND, ref, name });
  return { kind: 'added', item };
}

export default buildProjectDestination;
