// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Test helper for the iFinder browser routes (`/api/integrations/ifinder/profiles…`):
 *
 * - `startBrowserStandIn()`: a stand-in iFinder on a real socket that answers
 *   the configuration action (`getconfiguration`) and the field catalog
 *   (`schema-types/document/fields`) with what a test sets, can hold either
 *   call, and records when its caller hangs up;
 * - `contractConfiguration()`: the `getconfiguration` answer behind the S6a
 *   contract fixtures (`tests/fixtures/ifinder-browser/profiles*.json`,
 *   `profile-config*.json`), in iFinder's 6.x wire form;
 * - `startBrowserApp()`: an express app with the iFinder browser router (`ifinderBrowser.js`) mounted where
 *   the server mounts it, a user taken from the `x-test-user` header, and the
 *   global error middleware.
 *
 * Use it with `ifinderTierHarness.js`, which signs the iFinder JWT and holds
 * the platform, groups and installations.
 */
import http from 'node:http';
import express from 'express';

/** Where the routes are mounted (`server/startup/routes.js`). */
export const MOUNT = '/api/integrations/ifinder';

const CONFIGURATION = '/internal-api/v2/search';
const FIELDS = '/public-api/retrieval/api/v1/schema-types/document/fields';

/**
 * Which stand-in answer a request asks for.
 *
 * @param {URL} url
 * @returns {'configuration'|'fields'|null}
 */
function requestKind(url) {
  if (url.pathname === CONFIGURATION && url.searchParams.get('action') === 'getconfiguration') {
    return 'configuration';
  }
  if (url.pathname === FIELDS) return 'fields';
  return null;
}

export const b64 = id => Buffer.from(id, 'utf8').toString('base64');
const names = list => list.map(name => ({ name }));

/** A `facetConfig` as iFinder writes it, every role present. */
export function facetConfig({
  standard = [],
  hierarchical = [],
  dateFilter = [],
  expanded = [],
  alphabetical = [],
  knowledgemap = []
} = {}) {
  return {
    hierarchical: names(hierarchical),
    expanded: names(expanded),
    alphabetical: names(alphabetical),
    standard: names(standard),
    knowledgemap: names(knowledgemap),
    dateFilter: names(dateFilter),
    languageFilter: []
  };
}

/** One `sources` entry; `facets: undefined` leaves `facetConfig` out. */
export function source(id, name, { isDefault = false, facets } = {}) {
  return {
    value: b64(id),
    name,
    filter: '',
    isDefault,
    searchFieldConfig: [],
    ...(facets === undefined ? {} : { facetConfig: facets })
  };
}

/**
 * A whole `getconfiguration` answer around a list of sources.
 *
 * `defaultSource` is the wire value of the user's chosen profile: left out,
 * it is the first source's `value` (the user chose the first); a string is
 * sent as it is (`''` when the user chose none); `null` leaves the block out.
 */
export function configurationOf(sources, { translations, defaultSource } = {}) {
  const userDefault = defaultSource === undefined ? (sources[0]?.value ?? '') : defaultSource;
  return {
    results: [
      ...(translations ? [{ translations }] : []),
      { roles: [] },
      { sources },
      ...(userDefault === null ? [] : [{ defaultSource: userDefault }])
    ],
    systemData: { version: '6.9.0' }
  };
}

/** The facets of the `contracts` profile of `profile-config.json`. */
export const CONTRACTS_FACETS = Object.freeze({
  standard: ['sourceName.keyword', 'application.keyword', 'creators.keyword', 'navigationTree'],
  hierarchical: ['navigationTree'],
  dateFilter: ['modificationDate'],
  expanded: ['sourceName.keyword', 'application.keyword']
});

/**
 * The configuration behind the contract fixtures: `contracts` (the default,
 * with its own facets), `offers` (no `facetConfig`: the fallback) and
 * `intranet`.
 */
export function contractConfiguration() {
  return configurationOf([
    source('contracts', 'Verträge (SharePoint)', {
      isDefault: true,
      facets: facetConfig(CONTRACTS_FACETS)
    }),
    source('offers', 'Angebote & Ausschreibungen'),
    source('intranet', 'Intranet (English)', {
      facets: facetConfig({ standard: ['sourceName.keyword'] })
    })
  ]);
}

