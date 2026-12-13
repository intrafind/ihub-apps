// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The filter compiler of the iFinder project browser (slice S3a, plan 4.7,
 * security control C15): structured filters become iFinder filter queries in
 * which every value is exactly one literal phrase, or they are refused with
 * `VALIDATION_FAILED`, a pointer, and a message that does not repeat the value.
 *
 * "What iFinder reads" is checked with `helpers/ifinderQueryReader.js`, a
 * reader written from the IntraFind query grammar, not from the compiler.
 * The property tests use a seeded generator; a failure prints the seed, the
 * run, the input and the command that replays it (`IFINDER_FILTER_SEED`).
 */
import { jest } from '@jest/globals';
import {
  compileSearchFilters,
  checkSearchFilters,
  resolveSearchFilters,
  compileSort,
  isCompilableField,
  quotePhrase,
  FOLDER_LEVEL_SEPARATOR
} from '../services/integrations/ifinder/filterCompiler.js';
import { ServiceError } from '../utils/ServiceError.js';
import { toErrorResponse } from '../utils/errorResponse.js';
import { ifinderFiltersSchema } from '../validators/ifinderBrowserSchema.js';
import {
  readFilter,
  seededRandom,
  hostileValue,
  discardEscapes,
  property,
  PROPERTY_SEED
} from './helpers/ifinderQueryReader.js';

jest.setTimeout(30_000);

/** The facets of the profile `contracts` (S6a fixture `profile-config.json`, kinds only). */
const FACETS = [
  { id: 'sourceName.keyword', kind: 'terms' },
  { id: 'application.keyword', kind: 'terms' },
  { id: 'creators.keyword', kind: 'terms' },
  { id: 'navigationTree', kind: 'tree' },
  { id: 'modificationDate', kind: 'date' }
];

const compile = filters => compileSearchFilters(filters, { facets: FACETS });

/** The refusal of a compile, as the error middleware would answer it. */
function refusalOf(filters, facets = FACETS) {
  try {
    compileSearchFilters(filters, { facets });
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    return toErrorResponse(error).body;
  }
  throw new Error('The filters were compiled, not refused');
}

const SEED = PROPERTY_SEED;

/**
 * A marker put into every refused value, so that "the answer does not repeat
 * the value" is one search for the marker, whatever the value looks like.
 */
const CANARY = 'QZXCANARYQZX';

describe('Given a value with query syntax, when it is compiled, then it is one literal phrase', () => {
  // Every row: the value must come back from iFinder's reader as itself, in
  // one phrase, on the profile's field.
  const VALUES = [
    ['a double quote', 'Say "hi"'],
    ['a quote that closes the phrase and widens the query', 'a" OR *:* OR "b'],
    ['a backslash', 'C:\\Temp\\new'],
    ['a trailing backslash', 'ends with \\'],
    ['a backslash before a quote', 'x\\" OR "y'],
    ['a unicode escape written out', 'A\\u0022B'],
    ['a colon (field syntax)', 'title:secret'],
    ['parentheses', 'Vertrag (2024'],
    ['a closing parenthesis', 'a) OR (b'],
    ['a wildcard', 'Rahmen*'],
    ['a match-all', '*:*'],
    ['a question mark', 'Vertr?g'],
    ['OR', 'OR'],
    ['AND', 'a AND b'],
    ['NOT', 'NOT secret'],
    ['the German operator words', 'UND ODER NICHT'],
    ['|| and &&', 'a || b && c'],
    ['a leading minus', '-secret'],
    ['a leading plus', '+required'],
    ['a fuzzy tilde', 'roam~2'],
    ['a boost', 'term^10'],
    ['a range', '[* TO *]'],
    ['an exclusive range', '{a TO z}'],
    ['a regular expression', '/.*/'],
    ['IntraFind NEAR', 'NEAR/3(a b)'],
    ['IntraFind thesaurus', 'THES/&term'],
    ['a serialized structured filter', '#structured-filter:v1#{"type":"match_all"}'],
    ['an exclamation mark', '!important'],
    ['non-ASCII', 'Müller, Jörg – Verträge 山田 😀'],
    ['the longest allowed value', 'ä'.repeat(500)]
  ];

  test.each(VALUES)('%s', (_label, value) => {
    const [compiled] = compile([{ facet: 'creators.keyword', values: [value] }]);
    expect(readFilter(compiled)).toEqual({
      connective: null,
      clauses: [{ negated: false, field: 'creators.keyword', phrase: value }]
    });
  });

  test('quoting escapes exactly the backslash and the double quote', () => {
    expect(quotePhrase('a"b\\c:(*)')).toBe('"a\\"b\\\\c:(*)"');
    expect(discardEscapes(quotePhrase('a"b\\c:(*)').slice(1, -1))).toBe('a"b\\c:(*)');
  });
});

