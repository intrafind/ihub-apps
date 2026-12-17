// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the iFinder browser adds documents to: a file input of a workflow's
 * start dialog. A sibling of `chatDestination.js`: the browser reads this plain
 * object and knows nothing about workflows.
 *
 * - **Documents** become references in the input, one per document. The run
 *   reads them from iFinder when it starts, with the rights of the person who
 *   starts it; nothing is read now.
 * - **A search** ("Use this search") becomes one reference: its query, filters
 *   and profile. The run reads what it finds when it starts. The review asks for
 *   no best N (`searchUse: 'scope'`), as a chat's search.
 * - Its texts are the workflow's (`wording: 'workflow'`, `ifinderBrowser.workflow.*`).
 *
 * @module features/ifinder-browser/destinations/workflowInputDestination
 */

/** The most documents one add takes, as a chat's attach. */
export const WORKFLOW_INPUT_ADD_LIMIT = 20;

/**
 * The reference of one iFinder document, as a file input keeps it.
 *
 * @param {{documentId: string, profile?: string|null, title?: string}} entry
 * @returns {{source: {kind: 'ifinder-document', ref: Object}, name: string}}
 */
export function ifinderDocumentEntry(entry) {
  const ref = { documentId: entry.documentId };
  if (entry.profile) ref.searchProfile = entry.profile;
  return { source: { kind: 'ifinder-document', ref }, name: entry.title || entry.documentId };
}

/**
 * The reference of an iFinder search: its query, filters and profile, under its name.
 *
 * @param {{ref: Object, name?: string}} search - `destination.saveSearch`'s argument.
 * @returns {{source: {kind: 'ifinder-query', ref: Object}, name: string}}
 */
export function ifinderSearchEntry({ ref = {}, name } = {}) {
  const kept = { query: typeof ref.query === 'string' ? ref.query : '' };
  if (ref.searchProfile) kept.searchProfile = ref.searchProfile;
  if (Array.isArray(ref.filters) && ref.filters.length > 0) kept.filters = ref.filters;
  if (ref.sort) kept.sort = ref.sort;
  return {
    source: { kind: 'ifinder-query', ref: kept },
    name: (name || kept.query || '').trim() || 'iFinder'
  };
}

/**
 * The destination object of a workflow's file input for the iFinder browser.
 *
 * @param {Object} options
 * @param {string} options.inputName - The input's name: the selection is stored per input.
 * @param {string} [options.workflowId]
 * @param {(entries: Object[]) => void} options.onEntries - Adds the references to the input.
 * @param {Set<string>|Iterable<string>} [options.existingDocumentIds] - Documents the input
 *   holds already: left out and said so.
 * @param {string} [options.name] - The input's label, for the review.
 * @returns {Object} A `BrowserDestination`.
 */
export function buildWorkflowInputDestination({
  inputName,
  workflowId = 'workflow',
  onEntries,
  existingDocumentIds,
  name = ''
}) {
  if (typeof onEntries !== 'function') {
    throw new TypeError('buildWorkflowInputDestination needs onEntries');
  }
  const existing = new Set(existingDocumentIds ?? []);
  return {
    kind: 'chat',
    wording: 'workflow',
    key: `workflow:${workflowId}:${inputName}`,
    projectId: null,
    room: {
      used: 0,
      limit: WORKFLOW_INPUT_ADD_LIMIT,
      remaining: WORKFLOW_INPUT_ADD_LIMIT
    },
    modes: ['documents', 'search'],
    editing: null,
    searchRoom: Infinity,
    searchUse: 'scope',
    saveSearch: async search => {
      const entry = ifinderSearchEntry(search);
      onEntries([entry]);
      return { kind: 'added', item: { id: `search-${Date.now()}`, name: entry.name } };
    },
    name,
    sharing: null,
    existingDocumentIds: existing,
    add: async entries => {
      const fresh = entries.filter(entry => !existing.has(entry.documentId));
      const alreadyMember = entries
        .filter(entry => existing.has(entry.documentId))
        .map(entry => entry.documentId);
      const added = fresh.map(ifinderDocumentEntry);
      if (added.length > 0) onEntries(added);
      return {
        items: added.map(entry => ({ id: entry.source.ref.documentId, name: entry.name })),
        added: fresh.map(entry => entry.documentId),
        alreadyMember,
        skipped: []
      };
    }
  };
}

export default buildWorkflowInputDestination;
