// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sharing an agent (`services/agents/agentSharing.js`, `PUT /api/agents/{id}/shares`):
 * the owner shares with users and groups; the people reached see the agent,
 * chat with it as themselves with their own chats and memory, and change
 * nothing; a revoke and an owner who may no longer share take it away; and
 * deleting a member takes their traces off other people's agents.
 *
 * Run: node --test server/tests/agents-sharing.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-sharing-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../utils/authorization.js');
const { default: registerAgentRoutes } = await import('../routes/agents.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { getAgentChatIndex } = await import('../services/agents/agentChats.js');
const { getAgentMemoryStore } = await import('../services/agents/agentMemory.js');
const { deleteAgentWithData } = await import('../services/agents/agentDeletion.js');
const { resolveAppForChat } = await import('../services/userApps/resolveApp.js');
const { agentPermissions, lookupAgentOwner, mayShareAgents } =
  await import('../services/agents/agentSharing.js');
const { USER_CLEANUP_STEPS } = await import('../services/userDeletion.js');
const { chatOwnerIdsOf, entriesOf } = await import('../services/agents/agentResolution.js');
const { loadUsers, saveUsers } = await import('../utils/userManager.js');
const { localUsersFile } = await import('../utils/contentsPath.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated', 'research'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated'] };
const LINUS = { id: 'user-linus', name: 'Linus', groups: ['authenticated', 'research'] };
const VISITOR = { id: 'user-vis', name: 'Visitor', groups: ['visitors'] };

function captureRoutes(register) {
  const routes = [];
  const record =
    method =>
    (routePath, ...handlers) =>
      routes.push({ method, routePath, handlers });
  register({
    get: record('get'),
    post: record('post'),
    put: record('put'),
    patch: record('patch'),
    delete: record('delete'),
    use: () => {}
  });
  return routes;
}

const routes = captureRoutes(registerAgentRoutes);

function handlersFor(method, suffix) {
  const found = routes.find(entry => entry.method === method && entry.routePath.endsWith(suffix));
  assert.ok(found, `${method.toUpperCase()} ${suffix} must be registered`);
  return found.handlers;
}

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.end = () => res;
  res.send = value => {
    res.body = value;
    return res;
  };
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  return res;
}

async function drive(handlers, { params = {}, body = {}, user } = {}) {
  const req = {
    params,
    query: {},
    body,
    headers: {},
    user: user ? { ...user, groups: [...(user.groups || [])] } : undefined,
    ip: '127.0.0.1',
    method: 'GET',
    url: '/'
  };
  const res = makeResponse();
  for (const handler of handlers) {
    let advanced = false;
    try {
      await handler(req, res, error => {
        if (error) throw error;
        advanced = true;
      });
    } catch (error) {
      errorHandler(error, req, res, () => {});
      break;
    }
    if (!advanced) break;
  }
  return res;
}

const route = {
  list: handlersFor('get', '/api/agents'),
  create: handlersFor('post', '/api/agents'),
  get: handlersFor('get', '/api/agents/:agentId'),
  update: handlersFor('patch', '/api/agents/:agentId'),
  remove: handlersFor('delete', '/api/agents/:agentId'),
  versions: handlersFor('get', '/api/agents/:agentId/versions'),
  restore: handlersFor('post', '/api/agents/:agentId/versions/:version/_restore'),
  chats: handlersFor('get', '/api/agents/:agentId/chats'),
  newChat: handlersFor('post', '/api/agents/:agentId/chats'),
  feed: handlersFor('get', '/api/agents/:agentId/feed'),
  memory: handlersFor('get', '/api/agents/:agentId/memory'),
  putMemory: handlersFor('put', '/api/agents/:agentId/memory'),
  shares: handlersFor('put', '/api/agents/:agentId/shares'),
  targets: handlersFor('get', '/api/agents/share-targets')
};

let platform;

function setGroups({ adaMayShare = true } = {}) {
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: [], models: ['house-model'], agents: true, agentSharing: false }
        },
        research: {
          id: 'research',
          name: 'Research',
          permissions: { apps: [], agentSharing: adaMayShare }
        },
        visitors: { id: 'visitors', name: 'Visitors', permissions: { apps: [] } },
        anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
      }
    })
  );
}

