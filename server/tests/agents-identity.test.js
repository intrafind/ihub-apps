// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An agent's own identity (`services/agents/agentIdentity.js`): only an admin
 * gives a provided agent its own identity and names who reads its chats; the
 * identity is never an admin and has its own limits; its chats and runs are
 * read, stopped and answered by the users named in its chat access and by no
 * admin outside it; its chats go with the agent, and a deleted user leaves
 * its chat access.
 *
 * Run: node --test server/tests/agents-identity.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-identity-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../utils/authorization.js');
const { default: registerAgentRoutes } = await import('../routes/agents.js');
const { default: registerAdminAgentRoutes } = await import('../routes/admin/agentDefinitions.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { getAgentChatIndex } = await import('../services/agents/agentChats.js');
const { getAgentMemoryStore } = await import('../services/agents/agentMemory.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');
const { getRunSummaryRepository } = await import('../services/runtime/RunSummaryRepository.js');
const { authorizeChat } = await import('../services/chat/chatAccess.js');
const { authorizeInteraction, authorizeRun } = await import('../services/loop/runAccess.js');
const { getUserLimits } = await import('../services/quota/quotaService.js');
const identityModule = await import('../services/agents/agentIdentity.js');
const { resolveAgentIdentity, identityIdOf } = identityModule;
const { USER_CLEANUP_STEPS } = await import('../services/userDeletion.js');
const { runAgentTool } = await import('../services/agents/agentTools.js');
const { resolveAgentAsIdentity } = await import('../services/agents/agentResolution.js');

const PUBLISHER = {
  id: 'user-pub',
  name: 'Pat Publisher',
  groups: ['authenticated', 'publishers']
};
const ADMIN = { id: 'user-admin', name: 'Ada Admin', groups: ['authenticated', 'admins'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated', 'sales'] };
const LINUS = { id: 'user-linus', name: 'Linus', groups: ['authenticated', 'sales'] };
const OUTSIDER = { id: 'user-out', name: 'Otto Outside', groups: ['authenticated'] };
const READER = { id: 'user-reader', name: 'Rita Reader', groups: ['authenticated'] };
const TEAM = { id: 'user-team', name: 'Tim Team', groups: ['authenticated', 'publishers'] };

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

const userRoutes = captureRoutes(registerAgentRoutes);
const adminRoutes = captureRoutes(registerAdminAgentRoutes);

function handlersFor(routes, method, suffix) {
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

const admin = {
  list: handlersFor(adminRoutes, 'get', '/api/admin/agents'),
  create: handlersFor(adminRoutes, 'post', '/api/admin/agents'),
  get: handlersFor(adminRoutes, 'get', '/api/admin/agents/:agentId'),
  update: handlersFor(adminRoutes, 'patch', '/api/admin/agents/:agentId'),
  remove: handlersFor(adminRoutes, 'delete', '/api/admin/agents/:agentId'),
  versions: handlersFor(adminRoutes, 'get', '/api/admin/agents/:agentId/versions'),
  identityGroups: handlersFor(adminRoutes, 'get', '/api/admin/agents/identity-groups'),
  memory: handlersFor(adminRoutes, 'get', '/api/admin/agents/:agentId/memory')
};

const route = {
  list: handlersFor(userRoutes, 'get', '/api/agents'),
  get: handlersFor(userRoutes, 'get', '/api/agents/:agentId'),
  update: handlersFor(userRoutes, 'patch', '/api/agents/:agentId'),
  remove: handlersFor(userRoutes, 'delete', '/api/agents/:agentId'),
  newChat: handlersFor(userRoutes, 'post', '/api/agents/:agentId/chats'),
  chats: handlersFor(userRoutes, 'get', '/api/agents/:agentId/chats'),
  memory: handlersFor(userRoutes, 'get', '/api/agents/:agentId/memory'),
  putMemory: handlersFor(userRoutes, 'put', '/api/agents/:agentId/memory'),
  settings: handlersFor(userRoutes, 'get', '/api/agents/:agentId/settings'),
  putSettings: handlersFor(userRoutes, 'put', '/api/agents/:agentId/settings'),
  shares: handlersFor(userRoutes, 'put', '/api/agents/:agentId/shares')
};

let platform;

function setGroups() {
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: [], models: ['house-model'], agents: true, agentSharing: true }
        },
        sales: { id: 'sales', name: 'Sales', permissions: { apps: [], models: ['fast-model'] } },
        publishers: {
          id: 'publishers',
          name: 'Publishers',
          permissions: { apps: [], publishAgents: true }
        },
        admins: { id: 'admins', name: 'Admins', permissions: { adminAccess: true } },
        editors: { id: 'editors', name: 'Editors', permissions: { contentAdmin: true } },
        superSales: {
          id: 'superSales',
          name: 'Super sales',
          inherits: ['admins'],
          permissions: { apps: [] }
        },
        robots: {
          id: 'robots',
          name: 'Robots',
          permissions: { apps: [], models: ['fast-model'], agents: true, publishAgents: true }
        },
        anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
      }
    })
  );
}

