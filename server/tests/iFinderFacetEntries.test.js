// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The folder view's call to iFinder (`iFinderFacetEntries.js`, slice S4b,
 * plan 4.7) and the `sFilter<N>` form of the filters (`filterCompiler.js`
 * `toSFilters`):
 *
 * - the parser over every derived fixture in
 *   `fixtures/ifinder/getfacetentries/` and over answers it must refuse;
 * - `complete` from the level's size, not from `hasMore`;
 * - the request URL, golden, as the iFinder side receives it (a socket that
 *   writes down `req.url`): `sPath` joined by U+001F, the Base64 profile id,
 *   every filter as `++`/`--` `sFilter<N>`, and never `sFilter`, `start`,
 *   `limit` or `sSimDocId`; one golden case each for `|`, `[`, `]`, `*` and
 *   `?`, and a value starting with `--`;
 * - a property test: no input yields more `sFilter<N>` parameters than
 *   filters, none named `sFilter`, and iFinder reads back every value sent;
 * - the failure mapping (`unreadable`, `forbidden`, `unsupported`, the rest
 *   for `toServiceError`) and the per-installation record behind E1's
 *   `capabilities.tree`, ten minutes with fake timers;
 * - the golden stand-in answers the root, node and filtered fixtures exactly.
 *
 * iFinder's reading of the parameters is written here from its source
 * (`ParameterHelper.java:137-176, 241-272, 286-294`), not from the compiler.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { jest } from '@jest/globals';

/** Escapes every regular-expression metacharacter, backslash included. */
const escapeRegExp = text => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const {
  FACET_ENTRIES_ACTION,
  MAX_REQUEST_TARGET_BYTES,
  MAX_TRACKED_INSTALLATIONS,
  MAX_TREE_LEVEL_LENGTH,
  TREE_UNAVAILABLE_MS,
  facetEntriesParameters,
  getFacetEntries,
  isLevelComplete,
  isTreeAvailable,
  parseFacetEntries,
  recordTreeOutcome,
  resetTreeAvailability
} = await import('../services/integrations/iFinderFacetEntries.js');
const { FOLDER_LEVEL_SEPARATOR, resolveSearchFilters, toSFilters } =
  await import('../services/integrations/ifinder/filterCompiler.js');
const { IFinderError, outcomeOf, toServiceError } =
  await import('../services/integrations/ifinder/IFinderError.js');
