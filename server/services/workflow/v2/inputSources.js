// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files of a workflow's file inputs that come from somewhere else than an
 * upload: a connected storage, a document of a project or a whole project, or
 * an iFinder document. A search is no file: it is a Start input of type
 * `search`, which Find documents runs (`FindDocumentsStep.js`). The start dialog sends them as
 * references, `{ source: { kind, ref }, name }`; the run reads them once, when
 * it starts, with the rights of the person who starts it, and keeps their text
 * in its start data. A run that resumes reads what was read then, never again.
 *
 * Uploaded files (their text read in the browser) pass through as they are.
 *
 * @module services/workflow/v2/inputSources
 */
import { recordWorkflowInputSource } from '../../../telemetry/metrics.js';
import logger from '../../../utils/logger.js';
import { PROJECT_ITEM_KIND } from '../../projects/projectItemKindId.js';
import { ServiceError } from '../../../utils/ServiceError.js';

const COMPONENT = 'WorkflowInputSources';

/** Connected storages: the file is fetched and its text extracted. */
export const STORAGE_SOURCE_KINDS = Object.freeze(['nextcloud', 'office365', 'google-drive']);

/** Read as a project reads a linked item: iFinder with the reader's rights, a project's document. */
export const LINK_SOURCE_KINDS = Object.freeze(['ifinder-document', PROJECT_ITEM_KIND]);

/** Every document of a project the reader may use. */
export const WHOLE_PROJECT_KIND = 'project';

/** Every kind a file input takes as a reference. */
export const INPUT_SOURCE_KINDS = Object.freeze([
  ...STORAGE_SOURCE_KINDS,
  ...LINK_SOURCE_KINDS,
  WHOLE_PROJECT_KIND
]);

/** The largest file a connected storage may hand in, as a chat takes it. */
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;

/** The kinds the counter may name; anything else is `other`. */
const METRIC_KINDS = new Set(INPUT_SOURCE_KINDS);

/** The codes a refused or failed reference is answered with (registry codes). */
const ANSWER_CODES = {
  forbidden: 'SOURCE_FORBIDDEN',
  gone: 'SOURCE_GONE',
  invalid: 'SOURCE_INVALID',
  failed: 'SOURCE_FAILED'
};

/** What the person is told, per outcome: never a name, a query or the source's message. */
const ANSWER_TEXTS = {
  forbidden: 'you may not read one of them',
  gone: 'one of them is gone',
  invalid: 'one of them is not a source a workflow can read',
  failed: 'one of them could not be read'
};

/** Whether an entry of a file input is a reference to read. */
export function isSourceEntry(entry) {
  return Boolean(
    entry && typeof entry === 'object' && entry.source && typeof entry.source === 'object'
  );
}

/**
 * The inputs of an earlier run as a new run takes them. Of a file read from a
 * source, a run keeps the text and only the kind of the source. With that
 * `source` the engine would try, and fail, to read the file again.
 *
 * @param {Object} workflow - The definition the earlier run executed.
 * @param {Object} inputs
 * @returns {Object}
 */
export function withoutReadSources(workflow, inputs) {
  const start = (workflow?.steps || []).find(step => step?.kind === 'start');
  return Object.fromEntries(
    Object.entries(inputs || {}).map(([name, value]) => [
      name,
      start?.inputs?.[name]?.type === 'files' ? withoutReadSource(value) : value
    ])
  );
}

function withoutReadSource(value) {
  if (Array.isArray(value)) return value.map(withoutReadSource);
  if (!isSourceEntry(value) || value.source.ref || typeof value.text !== 'string') return value;
  const { source: _read, ...file } = value;
  return file;
}

/** The outcome a failure is counted under. */
function outcomeOf(error) {
  const code = error?.code || '';
  if (code === 'SOURCE_FORBIDDEN' || code === 'INTEGRATION_SCOPE_NOT_ALLOWED') return 'forbidden';
  if (code === 'SOURCE_GONE') return 'gone';
  if (code === 'INVALID_REF' || code === 'SOURCE_INVALID' || code === 'KIND_UNKNOWN') {
    return 'invalid';
  }
  return 'failed';
}

/**
 * How the sources are read; a test hands in its own. Loaded on first use: the
 * engine imports this module, and a run without such references should not
 * load the extraction, the chat files or the project code.
 */
const DEFAULT_READERS = Object.freeze({
  itemText: async (...args) =>
    (await import('../../knowledge/ItemTextService.js')).getItemText(...args),
  sourceFile: async (...args) =>
    (await import('../../chatFiles/fileSources.js')).fetchSourceFile(...args),
  extract: async (input, options) => {
    const { extractText, MAX_TEXT_CHARS } = await import('../../projects/extractText.js');
    return extractText(input, { maxChars: MAX_TEXT_CHARS, ...options });
  },
  project: async (...args) =>
    (await import('../../projects/projectItemLinks.js')).loadUsableProject(...args)
});

