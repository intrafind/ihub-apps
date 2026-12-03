// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Edge cases of the stored selection (plan decision 10, controls C35/C36;
 * frontend.md 1.5) that `ifinder-browser-selection.test.jsx` does not reach:
 *
 * - expiry at the 8-hour boundary and a `savedAt` from the future;
 * - unreadable values (corrupted JSON, wrong shapes, another version): never
 *   offered, removed, and nothing throws;
 * - a title someone else put into storage is never shown: titles come from E3
 *   only;
 * - stored lists with duplicates, invalid ids and more than 200 entries;
 * - user and destination changes with a throttled write still pending;
 * - storage that refuses listing, a quota error followed by room again, and the
 *   last tick before unmount;
 * - a failed restore keeps the offer and changes nothing.
 * - a restore that outlives its user or destination, and a restore answer
 *   that names a document twice.
 */
import { act, renderHook } from '@testing-library/react';

jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const { useSelection } = require('../../../client/src/features/ifinder-browser/hooks/useSelection');
const {
  readSelection,
  removeOtherUsersSelections,
  selectionKey,
  writeSelection
} = require('../../../client/src/features/ifinder-browser/selectionStorage');
const {
  SELECTION_CAP,
  SELECTION_MAX_AGE_MS
} = require('../../../client/src/features/ifinder-browser/config');
const { normalizeHit } = require('../../../client/src/features/ifinder-browser/contract');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

const HITS = loadFixture('search-page1').items.map(normalizeHit);
const DESTINATION = 'project:prj_1';
const KEY_A = selectionKey('user-a', DESTINATION);
const LISTING = {
  items: [{ id: 'contracts', name: 'Verträge (SharePoint)', isDefault: true }],
  defaultProfile: 'contracts',
  fixed: false,
  hint: null
};
const NOW = Date.parse('2026-12-03T09:00:00Z');

const flush = () => act(async () => {});

function renderSelection(props = {}) {
  return renderHook(current => useSelection(current), {
    initialProps: { userId: 'user-a', destinationKey: DESTINATION, room: null, ...props }
  });
}

/** A stored value as the browser writes it, with `overrides`. */
function storedValue(overrides = {}) {
  return {
    v: 1,
    userId: 'user-a',
    savedAt: NOW,
    entries: [{ documentId: HITS[1].documentId, profile: 'contracts' }],
    ...overrides
  };
}