function principal(user) {
  return enhanceUserWithPermissions({ ...user, groups: [...user.groups] }, {}, platform);
}

async function newAgent(user = ADA) {
  const res = await drive(route.create, {
    user,
    body: { name: 'Weekly report', goal: 'Summarise my week', model: 'house-model' }
  });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res.body;
}

async function share(agent, shares, user = ADA) {
  return drive(route.shares, { user, params: { agentId: agent.id }, body: { shares } });
}

before(async () => {
  // Share targets and owners are looked up in users.json.
  const users = {};
  for (const user of [ADA, GRACE, LINUS, VISITOR, { id: 'user-gone', name: 'Gone' }]) {
    users[user.id] = { id: user.id, username: user.id, name: user.name, active: true };
  }
  fsSync.mkdirSync(path.join(baseDir, 'contents', 'config'), { recursive: true });
  fsSync.writeFileSync(
    path.join(baseDir, 'contents', 'config', 'users.json'),
    JSON.stringify({ users })
  );
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  platform = { defaultLanguage: 'en', aiAcknowledgement: { enabled: false } };
  configCache.setCacheEntry('config/platform.json', platform);
  configCache.setCacheEntry('config/models.json', [
    {
      id: 'house-model',
      enabled: true,
      modelType: 'chat',
      default: true,
      contextWindow: 8000,
      maxOutputTokens: 2000
    }
  ]);
});

after(async () => {
  await shutdownStorageBootstrap();
  await flushAuditLog();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  configCache.setCacheEntry('config/features.json', { agents: true });
  configCache.setCacheEntry('config/platform.json', platform);
  setGroups();
});

describe('agent sharing: who may share', () => {
  it('needs the permission agentSharing and refuses everyone else', async () => {
    assert.equal(mayShareAgents(principal(ADA)), true);
    assert.equal(mayShareAgents(principal(GRACE)), false);
    assert.equal(
      mayShareAgents({ ...principal(ADA), authMode: 'oauth_personal_key' }),
      false,
      'a personal API key does not share'
    );
    const graces = await newAgent(GRACE);
    const refused = await share(graces, [{ type: 'user', id: ADA.id }], GRACE);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'AGENT_SHARING_NOT_ALLOWED');
    const targets = await drive(route.targets, { user: GRACE });
    assert.equal(targets.statusCode, 403);
  });

  it('shares with users and groups, never with everyone, and only use', async () => {
    const agent = await newAgent();
    const everyone = await share(agent, [{ type: 'everyone', id: 'x' }]);
    assert.equal(everyone.statusCode, 400);
    const edit = await share(agent, [{ type: 'user', id: GRACE.id, permission: 'edit' }]);
    assert.equal(edit.statusCode, 400);
    const anonymous = await share(agent, [{ type: 'group', id: 'anonymous' }]);
    assert.equal(anonymous.statusCode, 400);

    const targets = await drive(route.targets, { user: ADA });
    assert.deepEqual(targets.body.allowed, { user: true, group: true, everyone: false });
    assert.ok(targets.body.groups.some(group => group.id === 'research'));
    assert.ok(!targets.body.groups.some(group => group.id === 'anonymous'));
    const ok = await share(agent, [
      { type: 'user', id: GRACE.id },
      { type: 'group', id: 'research' }
    ]);
    assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
    assert.deepEqual(
      ok.body.shares.map(entry => `${entry.type}:${entry.id}`),
      [`user:${GRACE.id}`, 'group:research']
    );
    assert.equal(ok.body.access, 'owner');
    const stored = await getAgentRepository().get(agent.id);
    assert.equal(stored.version, 1, 'sharing makes no version');
    assert.ok(stored.ownerPrincipal, 'the owner snapshot is stored');
  });
});

