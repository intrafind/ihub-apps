// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What deleting a user takes with it.
 *
 * Removing the users.json record ends the user's access, but not the rest of
 * what is filed under their id: connections, personal API keys, the credentials
 * they stored for other systems, tasks and content. Left behind it is personal
 * data nobody can reach any more, and a personal API key would keep
 * authenticating for an owner who no longer exists.
 *
 * The properties this suite keeps true:
 *
 * - **Only that user's.** Every store removes the deleted user's entries and
 *   leaves everyone else's, including entries that merely look alike.
 * - **One failing step does not strand the rest.** A single unreadable store
 *   must not leave the user's other credentials behind.
 * - **The cleanup is not part of the request.** It starts at once and the caller
 *   does not wait for it.
 *
 * Native-ESM jest (`NODE_OPTIONS=--experimental-vm-modules`); see the
 * `test:auth-routes` npm script.
 */

import { jest } from '@jest/globals';
import os from 'os';
import path from 'path';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync, readFileSync } from 'fs';
import { createHash } from 'crypto';

const state = {
  rootDir: mkdtempSync(path.join(os.tmpdir(), 'ihub-user-deletion-')),
  platform: {}
};

// Outside `contents/` on purpose: the clients file is then written directly
// rather than through the configuration store.
const CLIENTS_FILE = path.join(state.rootDir, 'oauth-clients.json');

jest.unstable_mockModule('../pathUtils.js', () => ({
  getRootDir: () => state.rootDir
}));

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => state.platform,
    get: () => null,
    setCacheEntry: () => undefined
  }
}));

jest.unstable_mockModule('../configSync.js', () => ({
  announceConfigChange: () => undefined
}));

const { grantConsent, hasConsent, listConsents } = await import('../utils/consentStore.js');
const { generateRefreshToken, storeRefreshToken, consumeRefreshToken } =
  await import('../utils/refreshTokenStore.js');
const { revokeConnectionsForUser } = await import('../services/oauth/ConnectionService.js');
const { deletePersonalClientsByOwner, loadOAuthClients } =
  await import('../utils/oauthClientManager.js');
const { default: tokenStorageService } = await import('../services/TokenStorageService.js');
const { tokenStorageIdFor } = await import('../services/integrations/auth/tokenSecrets.js');
const { deleteChatsOfOwner } = await import('../services/chat/chatDeletion.js');
const {
  USER_CLEANUP_STEPS,
  USER_CLEANUPS_NAMESPACE,
  cleanUpDeletedUser,
  startUserCleanup,
  waitForUserCleanups,
  retryUserCleanups,
  retryUserCleanupsAtBoot,
  cleanupRetryAuditEntry,
  BOOT_RETRY_LOCK_WAIT_MS
} = await import('../services/userDeletion.js');

const SCOPES = ['openid'];

describe('refresh tokens', () => {
  it('are revoked for every client of the user, and only that user', async () => {
    const [a1, a2, b1] = [generateRefreshToken(), generateRefreshToken(), generateRefreshToken()];
    await storeRefreshToken(a1, { clientId: 'client-one', userId: 'alice', scopes: SCOPES });
    await storeRefreshToken(a2, { clientId: 'client-two', userId: 'alice', scopes: SCOPES });
    await storeRefreshToken(b1, { clientId: 'client-one', userId: 'bob', scopes: SCOPES });

    const { refreshTokensRevoked } = await revokeConnectionsForUser('alice');

    expect(refreshTokensRevoked).toBe(2);
    expect(await consumeRefreshToken(a1)).toBeNull();
    expect(await consumeRefreshToken(a2)).toBeNull();
    expect(await consumeRefreshToken(b1)).toMatchObject({ userId: 'bob' });
  });
});

describe('consents', () => {
  it('are removed for every client of the user, lapsed ones too, and only that user', async () => {
    await grantConsent('client-one', 'carol', SCOPES);
    await grantConsent('client-two', 'carol', SCOPES);
    await grantConsent('client-one', 'dave', SCOPES);
    // A user whose id is a prefix of another's must not take theirs along.
    await grantConsent('client-one', 'carol-2', SCOPES);
    const store = path.join(state.rootDir, 'contents', 'data', 'oauth-consent.json');
    const stored = JSON.parse(readFileSync(store, 'utf8'));
    stored.consents['client-two:carol'].expiresAt = '2000-01-01T00:00:00.000Z';
    writeFileSync(store, JSON.stringify(stored));

    const { consentsRevoked } = await revokeConnectionsForUser('carol');

    expect(consentsRevoked).toBe(2);
    expect(hasConsent('client-one', 'carol', SCOPES)).toBe(false);
    expect(hasConsent('client-one', 'dave', SCOPES)).toBe(true);
    expect(hasConsent('client-one', 'carol-2', SCOPES)).toBe(true);
    expect(listConsents({ userId: 'carol' })).toEqual([]);
  });

  it('removes nothing, and does not write, for a user without any', async () => {
    expect(await revokeConnectionsForUser('nobody')).toEqual({
      consentsRevoked: 0,
      refreshTokensRevoked: 0
    });
    expect(await revokeConnectionsForUser('')).toEqual({
      consentsRevoked: 0,
      refreshTokensRevoked: 0
    });
  });
});

describe('personal API keys', () => {
  const client = (clientId, extra = {}) => ({
    clientId,
    name: clientId,
    active: true,
    ...extra
  });

  beforeEach(() => {
    writeFileSync(
      CLIENTS_FILE,
      JSON.stringify({
        clients: {
          'key-alice-1': client('key-alice-1', { personal: true, ownerUserId: 'alice' }),
          'key-alice-2': client('key-alice-2', { personal: true, ownerUserId: 'alice' }),
          'key-bob': client('key-bob', { personal: true, ownerUserId: 'bob' }),
          // Made by alice, but a client other people use: not hers to take away.
          shared: client('shared', { createdBy: 'alice' }),
          // Owner field without being a personal key.
          odd: client('odd', { ownerUserId: 'alice' })
        },
        metadata: { version: '1.0.0' }
      })
    );
  });

  it('are deleted with their owner, and only theirs', async () => {
    const removed = await deletePersonalClientsByOwner(CLIENTS_FILE, 'alice', 'test');

    expect(removed.sort()).toEqual(['key-alice-1', 'key-alice-2']);
    const left = Object.keys(JSON.parse(readFileSync(CLIENTS_FILE, 'utf8')).clients).sort();
    expect(left).toEqual(['key-bob', 'odd', 'shared']);
    expect(Object.keys(loadOAuthClients(CLIENTS_FILE).clients)).not.toContain('key-alice-1');
  });

  it('leave the file alone when the user has none', async () => {
    const before = readFileSync(CLIENTS_FILE, 'utf8');

    expect(await deletePersonalClientsByOwner(CLIENTS_FILE, 'nobody', 'test')).toEqual([]);
    expect(await deletePersonalClientsByOwner(CLIENTS_FILE, '', 'test')).toEqual([]);
    expect(readFileSync(CLIENTS_FILE, 'utf8')).toBe(before);
  });
});

