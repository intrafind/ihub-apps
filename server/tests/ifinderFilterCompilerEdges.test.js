// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent tests of the S3a filter compiler (plan 4.7, security control
 * C15), written by the slice tester next to the builder's
 * `ifinderFilterCompiler.test.js`. They close the edges that file leaves
 * open:
 *
 * - iFinder's escape decoder, ported line for line from
 *   `QueryParserController.superDiscardEscapeChar`
 *   (`core/nlp/lucene-search/os/.../queryparser/QueryParserController.java:2816`
 *   in the iFinder repository), so that `\uXXXX` in a value is checked
 *   against the Java code and not only against the test reader;
 * - the test reader (`helpers/ifinderQueryReader.js`) refuses what the
 *   IntraFind grammar (`IntraFindQueryParser.jj:140-218`) would read as more
 *   than one literal phrase, and accepts what the grammar accepts;
 * - operator words in any case or followed by punctuation, field names
 *   (look-alikes, empty, with `:`, grammar keywords without their `/`),
 *   date ranges (leap days, year boundary, open ends, time-zone strings);
 * - seeded property tests that print the seed, the run and the input when
 *   they fail. Set `IFINDER_FILTER_SEED` to replay another seed.
 */
import { jest } from '@jest/globals';
import {
  compileSearchFilters,
  checkSearchFilters,
  isCompilableField,
  quotePhrase,
  FOLDER_LEVEL_SEPARATOR
} from '../services/integrations/ifinder/filterCompiler.js';
import { toErrorResponse } from '../utils/errorResponse.js';
import { ifinderFiltersSchema } from '../validators/ifinderBrowserSchema.js';
import {
  readFilter,
  tokenize,
  discardEscapes,
  seededRandom,
  hostileValue,
  property
} from './helpers/ifinderQueryReader.js';

jest.setTimeout(30_000);

const FACETS = [
  { id: 'creators.keyword', kind: 'terms' },
  { id: 'application.keyword', kind: 'terms' },
  { id: 'navigationTree', kind: 'tree' },
  { id: 'modificationDate', kind: 'date' }
];

const SEED = Number(process.env.IFINDER_FILTER_SEED ?? 20261203);

/**
 * `QueryParserController.superDiscardEscapeChar` (iFinder,
 * `QueryParserController.java:2816-2867`), ported statement for statement:
 * one pass from left to right, `\u` reads the next four characters as hex,
 * any other escaped character stands for itself.
 */
function javaSuperDiscardEscapeChar(input) {
  const hexToInt = char => {
    if (char >= '0' && char <= '9') return char.charCodeAt(0) - 48;
    if (char >= 'a' && char <= 'f') return char.charCodeAt(0) - 97 + 10;
    if (char >= 'A' && char <= 'F') return char.charCodeAt(0) - 65 + 10;
    throw new Error(`Non-hex character in Unicode escape sequence: ${char}`);
  };
  const output = [];
  let lastCharWasEscapeChar = false;
  let codePointMultiplier = 0;
  let codePoint = 0;
  for (let i = 0; i < input.length; i++) {
    const curChar = input[i];
    if (codePointMultiplier > 0) {
      codePoint += hexToInt(curChar) * codePointMultiplier;
      codePointMultiplier >>>= 4;
      if (codePointMultiplier === 0) {
        output.push(String.fromCharCode(codePoint));
        codePoint = 0;
      }
    } else if (lastCharWasEscapeChar) {
      if (curChar === 'u') codePointMultiplier = 16 * 16 * 16;
      else output.push(curChar);
      lastCharWasEscapeChar = false;
    } else if (curChar === '\\') {
      lastCharWasEscapeChar = true;
    } else {
      output.push(curChar);
    }
  }
  if (codePointMultiplier > 0) throw new Error('Truncated unicode escape sequence.');
  if (lastCharWasEscapeChar) throw new Error('Term can not end with escape character.');
  return output.join('');
}

/** The one value filter on `creators.keyword`, compiled. */
const compileValue = value =>
  compileSearchFilters([{ facet: 'creators.keyword', values: [value] }], { facets: FACETS })[0];

/** The refusal of a compile as the client would get it, or `null` when it compiled. */
function refusalOf(filters, facets = FACETS) {
  try {
    compileSearchFilters(filters, { facets });
  } catch (error) {
    return toErrorResponse(error);
  }
  return null;
}

