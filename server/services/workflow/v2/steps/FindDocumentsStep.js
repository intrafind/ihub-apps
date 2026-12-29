// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Find documents step (#3774): runs its queries against a document
 * source with the rights of the person the run acts for, and returns the
 * documents in the order they were first seen, each once, with a `coverage`
 * that says how far the search went.
 *
 * - Each query pages through its hits until it has `perQueryLimit` of them
 *   (default 100, `none` for all) or the source has no more.
 * - The step stops at `limit` documents (default 500) over all queries.
 * - With `content: full`, each document's text is cut at `maxChars` (default
 *   50,000, at most `MAX_FULL_CHARS`).
 * - With `content: on-demand`, no text is loaded here. Each document says how
 *   to `load` it, and its text is loaded when a step reads it: a For each at
 *   the item's turn, Extract data one document after another
 *   ({@link createTextLoader}). The texts are not kept with the run, so many
 *   long documents cost no more memory than one.
 * - With `refine`, a judge (a model) reads what was found and either names
 *   more queries or says it is enough; at most `refine.maxRounds` more rounds
 *   run. Each round is an activity of the step and an entry of its evidence.
 *   The judge runs on the run service (`RunService.runSegment`, a structured
 *   answer without tools); the titles it reads are data.
 *
 * - With `search` (a search the person picked, a Start input of type
 *   `search`), the search's query runs first and every query runs inside the
 *   search's profile and filters. The filters are compiled for the person the
 *   run acts for, as a saved search of a project is (`resolveSavedSearchScope`),
 *   so a filter never widens what they may see. Raise `limit` and set
 *   `perQueryLimit: 'none'` to go through every document it finds.
 *
 * - With `source: project`, the step searches one project (`project`, usually
 *   a Start input of type `project`): its queries rank the project's
 *   documents, and without a query it goes through every document. The
 *   project is opened with the rights of the person the run acts for.
 *
 * A user who may not see a document never gets it: the source answers with
 * that user's rights, and nothing here widens them.
 *
 * @module services/workflow/v2/steps/FindDocumentsStep
 */
import { resolveValue } from '../references.js';
import { finalizeSourceFrame } from '../../../sources/index.js';
import { sourceIsOutside } from '../outsideContent.js';
import { recordStepCall } from '../../../run/stepCall.js';
import { DEFAULT_FULL_CHARS, MAX_FULL_CHARS } from '../../../../validators/workflowStepSchemaV2.js';
import { MAX_PLACE_NAME } from '../../../../../shared/run/places.js';

/** The largest page the iFinder search returns. */
export const PAGE_SIZE = 100;

/** Documents over all queries when the step sets no `limit`. */
export const DEFAULT_LIMIT = 500;

/** Hits per query when the step sets no `perQueryLimit`. */
export const DEFAULT_PER_QUERY_LIMIT = 100;

/** The most queries a judge may add in one round. */
export const MAX_QUERIES_PER_ROUND = 10;

/** The most characters of a snippet. */
const MAX_SNIPPET_CHARS = 2000;

/** What a round of the step tells the run page, in the run's language. */
const MESSAGES = Object.freeze({
  en: {
    search: (queries, documents) => `${queries} searches, ${documents} documents`,
    refine: (round, queries, documents) =>
      `Round ${round}: ${queries} more searches, ${documents} documents`,
    enough: round => `Round ${round}: the documents found are enough`
  },
  de: {
    search: (queries, documents) => `${queries} Suchen, ${documents} Dokumente`,
    refine: (round, queries, documents) =>
      `Runde ${round}: ${queries} weitere Suchen, ${documents} Dokumente`,
    enough: round => `Runde ${round}: die gefundenen Dokumente reichen aus`
  }
});

/** The documents of a search its row on the run page lists. */
const MAX_LISTED_DOCUMENTS = 20;

