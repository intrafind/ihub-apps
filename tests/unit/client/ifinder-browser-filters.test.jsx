// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The date presets of the filter rail (frontend.md 1.6; review N9): a preset
 * is a range open at the end, counted back from today in the user's time
 * zone. Months and years that land on a day the target month does not have
 * end on that month's last day, never in the month after. A terms group
 * either keeps or leaves out its ticked values (plan S13).
 */
const {
  browserFiltersOf,
  datePresetRange,
  groupExcludesOf,
  hasGroupFilter,
  removeFilterLike,
  setGroupExclude,
  setTreeFilter,
  setTermGroupExclude,
  termGroupFilterOf,
  toggleGroupValue,
  toWireFilters
} = require('../../../client/src/features/ifinder-browser/filters');

/** Local noon of a day, so no time zone moves it to another date. */
const day = (year, month, date) => new Date(year, month - 1, date, 12);

describe('datePresetRange', () => {
  test.each([
    ['1m', day(2026, 3, 31), '2026-02-28'],
    ['1m', day(2028, 3, 31), '2028-02-29'],
    ['1m', day(2026, 5, 31), '2026-04-30'],
    ['3m', day(2026, 5, 31), '2026-02-28'],
    ['1y', day(2028, 2, 29), '2027-02-28'],
    ['12m', day(2028, 2, 29), '2027-02-28']
  ])(
    'Given %s on a day the target month does not have (%s), then the range starts on the last day of that month (%s)',
    (preset, now, from) => {
      expect(datePresetRange(preset, now)).toEqual({ from });
    }
  );

  test.each([
    ['1m', day(2026, 12, 3), '2026-11-03'],
    ['1y', day(2026, 12, 3), '2025-12-03'],
    ['30d', day(2026, 12, 3), '2026-11-03'],
    ['7d', day(2026, 1, 3), '2025-12-27']
  ])('Given %s on %s, then the range starts on %s', (preset, now, from) => {
    expect(datePresetRange(preset, now)).toEqual({ from });
  });

  test('Given a preset the browser does not know, then there is no range', () => {
    expect(datePresetRange('1w', day(2026, 12, 3))).toBeNull();
    expect(datePresetRange(undefined, day(2026, 12, 3))).toBeNull();
  });
});

describe('removeFilterLike (the remedy of FACET_KIND_MISMATCH, plan 4.4)', () => {
  const filters = [
    { facet: 'modificationDate', values: ['2024'] },
    { facet: 'modificationDate', range: { from: '2026-01-01' }, preset: '30d' },
    { facet: 'application.keyword', values: ['PDF'] }
  ];

  test('Given values on a facet, when that filter is named, then it goes and a range on the same facet stays', () => {
    expect(removeFilterLike(filters, { facet: 'modificationDate', values: ['2024'] })).toEqual([
      filters[1],
      filters[2]
    ]);
  });

  test('Given a range on a facet, when that filter is named, then it goes and values on the same facet stay', () => {
    expect(removeFilterLike(filters, { facet: 'modificationDate', range: {} })).toEqual([
      filters[0],
      filters[2]
    ]);
  });

  test('Given a filter list, then it is not changed', () => {
    const copy = JSON.parse(JSON.stringify(filters));
    removeFilterLike(filters, filters[2]);
    expect(filters).toEqual(copy);
  });
});

describe('a facet group that includes or excludes its ticked values (plan S13, decision 2.4-16)', () => {
  const pdf = { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } };
  const source = { facet: 'sourceName.keyword', values: ['Fileshare Recht'] };

  test('Given File type with PDF ticked, when Exclude is chosen, then the same filter leaves PDF out, keeps its place and its label', () => {
    const filters = [pdf, source];
    const excluded = setTermGroupExclude(filters, 'application.keyword', true);
    expect(excluded).toEqual([{ ...pdf, exclude: true }, source]);
    expect(toWireFilters(excluded)[0]).toEqual({
      facet: 'application.keyword',
      values: ['PDF'],
      exclude: true
    });
    expect(groupExcludesOf(excluded, 'application.keyword')).toBe(true);
    expect(filters).toEqual([pdf, source]);
    expect(setTermGroupExclude(excluded, 'application.keyword', false)).toEqual(filters);
  });

  test('Given an excluding group, when a value is ticked, then it is left out too; unticking every value removes the filter, and the next tick includes', () => {
    let filters = setTermGroupExclude([pdf], 'application.keyword', true);
    filters = toggleGroupValue(filters, 'application.keyword', 'Word', 'Word');
    expect(filters).toEqual([
      {
        facet: 'application.keyword',
        values: ['PDF', 'Word'],
        labels: { PDF: 'PDF', Word: 'Word' },
        exclude: true
      }
    ]);
    filters = toggleGroupValue(filters, 'application.keyword', 'PDF');
    filters = toggleGroupValue(filters, 'application.keyword', 'Word');
    expect(filters).toEqual([]);
    expect(groupExcludesOf(filters, 'application.keyword')).toBe(false);
    expect(toggleGroupValue(filters, 'application.keyword', 'PDF', 'PDF')).toEqual([pdf]);
  });

  test('Given a facet without ticked values, or a date or folder filter on it, then the switch changes nothing', () => {
    const range = { facet: 'modificationDate', range: { from: '2025-01-01' } };
    expect(setTermGroupExclude([range], 'modificationDate', true)).toEqual([range]);
    expect(setTermGroupExclude([source], 'application.keyword', true)).toEqual([source]);
  });

  test('Given a stored search with an including and an excluding filter on one facet, then the group shows the including one, and the switch makes them one filter', () => {
    const word = { facet: 'application.keyword', values: ['Word'], exclude: true };
    const filters = [word, source, pdf];
    expect(termGroupFilterOf(filters, 'application.keyword')).toBe(pdf);
    expect(groupExcludesOf(filters, 'application.keyword')).toBe(false);
    expect(setTermGroupExclude(filters, 'application.keyword', true)).toEqual([
      {
        facet: 'application.keyword',
        values: ['Word', 'PDF'],
        labels: { PDF: 'PDF' },
        exclude: true
      },
      source
    ]);
  });
});

