// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who a log line names when someone acts on another account, or when the
 * actor is not a person at all.
 *
 * The logger adds the request's user to every line unless the caller already
 * passed the same field ("caller fields win", `utils/logger.js`). So:
 *
 * - a shared service function that names the account it acts on must give it
 *   a role (`account`), or an admin calling it vanishes from the line behind
 *   the subject's `user.hash`;
 * - a system principal (`dcr`, `user-deletion`, `agent:<id>`, `run:<id>`, …)
 *   is logged in clear as `actorKind`, never hashed into a meaningless
 *   pseudonym; only person ids go through `userLogFields()`;
 * - the request's own user is not named a second time under another role.
 *
 * The lines are captured from the real logger, inside a request context that
 * names an admin, the way they reach the log backend.
 */
import { jest, afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import winston from 'winston';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-log-actor-')));
fs.mkdirSync(path.join(ROOT, 'contents'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';
process.env.TOKEN_ENCRYPTION_KEY = 'b'.repeat(64);

// oauth-clients.json lives in the config store; an in-memory copy is enough here.
const clientsState = { disk: null, cache: null };
jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => ({}),
    get: key =>
      key === 'config/oauth-clients.json' && clientsState.cache
        ? { data: clientsState.cache }
        : null,
    setCacheEntry: (key, data) => {
      if (key === 'config/oauth-clients.json') clientsState.cache = structuredClone(data);
    }
  }
}));
jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    readJson: async () => (clientsState.disk ? structuredClone(clientsState.disk) : null),
    writeJson: async (_relPath, data) => {
      clientsState.disk = structuredClone(data);
    },
    updateJson: async (_relPath, mutate) => {
      const next = await mutate(clientsState.disk ? structuredClone(clientsState.disk) : null);
      if (next === undefined) return { data: structuredClone(clientsState.disk), written: false };
      clientsState.disk = structuredClone(next);
      return { data: next, written: true };
    }
  }
}));
jest.unstable_mockModule('../configSync.js', () => ({ announceConfigChange: () => {} }));

const {
  actorLogFields,
  configureIdentity,
  pseudonymise,
  resetIdentityForTests,
  setPseudonymKeySource,
  systemActorFields
} = await import('../telemetry/identity.js');
const { addLogTransport } = await import('../utils/logger.js');
const { runWithContext } = await import('../utils/requestContext.js');
const { grantConsent } = await import('../utils/consentStore.js');
const { storeRefreshToken, generateRefreshToken } = await import('../utils/refreshTokenStore.js');
const { revokeConnection, revokeConnectionsForUser } =
  await import('../services/oauth/ConnectionService.js');
const { default: tokenStorage } = await import('../services/TokenStorageService.js');
const { tokenStorageIdFor } = await import('../services/integrations/auth/tokenSecrets.js');
const { createOAuthClient, deleteOAuthClient, deletePersonalClientsByOwner } =
  await import('../utils/oauthClientManager.js');
const { writeMemory } = await import('../agents/memory/memoryFile.js');
const { writeInbox } = await import('../agents/inbox/inboxStore.js');

const KEY = 'a'.repeat(64);
const ADMIN = 'admin-1';
const SUBJECT = 'jdoe@corp.example';
/** An OIDC subject, filed under a hashed storage id. */
const OIDC_SUBJECT = 'idp|jdoe';
const CLIENTS_FILE = 'contents/config/oauth-clients.json';
const captured = [];

const hashOf = id => pseudonymise(id, 'user');

/** Run `fn` inside a request of ADMIN; returns the lines it logged. */
async function linesOfAdminRequest(fn) {
  const before = captured.length;
  // runWithContext does not hand back the callback's promise.
  await new Promise((resolve, reject) => {
    runWithContext({ userId: ADMIN }, () => Promise.resolve(fn()).then(resolve, reject));
  });
  return captured.slice(before);
}

/** The captured lines with this message. */
const withMessage = (lines, message) => lines.filter(line => line.message === message);

beforeAll(async () => {
  addLogTransport(
    new (class extends winston.Transport {
      log(info, callback) {
        captured.push(info);
        callback();
      }
    })()
  );
  await tokenStorage.initializeEncryptionKey();
});

