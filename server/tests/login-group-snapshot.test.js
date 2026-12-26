// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The groups an external sign-in granted are remembered on the user's record
 * (`groupSnapshot`), so the retention sweep knows a person's groups while they
 * are away. Written only when the set changes; the hand-assigned groups stay
 * in `internalGroups`; the raw provider groups are not stored.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-group-snapshot-')));
process.env.CONTENTS_DIR = path.join(ROOT, 'contents');

const { default: configCache } = await import('../configCache.js');
const { forgetGroupInSnapshots, validateAndPersistExternalUser } =
  await import('../utils/userManager.js');

const GROUPS = {
  groups: {
    users: { id: 'users', name: 'Users', mappings: ['entra-staff-guid'] },
    legal: { id: 'legal', name: 'Legal', mappings: ['entra-legal-guid'] },
    authenticated: { id: 'authenticated', name: 'Authenticated', mappings: [] },
    finance: { id: 'finance', name: 'Finance', mappings: [] },
    admins: {
      id: 'admins',
      name: 'Admins',
      mappings: ['entra-admins-guid'],
      permissions: { adminAccess: true }
    }
  }
};

const originals = {};
before(() => {
  originals.getGroups = configCache.getGroups;
  originals.getPlatform = configCache.getPlatform;
  configCache.getGroups = () => ({ data: GROUPS });
  configCache.getPlatform = () => ({ localAuth: { enabled: true } });
});
after(async () => {
  configCache.getGroups = originals.getGroups;
  configCache.getPlatform = originals.getPlatform;
  await fsp.rm(ROOT, { recursive: true, force: true });
});

function seed(users) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'users-'));
  const file = path.join(dir, 'users.json');
  fs.writeFileSync(file, JSON.stringify({ users, metadata: { version: '2.0.0' } }), 'utf8');
  return file;
}

const platformFor = file => ({
  localAuth: { enabled: true, usersFile: file },
  oidcAuth: { enabled: true, allowSelfSignup: true }
});

const login = (file, externalGroups, extra = {}) =>
  validateAndPersistExternalUser(
    {
      ...extra,
      id: 'alice-sub',
      email: 'alice@example.com',
      name: 'Alice',
      provider: 'entra',
      authMethod: 'oidc',
      groups: ['authenticated'],
      externalGroups
    },
    platformFor(file)
  );

const stored = file => JSON.parse(fs.readFileSync(file, 'utf8')).users;

describe('the groups of an external sign-in', () => {
  const alice = {
    id: 'user_1',
    username: 'alice@example.com',
    email: 'alice@example.com',
    name: 'Alice',
    active: true,
    authMethods: ['oidc'],
    internalGroups: ['finance'],
    oidcData: { subject: 'alice-sub', provider: 'entra' }
  };
  const admin = {
    id: 'user_2',
    username: 'root',
    active: true,
    authMethods: ['local'],
    internalGroups: ['admins']
  };

  it('are remembered on the record, mapped, without the hand-assigned ones', async () => {
    const file = seed({ user_1: alice, user_2: admin });
    await login(file, ['entra-staff-guid', 'entra-legal-guid', 'unknown-guid']);
    const record = stored(file).user_1;
    assert.deepEqual(record.groupSnapshot.groups, ['authenticated', 'legal', 'users']);
    assert.ok(Date.parse(record.groupSnapshot.at));
    assert.deepEqual(record.internalGroups, ['finance']);
    assert.equal(record.externalGroups, undefined);
  });

  it('are written again only when they change', async () => {
    const file = seed({ user_1: alice, user_2: admin });
    await login(file, ['entra-staff-guid']);
    const first = stored(file).user_1.groupSnapshot;
    await login(file, ['entra-staff-guid']);
    assert.deepEqual(stored(file).user_1.groupSnapshot, first);
    await login(file, ['entra-legal-guid']);
    assert.deepEqual(stored(file).user_1.groupSnapshot.groups, ['authenticated', 'legal']);
  });

  it('only gain groups when the provider said the list is incomplete', async () => {
    const file = seed({ user_1: alice, user_2: admin });
    await login(file, ['entra-staff-guid', 'entra-legal-guid']);
    // An overage sign-in that lacks Legal is no evidence Legal was withdrawn.
    await login(file, ['entra-staff-guid'], { groupsIncomplete: true });
    assert.deepEqual(stored(file).user_1.groupSnapshot.groups, ['authenticated', 'legal', 'users']);
    await login(file, ['entra-staff-guid']);
    assert.deepEqual(stored(file).user_1.groupSnapshot.groups, ['authenticated', 'users']);
  });

  it('lose a deleted group, so a new group with its id does not apply', async () => {
    const file = seed({ user_1: alice, user_2: admin });
    await login(file, ['entra-staff-guid', 'entra-legal-guid']);
    await forgetGroupInSnapshots('legal', file);
    assert.deepEqual(stored(file).user_1.groupSnapshot.groups, ['authenticated', 'users']);
    assert.deepEqual(stored(file).user_1.internalGroups, ['finance']);
  });

  it('are remembered for a new user too', async () => {
    const file = seed({ user_2: admin });
    const user = await login(file, ['entra-legal-guid']);
    assert.deepEqual(stored(file)[user.id].groupSnapshot.groups, ['authenticated', 'legal']);
  });
});