/** A field catalog in which every fallback facet aggregates and the date sorts. */
export function fullFieldCatalog() {
  const field = (name, { aggregation = name, sort = null } = {}) => ({
    type: 'keyword',
    full_text_search: null,
    filter: name,
    aggregation,
    sort
  });
  return {
    sourceName: field('sourceName.keyword'),
    application: field('application.keyword'),
    creators: field('creators.keyword'),
    languages: field('languages.keyword'),
    navigationTree: field('navigationTree'),
    modificationDate: field('modificationDate', { sort: 'modificationDate' })
  };
}

/**
 * Start the stand-in iFinder.
 *
 * `state.configuration` / `state.fields` are the answers (a body, or a number
 * for a status); `state.hold` names the calls that are never answered
 * (`configuration`, `fields`).
 */
export async function startBrowserStandIn() {
  const state = {
    configuration: contractConfiguration(),
    fields: fullFieldCatalog(),
    hold: new Set(),
    requests: [],
    hungUp: []
  };
  let waiters = [];
  const held = [];
  const server = http.createServer((req, res) => {
    // Only a base to read the path and query of the request against.
    const url = new URL(req.url, 'https://stand-in');
    const kind = requestKind(url);
    state.requests.push({ kind, path: url.pathname });
    const answer = kind ? state[kind] : 404;
    if (kind && state.hold.has(kind)) {
      held.push(res);
      res.on('close', () => {
        if (res.writableEnded) return;
        state.hungUp.push(kind);
        for (const waiter of waiters) waiter(kind);
        waiters = [];
      });
      return;
    }
    if (typeof answer === 'number') {
      res.writeHead(answer, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state.errorBody ?? { error: 'refused' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(answer));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
    /** How many requests of one kind arrived. */
    count(kind) {
      return state.requests.filter(request => request.kind === kind).length;
    },
    /** Resolves when the caller hangs up a held call of `kind`. */
    hangUp(kind) {
      if (state.hungUp.includes(kind)) return Promise.resolve(kind);
      return new Promise(resolve => {
        waiters.push(found => found === kind && resolve(found));
      });
    },
    /** Resolves once a request of `kind` has arrived. */
    async arrived(kind) {
      while (!state.requests.some(request => request.kind === kind)) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    },
    reset() {
      state.configuration = contractConfiguration();
      state.fields = fullFieldCatalog();
      state.hold.clear();
      state.requests.length = 0;
      state.hungUp.length = 0;
      delete state.errorBody;
      for (const res of held.splice(0)) res.destroy();
    },
    async close() {
      for (const res of held.splice(0)) res.destroy();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

/**
 * Start an app with the iFinder router at {@link MOUNT}.
 *
 * @param {Object} options
 * @param {import('express').Router} options.router - the iFinder browser router
 * @param {Function} options.errorHandler - the global error middleware
 * @param {Object<string, Object>} options.users - `x-test-user` value → user; no header is anonymous
 */
export async function startBrowserApp({ router, errorHandler, users }) {
  const app = express();
  app.use((req, _res, next) => {
    const user = users[req.get('x-test-user')];
    req.user = user
      ? { ...user, groups: [...(user.groups || [])] }
      : { id: 'anonymous', groups: ['anonymous'] };
    next();
  });
  // The body parsers of the server (`server/middleware/setup.js`): JSON, and
  // form posts too, so a test sees what a cross-site form would reach.
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ limit: '1mb', extended: true }));
  app.use(MOUNT, router);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

/**
 * One request to the app: `{ status, headers, body }`, the body parsed when it is JSON.
 *
 * @param {string} baseUrl
 * @param {string} path - below {@link MOUNT}
 * @param {Object<string, string>} [headers]
 */
export async function get(baseUrl, path, headers = {}) {
  return readAnswer(await fetch(`${baseUrl}${MOUNT}${path}`, { headers }));
}

/**
 * One POST to the app with a JSON body: `{ status, headers, body }`.
 *
 * @param {string} baseUrl
 * @param {string} path - below {@link MOUNT}
 * @param {unknown} body - sent as JSON; a string is sent as it is
 * @param {Object<string, string>} [headers]
 */
export async function post(baseUrl, path, body, headers = {}) {
  const response = await fetch(`${baseUrl}${MOUNT}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
  return readAnswer(response);
}

/** A fetch response as `{ status, headers, body }`, the body parsed when it is JSON. */
async function readAnswer(response) {
  const text = await response.text();
  let body = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // not JSON: kept as text
  }
  return { status: response.status, headers: response.headers, body };
}