describe('agent sharing: review fixes', () => {
  it('never shares with the group of every signed-in person', async () => {
    const agent = await newAgent();
    const refused = await share(agent, [{ type: 'group', id: 'authenticated' }]);
    assert.equal(refused.statusCode, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'VALIDATION_FAILED');
    const targets = await drive(route.targets, { user: ADA });
    assert.ok(!targets.body.groups.some(group => group.id === 'authenticated'));
  });

  it("finds the owner's chats under every identity mode they were created in", async () => {
    const ids = await chatOwnerIdsOf(ADA);
    assert.ok(ids.includes(ADA.id));
    assert.ok(ids.length >= 2, 'the pseudonymized id is included');
    const entries = [
      { chatId: 'c1', ownerId: ids[0] },
      { chatId: 'c2', ownerId: ids[1] },
      { chatId: 'c3', ownerId: GRACE.id }
    ];
    assert.deepEqual(
      entriesOf(entries, ids).map(entry => entry.chatId),
      ['c1', 'c2']
    );
    assert.deepEqual(
      entriesOf(entries, ADA.id).map(entry => entry.chatId),
      ['c1']
    );
    assert.deepEqual(entriesOf(entries, null), []);

    const agent = await newAgent();
    await getAgentChatIndex().upsert(agent.id, 'chat-pseudo', { ownerId: ids[1] });
    const chats = await drive(route.chats, { user: ADA, params: { agentId: agent.id } });
    assert.ok(
      JSON.stringify(chats.body).includes('chat-pseudo'),
      'a chat from the other identity mode is listed'
    );
  });

  it('pauses the shares of an identity-provider owner whose snapshot is too old', async () => {
    const agent = {
      id: 'agt_stale',
      ownerId: ADA.id,
      shares: [{ type: 'user', id: GRACE.id }],
      ownerPrincipal: { userId: ADA.id, groups: ['authenticated', 'research'], authMode: 'oidc' },
      ownerPrincipalAt: '2026-01-01T00:00:00.000Z'
    };
    const settings = { limits: { ownerSnapshotMaxAgeDays: 30 } };
    const now = Date.parse('2026-03-01T00:00:00.000Z');
    const stale = lookupAgentOwner(agent, { settings, now });
    assert.equal(stale.active, false);
    assert.equal(stale.reason, 'OWNER_SNAPSHOT_STALE');
    const local = lookupAgentOwner(
      { ...agent, ownerPrincipal: { ...agent.ownerPrincipal, authMode: 'local' } },
      { settings, now, resolve: () => ({ ok: true, user: principal(ADA) }) }
    );
    assert.equal(local.active, true, 'a local owner is read from users.json and never stale');
  });

  it("renews the owner's snapshot by age when the owner opens the agent", async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    const repo = getAgentRepository();
    const before = await repo.get(agent.id);
    await repo._write({ ...before, ownerPrincipalAt: '2020-01-01T00:00:00.000Z' });
    assert.equal((await repo.get(agent.id)).ownerPrincipalAt, '2020-01-01T00:00:00.000Z');
    await drive(route.get, { user: ADA, params: { agentId: agent.id } });
    const after = await repo.get(agent.id);
    assert.ok(Date.parse(after.ownerPrincipalAt) > Date.parse('2025-01-01T00:00:00.000Z'));
  });

  it('drops a share target from the shares as stored, keeping a later change', async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    const repo = getAgentRepository();
    await repo.setShares(agent.id, stored => [...stored, { type: 'user', id: LINUS.id }], {
      actor: ADA
    });
    const dropped = await repo.dropShareTarget(`user:${GRACE.id}`, { actor: ADA });
    assert.ok(dropped >= 1);
    assert.deepEqual(
      (await repo.get(agent.id)).shares.map(entry => entry.id),
      [LINUS.id]
    );
  });
});

