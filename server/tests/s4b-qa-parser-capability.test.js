// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S4b QA: the parser of iFinder's `getfacetentries` answer, `complete`, and
 * the per-installation record behind E1's `capabilities.tree`
 * (`server/services/integrations/iFinderFacetEntries.js`), where
 * `iFinderFacetEntries.test.js` leaves gaps:
 *
 * - `count`: every string iFinder never writes (`Facet.toMap` writes
 *   `String.valueOf(long)`) and every type that is no string is refused; a
 *   leading zero is still digits; the safe-integer edge exactly;
 * - `term`: every type that is no string, U+001F anywhere, and the levels the
 *   parser leaves out (counted in `dropped`) instead of refusing the answer;
 * - blocks: two blocks of the facet (the first is read, never the second in
 *   its place), extra keys, a facet name that differs in case or by a blank,
 *   and the active-filter entry of `FacetHitsHandler.java:100-119`
 *   (`{ count: "", term: <full path> }`, only on iFinder's raw path), which is
 *   refused rather than shown;
 * - `complete` at `limit - 1`, `limit` and `limit + 1`;
 * - the capability record: trailing slashes, path, eviction of exactly the
 *   oldest of 16, a repeated failure moving to the end, a success freeing its
 *   slot, the window counted from the last failure, the clock edges that tell
 *   10 minutes from 10 seconds, and the reset through
 *   `iFinderSearchProfiles.onReset`.
 *
 * Time is passed as the `now` argument: no fake timers.
 */
const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const {
  MAX_TRACKED_INSTALLATIONS,
  TREE_UNAVAILABLE_MS,
  isLevelComplete,
  isTreeAvailable,
  parseFacetEntries,
  recordTreeOutcome,
  resetTreeAvailability
} = await import('../services/integrations/iFinderFacetEntries.js');
const { IFinderError } = await import('../services/integrations/ifinder/IFinderError.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { FOLDER_FACET } = await import('./helpers/ifinderFolderCorpus.js');

afterAll(() => h.close());

const SEP = '\u001F';

/** The facet's block as `FacetHitsHandler.facetToMap` writes it. */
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
const answerOf = (...blocks) => ({ results: blocks, systemData: { version: '6.9.0' } });
const parse = (payload, node = ['Wiki']) =>
  parseFacetEntries(payload, { facet: FOLDER_FACET, node });

/** `read` when the parser reads the answer, else the error kind it throws. */
function verdictOf(payload) {
  try {
    parse(payload);
  } catch (error) {
    return error instanceof IFinderError ? error.kind : `not an IFinderError: ${error}`;
  }
  return 'read';
}

describe('parseFacetEntries: count', () => {
  test.each([
    ['0', 0],
    ['7', 7],
    ['01', 1],
    ['007', 7],
    [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER]
  ])('Given count %j, then the child is read with the count %d', (count, expected) => {
    const level = parse(answerOf(blockOf([{ term: 'PSO', count }])));
    expect(level).toEqual({ items: [{ value: 'PSO', label: 'PSO', count: expected }], dropped: 0 });
  });

  test.each([
    ['an exponent', '1e3'],
    ['a leading blank', ' 1'],
    ['a trailing blank', '1 '],
    ['a plus sign', '+1'],
    ['a minus sign', '-1'],
    ['the empty string', ''],
    ['a hexadecimal number', '0x10'],
    ['a digit separator', '1_000'],
    ['a thousands separator', '1,000'],
    ['a decimal point', '1.0'],
    ['NaN', 'NaN'],
    ['Infinity', 'Infinity'],
    ['Arabic-Indic digits', '\u0661\u0662'],
    ['a fullwidth digit', '\uFF11'],
    ['one past the largest safe integer', '9007199254740992'],
    ['a number', 1],
    ['null', null],
    ['true', true],
    ['a list', ['1']],
    ['an object', { value: '1' }]
  ])('Given a count that is %s, then the whole answer is refused (kind shape)', (_, count) => {
    expect(verdictOf(answerOf(blockOf([{ term: 'PSO', count }])))).toBe('shape');
  });

  test('Given an entry without a count, then the whole answer is refused (kind shape)', () => {
    expect(verdictOf(answerOf(blockOf([{ term: 'PSO' }])))).toBe('shape');
  });

  test('Given one bad count after good entries, then nothing of the level is answered: the answer is refused as a whole', () => {
    const payload = answerOf(
      blockOf([
        { term: 'PSO', count: '30' },
        { term: 'HR', count: '-1' }
      ])
    );
    expect(verdictOf(payload)).toBe('shape');
  });
});

describe('parseFacetEntries: term', () => {
  test.each([
    ['null', null],
    ['a number', 7],
    ['an object', { term: 'PSO' }],
    ['a list', ['PSO']],
    ['true', true]
  ])('Given a term that is %s, then the whole answer is refused (kind shape)', (_, term) => {
    expect(verdictOf(answerOf(blockOf([{ term, count: '1' }])))).toBe('shape');
  });

  test('Given an entry without a term, then the whole answer is refused (kind shape)', () => {
    expect(verdictOf(answerOf(blockOf([{ count: '1' }])))).toBe('shape');
  });

  test.each([
    ['U+001F alone', SEP],
    ['U+001F at the start', `${SEP}PSO`],
    ['U+001F at the end', `PSO${SEP}`],
    ['U+001F between levels', `Wiki${SEP}PSO`]
  ])('Given a term with %s, then the whole answer is refused: a term is one level', (_, term) => {
    expect(verdictOf(answerOf(blockOf([{ term, count: '1' }])))).toBe('shape');
  });

  test.each([
    ['empty', ''],
    ['blank', '   '],
    ['a no-break space only', '\u00A0'],
    ['U+001E (iFinder marks a raw backslash with it)', 'PSO\u001E'],
    ['a zero-width space', 'P\u200BSO'],
    ['a right-to-left override', 'Rechnung\u202Efdp.exe'],
    ['a lone surrogate', 'PSO\uD800'],
    ['a variation selector', 'PSO\uFE0F'],
    ['501 characters', 'a'.repeat(501)]
  ])(
    'Given a term that is %s, then that child is left out and counted in dropped, and the others are read',
    (_, term) => {
      const level = parse(
        answerOf(
          blockOf([
            { term: 'PSO', count: '30' },
            { term, count: '5' },
            { term: 'HR', count: '10' }
          ])
        )
      );
      expect(level).toEqual({
        items: [
          { value: 'PSO', label: 'PSO', count: 30 },
          { value: 'HR', label: 'HR', count: 10 }
        ],
        dropped: 1
      });
    }
  );

  test('Given a term in its decomposed (NFD) form, then the value is sent back exactly as iFinder sent it, not normalised', () => {
    const decomposed = 'Vertra\u0308ge';
    const [child] = parse(answerOf(blockOf([{ term: decomposed, count: '3' }]))).items;
    expect(child.value).toBe(decomposed);
    expect(child.value).not.toBe(decomposed.normalize('NFC'));
  });

  test('Given brackets, U+001F look-alikes in text, quotes and operators in a term, then the value is the term exactly', () => {
    const terms = [']', '[', '][', '"x"', '++a', '--a', '%1F', '%00', 'a&b=c#d', '\\', '\\,'];
    const level = parse(answerOf(blockOf(terms.map(term => ({ term, count: '1' })))));
    expect(level.dropped).toBe(0);
    expect(level.items.map(child => child.value)).toEqual(terms);
  });

  test('Given each child, then it holds value, label and count only (no path, no hasMore, nothing iFinder adds)', () => {
    const level = parse(
      answerOf(blockOf([{ term: 'PSO', count: '30', path: 'Wiki\u001FPSO', hasChildren: true }]))
    );
    expect(level.items).toEqual([{ value: 'PSO', label: 'PSO', count: 30 }]);
  });
});

describe('parseFacetEntries: blocks', () => {
  test('Given two blocks of the facet, then the first is read and the second never in its place', () => {
    const first = blockOf([{ term: 'Erster', count: '1' }]);
    const second = blockOf([{ term: 'Zweiter', count: '2' }]);
    expect(parse(answerOf(first, second)).items.map(child => child.value)).toEqual(['Erster']);
    // A broken second block does not matter: it is not read.
    expect(
      parse(answerOf(first, blockOf('garbage', { hierarchical: false }))).items.map(c => c.value)
    ).toEqual(['Erster']);
  });

  test('Given two blocks of the facet whose first is no folder block, then the answer is refused: the second does not stand in for it', () => {
    const broken = blockOf([{ term: 'Erster', count: '1' }], { hierarchical: false });
    const good = blockOf([{ term: 'Zweiter', count: '2' }]);
    expect(verdictOf(answerOf(broken, good))).toBe('shape');
  });

  test.each([
    ['in another case', 'NavigationTree'],
    ['with a trailing blank', `${FOLDER_FACET} `],
    ['with a prefix', `x${FOLDER_FACET}`]
  ])(
    'Given only a block whose facet name is the facet %s, then it is not the facet: no children',
    (_, facetname) => {
      expect(parse(answerOf(blockOf([{ term: 'Fremd', count: '9' }], { facetname })))).toEqual({
        items: [],
        dropped: 0
      });
    }
  );

  test('Given extra members on the answer, the block and an entry, then the level is read', () => {
    const payload = {
      ...answerOf(blockOf([{ term: 'PSO', count: '30', extra: { a: 1 } }], { newMember: [1] })),
      hits: [],
      unknown: 'x'
    };
    expect(parse(payload).items).toEqual([{ value: 'PSO', label: 'PSO', count: 30 }]);
  });

  test("Given another facet's block with iFinder's -1 count of a missing active value (FacetHitsHandler addIfNotPresent), then it is not read and the facet's own block is", () => {
    const terms = {
      ...blockOf([{ term: 'Gesucht', count: '-1' }]),
      facetname: 'application.keyword',
      hierarchical: false
    };
    expect(
      parse(answerOf(terms, blockOf([{ term: 'PSO', count: '30' }]))).items.map(c => c.value)
    ).toEqual(['PSO']);
  });

  test("Given iFinder's active-filter entry of its raw path (count empty, term the full path), then the answer is refused, never shown as a child", () => {
    const payload = answerOf(blockOf([{ count: '', term: `Wiki${SEP}PSO` }], { hasMore: true }));
    expect(verdictOf(payload)).toBe('shape');
  });

  test.each([
    ['null', null],
    ['a string', 'x'],
    ['a number', 0]
  ])('Given results that are %s, then the answer is refused (kind shape)', (_, results) => {
    expect(verdictOf({ results })).toBe('shape');
  });

  test('Given a block whose facet name is a number, then the answer is refused (kind shape)', () => {
    expect(verdictOf(answerOf(blockOf([]), { facetname: 7, facets: [] }))).toBe('shape');
  });

  test('Given the facet block with no entries, then no children and nothing dropped', () => {
    expect(parse(answerOf(blockOf([])))).toEqual({ items: [], dropped: 0 });
  });
});

describe('complete at the edges of limit', () => {
  const level = (count, dropped = 0) => ({
    items: Array.from({ length: count }, (_, index) => ({
      value: `L${index}`,
      label: `L${index}`,
      count: 1
    })),
    dropped
  });

  test.each([
    [19, 0, 20, true],
    [20, 0, 20, false],
    [21, 0, 20, false],
    [0, 0, 1, true],
    [1, 0, 1, false],
    [3, 1, 20, false],
    [0, 1, 20, false]
  ])(
    'Given %d children and %d dropped with limit %d, then complete is %s',
    (count, dropped, limit, expected) => {
      expect(isLevelComplete(level(count, dropped), limit)).toBe(expected);
    }
  );
});

describe('the capability record (E1 capabilities.tree)', () => {
  const T0 = Date.UTC(2026, 11, 4, 9, 0, 0);
  const MINUTE = 60_000;
  const url = index => `https://ifinder-${index}.example.com`;

  beforeEach(() => resetTreeAvailability());
  afterAll(() => resetTreeAvailability());

  test('Given the ten-minute window, then the constant is ten minutes', () => {
    expect(TREE_UNAVAILABLE_MS).toBe(10 * MINUTE);
  });

  test('Given a failure, then the folder view stays hidden after 10 seconds, after 1 minute and after 9 minutes 59 seconds, and is back at 10 minutes', () => {
    recordTreeOutcome(url(0), false, T0);
    for (const later of [10_000, MINUTE, 9 * MINUTE + 59_000, 10 * MINUTE - 1]) {
      expect(isTreeAvailable(url(0), T0 + later)).toBe(false);
    }
    expect(isTreeAvailable(url(0), T0 + 10 * MINUTE)).toBe(true);
  });

  test('Given a second failure five minutes after the first, then the window counts from the second', () => {
    recordTreeOutcome(url(0), false, T0);
    recordTreeOutcome(url(0), false, T0 + 5 * MINUTE);
    expect(isTreeAvailable(url(0), T0 + 10 * MINUTE)).toBe(false);
    expect(isTreeAvailable(url(0), T0 + 15 * MINUTE - 1)).toBe(false);
    expect(isTreeAvailable(url(0), T0 + 15 * MINUTE)).toBe(true);
  });

  test('Given a failure recorded with trailing slashes, then the base URL with one, two or no trailing slash is the same installation', () => {
    recordTreeOutcome('https://ifinder.example.com/ifinder//', false, T0);
    for (const variant of [
      'https://ifinder.example.com/ifinder',
      'https://ifinder.example.com/ifinder/',
      'https://ifinder.example.com/ifinder///'
    ]) {
      expect(isTreeAvailable(variant, T0 + 1)).toBe(false);
    }
  });

  test('Given a failure of one path or host, then another path, another host and another port are other installations', () => {
    recordTreeOutcome('https://ifinder.example.com/a', false, T0);
    expect(isTreeAvailable('https://ifinder.example.com/b', T0 + 1)).toBe(true);
    expect(isTreeAvailable('https://ifinder.example.com', T0 + 1)).toBe(true);
    expect(isTreeAvailable('https://other.example.com/a', T0 + 1)).toBe(true);
    expect(isTreeAvailable('https://ifinder.example.com:8443/a', T0 + 1)).toBe(true);
  });

  test('Given two installations, then a success of one does not clear the other, and a failure of one does not hide the other', () => {
    recordTreeOutcome(url(0), false, T0);
    recordTreeOutcome(url(1), true, T0);
    expect(isTreeAvailable(url(0), T0 + 1)).toBe(false);
    expect(isTreeAvailable(url(1), T0 + 1)).toBe(true);
  });

  test(`Given exactly ${MAX_TRACKED_INSTALLATIONS} failing installations, then all are remembered; a ${MAX_TRACKED_INSTALLATIONS + 1}th drops exactly the oldest`, () => {
    for (let index = 0; index < MAX_TRACKED_INSTALLATIONS; index++) {
      recordTreeOutcome(url(index), false, T0 + index);
    }
    for (let index = 0; index < MAX_TRACKED_INSTALLATIONS; index++) {
      expect(isTreeAvailable(url(index), T0 + 100)).toBe(false);
    }
    recordTreeOutcome(url(MAX_TRACKED_INSTALLATIONS), false, T0 + 100);
    expect(isTreeAvailable(url(0), T0 + 101)).toBe(true);
    for (let index = 1; index <= MAX_TRACKED_INSTALLATIONS; index++) {
      expect(isTreeAvailable(url(index), T0 + 101)).toBe(false);
    }
  });

  test('Given the oldest installation fails again before the record is full, then it moves to the end and the next oldest is dropped instead', () => {
    for (let index = 0; index < MAX_TRACKED_INSTALLATIONS; index++) {
      recordTreeOutcome(url(index), false, T0);
    }
    recordTreeOutcome(url(0), false, T0 + 1);
    recordTreeOutcome(url(MAX_TRACKED_INSTALLATIONS), false, T0 + 2);
    expect(isTreeAvailable(url(0), T0 + 3)).toBe(false);
    expect(isTreeAvailable(url(1), T0 + 3)).toBe(true);
  });

  test('Given a success of one of 16 remembered installations, then its slot is free and the next failure drops nobody', () => {
    for (let index = 0; index < MAX_TRACKED_INSTALLATIONS; index++) {
      recordTreeOutcome(url(index), false, T0);
    }
    recordTreeOutcome(url(5), true, T0 + 1);
    recordTreeOutcome(url(MAX_TRACKED_INSTALLATIONS), false, T0 + 2);
    expect(isTreeAvailable(url(5), T0 + 3)).toBe(true);
    for (const index of [0, 1, 4, 6, MAX_TRACKED_INSTALLATIONS]) {
      expect(isTreeAvailable(url(index), T0 + 3)).toBe(false);
    }
  });

  test('Given a full record, when the configuration is reloaded (iFinderSearchProfiles.reset), then every installation offers the folder view again', () => {
    for (let index = 0; index < MAX_TRACKED_INSTALLATIONS; index++) {
      recordTreeOutcome(url(index), false, T0);
    }
    iFinderSearchProfiles.reset();
    for (let index = 0; index < MAX_TRACKED_INSTALLATIONS; index++) {
      expect(isTreeAvailable(url(index), T0 + 1)).toBe(true);
    }
  });

  test('Given the record functions, then they take an installation and a time, never a user', () => {
    // Nothing is keyed by user: neither function has a user parameter.
    expect(recordTreeOutcome.length).toBeLessThanOrEqual(2);
    expect(isTreeAvailable.length).toBeLessThanOrEqual(1);
  });
});