beforeEach(() => {
  api.__control.reset();
  sessionStorage.clear();
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('expiry', () => {
  test('Given a selection saved exactly 8 hours ago, then it is still offered', () => {
    sessionStorage.setItem(KEY_A, JSON.stringify(storedValue({ savedAt: NOW })));
    jest.setSystemTime(NOW + SELECTION_MAX_AGE_MS);
    const { result } = renderSelection();
    expect(result.current.restoreOffer).toEqual({ count: 1 });
  });

  test('Given a selection saved 8 hours and 1 ms ago, then it is not offered and its key is removed', () => {
    sessionStorage.setItem(KEY_A, JSON.stringify(storedValue({ savedAt: NOW })));
    jest.setSystemTime(NOW + SELECTION_MAX_AGE_MS + 1);
    const { result } = renderSelection();
    expect(result.current.restoreOffer).toBeNull();
    expect(sessionStorage.getItem(KEY_A)).toBeNull();
  });

  test('Given a savedAt in the future (a clock set back, or a forged value), then it is not offered and removed', () => {
    sessionStorage.setItem(KEY_A, JSON.stringify(storedValue({ savedAt: NOW + 60_000 })));
    const { result } = renderSelection();
    expect(result.current.restoreOffer).toBeNull();
    expect(sessionStorage.getItem(KEY_A)).toBeNull();
  });
});

describe('unreadable stored values', () => {
  test.each([
    ['corrupted JSON', '{"v":1,"userId":"user-a",'],
    ['plain text', 'not json at all'],
    ['JSON null', 'null'],
    ['a JSON array', '[{"documentId":"x"}]'],
    ['a JSON number', '42'],
    ['a JSON string', '"user-a"'],
    ['version 2', JSON.stringify(storedValue({ v: 2 }))],
    ['version as a string', JSON.stringify(storedValue({ v: '1' }))],
    ['no userId', JSON.stringify(storedValue({ userId: undefined }))],
    ['savedAt as a string', JSON.stringify(storedValue({ savedAt: String(NOW) }))],
    ['savedAt missing', JSON.stringify(storedValue({ savedAt: undefined }))],
    ['entries as an object', JSON.stringify(storedValue({ entries: { 0: 'x' } }))],
    ['entries missing', JSON.stringify(storedValue({ entries: undefined }))]
  ])(
    'Given %s under the key, then nothing is offered, the key is removed and nothing throws',
    (_name, raw) => {
      sessionStorage.setItem(KEY_A, raw);
      let rendered;
      expect(() => {
        rendered = renderSelection();
      }).not.toThrow();
      expect(rendered.result.current.restoreOffer).toBeNull();
      expect(rendered.result.current.count).toBe(0);
      expect(sessionStorage.getItem(KEY_A)).toBeNull();
    }
  );

  test.each([
    ['corrupted JSON', '{"v":1,'],
    ['another version', JSON.stringify(storedValue({ v: 2 }))],
    ['an expired value', JSON.stringify(storedValue({ savedAt: NOW - SELECTION_MAX_AGE_MS - 1 }))]
  ])(
    'Given %s, when readSelection reads it directly, then it returns null and removes the key itself',
    (_name, raw) => {
      sessionStorage.setItem(KEY_A, raw);
      expect(readSelection(sessionStorage, 'user-a', DESTINATION, NOW)).toBeNull();
      expect(sessionStorage.getItem(KEY_A)).toBeNull();
    }
  );

  test('Given corrupted JSON under the key, when the user ticks a hit, then the new selection is stored in its place', () => {
    sessionStorage.setItem(KEY_A, '{oops');
    const { result } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(JSON.parse(sessionStorage.getItem(KEY_A)).entries).toEqual([
      { documentId: HITS[1].documentId, profile: 'contracts' }
    ]);
  });

  test('Given a stored list whose every entry is invalid, then nothing is offered', () => {
    sessionStorage.setItem(
      KEY_A,
      JSON.stringify(
        storedValue({
          entries: [
            null,
            'doc-1',
            42,
            { documentId: '' },
            { documentId: 7 },
            { documentId: 'x'.repeat(1025) },
            { profile: 'contracts' }
          ]
        })
      )
    );
    const { result } = renderSelection();
    expect(result.current.restoreOffer).toBeNull();
  });

  test('Given a stored list with duplicates, invalid entries and more than 200 entries, then at most 200 distinct valid ids are offered', () => {
    const entries = [
      { documentId: 'dup', profile: 'contracts' },
      { documentId: 'dup', profile: 'offers' },
      { documentId: 'x'.repeat(1025), profile: 'contracts' },
      { documentId: 'x'.repeat(1024), profile: 'contracts' },
      ...Array.from({ length: 250 }, (_, index) => ({ documentId: `doc-${index}`, profile: 7 }))
    ];
    sessionStorage.setItem(KEY_A, JSON.stringify(storedValue({ entries })));
    const read = readSelection(sessionStorage, 'user-a', DESTINATION, NOW);
    expect(read.entries.length).toBeLessThanOrEqual(SELECTION_CAP);
    expect(new Set(read.entries.map(entry => entry.documentId)).size).toBe(read.entries.length);
    expect(read.entries[0]).toEqual({ documentId: 'dup', profile: 'contracts' });
    expect(read.entries.some(entry => entry.documentId.length > 1024)).toBe(false);
    expect(read.entries.find(entry => entry.documentId === 'doc-0')).toEqual({
      documentId: 'doc-0',
      profile: null
    });
  });
});

describe('a title in storage is never shown', () => {
  const PLANTED = 'Geheimvertrag Übernahme 2026';

  function plantTitle() {
    sessionStorage.setItem(
      KEY_A,
      JSON.stringify(
        storedValue({
          entries: [
            { documentId: HITS[1].documentId, profile: 'contracts', title: PLANTED },
            { documentId: 'revoked-doc', profile: 'contracts', title: PLANTED, fileName: PLANTED }
          ]
        })
      )
    );
  }

  test('Given stored entries that carry a title, then reading them gives ids and profiles only', () => {
    plantTitle();
    const read = readSelection(sessionStorage, 'user-a', DESTINATION, NOW);
    expect(read.entries).toEqual([
      { documentId: HITS[1].documentId, profile: 'contracts' },
      { documentId: 'revoked-doc', profile: 'contracts' }
    ]);
    expect(JSON.stringify(read)).not.toContain(PLANTED);
  });

  test('Given stored entries with a planted title, when restored, then the titles come from E3 and the planted one appears nowhere', async () => {
    plantTitle();
    api.__control.resolveNext('searchIFinderDocuments', {
      ...loadFixture('search-page1'),
      items: [loadFixture('search-page1').items[1]],
      nextCursor: null,
      total: 1
    });
    const { result } = renderSelection();
    expect(result.current.restoreOffer).toEqual({ count: 2 });
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome).toMatchObject({ restored: 1, unavailable: 1 });
    expect(result.current.entries.map(entry => entry.title)).toEqual([HITS[1].title]);
    expect(JSON.stringify(result.current)).not.toContain(PLANTED);
    act(() => jest.advanceTimersByTime(600));
    expect(sessionStorage.getItem(KEY_A)).not.toContain(PLANTED);
  });

  test('Given E3 returns an id that was not asked for, then it is not selected', async () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: HITS[1].documentId, profile: 'contracts' }
    ]);
    api.__control.resolveNext('searchIFinderDocuments', {
      ...loadFixture('search-page1'),
      items: loadFixture('search-page1').items.slice(1, 4),
      nextCursor: null,
      total: 3
    });
    const { result } = renderSelection();
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome).toMatchObject({ restored: 1, unavailable: 0 });
    expect(result.current.entries.map(entry => entry.documentId)).toEqual([HITS[1].documentId]);
  });
});

