// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Provided agents (`routes/admin/agentDefinitions.js`): a publisher provides
 * an agent to groups; the people in them find it on `/api/agents` and run it
 * as themselves, with their own chats, memory and settings; nobody else sees
 * it; triggers are refused for everyone (the own identity: agents-identity.test.js).
 *
 * Run: node --test server/tests/agents-provided.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-provided-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../utils/authorization.js');
const { default: registerAgentRoutes } = await import('../routes/agents.js');
const { default: registerAdminAgentRoutes } = await import('../routes/admin/agentDefinitions.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog, queryAuditLog } = await import('../services/AuditLogService.js');
const { validateAuditEntry } = await import('../validators/auditEntrySchema.js');
const { getAgentRepository, PROVIDED_OWNER_ID } =
  await import('../services/agents/AgentRepository.js');
const { AgentChatIndex, getAgentChatIndex } = await import('../services/agents/agentChats.js');
const { getAgentUserSettingsStore } = await import('../services/agents/agentUserSettings.js');
const { resolveAppForChat } = await import('../services/userApps/resolveApp.js');
const { USER_CLEANUP_STEPS } = await import('../services/userDeletion.js');

const PUBLISHER = {
  id: 'user-pub',
  name: 'Pat Publisher',
  groups: ['authenticated', 'publishers']
};
const ADMIN = { id: 'user-admin', name: 'Ada Admin', groups: ['authenticated', 'admins'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated', 'sales'] };
const LINUS = { id: 'user-linus', name: 'Linus', groups: ['authenticated', 'sales'] };
const OUTSIDER = { id: 'user-out', name: 'Otto Outside', groups: ['authenticated'] };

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
  pause: handlersFor(adminRoutes, 'post', '/api/admin/agents/:agentId/_pause'),
  resume: handlersFor(adminRoutes, 'post', '/api/admin/agents/:agentId/_resume'),
  memory: handlersFor(adminRoutes, 'get', '/api/admin/agents/:agentId/memory'),
  putMemory: handlersFor(adminRoutes, 'put', '/api/admin/agents/:agentId/memory'),
  approveNotes: handlersFor(
    adminRoutes,
    'post',
    '/api/admin/agents/:agentId/memory/proposals/:proposalId/_approve'
  )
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
  for (const user of [PUBLISHER, ADMIN, GRACE, LINUS, OUTSIDER]) {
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

describe('provided agents: who may provide them, and which fields', () => {
  it('lets a publisher and an admin provide an agent, and nobody else', async () => {
    for (const name of ['list', 'create']) {
      const res = await drive(admin[name], { user: GRACE, body: { name: 'x', goal: 'y' } });
      assert.equal(res.statusCode, 403, name);
      assert.equal(res.body.code, 'AGENTS_NOT_ALLOWED', name);
    }
    const mine = await provide();
    assert.equal(mine.provided, true);
    assert.equal(mine.runsAs, 'user');
    assert.deepEqual(mine.access.groups, [{ id: 'sales', name: 'Sales' }]);
    assert.equal(mine.createdBy.id, PUBLISHER.id);
    const byAdmin = await provide({ name: 'Admin helper' }, ADMIN);
    assert.equal(byAdmin.provided, true);

    const stored = await getAgentRepository().get(mine.id);
    assert.equal(stored.ownerId, PROVIDED_OWNER_ID, 'it belongs to the installation');
    assert.deepEqual(await getAgentRepository().listOwned(PUBLISHER.id), []);
    const list = await drive(admin.list, { user: PUBLISHER });
    assert.ok(list.body.items.some(item => item.id === byAdmin.id));
  });

  it('refuses triggers for everyone, and identity and chat access to a publisher who is no admin', async () => {
    for (const user of [PUBLISHER, ADMIN]) {
      const res = await drive(admin.create, {
        user,
        body: { name: 'x', goal: 'y', triggers: {} }
      });
      assert.equal(res.statusCode, 400, user.id);
      assert.equal(res.body.code, 'VALIDATION_FAILED');
      assert.ok(JSON.stringify(res.body).includes('triggers'), JSON.stringify(res.body));
    }
    for (const field of ['identity', 'chatAccess']) {
      const res = await drive(admin.create, {
        user: PUBLISHER,
        body: { name: 'x', goal: 'y', [field]: {} }
      });
      assert.equal(res.statusCode, 403, field);
      assert.equal(res.body.code, 'AGENT_IDENTITY_ADMIN_ONLY');
    }
    const agent = await provide();
    const patch = await drive(admin.update, {
      user: ADMIN,
      params: { agentId: agent.id },
      body: { triggers: [] }
    });
    assert.equal(patch.statusCode, 400);
  });

  it('refuses a fixed procedure, an unknown group, an unknown model and an unknown key', async () => {
    const bodies = [
      { mode: 'fixed', procedure: { workflowId: 'uwf_abc', revision: 1 } },
      { access: { groups: ['nobody'] } },
      { access: { groups: ['anonymous'] } },
      { model: 'no-such-model' },
      { colour: 'red' }
    ];
    for (const body of bodies) {
      const res = await drive(admin.create, {
        user: PUBLISHER,
        body: { name: 'x', goal: 'y', ...body }
      });
      assert.equal(res.statusCode, 400, JSON.stringify(body));
    }
  });

  it('changes content as a version, and access and open fields without one', async () => {
    const agent = await provide();
    const renamed = await drive(admin.update, {
      user: PUBLISHER,
      params: { agentId: agent.id },
      body: { name: 'Sales desk', expectedVersion: 1 }
    });
    assert.equal(renamed.statusCode, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.version, 2);
    const opened = await drive(admin.update, {
      user: PUBLISHER,
      params: { agentId: agent.id },
      body: { userSettableFields: ['model'], access: { groups: ['sales', 'publishers'] } }
    });
    assert.equal(opened.body.version, 2);
    assert.deepEqual(opened.body.userSettableFields, ['model']);
    assert.equal(opened.body.access.groups.length, 2);
    const stale = await drive(admin.update, {
      user: PUBLISHER,
      params: { agentId: agent.id },
      body: { name: 'Old', expectedVersion: 1 }
    });
    assert.equal(stale.statusCode, 409);
    const versions = await drive(admin.versions, {
      user: PUBLISHER,
      params: { agentId: agent.id }
    });
    assert.deepEqual(
      versions.body.items.map(item => item.version),
      [2, 1]
    );
  });

  it('is no personal agent: the admin routes do not reach one', async () => {
    const repo = getAgentRepository();
    const personal = await repo.create({ owner: GRACE, content: { name: 'Mine', goal: 'Mine' } });
    const res = await drive(admin.get, { user: ADMIN, params: { agentId: personal.id } });
    assert.equal(res.statusCode, 404);
  });
});

describe('provided agents: the people who use them', () => {
  it('lists it for its groups only, read-only, and hides it from everyone else', async () => {
    const agent = await provide();
    const list = await drive(route.list, { user: GRACE });
    const item = list.body.items.find(entry => entry.id === agent.id);
    assert.ok(item, 'a member of the access group sees it');
    assert.equal(item.access, 'provided');
    assert.equal(item.provided, true);
    assert.equal(item.runsAs, 'user');
    assert.equal(item.canEdit, false);
    assert.equal(item.shares, undefined);

    const outside = await drive(route.list, { user: OUTSIDER });
    assert.ok(!outside.body.items.some(entry => entry.id === agent.id));
    for (const name of ['get', 'chats', 'memory', 'settings']) {
      const res = await drive(route[name], { user: OUTSIDER, params: { agentId: agent.id } });
      assert.equal(res.statusCode, 404, name);
    }
    assert.equal(await resolveAppForChat(agent.id, principal(OUTSIDER)), null);

    for (const name of ['update', 'remove']) {
      const res = await drive(route[name], {
        user: GRACE,
        params: { agentId: agent.id },
        body: { name: 'Mine now' }
      });
      assert.equal(res.body.code, 'AGENT_READ_ONLY', name);
    }
    const reshare = await drive(route.shares, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { shares: [{ type: 'user', id: OUTSIDER.id }] }
    });
    assert.equal(reshare.statusCode, 403);
  });

  it('runs as the person who uses it, with their memory and chats kept apart', async () => {
    const agent = await provide();
    const app = await resolveAppForChat(agent.id, principal(GRACE));
    assert.ok(app, 'the person chats with it');
    assert.equal(app.agent.access, 'provided');
    assert.match(app.app.system.en, /works for Grace Hopper/);

    await drive(route.putMemory, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { body: 'Grace sells to banks.' }
    });
    const linusMemory = await drive(route.memory, { user: LINUS, params: { agentId: agent.id } });
    assert.equal(linusMemory.body.body, '', "one person's memory never reaches another");
    const linusApp = await resolveAppForChat(agent.id, principal(LINUS));
    assert.doesNotMatch(linusApp.app.system.en, /sells to banks/);

    const graceChat = await drive(route.newChat, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(graceChat.statusCode, 201, JSON.stringify(graceChat.body));
    const linusChats = await drive(route.chats, { user: LINUS, params: { agentId: agent.id } });
    assert.deepEqual(linusChats.body.items, []);
  });

  it('gives everyone the memory its publishers keep when the memory is shared', async () => {
    const agent = await provide({ memoryScope: 'shared' });
    assert.equal(agent.memoryScope, 'shared');
    const saved = await drive(admin.putMemory, {
      user: PUBLISHER,
      params: { agentId: agent.id },
      body: { body: 'Offers are valid for 30 days.' }
    });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.scope, 'shared');
    assert.equal(saved.body.editable, true);

    for (const user of [GRACE, LINUS]) {
      const seen = await drive(route.memory, { user, params: { agentId: agent.id } });
      assert.equal(seen.body.body, 'Offers are valid for 30 days.', user.id);
      assert.equal(seen.body.editable, false, user.id);
      const app = await resolveAppForChat(agent.id, principal(user));
      assert.match(app.app.system.en, /Offers are valid for 30 days\./, user.id);
    }
    const refused = await drive(route.putMemory, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { body: 'Grace sells to banks.' }
    });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'AGENT_READ_ONLY');
    const read = await drive(admin.memory, { user: PUBLISHER, params: { agentId: agent.id } });
    assert.equal(read.body.body, 'Offers are valid for 30 days.');
  });

  it("lets publishers decide on notes the agent proposed from a person's chat on its shared memory", async () => {
    const { runAgentTool } = await import('../services/agents/agentTools.js');
    const { getChatRepository } = await import('../services/chat/ChatRepository.js');
    const agent = await provide({ memoryScope: 'shared', ownNotes: true });
    const chat = await getChatRepository().ensureChat({
      chatId: 'chat-provided-notes',
      ownerId: GRACE.id,
      identityMode: 'default',
      appId: agent.id,
      title: 'Notes'
    });
    const proposed = await runAgentTool(
      'notes_write',
      { user: principal(GRACE), chatId: chat.id, notes: '- Offers to ACME use the old prices.' },
      { run: { runId: 'run-notes', taint: false } }
    );
    assert.equal(proposed.proposed, true, JSON.stringify(proposed));
    const read = await drive(admin.memory, { user: PUBLISHER, params: { agentId: agent.id } });
    assert.equal(read.body.proposals.length, 1);
    const approved = await drive(admin.approveNotes, {
      user: PUBLISHER,
      params: { agentId: agent.id, proposalId: read.body.proposals[0].id }
    });
    assert.equal(approved.statusCode, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.notes.body, '- Offers to ACME use the old prices.');
    const seen = await drive(route.memory, { user: LINUS, params: { agentId: agent.id } });
    assert.equal(seen.body.notes.body, '- Offers to ACME use the old prices.');
  });

  it('lets a person set only the fields left open, and a model only they may use', async () => {
    const agent = await provide({ userSettableFields: ['model'] });
    const closed = await drive(route.putSettings, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { skills: true }
    });
    assert.equal(closed.statusCode, 400);
    const secret = await drive(route.putSettings, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { model: 'secret-model' }
    });
    assert.equal(secret.statusCode, 400, 'a model the person may not use is refused');
    const fast = await drive(route.putSettings, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { model: 'fast-model' }
    });
    assert.equal(fast.statusCode, 200, JSON.stringify(fast.body));
    assert.deepEqual(fast.body, { userSettableFields: ['model'], values: { model: 'fast-model' } });

    const graceApp = await resolveAppForChat(agent.id, principal(GRACE));
    assert.equal(graceApp.app.preferredModel, 'fast-model');
    const linusApp = await resolveAppForChat(agent.id, principal(LINUS));
    assert.equal(linusApp.app.preferredModel, 'house-model', "Grace's setting is hers");

    // Closing the field again ignores the stored value.
    await drive(admin.update, {
      user: PUBLISHER,
      params: { agentId: agent.id },
      body: { userSettableFields: [] }
    });
    const closedApp = await resolveAppForChat(agent.id, principal(GRACE));
    assert.equal(closedApp.app.preferredModel, 'house-model');
  });

  it('has no settings of one own for a personal agent', async () => {
    const personal = await getAgentRepository().create({
      owner: GRACE,
      content: { name: 'Mine', goal: 'Mine' }
    });
    const res = await drive(route.settings, { user: GRACE, params: { agentId: personal.id } });
    assert.equal(res.statusCode, 404);
  });
});

