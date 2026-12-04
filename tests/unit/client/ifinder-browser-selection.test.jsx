// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The selection and where it is kept (plan decision 10; security controls
 * C35/C36): `useSelection` and `selectionStorage.js`.
 *
 * - Stored per user and destination, document ids and profile ids only,
 *   never a title; 8 hours; at most 200 entries and 64 KB.
 * - Another user signing in in the same tab removes the previous user's keys;
 *   sign-out clears `sessionStorage` (the function `AuthContext` calls).
 * - Blocked or full storage: the selection works in memory, nothing throws.
 * - A stored selection is only offered ("Restore your 3 selected documents?",
 *   a count); accepting asks E3 with `documentIds` as the current user, and a
 *   document no longer returned is counted, never named.
 * - The destination's room refuses ticks beyond it.
 */
import { act, renderHook } from '@testing-library/react';
import fs from 'fs';
import path from 'path';

jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const { useSelection } = require('../../../client/src/features/ifinder-browser/hooks/useSelection');
const storageModule = require('../../../client/src/features/ifinder-browser/selectionStorage');
const { assertSearchRequest } = require('../../../client/src/features/ifinder-browser/contract');
const { clearSessionStorageKeepingEmbed } = require('../../../client/src/utils/embedMode');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');
const { normalizeHit } = require('../../../client/src/features/ifinder-browser/contract');

const { readSelection, removeOtherUsersSelections, selectionKey, writeSelection } = storageModule;

const HITS = loadFixture('search-page1').items.map(normalizeHit);
const PAGE2 = loadFixture('search-page2').items.map(normalizeHit);
const DESTINATION = 'project:prj_1';
const LISTING = {
  items: [
    { id: 'contracts', name: 'Verträge (SharePoint)', isDefault: true },
    { id: 'offers', name: 'Angebote & Ausschreibungen', isDefault: false }
  ],
  defaultProfile: 'contracts',
  fixed: false,
  hint: null,
  capabilities: { tree: true },
  source: 'ifinder'
};

const flush = () => act(async () => {});

/** Every value in sessionStorage, as one string. */
const storedText = () =>
  Object.keys(sessionStorage)
    .map(key => `${key}=${sessionStorage.getItem(key)}`)
    .join('\n');

function renderSelection(props = {}) {
  return renderHook(current => useSelection(current), {
    initialProps: { userId: 'user-a', destinationKey: DESTINATION, room: null, ...props }
  });
}