describe('restore that fails or is limited', () => {
  test('Given E3 fails with 503, then nothing is selected, the offer stays, the error is the browser error and the stored value is unchanged', async () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: HITS[1].documentId, profile: 'contracts' }
    ]);
    const before = sessionStorage.getItem(KEY_A);
    api.__control.rejectNext('searchIFinderDocuments', 'service-unavailable');
    const { result } = renderSelection();
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome.restored).toBe(0);
    expect(outcome.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
    expect(outcome.error).not.toHaveProperty('message');
    expect(result.current.restoreOffer).toEqual({ count: 1 });
    expect(result.current.count).toBe(0);
    act(() => jest.advanceTimersByTime(600));
    expect(sessionStorage.getItem(KEY_A)).toBe(before);
  });

  test('Given a stored entry without a profile, when restored, then it is asked for in the listing default profile', async () => {
    sessionStorage.setItem(
      KEY_A,
      JSON.stringify(storedValue({ entries: [{ documentId: HITS[1].documentId }] }))
    );
    const { result } = renderSelection();
    await act(async () => {
      await result.current.acceptRestore({ listing: LISTING });
    });
    expect(api.searchIFinderDocuments.mock.calls[0][0]).toMatchObject({
      profileId: 'contracts',
      documentIds: [HITS[1].documentId]
    });
  });

  test('Given no offer, when acceptRestore runs, then nothing is asked', async () => {
    const { result } = renderSelection();
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome).toEqual({
      restored: 0,
      unavailable: 0,
      droppedProfiles: 0,
      refusedForRoom: 0,
      error: null,
      cancelled: false
    });
    expect(api.searchIFinderDocuments).not.toHaveBeenCalled();
  });

  test('Given room for 1 and 3 stored documents that all come back, then 1 is restored and the selection never exceeds the room', async () => {
    writeSelection(
      sessionStorage,
      'user-a',
      DESTINATION,
      HITS.slice(1, 4).map(hit => ({ documentId: hit.documentId, profile: 'contracts' }))
    );
    const { result } = renderSelection({ room: { remaining: 1 } });
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome.restored).toBe(1);
    expect(result.current.count).toBe(1);
    expect(result.current.remaining).toBe(0);
  });
});

