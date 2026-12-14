// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the iFinder browser's server routes answer in the test mocks, as one
 * table both mocks read: the jest module mock
 * (`tests/unit/client/helpers/ifinderBrowserApiMock.js`) and the Playwright
 * route handlers (`tests/e2e/helpers/ifinderBrowserRoutes.js`). So both answer
 * the same request the same way; each only turns an answer into its own form
 * (a resolved value or a rejected error, a `route.fulfill`).
 *
 * Every answer is the wire answer of the route (not normalised):
 * `{ json, status?, headers? }`, or `{ problem }` with the file name of a
 * problem fixture under `errors/` (without `.json`).
 *
 * The answers follow the server where the fixtures allow it:
 * - E2/E3/E4 refuse a profile that `profiles.json` does not list with 403
 *   `INTEGRATION_SCOPE_NOT_ALLOWED`; a request without a profile uses the default.
 * - E3 echoes the profile that ran; marks `selected` the facet values named in
 *   `filters`; answers `facets: null` for `facets: false`, on page 2 and for a
 *   restore; slices to `limit` (capped at 50); sends `inProject` only when the
 *   request names a `projectId`; answers 400 `VALIDATION_FAILED` for a filter on a
 *   facet the profile config does not list (`validation-failed`: `UNKNOWN_FACET`),
 *   for `values` on a facet of the profile config that is no terms facet or a
 *   `range` on one that is no date facet (`validation-facet-kind-mismatch`:
 *   `FACET_KIND_MISMATCH`) and for a `sort` the profile config does not offer
 *   (`validation-invalid-sort`: `/sort`, `INVALID_SORT`), the fixture's pointer as
 *   it is; answers 400 `INVALID_CURSOR` for any cursor but page 1's `nextCursor`.
 *   Page 2 is the last page: its answer has `nextCursor: null` (the fixture's
 *   cursor for page 3 is not handed out), so a load-more flow ends there. For
 *   {@link UNSELECTABLE_QUERY}, page 1 starts with {@link UNSELECTABLE_HIT}, a hit
 *   with `selectable: false`.
 * - A restore (`documentIds`) is a lookup, as backend.md E3 says: a `q` with text,
 *   `filters` that are not empty, a `sort` or a `cursor` beside it is refused with
 *   400 `validation-not-with-document-ids` (`NOT_WITH_DOCUMENT_IDS`, the fixture's
 *   pointer as it is), before the profile is checked; `limit` and `facets` are
 *   ignored. Otherwise the answer is the known hits of those ids in the order
 *   asked, unknown ids left out.
 * - E8 answers `fields.json` for every listed profile and 403 scope otherwise.
 *   E3 and E4 take a facet of `fields.json` as the server takes a field added
 *   through "+ Add filter" (plan S14): like a facet of the profile config, with
 *   its kind; E4 answers `facet-values-document-type.json` for
 *   `cust.documentType.keyword` and an empty list for the other added terms fields.
 * - E4 answers 404 `NOT_FOUND` for a facet the profile config does not list and
 *   400 `VALIDATION_FAILED` (`validation-node-not-tree`: `/node`, `FACET_NOT_TREE`)
 *   for a `node` on a facet that is no tree.
 * - E5/E6 add every sent document except the fixture's `alreadyMember` and
 *   `skipped` ones; `items` are the stored items of `added` and then of
 *   `alreadyMember`, as S5's `ProjectService.addItems` answers. A batch that adds
 *   nothing while a document is skipped for `QUOTA_FILES` (the project is full)
 *   answers 413 `quota-files`, as backend.md E5 says.
 *
 * @module tests/utils/ifinderBrowserAnswers
 */

/** A query the search answers with `search-empty.json`. */
export const NO_HITS_QUERY = 'keine-treffer';

/**
 * A query whose page 1 starts with {@link UNSELECTABLE_HIT} (in place of the
 * page's last hit, so the page keeps its 20 hits and its `total`).
 */
export const UNSELECTABLE_QUERY = 'nicht-auswaehlbar';

/**
 * A hit as E3 sends one whose `documentId` breaks the one document id rule
 * (here: spaces and parentheses, as iFinder's Indexing API can produce):
 * `selectable: false`, so the browser shows it but does not offer it for
 * selection. No fixture holds such a hit (the server's tests read the
 * fixtures), so the mocks add this one for {@link UNSELECTABLE_QUERY}. It is
 * not in the restore or batch tables: the server would refuse its id there,
 * and the browser never sends it.
 */
