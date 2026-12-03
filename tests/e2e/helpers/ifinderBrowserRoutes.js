// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder browser's server routes, answered by request interception from
 * the shared fixtures in `tests/fixtures/ifinder-browser/`, so a spec needs no
 * iFinder: E1–E4 under `/api/integrations/ifinder/`, the batch adds E5/E6, and
 * `GET /api/projects/_config` patched so the iFinder item kinds are enabled.
 * Every pattern starts with `**`, so a subpath deployment (`/ihub/api/…`) is
 * matched too.
 *
 * Default answers (the same as `tests/unit/client/helpers/ifinderBrowserApiMock.js`):
 * - `GET …/profiles` → `profiles.json`
 * - `GET …/profiles/{id}` → `profile-config.json` for `contracts`,
 *   `profile-config-fallback.json` for `offers`, the `contracts` config renamed for
 *   any other listed profile, 403 `integration-scope-not-allowed` otherwise
 * - `POST …/documents/_search` → `search-page1.json`; `search-page2.json` for page
 *   1's `nextCursor`; 400 `invalid-cursor` for any other cursor; `search-empty.json`
 *   for {@link NO_HITS_QUERY}; with `documentIds`, the hits of both pages with those ids
 * - `POST …/facets/{facetId}/_search` → 404 `not-found` for a facet the profile config
 *   does not list; `tree-root.json` for `node: []`, `tree-child.json` for any other
 *   `node`, `facet-values.json` otherwise
 * - `POST …/projects/{id}/items` and `POST …/admin/projects/{id}/items` with
 *   `{ items }` → `batch-partial.json`, 201 with `Location`; any other body (one item,
 *   an upload) goes on to the real server
 *
 * @example
 * const ifinder = await mockIFinderBrowser(page, { errors: { search: 'rate-limited' } });
 * await page.goto('/projects/p1');
 * expect(ifinder.requests.search[0].body.q).toBe('');
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/ifinder-browser'
);

/** A query the default search answers with `search-empty.json`. */
export const NO_HITS_QUERY = 'keine-treffer';

/** Seconds of the `Retry-After` header sent with a 429 fixture. */
export const RETRY_AFTER_SECONDS = 30;

/**
 * A fixture by its file name without `.json` (`search-page1`, `errors/timeout`),
 * read fresh on every call.
 *
 * @param {string} name
 * @returns {Object}
 */
export function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8'));
}

/**
 * The item kinds `GET /api/projects/_config` lists for iFinder, as
 * `server/services/projects/kinds/linkKinds.js` registers them and
 * `enabledItemKinds` (`kinds/registry.js`) serialises them.
 */
export const IFINDER_ITEM_KINDS = Object.freeze([
  {
    id: 'ifinder-document',
    name: { en: 'iFinder document', de: 'iFinder-Dokument' },
    icon: 'magnifying-glass',
    picker: { type: 'ifinder', mode: 'document' },
    storage: 'link',
    credentials: 'reading-user'
  },
  {
    id: 'ifinder-query',
    name: { en: 'iFinder search', de: 'iFinder-Suche' },
    icon: 'magnifying-glass',
    picker: { type: 'ifinder', mode: 'query' },
    storage: 'link',
    credentials: 'reading-user'
  }
]);

/**
 * Answer a route with a problem fixture (`application/problem+json`).
 *
 * @param {import('@playwright/test').Route} route
 * @param {string} problemName - File name under `errors/` without `.json`.
 */
function fulfillProblem(route, problemName) {
  const problem = loadFixture(`errors/${problemName}`);
  return route.fulfill({
    status: problem.status,
    contentType: 'application/problem+json',
    headers: problem.status === 429 ? { 'Retry-After': String(RETRY_AFTER_SECONDS) } : {},
    body: JSON.stringify(problem)
  });
}

/** The hits of both search pages with the given ids, in the order asked. */
function restoredPage(documentIds) {
  const known = [...loadFixture('search-page1').items, ...loadFixture('search-page2').items];
  const items = documentIds.map(id => known.find(hit => hit.documentId === id)).filter(Boolean);
  return {
    items,
    nextCursor: null,
    total: items.length,
    truncated: false,
    facets: null,
    profileId: 'contracts'
  };
}

/** The profile config for a profile id, or `null` for one the caller may not use. */
function profileConfigOf(profileId) {
  const config = loadFixture('profile-config');
  if (profileId === config.id) return config;
  const fallback = loadFixture('profile-config-fallback');
  if (profileId === fallback.id) return fallback;
  const listed = loadFixture('profiles').items.find(profile => profile.id === profileId);
  return listed ? { ...config, id: listed.id, name: listed.name } : null;
}

/** The E3 answer for a request body: `{ json }` or `{ problem }`. */
function searchAnswer(body) {
  if (Array.isArray(body.documentIds)) return { json: restoredPage(body.documentIds) };
  if (body.cursor) {
    return body.cursor === loadFixture('search-page1').nextCursor
      ? { json: loadFixture('search-page2') }
      : { problem: 'invalid-cursor' };
  }
  return { json: loadFixture(body.q === NO_HITS_QUERY ? 'search-empty' : 'search-page1') };
}