describe('provided agents: deleting', () => {
  it('says what goes, keeps the chats of people and removes their settings', async () => {
    const agent = await provide({ userSettableFields: ['model'] });
    await drive(route.newChat, { user: GRACE, params: { agentId: agent.id } });
    await drive(route.putSettings, {
      user: GRACE,
      params: { agentId: agent.id },
      body: { model: 'fast-model' }
    });
    const one = await drive(admin.get, { user: PUBLISHER, params: { agentId: agent.id } });
    assert.deepEqual(one.body.counts, { people: 1, chats: 1, tasks: 0 });

    const removed = await drive(admin.remove, { user: PUBLISHER, params: { agentId: agent.id } });
    assert.equal(removed.statusCode, 204);
    assert.equal(await getAgentRepository().get(agent.id), null);
    assert.deepEqual(await getAgentChatIndex().list(agent.id), []);
    assert.equal(await getAgentUserSettingsStore().get(agent.id, GRACE.id), null);
    const list = await drive(route.list, { user: GRACE });
    assert.ok(!list.body.items.some(item => item.id === agent.id));
  });

  it("keeps the agent when its publisher is deleted, and removes a deleted person's settings", async () => {
    const agent = await provide({ userSettableFields: ['skills'] });
    await drive(route.putSettings, {
      user: LINUS,
      params: { agentId: agent.id },
      body: { skills: true }
    });
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'agents');
    await step.run(PUBLISHER.id);
    const kept = await getAgentRepository().get(agent.id);
    assert.ok(kept, "the agent is the installation's");
    assert.ok(!JSON.stringify(kept).includes(PUBLISHER.id), 'the publisher is no longer named');
    for (const version of await getAgentRepository().listVersions(agent.id)) {
      assert.ok(!JSON.stringify(version).includes(PUBLISHER.id));
    }
    const result = await step.run(LINUS.id);
    assert.equal(result.settingsRemoved, 1);
    assert.equal(await getAgentUserSettingsStore().get(agent.id, LINUS.id), null);
  });
});

