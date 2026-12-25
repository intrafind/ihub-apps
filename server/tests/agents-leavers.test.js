// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An agent whose owner leaves, and how it gets a new one
 * (`services/agents/agentOwnership.js`): what stays of the old owner, who may
 * get the agent, that nobody inherits rights, and the end after 30 days.
 *
 * Run: node --test server/tests/agents-leavers.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-leavers-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, getStorage, shutdownStorageBootstrap } =
  await import('../storage/bootstrap.js');
const { RUNTIME_NAMESPACES } = await import('../storage/namespaces.js');
const { walkDocuments } = await import('../storage/walk.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../utils/authorization.js');
const { default: registerAgents } = await import('../routes/agents.js');
const { default: registerDefinitions } = await import('../routes/admin/agentDefinitions.js');
const { default: registerOverview } = await import('../routes/admin/agentOverview.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { NO_OWNER_ID, PROVIDED_OWNER_ID, getAgentRepository } =
  await import('../services/agents/AgentRepository.js');
const { getAgentChatIndex } = await import('../services/agents/agentChats.js');
const { getAgentChatTextIndex } = await import('../services/agents/chatSearch.js');
const { getAgentMemoryStore } = await import('../services/agents/agentMemory.js');
const { getAgentLessonStore } = await import('../services/agents/agentLessons.js');
const { getAgentHealth } = await import('../services/agents/agentHealth.js');
const { consentRecord } = await import('../services/agents/consent.js');
const { contentWithoutOwner, sweepOwnerlessAgents } =
  await import('../services/agents/agentOwnership.js');
const { pauseRefusal } = await import('../services/agents/agentPause.js');
const { lookupAgentOwner } = await import('../services/agents/agentSharing.js');
const { getNotificationStore } = await import('../services/notifications/NotificationStore.js');
const { USER_CLEANUP_STEPS } = await import('../services/userDeletion.js');

const LEAVER = {
  id: 'user-leaver-7731',
  name: 'Lea Verlassen',
  groups: ['authenticated', 'builders']
};
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated', 'builders'] };
const READER = { id: 'user-reader', name: 'Rea Der', groups: ['authenticated'] };
const OFF = { id: 'user-off', name: 'Olaf Off', groups: ['authenticated', 'builders'] };
const OUTSIDER = { id: 'user-out', name: 'Out Sider', groups: [] };
const ADMIN = { id: 'user-admin', name: 'Root', groups: ['authenticated', 'admins'] };
const PUBLISHER = { id: 'user-pub', name: 'Pat', groups: ['authenticated', 'publishers'] };
const PEOPLE = [LEAVER, GRACE, READER, OFF, OUTSIDER, ADMIN, PUBLISHER];
const USKILL = `usk_${'a'.repeat(32)}`;
const PERSONAL = ['personal-memory', 'personal-lesson', 'personal-title', 'personal-text'];

const routes = [];
const record =
  method =>
  (routePath, ...handlers) =>
    routes.push({ method, routePath, handlers });
const app = Object.fromEntries(
  ['get', 'post', 'put', 'patch', 'delete', 'use'].map(method => [method, record(method)])
);
for (const register of [registerAgents, registerDefinitions, registerOverview]) register(app);

async function call(method, routePath, { user = ADMIN, params = {}, body = {} } = {}) {
  const found = routes.find(
    entry => entry.method === method && entry.routePath.endsWith(routePath)
  );
  const req = {
    params,
    query: {},
    body,
    headers: {},
    ip: '127.0.0.1',
    method: method.toUpperCase(),
    url: '/',
    user: enhanceUserWithPermissions({ ...user }, {}, configCache.getPlatform())
  };
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => ((res.statusCode = code), res);
  res.json = value => ((res.body = value), res);
  res.send = res.json;
  res.end = () => res;
  res.setHeader = (name, value) => ((res.headers[name.toLowerCase()] = value), res);
  for (const handler of found.handlers) {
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

const transferAsAdmin = (agent, ownerId, user = ADMIN) =>
  call('post', '/api/admin/agents/:agentId/_transfer', {
    user,
    params: { agentId: agent.id },
    body: { ownerId }
  });
const provide = (agent, user = PUBLISHER) =>
  call('post', '/:agentId/_provide', { user, params: { agentId: agent.id } });
const handOver = (agent, ownerId, user) =>
  call('post', '/api/agents/:agentId/_transfer', {
    user,
    params: { agentId: agent.id },
    body: { ownerId }
  });
const deleteAccount = user => USER_CLEANUP_STEPS.find(step => step.name === 'agents').run(user.id);
const stored = agent => getAgentRepository().get(agent.id);

const CONTENT = {
  name: 'Weekly report',
  goal: 'Summarise the week',
  instructions: 'Write short sentences',
  mode: 'fixed',
  procedure: { workflowId: 'wf-of-leaver', revision: 3 },
  learning: { enabled: true },
  tools: {
    webSearch: true,
    projects: [{ id: 'prj-of-leaver' }],
    integrations: [{ id: 'crm', actions: ['read'] }],
    skills: [{ id: USKILL }, { id: 'house-skill' }]
  }
};

/** An agent of `owner` with something in every store. */
async function fullAgent(owner, { shares = [], content = {} } = {}) {
  const repo = getAgentRepository();
  const agent = await repo.create({ owner, content: { ...CONTENT, ...content } });
  await repo.update(agent.id, current => ({ ...current.content, goal: 'Summarise my week' }), {
    actor: owner
  });
  if (shares.length > 0) {
    await repo.setShares(agent.id, shares, {
      actor: owner,
      ownerPrincipal: {
        userId: owner.id,
        username: owner.id,
        name: owner.name,
        email: null,
        groups: owner.groups,
        authMode: 'local',
        provider: null,
        recorded: true
      }
    });
  }
  await repo.setConsent(agent.id, null, { build: current => consentRecord(current, owner) });
  await getAgentChatIndex().upsert(agent.id, `chat-of-${owner.id}`, {
    ownerId: owner.id,
    title: 'personal-title'
  });
  await getAgentChatTextIndex().put(agent.id, `chat-of-${owner.id}`, {
    ownerId: owner.id,
    title: 'personal-title',
    text: 'user: personal-text'
  });
  await getAgentMemoryStore().put(agent.id, 'personal-memory', { actor: owner });
  await getAgentLessonStore().put({
    id: 'lsn_0123456789abcdef',
    agentId: agent.id,
    kind: 'memory',
    text: 'personal-lesson',
    status: 'approved',
    decidedBy: { id: owner.id, name: owner.name },
    evidence: []
  });
  await getAgentHealth().note(agent.id, {
    type: 'ended',
    runId: 'run-failed',
    status: 'error',
    kind: 'chat',
    parentRunId: null,
    failureCode: 'TOOL_ERROR',
    at: new Date().toISOString()
  });
  return repo.get(agent.id);
}

/** Every stored document, with its namespace. */
async function everything() {
  const found = [];
  for (const ns of Object.values(RUNTIME_NAMESPACES)) {
    for await (const doc of walkDocuments(getStorage().documents, ns, { includeData: true })) {
      found.push({ ns, key: doc.key, text: JSON.stringify(doc) });
    }
  }
  return found;
}

const SHARES = [
  { type: 'user', id: GRACE.id, name: GRACE.name },
  { type: 'group', id: 'sales', name: 'Sales' }
];

before(async () => {
  const users = Object.fromEntries(
    PEOPLE.map(({ id, name, groups }) => [
      id,
      {
        id,
        username: id.replace('user-', ''),
        email: `${id}@example.com`,
        name,
        active: id !== OFF.id,
        authMethods: ['local'],
        internalGroups: groups.filter(group => group !== 'authenticated')
      }
    ])
  );
  delete users[LEAVER.id];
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
  configCache.setCacheEntry('config/platform.json', { defaultLanguage: 'en' });
  configCache.setCacheEntry('config/features.json', { agents: true, notifications: true });
  configCache.setCacheEntry('config/users.json', { users });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: { id: 'authenticated', permissions: { apps: [], agents: true } },
        builders: { id: 'builders', permissions: { agents: true, agentSharing: true } },
        users: { id: 'users', permissions: { agents: true } },
        sales: { id: 'sales', name: 'Sales', permissions: { apps: [] } },
        publishers: { id: 'publishers', permissions: { publishAgents: true, agents: true } },
        admins: { id: 'admins', permissions: { adminAccess: true } }
      }
    })
  );
});