describe('user and destination changes', () => {
  test("Given user A's tick still waiting for the 500 ms throttle, when user B takes over, then A's key does not come back and B's key is not written with A's ids", () => {
    const { result, rerender } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => {
      result.current.toggle(HITS[2], 'contracts');
    });
    act(() => jest.advanceTimersByTime(100));

    rerender({ userId: 'user-b', destinationKey: DESTINATION, room: null });
    act(() => jest.advanceTimersByTime(2000));

    expect(sessionStorage.getItem(KEY_A)).toBeNull();
    expect(sessionStorage.getItem(selectionKey('user-b', DESTINATION))).toBeNull();
    expect(result.current.count).toBe(0);
    expect(Object.keys(sessionStorage).join('\n')).not.toContain(HITS[2].documentId);
  });

  test("Given user B ticks after taking over, then only B's key is written and only with B's ticks", () => {
    const { result, rerender } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    rerender({ userId: 'user-b', destinationKey: DESTINATION, room: null });
    act(() => {
      result.current.toggle(HITS[3], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(Object.keys(sessionStorage)).toEqual([selectionKey('user-b', DESTINATION)]);
    expect(JSON.parse(sessionStorage.getItem(selectionKey('user-b', DESTINATION)))).toMatchObject({
      userId: 'user-b',
      entries: [{ documentId: HITS[3].documentId, profile: 'contracts' }]
    });
  });

  test("Given project X's selection, when the browser moves to project Y, then X keeps its stored selection, Y starts empty and with X offered nowhere", () => {
    const { result, rerender } = renderSelection({ destinationKey: 'project:x' });
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));

    rerender({ userId: 'user-a', destinationKey: 'project:y', room: null });
    expect(result.current.count).toBe(0);
    expect(result.current.restoreOffer).toBeNull();
    act(() => {
      result.current.toggle(HITS[2], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));

    const x = JSON.parse(sessionStorage.getItem(selectionKey('user-a', 'project:x')));
    const y = JSON.parse(sessionStorage.getItem(selectionKey('user-a', 'project:y')));
    expect(x.entries.map(entry => entry.documentId)).toEqual([HITS[1].documentId]);
    expect(y.entries.map(entry => entry.documentId)).toEqual([HITS[2].documentId]);

    rerender({ userId: 'user-a', destinationKey: 'project:x', room: null });
    expect(result.current.restoreOffer).toEqual({ count: 1 });
  });

  test('Given user ids with umlauts, dots and an @, then each user has a key of its own and removing the others never touches it', () => {
    const users = ['jürgen.müller@example.com', 'jürgen', 'jürgen.müller', 'ü'];
    for (const user of users) {
      writeSelection(sessionStorage, user, DESTINATION, [{ documentId: `doc-of-${user}` }], NOW);
    }
    expect(new Set(users.map(user => selectionKey(user, DESTINATION))).size).toBe(users.length);
    expect(removeOtherUsersSelections(sessionStorage, 'jürgen')).toBe(3);
    expect(readSelection(sessionStorage, 'jürgen', DESTINATION, NOW).entries).toEqual([
      { documentId: 'doc-of-jürgen', profile: null }
    ]);
  });

  test("Given keys of other features in sessionStorage, then removing other users' selections leaves them alone", () => {
    sessionStorage.setItem('ihub.embed', 'keep');
    sessionStorage.setItem('ihub.ifinderBrowser.charShortcuts', 'keep');
    writeSelection(sessionStorage, 'user-x', DESTINATION, [{ documentId: 'd' }], NOW);
    renderSelection();
    expect(sessionStorage.getItem('ihub.embed')).toBe('keep');
    expect(sessionStorage.getItem('ihub.ifinderBrowser.charShortcuts')).toBe('keep');
    expect(sessionStorage.getItem(selectionKey('user-x', DESTINATION))).toBeNull();
  });
});

describe('storage that misbehaves', () => {
  test('Given a storage whose keys cannot be listed, then the hook works and nothing throws', () => {
    const storage = {
      get length() {
        throw new Error('SecurityError');
      },
      key: () => {
        throw new Error('SecurityError');
      },
      getItem: () => null,
      setItem: jest.fn(),
      removeItem: jest.fn()
    };
    expect(removeOtherUsersSelections(storage, 'user-a')).toBe(0);
    const { result } = renderSelection({ storage });
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(result.current.count).toBe(1);
    expect(storage.setItem).toHaveBeenCalled();
  });

  test('Given a full storage that frees up later, when the user ticks again, then the selection is stored then', () => {
    const real = sessionStorage;
    let full = true;
    const storage = {
      get length() {
        return real.length;
      },
      key: index => real.key(index),
      getItem: key => real.getItem(key),
      removeItem: key => real.removeItem(key),
      setItem: (key, value) => {
        if (full) {
          const error = new Error('quota');
          error.name = 'QuotaExceededError';
          throw error;
        }
        real.setItem(key, value);
      }
    };
    const { result } = renderSelection({ storage });
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(real.getItem(KEY_A)).toBeNull();

    full = false;
    act(() => {
      result.current.toggle(HITS[2], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(JSON.parse(real.getItem(KEY_A)).entries.map(entry => entry.documentId)).toEqual([
      HITS[1].documentId,
      HITS[2].documentId
    ]);
  });

  test('Given a tick within the 500 ms throttle, when the browser unmounts, then that tick is stored anyway', () => {
    const { result, unmount } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => {
      result.current.toggle(HITS[2], 'contracts');
    });
    unmount();
    expect(JSON.parse(sessionStorage.getItem(KEY_A)).entries).toHaveLength(2);
  });

  test('Given storage: null (no sessionStorage at all), then the hook works in memory and offers nothing', async () => {
    const { result } = renderSelection({ storage: null });
    expect(result.current.restoreOffer).toBeNull();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(result.current.count).toBe(1);
    await flush();
  });
});

const RAW_PAGE1 = loadFixture('search-page1');

describe('a restore that outlives its user or destination', () => {
  test("Given user A's restore is still running, when user B takes over the tab, then B's selection stays empty and B's key never holds A's documents", async () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: RAW_PAGE1.items[1].documentId, profile: 'contracts' },
      { documentId: RAW_PAGE1.items[2].documentId, profile: 'contracts' }
    ]);
    const answer = api.__control.deferNext('searchIFinderDocuments');
    const { result, rerender } = renderHook(props => useSelection(props), {
      initialProps: { userId: 'user-a', destinationKey: DESTINATION }
    });
    let restoring;
    act(() => {
      restoring = result.current.acceptRestore({ listing: LISTING });
    });

    rerender({ userId: 'user-b', destinationKey: DESTINATION });
    await act(async () => {
      answer.resolve({
        ...RAW_PAGE1,
        items: RAW_PAGE1.items.slice(1, 3),
        nextCursor: null,
        total: 2
      });
      await restoring;
    });
    act(() => jest.advanceTimersByTime(600));

    expect(sessionStorage.getItem(selectionKey('user-b', DESTINATION))).toBeNull();
    expect(result.current.entries).toEqual([]);
  });

  test("Given project X's restore is still running, when the browser moves to project Y, then Y's selection stays empty", async () => {
    writeSelection(sessionStorage, 'user-a', 'project:x', [
      { documentId: RAW_PAGE1.items[1].documentId, profile: 'contracts' }
    ]);
    const answer = api.__control.deferNext('searchIFinderDocuments');
    const { result, rerender } = renderHook(props => useSelection(props), {
      initialProps: { userId: 'user-a', destinationKey: 'project:x' }
    });
    let restoring;
    act(() => {
      restoring = result.current.acceptRestore({ listing: LISTING });
    });

    rerender({ userId: 'user-a', destinationKey: 'project:y' });
    await act(async () => {
      answer.resolve({
        ...RAW_PAGE1,
        items: RAW_PAGE1.items.slice(1, 2),
        nextCursor: null,
        total: 1
      });
      await restoring;
    });

    expect(result.current.entries).toEqual([]);
  });
});