const { ServiceError } = await import('../utils/ServiceError.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { FACET_ENTRIES_DIR, FOLDER_FACET, facetEntriesFixture, folderCorpus } =
  await import('./helpers/ifinderFolderCorpus.js');
const { hostileValue, property, seededRandom, PROPERTY_SEED } =
  await import('./helpers/ifinderQueryReader.js');

jest.setTimeout(30_000);

afterAll(() => h.close());

const SEP = FOLDER_LEVEL_SEPARATOR;

/** The facets of the profile `contracts` (S6a fixture `profile-config.json`, kinds only). */
const FACETS = [
  { id: 'sourceName.keyword', kind: 'terms' },
  { id: 'application.keyword', kind: 'terms' },
  { id: 'creators.keyword', kind: 'terms' },
  { id: 'navigationTree', kind: 'tree' },
  { id: 'modificationDate', kind: 'date' }
];

/** The resolved filters of a request's `filters`; every one must fit the profile. */
function resolved(filters) {
  const { issues, resolved: entries } = resolveSearchFilters(filters, { facets: FACETS });
  expect(issues).toEqual([]);
  return entries;
}

/**
 * The `sFilter` parameters of a URL as iFinder reads them
 * (`ParameterHelper.getFilterParameter`, `getFieldAndValue`,
 * `getFacetFieldValues`, `getArray`): the name starts with `sFilter`, the value
 * is longer than 2 characters, `++` or `--` first, the field up to the first
 * `|`, the values split on U+001F and trimmed, one pair of brackets stripped.
 */
function iFinderReads(searchParams) {
  const read = [];
  for (const [name, value] of searchParams) {
    if (!name.startsWith('sFilter') || value.length <= 2) continue;
    const operator = value.slice(0, 2);
    if (operator !== '++' && operator !== '--') continue;
    const end = value.indexOf('|');
    const values = value
      .slice(end + 1)
      .split(SEP)
      .map(part => part.trim())
      .map(part => (part.startsWith('[') && part.endsWith(']') ? part.slice(1, -1) : part));
    read.push({ name, exclude: operator === '--', field: value.slice(2, end), values });
  }
  return read;
}

describe('parseFacetEntries over the derived fixtures', () => {
  /** Every fixture file and what the parser makes of it; a new file must be added here. */
  const EXPECTED = {
    'root.json': {
      node: [],
      items: [
        { value: 'Wiki', label: 'Wiki', count: 40 },
        { value: 'Fileshare', label: 'Fileshare', count: 25 },
        { value: 'Exchange', label: 'Exchange', count: 3 }
      ]
    },
    'node.json': {
      node: ['Wiki', 'PSO'],
      items: [
        { value: 'Verträge', label: 'Verträge', count: 12 },
        { value: 'Prüfberichte [alt]', label: 'Prüfberichte [alt]', count: 7 },
        { value: 'Q&A | *neu*?', label: 'Q&A | *neu*?', count: 5 },
        { value: '--Entwurf', label: '--Entwurf', count: 2 }
      ]
    },
    'filtered.json': {
      node: ['Wiki', 'PSO'],
      items: [
        { value: 'Verträge', label: 'Verträge', count: 8 },
        { value: 'Prüfberichte [alt]', label: 'Prüfberichte [alt]', count: 7 },
        { value: 'Q&A | *neu*?', label: 'Q&A | *neu*?', count: 2 }
      ]
    },
    'active-filter.json': {
      node: ['Wiki'],
      items: [
        { value: 'PSO', label: 'PSO', count: 30 },
        { value: 'HR', label: 'HR', count: 10 }
      ]
    },
    'paged.json': { node: ['Wiki', 'Viele'], length: 100 },
    'empty.json': { node: ['Exchange'], items: [] },
    'no-results.json': { node: ['Exchange'], items: [] },
    'filesystem-node.json': {
      facet: 'NavigationTree',
      node: ['Filesystem'],
      items: [{ value: 'node', label: 'node', count: 2 }]
    },
    'filesystem-leaf.json': {
      facet: 'NavigationTree',
      node: ['Filesystem', 'node'],
      items: [{ value: 'leaf', label: 'leaf', count: 3 }]
    },
    'unreadable-active-tree.json': { node: ['Wiki'], refused: true }
  };

  test('Given the fixture folder, then every fixture in it has an expectation here', () => {
    const files = fs.readdirSync(FACET_ENTRIES_DIR).filter(name => name.endsWith('.json'));
    expect(files.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  test.each(Object.entries(EXPECTED))(
    'Given %s, when it is parsed, then the children are read as one level each with numeric counts, or the answer is refused',
    (name, expected) => {
      const payload = facetEntriesFixture(name);
      const options = { facet: expected.facet ?? FOLDER_FACET, node: expected.node };
      if (expected.refused) {
        expect(() => parseFacetEntries(payload, options)).toThrow(IFinderError);
        try {
          parseFacetEntries(payload, options);
        } catch (error) {
          expect(error.kind).toBe('shape');
        }
        return;
      }
      const level = parseFacetEntries(payload, options);
      expect(level.dropped).toBe(0);
      if (expected.items) expect(level.items).toEqual(expected.items);
      else expect(level.items).toHaveLength(expected.length);
      for (const child of level.items) {
        expect(Number.isSafeInteger(child.count)).toBe(true);
        expect(child.value).not.toContain(SEP);
      }
    }
  );

  test('Given the root and a node, then the full path of each child is the node and its level', () => {
    const paths = (name, node) =>
      parseFacetEntries(facetEntriesFixture(name), { facet: FOLDER_FACET, node }).items.map(
        child => [...node, child.value]
      );
    expect(paths('root.json', [])).toEqual([['Wiki'], ['Fileshare'], ['Exchange']]);
    expect(paths('node.json', ['Wiki', 'PSO'])).toEqual([
      ['Wiki', 'PSO', 'Verträge'],
      ['Wiki', 'PSO', 'Prüfberichte [alt]'],
      ['Wiki', 'PSO', 'Q&A | *neu*?'],
      ['Wiki', 'PSO', '--Entwurf']
    ]);
  });
});

describe('parseFacetEntries fails closed', () => {
  const blockOf = (facets, extra = {}) => ({
    facetname: FOLDER_FACET,
    datepicker: false,
    expanded: false,
    hasMore: false,
    hasMonolingual: false,
    hierarchical: true,
    termSort: '',
    facets,
    ...extra
  });
  const parse = payload => parseFacetEntries(payload, { facet: FOLDER_FACET, node: ['Wiki'] });
  const shapeOf = payload => {
    try {
      parse(payload);
    } catch (error) {
      return error instanceof IFinderError ? error.kind : error;
    }
    return 'read';
  };

  test.each([
    ['no body', null],
    ['a list', []],
    ['no results', { systemData: {} }],
    ['results that are no list', { results: {} }],
    ['a block that is no object', { results: ['navigationTree'] }],
    ['a block without facetname', { results: [{ facets: [] }] }],
    ['a facet block that is not hierarchical', { results: [blockOf([], { hierarchical: false })] }],
    ['a facet block without hasMore', { results: [blockOf([], { hasMore: undefined })] }],
    ['a facet block with hasMore as text', { results: [blockOf([], { hasMore: 'true' })] }],
    ['a facet block without facets', { results: [blockOf(undefined)] }],
    ['an entry that is no object', { results: [blockOf(['PSO'])] }],
    ['a numeric count', { results: [blockOf([{ term: 'PSO', count: 30 }])] }],
    ['an empty count', { results: [blockOf([{ term: 'PSO', count: '' }])] }],
    ['a negative count', { results: [blockOf([{ term: 'PSO', count: '-1' }])] }],
    ['a fraction', { results: [blockOf([{ term: 'PSO', count: '1.5' }])] }],
    ['a count past 2^53', { results: [blockOf([{ term: 'PSO', count: '99999999999999999999' }])] }],
    ['a numeric term', { results: [blockOf([{ term: 7, count: '1' }])] }],
    ['a term of two levels', { results: [blockOf([{ term: `Wiki${SEP}PSO`, count: '1' }])] }]
  ])('Given %s, then the answer is refused as unreadable (kind shape)', (_, payload) => {
    expect(shapeOf(payload)).toBe('shape');
  });

  test('Given only another facet block, even a folder block, then the level is empty: no other block is read in its place', () => {
    const other = blockOf([{ term: 'Fremd', count: '9' }], { facetname: 'otherTree' });
    expect(parse({ results: [other] })).toEqual({ items: [], dropped: 0 });
  });

  test('Given another block before the facet block, then the facet block is read', () => {
    const other = { ...blockOf([]), facetname: 'modificationDate', hierarchical: false };
    const own = blockOf([{ term: 'PSO', count: '30' }]);
    expect(parse({ results: [other, own] }).items).toEqual([
      { value: 'PSO', label: 'PSO', count: 30 }
    ]);
  });

  test('Given levels that cannot be shown or sent back, then they are left out and counted as dropped; a level of 500 characters stays', () => {
    expect(MAX_TREE_LEVEL_LENGTH).toBe(500);
    const longest = 'a'.repeat(MAX_TREE_LEVEL_LENGTH);
    const level = parse({
      results: [
        blockOf([
          { term: '', count: '1' },
          { term: '   ', count: '1' },
          { term: 'Zero​width', count: '1' },
          { term: 'Bidi\u202eexe', count: '1' },
          { term: `${longest}b`, count: '1' },
          { term: longest, count: '2' },
          { term: '😀'.repeat(MAX_TREE_LEVEL_LENGTH), count: '3' }
        ])
      ]
    });
    expect(level.dropped).toBe(5);
    expect(level.items.map(child => child.count)).toEqual([2, 3]);
  });

  test('Given terms iFinder would read as another folder when they are opened (a blank at an edge, Java whitespace, __ROOT__), then they are left out and counted as dropped', () => {
    const level = parse({
      results: [
        blockOf([
          { term: ' Wiki', count: '1' },
          { term: 'PSO ', count: '1' },
          { term: '\u3000', count: '1' },
          { term: 'Akte\u2029', count: '1' },
          { term: '__ROOT__', count: '1' },
          { term: 'Q&A | *neu*?', count: '2' },
          { term: 'Akte\u00A0', count: '3' }
        ])
      ]
    });
    expect(level.dropped).toBe(5);
    expect(level.items.map(child => child.value)).toEqual(['Q&A | *neu*?', 'Akte\u00A0']);
  });

  test('Given a node of 31 levels, then its children are 32 deep and carry hasChildren: false; above that no hasChildren is sent', () => {
    const payload = { results: [blockOf([{ term: 'Blatt', count: '1' }])] };
    const deep = Array.from({ length: 31 }, (_, index) => `L${index}`);
    expect(parseFacetEntries(payload, { facet: FOLDER_FACET, node: deep }).items).toEqual([
      { value: 'Blatt', label: 'Blatt', count: 1, hasChildren: false }
    ]);
    expect(
      parseFacetEntries(payload, { facet: FOLDER_FACET, node: deep.slice(1) }).items[0]
    ).not.toHaveProperty('hasChildren');
  });
});

describe('complete', () => {
  const levelOf = name => parseFacetEntries(facetEntriesFixture(name), { facet: FOLDER_FACET });

  test("Given a level holding the profile's maxcount values (here: as many as limit), then complete is false", () => {
    expect(isLevelComplete(levelOf('paged.json'), 100)).toBe(false);
  });

  test('Given hasMore: true with fewer values than limit, then complete is true: hasMore is not read', () => {
    const level = levelOf('active-filter.json');
    expect(facetEntriesFixture('active-filter.json').results[0].hasMore).toBe(true);
    expect(isLevelComplete(level, 100)).toBe(true);
  });

  test('Given a child left out, then complete is false', () => {
    expect(isLevelComplete({ items: [], dropped: 1 }, 100)).toBe(false);
  });
});

describe('the query parameters (golden)', () => {
  const base = {
    application: 'ifinder',
    profileId: 'contracts',
    facet: FOLDER_FACET,
    treeFacets: [FOLDER_FACET],
    query: '*',
    language: 'de',
    filters: []
  };

  test('Given the root, then sPath is blank, the profile id is Base64, and nothing else is sent', () => {
    expect(facetEntriesParameters({ ...base, node: [] }).toString()).toBe(
      'action=getfacetentries&searchprofile.applications=ifinder&profileId=Y29udHJhY3Rz' +
        '&sName=navigationTree&hierarchicalFacets=navigationTree&sPath=&sSearchTerm=*&appLanguage=de'
    );
  });

  test('Given a node and filters, then sPath is the levels joined by U+001F and every filter is an sFilter<N>', () => {
    const { parameters } = toSFilters(
      resolved([
        { facet: 'application.keyword', values: ['PDF', 'Word'] },
        { facet: 'creators.keyword', values: ['Müller, Jörg'], exclude: true }
      ])
    );
    expect(
      facetEntriesParameters({
        ...base,
        node: ['Wiki', 'PSO'],
        query: 'rahmenvertrag',
        filters: parameters
      }).toString()
    ).toBe(
      'action=getfacetentries&searchprofile.applications=ifinder&profileId=Y29udHJhY3Rz' +
        '&sName=navigationTree&hierarchicalFacets=navigationTree&sPath=Wiki%1FPSO' +
        '&sSearchTerm=rahmenvertrag&appLanguage=de' +
        '&sFilter0=%2B%2Bapplication.keyword%7C%5BPDF%5D%1F%5BWord%5D' +
        '&sFilter1=--creators.keyword%7C%5BM%C3%BCller%2C+J%C3%B6rg%5D'
    );
  });

  test.each([
    ['|', 'A|B', 'A%7CB'],
    ['[', 'A[B', 'A%5BB'],
    [']', 'A]B', 'A%5DB'],
    ['*', 'A*', 'A*'],
    ['?', 'A?', 'A%3F']
  ])(
    'Given %s in a level and in a filter value, then both are sent as they are',
    (_, text, encoded) => {
      const { parameters, filtered } = toSFilters(
        resolved([{ facet: 'creators.keyword', values: [text] }])
      );
      expect(filtered).toBe(true);
      const query = facetEntriesParameters({
        ...base,
        node: ['Wiki', text],
        filters: parameters
      }).toString();
      expect(query).toContain(`&sPath=Wiki%1F${encoded}&`);
      expect(query).toMatch(
        new RegExp(`&sFilter0=%2B%2Bcreators.keyword%7C%5B${escapeRegExp(encoded)}%5D$`)
      );
    }
  );

  test('Given a group the browser switched to Exclude (plan S13), then its sFilter starts with -- and holds every ticked value', () => {
    const { parameters, filtered } = toSFilters(
      resolved([{ facet: 'application.keyword', values: ['PDF', 'DOCX'], exclude: true }])
    );
    expect(filtered).toBe(true);
    expect(
      facetEntriesParameters({ ...base, node: ['Wiki'], filters: parameters }).toString()
    ).toBe(
      'action=getfacetentries&searchprofile.applications=ifinder&profileId=Y29udHJhY3Rz' +
        '&sName=navigationTree&hierarchicalFacets=navigationTree&sPath=Wiki' +
        '&sSearchTerm=*&appLanguage=de' +
        '&sFilter0=--application.keyword%7C%5BPDF%5D%1F%5BDOCX%5D'
    );
    expect(iFinderReads(new URLSearchParams(parameters))).toEqual([
      { name: 'sFilter0', exclude: true, field: 'application.keyword', values: ['PDF', 'DOCX'] }
    ]);
  });

  test('Given a value that starts with --, then it is sent as an include of that literal value', () => {
    const { parameters } = toSFilters(
      resolved([{ facet: 'creators.keyword', values: ['--Entwurf'] }])
    );
    expect(parameters).toEqual([['sFilter0', '++creators.keyword|[--Entwurf]']]);
    expect(iFinderReads(new URLSearchParams(parameters))).toEqual([
      { name: 'sFilter0', exclude: false, field: 'creators.keyword', values: ['--Entwurf'] }
    ]);
  });
});

describe('toSFilters', () => {
  test('Given a date range, then it is left out and filtered is false', () => {
    expect(
      toSFilters(
        resolved([
          { facet: 'application.keyword', values: ['PDF'] },
          { facet: 'modificationDate', range: { from: '2025-01-01' } }
        ])
      )
    ).toEqual({ parameters: [['sFilter0', '++application.keyword|[PDF]']], filtered: false });
  });

  test('Given a folder filter, then it is left out and filtered is false (a level ending in ] before one starting with [ would split, threat P4)', () => {
    expect(toSFilters(resolved([{ facet: 'navigationTree', node: ['A]', '[B'] }]))).toEqual({
      parameters: [],
      filtered: false
    });
  });

  test('Given an excluded folder filter, then it is left out as well: no -- parameter carries a folder path', () => {
    expect(
      toSFilters(
        resolved([
          { facet: 'application.keyword', values: ['PDF'] },
          { facet: 'navigationTree', node: ['A]', '[B'], exclude: true }
        ])
      )
    ).toEqual({ parameters: [['sFilter0', '++application.keyword|[PDF]']], filtered: false });
  });

  test('Given the value * alone or a value in two pairs of quotes, then iFinder would not read it literally: left out, filtered false', () => {
    for (const value of ['*', '""x""']) {
      expect(toSFilters(resolved([{ facet: 'creators.keyword', values: ['a', value] }]))).toEqual({
        parameters: [],
        filtered: false
      });
    }
    // Longer values with * stay literal: iFinder escapes them.
    expect(toSFilters(resolved([{ facet: 'creators.keyword', values: ['**', '"x"'] }]))).toEqual({
      parameters: [['sFilter0', '++creators.keyword|[**]\u001F["x"]']],
      filtered: true
    });
  });

  test('Given a field iFinder reads as a geo filter, then it is left out', () => {
    const geo = {
      index: 0,
      field: 'GeoRange',
      kind: 'terms',
      shape: 'values',
      filter: { values: ['x'] }
    };
    expect(toSFilters([geo])).toEqual({ parameters: [], filtered: false });
  });

  test('Given no filters, then no parameter and filtered true', () => {
    expect(toSFilters([])).toEqual({ parameters: [], filtered: true });
    expect(toSFilters(undefined)).toEqual({ parameters: [], filtered: true });
  });
});

describe(`Given seeded random filters (seed ${PROPERTY_SEED}), when they become sFilter<N> parameters`, () => {
  const FIELDS = ['application.keyword', 'creators.keyword', 'navigationTree', 'modificationDate'];

  /** A random filter list as a request may send it. */
  function randomFilters(random) {
    const count = Math.floor(random() * 6);
    return Array.from({ length: count }, () => {
      const facet = FIELDS[Math.floor(random() * FIELDS.length)];
      if (facet === 'modificationDate') return { facet, range: { from: '2025-01-01' } };
      const values = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
        random() < 0.15 ? `--${hostileValue(random, 3)}` : hostileValue(random, 4)
      );
      if (facet === 'navigationTree') return { facet, node: values };
      return { facet, values, ...(random() < 0.3 ? { exclude: true } : {}) };
    });
  }

  test('then there are never more parameters than filters, none is named sFilter, N counts from 0, and iFinder reads back each filter exactly', () => {
    const random = seededRandom(PROPERTY_SEED + 7);
    for (let run = 0; run < 400; run++) {
      const filters = randomFilters(random);
      property(
        'sFilters',
        run,
        filters,
        () => {
          const { resolved: entries } = resolveSearchFilters(filters, { facets: FACETS });
          const { parameters, filtered } = toSFilters(entries);
          expect(parameters.length).toBeLessThanOrEqual(filters.length);
          expect(parameters.map(([name]) => name)).toEqual(
            parameters.map((_, index) => `sFilter${index}`)
          );
          expect(filtered).toBe(parameters.length === entries.length);

          const url = new URLSearchParams(parameters);
          expect(url.has('sFilter')).toBe(false);
          const read = iFinderReads(url);
          expect(read).toHaveLength(parameters.length);
          const sent = entries.filter(entry => entry.shape === 'values');
          for (const parameter of read) {
            const entry = sent.find(
              candidate =>
                candidate.field === parameter.field &&
                JSON.stringify(candidate.filter.values) === JSON.stringify(parameter.values)
            );
            expect(entry).toBeDefined();
            expect(parameter.exclude).toBe(entry.filter.exclude === true);
          }
        },
        PROPERTY_SEED + 7
      );
    }
  });
});

describe('getFacetEntries against a socket', () => {
  let server;
  let baseUrl;
  /** What the next request is answered with: `[status, body, headers?]`. */
  let reply;
  /** While set, the socket waits for this promise before it answers. */
  let held;
  const urls = [];

  beforeAll(async () => {
    server = http.createServer(async (req, res) => {
      urls.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
      const [status, body, headers = {}] = reply;
      if (held) await held;
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(text);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });

  beforeEach(() => {
    h.setPlatform({ iFinder: { baseUrl, timeout: 5000 } });
    resetTreeAvailability();
    urls.length = 0;
    held = null;
    reply = [200, facetEntriesFixture('node.json')];
  });

  const call = (overrides = {}) =>
    getFacetEntries({
      user: ADA,
      config: { baseUrl: `${baseUrl}/`, timeout: 5000, searchProfileApplication: 'ifinder' },
      profileId: 'contracts',
      facet: FOLDER_FACET,
      treeFacets: [FOLDER_FACET],
      node: ['Wiki', 'PSO'],
      query: '*',
      language: 'de',
      filters: [],
      ...overrides
    });

  test('Given the node fixture and filters, then one GET carries sPath joined by U+001F, the Base64 profile id and every filter as sFilter<N>, and no sFilter, start, limit or sSimDocId', async () => {
    const level = await call({
      filters: resolved([
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'creators.keyword', values: ['--Entwurf', 'A|B'], exclude: true }
      ])
    });
    expect(level.items.map(child => child.value)).toEqual([
      'Verträge',
      'Prüfberichte [alt]',
      'Q&A | *neu*?',
      '--Entwurf'
    ]);
    expect(level.filtered).toBe(true);
    expect(urls).toHaveLength(1);
    expect(urls[0].method).toBe('GET');
    expect(urls[0].authorization).toMatch(/^Bearer /);
    expect(urls[0].url).toBe(
      '/internal-api/v2/search?action=getfacetentries&searchprofile.applications=ifinder' +
        '&profileId=Y29udHJhY3Rz&sName=navigationTree&hierarchicalFacets=navigationTree' +
        '&sPath=Wiki%1FPSO&sSearchTerm=*&appLanguage=de' +
        '&sFilter0=%2B%2Bapplication.keyword%7C%5BPDF%5D' +
        '&sFilter1=--creators.keyword%7C%5B--Entwurf%5D%1F%5BA%7CB%5D'
    );
    const sent = new URL(urls[0].url, baseUrl).searchParams;
    for (const name of ['sFilter', 'start', 'limit', 'sSimDocId'])
      expect(sent.has(name)).toBe(false);
    expect(sent.get('action')).toBe(FACET_ENTRIES_ACTION);
  });

  test(`Given a request target of ${MAX_REQUEST_TARGET_BYTES} bytes, then it is sent; one byte more is refused with too_big at /node before iFinder is asked`, async () => {
    const targetOf = node => {
      const url = new URL(
        `${baseUrl}/internal-api/v2/search?${facetEntriesParameters({
          application: 'ifinder',
          profileId: 'contracts',
          facet: FOLDER_FACET,
          treeFacets: [FOLDER_FACET],
          node,
          query: '*',
          language: 'de',
          filters: []
        })}`
      );
      return Buffer.byteLength(`${url.pathname}${url.search}`);
    };
    // Levels of ASCII letters: one byte each; U+001F between levels is %1F.
    const nodeOf = bytes => {
      const room = bytes - targetOf([]);
      const levels = [];
      let left = room;
      while (left > 0) {
        const separator = levels.length === 0 ? 0 : 3;
        const length = Math.min(500, left - separator);
        levels.push('a'.repeat(length));
        left -= length + separator;
      }
      return levels;
    };
    const fits = nodeOf(MAX_REQUEST_TARGET_BYTES);
    expect(targetOf(fits)).toBe(MAX_REQUEST_TARGET_BYTES);
    reply = [200, facetEntriesFixture('empty.json')];
    await call({ node: fits });
    expect(urls).toHaveLength(1);

    const tooLarge = [...fits.slice(0, -1), `${fits.at(-1)}a`];
    expect(targetOf(tooLarge)).toBe(MAX_REQUEST_TARGET_BYTES + 1);
    const error = await call({ node: tooLarge }).then(
      () => new Error('The call succeeded'),
      failure => failure
    );
    expect(error).toBeInstanceOf(ServiceError);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details.issues).toEqual([
      { path: ['node'], code: 'too_big', message: expect.any(String) }
    ]);
    expect(urls).toHaveLength(1);
    expect(outcomeOf(error)).toBe('invalid_request');
  });

  test('Given a date filter, then filtered is false', async () => {
    const level = await call({
      filters: resolved([{ facet: 'modificationDate', range: { to: '2025-12-31' } }])
    });
    expect(level.filtered).toBe(false);
    expect(new URL(urls[0].url, baseUrl).search).not.toContain('sFilter');
  });

  /** The ServiceError or IFinderError a call rejects with. */
  async function failureOf(status, body, headers) {
    reply = [status, body, headers];
    return call().then(
      () => {
        throw new Error('The call succeeded');
      },
      error => error
    );
  }

  // Only evidence about the installation hides the folder view: JSON the parser does not know,
  // and iFinder not knowing the action.
  test.each([
    ['an unreadable shape', 200, { results: 'x' }, 'unreadable', 'unreadable'],
    [
      'a facet block without the known keys',
      200,
      { results: [{ facetname: FOLDER_FACET }] },
      'unreadable',
      'unreadable'
    ],
    [
      '400 Invalid action',
      400,
      { message: 'Invalid action [getfacetentries]!' },
      'unsupported',
      'upstream_error'
    ]
  ])(
    'Given %s, then 502 IFINDER_FACET_UNAVAILABLE with the reason, the outcome, and the folder view hidden for the installation',
    async (_, status, body, reason, outcome) => {
      const error = await failureOf(status, body);
      expect(error).toBeInstanceOf(ServiceError);
      expect(error.code).toBe('IFINDER_FACET_UNAVAILABLE');
      expect(error.status).toBe(502);
      expect(error.details).toEqual({ reason });
      expect(error.message).toBe('The folder view of iFinder is not available.');
      expect(outcomeOf(error)).toBe(outcome);
      expect(isTreeAvailable(baseUrl)).toBe(false);
    }
  );

  // A refusal of this user, a 404 any proxy in front of iFinder can answer, and a profile that
  // does not list the facet as hierarchical say nothing about the installation.
  test.each([
    ['403', 403, { message: 'not allowed' }, 'forbidden', 'forbidden'],
    ['404', 404, { message: 'no' }, 'unsupported', 'upstream_error'],
    [
      'a facet block with hierarchical: false',
      200,
      {
        results: [
          {
            facetname: FOLDER_FACET,
            datepicker: false,
            expanded: false,
            hasMore: false,
            hasMonolingual: false,
            hierarchical: false,
            termSort: '',
            facets: [{ term: 'Wiki', count: '3' }]
          }
        ]
      },
      'unreadable',
      'unreadable'
    ]
  ])(
    'Given %s, then 502 IFINDER_FACET_UNAVAILABLE with the reason and the outcome, for this request only: the folder view stays available',
    async (_, status, body, reason, outcome) => {
      const error = await failureOf(status, body);
      expect(error).toBeInstanceOf(ServiceError);
      expect([error.code, error.status]).toEqual(['IFINDER_FACET_UNAVAILABLE', 502]);
      expect(error.details).toEqual({ reason });
      expect(outcomeOf(error)).toBe(outcome);
      expect(isTreeAvailable(baseUrl)).toBe(true);
    }
  );

  test.each([
    ['a body that is no JSON', 200, '<html>', { 'content-type': 'text/html' }],
    ['a JSON content-type with a body that does not parse', 200, '<html>', {}],
    [
      'an HTML error page with status 200 and no content-type',
      200,
      '<html>',
      { 'content-type': '' }
    ],
    ['a redirect', 302, '', { location: '/login?next=getfacetentries' }]
  ])(
    'Given %s, then 502 UPSTREAM_ERROR reason upstream for this request only, and the folder view stays available',
    async (_, status, body, headers) => {
      const error = await failureOf(status, body, headers);
      expect(error).toBeInstanceOf(ServiceError);
      expect([error.status, error.code, error.details]).toEqual([
        502,
        'UPSTREAM_ERROR',
        { reason: 'upstream' }
      ]);
      expect(toServiceError(error, { queryPointer: '/q' })).toBe(error);
      expect(outcomeOf(error)).toBe('upstream_error');
      expect(isTreeAvailable(baseUrl)).toBe(true);
    }
  );

  test('Given iFinder redirects the folder call, then the redirect is not followed: the user token reaches no other address', async () => {
    await failureOf(302, '', { location: '/elsewhere' });
    expect(urls.map(({ url }) => new URL(url, baseUrl).pathname)).toEqual([
      '/internal-api/v2/search'
    ]);
  });

  test('Given the configuration is reloaded while the folder call is in flight, then its unreadable answer records nothing', async () => {
    let release;
    held = new Promise(resolve => {
      release = resolve;
    });
    reply = [200, { results: 'x' }];
    const pending = call().catch(error => error);
    for (let n = 0; n < 200 && urls.length === 0; n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    iFinderSearchProfiles.reset();
    release();
    const error = await pending;
    expect(error.details).toEqual({ reason: 'unreadable' });
    expect(isTreeAvailable(baseUrl)).toBe(true);
  });

  // iFinder answers a query it cannot read with 200 and an empty level (`SearchHandler.java:142-157`):
  // a 400 that is no unknown action is no query syntax error.
  test('Given another 400, then 502 UPSTREAM_ERROR reason upstream, already a ServiceError, so the route never reads it as QUERY_SYNTAX; the folder view stays available', async () => {
    const error = await failureOf(400, { message: 'Query could not be parsed: secret' });
    expect(error).toBeInstanceOf(ServiceError);
    expect([error.status, error.code, error.details]).toEqual([
      502,
      'UPSTREAM_ERROR',
      { reason: 'upstream' }
    ]);
    expect(toServiceError(error, { queryPointer: '/q' })).toBe(error);
    expect(outcomeOf(error)).toBe('upstream_error');
    expect(isTreeAvailable(baseUrl)).toBe(true);
  });

  test.each([
    ['an older Spring error body without message', 400, { status: 400, error: 'Bad Request' }],
    ['a body that is no JSON', 400, 'Invalid action [getfacetentries]!'],
    ['a message that only contains the words', 400, { message: 'x Invalid action [y]!' }]
  ])(
    'Given a 400 with %s, then it is no unknown action: 502 UPSTREAM_ERROR and nothing recorded',
    async (_, status, body) => {
      const error = await failureOf(status, body);
      expect([error.code, error.details]).toEqual(['UPSTREAM_ERROR', { reason: 'upstream' }]);
      expect(isTreeAvailable(baseUrl)).toBe(true);
    }
  );

  test.each([
    ['429', 429, { message: 'busy' }, 429, 'RATE_LIMITED'],
    ['500', 500, { message: 'Unexpected error occurred' }, 502, 'UPSTREAM_ERROR'],
    ['503', 503, { message: 'down' }, 503, 'SERVICE_UNAVAILABLE']
  ])(
    'Given %s, then the failure goes to the one mapping (toServiceError) and the folder view stays available',
    async (_, status, body, answered, code) => {
      const error = await failureOf(status, body);
      expect(error).toBeInstanceOf(IFinderError);
      const mapped = toServiceError(error, { queryPointer: '/q' });
      expect([mapped.status, mapped.code]).toEqual([answered, code]);
      expect(isTreeAvailable(baseUrl)).toBe(true);
    }
  );

  test('Given an answer that was read after a failure, then the folder view is available again', async () => {
    await failureOf(200, { results: 'x' });
    expect(isTreeAvailable(baseUrl)).toBe(false);
    reply = [200, facetEntriesFixture('root.json')];
    await call({ node: [] });
    expect(isTreeAvailable(baseUrl)).toBe(true);
  });
});

describe('isTreeAvailable', () => {
  const START = Date.UTC(2026, 11, 4, 9, 0, 0);

  beforeEach(() => {
    resetTreeAvailability();
    // Only the clock: no timer runs here.
    jest.useFakeTimers({ now: START, doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  });
  afterEach(() => jest.useRealTimers());

  test('Given no call yet, then the folder view is available', () => {
    expect(isTreeAvailable('https://ifinder.example.com')).toBe(true);
  });

  test('Given an unavailable answer, then the folder view is hidden for 10 minutes, and only for that installation', () => {
    recordTreeOutcome('https://ifinder.example.com/', false);
    expect(isTreeAvailable('https://ifinder.example.com')).toBe(false);
    expect(isTreeAvailable('https://other.example.com')).toBe(true);
    jest.advanceTimersByTime(TREE_UNAVAILABLE_MS - 1);
    expect(isTreeAvailable('https://ifinder.example.com')).toBe(false);
    jest.advanceTimersByTime(1);
    expect(isTreeAvailable('https://ifinder.example.com')).toBe(true);
  });

  test('Given a configuration reload, then the record is dropped', () => {
    recordTreeOutcome('https://ifinder.example.com', false);
    iFinderSearchProfiles.reset();
    expect(isTreeAvailable('https://ifinder.example.com')).toBe(true);
  });

  test(`Given more than ${MAX_TRACKED_INSTALLATIONS} installations, then the oldest record goes`, () => {
    for (let index = 0; index <= MAX_TRACKED_INSTALLATIONS; index++) {
      recordTreeOutcome(`https://ifinder-${index}.example.com`, false);
    }
    expect(isTreeAvailable('https://ifinder-0.example.com')).toBe(true);
    expect(isTreeAvailable(`https://ifinder-${MAX_TRACKED_INSTALLATIONS}.example.com`)).toBe(false);
  });
});

describe('the golden stand-in answers getfacetentries from the folder corpus', () => {
  let standIn;
  beforeAll(async () => {
    standIn = await startIFinderStandIn({
      resultSet: folderCorpus(),
      publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
    });
  });
  afterAll(() => standIn.close());

  /** The stand-in's answer to a `getfacetentries` call as Ada. */
  async function standInAnswer(parameters) {
    h.setPlatform({ iFinder: { baseUrl: standIn.baseUrl, timeout: 5000 } });
    const { default: iFinderTokenProvider } =
      await import('../services/integrations/iFinderTokenProvider.js');
    const response = await fetch(
      `${standIn.baseUrl}/internal-api/v2/search?${facetEntriesParameters(parameters)}`,
      { headers: { Authorization: await iFinderTokenProvider.getAuthorizationHeader(ADA) } }
    );
    return response.json();
  }
  const base = {
    application: 'ifinder',
    profileId: 'contracts',
    facet: FOLDER_FACET,
    treeFacets: [FOLDER_FACET],
    query: '*',
    language: 'de',
    filters: []
  };

  test.each([
    ['root.json', { node: [] }],
    ['node.json', { node: ['Wiki', 'PSO'] }],
    [
      'filtered.json',
      { node: ['Wiki', 'PSO'], filters: [['sFilter0', '++application.keyword|[PDF]']] }
    ],
    ['empty.json', { node: ['Exchange'] }]
  ])(
    'Given the request of %s, then the stand-in answers that fixture exactly',
    async (name, request) => {
      expect(await standInAnswer({ ...base, ...request })).toEqual(facetEntriesFixture(name));
    }
  );

  // `ParameterHelper.getStringParameter` (`:123-128`): blank is no folder, the rest is trimmed;
  // `RequestBuilder.java:1003-1005`: `__ROOT__` is the top level.
  test('Given a facet the profile does not list as hierarchical, then the stand-in answers as iFinder does: hierarchical false, its values whole', async () => {
    const answer = await standInAnswer({ ...base, facet: 'application.keyword', node: [] });
    expect(answer.results[0]).toMatchObject({
      facetname: 'application.keyword',
      hierarchical: false,
      facets: expect.arrayContaining([{ term: 'PDF', count: expect.any(String) }])
    });
  });

  test('Given a query the stand-in cannot parse, then it answers as iFinder does: 200 with the date blocks only, never 400', async () => {
    expect(await standInAnswer({ ...base, node: [], query: 'Vertrag (2024' })).toEqual({
      results: [facetEntriesFixture('root.json').results.find(block => block.datepicker)],
      systemData: { version: '6.9.0' }
    });
  });

  test.each([
    ['blanks around the path', { node: [' Wiki', 'PSO\t'] }, 'node.json'],
    ['a path of Java whitespace only', { node: ['\u3000 '] }, 'root.json'],
    ['the path __ROOT__', { node: ['__ROOT__'] }, 'root.json']
  ])('Given %s in sPath, then the stand-in reads it as iFinder does', async (_, request, name) => {
    expect(await standInAnswer({ ...base, ...request })).toEqual(facetEntriesFixture(name));
  });
});