describe('an external user the update could not judge (governancePending)', () => {
  const pending = {
    id: 'user_1',
    username: 'alice@example.com',
    email: 'alice@example.com',
    name: 'Alice',
    active: true,
    authMethods: ['oidc'],
    internalGroups: ['finance'],
    oidcData: { subject: 'alice-sub', provider: 'entra' },
    governancePending: true
  };
  const admin = {
    id: 'user_2',
    username: 'root',
    active: true,
    authMethods: ['local'],
    internalGroups: ['admins']
  };
  const GOVERNANCE = 'chat-governance';

  it('joins the governance group at the first sign-in as an admin, with this session', async () => {
    const file = seed({ user_1: pending, user_2: admin });
    const user = await login(file, ['entra-admins-guid']);
    assert.ok(user.manualGroups.includes(GOVERNANCE));
    const record = stored(file).user_1;
    assert.deepEqual(record.internalGroups, ['finance', GOVERNANCE]);
    assert.equal(record.governancePending, undefined);
  });

  it('is decided once: who is no admin then does not join by becoming one later', async () => {
    const file = seed({ user_1: pending, user_2: admin });
    await login(file, ['entra-staff-guid']);
    assert.equal(stored(file).user_1.governancePending, undefined);
    const later = await login(file, ['entra-admins-guid']);
    assert.ok(!later.manualGroups.includes(GOVERNANCE));
    assert.deepEqual(stored(file).user_1.internalGroups, ['finance']);
  });

  it('does not go by an admin group somebody gave the person after the update', async () => {
    const file = seed({
      user_1: { ...pending, internalGroups: ['finance', 'admins'] },
      user_2: admin
    });
    const user = await login(file, ['entra-staff-guid']);
    assert.ok(!user.manualGroups.includes(GOVERNANCE));
    assert.deepEqual(stored(file).user_1.internalGroups, ['finance', 'admins']);
  });

  it('stays open while the provider sends only a part of the groups', async () => {
    const file = seed({ user_1: pending, user_2: admin });
    await login(file, ['entra-staff-guid'], { groupsIncomplete: true });
    assert.equal(stored(file).user_1.governancePending, true);
    await login(file, ['entra-admins-guid'], { groupsIncomplete: true });
    assert.deepEqual(stored(file).user_1.internalGroups, ['finance', GOVERNANCE]);
  });

  it('does not touch an admin without the mark, whom the update left out on purpose', async () => {
    const { governancePending: _pending, ...settled } = pending;
    const file = seed({ user_1: settled, user_2: admin });
    await login(file, ['entra-admins-guid']);
    assert.deepEqual(stored(file).user_1.internalGroups, ['finance']);
  });
});