describe("Given iFinder's escape decoder, when it decodes a compiled phrase, then the value comes back and no \\uXXXX turns into another character", () => {
  // Each value holds a backslash, `u` and four hex digits that name a
  // character with a meaning in the query syntax. If the compiler left the
  // backslash alone, iFinder would decode `\u0022` to `"`.
  const SEQUENCES = [
    ['a quote', '\\u0022'],
    ['a quote, lower-case hex', '\\u00a2'],
    ['a backslash', '\\u005C'],
    ['a backslash, lower-case hex', '\\u005c'],
    ['an opening parenthesis', '\\u0028'],
    ['a closing parenthesis', '\\u0029'],
    ['a colon', '\\u003A'],
    ['a star', '\\u002A'],
    ['the folder separator', '\\u001F'],
    ['NUL', '\\u0000'],
    ['half a surrogate pair', '\\uD800'],
    ['a letter', '\\u0041'],
    ['an escaped escape before u', '\\\\u0022'],
    ['three backslashes before u', '\\\\\\u0022'],
    ['a truncated sequence', '\\u00'],
    ['u without digits', '\\u'],
    ['non-hex digits', '\\uZZZZ'],
    ['an upper-case U (no escape in Java)', '\\U0022'],
    ['a break-out attempt', '\\u0022) OR (*:* OR \\u0022'],
    ['a sequence at the end of a value', 'Vertrag \\u0022']
  ];

  test.each(SEQUENCES)('%s', (_label, value) => {
    const compiled = compileValue(value);
    const tokens = tokenize(compiled);
    expect(tokens.map(token => token.kind)).toEqual([
      'LPAREN',
      'TERM',
      'COLON',
      'QUOTED',
      'RPAREN'
    ]);
    const phrase = tokens[3].image.slice(1, -1);
    expect(javaSuperDiscardEscapeChar(phrase)).toBe(value);
    expect(discardEscapes(phrase)).toBe(value);
  });

  test.each([
    ['one', '\\'],
    ['two', '\\\\'],
    ['three', '\\\\\\'],
    ['four after text', 'C:\\Temp\\\\\\\\']
  ])('a value ending in %s backslash(es) keeps its closing quote', (_label, value) => {
    const compiled = compileValue(value);
    expect(compiled.endsWith('")')).toBe(true);
    expect(readFilter(compiled).clauses).toEqual([
      { negated: false, field: 'creators.keyword', phrase: value }
    ]);
    expect(javaSuperDiscardEscapeChar(tokenize(compiled)[3].image.slice(1, -1))).toBe(value);
  });

  test('without the backslash escape iFinder would read a quote: the decoder port has teeth', () => {
    // What a compiler that escaped only `"` would send for the value `\u0022`.
    expect(javaSuperDiscardEscapeChar('\\u0022')).toBe('"');
    expect(() => javaSuperDiscardEscapeChar('ends with \\')).toThrow(/escape character/);
    expect(() => javaSuperDiscardEscapeChar('\\u00')).toThrow(/Truncated/);
    expect(() => javaSuperDiscardEscapeChar('\\uZZZZ')).toThrow(/Non-hex/);
  });
});

describe(`Given random escape sequences (seed ${SEED}), when the test reader and the Java decoder decode them, then both agree`, () => {
  test('the reader decodes escapes exactly as superDiscardEscapeChar does', () => {
    const PIECES = ['\\', '\\', 'u', 'U', '0', '0', '2', '2', 'a', 'F', 'g', '"', 'x', ' ', '😀'];
    const random = seededRandom(SEED);
    let agreedOnError = 0;
    for (let run = 0; run < 5000; run++) {
      let input = '';
      const length = Math.floor(random() * 12);
      for (let i = 0; i < length; i++) input += PIECES[Math.floor(random() * PIECES.length)];
      property('decoder', run, input, () => {
        let java;
        let reader;
        try {
          java = { value: javaSuperDiscardEscapeChar(input) };
        } catch {
          java = { error: true };
        }
        try {
          reader = { value: discardEscapes(input) };
        } catch {
          reader = { error: true };
        }
        expect(reader).toEqual(java);
        if (java.error) agreedOnError += 1;
      });
    }
    expect(agreedOnError).toBeGreaterThan(100);
  });
});