describe('a restore answer with a duplicate', () => {
  test('Given 2 stored documents, when E3 returns the first twice and not the second, then 1 is restored and 1 is counted as no longer available', async () => {
    const [first, second] = [RAW_PAGE1.items[1], RAW_PAGE1.items[2]];
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: first.documentId, profile: 'contracts' },
      { documentId: second.documentId, profile: 'contracts' }
    ]);
    api.__control.resolveNext('searchIFinderDocuments', {
      ...RAW_PAGE1,
      items: [first, first],
      nextCursor: null,
      total: 2
    });
    const { result } = renderHook(props => useSelection(props), {
      initialProps: { userId: 'user-a', destinationKey: DESTINATION }
    });
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome).toMatchObject({ restored: 1, unavailable: 1 });
  });
});

describe('a restore across profiles', () => {
  test('Given stored documents in two profiles, when E3 answers with a hit already in the project and one nobody asked for, then each profile is asked once in order and only the asked, new hits are restored', async () => {
    // Given
    const [inProject, first, notAsked, second] = RAW_PAGE1.items;
    const listing = {
      ...LISTING,
      items: [...LISTING.items, { id: 'wiki', name: 'Wiki', isDefault: false }]
    };
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: first.documentId, profile: 'contracts' },
      { documentId: inProject.documentId, profile: 'contracts' },
      { documentId: second.documentId, profile: 'wiki' }
    ]);
    api.__control.resolveNext('searchIFinderDocuments', {
      ...RAW_PAGE1,
      items: [inProject, first, notAsked],
      nextCursor: null,
      total: 3
    });
    api.__control.resolveNext('searchIFinderDocuments', {
      ...RAW_PAGE1,
      items: [second],
      nextCursor: null,
      total: 1
    });
    const { result } = renderSelection();

    // When
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing, projectId: 'prj_1' });
    });

    // Then
    expect(
      api.searchIFinderDocuments.mock.calls.map(([request]) => [
        request.profileId,
        request.documentIds,
        request.projectId
      ])
    ).toEqual([
      ['contracts', [first.documentId, inProject.documentId], 'prj_1'],
      ['wiki', [second.documentId], 'prj_1']
    ]);
    expect(outcome).toEqual({
      restored: 2,
      unavailable: 0,
      droppedProfiles: 0,
      refusedForRoom: 0,
      error: null,
      cancelled: false
    });
    expect(result.current.entries.map(entry => [entry.documentId, entry.profile])).toEqual([
      [first.documentId, 'contracts'],
      [second.documentId, 'wiki']
    ]);
  });
});