describe('agent sharing: second review round', () => {
  it('writes the markers before the share list, so no share is left that nobody finds', async () => {
    const agent = await newAgent();
    const repo = getAgentRepository();
    const writeMarkers = repo._writeMarkers;
    repo._writeMarkers = async () => {
      throw new Error('marker store down');
    };
    try {
      await assert.rejects(
        repo.setShares(agent.id, [{ type: 'user', id: GRACE.id }], { actor: ADA }),
        /marker store down/
      );
    } finally {
      repo._writeMarkers = writeMarkers;
    }
    assert.equal((await repo.get(agent.id)).shares, undefined, 'the share was not stored');
  });

  it('refuses a person deleted while the share was made, and leaves no marker', async () => {
    const agent = await newAgent();
    const repo = getAgentRepository();
    let asked = null;
    await assert.rejects(
      repo.setShares(agent.id, [{ type: 'user', id: GRACE.id }], {
        actor: ADA,
        confirmAdded: added => {
          asked = added;
          throw new Error('gone');
        }
      }),
      /gone/
    );
    assert.deepEqual(asked, [`user:${GRACE.id}`]);
    assert.equal((await repo.get(agent.id)).shares, undefined);
    const found = await repo.listSharedWith([`user:${GRACE.id}`], { complete: true });
    assert.ok(!found.some(entry => entry.id === agent.id), 'no marker is left behind');
  });

  it('asks again under the lock whether a person to share with still exists', async () => {
    const agent = await newAgent();
    const repo = getAgentRepository();
    const setShares = repo.setShares.bind(repo);
    const file = localUsersFile(platform.localAuth);
    const kept = structuredClone(loadUsers(file));
    // The person is deleted after the route checked the targets, before the commit.
    repo.setShares = async (...args) => {
      const users = structuredClone(kept);
      delete users.users[LINUS.id];
      await saveUsers(users, file);
      return setShares(...args);
    };
    try {
      const res = await share(agent, [{ type: 'user', id: LINUS.id }]);
      assert.equal(res.statusCode, 400, JSON.stringify(res.body));
      assert.deepEqual(res.body.details?.unknown, [LINUS.id]);
    } finally {
      repo.setShares = setShares;
      await saveUsers(kept, file);
    }
    assert.equal((await repo.get(agent.id)).shares, undefined);
  });

  it('offers a member only the models the owner may use too', async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    const models = [
      {
        id: 'house-model',
        enabled: true,
        modelType: 'chat',
        default: true,
        contextWindow: 8000,
        maxOutputTokens: 2000
      }
    ];
    configCache.setCacheEntry('config/models.json', [
      ...models,
      {
        id: 'side-model',
        enabled: true,
        modelType: 'chat',
        contextWindow: 8000,
        maxOutputTokens: 2000
      }
    ]);
    configCache.setCacheEntry(
      'config/groups.json',
      resolveGroupInheritance({
        groups: {
          authenticated: {
            id: 'authenticated',
            name: 'Authenticated',
            permissions: { apps: [], models: ['house-model'], agents: true, agentSharing: false }
          },
          research: {
            id: 'research',
            name: 'Research',
            permissions: { apps: [], agentSharing: true }
          },
          reviewers: {
            id: 'reviewers',
            name: 'Reviewers',
            permissions: { apps: [], models: ['side-model'] }
          },
          anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
        }
      })
    );
    try {
      const member = principal({ ...GRACE, groups: ['authenticated', 'reviewers'] });
      const resolved = await resolveAppForChat(agent.id, member);
      assert.ok(resolved);
      assert.deepEqual(resolved.app.allowedModels, ['house-model'], 'not the model only Grace has');
      const owner = await resolveAppForChat(agent.id, principal(ADA));
      assert.equal(owner.app.allowedModels, undefined, 'the owner picks as before');
    } finally {
      configCache.setCacheEntry('config/models.json', models);
      setGroups();
    }
  });
});

