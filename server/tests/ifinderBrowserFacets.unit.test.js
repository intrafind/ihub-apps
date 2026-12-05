// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pure parts of the values of one facet (E4, slice S4a): the prefix match
 * and the limit (`browserFacets.js` `matchesPrefix`, `facetValuesLimit`), the
 * value view (`hitView.js` `toFacetValueView`, shared with E3's facet blocks)
 * and the body and path checks (`ifinderBrowserSchema.js`
 * `ifinderFacetValuesBodySchema`, `facetValuesConflicts`, `facetIdOfParams`).
 * The route test (`ifinderBrowserRoutes.facets.test.js`) checks them end to
 * end; these pin the edges.
 */
import {
  PREFIX_CUT_SLACK,
  facetValuesLimit,
  matchesPrefix,
  prefixMatcher,
  searchPrefix
} from '../services/integrations/ifinder/browserFacets.js';
import {
  MAX_HIT_LABEL_LENGTH,
  toFacetValueView
} from '../services/integrations/ifinder/hitView.js';
import {
  IFINDER_DEFAULT_FACET_VALUES,
  IFINDER_MAX_FACET_PREFIX_LENGTH,
  IFINDER_MAX_FACET_VALUES,
  PREFIX_WITH_NODE_MESSAGE,
  facetIdOfParams,
  facetValuesConflicts,
  ifinderFacetValuesBodySchema
} from '../validators/ifinderBrowserSchema.js';

/** The `[path, code]` pairs of a failed parse. */
const issuesOf = body =>
  ifinderFacetValuesBodySchema
    .safeParse(body)
    .error.issues.map(issue => [issue.path.join('/'), issue.code]);

describe('matchesPrefix', () => {
  test.each([
    ['Hünig, Eva', 'hu'],
    ['Hubert, Anna', 'HÜ'],
    ['HUBER, Max', 'hu'],
    ['hubert', 'Hu'],
    ['Straße', 'STRASSE'],
    ['Éclair', 'ecl'],
    // "ü" as "u" and a combining diaeresis is one character, as it shows.
    ['Hünig', 'hü'],
    ['Hünig', 'hü'],
    ['PDF', 'PDF']
  ])('Given %p and prefix %p, then they match', (text, prefix) => {
    expect(matchesPrefix(text, prefix)).toBe(true);
  });

  test.each([
    ['Schulz, Hugo', 'hu'],
    ['Haase, Ute', 'hu'],
    ['H', 'hu'],
    ['PDF', 'PDFX'],
    ['Hünig', 'hun ']
  ])('Given %p and prefix %p, then they do not match', (text, prefix) => {
    expect(matchesPrefix(text, prefix)).toBe(false);
  });

  test('Given no prefix or an empty one, then every text matches', () => {
    expect(matchesPrefix('anything', undefined)).toBe(true);
    expect(matchesPrefix('anything', '')).toBe(true);
  });

  test('Given a text with a character beyond the BMP, then the prefix counts it as one character', () => {
    expect(matchesPrefix('😀 Team', '😀')).toBe(true);
    expect(matchesPrefix('😀 Team', '😀 t')).toBe(true);
    expect(matchesPrefix('😀 Team', '😁')).toBe(false);
  });
});

describe('matchesPrefix: letters the collation expands, and combining marks', () => {
  /** What the prefix collator itself says; the tests assert it, they do not invent it. */
  const COLLATOR = new Intl.Collator('en', { usage: 'search', sensitivity: 'base' });

  test.each([
    ['Straßenbau', 'strasse'],
    ['Straßenbau', 'strass'],
    ['Strassenbau', 'straß'],
    ['Weiß, Anna', 'weiss'],
    ['Weiss, Anna', 'weiß'],
    ['WEISS', 'Weiß'],
    // A combining mark with no precomposed letter: two code points, compared as one letter.
    ['quark', 'q̇'],
    ['q̇uark', 'qu'],
    ['q̣̇uark', 'qua']
  ])('Given %p and prefix %p, then they match', (text, prefix) => {
    expect(matchesPrefix(text, prefix)).toBe(true);
  });

  test.each([
    ['Weiß, Anna', 'Weis'],
    ['Weiß, Anna', 'weis'],
    ['Straßenbau', 'stras'],
    ['STRASSE', 'stras']
  ])(
    'Given %p and prefix %p, which ends inside a letter the collation expands (ß = ss), then they match',
    (text, prefix) => {
      expect(matchesPrefix(text, prefix)).toBe(true);
    }
  );

  test.each([
    ['æ', 'ae', 'Æsop', 'a'],
    ['œ', 'oe', 'Œuvre', 'o'],
    ['ﬁ', 'fi', 'ﬁle', 'f']
  ])(
    'Given the collator compares %p and %p as it does, then %p and prefix %p, which ends inside that letter, match exactly when it says they are equal',
    (left, right, text, prefix) => {
      expect(matchesPrefix(text, prefix)).toBe(COLLATOR.compare(left, right) === 0);
    }
  );

  test('Given a user typing "Weiss" letter by letter, then "Weiß, Anna" matches at every step', () => {
    const steps = ['W', 'We', 'Wei', 'Weis', 'Weiss'];
    expect(steps.filter(prefix => !matchesPrefix('Weiß, Anna', prefix))).toEqual([]);
  });

  test.each([
    ['æ', 'ae', 'Æsop', 'ae'],
    ['æ', 'ae', 'Aesop', 'æs'],
    ['ﬁ', 'fi', 'ﬁnance', 'fin'],
    ['ﬁ', 'fi', 'finance', 'ﬁn']
  ])(
    'Given the collator compares %p and %p as it does, then %p and prefix %p match exactly when it says they are equal',
    (left, right, text, prefix) => {
      expect(matchesPrefix(text, prefix)).toBe(COLLATOR.compare(left, right) === 0);
    }
  );

  test('The collator of this runtime equates ß with ss, æ with ae and ﬁ with fi (recorded for the report)', () => {
    expect(COLLATOR.compare('ß', 'ss')).toBe(0);
    expect([COLLATOR.compare('æ', 'ae'), COLLATOR.compare('ﬁ', 'fi')]).toEqual([0, 0]);
  });

  test.each([
    ['Hünig, Eva', true],
    ['Hubert, Anna', true],
    ['HUBER, Max', true],
    ['Schulz, Hugo', false],
    ['Haase, Ute', false],
    ['Müller, Hu', false]
  ])('Given prefix "hu", then %p matches: %p', (text, expected) => {
    expect(matchesPrefix(text, 'hu')).toBe(expected);
  });

  test.each([
    ['Stratmann', 'strasse'],
    ['Straßburg', 'strasse'],
    ['Stra', 'strasse'],
    ['Weißer', 'weisse '],
    ['Weiß', 'weisx'],
    ['Wein', 'weis'],
    ['Adams', 'Ada ']
  ])('Given %p and prefix %p, then they do not match', (text, prefix) => {
    expect(matchesPrefix(text, prefix)).toBe(false);
  });

  test('Given a label whose start holds more combining marks than twice the prefix plus the slack, then it is not read that far (the bound of the cost)', () => {
    // U+0316 has no precomposed letter with "a": every mark stays one code point.
    const within = 2 * 'ab'.length + PREFIX_CUT_SLACK - 2;
    expect(matchesPrefix(`a${'\u0316'.repeat(within)}b`, 'ab')).toBe(true);
    expect(matchesPrefix(`a${'\u0316'.repeat(within + 1)}b`, 'ab')).toBe(false);
  });
});

describe('searchPrefix and blank prefixes', () => {
  test.each([
    [undefined, null],
    ['', null],
    ['   ', null],
    ['\t\n ', null],
    ['  hu', 'hu'],
    ['Ada ', 'Ada '],
    ['Hünig', 'Hünig']
  ])('Given %p, then the prefix is %p', (prefix, expected) => {
    expect(searchPrefix(prefix)).toBe(expected);
  });

  test('Given a blank prefix, then every text matches, as without one', () => {
    expect(matchesPrefix('Hubert', '   ')).toBe(true);
    expect(prefixMatcher(' \t')('anything')).toBe(true);
  });

  test('Given leading blanks, then they are dropped; trailing blanks count', () => {
    expect(matchesPrefix('Hubert', '  hu')).toBe(true);
    expect(matchesPrefix('Ada Lovelace', 'Ada ')).toBe(true);
    expect(matchesPrefix('Adams', 'Ada ')).toBe(false);
  });
});

// Security L1 (S4a review): NFC orders a run of combining marks in quadratic
// time. The label is cut to a bounded number of code points before it is
// normalised, and the prefix is normalised once per request.
describe('prefixMatcher: the cost of a value is bounded', () => {
  const MARKS = ['\u0301', '\u0316', '\u0300', '\u0317'];
  const heavy = Array.from(
    { length: 1000 },
    (_, index) => `a${Array.from({ length: 499 }, (_, mark) => MARKS[(mark + index) % 4]).join('')}`
  );
  const plain = Array.from({ length: 1000 }, (_, index) => `Name ${index}, Vorname`);

  /** Milliseconds `work` takes, the best of three runs. */
  function elapsed(work) {
    let best = Infinity;
    for (let run = 0; run < 3; run += 1) {
      const started = process.hrtime.bigint();
      work();
      best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
    }
    return best;
  }

  /** Milliseconds to match every label with one matcher, built once as a request builds it. */
  const matching = (labels, prefix) =>
    elapsed(() => {
      const matches = prefixMatcher(prefix);
      for (const label of labels) matches(label);
    });

  test.each([
    ['a', true],
    ['b', false]
  ])(
    'Given 1000 labels of "a" and 499 combining marks of mixed classes and prefix %p, then they are matched in well under the cost of normalising them whole (< 50 ms, or 10 × plain labels)',
    (prefix, expected) => {
      expect(prefixMatcher(prefix)(heavy[0])).toBe(expected);
      const budget = Math.max(50, 10 * matching(plain, prefix));
      expect(matching(heavy, prefix)).toBeLessThan(budget);
    }
  );

  test('Given the longest prefix (100 characters), then matching those labels still costs less than normalising them whole did', () => {
    const prefix = 'p'.repeat(100);
    expect(prefixMatcher(prefix)(heavy[0])).toBe(false);
    const wholeNormalisation = elapsed(() => {
      for (const label of heavy) label.normalize('NFC');
    });
    expect(matching(heavy, prefix)).toBeLessThan(wholeNormalisation);
  });
});

describe('facetValuesLimit', () => {
  test.each([
    [undefined, IFINDER_DEFAULT_FACET_VALUES],
    [1, 1],
    [100, 100],
    [IFINDER_MAX_FACET_VALUES, IFINDER_MAX_FACET_VALUES],
    [5000, IFINDER_MAX_FACET_VALUES]
  ])('Given limit %p, then iFinder is asked for %p values', (limit, size) => {
    expect(facetValuesLimit(limit)).toBe(size);
  });

  test('The default is 100 and the cap 1000 (plan 4.2 E4)', () => {
    expect(IFINDER_DEFAULT_FACET_VALUES).toBe(100);
    expect(IFINDER_MAX_FACET_VALUES).toBe(1000);
  });
});

describe('toFacetValueView', () => {
  test('Given a value with a count as a string, then value, label and a numeric count', () => {
    expect(toFacetValueView({ value: 'PDF', count: '64' })).toEqual({
      value: 'PDF',
      label: 'PDF',
      count: 64
    });
  });

  test('Given a number as the value, then its text, for the round trip into a filter', () => {
    expect(toFacetValueView({ value: 2025, count: 3 })).toEqual({
      value: '2025',
      label: '2025',
      count: 3
    });
  });

  test.each([
    ['a zero-width space', 'Ada​Lovelace'],
    ['a right-to-left override', 'Rechnung\u202efdp.exe'],
    ['a bell', 'Bell\u0007Ringer'],
    ['a unit separator', 'A\u001FB'],
    ['more than 500 characters', 'x'.repeat(501)],
    ['only whitespace', '   '],
    ['nothing', undefined],
    ['null', null],
    ['an object', { de: 'Vertrag' }],
    ['NaN', Number.NaN]
  ])('Given a value with %s, then it is not offered', (_label, value) => {
    expect(toFacetValueView({ value, count: 1 })).toBeNull();
  });

  test('Given a value of exactly 500 characters, then it is offered whole', () => {
    const value = 'x'.repeat(MAX_HIT_LABEL_LENGTH);
    expect(toFacetValueView({ value, count: 1 })).toEqual({ value, label: value, count: 1 });
  });

  test.each([
    ['a negative count', -1],
    ['a fraction', 1.5],
    ['a text that is no number', 'many'],
    ['no count', undefined]
  ])('Given %s, then the count is 0', (_label, count) => {
    expect(toFacetValueView({ value: 'PDF', count }).count).toBe(0);
  });

  test('Given no entry at all, then null', () => {
    expect(toFacetValueView(undefined)).toBeNull();
    expect(toFacetValueView(null)).toBeNull();
  });
});

describe('ifinderFacetValuesBodySchema', () => {
  test('Given an empty body, then it is valid: every member is optional', () => {
    expect(ifinderFacetValuesBodySchema.parse({})).toEqual({});
  });

  test('Given every member, then they are kept and q is trimmed', () => {
    const body = {
      profileId: 'contracts',
      q: '  rahmenvertrag  ',
      filters: [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }],
      prefix: 'hu',
      limit: 5000,
      lang: 'de-DE'
    };
    expect(ifinderFacetValuesBodySchema.parse(body)).toEqual({ ...body, q: 'rahmenvertrag' });
  });

  test('Given a node of folder levels, then it is kept; [] is the root', () => {
    expect(ifinderFacetValuesBodySchema.parse({ node: [] })).toEqual({ node: [] });
    expect(ifinderFacetValuesBodySchema.parse({ node: ['A', 'B'] })).toEqual({ node: ['A', 'B'] });
  });

  test('Given a limit of 5000, then it is accepted (and cut to 1000 later, not refused)', () => {
    expect(ifinderFacetValuesBodySchema.parse({ limit: 5000 })).toEqual({ limit: 5000 });
  });

  test('Given every fault at once, then every issue is reported, the unknown member last', () => {
    expect(
      issuesOf({
        profileId: '',
        q: 'x'.repeat(1001),
        prefix: 'x'.repeat(IFINDER_MAX_FACET_PREFIX_LENGTH + 1),
        node: [''],
        limit: 0,
        lang: 'not a tag',
        cursor: 'x'
      })
    ).toEqual([
      ['profileId', 'too_small'],
      ['q', 'too_big'],
      ['prefix', 'too_big'],
      ['node/0', 'too_small'],
      ['limit', 'too_small'],
      ['lang', 'invalid_format'],
      ['', 'unrecognized_keys']
    ]);
  });

  test.each([
    ['a fractional limit', { limit: 2.5 }, 'limit'],
    ['a limit as text', { limit: '5' }, 'limit'],
    ['a folder level with U+001F', { node: ['A\u001FB'] }, 'node/0'],
    ['a prefix that is no text', { prefix: 5 }, 'prefix']
  ])('Given %s, then it is refused at its member', (_label, body, path) => {
    expect(issuesOf(body).map(([at]) => at)).toEqual([path]);
  });

  test('Given an unknown member, then its name is not in the message', () => {
    const { error } = ifinderFacetValuesBodySchema.safeParse({ zq_secret_member: 1 });
    expect(error.issues.map(issue => issue.message).join(' ')).not.toContain('zq_secret_member');
  });
});

