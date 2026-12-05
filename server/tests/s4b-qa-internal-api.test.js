// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S4b QA: injection through iFinder's internal API (threat P4, control C24).
 *
 * `getFacetEntries` (`iFinderFacetEntries.js`) runs against a plain socket
 * that writes down the raw `req.url`. Each test decodes that URL as the
 * servlet does and then reads it as iFinder's Java code does, written here
 * from the iFinder source, not from iHub's compiler:
 *
 * - `HttpServletRequest.getParameter` answers the first value of a name;
 * - `ParameterHelper.getStringParameter` (`ParameterHelper.java:123-128`)
 *   answers `""` for a blank value and trims the rest with `String.trim`
 *   (every code point up to U+0020 at both ends, U+001F included); `sPath`
 *   and `sName` are read with it (`FacetsConfiguration.java:51-59`);
 * - `getFilterParameter` (`ParameterHelper.java:143-180`) reads every
 *   parameter whose name starts with `sFilter` (its first value), longer than
 *   two characters, `++` or `--` first; `getFieldAndValue` (`:240-249`) cuts
 *   the field at the first `|`; `getFacetFieldValues` (`:251-260`) splits on
 *   U+001F with `String.split` (trailing empty parts dropped) and trims each
 *   part; `getArray` (`:286-294`) strips one pair of brackets.
 *
 * What is proved: a hostile level or value reaches iFinder as exactly one
 * literal level or value; no input makes `sName`, `profileId`, `sFilter`,
 * `sSimDocId`, `start`, `limit`, a second `sPath` or a second of any
 * parameter appear; `sFilter<N>` never outnumber the filters; the query
 * travels as exactly one `sSearchTerm`; nothing of the user's input is in the
 * request path; the CLIENT span of the very URL sent keeps none of it; and a
 * network failure neither hides the folder view nor reads as `unreadable`.
 */
import http from 'node:http';
import { SpanKind } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';
import { jest } from '@jest/globals';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { getFacetEntries, isTreeAvailable, resetTreeAvailability } =
  await import('../services/integrations/iFinderFacetEntries.js');
const { resolveSearchFilters } = await import('../services/integrations/ifinder/filterCompiler.js');
const { IFinderError, outcomeOf, toServiceError } =
  await import('../services/integrations/ifinder/IFinderError.js');
const { isIFinderFilterValue } = await import('../validators/ifinderBrowserSchema.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');
const { default: logger } = await import('../utils/logger.js');
const { FOLDER_FACET, facetEntriesFixture } = await import('./helpers/ifinderFolderCorpus.js');

jest.setTimeout(30_000);

const SEP = '\u001F';

/** The facets of the profile `contracts` (S6a fixture `profile-config.json`, kinds only). */
const FACETS = [
  { id: 'application.keyword', kind: 'terms' },
  { id: 'creators.keyword', kind: 'terms' },
  { id: 'navigationTree', kind: 'tree' },
  { id: 'modificationDate', kind: 'date' }
];

/** Every parameter a folder call may carry, besides `sFilter0` … `sFilter<N-1>`. */
const FIXED_PARAMETERS = [
  'action',
  'searchprofile.applications',
  'profileId',
  'sName',
  'hierarchicalFacets',
  'sPath',
  'sSearchTerm',
  'appLanguage'
];

/** Java's `String.trim`: every code point up to U+0020 at both ends. */
const javaTrim = value => value.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');

/** Commons-lang `StringUtils.isBlank` for the inputs here (Java whitespace, U+001C–U+001F included). */
const javaIsBlank = value => /^[\t\n\u000B\f\r\u001C-\u001F \u2028\u2029\u3000]*$/.test(value);

/** Java's `String.split(regex)` with limit 0: trailing empty parts are dropped. */
function javaSplit(value, separator) {
  const parts = value.split(separator);
  while (parts.length > 1 && parts.at(-1) === '') parts.pop();
  return parts;
}

/**
 * The parameters of a raw request URL as iFinder reads them (see the module
 * comment).
 *
 * @param {string} rawUrl - `req.url` as the socket received it.
 * @returns {{names: string[], counts: Object<string, number>, levels: string[],
 *   sName: string, profileId: string, sSearchTerm: string|null,
 *   filters: Array<{name: string, exclude: boolean, field: string, values: string[]}>}}
 */