beforeEach(() => {
  resetIdentityForTests();
  setPseudonymKeySource(() => KEY);
  configureIdentity({ spans: { userIdMode: 'pseudonymised' } });
});

afterAll(() => {
  resetIdentityForTests();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('actorLogFields() and systemActorFields()', () => {
  test.each([
    ['dcr', 'dcr'],
    ['user-deletion', 'user-deletion'],
    ['system', 'system'],
    ['admin', 'admin'],
    ['agent:triage', 'agent'],
    ['agent:run-1:ab12cd34', 'agent'],
    ['run:run-42', 'run'],
    ['compose:run-42', 'compose'],
    ['memory-finalize:agent', 'memory-finalize']
  ])(
    'Given the system principal %s, When it is logged as the actor, Then it appears in clear as actorKind %s and is not hashed',
    (principal, kind) => {
      expect(actorLogFields(principal, 'author')).toEqual({ actorKind: kind });
      expect(systemActorFields(principal)).toEqual({ actorKind: kind });
    }
  );

  test('Given memory-finalize on behalf of a user, When logged, Then the kind is clear and the user is named by role', () => {
    expect(actorLogFields(`memory-finalize:${SUBJECT}`, 'author')).toEqual({
      actorKind: 'memory-finalize',
      'author.user.hash': hashOf(SUBJECT)
    });
  });

  test('Given a person, When logged as the actor, Then only the role-scoped pseudonym appears', () => {
    expect(actorLogFields(SUBJECT, 'author')).toEqual({ 'author.user.hash': hashOf(SUBJECT) });
    expect(systemActorFields(SUBJECT)).toEqual({});
  });

  test('Given no principal, When logged, Then nothing is added', () => {
    expect(actorLogFields(undefined, 'author')).toEqual({});
    expect(systemActorFields(null)).toEqual({});
  });
});

describe('an admin acting on another account keeps the admin on the line', () => {
  test("Given an admin revokes a user's OAuth connection, When the services log, Then every line names the admin as user.hash and the user as account.user.hash", async () => {
    await grantConsent('client-a', SUBJECT, ['openid']);
    await storeRefreshToken(generateRefreshToken(), {
      clientId: 'client-a',
      userId: SUBJECT,
      scopes: ['openid'],
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    });

    const lines = await linesOfAdminRequest(() => revokeConnection('client-a', SUBJECT));

    const named = [
      ...withMessage(lines, 'Consent revoked'),
      ...withMessage(lines, 'Refresh tokens revoked for connection'),
      ...withMessage(lines, '[OAuth] Connection revoked')
    ];
    expect(named).toHaveLength(3);
    for (const line of named) {
      expect(line['user.hash']).toBe(hashOf(ADMIN));
      expect(line['account.user.hash']).toBe(hashOf(SUBJECT));
    }
  });

  test('Given an admin deletes a user, When their connections are revoked, Then every line names the admin as user.hash and the user as account.user.hash', async () => {
    await grantConsent('client-b', SUBJECT, ['openid']);
    await storeRefreshToken(generateRefreshToken(), {
      clientId: 'client-b',
      userId: SUBJECT,
      scopes: ['openid'],
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    });

    const lines = await linesOfAdminRequest(() => revokeConnectionsForUser(SUBJECT));

    const named = [
      ...withMessage(lines, 'Consents revoked for user'),
      ...withMessage(lines, 'Refresh tokens revoked for user'),
      ...withMessage(lines, '[OAuth] All connections revoked for user')
    ];
    expect(named).toHaveLength(3);
    for (const line of named) {
      expect(line['user.hash']).toBe(hashOf(ADMIN));
      expect(line['account.user.hash']).toBe(hashOf(SUBJECT));
    }
  });

  test("Given an admin deletes a user's stored tokens filed under a hashed storage id, When logged, Then the account is the real user's pseudonym and the admin stays user.hash", async () => {
    const storageId = tokenStorageIdFor(OIDC_SUBJECT);
    expect(storageId).not.toBe(OIDC_SUBJECT); // `|` is not file-name safe: `u_<sha>`
    await tokenStorage.storeUserTokens(
      storageId,
      'oidc-login',
      { accessToken: 'a', refreshToken: 'r' },
      'idp',
      { accountId: OIDC_SUBJECT }
    );

    const lines = await linesOfAdminRequest(() =>
      tokenStorage.deleteUserTokens(storageId, 'oidc-login', 'idp', { accountId: OIDC_SUBJECT })
    );

    const [line] = withMessage(lines, 'Tokens deleted for user');
    expect(line['user.hash']).toBe(hashOf(ADMIN));
    expect(line['account.user.hash']).toBe(hashOf(OIDC_SUBJECT));
    expect(line['account.user.hash']).not.toBe(hashOf(storageId));
  });
});

describe('OAuth client changes name system principals in clear and the request user once', () => {
  test('Given a client registered by DCR, When logged, Then actorKind is dcr and no actor pseudonym is written', async () => {
    const lines = await linesOfAdminRequest(() =>
      createOAuthClient({ name: 'DCR client', scopes: [] }, CLIENTS_FILE, 'dcr')
    );

    const [line] = withMessage(lines, '[OAuth] Client created');
    expect(line.actorKind).toBe('dcr');
    expect(line).not.toHaveProperty('actor.user.hash');
    expect(line['user.hash']).toBe(hashOf(ADMIN));
  });

  test("Given an admin deletes a client, When logged, Then the admin is named once, as the request's user", async () => {
    const { clientId } = await createOAuthClient(
      { name: 'Admin client', scopes: [] },
      CLIENTS_FILE,
      ADMIN
    );

    const lines = await linesOfAdminRequest(() => deleteOAuthClient(clientId, CLIENTS_FILE, ADMIN));

    const [line] = withMessage(lines, 'OAuth client deleted');
    expect(line['user.hash']).toBe(hashOf(ADMIN));
    expect(line).not.toHaveProperty('actor.user.hash');
    expect(line).not.toHaveProperty('actorKind');
  });

  test('Given user deletion removes personal keys, When logged, Then actorKind is user-deletion, the owner is named by role and the admin stays user.hash', async () => {
    await createOAuthClient(
      { name: 'Personal key', scopes: [], personal: true, ownerUserId: SUBJECT },
      CLIENTS_FILE,
      SUBJECT
    );

    const lines = await linesOfAdminRequest(() =>
      deletePersonalClientsByOwner(CLIENTS_FILE, SUBJECT, 'user-deletion')
    );

    const [line] = withMessage(lines, 'Personal OAuth clients deleted with their owner');
    expect(line.actorKind).toBe('user-deletion');
    expect(line['owner.user.hash']).toBe(hashOf(SUBJECT));
    expect(line['user.hash']).toBe(hashOf(ADMIN));
    expect(line).not.toHaveProperty('actor.user.hash');
  });
});

describe('agent memory and inbox writes name a system author by kind', () => {
  test('Given memory-finalize writes on behalf of a user, When logged, Then actorKind is memory-finalize and the user is author.user.hash', async () => {
    const lines = await linesOfAdminRequest(() =>
      writeMemory('triage', { content: 'note', updatedBy: `memory-finalize:${SUBJECT}` })
    );

    const [line] = withMessage(lines, 'Memory written');
    expect(line.actorKind).toBe('memory-finalize');
    expect(line['author.user.hash']).toBe(hashOf(SUBJECT));
    expect(JSON.stringify(line)).not.toContain(SUBJECT);
  });

  test('Given an agent writes an inbox, When logged, Then actorKind is agent and no author pseudonym is written', async () => {
    const lines = await linesOfAdminRequest(() =>
      writeInbox('triage', { body: '- [ ] item\n', updatedBy: 'agent:triage' })
    );

    const [line] = withMessage(lines, 'Inbox written');
    expect(line.actorKind).toBe('agent');
    expect(line).not.toHaveProperty('author.user.hash');
  });

  test('Given a person writes an inbox, When logged, Then the person is author.user.hash', async () => {
    const lines = await linesOfAdminRequest(() =>
      writeInbox('triage', { body: '- [ ] other\n', updatedBy: SUBJECT })
    );

    const [line] = withMessage(lines, 'Inbox written');
    expect(line['author.user.hash']).toBe(hashOf(SUBJECT));
    expect(line).not.toHaveProperty('actorKind');
  });
});
