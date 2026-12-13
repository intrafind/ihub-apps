// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A group an admin takes away or grants applies from the next request, not
 * when the session token expires (#1737).
 *
 * Signs in the way each provider does (the real persist and the real
 * `generateJwt`), changes the user's `internalGroups` in users.json, and sends
 * the same token through the real `jwtAuth`:
 *
 * - local: the groups are worked out again from the record,
 * - OIDC, LDAP, Teams, NTLM: the manually assigned groups follow the record,
 *   the groups the sign-in grants anyway stay,
 * - a token minted before the `manualGroups` claim keeps its groups,
 * - what is copied from a session follows the record the same way: the groups
 *   of a personal API key's owner and those of an OAuth authorization-code
 *   token.
 *
 * Native-ESM jest, like jwt-persisted-user-validation.test.js.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const SECRET = 'jwt-session-groups-secret';
process.env.JWT_SECRET = SECRET;

const USERS_KEY = 'config/users.json';
const CLIENTS_KEY = 'config/oauth-clients.json';

const state = {
  platform: {},
  cache: null, // this worker's copy of users.json
  disk: null, // the shared users.json
  clients: null, // oauth-clients.json
  storeUnreadable: false,
  cacheReadFails: false,
  storeReads: 0
};

const clone = value => (value === null || value === undefined ? value : structuredClone(value));

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => state.platform,
    get: key => {
      if (key === USERS_KEY) {
        if (state.cacheReadFails) throw new Error('cache entry is corrupt');
        return state.cache ? { data: state.cache } : null;
      }
      if (key === CLIENTS_KEY) return { data: state.clients };
      return null;
    },
    setCacheEntry: (key, data) => {
      if (key === USERS_KEY) state.cache = clone(data);
    },
    getGroups: () => ({ data: { groups: {} } }),
    getAppsForUser: () => []
  }
}));

jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    readJson: () => Promise.resolve(clone(state.disk)),
    readJsonStrict: () => {
      state.storeReads += 1;
      if (state.storeUnreadable) return Promise.reject(new Error('users.json is unreadable'));
      return Promise.resolve(clone(state.disk));
    },
    writeJson: (_relPath, data) => {
      state.disk = clone(data);
      return Promise.resolve();
    },
    // The locked read-modify-write the sign-in path uses (#3638).
    updateJson: async (_relPath, mutate) => {
      const current = clone(state.disk);
      const next = await mutate(current);
      if (next === undefined) return { data: current, written: false };
      state.disk = clone(next);
      return { data: clone(next), written: true };
    }
  }
}));

jest.unstable_mockModule('../configSync.js', () => ({
  // As outside cluster mode: nobody to tell, so nothing was sent.
  announceConfigChange: () => false
}));

// Not under test: promotes the first user to admin when no admin exists.
jest.unstable_mockModule('../utils/adminRescue.js', () => ({
  ensureFirstUserIsAdmin: user => Promise.resolve(user)
}));

jest.unstable_mockModule('../services/TokenStorageService.js', () => ({
  default: { getJwtSecret: () => SECRET, getRSAPrivateKey: () => null, getRSAPublicKey: () => null }
}));

const { default: jwtAuth } = await import('../middleware/jwtAuth.js');
const { validateAndPersistExternalUser } = await import('../utils/userManager.js');
const { generateJwt } = await import('../utils/tokenService.js');
const { manualOnlyGroups, currentSnapshotGroups, currentLocalGroups, currentSessionGroups } =
  await import('../utils/sessionGroups.js');
const { generatePersonalApiKey } = await import('../utils/oauthTokenService.js');