describe('integration and MCP tokens', () => {
  const dir = service => path.join(state.rootDir, 'contents', 'integrations', service);
  const put = (service, file) => {
    mkdirSync(dir(service), { recursive: true });
    writeFileSync(path.join(dir(service), file), '{}');
  };
  const files = service => (existsSync(dir(service)) ? readdirSync(dir(service)).sort() : []);

  it('are deleted across services and providers for the user, and only that user', async () => {
    put('jira', 'erin__jira-cloud.json');
    put('jira', 'erin__jira-onprem.json');
    put('jira', 'frank__jira-cloud.json');
    put('office365', 'erin__tenant-a.json');
    // The legacy single slot, and a user whose id merely starts with the same letters.
    put('nextcloud', 'erin.json');
    put('nextcloud', 'erin-2__server.json');
    put('nextcloud', 'erinaceous.json');

    const removed = await tokenStorageService.deleteAllTokensForStorageIds(['erin']);

    expect(removed).toBe(4);
    expect(files('jira')).toEqual(['frank__jira-cloud.json']);
    expect(files('office365')).toEqual([]);
    expect(files('nextcloud')).toEqual(['erin-2__server.json', 'erinaceous.json']);
  });

  it('also reach the files an MCP server keeps under a hashed id', async () => {
    const odd = 'auth0|507f1f77bcf86cd799439011';
    const hashed = tokenStorageIdFor(odd);
    expect(hashed).not.toBe(odd);
    put('mcp', `${hashed}__server-a.json`);
    put('mcp', `${tokenStorageIdFor('someone-else')}__server-a.json`);

    const removed = await tokenStorageService.deleteAllTokensForStorageIds([
      odd,
      tokenStorageIdFor(odd)
    ]);

    expect(removed).toBe(1);
    expect(files('mcp')).toEqual([`${tokenStorageIdFor('someone-else')}__server-a.json`]);
  });

  it('ignore ids that are not file names, and a store that does not exist', async () => {
    expect(await tokenStorageService.deleteAllTokensForStorageIds(['../../etc/passwd', ''])).toBe(
      0
    );
    const previous = tokenStorageService.storageBasePath;
    tokenStorageService.storageBasePath = path.join(state.rootDir, 'not-there');
    try {
      expect(await tokenStorageService.deleteAllTokensForStorageIds(['erin'])).toBe(0);
    } finally {
      tokenStorageService.storageBasePath = previous;
    }
  });
});

describe('chats of an owner', () => {
  /** A repository holding `chats`, listing at most `visible` of them at a time. */
  const fakeRepository = (chats, { visible = Infinity } = {}) => {
    const live = new Map(chats.map(chat => [chat.id, chat]));
    return {
      live,
      isAvailable: () => true,
      listChats: jest.fn((_ownerId, { limit, cursor }) => {
        const all = [...live.values()].slice(0, visible);
        const start = cursor ? Number(cursor) : 0;
        const items = all.slice(start, start + limit);
        const nextCursor = start + limit < all.length ? String(start + limit) : null;
        return Promise.resolve({ items, nextCursor });
      }),
      deleteChat: jest.fn(id =>
        Promise.resolve({ deleted: live.delete(id), runIds: [`run-of-${id}`] })
      )
    };
  };
  const deps = () => ({
    deleteRun: jest.fn(() => Promise.resolve()),
    removeWorkflowState: jest.fn(() => Promise.resolve()),
    deleteShares: jest.fn(() => Promise.resolve()),
    component: 'Test'
  });
  const chat = (id, extra = {}) => ({ id, ...extra });

  it('all go, across pages, each through the cascade', async () => {
    const chats = Array.from({ length: 250 }, (_, i) => chat(`c${i}`));
    const repository = fakeRepository(chats);
    const cascade = deps();

    expect(await deleteChatsOfOwner(repository, 'alice', cascade)).toBe(250);

    expect(repository.live.size).toBe(0);
    expect(cascade.deleteRun).toHaveBeenCalledTimes(250);
    expect(cascade.removeWorkflowState).toHaveBeenCalledTimes(250);
    expect(cascade.deleteShares).toHaveBeenCalledTimes(250);
  });

  it('are listed again when one listing could not show them all', async () => {
    const chats = Array.from({ length: 12 }, (_, i) => chat(`c${i}`));
    const repository = fakeRepository(chats, { visible: 5 });

    expect(await deleteChatsOfOwner(repository, 'alice', deps())).toBe(12);
    expect(repository.live.size).toBe(0);
  });

  it('stop at a chat that will not go instead of looping', async () => {
    const repository = fakeRepository([chat('stuck')]);
    repository.deleteChat = jest.fn(() => Promise.resolve({ deleted: false, runIds: [] }));

    expect(await deleteChatsOfOwner(repository, 'alice', deps())).toBe(0);
    expect(repository.listChats).toHaveBeenCalledTimes(1);
  });

  it('stop a chat that is still generating before removing it', async () => {
    const order = [];
    const repository = fakeRepository([chat('busy', { status: 'running' }), chat('idle')]);
    const original = repository.deleteChat;
    repository.deleteChat = jest.fn(id => {
      order.push(`delete ${id}`);
      return original(id);
    });
    const stopChat = jest.fn(c => Promise.resolve(order.push(`stop ${c.id}`)));

    await deleteChatsOfOwner(repository, 'alice', { ...deps(), stopChat });

    expect(order).toEqual(['stop busy', 'delete busy', 'delete idle']);
  });

  it('do nothing without an owner or a store', async () => {
    const repository = fakeRepository([chat('c1')]);
    expect(await deleteChatsOfOwner(repository, '', deps())).toBe(0);
    repository.isAvailable = () => false;
    expect(await deleteChatsOfOwner(repository, 'alice', deps())).toBe(0);
    expect(repository.live.size).toBe(1);
  });
});