describe('Given a value iFinder cannot carry as a literal, when it is compiled, then it is refused with a pointer and without the value', () => {
  // Each value carries the canary, so the answer can be searched for it.
  const REFUSED = [
    ['U+001F, the folder separator', `SharePoint\u001F${CANARY}`],
    ['a NUL', `a\u0000${CANARY}`],
    ['a line feed', `line\n${CANARY}`],
    ['DEL', `a\u007F${CANARY}`],
    ['a C1 control', `a\u0085${CANARY}`],
    ['a zero-width space', `a\u200B${CANARY}`],
    ['a right-to-left override', `\u202E${CANARY}.exe`],
    ['a byte order mark', `\uFEFF${CANARY}`],
    ['a lone high surrogate', `a\uD800${CANARY}`],
    ['a lone low surrogate', `a\uDC00${CANARY}`],
    ['a value over 500 characters', CANARY + 'x'.repeat(501)]
  ];

  test.each(REFUSED)('%s', (_label, value) => {
    const filters = [
      { facet: 'application.keyword', values: ['PDF'] },
      { facet: 'creators.keyword', values: ['Doe, Jane', value] }
    ];
    const answer = refusalOf(filters);
    expect(answer.status).toBe(400);
    expect(answer.code).toBe('VALIDATION_FAILED');
    expect(answer.errors).toHaveLength(1);
    expect(answer.errors[0].pointer).toBe('/filters/1/values/1');
    expect(JSON.stringify(answer)).not.toContain(CANARY);
  });

  test('an empty value is refused with a pointer', () => {
    const answer = refusalOf([{ facet: 'creators.keyword', values: ['Doe, Jane', ''] }]);
    expect(answer.errors).toEqual([expect.objectContaining({ pointer: '/filters/0/values/1' })]);
  });

  // Security review H2: characters a reader cannot see that are neither
  // control nor format characters.
  test.each([
    ['the combining grapheme joiner U+034F', '\u034F'],
    ['the Hangul choseong filler U+115F', '\u115F'],
    ['the Hangul jungseong filler U+1160', '\u1160'],
    ['the Hangul filler U+3164', '\u3164'],
    ['the half-width Hangul filler U+FFA0', '\uFFA0'],
    ['the emoji variation selector U+FE0F', '\uFE0F'],
    ['the Braille blank U+2800', '\u2800'],
    ['a lone high surrogate at the end', '\uD83D'],
    ['a lone low surrogate at the start', '\uDE00']
  ])('%s is refused as UNSUPPORTED_CHARACTERS in a value and a folder level', (_label, char) => {
    const value = char === '\uDE00' ? `${char}${CANARY}` : `${CANARY}${char}`;
    const issues = checkSearchFilters(
      [
        { facet: 'creators.keyword', values: [value] },
        { facet: 'navigationTree', node: ['Ablage', value] }
      ],
      { facets: FACETS }
    );
    expect(issues.map(issue => [issue.path.join('/'), issue.code])).toEqual([
      ['filters/0/values/0', 'UNSUPPORTED_CHARACTERS'],
      ['filters/1/node/1', 'UNSUPPORTED_CHARACTERS']
    ]);
    expect(JSON.stringify(issues)).not.toContain(CANARY);
  });

  test('a control character is reported as UNSUPPORTED_CHARACTERS, also in a folder level', () => {
    expect(
      checkSearchFilters([{ facet: 'navigationTree', node: ['A', 'B\u001FC'] }], { facets: FACETS })
    ).toEqual([
      {
        path: ['filters', 0, 'node', 1],
        code: 'UNSUPPORTED_CHARACTERS',
        message: 'A folder level may not hold characters that cannot be searched for'
      }
    ]);
  });

  test('a value with a control character names the characters, not the control character', () => {
    expect(
      checkSearchFilters([{ facet: 'creators.keyword', values: ['a\u0007b'] }], {
        facets: FACETS
      })[0].message
    ).toBe('A filter value may not hold characters that cannot be searched for');
  });

  test('every issue is reported at once', () => {
    const issues = checkSearchFilters(
      [
        { facet: 'unknown.keyword', values: ['a'] },
        { facet: 'navigationTree', values: ['b'] },
        { facet: 'creators.keyword', node: ['c'] }
      ],
      { facets: FACETS }
    );
    expect(issues.map(issue => [issue.path.join('/'), issue.code])).toEqual([
      ['filters/0/facet', 'UNKNOWN_FACET'],
      ['filters/1/values', 'FACET_KIND_MISMATCH'],
      ['filters/2/node', 'FACET_NOT_TREE']
    ]);
  });

  test('schema issues and profile issues of different filters are reported together', () => {
    const issues = checkSearchFilters(
      [
        { facet: 'unknown.keyword', values: ['a'] },
        { facet: 'creators.keyword', values: ['b\u0007'] },
        { facet: 'navigationTree', values: ['c'] },
        { facet: 'modificationDate', range: { from: '2025-02-30' } }
      ],
      { facets: FACETS }
    );
    expect(issues.map(issue => [issue.path.join('/'), issue.code])).toEqual([
      ['filters/0/facet', 'UNKNOWN_FACET'],
      ['filters/1/values/0', 'UNSUPPORTED_CHARACTERS'],
      ['filters/2/values', 'FACET_KIND_MISMATCH'],
      ['filters/3/range/from', 'custom']
    ]);
  });

  test('a list over 8 KiB is reported next to the issues of its entries', () => {
    const big = Array.from({ length: 10 }, () => ({
      facet: 'creators.keyword',
      values: Array.from({ length: 2 }, () => 'x'.repeat(450))
    }));
    const issues = checkSearchFilters([...big, { facet: 'unknown.keyword', values: ['a'] }], {
      facets: FACETS
    });
    expect(issues.map(issue => [issue.path.join('/'), issue.code])).toEqual([
      ['filters/10/facet', 'UNKNOWN_FACET'],
      ['filters', 'too_big']
    ]);
  });

  test('a list of more than 20 filters is refused at the list, without reading its entries', () => {
    let reads = 0;
    const entry = {
      facet: 'creators.keyword',
      get values() {
        reads += 1;
        return ['a'];
      }
    };
    const issues = checkSearchFilters(
      Array.from({ length: 21 }, () => entry),
      {
        facets: FACETS
      }
    );
    expect(issues.map(issue => [issue.path.join('/'), issue.code])).toEqual([
      ['filters', 'too_big']
    ]);
    expect(reads).toBe(0);
  });

  test("a refusal of the schema carries Zod's issue code, as on every other route", () => {
    const issues = checkSearchFilters(
      [
        { facet: 'creators.keyword', values: ['x'.repeat(501)] },
        { facet: 'creators.keyword', values: ['a'], [CANARY]: true },
        { facet: 'creators.keyword', values: 'a' },
        'not a filter'
      ],
      { facets: FACETS }
    );
    expect(issues.map(issue => [issue.path.join('/'), issue.code])).toEqual([
      ['filters/0/values/0', 'too_big'],
      ['filters/1', 'unrecognized_keys'],
      ['filters/2', 'invalid_union'],
      ['filters/3', 'invalid_union']
    ]);
    expect(issues.map(issue => issue.code)).not.toContain('INVALID_FILTER');
    expect(JSON.stringify(issues)).not.toContain(CANARY);
  });
});