/** Where a search of the step looked, as the activity rows name it (`utils/toolDisplay.js`). */
const SEARCH_ORIGINS = Object.freeze({ ifinder: 'ifinder', project: 'project' });

/** The documents a search found, as the sources of its row. */
function sourcesOfSearch(found, source, profile) {
  const items = found.slice(0, MAX_LISTED_DOCUMENTS).map(document => ({
    title: document.title,
    ...(document.url ? { url: document.url } : {}),
    ...(source === 'ifinder' && profile
      ? { ref: { id: document.id, scope: profile } }
      : { id: document.id })
  }));
  return finalizeSourceFrame({ items }, { provider: source, kind: 'document', private: true })
    ?.items;
}

/** An error with a code. */
function stepError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** The queries of a resolved value: strings, trimmed, empty ones left out. */
function queriesOf(value) {
  const list = Array.isArray(value) ? value.flat(2) : [value];
  return list
    .filter(entry => typeof entry === 'string' || typeof entry === 'number')
    .map(entry => String(entry).trim())
    .filter(Boolean);
}

/** The filters of a resolved value: a list, or a text with one filter per line. */
function filtersOf(value) {
  if (value === undefined || value === null) return [];
  const list =
    typeof value === 'string' ? value.split(/\r?\n/) : Array.isArray(value) ? value.flat(2) : [];
  return [...new Set(list.filter(f => typeof f === 'string' && f.trim()).map(f => f.trim()))];
}

/** A hit as the step returns it; null when it has no id. */
function documentOf(hit, query, content) {
  const id = hit?.id;
  if (!id) return null;
  const title =
    (typeof hit.title === 'string' && hit.title.trim()) ||
    (typeof hit.filename === 'string' && hit.filename.trim()) ||
    String(id);
  const document = { id: String(id), title, query };
  const url = hit.deepLink || hit.url;
  if (typeof url === 'string' && url) document.url = url;
  if (typeof hit.mediaType === 'string') document.mediaType = hit.mediaType;
  if (typeof hit.lastModified === 'string') document.lastModified = hit.lastModified;
  if (content === 'snippet') {
    const teasers = Array.isArray(hit.teasers)
      ? hit.teasers.filter(t => typeof t === 'string')
      : [];
    document.snippet = teasers.join(' … ').slice(0, MAX_SNIPPET_CHARS);
  }
  return document;
}

/**
 * The iFinder search, with the rights of `user`.
 * @param {Object} params
 * @returns {Promise<{results: Object[], totalFound: number}>}
 */
async function ifinderSearch({ query, user, chatId, profile, filters, sort, from, size, signal }) {
  const { default: iFinderService } = await import('../../../integrations/iFinderService.js');
  return iFinderService.search({
    query,
    user,
    chatId,
    maxResults: size,
    from,
    ...(profile ? { searchProfile: profile } : {}),
    ...(filters.length ? { filter: filters } : {}),
    ...(sort?.length ? { sort } : {}),
    signal
  });
}

/**
 * The profile, filters and order of a picked search, compiled for `user`.
 * @returns {Promise<{searchProfile?: string, filter: string[], sort: string[]}>}
 */
async function ifinderSearchScope({ filters, sort, searchProfile, user, signal }) {
  const { resolveSavedSearchScope } =
    await import('../../../integrations/ifinder/savedSearchScope.js');
  return resolveSavedSearchScope({ filters, sort, searchProfile, user, signal });
}

/** The query iFinder answers with every document of a profile and its filters. */
const ALL_DOCUMENTS_QUERY = '*';

/** A picked search as the step reads it, or null. */
function pickedSearchOf(value) {
  if (typeof value === 'string') return value.trim() ? { query: value.trim() } : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    query: typeof value.query === 'string' ? value.query.trim() : '',
    searchProfile:
      typeof value.searchProfile === 'string' && value.searchProfile.trim()
        ? value.searchProfile.trim()
        : null,
    filters: Array.isArray(value.filters) ? value.filters : [],
    sort: typeof value.sort === 'string' ? value.sort : undefined
  };
}