describe('agent sharing: what a member sees and may do', () => {
  it('lists the agent for a user and a group member, read-only, and hides the shares', async () => {
    const agent = await newAgent();
    await share(agent, [
      { type: 'user', id: GRACE.id },
      { type: 'group', id: 'research' }
    ]);
    for (const user of [GRACE, LINUS]) {
      const list = await drive(route.list, { user });
      const item = list.body.items.find(entry => entry.id === agent.id);
      assert.ok(item, `${user.id} sees the agent`);
      assert.equal(item.access, 'use');
      assert.equal(item.runsAs, 'user');
      assert.equal(item.canEdit, false);
      assert.equal(item.shares, undefined);
      const one = await drive(route.get, { user, params: { agentId: agent.id } });
      assert.equal(one.statusCode, 200);
      assert.equal(one.body.counts, undefined, "the delete counts are the owner's");
    }
    const visitor = await drive(route.get, { user: VISITOR, params: { agentId: agent.id } });
    assert.equal(visitor.statusCode, 403);
  });

  it('refuses every change by a member', async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    const params = { agentId: agent.id, version: '1' };
    for (const name of ['update', 'remove', 'versions', 'restore']) {
      const res = await drive(route[name], { user: GRACE, params, body: { name: 'Mine now' } });
      assert.equal(res.statusCode, 403, name);
      assert.equal(res.body.code, 'AGENT_READ_ONLY', name);
    }
    const reshare = await share(agent, [{ type: 'user', id: LINUS.id }], GRACE);
    assert.equal(reshare.statusCode, 403);
    assert.equal(reshare.body.code, 'AGENT_READ_ONLY', 'like every other change by a member');
    assert.equal((await getAgentRepository().get(agent.id)).content.name, 'Weekly report');
  });

  it('keeps memory and chats apart between owner and member', async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    await drive(route.putMemory, {
      user: ADA,
      params: { agentId: agent.id },
      body: { body: 'Ada prefers tables.' }
    });
    const graceMemory = await drive(route.memory, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(graceMemory.body.body, '', "a member never sees the owner's memory");
    const saved = await drive(route.putMemory, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { body: 'Grace wants bullet points.' }
    });
    assert.equal(saved.statusCode, 200);
    const adaMemory = await drive(route.memory, { user: ADA, params: { agentId: agent.id } });
    assert.equal(adaMemory.body.body, 'Ada prefers tables.');

    const adaChat = await drive(route.newChat, { user: ADA, params: { agentId: agent.id } });
    const graceChat = await drive(route.newChat, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(graceChat.statusCode, 201, JSON.stringify(graceChat.body));
    const adaList = await drive(route.chats, { user: ADA, params: { agentId: agent.id } });
    const graceList = await drive(route.chats, { user: GRACE, params: { agentId: agent.id } });
    assert.deepEqual(
      adaList.body.items.map(item => item.chatId),
      [adaChat.body.chatId]
    );
    assert.deepEqual(
      graceList.body.items.map(item => item.chatId),
      [graceChat.body.chatId]
    );

    const app = await resolveAppForChat(agent.id, principal(GRACE));
    assert.ok(app, 'the member chats with the agent');
    assert.match(app.app.system.en, /works for Grace Hopper/);
    assert.match(app.app.system.en, /Grace wants bullet points\./);
    assert.doesNotMatch(app.app.system.en, /Ada prefers tables/);
    assert.equal(app.agent.access, 'use');
    assert.equal(await resolveAppForChat(agent.id, principal(VISITOR)), null);
  });
});