describe('facetValuesConflicts', () => {
  test('Given prefix and node, then one issue at prefix', () => {
    expect(facetValuesConflicts({ prefix: 'hu', node: [] })).toEqual([
      { path: ['prefix'], code: 'custom', message: PREFIX_WITH_NODE_MESSAGE }
    ]);
  });

  test.each([
    ['only a prefix', { prefix: 'hu' }],
    ['only a node', { node: [] }],
    ['neither', {}],
    ['a prefix and a node that is undefined', { prefix: 'hu', node: undefined }],
    ['no object', 'prefix=hu'],
    ['an array', [{ prefix: 'hu', node: [] }]],
    ['null', null]
  ])('Given %s, then no issue', (_label, body) => {
    expect(facetValuesConflicts(body)).toEqual([]);
  });
});

describe('facetIdOfParams', () => {
  test.each(['application.keyword', 'navigationTree', 'creators.keyword', '_source_type'])(
    'Given %p, then it is the facet id',
    facetId => {
      expect(facetIdOfParams({ facetId })).toBe(facetId);
    }
  );

  test.each([
    ['a colon', 'a:b'],
    ['a slash', 'a/b'],
    ['a path', '../x'],
    ['a space', 'a b'],
    ['a leading digit', '1field'],
    ['nothing', ''],
    ['101 characters', `a${'b'.repeat(100)}`],
    ['a wildcard', 'appl*']
  ])('Given an id with %s, then null', (_label, facetId) => {
    expect(facetIdOfParams({ facetId })).toBeNull();
  });

  test('Given no params or no facetId, then null', () => {
    expect(facetIdOfParams(undefined)).toBeNull();
    expect(facetIdOfParams({})).toBeNull();
    expect(facetIdOfParams({ facetId: ['a'] })).toBeNull();
  });
});