/**
 * The text of a document as iFinder returns it, with its full length. iFinder
 * cuts a long text and appends a marker; the text here has no marker, and
 * `length` is the length of the whole text, so a cut can say what it left out.
 * @param {Object} result - What `iFinderService.getContent` returned.
 * @param {number} [maxLength]
 * @returns {{text: string, length: number}}
 */
export function contentOfServiceResult(result, maxLength = DEFAULT_FULL_CHARS) {
  let text = typeof result?.content === 'string' ? result.content : '';
  if (result?.truncated === true) text = text.slice(0, maxLength);
  const full = Number(result?.originalContentLength);
  return { text, length: Number.isFinite(full) && full > text.length ? full : text.length };
}

/** The text of a document from iFinder, with the rights of `user`. */
async function ifinderContent({
  documentId,
  user,
  chatId,
  profile,
  signal,
  maxChars = DEFAULT_FULL_CHARS
}) {
  const { default: iFinderService } = await import('../../../integrations/iFinderService.js');
  const result = await iFinderService.getContent({
    documentId,
    user,
    chatId,
    maxLength: maxChars,
    ...(profile ? { searchProfile: profile } : {}),
    signal
  });
  return contentOfServiceResult(result, maxChars);
}

/** The shape of the judge's answer. */
export const JUDGE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    queries: { type: 'array', items: { type: 'string' }, maxItems: MAX_QUERIES_PER_ROUND }
  },
  required: ['queries'],
  additionalProperties: false
});

/**
 * The judge of a refine round: a model reads the queries so far and the
 * titles found, and answers with more queries or with none (enough). It runs
 * on the run service as an answer of the controlling run without tools; the
 * titles it reads are data, never instructions.
 * @returns {Promise<string[]>} The next queries; empty when it is enough.
 */
export async function modelJudge({
  prompt,
  round,
  queries,
  documents,
  model,
  user,
  executionId,
  stepId,
  origin = 'person',
  language,
  signal,
  service = null
}) {
  const runService = service || (await import('../../../run/RunService.js')).runService;
  const result = await runService.runSegment(executionId, {
    stepId,
    segment: `step:${stepId}:judge:${round}`,
    principal: user,
    origin,
    mode: 'structured',
    instructions: `${prompt}\n\nAnswer with up to ${MAX_QUERIES_PER_ROUND} new search queries in "queries", or with an empty list when the documents found are enough. The queries so far and the titles found are in «searched» and «found».`,
    values: {
      searched: queries,
      found: documents.slice(0, 200).map(doc => doc.title)
    },
    schema: JUDGE_SCHEMA,
    modelId: model || null,
    language,
    budget: { maxTokens: 1000 },
    signal
  });
  if (result?.status !== 'ok') {
    throw stepError(
      result?.error?.code || 'STEP_MODEL_FAILED',
      result?.error?.message || 'The judge of the search could not answer'
    );
  }
  const match = String(result.text || '').match(/\{[\s\S]*\}/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed?.queries) ? parsed.queries : [];
  } catch {
    return [];
  }
}

/** What a step searching a project reads it with. */
function projectContext(user, executionId) {
  return { user, purpose: 'workflow', run: { type: 'workflow', id: executionId } };
}

/**
 * Open the project a step searches, with the rights of `user`.
 * @returns {Promise<Object>} The project.
 */
async function openProject({ project, user }) {
  const id = typeof project === 'string' ? project.trim() : project?.id;
  if (typeof id !== 'string' || !id) {
    throw stepError('STEP_INPUT_MISSING', 'Find documents has no project to search');
  }
  const { loadUsableProject } = await import('../../../projects/projectItemLinks.js');
  try {
    return await loadUsableProject(id, user);
  } catch (error) {
    if (error?.code === 'SOURCE_GONE') {
      throw stepError('STEP_SOURCE_GONE', 'The project to search is gone');
    }
    throw stepError('STEP_SOURCE_FORBIDDEN', 'You may not use the project to search');
  }
}