describe('agent sharing: a memory shared by everyone', () => {
  it("gives every member the owner's one memory, read-only, and keeps their own for later", async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    await drive(route.putMemory, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { body: 'Grace wants bullet points.' }
    });
    await drive(route.putMemory, {
      user: ADA,
      params: { agentId: agent.id },
      body: { body: 'Reports use the house template.' }
    });
    const turnedOn = await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { memoryScope: 'shared' }
    });
    assert.equal(turnedOn.statusCode, 200, JSON.stringify(turnedOn.body));
    assert.equal(turnedOn.body.memoryScope, 'shared');

    const seen = await drive(route.memory, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(seen.body.body, 'Reports use the house template.');
    assert.equal(seen.body.scope, 'shared');
    assert.equal(seen.body.editable, false);
    assert.equal(seen.body.updatedBy, null, 'who changed it is for the owner');
    const refused = await drive(route.putMemory, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { body: 'Grace was here.' }
    });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'AGENT_READ_ONLY');
    const own = await drive(route.memory, { user: ADA, params: { agentId: agent.id } });
    assert.equal(own.body.editable, true);
    assert.equal(own.body.scope, 'shared');

    const app = await resolveAppForChat(agent.id, principal(GRACE));
    assert.match(app.app.system.en, /Reports use the house template\./);
    assert.doesNotMatch(app.app.system.en, /Grace wants bullet points/);

    // Back to one memory per person: Grace's own comes back.
    await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { memoryScope: 'personal' }
    });
    const back = await drive(route.memory, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(back.body.body, 'Grace wants bullet points.');
    assert.equal(back.body.scope, 'personal');
    assert.equal(back.body.editable, true);
    assert.equal((await getAgentRepository().get(agent.id)).content.memoryScope, undefined);
  });

  it('refuses a save made for a personal memory once the memory is shared', async () => {
    const agent = await newAgent();
    const before = await drive(route.memory, { user: ADA, params: { agentId: agent.id } });
    assert.equal(before.body.scope, 'personal');
    await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { memoryScope: 'shared' }
    });
    const stale = await drive(route.putMemory, {
      user: ADA,
      params: { agentId: agent.id },
      body: {
        body: 'A private draft.',
        expectedVersion: before.body.version,
        expectedScope: 'personal'
      }
    });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.code, 'VERSION_CONFLICT');
    const unchanged = await drive(route.memory, { user: ADA, params: { agentId: agent.id } });
    assert.equal(unchanged.body.body, '');
    const meant = await drive(route.putMemory, {
      user: ADA,
      params: { agentId: agent.id },
      body: { body: 'For everyone.', expectedVersion: before.body.version, expectedScope: 'shared' }
    });
    assert.equal(meant.statusCode, 200, JSON.stringify(meant.body));
  });
});

describe('agent sharing: taking it away', () => {
  it('a revoke takes the agent away at once', async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    assert.ok(await resolveAppForChat(agent.id, principal(GRACE)));
    await share(agent, []);
    const res = await drive(route.get, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(res.statusCode, 404);
    assert.equal(await resolveAppForChat(agent.id, principal(GRACE)), null);
    assert.ok(!(await drive(route.list, { user: GRACE })).body.items.some(i => i.id === agent.id));
  });

  it('suspends the share while the owner may no longer share agents', async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    setGroups({ adaMayShare: false });
    const one = await drive(route.get, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(one.statusCode, 200);
    assert.equal(one.body.suspended, 'ownerMayNotShare');
    const chat = await drive(route.newChat, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(chat.statusCode, 409);
    assert.equal(chat.body.code, 'AGENT_SHARE_SUSPENDED');
    assert.equal(await resolveAppForChat(agent.id, principal(GRACE)), null);
  });

  it('grants nothing without an owner snapshot', () => {
    const agent = { id: 'agt_x', ownerId: ADA.id, shares: [{ type: 'user', id: GRACE.id }] };
    const permissions = agentPermissions(agent, principal(GRACE), {
      owner: lookupAgentOwner(agent)
    });
    assert.equal(permissions.canView, true);
    assert.equal(permissions.canUse, false);
    assert.equal(permissions.suspended, 'ownerInactive');
  });

  it("deleting the agent keeps the members' chats in their history", async () => {
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: GRACE.id }]);
    const adaChat = await drive(route.newChat, { user: ADA, params: { agentId: agent.id } });
    const graceChat = await drive(route.newChat, { user: GRACE, params: { agentId: agent.id } });
    const deleted = [];
    const stored = await getAgentRepository().get(agent.id);
    await deleteAgentWithData(stored, {
      chatOwnerId: ADA.id,
      deleteChat: async chatId => deleted.push(chatId)
    });
    assert.deepEqual(deleted, [adaChat.body.chatId]);
    assert.ok(!deleted.includes(graceChat.body.chatId));
    assert.deepEqual(await getAgentChatIndex().list(agent.id), []);
    assert.equal((await getAgentMemoryStore().get(agent.id, { memberId: GRACE.id })).body, '');
  });
});