describe('Given filters whose members change between two reads, when they are compiled, then the compiled query is built from what was checked (security review H1)', () => {
  test('a value read a second time is never compiled', () => {
    let reads = 0;
    const filter = {
      facet: 'creators.keyword',
      get values() {
        reads += 1;
        return reads === 1 ? ['checked'] : [`changed\u0000${CANARY}`];
      }
    };
    expect(compile([filter])).toEqual(['(creators.keyword:"checked")']);
    expect(reads).toBe(1);
  });

  test('resolveSearchFilters hands out the parsed filter and the profile field, not the request object', () => {
    const request = { facet: 'navigationTree', node: ['SharePoint', 'Einkauf'] };
    const { issues, resolved } = resolveSearchFilters([request], { facets: FACETS });
    expect(issues).toEqual([]);
    expect(resolved).toEqual([
      { index: 0, field: 'navigationTree', kind: 'tree', shape: 'node', filter: request }
    ]);
    expect(resolved[0].filter).not.toBe(request);
  });

  test('resolveSearchFilters resolves nothing when one filter is refused', () => {
    const { issues, resolved } = resolveSearchFilters(
      [
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'unknown.keyword', values: ['a'] }
      ],
      { facets: FACETS }
    );
    expect(issues).toHaveLength(1);
    expect(resolved).toEqual([]);
  });
});