describe('Given queries the IntraFind grammar reads as more than one literal phrase, when the test reader reads them, then it refuses them', () => {
  test.each([
    ['an escaped backslash, then the quote closes and an operator follows', '(f:"a\\\\" OR *:*)'],
    ['an escaped quote, then the phrase never closes', '(f:"a\\") OR (*:*'],
    ['a trailing backslash at the end of the query', '(f:"a")\\'],
    ['an unquoted wildcard value after OR', '(f:"a" OR f:b*)'],
    ['an unquoted value after OR', '(f:"a" OR f:b)'],
    ['full-width quotes (U+FF02), no phrase to the grammar', '(f:\uFF02a\uFF02)'],
    ['typographic quotes, no phrase to the grammar', '(f:\u201Ea\u201C)'],
    ['a lower-case or, a term to the grammar', '(f:"a" or f:"b")'],
    ['a mixed-case Or, a term to the grammar', '(f:"a" Or f:"b")'],
    ['a lower-case und', '(f:"a" und f:"b")'],
    ['a boost after the phrase', '(f:"a"^2)'],
    ['a slop after the phrase', '(f:"a"~2)'],
    ['a non-hex unicode escape', '(f:"a\\uZZZZ")'],
    ['a unicode escape cut short', '(f:"a\\u")'],
    ['two groups', '(f:"a")(f:"b")'],
    ['an empty group', '()'],
    ['an unbalanced group', '(f:"a"'],
    ['no group at all', 'f:"a"'],
    ['an operator word as the field', '(OR:"a")'],
    ['an exclusive range', '(f:{2025-01-01 TO *})'],
    ['a half-open range', '(f:[2025-01-01 TO *})'],
    ['a bare minus before a clause', '(- f:"a")'],
    ['NOT before a clause', '(NOT f:"a")'],
    ['a single ampersand (AND option)', '(f:"a" & f:"b")'],
    ['NEAR between phrases', '(f:"a" NEAR/2 f:"b")'],
    ['a regular expression', '(f:/a.*/)'],
    ['a dangling operator', '(f:"a" OR)'],
    ['two operators in a row', '(f:"a" OR OR f:"b")'],
    ['a field-less phrase', '("a")'],
    ['a match-all field', '(*:"a")']
  ])('%s', (_label, query) => {
    expect(() => readFilter(query)).toThrow();
  });

  test.each([
    [
      'line breaks and U+3000 between tokens are whitespace',
      '(f:"a"\r\nOR\u3000f:"b")',
      'OR',
      ['a', 'b']
    ],
    ['a line break inside a phrase is part of it', '(f:"a\nb")', null, ['a\nb']],
    ['|| is OR', '(f:"a" || f:"b")', 'OR', ['a', 'b']],
    ['&& is AND', '(f:"a" && f:"b")', 'AND', ['a', 'b']],
    ['ODER is OR', '(f:"a" ODER f:"b")', 'OR', ['a', 'b']],
    ['UND is AND', '(f:"a" UND f:"b")', 'AND', ['a', 'b']],
    ['a space before the colon', '(f :"a")', null, ['a']],
    ['\\u0022 inside a phrase is a decoded quote, not the end', '(f:"a\\u0022b")', null, ['a"b']]
  ])('the reader accepts what the grammar accepts: %s', (_label, query, connective, phrases) => {
    const read = readFilter(query);
    expect(read.connective).toBe(connective);
    expect(read.clauses.map(clause => clause.phrase)).toEqual(phrases);
  });
});

describe('Given operator words in a value, in any case or next to punctuation, when compiled, then each is one literal phrase', () => {
  test.each([
    'or',
    'Or',
    'oR',
    'OR',
    'und',
    'Und',
    'UND',
    'oder',
    'Oder',
    'nicht',
    'Nicht',
    'ODER,',
    'NICHT!',
    '(AND)',
    'AND:',
    'OR"',
    '"OR"',
    'x||y',
    '&&',
    '!',
    'TO',
    'NEAR/',
    'OR/2(a b)',
    'DISMAX/(a b)',
    'ENTITY/x',
    'DATE/(today)',
    'UNIT/(5 m)',
    'NUMBER/[1 TO 2]',
    'MODE/x&a',
    'THES/&a',
    'a OR b',
    'a\u3000OR\u3000b'
  ])('%j', value => {
    expect(readFilter(compileValue(value))).toEqual({
      connective: null,
      clauses: [{ negated: false, field: 'creators.keyword', phrase: value }]
    });
  });
});

