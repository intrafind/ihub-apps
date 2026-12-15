// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the iFinder browser attaches documents to: the chat it was opened
 * from (concept `ifinder-project-browser`, section 11.2). A sibling of
 * `projectDestination.js`: the browser reads this plain object and knows
 * nothing about chats.
 *
 * - **Documents** become files of the chat's composer, one per document,
 *   read from iFinder with the user's own rights (the chat's attach by
 *   reference, `useIntegrationDocumentAttachment.js`). They are sent with the
 *   next message, like any attached file.
 * - **A search** ("Attach this search") is kept with the chat as its query,
 *   filters and profile, not as documents: every iFinder search the chat runs
 *   from then on searches only inside it (`integrationSearches`, the server's
 *   `ifinder/chatSearch.js`). The review therefore asks for no best N
 *   (`searchUse: 'scope'`).
 * - **At most {@link CHAT_ATTACH_LIMIT} documents at once**, the number a link
 *   from iFinder hands over; the selection cap tells the user when the
 *   selection is full.
 * - Its texts are the chat's (`wording: 'chat'`, `ifinderBrowser.chat.*`).
 *
 * @module features/ifinder-browser/destinations/chatDestination
 */

/** The most documents one attach takes (`MAX_PENDING_DOCUMENTS` of `pendingDocument.js`). */
export const CHAT_ATTACH_LIMIT = 20;

/**
 * @typedef {Object} ChatDestination
 * @property {'chat'} kind
 * @property {'chat'} wording - The browser reads `ifinderBrowser.chat.*` first.
 * @property {string} key - Storage namespace of the selection: `chat:<appId>:<chatId>`.
 * @property {null} projectId - No "In project" marks.
 * @property {{used: number, limit: number, remaining: number}} room
 * @property {Array<'documents'|'search'>} modes
 * @property {null} editing
 * @property {number} searchRoom - `Infinity`: a search takes no room of the chat.
 * @property {'scope'} searchUse - A search narrows the chat's iFinder searches; it hands over
 *   no documents, so the review shows no best N, order or usage.
 * @property {((search: {ref: Object, name: string}) => Promise<{kind: 'added', item: Object}>)|undefined} saveSearch
 * @property {(error: unknown) => string} [errorMessage]
 * @property {string} name
 * @property {null} sharing - A chat is the user's own.
 * @property {Set<string>} existingDocumentIds - iFinder documents the composer holds already.
 * @property {(entries: Array<{documentId: string, profile?: string|null}>,
 *   options?: {signal?: AbortSignal}) => Promise<Object>} add - Resolves with
 *   `{ items, added, alreadyMember, skipped }`, as a project's batch add.
 */

/**
 * The destination object of a chat for the iFinder browser.
 *
 * @param {Object} options
 * @param {string|null} [options.chatId]
 * @param {string|null} [options.appId]
 * @param {(entries: Array<{documentId: string, profile?: string|null}>,
 *   options: {signal?: AbortSignal}) => Promise<Object>} options.attachDocuments - Attaches
 *   the documents to the composer and answers like a batch add.
 * @param {(search: {ref: Object, name: string}) => Promise<Object>} [options.attachSearch] -
 *   Makes the search the one the chat searches inside and resolves with it; without it the
 *   browser offers documents only.
 * @param {Set<string>|Iterable<string>} [options.existingDocumentIds] - Documents the composer
 *   holds already: left out of the attach and said so.
 * @param {(error: unknown) => string} [options.errorMessage] - The text of a failed search attach.
 * @param {string} [options.name] - The app's name, for the review.
 * @returns {ChatDestination}
 *
 * @example
 * const destination = buildChatDestination({ chatId, appId, attachDocuments, attachSearch });
 * await destination.add([{ documentId: 'doc-1', profile: 'contracts' }], { signal });
 * // { items: [file], added: ['doc-1'], alreadyMember: [], skipped: [] }
 */
export function buildChatDestination({
  chatId = null,
  appId = null,
  attachDocuments,
  attachSearch,
  existingDocumentIds,
  errorMessage,
  name = ''
}) {
  if (typeof attachDocuments !== 'function') {
    throw new TypeError('buildChatDestination needs attachDocuments');
  }
  const searches = typeof attachSearch === 'function';
  return {
    kind: 'chat',
    wording: 'chat',
    key: `chat:${appId || 'app'}:${chatId || 'new'}`,
    projectId: null,
    room: { used: 0, limit: CHAT_ATTACH_LIMIT, remaining: CHAT_ATTACH_LIMIT },
    modes: searches ? ['documents', 'search'] : ['documents'],
    editing: null,
    searchRoom: Infinity,
    searchUse: 'scope',
    saveSearch: searches
      ? async ({ ref, name: searchName }) => ({
          kind: 'added',
          item: await attachSearch({ ref, name: searchName })
        })
      : undefined,
    errorMessage,
    name,
    sharing: null,
    existingDocumentIds: new Set(existingDocumentIds ?? []),
    add: (entries, { signal } = {}) => attachDocuments(entries, { signal })
  };
}

export default buildChatDestination;