function iFinderReads(rawUrl) {
  const params = new URL(rawUrl, 'http://ifinder.invalid').searchParams;
  const byName = new Map();
  for (const [name, value] of params) {
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(value);
  }
  const first = name => byName.get(name)?.[0] ?? null;
  const stringParameter = name => {
    const value = first(name);
    return value === null || javaIsBlank(value) ? '' : javaTrim(value);
  };
  const sPath = stringParameter('sPath');
  const filters = [];
  for (const [name, values] of byName) {
    if (!name.startsWith('sFilter')) continue;
    const value = values[0];
    if (value.length <= 2) continue;
    const operator = value.slice(0, 2);
    if (operator !== '++' && operator !== '--') continue;
    const end = value.indexOf('|');
    filters.push({
      name,
      exclude: operator === '--',
      field: value.slice(2, end),
      values: javaSplit(value.slice(end + 1), SEP)
        .map(value => javaTrim(value))
        .map(part => (part.startsWith('[') && part.endsWith(']') ? part.slice(1, -1) : part))
    });
  }
  return {
    names: [...byName.keys()],
    counts: Object.fromEntries([...byName].map(([name, values]) => [name, values.length])),
    levels: sPath === '' ? [] : sPath.split(SEP),
    sName: stringParameter('sName'),
    profileId: Buffer.from(first('profileId') ?? '', 'base64').toString('utf8'),
    sSearchTerm: first('sSearchTerm'),
    filters
  };
}

/** The resolved filters of a request's `filters`; every one must fit the profile. */
function resolved(filters) {
  const { issues, resolved: entries } = resolveSearchFilters(filters, { facets: FACETS });
  expect(issues).toEqual([]);
  return entries;
}

/**
 * Levels and values a user can send (the schema takes them: no control or
 * format character) that a naive builder would turn into syntax: brackets,
 * the U+001F split written out as text, escapes, quotes, iFinder's operators,
 * URL syntax, percent escapes of NUL and U+001F (also double-encoded), and
 * Unicode forms that look alike.
 */
const HOSTILE = [
  ['a closing bracket', ']'],
  ['an opening bracket', '['],
  ['brackets the wrong way round', ']['],
  ['a bracketed value', '[x]'],
  ['the level separator spelled with brackets but without U+001F', '] ['],
  ['a backslash', '\\'],
  ['a backslash before a comma', 'a\\,b'],
  ['a double quote', '"'],
  ['quotes around a value', '"x"'],
  ['the include operator', '++x'],
  ['the exclude operator', '--x'],
  ['a field and a pipe', 'creators.keyword|[x]'],
  ['an ampersand', '&'],
  ['an equals sign', '='],
  ['a hash', '#'],
  ['a question mark', '?'],
  ['a plus sign', '+'],
  ['a percent-encoded NUL', '%00'],
  ['a percent-encoded U+001F', '%1F'],
  ['a double-encoded U+001F', '%251F'],
  ['a percent-encoded zero-width space', '%E2%80%8B'],
  ['a second sFilter', 'x&sFilter=raw'],
  ['an sFilter<N> of its own', 'x&sFilter9=++creators.keyword|[y]'],
  ['another facet', 'x&sName=otherFacet'],
  ['another folder', 'x&sPath=Fileshare'],
  ['another profile', 'x&profileId=YXJjaGl2ZQ=='],
  ['paging', 'x&start=0&limit=1'],
  ['similar documents', 'x&sSimDocId=doc-1'],
  ['a fragment that names a parameter', 'x#&sFilter=raw'],
  ['the decomposed form (NFD)', 'Vertra\u0308ge'],
  ['the composed form (NFC)', 'Vertr\u00E4ge'],
  ['a compatibility ligature', '\uFB01le'],
  ['a line separator (not a control character)', 'a\u2028b'],
  ['a no-break space at the end (Java does not trim it)', 'PSO\u00A0'],
  ['an emoji', '\u{1F4C1} Ordner']
];

let server;
let baseUrl;
/** What the next request is answered with: `[status, body]`. */
let reply;
const received = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    received.push({ method: req.method, url: req.url });
    const [status, body] = reply;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  resetTreeAvailability();
  await h.close();
});

beforeEach(() => {
  h.setPlatform({ iFinder: { baseUrl, timeout: 5000 } });
  resetTreeAvailability();
  received.length = 0;
  reply = [200, facetEntriesFixture('root.json')];
});

const call = (overrides = {}) =>
  getFacetEntries({
    user: ADA,
    config: { baseUrl, timeout: 5000, searchProfileApplication: 'ifinder' },
    profileId: 'contracts',
    facet: FOLDER_FACET,
    treeFacets: [FOLDER_FACET],
    node: [],
    query: '*',
    language: 'de',
    filters: [],
    ...overrides
  });

/** The one request the socket received, as iFinder reads it. */
function onlyRequest() {
  expect(received).toHaveLength(1);
  expect(received[0].method).toBe('GET');
  return iFinderReads(received[0].url);
}