/** What each provider hands to `validateAndPersistExternalUser`. */
const EXTERNAL_USERS = {
  oidc: {
    id: 'idp-subject-1',
    username: 'jdoe',
    name: 'Jane Doe',
    email: 'jane@example.com',
    provider: 'corp-sso',
    groups: ['authenticated'],
    externalGroups: []
  },
  ldap: {
    id: 'ldap-subject-1',
    username: 'jdoe',
    name: 'Jane Doe',
    email: 'jane@example.com',
    authMethod: 'ldap',
    provider: 'corp-ldap',
    groups: ['authenticated'],
    ldapData: { subject: 'ldap-subject-1', username: 'jdoe' }
  },
  teams: {
    id: 'aad-object-id-1',
    username: 'jane@example.com',
    name: 'Jane Doe',
    email: 'jane@example.com',
    provider: 'teams',
    groups: ['authenticated'],
    teamsData: { tenantId: 'tenant-1', upn: 'jane@example.com' }
  },
  ntlm: {
    id: 'CORP\\jdoe',
    username: 'jdoe',
    name: 'Jane Doe',
    email: 'jane@example.com',
    domain: 'CORP',
    authMethod: 'ntlm',
    provider: 'ntlm',
    groups: ['authenticated']
  }
};

const SSO_MODES = Object.keys(EXTERNAL_USERS);

function emptyUsersFile() {
  return { users: {}, metadata: { version: '2.0.0' } };
}

/** Sign in as the provider does: persist, then mint the token from the result. */
async function signIn(mode) {
  const persisted = await validateAndPersistExternalUser(EXTERNAL_USERS[mode], state.platform);
  const { token } = generateJwt(persisted, {
    authMode: mode,
    authProvider: persisted.provider,
    additionalClaims: mode === 'ntlm' ? { domain: persisted.domain } : undefined
  });
  return { token, userId: persisted.id };
}

/** Set a user's manually assigned groups, as Admin → Users does. */
function assignGroups(userId, groups) {
  state.disk.users[userId].internalGroups = [...groups];
  state.cache.users[userId].internalGroups = [...groups];
}

/** Send one request through the real middleware and return its groups. */
async function groupsFor(token) {
  return (await requestUser(token)).groups;
}

/** Send one request through the real middleware and return the user it built. */
async function requestUser(token) {
  const req = {
    headers: { authorization: `Bearer ${token}` },
    cookies: {},
    path: '/api/apps',
    method: 'GET',
    protocol: 'http',
    get: () => undefined
  };
  const res = { status: () => res, json: () => res, clearCookie: () => {} };
  let nextCalled = false;
  await jwtAuth(req, res, () => {
    nextCalled = true;
  });
  expect(nextCalled).toBe(true);
  return req.user;
}

beforeEach(() => {
  state.platform = {
    jwt: { algorithm: 'HS256' },
    auth: { mode: 'local' },
    localAuth: { enabled: true },
    oidcAuth: { enabled: true, allowSelfSignup: true },
    ldapAuth: { enabled: true },
    teamsAuth: { enabled: true, allowSelfSignup: true },
    ntlmAuth: { enabled: true }
  };
  state.disk = emptyUsersFile();
  state.cache = emptyUsersFile();
  state.clients = { clients: {}, metadata: {} };
});

describe('local session', () => {
  function addLocalUser(internalGroups) {
    const record = {
      id: 'user_local_1',
      username: 'jdoe',
      name: 'Jane Doe',
      email: 'jane@example.com',
      active: true,
      authMethods: ['local'],
      internalGroups
    };
    state.disk.users[record.id] = structuredClone(record);
    state.cache.users[record.id] = structuredClone(record);
    // The groups the local sign-in puts into the token.
    return generateJwt(
      { ...record, groups: [...internalGroups, 'authenticated'] },
      { authMode: 'local' }
    ).token;
  }

  it('loses a group as soon as an admin takes it away', async () => {
    const token = addLocalUser(['admins', 'users']);
    expect(await groupsFor(token)).toEqual(expect.arrayContaining(['admins', 'users']));

    assignGroups('user_local_1', ['users']);

    const groups = await groupsFor(token);
    expect(groups).not.toContain('admins');
    expect(groups).toEqual(expect.arrayContaining(['users', 'authenticated']));
  });

  it('gets a group as soon as an admin grants it', async () => {
    const token = addLocalUser(['users']);

    assignGroups('user_local_1', ['users', 'managers']);

    expect(await groupsFor(token)).toContain('managers');
  });
});