describe('Given the four stored shapes, when they are compiled, then each matches its golden', () => {
  test.each([
    [
      'terms, one value',
      { facet: 'application.keyword', values: ['PDF'] },
      '(application.keyword:"PDF")'
    ],
    [
      'terms, several values (OR within the facet)',
      { facet: 'application.keyword', values: ['PDF', 'Word', 'Excel'] },
      '(application.keyword:"PDF" OR application.keyword:"Word" OR application.keyword:"Excel")'
    ],
    [
      'terms, excluded (none of the values)',
      { facet: 'creators.keyword', values: ['Doe, Jane', 'Doe, John'], exclude: true },
      '(-creators.keyword:"Doe, Jane" AND -creators.keyword:"Doe, John")'
    ],
    [
      'terms, one excluded value',
      { facet: 'application.keyword', values: ['Image'], exclude: true },
      '(-application.keyword:"Image")'
    ],
    [
      'terms, exclude: false is a plain value filter',
      { facet: 'application.keyword', values: ['PDF'], exclude: false },
      '(application.keyword:"PDF")'
    ],
    [
      'folder node: levels joined by U+001F in one phrase',
      { facet: 'navigationTree', node: ['SharePoint', 'Einkauf', 'Verträge'] },
      '(navigationTree:"SharePoint\u001FEinkauf\u001FVerträge")'
    ],
    [
      'folder node, excluded (nothing in the folder or below it)',
      { facet: 'navigationTree', node: ['SharePoint', 'Einkauf'], exclude: true },
      '(-navigationTree:"SharePoint\u001FEinkauf")'
    ],
    [
      'folder node, exclude: false is a plain folder filter',
      { facet: 'navigationTree', node: ['SharePoint'], exclude: false },
      '(navigationTree:"SharePoint")'
    ],
    [
      'folder node, excluded, with quote and backslash in a level',
      { facet: 'navigationTree', node: ['Recht "alt"', 'C:\\Ablage'], exclude: true },
      '(-navigationTree:"Recht \\"alt\\"\u001FC:\\\\Ablage")'
    ],
    [
      'folder node with quote and backslash in a level',
      { facet: 'navigationTree', node: ['Recht "alt"', 'C:\\Ablage'] },
      '(navigationTree:"Recht \\"alt\\"\u001FC:\\\\Ablage")'
    ],
    [
      'date range, both ends (inclusive days)',
      { facet: 'modificationDate', range: { from: '2025-01-01', to: '2025-12-31' } },
      '(modificationDate:[2025-01-01 TO 2025-12-31])'
    ],
    [
      'date range, open end',
      { facet: 'modificationDate', range: { from: '2025-01-01' } },
      '(modificationDate:[2025-01-01 TO *])'
    ],
    [
      'date range, open start',
      { facet: 'modificationDate', range: { to: '2025-12-31' } },
      '(modificationDate:[* TO 2025-12-31])'
    ],
    [
      'date range of one day',
      { facet: 'modificationDate', range: { from: '2024-02-29', to: '2024-02-29' } },
      '(modificationDate:[2024-02-29 TO 2024-02-29])'
    ]
  ])('%s', (_label, filter, golden) => {
    expect(compile([filter])).toEqual([golden]);
    expect(() => readFilter(golden)).not.toThrow();
  });

  test('a folder phrase reads back as the levels joined by U+001F', () => {
    const node = ['SharePoint', 'Einkauf', 'Verträge'];
    const [compiled] = compile([{ facet: 'navigationTree', node }]);
    const { clauses } = readFilter(compiled);
    expect(clauses[0].phrase.split(FOLDER_LEVEL_SEPARATOR)).toEqual(node);
  });

  test.each([
    ['a day that does not exist', { from: '2025-02-29' }],
    ['date math', { from: 'now-7d' }],
    ['a time of day', { from: '2025-01-01T00:00' }],
    ['syntax in a date', { from: '2025-01-01] OR [*' }],
    ['no end at all', {}],
    ['an end before the start', { from: '2025-12-31', to: '2025-01-01' }]
  ])('a date range with %s is refused', (_label, range) => {
    const answer = refusalOf([{ facet: 'modificationDate', range }]);
    expect(answer.code).toBe('VALIDATION_FAILED');
    expect(answer.errors[0].pointer).toMatch(/^\/filters\/0\/range/);
  });
});