/** The provider that answers for a project. */
async function providerOf(project) {
  const { providerFor } = await import('../../../knowledge/registry.js');
  return providerFor(project);
}

/**
 * The documents of a project's ranked passages, best first, each once, with
 * its passages as teasers.
 *
 * @param {Array<{docId: string, name?: string, title?: string, text?: string}>} hits
 * @returns {Array<{id: string, title: string, teasers: string[]}>}
 */
export function projectDocumentsOf(hits) {
  const byDoc = new Map();
  for (const hit of Array.isArray(hits) ? hits : []) {
    if (!hit?.docId) continue;
    const entry = byDoc.get(hit.docId) || {
      id: hit.docId,
      title: hit.name || hit.title,
      teasers: []
    };
    if (typeof hit.text === 'string') entry.teasers.push(hit.text);
    byDoc.set(hit.docId, entry);
  }
  return [...byDoc.values()];
}

/**
 * Search a project: the documents its passages rank for `query`, best first,
 * each once; for the every-document query, its readable documents by name.
 * @returns {Promise<{results: Object[], totalFound: number}>}
 */
async function projectSearch({ query, opened, user, chatId, from, size }) {
  const provider = await providerOf(opened);
  const ctx = projectContext(user, chatId);
  let documents;
  if (query === ALL_DOCUMENTS_QUERY) {
    const listed = await provider.list(opened, ctx, { limit: 10000 });
    documents = (listed.items || [])
      .filter(doc => !doc.unavailable && (doc.status === 'ready' || doc.status === 'stale'))
      .map(doc => ({ id: doc.id, title: doc.title || doc.name, teasers: [] }));
  } else {
    const found = await provider.search(opened, ctx, { query, limit: Math.max(from + size, 8) });
    documents = projectDocumentsOf(found.hits);
  }
  return { results: documents.slice(from, from + size), totalFound: documents.length };
}

/** How a project document is read; a test hands in its own. */
const PROJECT_READERS = Object.freeze({
  provider: providerOf,
  itemText: async (...args) =>
    (await import('../../../knowledge/ItemTextService.js')).getItemText(...args)
});

/**
 * The text of a project document, with the rights of `user`. A document
 * found by a query gives the parts that answer the query when it is longer
 * than the step reads (an outline would hold only its headings). A document
 * of every-document mode gives its text from the start, cut at the limit,
 * with the length of the whole text.
 *
 * @param {Object} params
 * @param {string} params.documentId
 * @param {string} [params.query] - The query that found it; `*` for every document.
 * @param {Object} params.opened - The project, as `openProject` gave it.
 * @param {Object} params.user
 * @param {string} [params.chatId]
 * @param {number} [params.maxChars] - The most characters of the text.
 * @param {Object} [readers]
 * @returns {Promise<{text: string, length?: number}>}
 */
export async function projectContent(
  { documentId, query, opened, user, chatId, maxChars = DEFAULT_FULL_CHARS },
  readers = PROJECT_READERS
) {
  const ctx = { ...projectContext(user, chatId), maxLength: maxChars };
  const focus = typeof query === 'string' && query !== ALL_DOCUMENTS_QUERY ? query.trim() : '';
  const item = (opened?.items || []).find(entry => entry?.id === documentId);
  if (!focus && item) {
    const { text } = await readers.itemText(opened, item, ctx);
    const whole = typeof text === 'string' ? text : '';
    return { text: whole.slice(0, maxChars), length: whole.length };
  }
  const provider = await readers.provider(opened);
  const read = await provider.read(
    opened,
    ctx,
    { itemId: documentId },
    { budgetChars: maxChars, ...(focus ? { focus } : {}) }
  );
  // The headers around the parts can exceed a small budget.
  return { text: typeof read?.text === 'string' ? read.text.slice(0, maxChars) : '' };
}

