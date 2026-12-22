// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sources of a scheduled task, as the project "Add item" dialog adds them
 * (`AddProjectItemDialog` with `variant="task"`): what a request of the dialog
 * becomes for the task's file endpoint (`POST /api/schedules/:taskId/files`).
 *
 * A source is an *entry*: held by the editor while the task is created, and
 * uploaded once the task exists; on a saved task it is uploaded at once.
 *
 * @module features/tasks/utils/taskSources
 */
import { isItemReadable, PROJECT_ITEM_KIND } from '../../projects/utils/projectItems';

/** Most projects a task may work with (the server's `MAX_TASK_PROJECTS`). */
export const MAX_TASK_PROJECTS = 10;

/** The most iFinder documents one add takes, as a chat's attach. */
export const IFINDER_ADD_LIMIT = 20;

/** The longest name a written text gets from its first line. */
const MAX_TEXT_NAME_CHARS = 60;

/**
 * @typedef {Object} TaskSourceEntry
 * @property {string} key - Unique in the list, for React.
 * @property {string} name
 * @property {string} kind - `upload`, `text`, or the kind of the source.
 * @property {number} [size] - Bytes, for an uploaded file or a text.
 * @property {string} [mimeType]
 * @property {boolean} refreshOnRun - Read again before every run.
 * @property {Object} [ref] - Where the source lives.
 * @property {File|Object} payload - What the file endpoint takes.
 */

let lastKey = 0;
const nextKey = () => `source-${(lastKey += 1)}`;

/**
 * The entry of an uploaded file.
 *
 * @param {File} file
 * @returns {TaskSourceEntry}
 */
export function fileEntry(file) {
  return {
    key: nextKey(),
    name: file.name,
    kind: 'upload',
    size: file.size,
    mimeType: file.type,
    refreshOnRun: false,
    payload: file
  };
}

/** The first line with words in it, short enough for a name. */
function firstLine(text) {
  const line = String(text)
    .split('\n')
    .map(part => part.trim())
    .find(Boolean);
  return (line || '').slice(0, MAX_TEXT_NAME_CHARS).trim();
}