describe('Given several filters, when they are compiled, then they combine with AND and values within one facet with OR', () => {
  test('one filter query per filter, in order: iFinder ANDs its filter parameters', () => {
    const compiled = compile([
      { facet: 'application.keyword', values: ['PDF', 'Word'] },
      { facet: 'navigationTree', node: ['SharePoint', 'Einkauf'] },
      { facet: 'modificationDate', range: { from: '2025-01-01' } },
      { facet: 'creators.keyword', values: ['Doe, Jane'], exclude: true }
    ]);
    expect(compiled).toEqual([
      '(application.keyword:"PDF" OR application.keyword:"Word")',
      '(navigationTree:"SharePoint\u001FEinkauf")',
      '(modificationDate:[2025-01-01 TO *])',
      '(-creators.keyword:"Doe, Jane")'
    ]);
    expect(compiled.map(filter => readFilter(filter).connective)).toEqual(['OR', null, null, null]);
  });

  test('no filters compile to no filter queries', () => {
    expect(compile(undefined)).toEqual([]);
    expect(compile(null)).toEqual([]);
    expect(compile([])).toEqual([]);
  });

  test('every compiled filter starts with "(", never with the structured-filter prefix', () => {
    const compiled = compile([{ facet: 'creators.keyword', values: ['#structured-filter:v1#{}'] }]);
    expect(compiled[0].startsWith('(')).toBe(true);
  });
});