export const UNSELECTABLE_HIT = Object.freeze({
  documentId: 'indexing-api:Angebot Muster GmbH (final).pdf',
  title: 'Angebot Muster GmbH (final)',
  fileName: 'Angebot Muster GmbH (final).pdf',
  mediaType: 'application/pdf',
  fileType: 'pdf',
  sizeBytes: 284211,
  modifiedAt: '2025-10-14T08:30:00.000Z',
  creators: ['Doe, Jane'],
  source: 'Indexing API',
  path: ['Indexing API', 'Angebote'],
  deepLink: 'https://files.example.com/angebote/Angebot%20Muster%20GmbH%20(final).pdf',
  snippets: [
    [
      { text: 'Angebot zum ', match: false },
      { text: 'Rahmenvertrag', match: true },
      { text: ' Rechenzentrumsbetrieb.', match: false }
    ]
  ],
  selectable: false
});

/** Seconds of the `Retry-After` header that comes with a 429 problem fixture. */
export const RETRY_AFTER_SECONDS = 30;

/** The server's cap of E3 `limit` (plan 4.5). */
const MAX_SEARCH_LIMIT = 50;

/** The facet whose full value list `facet-values.json` holds. */
const FACET_VALUES_FACET_ID = 'application.keyword';

/** The added field whose values `facet-values-document-type.json` holds (plan S14). */
const ADDED_VALUES_FACET_ID = 'cust.documentType.keyword';

const listOf = value => (Array.isArray(value) ? value : []);

/**
 * The hits of a page cut to an E3 `limit`, as the server caps it: a positive
 * integer keeps at most that many (never more than 50), anything else keeps all.
 *
 * @param {Object[]} items - The hits of the page.
 * @param {unknown} limit - The request's `limit`.
 * @returns {Object[]} The kept hits.
 */
const itemsWithinLimit = (items, limit) =>
  Number.isInteger(limit) && limit > 0 ? items.slice(0, Math.min(limit, MAX_SEARCH_LIMIT)) : items;

/**
 * The facet kind each filter shape needs, as the server's filter compiler checks
 * it (plan 4.4, `FACET_KIND_MISMATCH`). A `node` is not checked here.
 */
const KIND_OF_SHAPE = Object.freeze({ values: 'terms', range: 'date' });

/**
 * The validation problem the server sends for an E3 body that does not fit the
 * profile config, or `null`: a filter on a facet the config does not list
 * (`UNKNOWN_FACET`, `validation-failed`), then values or a range on a facet of
 * the wrong kind (`FACET_KIND_MISMATCH`), then a sort order the profile does not
 * offer (`INVALID_SORT`). Each answer is the fixture as it is, its pointer
 * included.
 *
 * @param {Object} body - The E3 body (not a restore).
 * @param {Object} config - The E2 config of the profile that runs.
 * @param {Object[]} [added=[]] - The fields E8 offers for it (`fields.json` `items`).
 * @returns {string|null} The file name of a problem fixture, or `null`.
 */
function searchProblemOf(body, config, added = []) {
  const kinds = new Map([...listOf(config.facets), ...added].map(facet => [facet.id, facet.kind]));
  const filters = listOf(body.filters).filter(Boolean);
  if (filters.some(filter => !kinds.has(filter.facet))) return 'validation-failed';
  const mismatch = filters.some(filter => {
    const kind = kinds.get(filter.facet);
    return Object.entries(KIND_OF_SHAPE).some(
      ([shape, needed]) => filter[shape] !== undefined && filter[shape] !== null && kind !== needed
    );
  });
  if (mismatch) return 'validation-facet-kind-mismatch';
  const offered = listOf(config.sortOptions).map(option => option.id);
  const hasSort = body.sort !== undefined && body.sort !== null;
  if (hasSort && !offered.includes(body.sort)) return 'validation-invalid-sort';
  return null;
}

/**
 * Whether an E3 body is a restore that carries a member a restore does not
 * take, as the server's `restoreConflicts` judges it: a `q` with text,
 * `filters` that are not empty, a `sort` or a `cursor`. `null` counts as
 * absent, since the client drops `null` members before sending.
 *
 * @param {Object} body - An E3 body with `documentIds`.
 * @returns {boolean}
 */