describe('the size limit counts UTF-8 bytes (review S11)', () => {
  /** 200 ids of 150 "€": about 39 000 UTF-16 units, but about 99 000 UTF-8 bytes. */
  const WIDE = Array.from({ length: 200 }, (_, index) => ({
    documentId: `${String(index).padStart(3, '0')}${'€'.repeat(150)}`,
    profile: 'contracts'
  }));

  test('Given a selection under 64 KB in UTF-16 units but over it in UTF-8 bytes, when it is written, then it is not stored', () => {
    expect(writeSelection(sessionStorage, 'user-a', DESTINATION, WIDE, NOW)).toBe(false);
    expect(sessionStorage.getItem(KEY_A)).toBeNull();
  });

  test('Given an older stored selection, when a selection too large to store is written, then the older one is removed too', () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, WIDE.slice(0, 2), NOW);
    expect(sessionStorage.getItem(KEY_A)).not.toBeNull();

    expect(writeSelection(sessionStorage, 'user-a', DESTINATION, WIDE, NOW)).toBe(false);
    expect(sessionStorage.getItem(KEY_A)).toBeNull();
  });

  test('Given an older stored selection, when the storage is full for the new one, then the older one is removed', () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, WIDE.slice(0, 1), NOW);
    const storage = {
      getItem: key => sessionStorage.getItem(key),
      removeItem: key => sessionStorage.removeItem(key),
      setItem: () => {
        const error = new Error('quota');
        error.name = 'QuotaExceededError';
        throw error;
      }
    };
    expect(writeSelection(storage, 'user-a', DESTINATION, WIDE.slice(0, 2), NOW)).toBe(false);
    expect(sessionStorage.getItem(KEY_A)).toBeNull();
  });
});