after(async () => {
  await shutdownStorageBootstrap();
  await flushAuditLog();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(async () => {
  const repo = getAgentRepository();
  for await (const agent of repo._scanAgents()) await repo.delete(agent.id);
  for (const ns of Object.values(RUNTIME_NAMESPACES)) {
    if (ns.startsWith('agent-') && ns !== 'agent-directory') {
      await getStorage().documents.deletePrefix(ns, 'agt_');
    }
  }
});

describe('the account of the owner is deleted', () => {
  it('deletes a private agent and keeps a shared one, paused', async () => {
    const own = await fullAgent(LEAVER);
    const shared = await fullAgent(LEAVER, { shares: SHARES });
    const result = await deleteAccount(LEAVER);
    assert.equal(result.removed, 1);
    assert.equal(result.leftWithoutOwner, 1);
    assert.equal(await stored(own), null);

    const agent = await stored(shared);
    assert.equal(agent.ownerId, NO_OWNER_ID);
    assert.equal(pauseRefusal(agent).code, 'AGENT_PAUSED');
    assert.equal(agent.content.goal, 'Summarise my week');
    assert.equal(agent.content.instructions, CONTENT.instructions);
    assert.equal(agent.shares.length, 2);
  });

  it('leaves nothing personal of the owner in any store', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    await getAgentMemoryStore().put(agent.id, 'of grace', { actor: GRACE, memberId: GRACE.id });
    await getAgentChatIndex().upsert(agent.id, 'chat-of-grace', {
      ownerId: GRACE.id,
      title: 'Hers'
    });
    const marks = [LEAVER.id, LEAVER.name, 'prj-of-leaver', 'wf-of-leaver', USKILL, ...PERSONAL];
    const all = (await everything()).map(doc => doc.text).join('\n');
    for (const mark of marks) assert.ok(all.includes(mark), `${mark} is stored before`);

    await deleteAccount(LEAVER);
    for (const { ns, key, text } of await everything()) {
      for (const mark of marks) assert.ok(!text.includes(mark), `${ns}/${key} still has ${mark}`);
    }
    const left = await stored(agent);
    for (const field of ['ownerPrincipal', 'unattendedConsent', 'sharesUpdatedBy']) {
      assert.equal(left[field], undefined, field);
    }
    assert.deepEqual(left.content.tools, {
      webSearch: true,
      integrations: [{ id: 'crm', actions: ['read'] }],
      skills: [{ id: 'house-skill' }]
    });
    assert.equal(left.content.mode, 'free');
    assert.equal((await getAgentRepository().listVersions(agent.id)).length, 1);
    // What the people it is shared with have of it stays theirs.
    const memory = await getAgentMemoryStore().get(agent.id, { memberId: GRACE.id });
    assert.equal(memory.body, 'of grace');
    const entries = await getAgentChatIndex().list(agent.id);
    assert.deepEqual(
      entries.map(entry => entry.chatId),
      ['chat-of-grace']
    );
  });

  it('shows the people it is shared with why it is paused', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    await deleteAccount(LEAVER);
    const seen = await call('get', '/api/agents/:agentId', {
      user: GRACE,
      params: { agentId: agent.id }
    });
    assert.equal(seen.statusCode, 200);
    assert.equal(seen.body.paused.noOwner, true);
    const days = (Date.parse(seen.body.paused.deletesAt) - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days <= 30, String(days));
    assert.deepEqual(seen.body.owner, { id: null, name: '' });
  });

  it('tells the administrators, who see it first in their list', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    await deleteAccount(LEAVER);
    const { items } = await getNotificationStore().list(ADMIN.id);
    const notice = items.find(item => item.link === `/admin/agents/${agent.id}`);
    assert.equal(notice?.kind, 'agent.no_owner');

    const page = await call('get', '/:agentId/overview', { params: { agentId: agent.id } });
    assert.equal(page.body.owner.state, 'gone');
    assert.equal(page.body.canGetNewOwner, true);
    assert.equal(page.body.paused.noOwner, true);
    assert.equal(JSON.stringify(page.body).includes(LEAVER.name), false);
  });

  it('cannot be resumed without an owner', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    await deleteAccount(LEAVER);
    const res = await call('post', '/:agentId/_resume', { params: { agentId: agent.id } });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'AGENT_HAS_NO_OWNER');
  });

  it('forgets who paused the agents of others', async () => {
    const agent = await fullAgent(GRACE);
    await getAgentRepository().setPause(agent.id, { reason: 'Too costly' }, { actor: LEAVER });
    await deleteAccount(LEAVER);
    const { pause } = await stored(agent);
    assert.deepEqual(pause.pausedBy, { id: null, name: null });
    assert.equal(pause.reason, 'Too costly');
  });
});