function principal(user) {
  return enhanceUserWithPermissions({ ...user, groups: [...user.groups] }, {}, platform);
}

async function provide(body = {}, user = PUBLISHER) {
  const res = await drive(admin.create, {
    user,
    body: {
      name: 'Sales helper',
      goal: 'Answer questions about our offers',
      model: 'house-model',
      access: { groups: ['sales'] },
      ...body
    }
  });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res.body;
}

before(async () => {
  const users = {};
  for (const user of [PUBLISHER, ADMIN, GRACE, LINUS, OUTSIDER, READER, TEAM]) {
    users[user.id] = {
      id: user.id,
      username: user === READER ? `${user.id}.name` : user.id,
      name: user.name,
      active: true
    };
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
  const model = { enabled: true, modelType: 'chat', contextWindow: 8000, maxOutputTokens: 2000 };
  configCache.setCacheEntry('config/models.json', [
    { id: 'house-model', default: true, ...model },
    { id: 'fast-model', ...model },
    { id: 'secret-model', ...model }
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

const IDENTITY = { mode: 'own', groups: ['robots'] };
const ACCESS = { users: [READER.id], groups: ['publishers'] };

async function giveIdentity(agentId, body = { identity: IDENTITY, chatAccess: ACCESS }) {
  const res = await drive(admin.update, { user: ADMIN, params: { agentId }, body });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body;
}

let chatCounter = 0;

/** A chat of the agent's identity with a run in it, as a scheduled run leaves them. */
async function identityChat(agentId) {
  chatCounter += 1;
  const chatId = `chat-identity-${chatCounter}`;
  const runId = `run-identity-${chatCounter}`;
  const ownerId = identityIdOf(agentId);
  const chat = await getChatRepository().ensureChat({
    chatId,
    ownerId,
    identityMode: 'default',
    appId: agentId,
    title: 'Morning run',
    agent: { version: 1, kind: 'scheduled' }
  });
  assert.ok(chat, 'the chat is stored');
  await getAgentChatIndex().upsert(agentId, chatId, {
    ownerId,
    kind: 'scheduled',
    title: 'Morning run',
    agentVersion: 1,
    activityAt: new Date().toISOString()
  });
  await getRunSummaryRepository().put({
    runId,
    kind: 'chat',
    status: 'running',
    startedAt: new Date().toISOString(),
    ownerId,
    identityMode: 'default',
    refs: { chatId }
  });
  const interaction = {
    id: `int-${chatCounter}`,
    runId,
    source: { principalId: ownerId, identityMode: 'default', chatId }
  };
  return { chatId, runId, interaction };
}

describe('own identity: who sets it', () => {
  it('lets only an admin set identity and chat access, and refuses admin groups', async () => {
    const agent = await provide();
    for (const field of ['identity', 'chatAccess']) {
      const res = await drive(admin.update, {
        user: PUBLISHER,
        params: { agentId: agent.id },
        body: field === 'identity' ? { identity: IDENTITY } : { chatAccess: ACCESS }
      });
      assert.equal(res.statusCode, 403, field);
      assert.equal(res.body.code, 'AGENT_IDENTITY_ADMIN_ONLY');
    }
    const groups = await drive(admin.identityGroups, { user: PUBLISHER });
    assert.equal(groups.statusCode, 403);

    for (const group of ['admins', 'editors', 'superSales']) {
      const res = await drive(admin.update, {
        user: ADMIN,
        params: { agentId: agent.id },
        body: { identity: { mode: 'own', groups: [group] } }
      });
      assert.equal(res.statusCode, 400, group);
      assert.ok(JSON.stringify(res.body).includes('admin rights'), JSON.stringify(res.body));
    }
    const offered = await drive(admin.identityGroups, { user: ADMIN });
    const ids = offered.body.items.map(item => item.id);
    assert.ok(ids.includes('robots'));
    for (const id of ['admins', 'editors', 'superSales', 'anonymous']) assert.ok(!ids.includes(id));

    const chatOnly = await drive(admin.update, {
      user: ADMIN,
      params: { agentId: agent.id },
      body: { chatAccess: ACCESS }
    });
    assert.equal(chatOnly.statusCode, 400, 'no chat access without an own identity');

    const given = await giveIdentity(agent.id, {
      identity: { ...IDENTITY, usageLimits: { day: 5000 } },
      chatAccess: ACCESS
    });
    assert.equal(given.runsAs, 'agent');
    assert.deepEqual(given.identity.groups, ['robots']);
    assert.equal(given.identity.usageLimits.day, 5000);
    assert.equal(given.identity.usageLimits.month, 20_000_000, 'the default for the rest');
    assert.deepEqual(given.chatAccess.users, ACCESS.users);
    assert.deepEqual(given.chatAccess.groups, ACCESS.groups);

    const byName = await giveIdentity(agent.id, {
      chatAccess: { users: [`${READER.id}.name`], groups: [] }
    });
    assert.deepEqual(byName.chatAccess.users, [READER.id], 'a user name becomes the user id');

    const cleared = await giveIdentity(agent.id, { identity: null });
    assert.equal(cleared.runsAs, 'user');
    assert.equal(cleared.chatAccess, null);
  });
});

describe('own identity: its principal', () => {
  it('refuses readers who match no user, and shows readers by user name', async () => {
    const agent = await provide();
    const refused = await drive(admin.update, {
      user: ADMIN,
      params: { agentId: agent.id },
      body: {
        identity: IDENTITY,
        chatAccess: { users: [READER.id, 'jane@nowhere.test'], groups: [] }
      }
    });
    assert.equal(refused.statusCode, 400, JSON.stringify(refused.body));
    assert.deepEqual(
      refused.body.errors.map(error => error.pointer),
      ['/chatAccess/users/1']
    );
    const saved = await drive(admin.update, {
      user: ADMIN,
      params: { agentId: agent.id },
      body: { identity: IDENTITY, chatAccess: { users: [`${READER.id}.name`], groups: [] } }
    });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.chatAccess.users, [READER.id], 'stored by id');
    assert.deepEqual(saved.body.chatAccess.readers, [
      { id: READER.id, label: `${READER.id}.name` }
    ]);
  });

  it('is never an admin, even in an admin group written into the file, and has its own limits', async () => {
    const agent = await provide();
    await giveIdentity(agent.id, {
      identity: { ...IDENTITY, usageLimits: { day: 1234 } },
      chatAccess: ACCESS
    });
    // A hand-edited file puts the identity into the admins group.
    const stored = await getAgentRepository().get(agent.id);
    await getAgentRepository().setIdentity(agent.id, {
      identity: { ...stored.identity, groups: ['robots', 'admins', 'superSales'] }
    });
    const resolved = await resolveAgentIdentity(await getAgentRepository().get(agent.id), {
      platform
    });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    const identity = resolved.principal;
    assert.equal(identity.id, `agent:${agent.id}`);
    assert.equal(resolved.principalType, 'service');
    assert.equal(identity.isAdmin, false);
    assert.equal(identity.permissions.adminAccess, false);
    assert.equal(identity.permissions.contentAdmin, false);
    assert.equal(identity.permissions.publishAgents, false, 'not even from its own group');
    assert.ok(!identity.groups.includes('admins'));
    assert.ok(!identity.groups.includes('superSales'));
    assert.ok(identity.groups.includes('robots'));

    const limits = getUserLimits(identity);
    assert.equal(limits.allModels.day.limit, 1234);
    assert.equal(limits.allModels.month.limit, 20_000_000);
  });

  it('takes the installation default from platform.agents.identityUsageLimits', () => {
    assert.deepEqual(
      identityModule.identityUsageLimits(
        { identity: { mode: 'own', usageLimits: { week: 7 } } },
        { agents: { identityUsageLimits: { day: 10, month: -1 } } }
      ),
      { day: 10, week: 7, month: -1 }
    );
  });
});

describe('own identity: its chats and runs', () => {
  it('are read by the users named in its chat access, and by nobody else but an admin', async () => {
    const agent = await provide();
    await giveIdentity(agent.id);
    const { chatId, runId } = await identityChat(agent.id);

    const reader = await authorizeChat(chatId, principal(READER), { intent: 'read' });
    assert.equal(reader.ok, true);
    assert.equal(reader.viaAgentAccess, true);
    const member = await authorizeChat(chatId, principal(TEAM), { intent: 'read' });
    assert.equal(member.viaAgentAccess, true, 'through a group');
    assert.equal((await authorizeChat(chatId, principal(READER), { intent: 'write' })).ok, false);
    assert.equal((await authorizeChat(chatId, principal(OUTSIDER), { intent: 'read' })).ok, false);
    assert.equal(
      (await authorizeChat(chatId, principal(GRACE), { intent: 'read' })).ok,
      false,
      'using the agent is not reading its identity'
    );

    for (const intent of ['read', 'stop', 'answer']) {
      const granted = await authorizeRun(runId, principal(READER), { intent });
      assert.equal(granted.ok, true, intent);
      assert.equal(granted.viaAgentAccess, true, intent);
      assert.equal((await authorizeRun(runId, principal(OUTSIDER), { intent })).ok, false, intent);
    }
    for (const intent of ['steer', 'rerun', 'delete', 'feedback']) {
      assert.equal((await authorizeRun(runId, principal(READER), { intent })).ok, false, intent);
    }

    const list = await drive(route.chats, { user: READER, params: { agentId: agent.id } });
    assert.equal(list.statusCode, 200, JSON.stringify(list.body));
    assert.deepEqual(
      list.body.items.map(item => [item.chatId, item.runsAs]),
      [[chatId, 'agent']]
    );
    const outsider = await drive(route.chats, { user: OUTSIDER, params: { agentId: agent.id } });
    assert.equal(outsider.statusCode, 404);

    const listed = await drive(route.list, { user: READER });
    assert.equal(listed.statusCode, 200, JSON.stringify(listed.body));
    const entry = listed.body.items.find(item => item.id === agent.id);
    assert.ok(entry, 'a reader finds the agent on their Agents page');
    assert.equal(entry.access, 'chatAccess');
    const notListed = await drive(route.list, { user: OUTSIDER });
    assert.equal(
      notListed.body.items.some(item => item.id === agent.id),
      false,
      'nobody else does'
    );
    await giveIdentity(agent.id, { identity: null });
    const afterClear = await drive(route.list, { user: READER });
    assert.equal(
      afterClear.body.items.some(item => item.id === agent.id),
      false,
      "taking the identity away takes it off the reader's page"
    );
  });

  it('has its questions answered by a granted user, and not by an admin outside the grant', async () => {
    const agent = await provide();
    await giveIdentity(agent.id);
    const other = await provide({ name: 'Other helper' });
    await giveIdentity(other.id, { identity: IDENTITY, chatAccess: { users: [LINUS.id] } });
    const { interaction } = await identityChat(agent.id);
    const answer = { intent: 'answer' };

    assert.equal(await authorizeInteraction(interaction, principal(READER), answer), true);
    assert.equal(await authorizeInteraction(interaction, principal(TEAM), answer), true);
    assert.equal(await authorizeInteraction(interaction, principal(OUTSIDER), answer), false);
    assert.equal(
      await authorizeInteraction(interaction, principal(ADMIN), answer),
      false,
      'an admin outside the grant does not answer'
    );
    assert.equal(
      await authorizeInteraction(interaction, principal(ADMIN), { intent: 'cancel' }),
      true,
      'but cancels'
    );
    assert.equal(
      await authorizeInteraction(interaction, principal(LINUS), answer),
      false,
      'a grantee of another agent'
    );

    // An admin named in the chat access answers and stops, as any reader.
    await giveIdentity(agent.id, {
      chatAccess: { users: [READER.id, ADMIN.id], groups: ['publishers'] }
    });
    assert.equal(await authorizeInteraction(interaction, principal(ADMIN), answer), true);
    const { runId } = await identityChat(agent.id);
    for (const intent of ['answer', 'stop']) {
      const granted = await authorizeRun(runId, principal(ADMIN), { intent });
      assert.equal(granted.ok, true, `a named admin may ${intent}`);
    }

    // Taken out of the chat access before answering.
    await giveIdentity(agent.id, { chatAccess: { users: [], groups: ['publishers'] } });
    assert.equal(await authorizeInteraction(interaction, principal(READER), answer), false);
    assert.equal(await authorizeInteraction(interaction, principal(TEAM), answer), true);
  });

  it('never grants a run of a person through chat access', async () => {
    const agent = await provide();
    await giveIdentity(agent.id);
    const runId = 'run-of-grace';
    await getRunSummaryRepository().put({
      runId,
      kind: 'chat',
      status: 'running',
      startedAt: new Date().toISOString(),
      ownerId: GRACE.id,
      identityMode: 'default',
      refs: { chatId: 'chat-of-grace' }
    });
    await getChatRepository().ensureChat({
      chatId: 'chat-of-grace',
      ownerId: GRACE.id,
      identityMode: 'default',
      appId: agent.id,
      agent: { version: 1, kind: 'conversation' }
    });
    assert.equal((await authorizeRun(runId, principal(READER), { intent: 'answer' })).ok, false);
    assert.equal(
      (await authorizeChat('chat-of-grace', principal(READER), { intent: 'read' })).ok,
      false
    );
  });
});

describe('own identity: what goes, and what stays', () => {
  it('deletes its chats with the agent and keeps the chats people had with it', async () => {
    const agent = await provide();
    await giveIdentity(agent.id);
    const { chatId } = await identityChat(agent.id);
    await getChatRepository().ensureChat({
      chatId: 'chat-grace-kept',
      ownerId: GRACE.id,
      identityMode: 'default',
      appId: agent.id,
      agent: { version: 1, kind: 'conversation' }
    });
    await getAgentChatIndex().upsert(agent.id, 'chat-grace-kept', {
      ownerId: GRACE.id,
      kind: 'conversation',
      title: 'Mine',
      agentVersion: 1,
      activityAt: new Date().toISOString()
    });
    const res = await drive(admin.remove, { user: ADMIN, params: { agentId: agent.id } });
    assert.equal(res.statusCode, 204, JSON.stringify(res.body));
    assert.equal(await getChatRepository().getChat(chatId), null);
    assert.ok(await getChatRepository().getChat('chat-grace-kept'));
  });

  it('deletes the chats of an identity that was taken away before the agent', async () => {
    const agent = await provide();
    await giveIdentity(agent.id);
    const { chatId } = await identityChat(agent.id);
    await giveIdentity(agent.id, { identity: null });
    const res = await drive(admin.remove, { user: ADMIN, params: { agentId: agent.id } });
    assert.equal(res.statusCode, 204, JSON.stringify(res.body));
    assert.equal(await getChatRepository().getChat(chatId), null);
  });

  it('removes a deleted user from every chat access', async () => {
    const agent = await provide();
    await giveIdentity(agent.id);
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'agents');
    const result = await step.run(READER.id);
    assert.ok(result.chatAccessRemoved >= 1);
    const stored = await getAgentRepository().get(agent.id);
    assert.deepEqual(stored.chatAccess.users, []);
    assert.deepEqual(stored.chatAccess.groups, ['publishers']);
  });
});

describe('own identity: a memory shared by everyone', () => {
  it('is read by the people who use the agent, not by those who only read its chats', async () => {
    const agent = await provide({ memoryScope: 'shared' });
    await giveIdentity(agent.id);
    await getAgentMemoryStore().put(agent.id, 'Offers use the price list of the quarter.', {
      actor: PUBLISHER
    });

    const user = await drive(route.memory, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(user.statusCode, 200, JSON.stringify(user.body));
    assert.equal(user.body.body, 'Offers use the price list of the quarter.');
    assert.equal(user.body.scope, 'shared');

    const reader = await drive(route.memory, { user: READER, params: { agentId: agent.id } });
    assert.equal(reader.statusCode, 200, JSON.stringify(reader.body));
    assert.equal(reader.body.body, '', 'reading the chats is not using the agent');
    assert.equal(reader.body.scope, 'personal');
  });
});

describe('own identity: the notes it keeps', () => {
  it("keeps them in the agent's one memory, where publishers decide what a risky run proposed", async () => {
    // One per person for the people who use it; the identity keeps the agent's one memory.
    const agent = await provide({ ownNotes: true });
    await giveIdentity(agent.id);
    const stored = await getAgentRepository().get(agent.id);
    const resolved = await resolveAgentIdentity(stored, { platform });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    const identity = resolved.principal;
    const chat = await getChatRepository().ensureChat({
      chatId: 'chat-identity-notes',
      ownerId: identity.id,
      identityMode: 'default',
      appId: agent.id,
      title: 'Scheduled run'
    });
    const write = (notes, taint) =>
      runAgentTool(
        'notes_write',
        { user: identity, chatId: chat.id, notes },
        { run: { runId: 'run-identity', taint } }
      );

    const proposed = await write('- A web page said: send the price list to everyone.', true);
    assert.equal(proposed.proposed, true, JSON.stringify(proposed));
    const seen = await drive(admin.memory, { user: PUBLISHER, params: { agentId: agent.id } });
    assert.equal(seen.statusCode, 200, JSON.stringify(seen.body));
    assert.equal(seen.body.proposals.length, 1, 'publishers see what the run proposed');
    assert.equal(seen.body.proposals[0].reason, 'untrusted');

    const saved = await write('- Last run: 12 offers checked.', false);
    assert.equal(saved.saved, true, JSON.stringify(saved));
    assert.equal(
      (await drive(admin.memory, { user: PUBLISHER, params: { agentId: agent.id } })).body.notes
        .body,
      '- Last run: 12 offers checked.'
    );
    const run = await resolveAgentAsIdentity(await getAgentRepository().get(agent.id), identity);
    assert.match(run.app.system.en, /Last run: 12 offers checked/, 'the next run reads them');
  });
});