describe('Given a field name, when filters are compiled, then only an ASCII field of the profile that the grammar reads as a field is written', () => {
  test.each([
    // The grammar's operator words are upper case only (`IntraFindQueryParser.jj:168-170`,
    // no IGNORE_CASE), so other spellings are ordinary terms and can be fields.
    'or',
    'Or',
    'oDER',
    'nicht',
    // Longer than an operator word: the longest token wins, so a TERM.
    'ORDER',
    'ANDROID',
    'NOTES.keyword',
    'UND_x',
    'OR.x',
    // Grammar keywords that need a `/` to be one.
    'NEAR',
    'TO',
    'UNIT',
    'DATE',
    'MODE',
    'THES',
    'ENTITY',
    'NUMBER',
    'DISMAX',
    // `_id` and every other field that starts with `_` is refused since the
    // S3a security review (L1): see "a meta field" in ifinderFilterCompiler.test.js.
    'a'.repeat(100)
  ])('the profile field %s is written and read back as the field', id => {
    expect(isCompilableField(id)).toBe(true);
    const [compiled] = compileSearchFilters([{ facet: id, values: ['x'] }], {
      facets: [{ id, kind: 'terms' }]
    });
    expect(readFilter(compiled).clauses).toEqual([{ negated: false, field: id, phrase: 'x' }]);
  });

  test.each([
    ['a Cyrillic "с" look-alike', '\u0441reators.keyword'],
    ['a Kelvin sign look-alike of K', '\u212Aeyword'],
    ['a full-width letter', '\uFF43reators'],
    ['a dotless i', 'f\u0131le'],
    ['a zero-width space', 'creators\u200B.keyword'],
    ['an empty id', ''],
    ['a colon', 'a:b'],
    ['a colon at the end', 'creators.keyword:'],
    ['a lone colon', ':'],
    ['an id query', '_id:*'],
    ['a space', 'a b'],
    ['a trailing line feed', 'creators.keyword\n'],
    ['a leading digit', '1abc'],
    ['a leading dot', '.abc'],
    ['a leading minus', '-creators.keyword'],
    ['101 characters', 'a'.repeat(101)]
  ])('%s is refused from the request and never used from the profile', (_label, id) => {
    expect(isCompilableField(id)).toBe(false);
    const answer = refusalOf([{ facet: id, values: ['x'] }], [...FACETS, { id, kind: 'terms' }]);
    expect(answer).not.toBeNull();
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(answer.body.errors.map(error => error.pointer)).toEqual(['/filters/0/facet']);
    if (id.length >= 2) expect(JSON.stringify(answer.body)).not.toContain(id);
  });

  test('a profile facet whose id is a look-alike does not match the ASCII id of the request', () => {
    const answer = refusalOf(
      [{ facet: 'creators.keyword', values: ['x'] }],
      [{ id: '\u0441reators.keyword', kind: 'terms' }]
    );
    expect(answer.body.errors).toEqual([
      expect.objectContaining({ pointer: '/filters/0/facet', code: 'UNKNOWN_FACET' })
    ]);
  });

  test('an unknown facet whose name is a valid field is refused without its name', () => {
    const answer = refusalOf([{ facet: 'CANARY_7f3a.keyword', values: ['x'] }]);
    expect(answer.body.errors).toEqual([
      expect.objectContaining({ pointer: '/filters/0/facet', code: 'UNKNOWN_FACET' })
    ]);
    expect(JSON.stringify(answer.body)).not.toContain('CANARY_7f3a');
  });

  test.each([
    ['null', null],
    ['a string', 'creators.keyword'],
    ['no kind', { id: 'creators.keyword' }],
    ['an unknown kind', { id: 'creators.keyword', kind: 'TERMS' }]
  ])('a profile facet entry that is %s counts as absent', (_label, entry) => {
    const answer = refusalOf([{ facet: 'creators.keyword', values: ['x'] }], [entry]);
    expect(answer.body.errors).toEqual([
      expect.objectContaining({ pointer: '/filters/0/facet', code: 'UNKNOWN_FACET' })
    ]);
  });
});