describe('an administrator gives the agent to a new owner', () => {
  it('runs it as the new owner, with nothing of the old one', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    await getAgentMemoryStore().put(agent.id, 'of grace', { actor: GRACE, memberId: GRACE.id });
    await getAgentRepository().setPause(agent.id, { reason: 'Checked first' }, { actor: ADMIN });
    await deleteAccount(LEAVER);
    // By user name, as an administrator types it.
    assert.equal((await transferAsAdmin(agent, 'grace')).statusCode, 204);

    const given = await stored(agent);
    assert.equal(given.ownerId, GRACE.id);
    assert.equal(given.ownerLeft, undefined);
    assert.equal(given.unattendedConsent, undefined);
    assert.equal(given.ownerPrincipal.userId, GRACE.id);
    assert.deepEqual(
      given.shares.map(share => share.id),
      ['sales']
    );
    assert.equal(lookupAgentOwner(given).mayShare, true);
    assert.equal(given.pause.reason, 'Checked first', 'the pause of an administrator goes on');
    assert.equal((await getAgentMemoryStore().get(agent.id)).body, 'of grace');
    assert.deepEqual(
      (await getAgentRepository().listOwned(GRACE.id)).map(entry => entry.id),
      [agent.id]
    );
    assert.deepEqual(await getAgentRepository().listOwned(NO_OWNER_ID), []);
    const { items } = await getNotificationStore().list(GRACE.id);
    assert.ok(items.some(item => item.kind === 'agent.handed_over'));
  });

  it('refuses who cannot own it, and an agent somebody is responsible for', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    await deleteAccount(LEAVER);
    const code = async ownerId => {
      const res = await transferAsAdmin(agent, ownerId);
      return [res.statusCode, res.body.code];
    };
    assert.deepEqual(await code('nobody'), [400, 'VALIDATION_FAILED']);
    assert.deepEqual(await code(OFF.id), [409, 'AGENT_OWNER_NOT_ALLOWED']);
    assert.deepEqual(await code(READER.id), [409, 'AGENT_OWNER_NOT_ALLOWED']);
    assert.equal((await transferAsAdmin(agent, GRACE.id, GRACE)).statusCode, 403);

    const active = await fullAgent(GRACE, { shares: [SHARES[1]] });
    assert.equal((await transferAsAdmin(active, ADMIN.id)).body.code, 'AGENT_HAS_OWNER');
    const secret = await fullAgent(OFF);
    assert.equal((await transferAsAdmin(secret, GRACE.id)).body.code, 'AGENT_HAS_OWNER');
  });

  it('counts against the agents the new owner may have', async t => {
    const limited = structuredClone(configCache.getPlatform());
    limited.agents = { ...limited.agents, maxAgentsPerUser: 1 };
    t.mock.method(configCache, 'getPlatform', () => limited);
    const agent = await fullAgent(OFF, { shares: SHARES });
    const own = await fullAgent(GRACE);
    const refused = await transferAsAdmin(agent, GRACE.id);
    assert.deepEqual([refused.statusCode, refused.body.code], [409, 'AGENT_OWNER_AT_LIMIT']);
    assert.equal(refused.body.details.limit, 1);
    const kept = await stored(agent);
    assert.equal(kept.ownerId, OFF.id);
    assert.deepEqual(kept.content, agent.content, 'nothing was taken out');
    await getAgentRepository().delete(own.id);
    assert.equal((await transferAsAdmin(agent, GRACE.id)).statusCode, 204);
  });

  it('is offered only for a shared agent nobody active is responsible for', async () => {
    const offered = async (owner, options) => {
      const agent = await fullAgent(owner, options);
      const page = await call('get', '/:agentId/overview', { params: { agentId: agent.id } });
      return [page.body.owner.state, page.body.canGetNewOwner];
    };
    assert.deepEqual(await offered(GRACE, { shares: SHARES }), ['active', false]);
    assert.deepEqual(await offered(OFF, { shares: SHARES }), ['deactivated', true]);
    assert.deepEqual(await offered(OFF), ['deactivated', false]);
  });

  it('keeps the memory of a deactivated owner for them alone', async () => {
    const agent = await fullAgent(OFF, { shares: [SHARES[1]] });
    assert.equal((await transferAsAdmin(agent, GRACE.id)).statusCode, 204);
    const memories = getAgentMemoryStore();
    assert.equal((await memories.get(agent.id)).body, '');
    assert.equal((await memories.get(agent.id, { memberId: OFF.id })).body, 'personal-memory');
  });
});

