// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isIFinderProject, projectUsage } from '../../projects/utils/projectView';
import { localizedText } from '../../projects/utils/projectItems';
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
 * @property {Array<'documents'|'collection'>} modes - The review modes offered. The search
 *   mode (`'search'`) joins with S7.
 * @property {string} name - The project's name in the user's language.
 * @property {{members: number}|null} sharing - Set when the project is shared: the review
 *   shows the sharing notice (UX 4.9 "Rights").
 * @property {Set<string>} existingDocumentIds - Document ids the project links already; a
 *   selected one is left out of the add and said so.
 * @property {(entries: Array<{documentId: string, profile?: string|null}>,
 *   options?: {signal?: AbortSignal}) => Promise<Object>} add - Sends one batch (E5 or E6)
 *   and resolves with the server's answer `{ items, added, alreadyMember, skipped }`. For a
 *   smart collection see {@link addSkippingUnreadable}.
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
  admin = false,
  language = 'en'
}) {
  if (typeof addItems !== 'function') {
    throw new TypeError('buildProjectDestination needs the batch call addItems');
  }
  const collection = isIFinderProject(project);
  const usage = projectUsage(project, config).items;
  const limit = usage.limit ?? null;
  const used = usage.used ?? 0;
  const remaining = limit === null ? Infinity : Math.max(0, limit - used);
  const projectId = project.id;
  return {
    kind: collection ? 'collection' : 'project',
    key: `${admin ? 'adminProject' : 'project'}:${projectId}`,
    projectId,
    room: { used, limit, remaining },
    modes: collection ? ['collection'] : ['documents'],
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

export default buildProjectDestination;