beforeEach(() => {
  api.__control.reset();
  sessionStorage.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('selection storage: what is written', () => {
  test('Given 3 ticked hits, when the selection is stored, then sessionStorage holds their ids and profile under the user and destination key, and no title', async () => {
    const { result, unmount } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => {
      result.current.toggle(HITS[2], 'contracts');
    });
    act(() => {
      result.current.toggle(HITS[3], 'offers');
    });
    act(() => jest.advanceTimersByTime(600));
    unmount();

    const raw = sessionStorage.getItem(selectionKey('user-a', DESTINATION));
    expect(raw).not.toBeNull();
    const value = JSON.parse(raw);
    expect(value).toMatchObject({ v: 1, userId: 'user-a' });
    expect(value.entries).toEqual([
      { documentId: HITS[1].documentId, profile: 'contracts' },
      { documentId: HITS[2].documentId, profile: 'contracts' },
      { documentId: HITS[3].documentId, profile: 'offers' }
    ]);
    for (const hit of HITS.slice(1, 4)) {
      expect(storedText()).not.toContain(hit.title);
      expect(storedText()).not.toContain(hit.fileName);
    }
  });

  test('Given writeSelection is handed whole entries with titles, then only id and profile are written', () => {
    writeSelection(sessionStorage, 'u', DESTINATION, [
      { documentId: 'd1', profile: 'p', title: 'Geheimer Vertrag', fileName: 'x.pdf', path: ['A'] }
    ]);
    expect(storedText()).not.toContain('Geheimer Vertrag');
    expect(JSON.parse(sessionStorage.getItem(selectionKey('u', DESTINATION))).entries).toEqual([
      { documentId: 'd1', profile: 'p' }
    ]);
  });

  test('Given a selection above 64 KB, then it is not written and the browser keeps working', () => {
    const big = Array.from({ length: 200 }, (_, index) => ({
      documentId: `${'x'.repeat(400)}-${index}`,
      profile: 'contracts'
    }));
    expect(writeSelection(sessionStorage, 'u', DESTINATION, big)).toBe(false);
    expect(sessionStorage.getItem(selectionKey('u', DESTINATION))).toBeNull();
  });

  test('Given user ids that share a prefix with dots, then their keys never collide', () => {
    expect(selectionKey('a.b', DESTINATION)).not.toBe(selectionKey('a', `b.${DESTINATION}`));
    writeSelection(sessionStorage, 'a', DESTINATION, [{ documentId: 'd', profile: 'p' }]);
    writeSelection(sessionStorage, 'a.b', DESTINATION, [{ documentId: 'e', profile: 'p' }]);
    removeOtherUsersSelections(sessionStorage, 'a');
    expect(readSelection(sessionStorage, 'a', DESTINATION)).not.toBeNull();
    expect(readSelection(sessionStorage, 'a.b', DESTINATION)).toBeNull();
  });

  test('Given the selection is emptied, then its key is removed', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(sessionStorage.getItem(selectionKey('user-a', DESTINATION))).not.toBeNull();
    act(() => {
      result.current.remove(HITS[1].documentId);
    });
    expect(sessionStorage.getItem(selectionKey('user-a', DESTINATION))).toBeNull();
  });

  test('Given ticks in quick succession, then sessionStorage is written at most once per 500 ms', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem');
    const { result } = renderSelection();
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    for (const hit of HITS.slice(2, 8)) {
      act(() => {
        result.current.toggle(hit, 'contracts');
      });
    }
    const writes = () =>
      setItem.mock.calls.filter(([key]) => key.startsWith('ihub.ifinderBrowser')).length;
    expect(writes()).toBe(1);
    act(() => jest.advanceTimersByTime(500));
    expect(writes()).toBe(2);
    setItem.mockRestore();
  });
});

describe('selection storage: other users, sign-out, expiry', () => {
  test("Given user A's stored selection, when user B signs in in the same tab, then A's keys are removed", () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: 'd1', profile: 'contracts' }
    ]);
    writeSelection(sessionStorage, 'user-a', 'project:prj_2', [
      { documentId: 'd2', profile: 'contracts' }
    ]);
    sessionStorage.setItem('unrelated', 'kept');

    const { result, rerender } = renderSelection({ userId: 'user-a' });
    expect(result.current.restoreOffer).toEqual({ count: 1 });

    rerender({ userId: 'user-b', destinationKey: DESTINATION, room: null });
    expect(Object.keys(sessionStorage).filter(key => key.includes('user-a'))).toEqual([]);
    expect(sessionStorage.getItem('unrelated')).toBe('kept');
    expect(result.current.restoreOffer).toBeNull();
    expect(result.current.count).toBe(0);
  });

  test('Given a stored selection, when the user signs out, then the key is gone (the sessionStorage clear AuthContext runs)', () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: 'd1', profile: 'contracts' }
    ]);
    clearSessionStorageKeepingEmbed();
    expect(sessionStorage.getItem(selectionKey('user-a', DESTINATION))).toBeNull();

    const authContext = fs.readFileSync(
      path.resolve('client/src/shared/contexts/AuthContext.jsx'),
      'utf8'
    );
    const cleanup = authContext.slice(authContext.indexOf('const performLogoutCleanup'));
    expect(cleanup).toMatch(/clearSessionStorageKeepingEmbed\(\)/);
  });

  test('Given a selection stored more than 8 hours ago, then it is not offered and is removed', () => {
    writeSelection(
      sessionStorage,
      'user-a',
      DESTINATION,
      [{ documentId: 'd1', profile: 'contracts' }],
      Date.now() - 8 * 60 * 60 * 1000 - 1
    );
    const { result } = renderSelection();
    expect(result.current.restoreOffer).toBeNull();
    expect(sessionStorage.getItem(selectionKey('user-a', DESTINATION))).toBeNull();
  });

  test('Given a stored value of another user under this key, then it is not offered', () => {
    sessionStorage.setItem(
      selectionKey('user-a', DESTINATION),
      JSON.stringify({
        v: 1,
        userId: 'user-b',
        savedAt: Date.now(),
        entries: [{ documentId: 'd1' }]
      })
    );
    expect(readSelection(sessionStorage, 'user-a', DESTINATION)).toBeNull();
  });
});