describe('it becomes a provided agent', () => {
  it('reaches the groups it was shared with, for a publisher who knows it', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    assert.equal((await provide(agent)).statusCode, 404, 'not while somebody owns it');
    await deleteAccount(LEAVER);
    assert.equal((await provide(agent)).statusCode, 204);
    const given = await stored(agent);
    assert.equal(given.ownerId, PROVIDED_OWNER_ID);
    assert.equal(given.provided, true);
    assert.deepEqual(
      given.shares.map(share => share.id),
      ['sales']
    );
    const page = await call('get', '/api/admin/agents/:agentId', {
      user: PUBLISHER,
      params: { agentId: agent.id }
    });
    assert.equal(page.statusCode, 200);
    assert.equal(page.body.paused, null);
  });

  it('is refused for an agent somebody owns', async () => {
    const agent = await fullAgent(GRACE, { shares: [SHARES[1]] });
    assert.equal((await provide(agent, ADMIN)).body.code, 'AGENT_HAS_OWNER');
  });
});

describe('the owner hands the agent over', () => {
  it('changes the owner; the old one keeps their chats and memory', async () => {
    const agent = await fullAgent(GRACE);
    assert.equal((await handOver(agent, PUBLISHER.id, READER)).statusCode, 404);
    assert.equal((await handOver(agent, GRACE.id, GRACE)).statusCode, 400);
    assert.equal((await handOver(agent, ADMIN.id, GRACE)).statusCode, 204);
    const given = await stored(agent);
    assert.equal(given.ownerId, ADMIN.id);
    assert.equal(given.unattendedConsent, undefined);
    assert.equal(given.content.tools.projects, undefined);
    assert.ok(!JSON.stringify(given.createdBy).includes(GRACE.id));
    const memories = getAgentMemoryStore();
    assert.equal((await memories.get(agent.id)).body, '');
    assert.equal((await memories.get(agent.id, { memberId: GRACE.id })).body, 'personal-memory');
    assert.equal((await getAgentLessonStore().list(agent.id)).length, 0);

    // Deleting the old owner later still finds what they have with it.
    const result = await deleteAccount(GRACE);
    assert.equal(result.entriesRemoved, 1);
    assert.equal(result.memoriesRemoved, 1);
    for (const { ns, key, text } of await everything()) {
      if (!ns.startsWith('agent') && ns !== 'user-agents') continue;
      assert.ok(!text.includes(GRACE.id), `${ns}/${key} still names the old owner`);
    }
  });

  it('needs a person who may share, once the agent is shared', async () => {
    const agent = await fullAgent(GRACE, { shares: [SHARES[1]] });
    assert.equal((await handOver(agent, READER.id, GRACE)).body.code, 'AGENT_OWNER_NOT_ALLOWED');
    const own = await fullAgent(GRACE);
    assert.equal((await handOver(own, READER.id, GRACE)).statusCode, 204);
    assert.equal((await stored(own)).shares, undefined);
  });
});

describe('nobody takes it over', () => {
  it('deletes it after 30 days, and leaves the chats of others alone', async () => {
    const agent = await fullAgent(LEAVER, { shares: SHARES });
    const kept = await fullAgent(GRACE, { shares: [SHARES[1]] });
    await deleteAccount(LEAVER);
    const day = 86_400_000;
    assert.deepEqual(await sweepOwnerlessAgents({ now: Date.now() + 29 * day }), {
      ownerless: 1,
      deleted: 0,
      failed: 0
    });
    assert.deepEqual(await sweepOwnerlessAgents({ now: Date.now() + 30 * day + 1000 }), {
      ownerless: 1,
      deleted: 1,
      failed: 0
    });
    assert.equal(await stored(agent), null);
    assert.ok(await stored(kept));
  });
});

describe('what stays of the content', () => {
  it('changes nothing the old owner did not bring along', () => {
    const content = { name: 'A', goal: 'g', mode: 'planned', tools: { webSearch: true } };
    assert.deepEqual(contentWithoutOwner(content), content);
  });
});

describe('metrics', () => {
  it('lists the label of the changes of owners', async () => {
    const { METRIC_LABEL_KEYS } = await import('../telemetry/metrics.js');
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_owner.change'));
  });
});