describe.each(SSO_MODES)('%s session', mode => {
  /** Sign in once to create the record, assign groups, then sign in again. */
  async function signInWithManualGroups(groups) {
    const { userId } = await signIn(mode);
    assignGroups(userId, groups);
    return signIn(mode);
  }

  it('carries the groups an admin assigned', async () => {
    const { token } = await signInWithManualGroups(['admins']);

    expect(await groupsFor(token)).toEqual(expect.arrayContaining(['admins', 'authenticated']));
  });

  it('loses a manually assigned group as soon as an admin takes it away', async () => {
    const { token, userId } = await signInWithManualGroups(['admins']);

    assignGroups(userId, []);

    const groups = await groupsFor(token);
    expect(groups).not.toContain('admins');
    expect(groups).toContain('authenticated');
  });

  it('gets a group as soon as an admin grants it', async () => {
    const { token, userId } = await signIn(mode);

    assignGroups(userId, ['managers']);

    expect(await groupsFor(token)).toContain('managers');
  });

  it('keeps a group the sign-in grants anyway when an admin removes it by hand', async () => {
    const { token, userId } = await signInWithManualGroups(['authenticated', 'admins']);

    assignGroups(userId, []);

    const groups = await groupsFor(token);
    expect(groups).toContain('authenticated');
    expect(groups).not.toContain('admins');
  });

  it('leaves a token minted before the manualGroups claim as it was', async () => {
    const { userId } = await signIn(mode);
    assignGroups(userId, ['admins']);
    const persisted = await validateAndPersistExternalUser(EXTERNAL_USERS[mode], state.platform);
    delete persisted.manualGroups;
    const { token } = generateJwt(persisted, {
      authMode: mode,
      authProvider: persisted.provider,
      additionalClaims: mode === 'ntlm' ? { domain: persisted.domain } : undefined
    });

    assignGroups(userId, []);

    expect(await groupsFor(token)).toContain('admins');
  });
});

describe('what a session hands on', () => {
  it('names the manual-only groups on req.user for an SSO session', async () => {
    const { userId } = await signIn('oidc');
    assignGroups(userId, ['admins', 'authenticated']);
    const { token } = await signIn('oidc');

    const req = await requestUser(token);

    expect(req.manualGroups).toEqual(['admins']);
  });

  it('names the manual-only groups on req.user for a local session', async () => {
    const record = {
      id: 'user_local_2',
      username: 'jdoe',
      active: true,
      authMethods: ['local'],
      internalGroups: ['admins', 'users']
    };
    state.disk.users[record.id] = structuredClone(record);
    state.cache.users[record.id] = structuredClone(record);
    const { token } = generateJwt(
      { ...record, groups: ['admins', 'users', 'authenticated'] },
      { authMode: 'local' }
    );

    expect((await requestUser(token)).manualGroups).toEqual(['admins', 'users']);
  });
});

describe('personal API key', () => {
  const OWNER_ID = 'user_key_owner';

  function ownerWithKey({ manualGroups } = {}) {
    const owner = {
      id: OWNER_ID,
      username: 'owner',
      active: true,
      authMethods: ['oidc'],
      internalGroups: ['admins']
    };
    state.disk.users[OWNER_ID] = structuredClone(owner);
    state.cache.users[OWNER_ID] = structuredClone(owner);
    state.platform.oauth = {
      enabled: { authz: true, clients: true },
      personalKeys: { enabled: true }
    };
    const client = {
      clientId: 'key-owner-1',
      name: 'Owner key',
      active: true,
      personal: true,
      ownerUserId: OWNER_ID,
      ownerUsername: 'owner',
      // Copied from the owner's session when the key was made.
      ownerGroups: ['authenticated', 'idp-team', 'admins'],
      ...(manualGroups && { ownerManualGroups: manualGroups }),
      scopes: ['mcp:tools'],
      metadata: {}
    };
    state.clients.clients[client.clientId] = client;
    return generatePersonalApiKey(client, 30).api_key;
  }

  it("acts with the owner's groups as users.json assigns them now", async () => {
    const key = ownerWithKey({ manualGroups: ['admins'] });
    expect(await groupsFor(key)).toContain('admins');

    assignGroups(OWNER_ID, ['managers']);

    const groups = await groupsFor(key);
    expect(groups).not.toContain('admins');
    expect(groups).toEqual(expect.arrayContaining(['authenticated', 'idp-team', 'managers']));
  });

  it('keeps the copied groups of a key made before the manual part was recorded', async () => {
    const key = ownerWithKey();

    assignGroups(OWNER_ID, []);

    expect(await groupsFor(key)).toContain('admins');
  });
});