/** What an entry is called when the request names nothing. */
function nameOfRef(kind, ref = {}) {
  if (kind === 'url') return String(ref.url || '').replace(/^https?:\/\//i, '');
  return ref.name || ref.pageId || ref.documentId || kind;
}

/**
 * The entry of a request the dialog built (`addItem`): a written text, or a
 * source the server reads. The dialog's one option arrives as `pinned` and
 * means "read again before every run" here.
 *
 * @param {{kind: string, ref?: Object, name?: string, pinned?: boolean, text?: string}} body
 * @param {{language?: string, displayName?: string}} [options] - `language`: of an iHub page that
 *   names none (a run has no reader whose language could decide); `displayName`: what the list
 *   shows when the request has no name.
 * @returns {TaskSourceEntry}
 */
export function requestEntry(body, { language, displayName } = {}) {
  if (typeof body.text === 'string') {
    const name = body.name || firstLine(body.text);
    return {
      key: nextKey(),
      name,
      kind: 'text',
      size: new TextEncoder().encode(body.text).length,
      mimeType: 'text/plain',
      refreshOnRun: false,
      payload: { name, mimeType: 'text/plain', text: body.text }
    };
  }
  const ref =
    body.kind === 'page' && !body.ref?.language && language ? { ...body.ref, language } : body.ref;
  const refreshOnRun = body.pinned === true;
  return {
    key: nextKey(),
    name: body.name || displayName || nameOfRef(body.kind, ref),
    kind: body.kind,
    refreshOnRun,
    ref,
    payload: {
      ...(body.name ? { name: body.name } : {}),
      source: { kind: body.kind, ref, refreshOnRun }
    }
  };
}

/**
 * Whether a task can read a document of a project: its text is there, it may be
 * given to the AI, and it is a document, not a saved search.
 *
 * @param {Object} item
 * @returns {boolean}
 */
export function canUseProjectDocument(item) {
  return isItemReadable(item) && item.excludedFromAi !== true && item.kind !== 'ifinder-query';
}

/** Items of a project that hold no document of their own: the original is read instead. */
const LINK_KINDS = Object.freeze(['page', 'ifinder-document', PROJECT_ITEM_KIND]);

/**
 * The request that adds one document of a project to a task: a link is added as
 * what it points to, any other document by its project and id.
 *
 * @param {string} projectId
 * @param {Object} item
 * @param {{pinned: boolean}} options
 * @returns {{kind: string, ref: Object, name: string, pinned: boolean}}
 */
export function projectDocumentRequest(projectId, item, { pinned }) {
  const link = LINK_KINDS.includes(item.kind) && item.ref;
  return {
    kind: link ? item.kind : PROJECT_ITEM_KIND,
    ref: link ? item.ref : { projectId, itemId: item.id },
    name: item.name,
    pinned
  };
}

/** What tells one source of a kind from another. */
const SOURCE_KEYS = Object.freeze({
  page: ref => ref?.pageId,
  'ifinder-document': ref => ref?.documentId,
  [PROJECT_ITEM_KIND]: ref => ref && `${ref.projectId}/${ref.itemId}`
});

/**
 * Whether a task has a document of a project already, as {@link projectDocumentRequest}
 * adds it: a link counts as what it points to.
 *
 * @param {string} projectId
 * @param {Object} item
 * @param {Array<{kind: string, ref: Object}>} sources - What the task has.
 * @returns {boolean}
 */
export function hasProjectDocument(projectId, item, sources) {
  const { kind, ref } = projectDocumentRequest(projectId, item, { pinned: false });
  const keyOf = SOURCE_KEYS[kind];
  const key = keyOf(ref);
  return Boolean(key) && sources.some(source => source.kind === kind && keyOf(source.ref) === key);
}

/** The code the iFinder browser explains (`review/outcome.js`) for a refusal of the endpoint. */
function browserCode(code) {
  if (/^QUOTA_/.test(code) && code !== 'QUOTA_FILE_BYTES') return 'QUOTA_FILES';
  if (code === 'SOURCE_GONE') return 'NOT_FOUND';
  if (code === 'SOURCE_FORBIDDEN') return 'FORBIDDEN';
  if (code === 'SOURCE_FAILED' || code === 'SOURCE_UNAVAILABLE') return 'UPSTREAM_ERROR';
  return code;
}

/**
 * Where the iFinder browser adds documents to: a scheduled task. A sibling of
 * `ifinder-browser/destinations/chatDestination.js`. Documents only: a task has
 * nothing that reads a saved search.
 *
 * @param {Object} options
 * @param {string|null} options.taskId - Null while the task is created.
 * @param {Iterable<string>} options.existingDocumentIds - Documents the task has already.
 * @param {(body: Object) => Promise<Object>} options.addItem
 * @param {(error: unknown) => string} options.errorCode - The server's code of a failed add.
 * @returns {Object} A `BrowserDestination`.
 */
export function buildTaskDestination({ taskId, existingDocumentIds, addItem, errorCode }) {
  const existing = new Set(existingDocumentIds);
  // Added through this destination: a retry after a partial add leaves them out.
  const done = new Set();
  return {
    kind: 'chat',
    wording: 'task',
    key: `task:${taskId || 'new'}`,
    projectId: null,
    room: { used: 0, limit: IFINDER_ADD_LIMIT, remaining: IFINDER_ADD_LIMIT },
    modes: ['documents'],
    editing: null,
    searchRoom: Infinity,
    searchUse: 'scope',
    name: '',
    sharing: null,
    existingDocumentIds: existing,
    add: async (entries, { signal } = {}) => {
      const result = { items: [], added: [], alreadyMember: [], skipped: [] };
      // One at a time: the task's quota is checked per file.
      for (const { documentId, profile, title } of entries) {
        if (signal?.aborted) break;
        if (existing.has(documentId) || done.has(documentId)) {
          result.alreadyMember.push(documentId);
          continue;
        }
        try {
          const item = await addItem({
            kind: 'ifinder-document',
            ref: { documentId, ...(profile ? { searchProfile: profile } : {}) },
            ...(title ? { name: title } : {}),
            pinned: true
          });
          done.add(documentId);
          result.items.push(item);
          result.added.push(documentId);
        } catch (error) {
          result.skipped.push({ documentId, code: browserCode(errorCode(error)) });
        }
      }
      return result;
    }
  };
}