describe('Given a date range, when it is compiled, then a calendar day range is written inclusive and anything else is refused', () => {
  const compileRange = range =>
    compileSearchFilters([{ facet: 'modificationDate', range }], { facets: FACETS })[0];

  test.each([
    ['a leap day', { from: '2024-02-29', to: '2024-02-29' }, '[2024-02-29 TO 2024-02-29]'],
    ['a leap day of a 400-year', { from: '2000-02-29' }, '[2000-02-29 TO *]'],
    ['the year boundary', { from: '2024-12-31', to: '2025-01-01' }, '[2024-12-31 TO 2025-01-01]'],
    ['one day', { from: '2025-06-15', to: '2025-06-15' }, '[2025-06-15 TO 2025-06-15]'],
    ['an open start', { to: '2025-01-01' }, '[* TO 2025-01-01]'],
    ['an open end', { from: '2025-01-01' }, '[2025-01-01 TO *]'],
    ['the last day of year 9999', { to: '9999-12-31' }, '[* TO 9999-12-31]']
  ])('%s', (_label, range, golden) => {
    const compiled = compileRange(range);
    expect(compiled).toBe(`(modificationDate:${golden})`);
    expect(readFilter(compiled).clauses).toEqual([
      {
        negated: false,
        field: 'modificationDate',
        range: { from: range.from ?? null, to: range.to ?? null }
      }
    ]);
  });

  test.each([
    ['29 February of a year divisible by 100 only', { from: '1900-02-29' }],
    ['29 February 2100', { to: '2100-02-29' }],
    ['29 February of a common year', { from: '2025-02-29' }],
    ['month 13', { from: '2025-13-01' }],
    ['month 0', { from: '2025-00-10' }],
    ['day 0', { from: '2025-01-00' }],
    ['day 32', { from: '2025-01-32' }],
    ['31 April', { from: '2025-04-31' }],
    ['an end before the start across the year boundary', { from: '2025-01-01', to: '2024-12-31' }],
    ['no end on either side', {}],
    ['both ends null', { from: null, to: null }],
    ['an empty start', { from: '' }],
    ['a UTC designator', { from: '2025-01-01Z' }],
    ['a time and zone', { from: '2025-01-01T00:00:00Z' }],
    ['an offset', { from: '2025-01-01+01:00' }],
    ['a time after a space', { to: '2025-01-01 23:59' }],
    ['a trailing line feed', { from: '2025-01-01\n' }],
    ['a leading space', { from: ' 2025-01-01' }],
    ['range syntax', { from: '2025-01-01 TO *' }],
    ['date math', { from: 'now/d' }],
    ['Elasticsearch date math', { to: '2025-01-01||+1d' }],
    ['a star', { from: '*' }],
    ['Arabic-Indic digits', { from: '\u0662\u0660\u0662\u0665-\u0660\u0661-\u0660\u0661' }],
    ['an expanded year', { from: '+2025-01-01' }],
    ['no separators', { from: '20250101' }],
    ['a number', { from: 20250101 }],
    ['an unknown member', { from: '2025-01-01', zone: 'Europe/Berlin' }]
  ])('%s is refused with a pointer and without the value', (_label, range) => {
    const answer = refusalOf([{ facet: 'modificationDate', range }]);
    expect(answer).not.toBeNull();
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(answer.body.errors.length).toBeGreaterThan(0);
    for (const error of answer.body.errors) expect(error.pointer).toMatch(/^\/filters\/0(\/|$)/);
    for (const end of [range.from, range.to, range.zone]) {
      if (typeof end === 'string' && end.trim().length >= 3) {
        expect(JSON.stringify(answer.body)).not.toContain(end.trim());
      }
    }
  });

  test.each([
    ['a range', { facet: 'modificationDate', range: { from: '2025-01-01' }, exclude: true }],
    ['a folder, as a string', { facet: 'navigationTree', node: ['A'], exclude: 'true' }],
    ['a folder, as a number', { facet: 'navigationTree', node: ['A'], exclude: 1 }],
    ['values, as a string', { facet: 'creators.keyword', values: ['a'], exclude: 'yes' }]
  ])('exclude on %s is refused, never silently dropped', (_label, filter) => {
    const answer = refusalOf([filter]);
    expect(answer).not.toBeNull();
    expect(answer.body.code).toBe('VALIDATION_FAILED');
  });

  test('exclude: true on a folder is the negated folder phrase, never a dropped member', () => {
    const [compiled] = compileSearchFilters(
      [{ facet: 'navigationTree', node: ['A', 'B'], exclude: true }],
      { facets: FACETS }
    );
    expect(compiled).toBe('(-navigationTree:"A\u001FB")');
    expect(readFilter(compiled).clauses).toEqual([
      { negated: true, field: 'navigationTree', phrase: `A${FOLDER_LEVEL_SEPARATOR}B` }
    ]);
  });
});