describe('OAuth authorization-code token', () => {
  function mint(userId, claims) {
    return generateJwt(
      { id: userId, username: 'jdoe', ...claims },
      {
        authMode: 'oauth_authorization_code',
        additionalClaims: { client_id: 'mcp-client', scopes: [], aud: 'mcp-client' }
      }
    ).token;
  }

  beforeEach(() => {
    state.platform.oauth = { enabled: { authz: true, clients: true } };
    state.clients.clients['mcp-client'] = { clientId: 'mcp-client', active: true };
  });

  it('loses a manually assigned group as soon as an admin takes it away', async () => {
    const { userId } = await signIn('oidc');
    assignGroups(userId, ['admins']);
    const token = mint(userId, {
      groups: ['authenticated', 'admins'],
      manualGroups: ['admins']
    });
    expect(await groupsFor(token)).toContain('admins');

    assignGroups(userId, []);

    const groups = await groupsFor(token);
    expect(groups).not.toContain('admins');
    expect(groups).toContain('authenticated');
  });

  it('leaves a token without the manualGroups claim as it was', async () => {
    const { userId } = await signIn('oidc');
    const token = mint(userId, { groups: ['authenticated', 'admins'] });

    expect(await groupsFor(token)).toContain('admins');
  });
});

describe('sessionGroups helpers', () => {
  it('names only the manual groups nothing else grants', () => {
    expect(manualOnlyGroups(['admins', 'authenticated', 'admins'], ['authenticated'])).toEqual([
      'admins'
    ]);
    expect(manualOnlyGroups(undefined, ['authenticated'])).toEqual([]);
  });

  it('swaps the earlier manual groups for the current ones', () => {
    const snapshot = { groups: ['authenticated', 'admins'], manualGroups: ['admins'] };
    expect(currentSnapshotGroups(snapshot, { internalGroups: ['managers'] })).toEqual({
      groups: ['authenticated', 'managers'],
      manualGroups: ['managers']
    });
  });

  it('counts the local users fallback as manual, and keeps an empty list empty', () => {
    expect(currentSessionGroups({ authMode: 'local' }, { id: 'u1' }, {})).toEqual({
      groups: ['users', 'authenticated'],
      manualGroups: ['users']
    });
    expect(
      currentSessionGroups({ authMode: 'local' }, { id: 'u1', internalGroups: [] }, {})
    ).toEqual({ groups: ['authenticated'], manualGroups: [] });
  });

  it('keeps the users fallback of a shipped local user in a copy', () => {
    const record = { id: 'u1', passwordHash: '$2b$12$x' };
    const session = currentSessionGroups({ authMode: 'local' }, record, {});
    expect([...currentSnapshotGroups(session, record).groups].sort()).toEqual(
      [...session.groups].sort()
    );
  });

  it('leaves a copy without a manual part as it was', () => {
    expect(currentSnapshotGroups({ groups: ['admins'] }, { internalGroups: [] })).toEqual({
      groups: ['admins'],
      manualGroups: undefined
    });
  });

  it('works out local groups like the local sign-in', () => {
    expect(currentLocalGroups({ id: 'u1', internalGroups: ['users'] }, {})).toEqual([
      'users',
      'authenticated'
    ]);
    expect(currentLocalGroups({ id: 'u1' }, {})).toEqual(['users', 'authenticated']);
  });
});