/** A link item as the item text reader takes it; never stored. */
function linkItemOf(kind, ref) {
  return { id: 'workflow-input', kind, ref, status: 'ready', storage: 'link' };
}

/** A name for a file of a reference: what the dialog showed, else what the source says. */
function nameOf(entry, fallback) {
  const given = typeof entry.name === 'string' ? entry.name.trim() : '';
  return given || fallback || 'document';
}

/** One read file, in the shape the steps read files in. */
function fileOf(name, text, kind) {
  return { name, title: name, text, source: { kind } };
}

/**
 * Read one reference with the rights of `user`.
 *
 * @param {{source: {kind: string, ref: Object}, name?: string}} entry
 * @param {Object} user
 * @param {{signal?: AbortSignal, readers: typeof DEFAULT_READERS}} options
 * @returns {Promise<Array<{name: string, title: string, text: string, source: {kind: string}}>>}
 */
async function readEntry(entry, user, { signal, readers }) {
  const { kind, ref } = entry.source;
  if (!INPUT_SOURCE_KINDS.includes(kind) || !ref || typeof ref !== 'object') {
    throw new ServiceError('SOURCE_INVALID', 'This file source is not supported');
  }
  if (STORAGE_SOURCE_KINDS.includes(kind)) {
    const file = await readers.sourceFile({
      source: { kind, ref },
      user,
      maxBytes: MAX_SOURCE_BYTES,
      signal
    });
    const { text } = await readers.extract({
      bytes: file.bytes,
      contentType: file.contentType,
      name: file.name
    });
    return [fileOf(nameOf(entry, file.name), text, kind)];
  }
  const ctx = { user, purpose: 'workflow' };
  if (kind === WHOLE_PROJECT_KIND) {
    const project = await readers.project(ref.projectId, user);
    const files = [];
    for (const item of readableItemsOf(project)) {
      files.push(
        fileOf(item.name || item.id, await projectItemText(project, item, ctx, readers), kind)
      );
    }
    return files;
  }
  if (kind === PROJECT_ITEM_KIND) {
    // A document that is itself a link to another project's document is read
    // as its project reads it: a link to a link is not read.
    const project = await readers.project(ref.projectId, user);
    const item = (project.items || []).find(candidate => candidate?.id === ref.itemId);
    if (item?.kind === PROJECT_ITEM_KIND) {
      const text = await projectItemText(project, item, ctx, readers);
      return [fileOf(nameOf(entry, item.name || ref.itemId), text, kind)];
    }
  }
  const { text } = await readers.itemText(null, linkItemOf(kind, ref), ctx);
  return [fileOf(nameOf(entry, ref.documentId || ref.itemId), text, kind)];
}

/**
 * The text of one item of a project the reader may use: a stored document
 * through a link to it (the same checks as a single document), a link to
 * another project's document as it is.
 */
async function projectItemText(project, item, ctx, readers) {
  if (item.kind === PROJECT_ITEM_KIND) {
    return (await readers.itemText(project, item, ctx)).text;
  }
  const link = linkItemOf(PROJECT_ITEM_KIND, { projectId: project.id, itemId: item.id });
  return (await readers.itemText(null, link, ctx)).text;
}

/**
 * How many files the entries of an input become once read: a whole project
 * counts its documents. Checked before anything is read, so a start that
 * would hold too many files is refused at once, not after every document
 * was read.
 *
 * @throws {ServiceError} `VALIDATION_FAILED` (400) naming the input in `details.input`.
 */
async function assertWithinMaxFiles(name, maxFiles, list, user, readers) {
  let count = 0;
  for (const entry of list) {
    if (isSourceEntry(entry) && entry.source.kind === WHOLE_PROJECT_KIND && entry.source.ref) {
      let project = null;
      try {
        project = await readers.project(entry.source.ref.projectId, user);
      } catch {
        // Counted as one: reading it below says why it cannot be used.
      }
      count += project ? readableItemsOf(project).length : 1;
    } else {
      count += 1;
    }
  }
  if (count > maxFiles) {
    throw new ServiceError(
      'VALIDATION_FAILED',
      `The input "${name}" takes at most ${maxFiles} files; the chosen files and projects hold ${count}`,
      { details: { input: name, maxFiles, count } }
    );
  }
}

/** What the person is told when a project input cannot be used, per outcome. */
const PROJECT_ANSWER_TEXTS = {
  forbidden: 'you may not use it',
  gone: 'it is gone',
  invalid: 'it is not a project',
  failed: 'it could not be opened'
};