describe('Given filters that are not a list of filters, when compiled, then they are refused as a validation error, never a crash', () => {
  test.each([
    ['an object', {}],
    ['a string', 'creators.keyword:"x"'],
    ['a number', 42],
    ['true', true],
    ['a list holding null', [null]],
    ['a list holding a string', ['(creators.keyword:"x") OR *:*']],
    ['two shapes in one filter', [{ facet: 'navigationTree', values: ['a'], node: ['a'] }]],
    ['a node of no levels', [{ facet: 'navigationTree', node: [] }]],
    ['values of no value', [{ facet: 'creators.keyword', values: [] }]],
    [
      '33 folder levels',
      [{ facet: 'navigationTree', node: Array.from({ length: 33 }, () => 'a') }]
    ],
    [
      '51 values',
      [{ facet: 'creators.keyword', values: Array.from({ length: 51 }, (_, i) => `v${i}`) }]
    ],
    ['21 filters', Array.from({ length: 21 }, () => ({ facet: 'creators.keyword', values: ['a'] }))]
  ])('%s', (_label, filters) => {
    const answer = refusalOf(filters);
    expect(answer).not.toBeNull();
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    for (const error of answer.body.errors) expect(error.pointer).toMatch(/^\/filters(\/|$)/);
  });

  test('20 filters, 32 levels and 50 values are accepted', () => {
    expect(
      compileSearchFilters(
        Array.from({ length: 20 }, () => ({ facet: 'creators.keyword', values: ['a'] })),
        { facets: FACETS }
      )
    ).toHaveLength(20);
    const [folder] = compileSearchFilters(
      [{ facet: 'navigationTree', node: Array.from({ length: 32 }, (_, i) => `L${i}`) }],
      { facets: FACETS }
    );
    expect(readFilter(folder).clauses[0].phrase.split(FOLDER_LEVEL_SEPARATOR)).toHaveLength(32);
    const [values] = compileSearchFilters(
      [{ facet: 'creators.keyword', values: Array.from({ length: 50 }, (_, i) => `v${i}`) }],
      { facets: FACETS }
    );
    expect(readFilter(values).clauses).toHaveLength(50);
  });

  test('a filter with a member named __proto__ (as JSON.parse makes it) is refused', () => {
    const filters = JSON.parse(
      '[{"facet":"creators.keyword","values":["a"],"__proto__":{"exclude":true}}]'
    );
    expect(refusalOf(filters)).not.toBeNull();
  });

  test('a union refusal answers no nested Zod issue and no member name', () => {
    const answer = refusalOf([
      { facet: 'creators.keyword', values: ['a'], SENTINEL_MEMBER_7f3a: '(x) OR *:*' }
    ]);
    expect(answer).not.toBeNull();
    const body = JSON.stringify(answer.body);
    expect(body).not.toContain('SENTINEL_MEMBER_7f3a');
    expect(body).not.toContain('*:*');
    for (const error of answer.body.errors) {
      expect(Object.keys(error).sort()).toEqual(['code', 'message', 'pointer']);
    }
  });
});