describe('selection storage: blocked and full storage', () => {
  test('Given sessionStorage throws on every access, then the selection works in memory without an error', () => {
    const throwing = {
      get length() {
        throw new Error('SecurityError');
      },
      key: () => {
        throw new Error('SecurityError');
      },
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      }
    };
    const { result } = renderSelection({ storage: throwing });
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(result.current.count).toBe(1);
    expect(result.current.restoreOffer).toBeNull();
  });

  test('Given the property sessionStorage itself throws, then getSelectionStorage gives null and the hook works', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      }
    });
    try {
      expect(storageModule.getSelectionStorage()).toBeNull();
      const { result } = renderSelection();
      act(() => {
        result.current.toggle(HITS[1], 'contracts');
      });
      act(() => jest.advanceTimersByTime(600));
      expect(result.current.count).toBe(1);
    } finally {
      Object.defineProperty(window, 'sessionStorage', descriptor);
    }
  });

  test('Given a full storage (QuotaExceededError), then the write is skipped without an error', () => {
    const full = {
      length: 0,
      key: () => null,
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => {}
    };
    expect(writeSelection(full, 'u', DESTINATION, [{ documentId: 'd', profile: 'p' }])).toBe(false);
    const { result } = renderSelection({ storage: full });
    act(() => {
      result.current.toggle(HITS[1], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(result.current.count).toBe(1);
  });
});

describe('selection: room and cap', () => {
  test('Given room 2 and 3 ticks, then the third is refused', () => {
    const { result } = renderSelection({ room: { used: 48, limit: 50, remaining: 2 } });
    const outcomes = [];
    for (const hit of HITS.slice(1, 4)) {
      act(() => {
        outcomes.push(result.current.toggle(hit, 'contracts'));
      });
    }
    expect(outcomes).toEqual(['added', 'added', 'refused']);
    expect(result.current.count).toBe(2);
    expect(result.current.remaining).toBe(0);
  });

  test('Given room 5, when a page of 20 is selected, then 5 are added and 15 refused', () => {
    const { result } = renderSelection({ room: { used: 45, limit: 50, remaining: 5 } });
    let outcome;
    act(() => {
      outcome = result.current.addMany(HITS, 'contracts');
    });
    expect(outcome).toEqual({ added: 5, refusedForRoom: 15 });
  });

  test('Given a cleared selection, when Undo runs, then the entries come back', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.addMany(HITS.slice(0, 3), 'contracts');
    });
    let token;
    act(() => {
      token = result.current.clear();
    });
    expect(result.current.count).toBe(0);
    act(() => {
      result.current.undoClear(token);
    });
    expect(result.current.count).toBe(3);
  });
});