describe('group modes: the exclude toggle of a group header (plan S13, decision 2.4-16)', () => {
  const FILE_TYPE = 'application.keyword';
  const FOLDER = 'navigationTree';

  test("Given no filter on a group, then its mode is the toggle's; with a filter, the filter's", () => {
    expect(groupExcludesOf([], FILE_TYPE)).toBe(false);
    expect(groupExcludesOf([], FILE_TYPE, { [FILE_TYPE]: true })).toBe(true);
    expect(
      groupExcludesOf([{ facet: FILE_TYPE, values: ['PDF'] }], FILE_TYPE, { [FILE_TYPE]: true })
    ).toBe(false);
    expect(groupExcludesOf([{ facet: FOLDER, node: ['A'], exclude: true }], FOLDER, {})).toBe(true);
    expect(groupExcludesOf([{ facet: FOLDER, node: ['A'] }], FOLDER, { [FOLDER]: true })).toBe(
      false
    );
  });

  test('Given a group set to exclude before a tick, then the first tick makes an excluding filter', () => {
    expect(toggleGroupValue([], FILE_TYPE, 'PDF', 'PDF', { [FILE_TYPE]: true })).toEqual([
      { facet: FILE_TYPE, values: ['PDF'], labels: { PDF: 'PDF' }, exclude: true }
    ]);
    expect(toggleGroupValue([], FILE_TYPE, 'PDF', 'PDF', { other: true })).toEqual([
      { facet: FILE_TYPE, values: ['PDF'], labels: { PDF: 'PDF' } }
    ]);
  });

  test('Given a folder filter, then setGroupExclude sets and clears exclude and keeps its place; without one it changes nothing', () => {
    const date = { facet: 'modificationDate', range: { from: '2025-01-01' } };
    const filters = [{ facet: FOLDER, node: ['A', 'B'] }, date];
    const excluded = setGroupExclude(filters, FOLDER, true);
    expect(excluded).toEqual([{ facet: FOLDER, node: ['A', 'B'], exclude: true }, date]);
    expect(setGroupExclude(excluded, FOLDER, false)).toEqual(filters);
    expect(setGroupExclude(excluded, FOLDER, true)).toBe(excluded);
    expect(setGroupExclude([date], FOLDER, true)).toEqual([date]);
  });

  test('Given a terms group, then setGroupExclude merges as setTermGroupExclude does', () => {
    const filters = [
      { facet: FILE_TYPE, values: ['PDF'], labels: { PDF: 'PDF' } },
      { facet: FILE_TYPE, values: ['Word'], labels: { Word: 'Word' }, exclude: true }
    ];
    expect(setGroupExclude(filters, FILE_TYPE, true)).toEqual(
      setTermGroupExclude(filters, FILE_TYPE, true)
    );
  });

  test('Given filters, then hasGroupFilter is true for ticked values or a folder, not for a range', () => {
    expect(hasGroupFilter([{ facet: FILE_TYPE, values: ['PDF'] }], FILE_TYPE)).toBe(true);
    expect(hasGroupFilter([{ facet: FOLDER, node: ['A'] }], FOLDER)).toBe(true);
    expect(hasGroupFilter([{ facet: 'd', range: { from: '2025-01-01' } }], 'd')).toBe(false);
    expect(hasGroupFilter([], FILE_TYPE)).toBe(false);
  });

  test('Given a folder chosen in an excluding group, then setTreeFilter carries exclude; a stored folder keeps only exclude: true', () => {
    expect(setTreeFilter([], FOLDER, ['A'], { exclude: true })).toEqual([
      { facet: FOLDER, node: ['A'], exclude: true }
    ]);
    expect(setTreeFilter([{ facet: FOLDER, node: ['A'], exclude: true }], FOLDER, null)).toEqual(
      []
    );
    expect(
      browserFiltersOf([
        { facet: FOLDER, node: ['A'], exclude: true },
        { facet: 'other', node: ['B'], exclude: 'yes' }
      ])
    ).toEqual([
      { facet: FOLDER, node: ['A'], exclude: true },
      { facet: 'other', node: ['B'] }
    ]);
  });
});