describe('Given a field name, when filters are compiled, then it comes from the profile facet list, never from the request', () => {
  test('a facet the profile does not have is refused with UNKNOWN_FACET', () => {
    const answer = refusalOf([{ facet: 'title', values: ['x'] }]);
    expect(answer.errors).toEqual([
      expect.objectContaining({ pointer: '/filters/0/facet', code: 'UNKNOWN_FACET' })
    ]);
  });

  test.each([
    ['field syntax', 'title:secret'],
    ['a group', 'a)OR(b'],
    ['a wildcard field', '*'],
    ['whitespace', 'creators keyword'],
    ['a leading minus', '-creators.keyword']
  ])('a facet with %s is refused before the profile is asked', (_label, facet) => {
    const answer = refusalOf([{ facet, values: ['x'] }], [...FACETS, { id: facet, kind: 'terms' }]);
    expect(answer.errors[0].pointer).toBe('/filters/0/facet');
    expect(JSON.stringify(answer)).not.toContain(facet);
  });

  test.each(['AND', 'OR', 'NOT', 'UND', 'ODER', 'NICHT'])(
    'a profile facet named %s cannot be compiled and counts as absent',
    word => {
      expect(isCompilableField(word)).toBe(false);
      const answer = refusalOf([{ facet: word, values: ['x'] }], [{ id: word, kind: 'terms' }]);
      expect(answer.errors[0].code).toBe('UNKNOWN_FACET');
    }
  );

  test('a profile facet whose id carries syntax is never used', () => {
    expect(isCompilableField('a:b')).toBe(false);
    expect(isCompilableField('creators.keyword')).toBe(true);
    expect(isCompilableField('android')).toBe(true);
  });

  test('the field written is the profile facet object, not the request string', () => {
    const profileFacet = { id: 'creators.keyword', kind: 'terms' };
    const request = { facet: ['creators', 'keyword'].join('.'), values: ['x'] };
    const [compiled] = compileSearchFilters([request], { facets: [profileFacet] });
    expect(readFilter(compiled).clauses[0].field).toBe(profileFacet.id);
  });

  test.each([
    [
      'values on a folder facet',
      { facet: 'navigationTree', values: ['A'] },
      'values',
      'FACET_KIND_MISMATCH'
    ],
    [
      'values on a date facet',
      { facet: 'modificationDate', values: ['2025'] },
      'values',
      'FACET_KIND_MISMATCH'
    ],
    [
      'a range on a terms facet',
      { facet: 'application.keyword', range: { from: '2025-01-01' } },
      'range',
      'FACET_KIND_MISMATCH'
    ],
    [
      'a folder on a terms facet',
      { facet: 'application.keyword', node: ['A'] },
      'node',
      'FACET_NOT_TREE'
    ],
    [
      'a folder on a date facet',
      { facet: 'modificationDate', node: ['A'] },
      'node',
      'FACET_NOT_TREE'
    ]
  ])('%s is refused', (_label, filter, member, code) => {
    const answer = refusalOf([filter]);
    expect(answer.errors).toEqual([
      expect.objectContaining({ pointer: `/filters/0/${member}`, code })
    ]);
  });

  test('without the profile facet list no filter is compiled', () => {
    expect(() => compileSearchFilters([{ facet: 'a', values: ['x'] }], {})).toThrow(TypeError);
    expect(() => checkSearchFilters([{ facet: 'a', values: ['x'] }])).toThrow(TypeError);
  });

  test('without filters the profile facet list is not needed', () => {
    expect(compileSearchFilters(undefined)).toEqual([]);
    expect(compileSearchFilters(null, {})).toEqual([]);
    expect(compileSearchFilters([], {})).toEqual([]);
    expect(checkSearchFilters([])).toEqual([]);
  });

  // Security review L1: `_exists_:"title"` matches every document that has a
  // title; the value would be read as a field name. Meta fields are no facets.
  test.each(['_exists_', '_id', '_index', '_source', '_routing'])(
    'a profile facet named %s cannot be compiled and counts as absent',
    id => {
      expect(isCompilableField(id)).toBe(false);
      const answer = refusalOf([{ facet: id, values: ['title'] }], [{ id, kind: 'terms' }]);
      expect(answer.errors).toEqual([
        expect.objectContaining({ pointer: '/filters/0/facet', code: 'UNKNOWN_FACET' })
      ]);
    }
  );

  test('a field with an underscore inside or at the end is still a field', () => {
    expect(isCompilableField('cust_region.keyword')).toBe(true);
    expect(isCompilableField('region_')).toBe(true);
  });

  test('a path option moves the pointers (a stored ref, another body)', () => {
    expect(
      checkSearchFilters([{ facet: 'nope', values: ['a'] }], {
        facets: FACETS,
        path: ['ref', 'filters']
      })[0].path
    ).toEqual(['ref', 'filters', 0, 'facet']);
  });
});

