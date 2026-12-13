// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  buildItemChanges,
  draftFromItem,
  isEditableItem,
  isSavedSearchItem,
  itemWeightOf,
  sameRefValue
} from '../../../client/src/features/projects/utils/projectItems';

describe('editing an item', () => {
  const url = { kind: 'url', name: 'Docs', ref: { url: 'https://a.example', maxContentLength: 9 } };

  test('only a web page and an iHub page have a reference the edit dialog changes', () => {
    for (const kind of ['url', 'page']) {
      expect(isEditableItem({ kind })).toBe(true);
    }
    // A linked iFinder document keeps its reference (S6c): rename and remove only.
    // A saved iFinder search is edited in the iFinder browser ("Edit search", S7).
    for (const kind of [
      'upload',
      'office365',
      'project-item',
      'ifinder-document',
      'ifinder-query',
      undefined
    ]) {
      expect(isEditableItem({ kind })).toBe(false);
    }
    expect(isEditableItem(null)).toBe(false);
    expect(isSavedSearchItem({ kind: 'ifinder-query' })).toBe(true);
    expect(isSavedSearchItem({ kind: 'ifinder-document' })).toBe(false);
    expect(isSavedSearchItem(null)).toBe(false);
  });

  test('an untouched draft changes nothing', () => {
    expect(buildItemChanges(url, draftFromItem(url))).toEqual({ changes: null, error: null });
  });

  test('a new address is sent with the limits the dialog does not show', () => {
    const draft = { ...draftFromItem(url), url: ' https://b.example ' };
    expect(buildItemChanges(url, draft).changes).toEqual({
      ref: { url: 'https://b.example', maxContentLength: 9 }
    });
  });

  test('a new name is sent alone, a cleared name is ignored', () => {
    expect(buildItemChanges(url, { ...draftFromItem(url), name: 'Handbook' }).changes).toEqual({
      name: 'Handbook'
    });
    expect(buildItemChanges(url, { ...draftFromItem(url), name: '  ' }).changes).toBeNull();
  });

  test('the For the AI setting is sent when it changed', () => {
    const draft = draftFromItem(url);
    expect(draft.aiAccess).toBe('normal');
    expect(buildItemChanges(url, { ...draft, aiAccess: 'pinned' }).changes).toEqual({
      pinned: true,
      excludedFromAi: false
    });
    expect(buildItemChanges(url, { ...draft, aiAccess: 'excluded' }).changes).toEqual({
      pinned: false,
      excludedFromAi: true
    });
    const pinned = { ...url, pinned: true };
    expect(buildItemChanges(pinned, draftFromItem(pinned))).toEqual({ changes: null, error: null });
    expect(
      buildItemChanges(pinned, { ...draftFromItem(pinned), aiAccess: 'normal' }).changes
    ).toEqual({ pinned: false, excludedFromAi: false });
  });

  test('an upload is edited for its name and For the AI setting only', () => {
    const upload = { kind: 'upload', name: 'Notes', ref: { fileName: 'notes.txt' } };
    expect(buildItemChanges(upload, draftFromItem(upload))).toEqual({ changes: null, error: null });
    expect(
      buildItemChanges(upload, {
        ...draftFromItem(upload),
        name: 'Meeting notes',
        aiAccess: 'excluded'
      }).changes
    ).toEqual({ name: 'Meeting notes', pinned: false, excludedFromAi: true });
  });

  test('an invalid address is refused with a code', () => {
    expect(buildItemChanges(url, { ...draftFromItem(url), url: 'ftp://x' }).error).toBe(
      'urlInvalid'
    );
  });

  describe('a saved iFinder search (S7)', () => {
    const search = {
      kind: 'ifinder-query',
      name: 'Contracts in PDF',
      ref: {
        query: '*',
        searchProfile: 'contracts',
        maxResults: 20,
        filters: [
          { facet: 'application.keyword', values: ['PDF', 'Word'] },
          { facet: 'modificationDate', range: { from: '2025-01-01' } }
        ],
        sort: '-modificationDate'
      }
    };

    test('the edit dialog changes its name and For the AI setting, never its search', () => {
      expect(buildItemChanges(search, draftFromItem(search))).toEqual({
        changes: null,
        error: null
      });
      // Fields of the old query picker are not read any more.
      expect(
        buildItemChanges(search, { ...draftFromItem(search), query: 'other', searchProfile: 'hr' })
      ).toEqual({ changes: null, error: null });
      expect(
        buildItemChanges(search, { ...draftFromItem(search), name: 'PDFs', aiAccess: 'pinned' })
          .changes
      ).toEqual({ name: 'PDFs', pinned: true, excludedFromAi: false });
    });

    test('Given the browser saves it unchanged, then nothing is sent (filters compared member by member)', () => {
      // A copy with other array objects and another key order: equal, so no change.
      const same = {
        sort: '-modificationDate',
        filters: [
          { values: ['PDF', 'Word'], facet: 'application.keyword' },
          { range: { from: '2025-01-01' }, facet: 'modificationDate' }
        ],
        maxResults: 20,
        searchProfile: 'contracts',
        query: '*'
      };
      expect(buildItemChanges(search, { name: search.name, searchRef: same })).toEqual({
        changes: null,
        error: null
      });
    });

    test('Given the browser changes a filter or the count, then the whole reference is sent', () => {
      const wider = {
        ...search.ref,
        filters: [{ facet: 'application.keyword', values: ['PDF', 'Word', 'Excel'] }]
      };
      expect(buildItemChanges(search, { name: search.name, searchRef: wider }).changes).toEqual({
        ref: wider
      });
      const more = { ...search.ref, maxResults: 50 };
      expect(buildItemChanges(search, { name: 'PDFs', searchRef: more }).changes).toEqual({
        name: 'PDFs',
        ref: more
      });
      // The order of the values is part of the search: a change.
      const reordered = {
        ...search.ref,
        filters: [search.ref.filters[1], search.ref.filters[0]]
      };
      expect(buildItemChanges(search, { searchRef: reordered }).changes).toEqual({
        ref: reordered
      });
    });

    test('a saved search weighs its maxResults, 10 without one; every other item one (D-4)', () => {
      expect(itemWeightOf(search)).toBe(20);
      expect(itemWeightOf({ kind: 'ifinder-query', ref: { query: 'x' } })).toBe(10);
      expect(itemWeightOf(url)).toBe(1);
      expect(itemWeightOf(null)).toBe(1);
    });
  });

  test('reference values are equal member by member, whatever the order of the keys', () => {
    expect(sameRefValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameRefValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    // A member set to undefined is no member.
    expect(sameRefValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameRefValue([1, 2], [2, 1])).toBe(false);
    expect(sameRefValue({ a: [1] }, { a: 1 })).toBe(false);
    expect(sameRefValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameRefValue(null, {})).toBe(false);
  });

  test('a page keeps its language until another is picked', () => {
    const page = { kind: 'page', name: 'FAQ', ref: { pageId: 'faq', language: 'en' } };
    expect(buildItemChanges(page, draftFromItem(page)).changes).toBeNull();
    expect(buildItemChanges(page, { ...draftFromItem(page), language: 'de' }).changes).toEqual({
      ref: { pageId: 'faq', language: 'de' }
    });
  });
});