describe('agent sharing: deleting a member', () => {
  it("removes the member's share, memory and chat entries from other people's agents", async () => {
    const member = { id: 'user-gone', name: 'Gone', groups: ['authenticated'] };
    const agent = await newAgent();
    await share(agent, [{ type: 'user', id: member.id }]);
    // users.json does not know the member here; the store does.
    const created = await drive(route.newChat, { user: member, params: { agentId: agent.id } });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    await getAgentMemoryStore().put(agent.id, 'Mine', { actor: member, memberId: member.id });
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'agents');
    const result = await step.run(member.id);
    assert.equal(result.removed, 0);
    assert.equal(result.sharesDropped, 1);
    assert.equal(result.memoriesRemoved, 1);
    assert.equal(result.entriesRemoved, 1);
    assert.deepEqual((await getAgentRepository().get(agent.id)).shares, undefined);
    assert.deepEqual(await getAgentChatIndex().list(agent.id), []);
  });
});

describe('agent sharing: erasure reads the whole chat index', () => {
  it("finds a member's entries behind more than the capped scan of others", async () => {
    const { AgentChatIndex } = await import('../services/agents/agentChats.js');
    const agentId = 'agt_0123456789abcdef0123456789abcdef';
    const docs = [];
    for (let i = 0; i < 101000; i += 1) {
      docs.push({ data: { agentId, chatId: `c${i}`, ownerId: `other-${i}`, activityAt: '1' } });
    }
    docs.push({ data: { agentId, chatId: 'mine', ownerId: 'me', activityAt: '2' } });
    // A store whose per-person copy is never complete: the index is scanned.
    const documents = {
      async get() {
        return null;
      },
      async put(_ns, _key, data) {
        return { data };
      },
      async list(_ns, { cursor, limit }) {
        const start = Number(cursor || 0);
        const end = start + limit;
        return {
          items: docs.slice(start, end),
          nextCursor: end < docs.length ? String(end) : null
        };
      }
    };
    const index = new AgentChatIndex({ documents });
    assert.deepEqual(
      await index.list(agentId, { ownerIds: ['me'] }),
      [],
      'the person view is capped'
    );
    assert.deepEqual(
      (await index.list(agentId, { ownerIds: ['me'], complete: true })).map(e => e.chatId),
      ['mine']
    );
    assert.equal((await index.list(agentId)).length, 5000, 'the whole list keeps its cap');
    assert.equal((await index.list(agentId, { complete: true })).length, 101001);
  });
});

describe('agent sharing: erasure reads every page', () => {
  /** A document store over one list of documents, paged by index. */
  const pagedDocuments = docs => ({
    deleted: [],
    async list(_ns, { cursor, limit }) {
      const start = Number(cursor || 0);
      const end = start + limit;
      return {
        items: docs.slice(start, end),
        nextCursor: end < docs.length ? String(end) : null
      };
    },
    async delete(_ns, key) {
      this.deleted.push(key);
      return true;
    }
  });
  const agentId = 'agt_0123456789abcdef0123456789abcdef';

  it("finds a member's chat text without an index entry, and removes all text of an agent", async () => {
    const { AgentChatTextIndex } = await import('../services/agents/chatSearch.js');
    const docs = [];
    for (let i = 0; i < 6000; i += 1) {
      docs.push({ key: `k${i}`, data: { agentId, chatId: `c${i}`, ownerId: `other-${i}` } });
    }
    docs.push({ key: 'k-mine', data: { agentId, chatId: 'mine', ownerId: 'me' } });
    const documents = pagedDocuments(docs);
    const index = new AgentChatTextIndex({ documents });
    assert.deepEqual(await index.listChatIdsOf(agentId, { ownerIds: ['me'] }), ['mine']);
    assert.deepEqual(await index.listChatIdsOf(agentId, { ownerIds: [] }), []);
    assert.equal(await index.removeAgent(agentId), 6001);
  });

  it('lists every participation and share marker of a person for erasure', async () => {
    const docs = [];
    for (let i = 0; i < 5001; i += 1) {
      const id = `agt_${String(i).padStart(32, '0')}`;
      docs.push({ key: `p${i}`, data: { agentId: id, participant: true, chatOwnerId: 'me' } });
    }
    const { AgentRepository } = await import('../services/agents/AgentRepository.js');
    const repo = new AgentRepository({ documents: pagedDocuments(docs), locks: {} });
    assert.equal((await repo.listParticipations('u1')).length, 5000, 'the view keeps its cap');
    assert.equal((await repo.listParticipations('u1', { complete: true })).length, 5001);
  });
});