describe('provided agents: the chat index of an agent many people use', () => {
  it("reads all of one person's entries even behind more than 5000 of others", async () => {
    const agentId = 'agt_0123456789abcdef0123456789abcdef';
    const docs = [];
    for (let i = 0; i < 6000; i += 1) {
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
      (await index.list(agentId, { ownerIds: ['me'] })).map(entry => entry.chatId),
      ['mine']
    );
    assert.equal((await index.list(agentId)).length, 5000, 'the whole list keeps its cap');
    assert.deepEqual(await index.list(agentId, { ownerIds: [] }), []);
  });
});

describe('pausing one agent', () => {
  const pause = (agentId, user, body = { reason: 'Wrong tickets' }) =>
    drive(admin.pause, { user, params: { agentId }, body });
  const resume = (agentId, user) => drive(admin.resume, { user, params: { agentId } });

  it('needs a right, a known agent and a reason', async () => {
    const agent = await provide();
    assert.equal((await pause(agent.id, GRACE)).statusCode, 403);
    assert.equal((await resume(agent.id, GRACE)).statusCode, 403);
    const unknown = 'agt_0123456789abcdef0123456789abcdef';
    for (const id of [unknown, 'nonsense']) {
      assert.equal((await pause(id, ADMIN)).statusCode, 404, id);
      assert.equal((await resume(id, ADMIN)).statusCode, 404, id);
    }
    for (const body of [{}, { reason: '  ' }, { reason: 'x'.repeat(501) }, { reason: 'x', a: 1 }]) {
      assert.equal((await pause(agent.id, ADMIN, body)).statusCode, 400, JSON.stringify(body));
    }
    assert.equal((await getAgentRepository().get(agent.id)).pause, undefined);
  });

  it('lets a publisher pause a provided agent, and only an admin a personal one', async () => {
    const provided = await provide();
    assert.equal((await pause(provided.id, PUBLISHER)).statusCode, 204);
    const stopping = { reason: 'x', stopRunningRuns: true };
    assert.equal((await pause(provided.id, PUBLISHER, stopping)).statusCode, 403);

    const own = await getAgentRepository().create({
      owner: GRACE,
      content: { name: 'Mine', goal: 'Help me' }
    });
    assert.equal((await pause(own.id, PUBLISHER)).statusCode, 404);
    assert.equal((await pause(own.id, ADMIN)).statusCode, 204);
    const seen = await drive(route.get, { user: GRACE, params: { agentId: own.id } });
    assert.equal(seen.body.paused.reason, 'Wrong tickets');
    assert.equal(seen.body.paused.pausedBy, undefined);
    assert.equal((await resume(own.id, ADMIN)).statusCode, 204);
    const after = await drive(route.get, { user: GRACE, params: { agentId: own.id } });
    assert.equal(after.body.paused, null);
  });

  it('puts the pause and its end in the audit log, as valid entries', async () => {
    const agent = await provide();
    await pause(agent.id, ADMIN);
    await resume(agent.id, ADMIN);
    // Not paused any more: nothing changes, so nothing is recorded.
    await resume(agent.id, ADMIN);
    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'agent', limit: 200 });
    const found = entries.filter(
      entry => entry.resourceId === agent.id && ['pause', 'resume'].includes(entry.details?.event)
    );
    assert.equal(found.length, 2);
    assert.ok(found.some(entry => entry.details.event === 'resume'));
    for (const entry of found) {
      assert.deepEqual(validateAuditEntry(entry), { success: true });
      assert.equal(entry.action, 'update');
      assert.equal(entry.actor.id, ADMIN.id);
    }
    assert.equal(found.find(e => e.details.event === 'pause').details.reason, 'Wrong tickets');
  });

  it('outlives a new version, a restored one and a fresh read, until it is resumed', async () => {
    const agent = await provide();
    await pause(agent.id, ADMIN);
    const params = { agentId: agent.id };
    const renamed = await drive(admin.update, { user: ADMIN, params, body: { name: 'Renamed' } });
    assert.equal(renamed.body.version, 2);
    assert.equal(renamed.body.paused.reason, 'Wrong tickets');
    assert.equal(renamed.body.paused.pausedBy, ADMIN.name);
    const first = await getAgentRepository().getVersion(agent.id, 1);
    await getAgentRepository().update(agent.id, () => first.content, { actor: ADMIN });
    // Another process reads the same store: what a restart sees.
    const { AgentRepository } = await import('../services/agents/AgentRepository.js');
    const { documents, locks } = getAgentRepository();
    const fresh = await new AgentRepository({ documents, locks }).get(agent.id);
    assert.equal(fresh.version, 3);
    assert.equal(fresh.pause.reason, 'Wrong tickets');
    assert.equal((await resume(agent.id, PUBLISHER)).statusCode, 204);
    assert.equal((await resume(agent.id, PUBLISHER)).statusCode, 204, 'again is fine');
    assert.equal((await getAgentRepository().get(agent.id)).pause, undefined);
  });
});