describe('selection: restore offer', () => {
  test('Given a stored selection of the same user under 8 h old, then "restore 3" is offered as a count and nothing is selected until accepted', () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: HITS[1].documentId, profile: 'contracts' },
      { documentId: HITS[2].documentId, profile: 'contracts' },
      { documentId: PAGE2[0].documentId, profile: 'contracts' }
    ]);
    const { result } = renderSelection();
    expect(result.current.restoreOffer).toEqual({ count: 3 });
    expect(result.current.count).toBe(0);
    expect(api.searchIFinderDocuments).not.toHaveBeenCalled();
  });

  test('Given an offer, when Restore is accepted, then E3 is asked with documentIds as the current user and the titles come from that answer', async () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: HITS[1].documentId, profile: 'contracts' },
      { documentId: PAGE2[0].documentId, profile: 'contracts' }
    ]);
    const { result } = renderSelection();
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({
        listing: LISTING,
        projectId: 'prj_1',
        lang: 'en'
      });
    });
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(1);
    const request = api.searchIFinderDocuments.mock.calls[0][0];
    expect(() => assertSearchRequest(request)).not.toThrow();
    expect(request).toMatchObject({
      profileId: 'contracts',
      documentIds: [HITS[1].documentId, PAGE2[0].documentId],
      projectId: 'prj_1'
    });
    expect(request.cursor).toBeUndefined();
    expect(outcome).toEqual({
      restored: 2,
      unavailable: 0,
      droppedProfiles: 0,
      refusedForRoom: 0,
      error: null,
      cancelled: false
    });
    expect(result.current.entries.map(entry => entry.title)).toEqual([
      HITS[1].title,
      PAGE2[0].title
    ]);
    expect(result.current.restoreOffer).toBeNull();
  });

  test('Given a selection saved while D was readable, when access to D is revoked and the selection is restored after the access-check window, then D is counted as no longer available, never named, and storage never held its title', async () => {
    const revoked = HITS[2];
    // Saved while D was readable: picked from a search, with its title on screen.
    const first = renderSelection();
    act(() => {
      first.result.current.toggle(HITS[1], 'contracts');
    });
    act(() => {
      first.result.current.toggle(revoked, 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    first.unmount();
    expect(storedText()).not.toContain(revoked.title);

    // The access-check window (accessCheckMaxAgeSeconds, default 60 s) passes; D is revoked:
    // iFinder no longer returns it to this user.
    jest.setSystemTime(Date.now() + 61 * 1000);
    api.__control.resolveNext('searchIFinderDocuments', {
      items: [loadFixture('search-page1').items[1]],
      nextCursor: null,
      total: 1,
      truncated: false,
      facets: null,
      profileId: 'contracts'
    });

    const second = renderSelection();
    expect(second.result.current.restoreOffer).toEqual({ count: 2 });
    let outcome;
    await act(async () => {
      outcome = await second.result.current.acceptRestore({ listing: LISTING });
    });
    expect(api.searchIFinderDocuments.mock.calls[0][0].documentIds).toEqual([
      HITS[1].documentId,
      revoked.documentId
    ]);
    expect(outcome).toMatchObject({ restored: 1, unavailable: 1 });
    expect(second.result.current.entries.map(entry => entry.documentId)).toEqual([
      HITS[1].documentId
    ]);
    expect(JSON.stringify(second.result.current.entries)).not.toContain(revoked.title);
  });

  test('Given a stored entry of a profile the user can no longer use, then it is dropped and counted, not asked for', async () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: HITS[1].documentId, profile: 'contracts' },
      { documentId: 'gone-doc', profile: 'retired-profile' }
    ]);
    const { result } = renderSelection();
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome).toMatchObject({ restored: 1, droppedProfiles: 1, unavailable: 0 });
    expect(api.searchIFinderDocuments.mock.calls[0][0].documentIds).toEqual([HITS[1].documentId]);
  });

  test('Given a pending offer, when the user ticks something new, then the stored selection is not overwritten', async () => {
    writeSelection(sessionStorage, 'user-a', DESTINATION, [
      { documentId: 'stored', profile: 'contracts' }
    ]);
    const before = sessionStorage.getItem(selectionKey('user-a', DESTINATION));
    const { result } = renderSelection();
    act(() => {
      result.current.toggle(HITS[3], 'contracts');
    });
    act(() => jest.advanceTimersByTime(600));
    expect(sessionStorage.getItem(selectionKey('user-a', DESTINATION))).toBe(before);
    act(() => result.current.dismissRestore());
    act(() => jest.advanceTimersByTime(600));
    expect(JSON.parse(sessionStorage.getItem(selectionKey('user-a', DESTINATION))).entries).toEqual(
      [{ documentId: HITS[3].documentId, profile: 'contracts' }]
    );
    await flush();
  });
});