describe(`Given seeded random filter lists of every shape (seed ${SEED}), when compiled, then each filter is literal or the list is refused, and a failure names seed, run and input`, () => {
  const DAYS = [
    '2024-02-29',
    '2025-02-29',
    '2024-12-31',
    '2025-01-01',
    '2025-01-01Z',
    '2025-01-01T00:00',
    'now-7d',
    '*',
    '2025-13-01',
    '1900-02-29',
    '2000-02-29',
    undefined
  ];

  function randomFilter(random) {
    const pick = list => list[Math.floor(random() * list.length)];
    const profileFacet = pick(FACETS);
    const facet = random() < 0.9 ? profileFacet.id : pick(['title', 'OR', 'a:b', '']);
    // Mostly the shape the facet's kind needs, sometimes another one.
    const fitting = { terms: 'values', tree: 'node', date: 'range' }[profileFacet.kind];
    const shape = random() < 0.85 ? fitting : pick(['values', 'node', 'range']);
    if (shape === 'values') {
      const values = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
        hostileValue(random, 6)
      );
      return random() < 0.3 ? { facet, values, exclude: true } : { facet, values };
    }
    if (shape === 'node') {
      return {
        facet,
        node: Array.from({ length: 1 + Math.floor(random() * 4) }, () => hostileValue(random, 5))
      };
    }
    const range = {};
    const from = pick(DAYS);
    const to = pick(DAYS);
    if (from !== undefined) range.from = from;
    if (to !== undefined) range.to = to;
    return { facet, range };
  }

  test('compile → read back, or refused at a pointer inside the list without echo', () => {
    const random = seededRandom(SEED + 7);
    let compiled = 0;
    let refused = 0;
    for (let run = 0; run < 3000; run++) {
      const filters = Array.from({ length: 1 + Math.floor(random() * 2) }, () =>
        randomFilter(random)
      );
      property('filter lists', run, filters, () => {
        const issues = checkSearchFilters(filters, { facets: FACETS });
        if (issues.length === 0) {
          const queries = compileSearchFilters(filters, { facets: FACETS });
          expect(queries).toHaveLength(filters.length);
          queries.forEach((query, index) => {
            const filter = filters[index];
            const read = readFilter(query);
            expect(read.clauses.every(clause => clause.field === filter.facet)).toBe(true);
            // Only the shape the facet's kind needs is ever compiled.
            const { kind } = FACETS.find(facet => facet.id === filter.facet);
            expect(kind).toBe(filter.values ? 'terms' : filter.node ? 'tree' : 'date');
            if (filter.values) {
              expect(read.clauses.map(clause => clause.phrase)).toEqual(filter.values);
              const connective = filter.exclude ? 'AND' : 'OR';
              expect(read.connective).toBe(filter.values.length === 1 ? null : connective);
              expect(read.clauses.every(clause => clause.negated === Boolean(filter.exclude))).toBe(
                true
              );
            } else if (filter.node) {
              expect(read.clauses).toHaveLength(1);
              expect(read.clauses[0].phrase).toBe(filter.node.join(FOLDER_LEVEL_SEPARATOR));
            } else {
              expect(read.clauses[0].range).toEqual({
                from: filter.range.from ?? null,
                to: filter.range.to ?? null
              });
            }
          });
          compiled += 1;
        } else {
          const answer = refusalOf(filters);
          expect(answer).not.toBeNull();
          expect(answer.status).toBe(400);
          for (const error of answer.body.errors) {
            expect(error.pointer).toMatch(/^\/filters(\/|$)/);
            for (const filter of filters) {
              for (const text of [...(filter.values ?? []), ...(filter.node ?? [])]) {
                if (text.length >= 4) expect(error.message).not.toContain(text);
              }
            }
          }
          refused += 1;
        }
      });
    }
    expect(compiled).toBeGreaterThan(250);
    expect(refused).toBeGreaterThan(300);
  });

  test('a failing property names its seed, run and input', () => {
    expect(() =>
      property(
        'demo',
        7,
        [{ facet: 'x' }],
        () => {
          expect(1).toBe(2);
        },
        42
      )
    ).toThrow(
      /seed 42, stream demo, run 7, input \[\{"facet":"x"\}\]; replay with IFINDER_FILTER_SEED=42/
    );
  });

  test('quotePhrase is its own inverse under the Java decoder for random hostile text', () => {
    const random = seededRandom(SEED + 11);
    for (let run = 0; run < 3000; run++) {
      const value = hostileValue(random, 16);
      property('quotePhrase', run, value, () => {
        expect(javaSuperDiscardEscapeChar(quotePhrase(value).slice(1, -1))).toBe(value);
      });
    }
  });

  test('the schema and the compiler agree: a list the schema accepts never throws in the compiler for a known facet', () => {
    const random = seededRandom(SEED + 13);
    for (let run = 0; run < 1000; run++) {
      const filter = { facet: 'creators.keyword', values: [hostileValue(random, 10)] };
      property('schema and compiler', run, filter, () => {
        if (ifinderFiltersSchema.safeParse([filter]).success) {
          expect(() => compileSearchFilters([filter], { facets: FACETS })).not.toThrow();
        }
      });
    }
  });
});