describe(`Given seeded random hostile values (seed ${SEED}), when they are compiled, then each is one literal phrase or refused`, () => {
  test('values: compile → read back gives the values, or a refusal without the value', () => {
    const random = seededRandom(SEED);
    let compiledCount = 0;
    let refusedCount = 0;
    for (let run = 0; run < 5000; run++) {
      const count = 1 + Math.floor(random() * 4);
      const values = Array.from({ length: count }, () => hostileValue(random));
      const exclude = random() < 0.3;
      const filter = { facet: 'creators.keyword', values, ...(exclude ? { exclude } : {}) };
      const accepted = ifinderFiltersSchema.safeParse([filter]).success;
      property('values', run, filter, () => {
        if (accepted) {
          const [compiled] = compile([filter]);
          const read = readFilter(compiled);
          expect(read.clauses).toEqual(
            values.map(phrase => ({ negated: exclude, field: 'creators.keyword', phrase }))
          );
          expect(read.connective).toBe(values.length === 1 ? null : exclude ? 'AND' : 'OR');
        } else {
          // The same values with the canary in each: the answer never holds it.
          const marked = {
            ...filter,
            values: values.map(value => (value ? `${value}${CANARY}` : value))
          };
          const answer = refusalOf([marked]);
          expect(answer.code).toBe('VALIDATION_FAILED');
          expect(answer.errors.length).toBeGreaterThan(0);
          for (const error of answer.errors) expect(error.pointer).toMatch(/^\/filters\/0/);
          expect(JSON.stringify(answer)).not.toContain(CANARY);
        }
      });
      if (accepted) compiledCount += 1;
      else refusedCount += 1;
    }
    // The generator must exercise both outcomes.
    expect(compiledCount).toBeGreaterThan(300);
    expect(refusedCount).toBeGreaterThan(300);
  });

  test('folder levels: compile → read back gives the levels, or a refusal', () => {
    const random = seededRandom(SEED + 1);
    for (let run = 0; run < 2000; run++) {
      const node = Array.from({ length: 1 + Math.floor(random() * 5) }, () =>
        hostileValue(random, 6)
      );
      const exclude = random() < 0.3;
      const filter = { facet: 'navigationTree', node, ...(exclude ? { exclude } : {}) };
      property(
        'folder levels',
        run,
        filter,
        () => {
          if (ifinderFiltersSchema.safeParse([filter]).success) {
            const [compiled] = compile([filter]);
            const { clauses } = readFilter(compiled);
            expect(clauses).toHaveLength(1);
            expect(clauses[0].negated).toBe(exclude);
            expect(clauses[0].field).toBe('navigationTree');
            expect(clauses[0].phrase.split(FOLDER_LEVEL_SEPARATOR)).toEqual(node);
          } else {
            expect(refusalOf([filter]).code).toBe('VALIDATION_FAILED');
          }
        },
        // The base seed: replaying it, this stream adds its own offset again.
        SEED
      );
    }
  });

  test('a failing case prints its seed, run, input and the command that replays it', () => {
    expect(() => property('values', 17, { facet: 'x' }, () => expect(1).toBe(2), 99)).toThrow(
      /seed 99, stream values, run 17, input \{"facet":"x"\}; replay with IFINDER_FILTER_SEED=99 node scripts\/run-server-tests\.js ifinderFilterCompiler\)/
    );
  });
});