describe('run evidence', () => {
  it('removes the evidence of the user runs without a chat and leftover chat evidence, and only theirs', async () => {
    const { startTestStorage } = await import('./helpers/testStorage.js');
    const { getChatEvidenceRepository } =
      await import('../services/chat/ChatEvidenceRepository.js');
    const storage = await startTestStorage({ prefix: 'ihub-user-deletion-evidence-' });
    try {
      const evidence = getChatEvidenceRepository();
      const write = (runId, ownerId) =>
        evidence.writeRecord('run', runId, { runId }, new Map([['a'.repeat(64), '"x"']]), {
          ownerId,
          maxContentBytes: 1000
        });
      await write('run-alice-1', 'alice');
      await write('run-bob-1', 'bob');
      // Chat evidence a failed chat delete left behind.
      await evidence.writeRecord('chat', 'chat-alice-left', { messageId: 'm' }, new Map(), {
        ownerId: 'alice'
      });

      const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'runEvidence');
      expect(await step.run('alice', {})).toEqual({ removed: 2 });
      expect(await evidence.getRecord('chat', 'chat-alice-left', 'm')).toBeNull();
      expect(await evidence.getRecord('run', 'run-alice-1')).toBeNull();
      expect(await evidence.getContent('run', 'run-alice-1', 'a'.repeat(64))).toBeNull();
      expect(await evidence.getRecord('run', 'run-bob-1')).not.toBeNull();
    } finally {
      await storage.stop();
    }
  });
});

describe('personal apps', () => {
  const person = id => ({ id, name: id });
  const content = text => ({
    name: { en: 'Helper' },
    description: { en: 'Helps' },
    system: { en: text },
    icon: 'sparkles',
    color: '#4F46E5',
    variables: [],
    starterPrompts: [],
    capabilities: { upload: false, webSearch: false, skills: false, integrations: [] }
  });

  let storage;
  let repository;
  let cleanUpUserAppsOfUser;
  let revisionsNamespace;

  beforeEach(async () => {
    const { startTestStorage } = await import('./helpers/testStorage.js');
    const { UserAppRepository, USER_APP_REVISIONS_NAMESPACE } =
      await import('../services/userApps/UserAppRepository.js');
    ({ cleanUpUserAppsOfUser } = await import('../services/userApps/userAppUserCleanup.js'));
    storage = await startTestStorage({ prefix: 'ihub-user-deletion-apps-' });
    revisionsNamespace = USER_APP_REVISIONS_NAMESPACE;
    repository = new UserAppRepository({
      documents: storage.provider.documents,
      locks: storage.provider.locks,
      snapshotOf: user => ({ userId: user.id, groups: [] })
    });
  });

  afterEach(async () => {
    await storage.stop();
  });

  const create = (owner, text = 'Be kind.') =>
    repository.create({
      owner: person(owner),
      ownerPrincipal: { userId: owner, groups: [] },
      content: content(text),
      language: 'en'
    });

  /** Every stored content state, kept ones of deleted apps included. */
  const storedStates = async () =>
    (await storage.provider.documents.list(revisionsNamespace, { limit: 200, includeData: true }))
      .items;

  it('go with their owner, with every stored content state, and only theirs', async () => {
    const mine = await create('alice');
    await repository.update(mine.id, content('Be brief.'), { actor: person('alice') });
    await repository.setMembers(mine.id, [{ type: 'user', id: 'bob', role: 'user' }], {
      actor: person('alice')
    });
    // An app alice deleted earlier: its newest state is kept for 90 days.
    const earlier = await create('alice', 'Old text.');
    await repository.delete(earlier.id);
    const bobs = await create('bob');
    // A user whose id starts with hers must keep theirs.
    const lookalike = await create('alice-2');
    expect(await repository.listDeletedStates('alice')).toHaveLength(1);

    const outcome = await cleanUpUserAppsOfUser('alice', { repository });

    expect(outcome).toEqual({
      removed: 1,
      statesRemoved: 1,
      membershipsDropped: 0,
      offersCleared: 0
    });
    expect(await repository.get(mine.id)).toBeNull();
    expect(await repository.listRevisions(mine.id)).toEqual([]);
    expect(await repository.listDeletedStates('alice')).toEqual([]);
    expect(await repository.listSharedWith(['user:bob'])).toEqual([]);
    expect(await repository.get(bobs.id)).not.toBeNull();
    expect(await repository.get(lookalike.id)).not.toBeNull();
    // What is left in the store belongs to the two other owners.
    expect((await storedStates()).map(doc => doc.data.ownerId).sort()).toEqual(['alice-2', 'bob']);
  });

  it('drops the memberships of the user and clears offers made to them', async () => {
    const shared = await create('bob');
    await repository.setMembers(
      shared.id,
      [
        { type: 'user', id: 'alice', role: 'editor' },
        { type: 'user', id: 'carol', role: 'user' }
      ],
      { actor: person('bob') }
    );
    const offered = await create('bob');
    await repository.setOffer(offered.id, person('alice'), { actor: person('bob') });
    // An offer to someone else is not hers to clear.
    const other = await create('bob');
    await repository.setOffer(other.id, person('carol'), { actor: person('bob') });

    const outcome = await cleanUpUserAppsOfUser('alice', { repository });

    expect(outcome).toMatchObject({ removed: 0, membershipsDropped: 1, offersCleared: 1 });
    expect((await repository.get(shared.id)).members.map(member => member.id)).toEqual(['carol']);
    expect((await repository.get(offered.id)).pendingOwner).toBeNull();
    expect((await repository.get(other.id)).pendingOwner.id).toBe('carol');
    expect(await repository.listSharedWith(['user:alice'])).toEqual([]);
    expect(await repository.countOpenOffers('bob')).toBe(1);
  });

  it('leaves an app alone whose offer was accepted since the listing', async () => {
    const app = await create('alice');
    const offered = await repository.setOffer(app.id, person('bob'), { actor: person('alice') });
    // The accept lands between the listing of her apps and the delete under the lock.
    const listOwned = repository.listOwned.bind(repository);
    repository.listOwned = async ownerId => {
      const owned = await listOwned(ownerId);
      await repository.acceptOffer(app.id, {
        receiver: person('bob'),
        ownerPrincipal: { userId: 'bob', groups: [] },
        expectedRevision: offered.revision
      });
      return owned;
    };

    const outcome = await cleanUpUserAppsOfUser('alice', { repository });

    expect(outcome.removed).toBe(0);
    const kept = await repository.get(app.id);
    expect(kept.owner.id).toBe('bob');
    expect(await repository.listRevisions(app.id)).toHaveLength(1);
  });

  it('runs as a step of the user cleanup, and does nothing without a store', async () => {
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'userApps');
    expect(step.kind).toBe('content');
    const { UserAppRepository } = await import('../services/userApps/UserAppRepository.js');
    expect(await cleanUpUserAppsOfUser('alice', { repository: new UserAppRepository() })).toEqual({
      removed: 0,
      statesRemoved: 0,
      membershipsDropped: 0,
      offersCleared: 0
    });
  });
});