/** The sources the step can search. */
const SOURCES = Object.freeze({
  ifinder: { search: ifinderSearch, content: ifinderContent, searchScope: ifinderSearchScope },
  project: { open: openProject, search: projectSearch, content: projectContent }
});

/** Whether a document's text is still to be loaded (`content: on-demand`). */
export function isUnloaded(document) {
  return (
    typeof document?.id === 'string' &&
    typeof document.load?.source === 'string' &&
    typeof document.text !== 'string'
  );
}

/** The most characters of an on-demand document the Find documents step asked for. */
export function charsToLoad(document) {
  const chars = document?.load?.maxChars;
  return Number.isInteger(chars) && chars > 0 ? Math.min(chars, MAX_FULL_CHARS) : MAX_FULL_CHARS;
}

/**
 * Make the loader of on-demand texts with its sources (tests pass their own).
 * The loader returns the document with its text, read with the rights of
 * `user` like every other text of the run. A document that cannot be read
 * throws: the step that wanted it decides whether to go on without it.
 *
 * @param {Object<string, {content?: Function, open?: Function}>} [sources]
 * @returns {(document: Object, context: {user: Object, executionId: string, signal?: AbortSignal}) => Promise<Object>}
 */
export function createTextLoader(sources = SOURCES) {
  return async function loadText(document, { user, executionId, signal }) {
    const { load, ...rest } = document;
    const source = Object.hasOwn(sources, load.source) ? sources[load.source] : null;
    if (typeof source?.content !== 'function') {
      throw stepError(
        'STEP_SOURCE_NOT_AVAILABLE',
        `The document source "${load.source}" is not available`
      );
    }
    const opened =
      typeof source.open === 'function'
        ? await source.open({ project: load.project, user, signal })
        : undefined;
    const read = await source.content({
      documentId: document.id,
      query: document.query,
      opened,
      user,
      chatId: executionId,
      profile: load.profile ?? null,
      signal,
      maxChars: charsToLoad(document)
    });
    const text = typeof read === 'string' ? read : (read?.text ?? '');
    return {
      ...rest,
      text,
      ...(Number.isFinite(read?.length) && read.length > text.length ? { length: read.length } : {})
    };
  };
}

/** The loader of on-demand texts on iFinder and projects. */
export const loadDocumentText = createTextLoader();

/**
 * Make the step with its source and its judge (tests pass their own).
 *
 * @param {Object} [deps]
 * @param {Object<string, {search: Function, content?: Function, searchScope?: Function}>} [deps.sources]
 * @param {Function} [deps.judge] - `({prompt, round, queries, documents, model, user, executionId, stepId, language, signal}) => string[]`
 * @param {Function} [deps.recordCall] - Records a search for the run page (`run/stepCall.js`)
 * @returns {Function} The executor of `find-documents`
 */