/** The fixed parameters, each once, and `sFilter0` … `sFilter<n-1>`, each once. */
function expectParameters(read, filterCount) {
  const filterNames = Array.from({ length: filterCount }, (_, index) => `sFilter${index}`);
  expect(read.names).toEqual([...FIXED_PARAMETERS, ...filterNames]);
  for (const name of read.names) expect(read.counts[name]).toBe(1);
  expect(read.sName).toBe(FOLDER_FACET);
  expect(read.profileId).toBe('contracts');
}

describe('Given a hostile folder level', () => {
  test('then every hostile text here is one the schema lets through as a level or value', () => {
    for (const [, text] of HOSTILE) expect(isIFinderFilterValue(text)).toBe(true);
  });

  test.each(HOSTILE)(
    'when the level is %s, alone and between two levels, then iFinder reads exactly those levels and no parameter more',
    async (_, text) => {
      for (const node of [[text], ['Wiki', text, 'Ende']]) {
        received.length = 0;
        await call({ node });
        const read = onlyRequest();
        expect(read.levels).toEqual(node);
        expectParameters(read, 0);
        expect(read.filters).toEqual([]);
        expect(read.sSearchTerm).toBe('*');
        // Nothing of the level is in the request path.
        expect(new URL(received[0].url, baseUrl).pathname).toBe('/internal-api/v2/search');
      }
    }
  );
});

describe('Given a hostile filter value', () => {
  test.each(HOSTILE.filter(([, text]) => text !== '"x"'))(
    'when the value is %s, in an include and an exclude, then iFinder reads exactly that value in exactly two filters',
    async (_, text) => {
      const level = await call({
        filters: resolved([
          { facet: 'application.keyword', values: [text, 'PDF'] },
          { facet: 'creators.keyword', values: [text], exclude: true }
        ])
      });
      expect(level.filtered).toBe(true);
      const read = onlyRequest();
      expectParameters(read, 2);
      expect(read.filters).toEqual([
        {
          name: 'sFilter0',
          exclude: false,
          field: 'application.keyword',
          values: [text, 'PDF']
        },
        { name: 'sFilter1', exclude: true, field: 'creators.keyword', values: [text] }
      ]);
      expect(read.levels).toEqual([]);
    }
  );

  test.each([
    ['a leading blank', ' PDF'],
    ['a trailing blank', 'PDF '],
    ['a blank only', ' '],
    ['blanks on both sides', '  PDF  ']
  ])(
    'when the value has %s, then iFinder reads it with its blanks: the brackets keep them from its trim',
    async (_, text) => {
      await call({ filters: resolved([{ facet: 'application.keyword', values: [text] }]) });
      expect(onlyRequest().filters).toEqual([
        { name: 'sFilter0', exclude: false, field: 'application.keyword', values: [text] }
      ]);
    }
  );

  test('when a value starts with -- in an include, then the operator is ++ and the value keeps its --', async () => {
    await call({ filters: resolved([{ facet: 'creators.keyword', values: ['--Entwurf'] }]) });
    expect(onlyRequest().filters).toEqual([
      { name: 'sFilter0', exclude: false, field: 'creators.keyword', values: ['--Entwurf'] }
    ]);
  });

  test('when a value starts with ++ in an exclude, then the operator is -- and the value keeps its ++', async () => {
    await call({
      filters: resolved([{ facet: 'creators.keyword', values: ['++Entwurf'], exclude: true }])
    });
    expect(onlyRequest().filters).toEqual([
      { name: 'sFilter0', exclude: true, field: 'creators.keyword', values: ['++Entwurf'] }
    ]);
  });

  test('when 20 filters (the most a body takes) mix hostile values, a date range and a folder filter, then the sFilter<N> count from 0 without a gap and never outnumber the filters', async () => {
    const texts = HOSTILE.map(([, text]) => text).filter(text => text !== '"x"');
    const filters = [
      { facet: 'modificationDate', range: { from: '2025-01-01' } },
      { facet: 'navigationTree', node: ['Wiki', ']'] },
      ...Array.from({ length: 18 }, (_, index) => ({
        facet: index % 2 ? 'creators.keyword' : 'application.keyword',
        values: [texts[index % texts.length], texts[(index * 7 + 3) % texts.length]],
        ...(index % 3 === 0 ? { exclude: true } : {})
      }))
    ];
    expect(filters).toHaveLength(20);
    const level = await call({ filters: resolved(filters) });
    expect(level.filtered).toBe(false);
    const read = onlyRequest();
    expectParameters(read, 18);
    expect(read.filters.map(({ exclude, field, values }) => ({ exclude, field, values }))).toEqual(
      filters.slice(2).map(filter => ({
        exclude: filter.exclude === true,
        field: filter.facet,
        values: filter.values
      }))
    );
  });
});