function restoreConflicts(body) {
  const present = value => value !== undefined && value !== null;
  return (
    (typeof body.q === 'string' && body.q.trim() !== '') ||
    listOf(body.filters).length > 0 ||
    (present(body.filters) && !Array.isArray(body.filters)) ||
    present(body.sort) ||
    present(body.cursor)
  );
}

/**
 * A short stable hash of a string (FNV-1a over its code points, 32 bit, hex),
 * for the item ids of documents the batch fixture does not name.
 *
 * @param {string} text
 * @returns {string}
 */
function hashOf(text) {
  let hash = 0x811c9dc5;
  for (const character of text) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Case- and accent-insensitive "starts with", as the server filters a `prefix`. */
const fold = text => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase();

/**
 * Page 1's facet blocks with `selected` set for the values the filters name.
 *
 * @param {Object[]} facets - The facet blocks of a page.
 * @param {unknown} filters - The request's `filters`.
 * @returns {Object[]} New blocks; the given ones are not changed.
 */
function withSelection(facets, filters) {
  const chosen = new Map(
    listOf(filters)
      .filter(filter => filter && Array.isArray(filter.values))
      .map(filter => [filter.facet, new Set(filter.values)])
  );
  return facets.map(block => ({
    ...block,
    values: block.values.map(value => ({
      ...value,
      selected: chosen.get(block.id)?.has(value.value) === true
    }))
  }));
}

/**
 * The answer table.
 *
 * @param {(name: string) => Object} loadFixture - A fresh copy of a fixture, by its
 *   file name without `.json` (`search-page1`, `errors/timeout`).
 * @returns {{
 *   profiles: () => Object,
 *   profileConfig: (profileId: string) => Object,
 *   fields: (profileId: string) => Object,
 *   search: (body: Object) => Object,
 *   facetValues: (facetId: string, body: Object) => Object,
 *   batch: (body: Object) => Object
 * }}
 */
export function createIFinderBrowserAnswers(loadFixture) {
  const listed = profileId =>
    loadFixture('profiles').items.find(profile => profile.id === profileId) ?? null;
  const profileIdOf = body => body.profileId || loadFixture('profiles').defaultProfile;

  /** The E2 config of a listed profile, or `null`. */
  function profileConfigOf(profileId) {
    const config = loadFixture('profile-config');
    if (profileId === config.id) return config;
    const fallback = loadFixture('profile-config-fallback');
    if (profileId === fallback.id) return fallback;
    const profile = listed(profileId);
    return profile ? { ...config, id: profile.id, name: profile.name } : null;
  }

  /** The hits of both search pages with the given ids, in the order asked. */
  function restoredPage(documentIds) {
    const known = [...loadFixture('search-page1').items, ...loadFixture('search-page2').items];
    const items = documentIds.map(id => known.find(hit => hit.documentId === id)).filter(Boolean);
    return { items, nextCursor: null, total: items.length, truncated: false, facets: null };
  }

  /** Page 1 of a new search (or the empty page), its facets as the body asks. */
  function firstPage(body) {
    const page = loadFixture(body.q === NO_HITS_QUERY ? 'search-empty' : 'search-page1');
    if (body.q === UNSELECTABLE_QUERY) {
      page.items = [structuredClone(UNSELECTABLE_HIT), ...page.items.slice(0, -1)];
    }
    page.facets = body.facets === false ? null : withSelection(page.facets, body.filters);
    return page;
  }

  return {
    /** E1 `GET …/profiles`. */
    profiles() {
      return { json: loadFixture('profiles') };
    },

    /** E2 `GET …/profiles/{profileId}`. */
    profileConfig(profileId) {
      const config = profileConfigOf(profileId);
      return config
        ? { json: config, headers: { 'Cache-Control': 'private, max-age=300' } }
        : { problem: 'integration-scope-not-allowed' };
    },

    /** E8 `GET …/profiles/{profileId}/fields` (plan S14). */
    fields(profileId) {
      return profileConfigOf(profileId)
        ? { json: loadFixture('fields'), headers: { 'Cache-Control': 'private, max-age=300' } }
        : { problem: 'integration-scope-not-allowed' };
    },

    /** E3 `POST …/documents/_search`. */
    search(body = {}) {
      const restore = Array.isArray(body.documentIds);
      // The server answers the body's own issues before it checks the profile.
      if (restore && restoreConflicts(body)) return { problem: 'validation-not-with-document-ids' };

      const profileId = profileIdOf(body);
      if (!listed(profileId)) return { problem: 'integration-scope-not-allowed' };

      if (!restore) {
        const problem = searchProblemOf(
          body,
          profileConfigOf(profileId),
          loadFixture('fields').items
        );
        if (problem) return { problem };
      }

      let page;
      if (restore) {
        page = restoredPage(body.documentIds);
      } else if (body.cursor) {
        if (body.cursor !== loadFixture('search-page1').nextCursor) {
          return { problem: 'invalid-cursor' };
        }
        // Page 2 is the last page the mocks serve: no fixture answers its own cursor, so the
        // answer ends the load-more flow here instead of handing out a cursor that 400s.
        page = { ...loadFixture('search-page2'), nextCursor: null };
      } else {
        page = firstPage(body);
      }

      if (!restore) page.items = itemsWithinLimit(page.items, body.limit);
      if (!body.projectId) page.items = page.items.map(({ inProject: _, ...hit }) => hit);
      return { json: { ...page, profileId } };
    },

    /** E4 `POST …/facets/{facetId}/_search`. */
    facetValues(facetId, body = {}) {
      const config = profileConfigOf(profileIdOf(body));
      if (!config) return { problem: 'integration-scope-not-allowed' };
      const facet = [...config.facets, ...loadFixture('fields').items].find(
        entry => entry.id === facetId
      );
      if (!facet) return { problem: 'not-found' };
      const hasNode = body.node !== undefined && body.node !== null;
      if (facet.kind !== 'tree' && hasNode) return { problem: 'validation-node-not-tree' };

      if (facet.kind === 'tree') {
        const root = !Array.isArray(body.node) || body.node.length === 0;
        return { json: loadFixture(root ? 'tree-root' : 'tree-child') };
      }

      let page;
      if (facetId === FACET_VALUES_FACET_ID) {
        page = loadFixture('facet-values');
      } else if (facetId === ADDED_VALUES_FACET_ID) {
        page = loadFixture('facet-values-document-type');
      } else {
        const block = loadFixture('search-page1').facets.find(entry => entry.id === facetId);
        page = {
          items: listOf(block?.values).map(({ value, label, count }) => ({ value, label, count })),
          nextCursor: null,
          complete: true,
          filtered: true
        };
      }
      if (typeof body.prefix === 'string' && body.prefix.length > 0) {
        const prefix = fold(body.prefix);
        page.items = page.items.filter(item => fold(item.label).startsWith(prefix));
      }
      return { json: page };
    },

    /** E5/E6 `POST …/projects/{projectId}/items` with `{ items }`. */
    batch(body = {}) {
      const template = loadFixture('batch-partial');
      const known = [...loadFixture('search-page1').items, ...loadFixture('search-page2').items];
      const refs = new Map();
      for (const entry of listOf(body.items)) {
        const documentId = entry?.ref?.documentId;
        if (typeof documentId === 'string' && !refs.has(documentId))
          refs.set(documentId, entry.ref);
      }
      const ids = [...refs.keys()];

      const alreadyMember = ids.filter(id => template.alreadyMember.includes(id));
      const skipped = ids
        .map(id => template.skipped.find(entry => entry.documentId === id))
        .filter(Boolean);
      const added = ids.filter(
        id => !alreadyMember.includes(id) && !skipped.some(entry => entry.documentId === id)
      );
      // backend.md E5: nothing added because the project is full → 413, nothing written.
      if (added.length === 0 && skipped.some(entry => entry.code === 'QUOTA_FILES')) {
        return { problem: 'quota-files' };
      }
      const [model] = template.items;
      // ProjectService.addItems: the stored items of `added`, then of `alreadyMember`.
      const items = [...added, ...alreadyMember].map(
        id =>
          template.items.find(item => item.ref.documentId === id) ?? {
            ...model,
            id: `itm_mock_${hashOf(id)}`,
            name: known.find(hit => hit.documentId === id)?.title ?? id,
            ref: {
              documentId: id,
              ...(refs.get(id).searchProfile ? { searchProfile: refs.get(id).searchProfile } : {})
            }
          }
      );

      return {
        status: added.length > 0 ? 201 : 200,
        json: { items, added, alreadyMember, skipped }
      };
    }
  };
}