/**
 * Check, at the start, that the person may use each project a Start input of
 * type `project` names, and keep its name with it (`{ id, name }`). A Find
 * documents step searches the project later, with the same rights checked
 * again; a project the person may not use fails the start, not a step.
 *
 * @returns {Promise<Object>} The start data with each picked project as `{ id, name }`.
 */
async function checkProjectInputs(start, data, user, readers) {
  const inputs = Object.entries(start?.inputs || {}).filter(
    ([, input]) => input?.type === 'project'
  );
  let resolved = data;
  for (const [name] of inputs) {
    const value = data?.[name];
    const id = typeof value === 'string' ? value.trim() : value?.id;
    if (typeof id !== 'string' || !id) continue;
    try {
      if (!user?.id || user.id === 'anonymous') {
        throw new ServiceError('SOURCE_FORBIDDEN', 'Sign in to use a project');
      }
      const project = await readers.project(id, user);
      recordWorkflowInputSource({ kind: 'project', outcome: 'read' });
      resolved = { ...resolved, [name]: { id, name: String(project?.name || id) } };
    } catch (error) {
      const outcome = outcomeOf(error);
      recordWorkflowInputSource({ kind: 'project', outcome });
      logger.info('A project input could not be used', {
        component: COMPONENT,
        code: error?.code || 'SOURCE_FAILED'
      });
      throw new ServiceError(
        ANSWER_CODES[outcome],
        `The project of the input "${name}" cannot be used: ${PROJECT_ANSWER_TEXTS[outcome]}`,
        { details: { input: name } }
      );
    }
  }
  return resolved;
}

/** The documents of a project that can be read: ready, or stale but still there. */
function readableItemsOf(project) {
  return (project.items || []).filter(item => item.status === 'ready' || item.status === 'stale');
}

/**
 * Read the references of every file input of the Start step into files, in
 * their place. Values that are no references stay as they are.
 *
 * @param {Object} workflow - The version 2 definition.
 * @param {Object} data - The start data; not changed.
 * @param {Object|null|undefined} user - Whose rights the sources are read with.
 * @param {{signal?: AbortSignal, readers?: Partial<typeof DEFAULT_READERS>}} [options] -
 *   `readers`: how the sources are read (tests).
 * @returns {Promise<Object>} The start data with the files read.
 * @throws {ServiceError} `SOURCE_INVALID` (400), `SOURCE_FORBIDDEN` (403), `SOURCE_GONE` (404)
 *   or `SOURCE_FAILED` (502), naming the input in `details.input`.
 */
export async function resolveInputSources(workflow, data, user, options = {}) {
  const readers = { ...DEFAULT_READERS, ...options.readers };
  // A project is loaded once per start: to count its documents, then to read them.
  const projects = new Map();
  const loadProject = readers.project;
  readers.project = (projectId, who) => {
    if (!projects.has(projectId)) projects.set(projectId, loadProject(projectId, who));
    return projects.get(projectId);
  };
  const start = (workflow?.steps || []).find(step => step?.kind === 'start');
  let resolved = await checkProjectInputs(start, data, user, readers);
  const inputs = Object.entries(start?.inputs || {}).filter(([, input]) => input?.type === 'files');
  if (inputs.length === 0) return resolved;
  for (const [name, input] of inputs) {
    const value = data?.[name];
    const list = Array.isArray(value) ? value : value ? [value] : [];
    if (!list.some(isSourceEntry)) continue;
    if (!user?.id || user.id === 'anonymous') {
      throw new ServiceError('SOURCE_FORBIDDEN', 'Sign in to use files from other places');
    }
    if (input.maxFiles) await assertWithinMaxFiles(name, input.maxFiles, list, user, readers);
    const files = [];
    for (const entry of list) {
      if (!isSourceEntry(entry)) {
        files.push(entry);
        continue;
      }
      const kind = METRIC_KINDS.has(entry.source.kind) ? entry.source.kind : 'other';
      try {
        files.push(...(await readEntry(entry, user, { signal: options.signal, readers })));
        recordWorkflowInputSource({ kind, outcome: 'read' });
      } catch (error) {
        recordWorkflowInputSource({ kind, outcome: outcomeOf(error) });
        logger.info('A file input source could not be read', {
          component: COMPONENT,
          kind,
          code: error?.code || 'SOURCE_FAILED'
        });
        const outcome = outcomeOf(error);
        throw new ServiceError(
          ANSWER_CODES[outcome],
          `The files of the input "${name}" could not be read: ${ANSWER_TEXTS[outcome]}`,
          { details: { input: name } }
        );
      }
    }
    resolved = { ...resolved, [name]: files };
  }
  return resolved;
}
