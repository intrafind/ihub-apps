// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin is warned while a demo account still has the password older
 * versions shipped with (utils/demoAccounts.js): its stored hash is still the
 * shipped one.
 */
import fs from 'fs/promises';
import { jest } from '@jest/globals';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

jest.unstable_mockModule('../configCache.js', () => ({
  __esModule: true,
  default: {
    getPlatform: () => ({}),
    get: () => ({ data: null, etag: null }),
    setCacheEntry: () => {}
  }
}));

const { getDemoAccountStatus, LEGACY_DEMO_HASH_FINGERPRINTS, passwordHashFingerprint } =
  await import('../utils/demoAccounts.js');

/** Stand-ins for the hashes older versions shipped, and their fingerprints. */
const LEGACY_HASHES = { user_demo_admin: 'legacy-admin-hash', user_demo_user: 'legacy-user-hash' };
const FINGERPRINTS = Object.fromEntries(
  Object.entries(LEGACY_HASHES).map(([id, hash]) => [id, passwordHashFingerprint(hash)])
);
/** What the login page shows: nothing, unless a test says otherwise. */
let shownOnLoginPage = [];
const status = config =>
  getDemoAccountStatus(config, FINGERPRINTS, {
    loginCredentials: async () => shownOnLoginPage
  });

const shippedUsersFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'defaults',
  'config',
  'users.json'
);

let testDir;
let usersFile;

beforeEach(async () => {
  shownOnLoginPage = [];
  testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'demo-accounts-test-'));
  usersFile = path.join(testDir, 'users.json');
});

afterEach(async () => {
  await fs.rm(testDir, { recursive: true, force: true });
});

/** The shipped users as an installation created by an older version has them. */
async function writeUsers(change = users => users) {
  const shipped = JSON.parse(await fs.readFile(shippedUsersFile, 'utf8'));
  const legacy = Object.fromEntries(
    Object.entries(shipped.users).map(([id, user]) => [
      id,
      { ...user, passwordHash: LEGACY_HASHES[id] }
    ])
  );
  await fs.writeFile(usersFile, JSON.stringify({ ...shipped, users: change(legacy) }));
}

const localAuth = extra => ({ enabled: true, usersFile, ...extra });

describe('demo account warning', () => {
  test('warns while the demo accounts keep the shipped password', async () => {
    await writeUsers();
    expect(await status(localAuth({ showDemoAccounts: true }))).toEqual({
      showDemoAccounts: true,
      accounts: ['admin', 'user'],
      shownAccounts: [],
      warn: true
    });
  });

  test('treats a missing showDemoAccounts as on, as the login page does', async () => {
    await writeUsers();
    expect(await status(localAuth())).toMatchObject({
      showDemoAccounts: true,
      warn: true
    });
  });

  test('still warns when the login page does not list them: the password is public', async () => {
    await writeUsers();
    expect(await status(localAuth({ showDemoAccounts: false }))).toEqual({
      showDemoAccounts: false,
      accounts: ['admin', 'user'],
      shownAccounts: [],
      warn: true
    });
  });

  test('does not warn while local sign-in is off', async () => {
    await writeUsers();
    expect((await status({ usersFile, enabled: false })).warn).toBe(false);
  });

  test('leaves out accounts whose password was changed or that are disabled', async () => {
    await writeUsers(users => ({
      ...users,
      user_demo_admin: { ...users.user_demo_admin, passwordHash: '$2b$12$changed' },
      user_demo_user: { ...users.user_demo_user, active: false }
    }));
    expect(await status(localAuth({ showDemoAccounts: true }))).toEqual({
      showDemoAccounts: true,
      accounts: [],
      shownAccounts: [],
      warn: false
    });
  });

  test('does not warn on a new installation, whose demo accounts have passwords of their own', async () => {
    const shipped = JSON.parse(await fs.readFile(shippedUsersFile, 'utf8'));
    await fs.writeFile(usersFile, JSON.stringify(shipped));
    expect((await status(localAuth())).warn).toBe(false);
  });

  test('warns while the login page shows the passwords of this installation', async () => {
    const shipped = JSON.parse(await fs.readFile(shippedUsersFile, 'utf8'));
    await fs.writeFile(usersFile, JSON.stringify(shipped));
    shownOnLoginPage = [{ username: 'admin', password: 'generated' }];
    expect(await status(localAuth())).toEqual({
      showDemoAccounts: true,
      accounts: [],
      shownAccounts: ['admin'],
      warn: true
    });
    // Not listed on the login page: nothing is shown, nothing to warn about.
    expect(await status(localAuth({ showDemoAccounts: false }))).toMatchObject({
      shownAccounts: [],
      warn: false
    });
  });

  test('names only the accounts that still have the shipped password', async () => {
    await writeUsers(users => ({
      ...users,
      user_demo_user: { ...users.user_demo_user, passwordHash: '$2b$12$changed' }
    }));
    expect((await status(localAuth({ showDemoAccounts: true }))).accounts).toEqual(['admin']);
  });

  test('knows the shipped hashes by a SHA-256 fingerprint only', () => {
    expect(Object.keys(LEGACY_DEMO_HASH_FINGERPRINTS)).toEqual([
      'user_demo_admin',
      'user_demo_user'
    ]);
    for (const fingerprint of Object.values(LEGACY_DEMO_HASH_FINGERPRINTS)) {
      expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('ships no password hash for the demo accounts', async () => {
    const shipped = JSON.parse(await fs.readFile(shippedUsersFile, 'utf8'));
    for (const user of Object.values(shipped.users)) expect(user.passwordHash).toBeUndefined();
  });
});