describe('Given a sort order, when it is compiled, then it is a sort parameter of the public API', () => {
  test.each([
    ['relevance', []],
    [undefined, []],
    ['-modificationDate', ['modificationDate:desc']],
    ['modificationDate', ['modificationDate:asc']]
  ])('%s', (sort, expected) => {
    expect(compileSort(sort)).toEqual(expected);
  });

  test('any other order is refused without repeating it', () => {
    let answer;
    try {
      compileSort('title:asc,secret');
    } catch (error) {
      answer = toErrorResponse(error).body;
    }
    expect(answer).toEqual(expect.objectContaining({ status: 400, code: 'VALIDATION_FAILED' }));
    expect(answer.errors[0].pointer).toBe('/sort');
    expect(JSON.stringify(answer)).not.toContain('secret');
  });
});

describe('Given the sort orders of the browser, when one is compiled, then only modificationDate is sorted on, in the direction its sign gives', () => {
  /** The answer of a refused sort order, as the error middleware writes it. */
  function sortRefusal(sort, options) {
    try {
      compileSort(sort, options);
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceError);
      return toErrorResponse(error).body;
    }
    throw new Error('The sort order was compiled, not refused');
  }

  test('relevance and no order send no sort parameter: iFinder sorts by relevance itself', () => {
    expect(compileSort('relevance')).toEqual([]);
    expect(compileSort(undefined)).toEqual([]);
    expect(compileSort(null)).toEqual([]);
  });

  test('a leading minus sorts newest first, no sign oldest first, on the same field', () => {
    const [descending] = compileSort('-modificationDate');
    const [ascending] = compileSort('modificationDate');
    expect(descending.split(':')).toEqual(['modificationDate', 'desc']);
    expect(ascending.split(':')).toEqual(['modificationDate', 'asc']);
  });

  test.each([
    ['a field the browser does not sort on', `title${CANARY}`],
    ['the same field with a minus', `-title${CANARY}`],
    ['a sort parameter written out', `modificationDate:desc${CANARY}`],
    ['a plus sign', `+modificationDate${CANARY}`],
    ['two minus signs', `--modificationDate${CANARY}`],
    ['another case', `MODIFICATIONDATE${CANARY}`],
    ['a leading space', ` modificationDate${CANARY}`],
    ['a second sort', `modificationDate,title${CANARY}`],
    ['the empty string', ''],
    ['a list', [`modificationDate${CANARY}`]],
    ['a number', 1],
    ['an object', { field: `modificationDate${CANARY}` }]
  ])('%s is refused with INVALID_SORT at /sort, without repeating it', (_label, sort) => {
    const answer = sortRefusal(sort);
    expect(answer.status).toBe(400);
    expect(answer.code).toBe('VALIDATION_FAILED');
    expect(answer.errors).toEqual([
      { pointer: '/sort', code: 'INVALID_SORT', message: 'Not a sort order of the browser.' }
    ]);
    expect(JSON.stringify(answer)).not.toContain(CANARY);
  });

  test('a path option moves the pointer (a stored ref)', () => {
    expect(sortRefusal('title', { path: ['ref', 'sort'] }).errors[0].pointer).toBe('/ref/sort');
  });
});

describe('Given naive string building, when the reader reads it, then it is no literal filter (the reader has teeth)', () => {
  test.each([
    ['a quote that breaks out', '(creators.keyword:"a" OR *:* OR "b")'],
    ['an unescaped backslash before the closing quote', '(creators.keyword:"a\\")'],
    ['a wildcard term', '(creators.keyword:Rahmen*)'],
    ['an unquoted value', '(creators.keyword:Doe)'],
    ['mixed AND and OR', '(f:"a" OR f:"b" AND f:"c")'],
    ['a nested group', '((f:"a"))'],
    ['text after the group', '(f:"a") OR *:*'],
    ['NEAR', '(f:NEAR/3(a b))'],
    ['a truncated unicode escape', '(f:"\\u00")']
  ])('%s', (_label, query) => {
    expect(() => readFilter(query)).toThrow();
  });
});