describe('the cleanup', () => {
  const step = (name, run) => ({ name, run: jest.fn(run) });

  it('covers what a user owns, in an order that stops a task before its chats go', () => {
    const names = USER_CLEANUP_STEPS.map(entry => entry.name);

    expect(names).toEqual([
      'personalApiKeys',
      'oauthConnections',
      'integrationTokens',
      'integrationConnections',
      'mcpConnections',
      'integrationSignIns',
      'protocolTasks',
      'interactions',
      'workflowExecutions',
      'runJobs',
      'scheduledTasks',
      'pendingEvents',
      'notifications',
      'chats',
      'chatsSharedWithUser',
      'runs',
      'workflowState',
      'conversationState',
      'translations',
      'chatExports',
      'websiteCorpus',
      'provenanceRecords',
      'runEvidence',
      'userPrompts',
      'aiAcknowledgements',
      'agentChanges',
      'integrationPreferences',
      'userProjects',
      'userApps',
      'userSkills',
      'userWorkflows',
      'agents',
      'integrationRequests',
      'routingReviews',
      'usageLimitCounters',
      'redactionJobs',
      'shortLinks'
    ]);
    expect(names.indexOf('scheduledTasks')).toBeLessThan(names.indexOf('chats'));
    expect(names.indexOf('pendingEvents')).toBeLessThan(names.indexOf('chats'));
  });

  it('stops everything that acts as the user before any content goes', () => {
    const kinds = USER_CLEANUP_STEPS.map(entry => entry.kind);
    expect(kinds.lastIndexOf('access')).toBeLessThan(kinds.indexOf('content'));
  });

  it('tells what lets something act as the user from what the user made', () => {
    const kindOf = name => USER_CLEANUP_STEPS.find(entry => entry.name === name).kind;

    for (const name of [
      'personalApiKeys',
      'oauthConnections',
      'integrationTokens',
      'integrationConnections',
      'mcpConnections',
      'integrationSignIns',
      'protocolTasks',
      'interactions',
      'workflowExecutions',
      'runJobs',
      'scheduledTasks'
    ]) {
      expect(kindOf(name)).toBe('access');
    }
    for (const name of [
      'chats',
      'chatsSharedWithUser',
      'runs',
      'workflowState',
      'conversationState',
      'translations',
      'chatExports',
      'websiteCorpus',
      'provenanceRecords',
      'runEvidence',
      'userPrompts',
      'aiAcknowledgements',
      'agentChanges',
      'userApps',
      'userSkills',
      'userWorkflows',
      'integrationRequests',
      'routingReviews',
      'usageLimitCounters',
      'redactionJobs',
      'shortLinks'
    ]) {
      expect(kindOf(name)).toBe('content');
    }
  });

  it('runs every step with the user and the platform, and reports what each removed', async () => {
    const first = step('first', () => Promise.resolve({ removed: 2 }));
    const second = step('second', () => Promise.resolve({ removed: 0 }));

    const outcome = await cleanUpDeletedUser({
      userId: 'alice',
      platform: { marker: true },
      steps: [first, second]
    });

    expect(first.run).toHaveBeenCalledWith('alice', { marker: true });
    expect(second.run).toHaveBeenCalledWith('alice', { marker: true });
    expect(outcome).toEqual({
      results: { first: { removed: 2 }, second: { removed: 0 } },
      failed: []
    });
  });

  it('carries on after a step fails, and names it', async () => {
    const broken = step('broken', () => Promise.reject(new Error('store unreadable')));
    const after = step('after', () => Promise.resolve({ removed: 1 }));

    const outcome = await cleanUpDeletedUser({
      userId: 'alice',
      platform: {},
      steps: [broken, after]
    });

    expect(after.run).toHaveBeenCalled();
    expect(outcome.failed).toEqual(['broken']);
    expect(outcome.results).toEqual({ after: { removed: 1 } });
  });

  it('starts in the background: the caller is not held up by a slow step', async () => {
    const finish = Promise.withResolvers();
    const slow = step('slow', () => finish.promise);
    const onDone = jest.fn();

    startUserCleanup({ userId: 'alice', platform: {}, steps: [slow], onDone });
    await new Promise(resolve => setImmediate(resolve));

    expect(slow.run).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    finish.resolve({ removed: 1 });
    await waitForUserCleanups();

    expect(onDone).toHaveBeenCalledWith({ results: { slow: { removed: 1 } }, failed: [] });
  });

  it('does not reject when the callback throws: nobody is waiting to hear of it', async () => {
    const onDone = jest.fn(() => {
      throw new Error('audit unavailable');
    });

    startUserCleanup({
      userId: 'alice',
      platform: {},
      steps: [step('ok', () => Promise.resolve({}))],
      onDone
    });

    await expect(waitForUserCleanups()).resolves.toBeUndefined();
    expect(onDone).toHaveBeenCalled();
  });

  it('removes the credentials of the user through the real stores', async () => {
    writeFileSync(
      CLIENTS_FILE,
      JSON.stringify({
        clients: { 'key-zed': { clientId: 'key-zed', personal: true, ownerUserId: 'zed' } },
        metadata: { version: '1.0.0' }
      })
    );
    const token = generateRefreshToken();
    await storeRefreshToken(token, { clientId: 'client-one', userId: 'zed', scopes: SCOPES });
    await grantConsent('client-one', 'zed', SCOPES);
    mkdirSync(path.join(state.rootDir, 'contents', 'integrations', 'jira'), { recursive: true });
    writeFileSync(
      path.join(state.rootDir, 'contents', 'integrations', 'jira', 'zed__cloud.json'),
      '{}'
    );
    const credentialSteps = USER_CLEANUP_STEPS.filter(entry =>
      ['personalApiKeys', 'oauthConnections', 'integrationTokens'].includes(entry.name)
    );

    const outcome = await cleanUpDeletedUser({
      userId: 'zed',
      platform: { oauth: { clientsFile: CLIENTS_FILE } },
      steps: credentialSteps
    });

    expect(outcome.failed).toEqual([]);
    expect(outcome.results).toEqual({
      personalApiKeys: { removed: 1 },
      oauthConnections: { consentsRevoked: 1, refreshTokensRevoked: 1 },
      integrationTokens: { removed: 1 }
    });
    expect(await consumeRefreshToken(token)).toBeNull();
    expect(JSON.parse(readFileSync(CLIENTS_FILE, 'utf8')).clients).toEqual({});
  });
});

