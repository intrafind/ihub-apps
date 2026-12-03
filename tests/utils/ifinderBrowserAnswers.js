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
 *   request names a `projectId`; answers 400 `VALIDATION_FAILED` for `values` on a
 *   facet of the profile config that is no terms facet or a `range` on one that is
 *   no date facet (`validation-facet-kind-mismatch`: `FACET_KIND_MISMATCH`) and for a
 *   `sort` the profile config does not offer (`validation-invalid-sort`: `/sort`,
 *   `INVALID_SORT`), the fixture's pointer as it is; answers 400 `INVALID_CURSOR` for any cursor but
 *   page 1's `nextCursor`. Page 2 is the last page: its answer has
 *   `nextCursor: null` (the fixture's cursor for page 3 is not handed out), so a
 *   load-more flow ends there. A restore (`documentIds`) ignores `q`, `filters`,
 *   `sort`, `limit` and `facets`, as backend.md E3 says: the known hits of those
 *   ids in the order asked, unknown ids left out.
 * - E4 answers 404 `NOT_FOUND` for a facet the profile config does not list and
 *   400 `VALIDATION_FAILED` (`validation-node-not-tree`: `/node`, `FACET_NOT_TREE`)
 *   for a `node` on a facet that is no tree.
 * - E5/E6 add every sent document except the fixture's `alreadyMember` and
 *   `skipped` ones; `items` are the items of `added` only.
 *
 * @module tests/utils/ifinderBrowserAnswers
 */

/** A query the search answers with `search-empty.json`. */
export const NO_HITS_QUERY = 'keine-treffer';

/** Seconds of the `Retry-After` header that comes with a 429 problem fixture. */
export const RETRY_AFTER_SECONDS = 30;

/** The server's cap of E3 `limit` (plan 4.5). */
const MAX_SEARCH_LIMIT = 50;

/** The facet whose full value list `facet-values.json` holds. */
const FACET_VALUES_FACET_ID = 'application.keyword';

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
 * profile config, or `null`: values or a range on a facet of the wrong kind
 * (`FACET_KIND_MISMATCH`), then a sort order the profile does not offer
 * (`INVALID_SORT`). A facet the config does not list is not refused here.
 *
 * @param {Object} body - The E3 body (not a restore).
 * @param {Object} config - The E2 config of the profile that runs.
 * @returns {string|null} The file name of a problem fixture, or `null`.
 */
function searchProblemOf(body, config) {
  const kinds = new Map(listOf(config.facets).map(facet => [facet.id, facet.kind]));
  const mismatch = listOf(body.filters).some(filter => {
    const kind = filter ? kinds.get(filter.facet) : undefined;
    if (kind === undefined) return false;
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
 * A short stable hash of a string (FNV-1a, 32 bit, hex), for the item ids of
 * documents the batch fixture does not name.
 *
 * @param {string} text
 * @returns {string}
 */
function hashOf(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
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

    /** E3 `POST …/documents/_search`. */
    search(body = {}) {
      const profileId = profileIdOf(body);
      if (!listed(profileId)) return { problem: 'integration-scope-not-allowed' };

      if (!Array.isArray(body.documentIds)) {
        const problem = searchProblemOf(body, profileConfigOf(profileId));
        if (problem) return { problem };
      }

      let page;
      if (Array.isArray(body.documentIds)) {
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

      const restore = Array.isArray(body.documentIds);
      if (!restore) page.items = itemsWithinLimit(page.items, body.limit);
      if (!body.projectId) page.items = page.items.map(({ inProject: _, ...hit }) => hit);
      return { json: { ...page, profileId } };
    },

    /** E4 `POST …/facets/{facetId}/_search`. */
    facetValues(facetId, body = {}) {
      const config = profileConfigOf(profileIdOf(body));
      if (!config) return { problem: 'integration-scope-not-allowed' };
      const facet = config.facets.find(entry => entry.id === facetId);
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
      const [model] = template.items;
      const items = added.map(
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
