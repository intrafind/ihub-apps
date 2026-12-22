// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The storage overview joins the chat files' owners to the known users: one
 * row per user with files, heaviest first; guests as one sum; files of owners
 * no known user maps to in `other`.
 *
 * Run with `NODE_OPTIONS=--experimental-vm-modules`.
 */
import { jest } from '@jest/globals';

const state = { available: true, owners: new Map(), users: {}, ledger: [], platform: {} };

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => state.platform,
    getModels: () => ({ data: [] }),
    getGroups: () => ({ data: { groups: {} } })
  }
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));
jest.unstable_mockModule('../utils/authorization.js', () => ({
  enhanceUserGroups: user => user,
  enhanceUserWithPermissions: user => user,
  getDefaultAnonymousGroups: () => ['anonymous']
}));
jest.unstable_mockModule('../services/chatFiles/ChatFileRepository.js', () => ({
  getChatFileRepository: () => ({
    isAvailable: () => state.available,
    getUsageByOwner: async () => {
      let totalBytes = 0;
      let fileCount = 0;
      for (const e of state.owners.values()) {
        totalBytes += e.usedBytes;
        fileCount += e.fileCount;
      }
      return { totalBytes, fileCount, owners: state.owners };
    }
  })
}));
jest.unstable_mockModule('../services/chat/chatOwner.js', () => ({
  GUEST_OWNER_PREFIX: 'guest-',
  // Owner ids differ from user keys, as with a stable principal id.
  resolveChatOwner: async user => ({ id: `p-${user.id}` })
}));
jest.unstable_mockModule('../services/loop/RunLog.js', () => ({
  default: { identityMode: () => 'default' }
}));
jest.unstable_mockModule('../services/quota/QuotaLedger.js', () => ({
  getQuotaLedger: () => ({ listUsers: async () => state.ledger })
}));
jest.unstable_mockModule('../services/quota/quotaService.js', () => ({
  buildBuckets: () => [],
  getCurrentWindows: () => ({}),
  getUserLimits: principal => ({
    fileStorageBytes: { limit: principal.id === 'alice' ? 1000 : Infinity }
  }),
  usersMap: () => state.users,
  WARNING_THRESHOLD: 0.8
}));

const { getStorageOverview } = await import('../services/quota/quotaAdmin.js');

beforeEach(() => {
  state.available = true;
  state.platform = { uploads: { quotas: { maxServerBytes: 5000 } } };
  state.users = {
    alice: { name: 'Alice', email: 'alice@example.com', groups: ['users'] },
    bob: { name: 'Bob', groups: ['users'] },
    carol: { name: 'Carol', groups: ['admins'] }
  };
  state.ledger = [{ userKey: 'dave', name: 'Dave', groups: ['authenticated'] }];
  state.owners = new Map([
    ['p-alice', { usedBytes: 300, fileCount: 3 }],
    ['p-bob', { usedBytes: 700, fileCount: 1 }],
    ['p-dave', { usedBytes: 50, fileCount: 2 }],
    ['guest-1', { usedBytes: 20, fileCount: 1 }],
    ['guest-2', { usedBytes: 5, fileCount: 1 }],
    ['p-deleted', { usedBytes: 40, fileCount: 4 }],
    [null, { usedBytes: 10, fileCount: 1 }]
  ]);
});

describe('getStorageOverview', () => {
  test('totals, users heaviest first, guests and other summed', async () => {
    const result = await getStorageOverview();
    expect(result).toMatchObject({
      available: true,
      totalBytes: 1125,
      fileCount: 13,
      userCount: 3,
      serverLimit: 5000,
      guests: { usedBytes: 25, fileCount: 2 },
      other: { usedBytes: 50, fileCount: 5 },
      nextCursor: null,
      total: 3
    });
    expect(result.items.map(i => [i.userKey, i.usedBytes, i.fileCount, i.limit])).toEqual([
      ['bob', 700, 1, null],
      ['alice', 300, 3, 1000],
      ['dave', 50, 2, null]
    ]);
    // Carol has no files and is not listed.
    expect(result.items.find(i => i.userKey === 'carol')).toBeUndefined();
  });

  test('search filters the users, not the totals', async () => {
    const result = await getStorageOverview({ search: 'ALICE@' });
    expect(result.items.map(i => i.userKey)).toEqual(['alice']);
    expect(result.total).toBe(1);
    expect(result.totalBytes).toBe(1125);
    expect(result.userCount).toBe(3);
  });

  test('pages with a cursor', async () => {
    const first = await getStorageOverview({ limit: 2 });
    expect(first.items.map(i => i.userKey)).toEqual(['bob', 'alice']);
    const second = await getStorageOverview({ limit: 2, cursor: first.nextCursor });
    expect(second.items.map(i => i.userKey)).toEqual(['dave']);
    expect(second.nextCursor).toBeNull();
  });

  test('no server limit and no storage', async () => {
    state.platform = { uploads: { quotas: { maxServerBytes: 0 } } };
    expect((await getStorageOverview()).serverLimit).toBeNull();
    state.available = false;
    expect(await getStorageOverview()).toMatchObject({ available: false, items: [], total: 0 });
  });
});