/** The E4 answer for a facet and a request body. */
function facetValuesAnswer(facetId, body) {
  const config = profileConfigOf(body.profileId || loadFixture('profiles').defaultProfile);
  if (!config) return { problem: 'integration-scope-not-allowed' };
  if (!config.facets.some(facet => facet.id === facetId)) return { problem: 'not-found' };
  if (Array.isArray(body.node)) {
    return { json: loadFixture(body.node.length === 0 ? 'tree-root' : 'tree-child') };
  }
  return { json: loadFixture('facet-values') };
}

/**
 * Intercept the iFinder browser's routes for `page`.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Object} [options]
 * @param {Object<string, string>} [options.errors] - A problem fixture (file name under
 *   `errors/` without `.json`) to answer a route with instead, every time. Routes:
 *   `profiles`, `profileConfig`, `search`, `facetValues`, `addItems`, `adminAddItems`.
 * @param {Object<string, Function>} [options.answers] - Replace the default answer of a
 *   route (same names as `errors`): `(body, { request, params }) => ({ json, status } |
 *   { problem })`; `params` holds `profileId` or `facetId`.
 * @param {boolean} [options.patchConfig=true] - Add the iFinder kinds to `_config`.
 * @returns {Promise<{requests: Object<string, Array<{url: string, body: Object|null}>>}>}
 *   The requests each route received, in order.
 */
export async function mockIFinderBrowser(
  page,
  { errors = {}, answers = {}, patchConfig = true } = {}
) {
  const requests = {
    profiles: [],
    profileConfig: [],
    search: [],
    facetValues: [],
    addItems: [],
    adminAddItems: []
  };

  /** Record the request, then answer with an injected error, an override or the default. */
  const answer = async (route, name, params, fallbackAnswer) => {
    const request = route.request();
    const body = request.method() === 'POST' ? request.postDataJSON() || {} : null;
    requests[name].push({ url: request.url(), body });
    if (errors[name]) return fulfillProblem(route, errors[name]);
    const result = answers[name]
      ? await answers[name](body, { request, params })
      : fallbackAnswer(body || {});
    if (result.problem) return fulfillProblem(route, result.problem);
    return route.fulfill({
      status: result.status ?? 200,
      json: result.json,
      headers: result.headers ?? {}
    });
  };

  await page.route('**/api/integrations/ifinder/**', route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const rest = pathname.slice(
      pathname.indexOf('/api/integrations/ifinder/') + '/api/integrations/ifinder'.length
    );
    const method = request.method();

    if (method === 'GET' && rest === '/profiles') {
      return answer(route, 'profiles', {}, () => ({ json: loadFixture('profiles') }));
    }
    const profileMatch = /^\/profiles\/([^/]+)$/.exec(rest);
    if (method === 'GET' && profileMatch) {
      const profileId = decodeURIComponent(profileMatch[1]);
      return answer(route, 'profileConfig', { profileId }, () => {
        const config = profileConfigOf(profileId);
        return config
          ? { json: config, headers: { 'Cache-Control': 'private, max-age=300' } }
          : { problem: 'integration-scope-not-allowed' };
      });
    }
    if (method === 'POST' && rest === '/documents/_search') {
      return answer(route, 'search', {}, searchAnswer);
    }
    const facetMatch = /^\/facets\/([^/]+)\/_search$/.exec(rest);
    if (method === 'POST' && facetMatch) {
      const facetId = decodeURIComponent(facetMatch[1]);
      return answer(route, 'facetValues', { facetId }, body => facetValuesAnswer(facetId, body));
    }
    return fulfillProblem(route, 'not-found');
  });

  if (patchConfig) {
    await page.route('**/api/projects/_config', async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const config = await response.json();
      const others = (Array.isArray(config.kinds) ? config.kinds : []).filter(
        kind => !IFINDER_ITEM_KINDS.some(ifinderKind => ifinderKind.id === kind.id)
      );
      return route.fulfill({
        response,
        json: { ...config, kinds: [...others, ...IFINDER_ITEM_KINDS] }
      });
    });
  }

  /** E5/E6: only a JSON body with `items` is the batch; anything else is the real route's. */
  const batchRoute = name => route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    let body = null;
    try {
      body = request.postDataJSON();
    } catch {
      return route.fallback(); // multipart upload
    }
    if (!Array.isArray(body?.items)) return route.fallback();
    const { pathname } = new URL(request.url());
    return answer(route, name, {}, () => {
      const result = loadFixture('batch-partial');
      return result.added.length > 0
        ? { status: 201, json: result, headers: { Location: pathname } }
        : { status: 200, json: result };
    });
  };
  await page.route('**/api/projects/*/items', batchRoute('addItems'));
  await page.route('**/api/admin/projects/*/items', batchRoute('adminAddItems'));

  return { requests };
}