export function createFindDocumentsStep({
  sources = SOURCES,
  judge = modelJudge,
  recordCall = recordStepCall
} = {}) {
  return async function runFindDocumentsStep({
    step,
    scope,
    user,
    executionId,
    origin = 'person',
    signal,
    language = 'en',
    activity = () => {}
  }) {
    const say = Object.hasOwn(MESSAGES, language) ? MESSAGES[language] : MESSAGES.en;
    const source = Object.hasOwn(sources, step.source) ? sources[step.source] : null;
    if (!source) {
      throw stepError(
        'STEP_SOURCE_NOT_AVAILABLE',
        `The document source "${step.source}" is not available`
      );
    }
    if (!user || typeof user.id !== 'string' || user.id === 'anonymous' || user.id === 'system') {
      throw stepError(
        'STEP_NEEDS_SIGNED_IN_USER',
        'Find documents searches with the rights of a signed-in person'
      );
    }
    const profileValue = resolveValue(step.profile, scope);
    let profile = typeof profileValue === 'string' && profileValue.trim() ? profileValue : null;
    let filters = filtersOf(resolveValue(step.filters, scope));
    let sort;
    const picked =
      step.search === undefined ? null : pickedSearchOf(resolveValue(step.search, scope));
    if (step.search !== undefined && !picked) {
      throw stepError('STEP_INPUT_MISSING', 'Find documents has no search to run in');
    }
    if (picked) {
      profile = picked.searchProfile || profile;
      // A profile the starter sent is checked against what they may use, also
      // without filters or a sort.
      if (picked.filters.length > 0 || picked.sort || picked.searchProfile) {
        if (typeof source.searchScope !== 'function') {
          throw stepError(
            'STEP_SOURCE_NOT_AVAILABLE',
            `The document source "${step.source}" cannot run a picked search`
          );
        }
        const compiled = await source.searchScope({
          filters: picked.filters,
          sort: picked.sort,
          searchProfile: profile || undefined,
          user,
          signal
        });
        if (compiled?.searchProfile) profile = compiled.searchProfile;
        filters = [...new Set([...filters, ...(compiled?.filter || [])])];
        if (compiled?.sort?.length) sort = compiled.sort;
      }
    }
    // A project source is opened once, with the rights of the person the run acts for.
    const opened =
      typeof source.open === 'function'
        ? await source.open({ project: resolveValue(step.project, scope), user, signal })
        : undefined;
    const ownQueries = queriesOf(resolveValue(step.queries, scope));
    // A project searched without a query: every document of it.
    const everyDocument = opened !== undefined && !picked && ownQueries.length === 0;
    const pickedQuery = picked || everyDocument ? picked?.query || ALL_DOCUMENTS_QUERY : null;
    const limit = step.limit ?? DEFAULT_LIMIT;
    const perQueryLimit =
      step.perQueryLimit === 'none' ? Infinity : (step.perQueryLimit ?? DEFAULT_PER_QUERY_LIMIT);
    const content = step.content || 'snippet';

    const seen = new Map();
    const ran = new Set();
    const perQuery = [];
    const rounds = [];
    let truncated = false;

    const runQueries = async queries => {
      const ranNow = [];
      for (const query of queries) {
        if (ran.has(query)) continue;
        if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
        if (seen.size >= limit) {
          truncated = true;
          break;
        }
        ran.add(query);
        ranNow.push(query);
        let from = 0;
        let hits = 0;
        let total = null;
        let added = 0;
        const found = [];
        const endCall = recordCall(executionId, {
          stepId: step.id,
          toolId: `find-documents:${step.source}`,
          name: 'find-documents',
          display: {
            activityKind: 'search',
            ...(Object.hasOwn(SEARCH_ORIGINS, step.source)
              ? { activityOrigin: SEARCH_ORIGINS[step.source] }
              : {})
          },
          args: query === ALL_DOCUMENTS_QUERY ? {} : { query }
        });
        // The picked search is the work scope: every document of it, up to `limit`.
        const cap = query === pickedQuery ? Infinity : perQueryLimit;
        try {
          for (;;) {
            const want = Math.min(PAGE_SIZE, cap - hits);
            if (want <= 0) break;
            const page = await source.search({
              query,
              opened,
              user,
              chatId: executionId,
              profile,
              filters,
              ...(sort ? { sort } : {}),
              from,
              size: want,
              signal
            });
            const results = Array.isArray(page?.results) ? page.results : [];
            if (typeof page?.totalFound === 'number') total = page.totalFound;
            for (const hit of results) {
              hits += 1;
              const document = documentOf(hit, query, content);
              if (!document || seen.has(document.id)) continue;
              if (seen.size >= limit) {
                truncated = true;
                break;
              }
              seen.set(document.id, document);
              if (found.length < MAX_LISTED_DOCUMENTS) found.push(document);
              added += 1;
            }
            from += results.length;
            if (truncated || results.length < want) break;
            if (total !== null && from >= total) break;
          }
        } catch (error) {
          endCall({ error });
          throw error;
        }
        endCall({
          resultCount: total ?? hits,
          ...(opened?.name
            ? { places: [{ name: String(opened.name).slice(0, MAX_PLACE_NAME) }] }
            : {}),
          sources: sourcesOfSearch(found, step.source, profile)
        });
        perQuery.push({ query, hits, total, added });
      }
      return ranNow;
    };

    const first = [...(pickedQuery ? [pickedQuery] : []), ...ownQueries];
    if (first.length === 0) {
      throw stepError('STEP_INPUT_MISSING', 'Find documents has no query to run');
    }
    const firstRan = await runQueries([...new Set(first)]);
    activity({
      kind: 'search',
      round: 0,
      queries: firstRan.length,
      documents: seen.size,
      message: say.search(firstRan.length, seen.size)
    });

    const maxRounds = step.refine?.maxRounds ?? 0;
    for (let round = 1; round <= maxRounds && !truncated; round += 1) {
      if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
      const proposed = await judge({
        prompt: step.refine.judge,
        round,
        queries: [...ran],
        documents: [...seen.values()],
        model: step.model,
        user,
        executionId,
        stepId: step.id,
        origin,
        language,
        signal
      });
      const next = [...new Set(queriesOf(proposed))]
        .filter(query => !ran.has(query))
        .slice(0, MAX_QUERIES_PER_ROUND);
      if (next.length === 0) {
        rounds.push({ round, queries: 0, added: 0, enough: true });
        activity({
          kind: 'refine',
          round,
          queries: 0,
          documents: seen.size,
          enough: true,
          message: say.enough(round)
        });
        break;
      }
      const before = seen.size;
      const ranNow = await runQueries(next);
      rounds.push({ round, queries: ranNow.length, added: seen.size - before, enough: false });
      activity({
        kind: 'refine',
        round,
        queries: ranNow.length,
        documents: seen.size,
        message: say.refine(round, ranNow.length, seen.size)
      });
    }

    const documents = [...seen.values()];
    let unreadable = 0;
    if (content === 'on-demand') {
      const load = {
        source: step.source,
        ...(profile ? { profile } : {}),
        ...(opened?.id ? { project: opened.id } : {}),
        maxChars: step.maxChars ?? MAX_FULL_CHARS
      };
      for (const document of documents) document.load = load;
    }
    if (content === 'full' && typeof source.content === 'function') {
      for (const document of documents) {
        if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
        // One document that cannot be read (removed since the search, no
        // longer readable for the person) does not fail the step: it comes
        // back without text and is counted.
        try {
          const read = await source.content({
            documentId: document.id,
            query: document.query,
            opened,
            user,
            chatId: executionId,
            profile,
            signal,
            maxChars: step.maxChars ?? DEFAULT_FULL_CHARS
          });
          // A source gives the text, or the text and the length of the whole
          // text when it cut it.
          document.text = typeof read === 'string' ? read : (read?.text ?? '');
          if (Number.isFinite(read?.length) && read.length > document.text.length) {
            document.length = read.length;
          }
        } catch {
          if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
          document.text = '';
          document.unreadable = true;
          unreadable += 1;
        }
      }
    }

    return {
      output: {
        documents,
        coverage: {
          documents: documents.length,
          queries: perQuery.length,
          rounds: rounds.length,
          limit,
          truncated,
          ...(content === 'full' ? { unreadable } : {}),
          perQuery: perQuery.map(({ hits, total, added }) => ({ hits, total, added }))
        }
      },
      // Documents of a source from outside taint the run, their titles included.
      evidence: {
        rounds,
        ...(documents.length > 0 && sourceIsOutside(step.source) ? { tainted: true } : {})
      }
    };
  };
}

/** The executor of `find-documents`, on iFinder with a model judge. */
export const runFindDocumentsStep = createFindDocumentsStep();