/**
 * The singleton interaction service binds to the first provider it sees, so
 * these share one storage for the whole section.
 */
describe('with the storage provider', () => {
  let storage;
  const stepFor = name => USER_CLEANUP_STEPS.find(entry => entry.name === name);

  beforeAll(async () => {
    const { startTestStorage } = await import('./helpers/testStorage.js');
    storage = await startTestStorage({ prefix: 'ihub-user-deletion-stores-' });
  });

  afterAll(async () => {
    await storage.stop();
  });

  describe('pending approvals and questions of the deleted user', () => {
    const approval = (principalId, runId) => ({
      runId,
      kind: 'approval',
      origin: 'tool',
      prompt: { message: 'May I send the mail?' },
      policy: { approverGroups: ['approvers'] },
      source: { principalId, chatId: `chat-of-${principalId}` }
    });

    it('are cancelled and gone, and the run waiting on one ends; a second user keeps theirs', async () => {
      const { InteractionService, INTERACTIONS_NAMESPACE } =
        await import('../services/loop/InteractionService.js');
      const service = new InteractionService({
        documents: storage.provider.documents,
        locks: storage.provider.locks,
        bus: { publish: () => undefined, subscribe: () => () => undefined }
      });
      try {
        const pending = await service.raise(approval('alice', 'run-alice'));
        const answered = await service.raise(approval('alice', 'run-alice-earlier'));
        await service.answer(
          answered.id,
          { decision: 'approve' },
          { user: { id: 'carol', groups: ['approvers'] } }
        );
        const bobs = await service.raise(approval('bob', 'run-bob'));
        // The run of the approval waits for it in this process.
        const waiting = service.waitForAnswer(pending.id).catch(error => error);
        const cancelled = jest.fn();
        service.on('cancelled', cancelled);

        const outcome = await service.forgetPrincipals(['alice']);

        expect(outcome).toEqual({ cancelled: 1, removed: 2 });
        expect(await waiting).toMatchObject({ code: 'CANCELLED' });
        expect(cancelled).toHaveBeenCalledWith(
          expect.objectContaining({ id: pending.id, status: 'cancelled' })
        );
        // Nobody can answer it any more and continue the run as alice.
        expect(await service.get(pending.id)).toBeNull();
        expect(await service.listPending({ kind: 'approval' })).toEqual([
          expect.objectContaining({ id: bobs.id })
        ]);
        const stored = await storage.provider.documents.list(INTERACTIONS_NAMESPACE, {
          includeData: true
        });
        expect(stored.items.map(doc => doc.data.id)).toEqual([bobs.id]);
        // A second run removes nothing more and does not fail.
        expect(await service.forgetPrincipals(['alice'])).toEqual({ cancelled: 0, removed: 0 });
      } finally {
        await service.stop();
      }
    });

    it('runs as an access step, before any content step', async () => {
      const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'interactions');
      expect(step.kind).toBe('access');
      const { default: interactionService } =
        await import('../services/loop/InteractionService.js');
      const pending = await interactionService.raise(approval('dora', 'run-dora'));
      const waiting = interactionService.waitForAnswer(pending.id).catch(error => error);

      expect(await step.run('dora', {})).toEqual({ cancelled: 1, removed: 1 });
      expect(await waiting).toMatchObject({ code: 'CANCELLED' });
    });
  });

  describe('runs of the deleted user that wait to start or to continue', () => {
    it('go with their claims and the quota record, and the deletion time is recorded; a second user keeps theirs', async () => {
      const [
        { JobStore, RUN_JOBS_NAMESPACE, RUN_CLAIMS_NAMESPACE },
        { createJobSeal },
        { deletedAtOf },
        { RUNTIME_NAMESPACES }
      ] = await Promise.all([
        import('../services/run/jobs/JobStore.js'),
        import('../services/run/jobs/jobSeal.js'),
        import('../services/run/jobs/deletedPrincipals.js'),
        import('../storage/namespaces.js')
      ]);
      const documents = storage.provider.documents;
      const jobs = new JobStore({
        documents,
        seal: createJobSeal({ keySource: () => 'aa'.repeat(32) })
      });
      for (const owner of ['frank', 'gina']) {
        await jobs.create({
          runId: `job-of-${owner}`,
          kind: 'scheduled',
          origin: 'schedule',
          recipe: { source: 'task', taskId: `task-of-${owner}` },
          principal: { id: owner, groups: ['users'], authMode: 'local' }
        });
        await jobs.claimNext(`job-of-${owner}`, { reason: 'start', workerId: 'boot:0:1' });
        await documents.put(
          RUNTIME_NAMESPACES.runAdmission,
          `${owner}__00000001`,
          { v: 1, seq: 1, entries: [] },
          { ownerId: owner }
        );
      }
      // A claim whose head is already gone (a delete that stopped half way).
      await documents.put(
        RUN_CLAIMS_NAMESPACE,
        'job-orphan__00000001',
        { v: 1 },
        {
          ownerId: 'frank'
        }
      );

      const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'runJobs');
      expect(step.kind).toBe('access');
      const outcome = await step.run('frank', {});

      expect(outcome).toEqual({ removed: 1, claimsRemoved: 1, admissionRemoved: 1 });
      expect(await deletedAtOf('frank', { documents })).toEqual(expect.any(String));
      expect(await documents.get(RUN_JOBS_NAMESPACE, 'job-of-frank')).toBeNull();
      expect((await documents.list(RUN_CLAIMS_NAMESPACE, { ownerId: 'frank' })).items).toEqual([]);
      expect(
        (await documents.list(RUNTIME_NAMESPACES.runAdmission, { ownerId: 'frank' })).items
      ).toEqual([]);
      // The other user's job, claims and quota record stay.
      expect((await jobs.read('job-of-gina')).state).toBe('running');
      expect(await documents.get(RUNTIME_NAMESPACES.runAdmission, 'gina__00000001')).not.toBeNull();
      expect(await deletedAtOf('gina', { documents })).toBeNull();
      // A second run removes nothing more and does not fail.
      expect(await step.run('frank', {})).toEqual({
        removed: 0,
        claimsRemoved: 0,
        admissionRemoved: 0
      });
    });

    it('stop a run that is held while the user is deleted: its holder writes nothing back under the user', async () => {
      const [{ JobStore, JobGoneError, RUN_CLAIMS_NAMESPACE }, { createJobSeal }] =
        await Promise.all([
          import('../services/run/jobs/JobStore.js'),
          import('../services/run/jobs/jobSeal.js')
        ]);
      const documents = storage.provider.documents;
      const holder = new JobStore({
        documents,
        seal: createJobSeal({ keySource: () => 'aa'.repeat(32) })
      });
      await holder.create({
        runId: 'job-of-hank',
        kind: 'scheduled',
        origin: 'schedule',
        recipe: { source: 'task', taskId: 'task-of-hank' },
        principal: { id: 'hank', groups: ['users'], authMode: 'local' }
      });
      const { handle } = await holder.claimNext('job-of-hank', {
        reason: 'start',
        workerId: 'boot:0:1'
      });

      const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'runJobs');
      expect((await step.run('hank', {})).removed).toBe(1);

      // The holder learns at its next step, and its heartbeat and finish are refused.
      expect(await holder.isStopRequested('job-of-hank')).toBe(true);
      await expect(holder.heartbeat(handle)).rejects.toBeInstanceOf(JobGoneError);
      await expect(
        holder.transition(handle, 'finish', { state: 'done', endState: { code: 'DONE' } })
      ).rejects.toBeInstanceOf(JobGoneError);
      expect((await documents.list(RUN_CLAIMS_NAMESPACE, { ownerId: 'hank' })).items).toEqual([]);
      expect(await holder.read('job-of-hank')).toBeNull();
    });
  });

  describe('a step that fails', () => {
    const record = async userId =>
      (await storage.provider.documents.get(USER_CLEANUPS_NAMESPACE, userId))?.data ?? null;

    /** A step that throws the first `failures` times it runs. */
    const flaky = (name, failures) => {
      let calls = 0;
      return {
        name,
        kind: 'content',
        run: jest.fn(async () => {
          calls += 1;
          if (calls <= failures) throw new Error('store unreadable');
          return { removed: 1 };
        })
      };
    };
    const ok = name => ({ name, kind: 'content', run: jest.fn(async () => ({ removed: 0 })) });

    it('is stored in failed[], runs again at the next start, and the record goes', async () => {
      const first = ok('first');
      const broken = flaky('broken', 1);
      const steps = [first, broken];
      const onDone = jest.fn();

      await startUserCleanup({ userId: 'erin', platform: {}, steps, onDone });
      await waitForUserCleanups();

      expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ failed: ['broken'] }));
      expect(await record('erin')).toMatchObject({
        userId: 'erin',
        outstanding: ['broken'],
        failed: ['broken'],
        attempts: 1
      });

      const retried = jest.fn();
      const summary = await retryUserCleanups({
        platform: {},
        steps,
        userExists: async () => false,
        onDone: retried
      });

      expect(summary).toEqual({ retried: 1, completed: 1, failed: 0, skipped: 0 });
      expect(retried).toHaveBeenCalledWith('erin', {
        results: { broken: { removed: 1 } },
        failed: []
      });
      // Only the failed step ran again.
      expect(first.run).toHaveBeenCalledTimes(1);
      expect(broken.run).toHaveBeenCalledTimes(2);
      expect(await record('erin')).toBeNull();

      // The next start finds nothing to do.
      expect(
        await retryUserCleanups({ platform: {}, steps, userExists: async () => false })
      ).toEqual({ retried: 0, completed: 0, failed: 0, skipped: 0 });
      expect(broken.run).toHaveBeenCalledTimes(2);
    });

    it('stays stored while it keeps failing, with the attempts counted', async () => {
      const broken = flaky('broken', 5);
      await startUserCleanup({ userId: 'fred', platform: {}, steps: [broken] });
      await waitForUserCleanups();
      await retryUserCleanups({ platform: {}, steps: [broken], userExists: async () => false });

      expect(await record('fred')).toMatchObject({ outstanding: ['broken'], attempts: 2 });
      await storage.provider.documents.delete(USER_CLEANUPS_NAMESPACE, 'fred');
    });

    it('runs every step again when the process ended before the cleanup finished', async () => {
      const steps = [ok('first'), ok('second')];
      // What `startUserCleanup` stores before the first step runs.
      await storage.provider.documents.put(USER_CLEANUPS_NAMESPACE, 'gina', {
        v: 1,
        userId: 'gina',
        deletedAt: new Date().toISOString(),
        outstanding: ['first', 'second'],
        failed: [],
        attempts: 0
      });

      const summary = await retryUserCleanups({
        platform: {},
        steps,
        userExists: async () => false
      });

      expect(summary.completed).toBe(1);
      expect(steps.map(step => step.run.mock.calls.length)).toEqual([1, 1]);
      expect(await record('gina')).toBeNull();
    });

    it('runs every step when the record names a step that no longer exists', async () => {
      const steps = [ok('first'), ok('renamed')];
      await storage.provider.documents.put(USER_CLEANUPS_NAMESPACE, 'gus', {
        v: 1,
        userId: 'gus',
        outstanding: ['oldName'],
        failed: ['oldName'],
        attempts: 1
      });

      await retryUserCleanups({ platform: {}, steps, userExists: async () => false });

      expect(steps.map(step => step.run.mock.calls.length)).toEqual([1, 1]);
      expect(await record('gus')).toBeNull();
    });

    it('is not run again for a user who exists again under the same id', async () => {
      const steps = [flaky('broken', 1)];
      await startUserCleanup({ userId: 'hank', platform: {}, steps });
      await waitForUserCleanups();
      const onDone = jest.fn();

      const summary = await retryUserCleanups({
        platform: {},
        steps,
        userExists: async () => true,
        onDone
      });

      expect(summary.skipped).toBe(1);
      expect(steps[0].run).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledWith('hank', {
        skipped: 'user_exists',
        outstanding: ['broken']
      });
      expect(await record('hank')).toBeNull();
    });

    it('keeps the record when it cannot tell whether the user exists again', async () => {
      const steps = [flaky('broken', 1)];
      await startUserCleanup({ userId: 'ivy', platform: {}, steps });
      await waitForUserCleanups();

      await retryUserCleanups({ platform: {}, steps, userExists: async () => null });

      expect(steps[0].run).toHaveBeenCalledTimes(1);
      expect(await record('ivy')).toMatchObject({ outstanding: ['broken'] });
      await storage.provider.documents.delete(USER_CLEANUPS_NAMESPACE, 'ivy');
    });

    it('leaves no record behind when every step ran', async () => {
      await startUserCleanup({ userId: 'jade', platform: {}, steps: [ok('first')] });
      await waitForUserCleanups();

      expect(await record('jade')).toBeNull();
    });

    it('is run again at boot by the real steps, idempotently', async () => {
      // A real step that throws once: the interactions step, while the store is unreadable.
      const { default: interactionService } =
        await import('../services/loop/InteractionService.js');
      const pending = await interactionService.raise({
        runId: 'run-kim',
        kind: 'question',
        origin: 'tool',
        prompt: { message: 'Which folder?' },
        source: { principalId: 'kim' }
      });
      const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'interactions');
      const original = step.run;
      step.run = jest.fn(async () => {
        throw new Error('store unreadable');
      });
      try {
        await startUserCleanup({ userId: 'kim', platform: {}, steps: [step] });
        await waitForUserCleanups();
      } finally {
        step.run = original;
      }
      expect(await record('kim')).toMatchObject({ failed: ['interactions'] });
      expect(await interactionService.get(pending.id)).toMatchObject({ status: 'pending' });

      // At boot: the users file has no record of kim, so the step runs again.
      await retryUserCleanupsAtBoot();

      expect(await record('kim')).toBeNull();
      expect(await interactionService.get(pending.id)).toBeNull();
      // Run again, it finds nothing and fails nothing.
      expect(await step.run('kim', {})).toEqual({ cancelled: 0, removed: 0 });
    });
    it('waits out the lease of a process that died during the cleanup', async () => {
      const steps = [ok('first')];
      await storage.provider.documents.put(USER_CLEANUPS_NAMESPACE, 'lena', {
        v: 1,
        userId: 'lena',
        outstanding: ['first'],
        failed: [],
        attempts: 0
      });
      // The lease of the cleanup lock as a process that died left it: nobody
      // refreshes it, and it ages out after its ttl.
      const { leasePayload } = await import('../utils/fileLock.js');
      const digest = createHash('sha256')
        .update('user-cleanup:lena', 'utf8')
        .digest('hex')
        .slice(0, 40);
      const locksDir = path.join(storage.dir, 'data', 'locks');
      mkdirSync(locksDir, { recursive: true });
      writeFileSync(path.join(locksDir, `${digest}.lock`), leasePayload('dead-process', 400));

      const tooShort = await retryUserCleanups({
        platform: {},
        steps,
        userExists: async () => false,
        lockWaitMs: 50
      });
      expect(tooShort.retried).toBe(0);
      expect(await record('lena')).toMatchObject({ outstanding: ['first'] });

      const longEnough = await retryUserCleanups({
        platform: {},
        steps,
        userExists: async () => false,
        lockWaitMs: 3_000
      });
      expect(longEnough).toMatchObject({ retried: 1, completed: 1 });
      expect(await record('lena')).toBeNull();
      // At boot the wait is longer than any lease of the cleanup lives.
      expect(BOOT_RETRY_LOCK_WAIT_MS).toBeGreaterThan(30_000);
    });

    it('does not run a cleanup again that finished while it waited for the lock', async () => {
      const first = ok('first');
      await storage.provider.documents.put(USER_CLEANUPS_NAMESPACE, 'mia', {
        v: 1,
        userId: 'mia',
        outstanding: ['first'],
        failed: [],
        attempts: 0
      });
      const { getStorage } = await import('../storage/bootstrap.js');
      const release = Promise.withResolvers();
      const held = getStorage().locks.withLock(
        'user-cleanup:mia',
        async () => {
          await release.promise;
          await storage.provider.documents.delete(USER_CLEANUPS_NAMESPACE, 'mia');
        },
        { ttlMs: 30_000, waitMs: 2_000, fence: false }
      );
      const retry = retryUserCleanups({
        platform: {},
        steps: [first],
        userExists: async () => false,
        lockWaitMs: 5_000
      });
      release.resolve();
      await held;
      expect(await retry).toMatchObject({ retried: 0 });
      expect(first.run).not.toHaveBeenCalled();
    });

    it('audits a cleanup run again at boot as a cleanup, like the first run', () => {
      expect(cleanupRetryAuditEntry('nina', { results: {}, failed: [] })).toMatchObject({
        action: 'cleanup',
        resource: 'user',
        resourceId: 'nina',
        source: 'schedule',
        result: 'success',
        actor: expect.objectContaining({ id: 'system' })
      });
      expect(cleanupRetryAuditEntry('nina', { results: {}, failed: ['chats'] })).toMatchObject({
        action: 'cleanup',
        result: 'failure',
        summary: expect.stringContaining('except: chats')
      });
      expect(
        cleanupRetryAuditEntry('nina', { skipped: 'user_exists', outstanding: ['chats'] })
      ).toMatchObject({ action: 'cleanup', result: 'failure' });
    });
  });

  describe('workflows running on another worker', () => {
    const stepNamed = name => USER_CLEANUP_STEPS.find(entry => entry.name === name);

    /**
     * Swap methods of the engine singleton and of the relayed-cancel helpers
     * for the length of a test.
     */
    async function withEngine(overrides, fn) {
      const [{ getWorkflowEngine }, { relayedCancel }] = await Promise.all([
        import('../services/workflow/WorkflowEngine.js'),
        import('../services/workflow/relayedCancel.js')
      ]);
      const engine = getWorkflowEngine();
      const swap = (target, keys) => {
        const saved = Object.fromEntries(keys.map(key => [key, target[key]]));
        Object.assign(target, Object.fromEntries(keys.map(key => [key, overrides[key]])));
        return () => Object.assign(target, saved);
      };
      const helperKeys = Object.keys(overrides).filter(key => Object.hasOwn(relayedCancel, key));
      const engineKeys = Object.keys(overrides).filter(key => !helperKeys.includes(key));
      const restoreHelpers = swap(relayedCancel, helperKeys);
      const restoreEngine = swap(engine, engineKeys);
      try {
        return await fn(engine);
      } finally {
        restoreEngine();
        restoreHelpers();
      }
    }

    async function seedExecution(executionId, ownerId, status) {
      const { getWorkflowStateRepository } =
        await import('../services/workflow/WorkflowStateRepository.js');
      await getWorkflowStateRepository().write(
        executionId,
        { executionId, workflowId: 'demo', status, data: {} },
        { ownerId }
      );
    }

    it('waits for a relayed cancellation to take effect, and fails when it does not', async () => {
      await seedExecution('wf-olga-1', 'olga', 'running');
      const cancelAnywhere = jest.fn(async () => ({ cancelRelayed: true }));
      const settled = await withEngine(
        { cancelAnywhere, waitUntilStoppedElsewhere: jest.fn(async () => true) },
        () => stepNamed('workflowExecutions').run('olga', {})
      );
      expect(settled).toEqual({ cancelled: 1, relayed: 1 });
      expect(cancelAnywhere).toHaveBeenCalledWith('wf-olga-1', 'user_deleted');

      await expect(
        withEngine({ cancelAnywhere, waitUntilStoppedElsewhere: jest.fn(async () => false) }, () =>
          stepNamed('workflowExecutions').run('olga', {})
        )
      ).rejects.toThrow('1 workflow executions still run on another worker');
    });

    it('leaves the state and run of an execution another worker still runs for the next run', async () => {
      await seedExecution('wf-pia-running', 'pia', 'cancelled');
      await seedExecution('wf-pia-done', 'pia', 'completed');
      const { getWorkflowStateRepository } =
        await import('../services/workflow/WorkflowStateRepository.js');
      const isRunningElsewhere = (_engine, id) => id === 'wf-pia-running';

      await expect(
        withEngine({ isRunningElsewhere }, () => stepNamed('workflowState').run('pia', {}))
      ).rejects.toThrow('1 workflow states left: still running on another worker');
      expect(await getWorkflowStateRepository().read('wf-pia-done')).toBeNull();
      expect(await getWorkflowStateRepository().read('wf-pia-running')).not.toBeNull();

      // Once it stopped there, the next run removes it.
      await withEngine({ isRunningElsewhere: () => false }, () =>
        stepNamed('workflowState').run('pia', {})
      );
      expect(await getWorkflowStateRepository().read('wf-pia-running')).toBeNull();
    });
  });

  describe('chats shared with the deleted user', () => {
    it("take the user off the sharer's share, with name, email and views", async () => {
      const { getChatShareRepository } = await import('../services/chat/ChatShareRepository.js');
      const shares = getChatShareRepository();
      const detail = id => ({ id, name: `Name of ${id}`, email: `${id}@example.com` });
      const both = await shares.createShare({
        chatId: 'chat-of-quinn',
        ownerId: 'quinn',
        mode: 'users',
        recipients: ['rosa', 'sam'],
        recipientDetails: [detail('rosa'), detail('sam')],
        messages: [{ id: 'm1', role: 'user', content: 'Hello' }]
      });
      const onlyRosa = await shares.createShare({
        chatId: 'chat-of-quinn',
        ownerId: 'quinn',
        mode: 'users',
        recipients: ['rosa'],
        recipientDetails: [detail('rosa')],
        messages: [{ id: 'm1', role: 'user', content: 'Hello' }]
      });
      await shares.recordView(both.id, 'rosa');
      await shares.recordView(both.id, 'sam');

      const outcome = await stepFor('chatsSharedWithUser').run('rosa', {});

      expect(outcome).toEqual({ removed: 2, sharesUpdated: 2 });
      const kept = await shares.getShare(both.id);
      expect(kept).toMatchObject({
        recipients: ['sam'],
        recipientDetails: [detail('sam')],
        recipientViews: { sam: expect.objectContaining({ count: 1 }) },
        revokedAt: null
      });
      expect(JSON.stringify(kept)).not.toContain('rosa');
      expect(kept.views).toHaveLength(2);
      // Nobody is left on the other one: it ends.
      expect((await shares.getShare(onlyRosa.id)).revokedAt).toEqual(expect.any(String));
      expect(await shares.listSharesForRecipient('sam')).toHaveLength(1);
      expect(await stepFor('chatsSharedWithUser').run('rosa', {})).toEqual({
        removed: 0,
        sharesUpdated: 0
      });
    });
  });

  describe('started sign-ins to an integration', () => {
    it("are removed for the user, and another user's stay", async () => {
      const { getOAuthFlowStore } = await import('../services/integrations/auth/oauthFlowStore.js');
      await tokenStorageService.initializeEncryptionKey();
      const flow = userId => ({
        userId,
        installationId: 'jira-main',
        stack: 'jira',
        returnUrl: '/integrations',
        redirectUri: 'https://ihub.example.com/api/integrations/oauth/callback',
        codeVerifier: 'v'.repeat(43)
      });
      const store = getOAuthFlowStore();
      const tinas = await store.create(flow('tina'));
      await store.create(flow('tina'));
      const umas = await store.create(flow('uma'));

      expect(await stepFor('integrationSignIns').run('tina', {})).toEqual({ removed: 2 });

      expect(await store.peek(tinas)).toBeNull();
      expect(await store.peek(umas)).toMatchObject({ userId: 'uma' });
      expect(await store.forgetUser('tina')).toBe(0);
    });
  });
});
