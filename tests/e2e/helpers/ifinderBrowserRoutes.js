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
 * The default answers come from `tests/utils/ifinderBrowserAnswers.js`, the
 * table the jest mock (`tests/unit/client/helpers/ifinderBrowserApiMock.js`)
 * reads too; its module comment lists them. A request under
 * `/api/integrations/ifinder/` that is none of E1–E4 (`files/{id}`,
 * `files/{id}/content`, `authorization`, …) goes on to the next handler or the
 * real server (`route.fallback()`), as does a POST to `…/items` that is no batch.
 * A 429 problem comes with `Retry-After: 30`.
 *
 * @example
 * const ifinder = await mockIFinderBrowser(page, {
 *   errors: { search: { problem: 'rate-limited', once: true } }
 * });
 * await page.goto('/projects/p1');
 * expect(ifinder.requests.search[0].body.q).toBe('');
 */

import fs from 'node:fs';
import path from 'node:path';
import { IFINDER_BROWSER_FIXTURE_DIR } from './ifinderBrowserFixtureDir.js';
import {
  RETRY_AFTER_SECONDS,
  createIFinderBrowserAnswers
} from '../../utils/ifinderBrowserAnswers.js';

export {
  NO_HITS_QUERY,
  RETRY_AFTER_SECONDS,
  UNSELECTABLE_HIT,
  UNSELECTABLE_QUERY
} from '../../utils/ifinderBrowserAnswers.js';

/**
 * A fixture by its file name without `.json` (`search-page1`, `errors/timeout`),
 * read fresh on every call.
 *
 * @param {string} name
 * @returns {Object}
 */
export function loadFixture(name) {
  return JSON.parse(
    fs.readFileSync(path.join(IFINDER_BROWSER_FIXTURE_DIR, `${name}.json`), 'utf8')
  );
}

const answers = createIFinderBrowserAnswers(loadFixture);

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

/**
 * Intercept the iFinder browser's routes for `page`.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Object} [options]
 * @param {Object<string, string|{problem: string, once?: boolean}>} [options.errors] - A problem
 *   fixture (file name under `errors/` without `.json`) to answer a route with instead: every
 *   time for a string, only the first request for `{ problem, once: true }`. Routes:
 *   `profiles`, `profileConfig`, `fields`, `search`, `facetValues`, `addItems`, `adminAddItems`.
 * @param {Object<string, Function>} [options.answers] - Replace the default answer of a
 *   route (same names as `errors`): `(body, { request, params }) => ({ json, status, headers } |
 *   { problem } | null)`; `params` holds `profileId` or `facetId`; `null` (or `undefined`)
 *   answers that request with the default.
 * @param {boolean} [options.patchConfig=true] - Add the iFinder kinds to `_config`.
 * @returns {Promise<{requests: Object<string, Array<{url: string, body: Object|null}>>}>}
 *   The requests each route received, in order.
 */
export async function mockIFinderBrowser(
  page,
  { errors = {}, answers: overrides = {}, patchConfig = true } = {}
) {
  const requests = {
    profiles: [],
    profileConfig: [],
    fields: [],
    search: [],
    facetValues: [],
    addItems: [],
    adminAddItems: []
  };
  const spentOnce = new Set();

  /** The problem fixture injected for this request of a route, if any. */
  const injectedProblem = name => {
    const injected = errors[name];
    if (typeof injected === 'string') return injected;
    if (!injected || typeof injected.problem !== 'string') return null;
    if (!injected.once) return injected.problem;
    if (spentOnce.has(name)) return null;
    spentOnce.add(name);
    return injected.problem;
  };

  /** Record the request, then answer with an injected error, an override or the default. */
  const answer = async (route, name, params, defaultAnswer) => {
    const request = route.request();
    const body = request.method() === 'POST' ? request.postDataJSON() || {} : null;
    requests[name].push({ url: request.url(), body });
    const problem = injectedProblem(name);
    if (problem) return fulfillProblem(route, problem);
    // An override that returns nothing leaves this request to the default answer.
    const overridden = overrides[name] ? await overrides[name](body, { request, params }) : null;
    const result = overridden ?? defaultAnswer(body || {});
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
      return answer(route, 'profiles', {}, () => answers.profiles());
    }
    const profileMatch = /^\/profiles\/([^/]+)$/.exec(rest);
    if (method === 'GET' && profileMatch) {
      const profileId = decodeURIComponent(profileMatch[1]);
      return answer(route, 'profileConfig', { profileId }, () => answers.profileConfig(profileId));
    }
    const fieldsMatch = /^\/profiles\/([^/]+)\/fields$/.exec(rest);
    if (method === 'GET' && fieldsMatch) {
      const profileId = decodeURIComponent(fieldsMatch[1]);
      return answer(route, 'fields', { profileId }, () => answers.fields(profileId));
    }
    if (method === 'POST' && rest === '/documents/_search') {
      return answer(route, 'search', {}, body => answers.search(body));
    }
    const facetMatch = /^\/facets\/([^/]+)\/_search$/.exec(rest);
    if (method === 'POST' && facetMatch) {
      const facetId = decodeURIComponent(facetMatch[1]);
      return answer(route, 'facetValues', { facetId }, body => answers.facetValues(facetId, body));
    }
    // Not a browser route (files, authorization, …): leave it to the next handler or the server.
    return route.fallback();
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
      const result = answers.batch(body);
      return result.status === 201 ? { ...result, headers: { Location: pathname } } : result;
    });
  };
  await page.route('**/api/projects/*/items', batchRoute('addItems'));
  await page.route('**/api/admin/projects/*/items', batchRoute('adminAddItems'));

  return { requests };
}