describe('a selection without a user is kept in memory only (security I2)', () => {
  test.each([[undefined], [null], ['']])(
    'Given userId %p, when hits are ticked, then nothing is written to sessionStorage and nothing is offered',
    userId => {
      sessionStorage.setItem(
        selectionKey(String(userId ?? ''), DESTINATION),
        JSON.stringify(storedValue({ userId: String(userId ?? '') }))
      );
      const before = Object.keys(sessionStorage).sort();
      const { result, unmount } = renderSelection({ userId });
      expect(result.current.restoreOffer).toBeNull();
      act(() => {
        result.current.toggle(HITS[1], 'contracts');
      });
      act(() => {
        result.current.toggle(HITS[2], 'contracts');
      });
      act(() => jest.advanceTimersByTime(2000));
      unmount();

      expect(result.current.count).toBe(2);
      expect(Object.keys(sessionStorage).sort()).toEqual(before);
    }
  );
});

describe('a pending write and a user change (review S5)', () => {
  test("Given user A's tick waiting for the throttle and a stored selection of user B, when B takes over (B's offer open), then A's key does not come back", () => {
    const { result, rerender } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => {
      result.current.toggle(HITS[2], 'contracts');
    });
    writeSelection(sessionStorage, 'user-b', DESTINATION, [
      { documentId: HITS[5].documentId, profile: 'contracts' }
    ]);

    rerender({ userId: 'user-b', destinationKey: DESTINATION, room: null });
    expect(result.current.restoreOffer).toEqual({ count: 1 });
    act(() => jest.advanceTimersByTime(2000));

    expect(sessionStorage.getItem(KEY_A)).toBeNull();
    expect(Object.keys(sessionStorage)).toEqual([selectionKey('user-b', DESTINATION)]);
  });

  test("Given user A's tick waiting for the throttle, when user B takes over and the browser closes at once, then A's key does not come back", () => {
    const { result, rerender, unmount } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => {
      result.current.toggle(HITS[2], 'contracts');
    });
    rerender({ userId: 'user-b', destinationKey: DESTINATION, room: null });
    unmount();

    expect(sessionStorage.getItem(KEY_A)).toBeNull();
    expect(sessionStorage.getItem(selectionKey('user-b', DESTINATION))).toBeNull();
  });
});

describe('a restore beyond the room says so (review S10)', () => {
  test('Given room for 1 and 3 stored documents that all come back, then the outcome counts 2 refused for room', async () => {
    writeSelection(
      sessionStorage,
      'user-a',
      DESTINATION,
      HITS.slice(1, 4).map(hit => ({ documentId: hit.documentId, profile: 'contracts' }))
    );
    const { result } = renderSelection({ room: { remaining: 1 } });
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome).toMatchObject({ restored: 1, refusedForRoom: 2, unavailable: 0 });
  });
});