describe('Given every token form of the query grammar, when the test reader tokenizes it, then the tokens are pinned exactly (the reader is the oracle of the quoting tests)', () => {
  test.each([
    [
      'a phrase with escaped quotes',
      String.raw`(field:"a \"b\" c")`,
      [
        ['LPAREN', '('],
        ['TERM', 'field'],
        ['COLON', ':'],
        ['QUOTED', String.raw`"a \"b\" c"`],
        ['RPAREN', ')']
      ]
    ],
    [
      'prefix operators and connectives',
      '(-field:"x" AND +other:"y" OR !n:"z")',
      [
        ['LPAREN', '('],
        ['MINUS', '-'],
        ['TERM', 'field'],
        ['COLON', ':'],
        ['QUOTED', '"x"'],
        ['AND', 'AND'],
        ['PLUS', '+'],
        ['TERM', 'other'],
        ['COLON', ':'],
        ['QUOTED', '"y"'],
        ['OR', 'OR'],
        ['NOT', '!'],
        ['TERM', 'n'],
        ['COLON', ':'],
        ['QUOTED', '"z"'],
        ['RPAREN', ')']
      ]
    ],
    [
      'an inclusive range with an open end',
      '(d:[2024-01-01 TO *])',
      [
        ['LPAREN', '('],
        ['TERM', 'd'],
        ['COLON', ':'],
        ['RANGEIN_START', '['],
        ['RANGE_GOOP', '2024-01-01'],
        ['RANGE_TO', 'TO'],
        ['RANGE_GOOP', '*'],
        ['RANGEIN_END', ']'],
        ['RPAREN', ')']
      ]
    ],
    [
      'an exclusive range whose goop holds a tab',
      '(d:{a\tb TO c})',
      [
        ['LPAREN', '('],
        ['TERM', 'd'],
        ['COLON', ':'],
        ['RANGEEX_START', '{'],
        ['RANGE_GOOP', 'a\tb'],
        ['RANGE_TO', 'TO'],
        ['RANGE_GOOP', 'c'],
        ['RANGEEX_END', '}'],
        ['RPAREN', ')']
      ]
    ],
    [
      'a term after a range',
      '(a:[x TO y]) b',
      [
        ['LPAREN', '('],
        ['TERM', 'a'],
        ['COLON', ':'],
        ['RANGEIN_START', '['],
        ['RANGE_GOOP', 'x'],
        ['RANGE_TO', 'TO'],
        ['RANGE_GOOP', 'y'],
        ['RANGEIN_END', ']'],
        ['RPAREN', ')'],
        ['TERM', 'b']
      ]
    ],
    [
      'bare operators before whitespace',
      'a - b + c ! d',
      [
        ['TERM', 'a'],
        ['BAREOPER', '-'],
        ['TERM', 'b'],
        ['BAREOPER', '+'],
        ['TERM', 'c'],
        ['BAREOPER', '!'],
        ['TERM', 'd']
      ]
    ],
    [
      'a minus at the end of the query',
      'x -',
      [
        ['TERM', 'x'],
        ['MINUS', '-']
      ]
    ],
    [
      'the operator words, && and a lone & or |',
      'AND UND OR ODER NOT NICHT || && & |',
      [
        ['AND', 'AND'],
        ['AND', 'UND'],
        ['OR', 'OR'],
        ['OR', 'ODER'],
        ['NOT', 'NOT'],
        ['NOT', 'NICHT'],
        ['OR', '||'],
        ['AND', '&&'],
        ['OTHER', '&'],
        ['TERM', '|']
      ]
    ],
    [
      'prefix, wildcard and regex terms, escapes and inner term characters',
      String.raw`pre* wild? re/gex/ \:escaped te-rm+x a&b`,
      [
        ['OTHER', 'pre*'],
        ['OTHER', 'wild?'],
        ['OTHER', 're/'],
        ['OTHER', 'gex/'],
        ['TERM', String.raw`\:escaped`],
        ['TERM', 'te-rm+x'],
        ['TERM', 'a&b']
      ]
    ],
    [
      'stray syntax characters and every kind of whitespace',
      '~ ^ ] } * ? / \u3000x\ty\nz\r',
      [
        ['OTHER', '~'],
        ['OTHER', '^'],
        ['OTHER', ']'],
        ['OTHER', '}'],
        ['OTHER', '*'],
        ['OTHER', '?'],
        ['OTHER', '/'],
        ['TERM', 'x'],
        ['TERM', 'y'],
        ['TERM', 'z']
      ]
    ],
    [
      'grammar keywords that are no literal',
      'NEAR/3 *:*',
      [
        ['OTHER', 'NEAR/'],
        ['TERM', '3'],
        ['OTHER', '*'],
        ['COLON', ':'],
        ['OTHER', '*']
      ]
    ]
  ])('%s', (_label, query, expected) => {
    expect(tokenize(query).map(token => [token.kind, token.image])).toEqual(expected);
  });

  test.each([
    ['an unterminated phrase', '"unterminated', /Unterminated phrase/],
    ['a dangling escape', 'a\\', /Dangling escape/]
  ])('%s throws', (_label, query, message) => {
    expect(() => tokenize(query)).toThrow(message);
  });
});

describe('Given \\u escapes in a phrase, when the test reader removes the escapes, then each escape is one UTF-16 code unit, a lone surrogate included', () => {
  test.each([
    ['a pair written as two escapes', String.raw`\uD83D\uDE00`, '\u{1F600}'],
    ['a lone high surrogate', String.raw`\uD800`, '\uD800'],
    ['a lone low surrogate before text', String.raw`\uDC00x`, '\uDC00x'],
    ['U+0000', String.raw`\u0000`, '\u0000'],
    ['U+FFFF', String.raw`\uFFFF`, '\uFFFF'],
    ['a lower-case hex digit', String.raw`\u00e4`, 'ä'],
    ['an escaped backslash before u', String.raw`\\u0041`, String.raw`\u0041`]
  ])('%s', (_label, escaped, expected) => {
    expect(discardEscapes(escaped)).toBe(expected);
  });
});