describe('Given a hostile query', () => {
  test.each(HOSTILE)(
    'when the query is %s, then it travels as exactly one sSearchTerm, read back as it is',
    async (_, text) => {
      const query = `Vertrag ${text} Ende`;
      await call({ query });
      const read = onlyRequest();
      expectParameters(read, 0);
      expect(read.sSearchTerm).toBe(query);
      expect(read.levels).toEqual([]);
    }
  );
});

describe('Given the very URL a folder call sends, as the CLIENT span of an HTTP instrumentation records it', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new RedactingSpanProcessor(new SimpleSpanProcessor({ exporter }))]
  });
  const tracer = provider.getTracer('s4b-qa');
  afterAll(() => provider.shutdown());

  test('when the level, the query and a value hold sentinels next to ?, # and &, then the exported span keeps the path and none of the query string', async () => {
    const LEVEL = 'SENTINEL-level-a3f1?#&';
    const QUERY = 'SENTINEL-query-77c0 #frag';
    const VALUE = 'SENTINEL-value-e9b2?x=1';
    await call({
      node: ['Wiki', LEVEL],
      query: QUERY,
      filters: resolved([{ facet: 'creators.keyword', values: [VALUE] }])
    });
    const [{ url: target }] = received;
    const full = `${baseUrl}${target}`;
    const query = target.slice(target.indexOf('?') + 1);
    tracer
      .startSpan('GET', {
        kind: SpanKind.CLIENT,
        attributes: {
          'http.request.method': 'GET',
          'url.full': full,
          'http.url': full,
          'http.target': target,
          'url.query': query,
          'url.path': '/internal-api/v2/search'
        }
      })
      .end();
    const [span] = exporter.getFinishedSpans();
    expect(span.attributes['url.full']).toBe(`${baseUrl}/internal-api/v2/search`);
    expect(span.attributes['http.url']).toBe(`${baseUrl}/internal-api/v2/search`);
    expect(span.attributes['http.target']).toBe('/internal-api/v2/search');
    expect(span.attributes).not.toHaveProperty('url.query');
    const text = JSON.stringify({ name: span.name, attributes: span.attributes });
    for (const leak of [
      'SENTINEL',
      'sPath',
      'sSearchTerm',
      'sFilter',
      'profileId',
      'Y29udHJhY3Rz',
      'getfacetentries'
    ]) {
      expect(text).not.toContain(leak);
    }
  });
});

describe('Given iFinder cannot be reached', () => {
  test('then the call fails as a network failure for the one mapping (502 UPSTREAM_ERROR unreachable, outcome upstream_error), not as unreadable, and the folder view stays offered', async () => {
    const closed = http.createServer();
    await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
    const closedUrl = `http://127.0.0.1:${closed.address().port}`;
    await new Promise(resolve => closed.close(resolve));

    const error = await call({ config: { baseUrl: closedUrl, timeout: 2000 } }).then(
      () => new Error('The call succeeded'),
      failure => failure
    );
    expect(error).toBeInstanceOf(IFinderError);
    expect(error.kind).not.toBe('shape');
    const mapped = toServiceError(error, { queryPointer: '/q' });
    expect([mapped.status, mapped.code, mapped.details?.reason]).toEqual([
      502,
      'UPSTREAM_ERROR',
      'unreachable'
    ]);
    expect(outcomeOf(error)).toBe('upstream_error');
    expect(isTreeAvailable(closedUrl)).toBe(true);
  });

  test('when iFinder drops the connection in the middle of the answer, then the folder view stays offered and nothing of the call is logged at any level', async () => {
    const LEVEL = 'SENTINEL-level-cut-41aa';
    const cutting = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
      res.write('{"results": [');
      setImmediate(() => res.destroy());
    });
    await new Promise(resolve => cutting.listen(0, '127.0.0.1', resolve));
    const cutUrl = `http://127.0.0.1:${cutting.address().port}`;
    const levels = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
    const lines = [];
    const original = {};
    for (const level of levels) {
      original[level] = logger[level];
      logger[level] = (...args) => lines.push({ level, args });
    }
    try {
      const error = await call({
        config: { baseUrl: cutUrl, timeout: 2000 },
        node: ['Wiki', LEVEL],
        query: LEVEL
      }).then(
        () => new Error('The call succeeded'),
        failure => failure
      );
      expect(error).toBeInstanceOf(Error);
      expect(error.code).not.toBe('IFINDER_FACET_UNAVAILABLE');
      expect(isTreeAvailable(cutUrl)).toBe(true);
    } finally {
      for (const level of levels) logger[level] = original[level];
      cutting.closeAllConnections?.();
      await new Promise(resolve => cutting.close(resolve));
    }
    const text = JSON.stringify(lines.map(({ args }) => args));
    for (const leak of [LEVEL, 'sPath', 'sSearchTerm', 'getfacetentries', '/internal-api/v2']) {
      expect(text).not.toContain(leak);
    }
  });
});
