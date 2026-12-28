// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every agent for administrators (`services/agents/agentOverview.js`,
 * `agentDirectory.js`, `agentReach.js`): who is responsible, what each can
 * reach, and never what a personal agent is told or knows.
 *
 * Run: node --test server/tests/agent-overview.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agent-overview-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { getStorage, bootstrapStorage, shutdownStorageBootstrap } =
  await import('../storage/bootstrap.js');
const { resolveGroupInheritance, enhanceUserWithPermissions } =
  await import('../utils/authorization.js');
const { default: registerDefinitions } = await import('../routes/admin/agentDefinitions.js');
const { default: registerChanges } = await import('../routes/admin/agentChanges.js');
const { default: registerOverview } = await import('../routes/admin/agentOverview.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { AgentRepository, PROVIDED_OWNER, getAgentRepository } =
  await import('../services/agents/AgentRepository.js');
const { AGENT_DIRECTORY_NAMESPACE } = await import('../services/agents/agentDirectory.js');
const { adminAgentView, listAgentsForAdmin } = await import('../services/agents/agentOverview.js');
const { ownerStateOf } = await import('../services/agents/ownerState.js');
const { createReachResolver } = await import('../services/agents/agentReach.js');
const { consentRecord, hasValidConsent } = await import('../services/agents/consent.js');
const { AGENT_CONTENT_KEYS } = await import('../validators/agentDefinitionSchema.js');

const MARKER = 'overview-marker-4402';
const ADMIN = { id: 'user-admin', name: 'Root', groups: ['authenticated', 'admins'] };
const PUBLISHER = { id: 'user-pub', name: 'Pat', groups: ['authenticated', 'publishers'] };
const ADA = { id: 'user-ada', name: 'Ada Lovelace' };
const GONE = { id: 'user-gone', name: 'Greta Gone' };
const OFF = { id: 'user-off', name: 'Olaf Off' };

const routes = [];
const record =
  method =>
  (routePath, ...handlers) =>
    routes.push({ method, routePath, handlers });
const app = Object.fromEntries(
  ['get', 'post', 'put', 'patch', 'delete', 'use'].map(method => [method, record(method)])
);
for (const register of [registerDefinitions, registerChanges, registerOverview]) register(app);

async function call(method, routePath, { user = ADMIN, params = {}, query = {}, body = {} } = {}) {
  const { handlers } = routes.find(
    entry => entry.method === method && entry.routePath.endsWith(routePath)
  );
  const req = {
    params,
    query,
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

const LIST = '/api/admin/agents';
const list = (query = {}, user) => call('get', LIST, { query: { scope: 'all', ...query }, user });
const names = res => res.body.items.map(item => item.name);

/** Installations as `InstalledIntegrationService.resolve` answers them. */
const declared = (id, sideEffects, extra = {}) => ({
  instance: { id, enabled: true, actions: { overrides: {} }, ...extra.instance },
  definition: {
    id,
    protocol: { type: 'openapi' },
    actions: Object.entries(sideEffects).map(([name, sideEffect]) => ({ name, sideEffect }))
  },
  label: extra.label || id
});
const INSTALLED = {
  crm: declared('crm', { read: 'read', update: 'write', drop: 'destructive' }, { label: 'CRM' }),
  wiki: declared('wiki', { find: 'read' }, { label: 'Wiki' })
};

const newAgent = (owner, name, tools = {}, content = {}) =>
  getAgentRepository().create({
    owner,
    content: { name, goal: 'g', tools, mode: 'free', ...content },
    ...(owner === PROVIDED_OWNER ? { provided: { userSettableFields: [] } } : {})
  });

before(async () => {
  fsSync.mkdirSync(path.join(baseDir, 'contents', 'config'), { recursive: true });
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  configCache.setCacheEntry('config/platform.json', {});
  configCache.setCacheEntry('config/features.json', { agents: true });
  configCache.setCacheEntry('config/users.json', {
    users: {
      [ADA.id]: { id: ADA.id, username: 'ada', name: ADA.name, active: true },
      [OFF.id]: { id: OFF.id, username: 'olaf', name: OFF.name, active: false }
    }
  });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: { id: 'authenticated', permissions: { apps: [], agents: true } },
        publishers: { id: 'publishers', permissions: { publishAgents: true } },
        admins: { id: 'admins', permissions: { adminAccess: true } }
      }
    })
  );
});

after(async () => {
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(async () => {
  const repo = getAgentRepository();
  for await (const agent of repo._scanAgents()) await repo.delete(agent.id);
});

describe('who sees every agent', () => {
  it('lists all kinds to an administrator, and refuses a publisher', async () => {
    await newAgent(ADA, 'Private one');
    const shared = await newAgent(ADA, 'Shared one');
    await getAgentRepository().setShares(
      shared.id,
      [{ type: 'group', id: 'sales', name: 'Sales', addedAt: '2026-12-01T00:00:00.000Z' }],
      { actor: ADA }
    );
    await newAgent(PROVIDED_OWNER, 'Provided one');

    const all = await list();
    assert.equal(all.statusCode, 200);
    assert.deepEqual(names(all).sort(), ['Private one', 'Provided one', 'Shared one']);
    const kinds = Object.fromEntries(all.body.items.map(item => [item.name, item.kind]));
    assert.deepEqual(kinds, {
      'Private one': 'private',
      'Shared one': 'shared',
      'Provided one': 'provided'
    });
    assert.deepEqual(names(await list({ scope: 'shared' })), ['Shared one']);
    assert.deepEqual(names(await list({ scope: 'private' })), ['Private one']);
    assert.deepEqual(names(await list({ scope: 'provided', view: 'overview' })), ['Provided one']);
    assert.equal(all.body.counts.total, 3);
    assert.equal(all.body.counts.shared, 1);

    const provided = all.body.items.find(item => item.kind === 'provided');
    assert.equal(provided.owner, null);

    assert.equal((await list({}, PUBLISHER)).statusCode, 403);
    assert.equal((await list({ scope: 'provided', view: 'overview' }, PUBLISHER)).statusCode, 403);
    const own = await call('get', LIST, { user: PUBLISHER });
    assert.equal(own.statusCode, 200);
    assert.deepEqual(names(own), ['Provided one']);
    assert.equal(own.body.counts, undefined, 'the answer without a scope is what it was');
  });

  it('refuses a scope, filter or cursor it does not know', async () => {
    for (const query of [{ scope: 'mine' }, { filter: 'x' }, { view: 'x' }, { cursor: 'x' }]) {
      assert.equal((await list(query)).statusCode, 400, JSON.stringify(query));
    }
  });

  it('never answers what a private agent is told or knows', async () => {
    const repo = getAgentRepository();
    const mark = key => `${MARKER}-${key}`;
    const agent = await newAgent(
      ADA,
      'Visible name',
      {
        integrations: [{ id: 'crm', actions: ['read'] }],
        projects: [{ id: mark('project'), name: mark('project') }],
        skills: [mark('skill')],
        somethingNew: mark('tools')
      },
      Object.fromEntries(
        AGENT_CONTENT_KEYS.filter(
          key => !['name', 'model', 'tools', 'delegation'].includes(key)
        ).map(key => [key, mark(key)])
      )
    );
    await repo.update(agent.id, stored => ({ ...stored.content, addedLater: mark('later') }), {
      actor: ADA
    });
    const stored = JSON.stringify(await repo.get(agent.id));
    for (const key of ['goal', 'instructions', 'description', 'project', 'procedure']) {
      assert.ok(stored.includes(mark(key)), `the stored agent holds ${key}`);
    }

    const params = { agentId: agent.id };
    const answers = [await list(), await list({ q: 'visible' })];
    for (const { method, routePath } of routes) {
      if (method === 'get') answers.push(await call('get', routePath, { params }));
    }
    assert.ok(answers.length > 8);
    for (const answer of answers) {
      assert.ok(!JSON.stringify(answer.body).includes(MARKER));
      assert.ok(!JSON.stringify(answer.headers).includes(MARKER));
    }
    const directory = JSON.stringify(await repo.directory.list());
    assert.ok(!directory.includes(MARKER), 'nor does the directory hold it');

    const page = await call('get', '/:agentId/overview', { params });
    assert.equal(page.body.name, 'Visible name');
    assert.equal(page.body.reach.projects, 1);
    assert.equal(page.body.versions.length, 2);
    const user = await call('get', '/:agentId/overview', { params, user: PUBLISHER });
    assert.equal(user.statusCode, 403);
  });

  it('shows a field only when the view names it', () => {
    const view = adminAgentView(
      { id: 'a', content: { tools: {} }, secret: MARKER, version: 1 },
      {
        entry: { ownerId: null, name: 'n', kind: 'provided', secret: MARKER },
        ownerState: null,
        reach: { effect: 'none', outside: false, systems: [] },
        language: 'en'
      }
    );
    assert.ok(!JSON.stringify(view).includes(MARKER));
  });
});

describe('the reach of an agent', () => {
  const reachOf = createReachResolver({ resolve: async id => INSTALLED[id] || null });

  it('is as strong as its strongest action', async () => {
    const reach = async (integrations, webSearch = false) => reachOf({ integrations, webSearch });
    assert.equal((await reach([])).effect, 'none');
    assert.equal((await reach([{ id: 'wiki', actions: ['find'] }])).effect, 'read');
    const both = await reach([
      { id: 'wiki', actions: ['find'] },
      { id: 'crm', actions: ['read', 'drop'] }
    ]);
    assert.equal(both.effect, 'destructive');
    assert.deepEqual(
      both.systems.map(system => [system.name, system.effect, system.available]),
      [
        ['Wiki', 'read', true],
        ['CRM', 'destructive', true]
      ]
    );
    assert.equal((await reach([], true)).outside, true, 'web search reads content from outside');
  });

  it('takes an action nobody declared for one that can change something', async () => {
    const { effect } = await reachOf({ integrations: [{ id: 'crm', actions: ['new'] }] });
    assert.equal(effect, 'unknown');
  });

  it('says that an integration is gone', async () => {
    const { systems, effect } = await reachOf({ integrations: [{ id: 'old', actions: ['x'] }] });
    assert.deepEqual([systems[0].available, effect], [false, 'none']);
  });
});

describe('order, search and filters', () => {
  const options = extra => ({
    reachOf: createReachResolver({ resolve: async id => INSTALLED[id] || null }),
    ...extra
  });

  it('puts agents without an owner first, then those that can change something', async () => {
    const snapshot = { recorded: true };
    const repo = getAgentRepository();
    await newAgent(ADA, 'Alpha', { integrations: [{ id: 'wiki', actions: ['find'] }] });
    const writer = await newAgent(ADA, 'Beta', {
      integrations: [{ id: 'crm', actions: ['update'] }]
    });
    await newAgent(OFF, 'Zeta');
    const lost = await newAgent(GONE, 'Yota');
    await repo.setShares(
      lost.id,
      [{ type: 'group', id: 'sales', name: 'Sales', addedAt: '2026-12-01T00:00:00.000Z' }],
      { actor: GONE, ownerPrincipal: snapshot }
    );
    await repo.setConsent(writer.id, null, { build: stored => consentRecord(stored, ADA) });
    await repo.setPause(writer.id, { reason: 'Wrong ticket' }, { actor: ADMIN });

    const all = await listAgentsForAdmin(options());
    assert.deepEqual(
      all.items.map(item => Object.keys(item.owner).sort()),
      all.items.map(() => ['id', 'state']),
      'an administrator gets the user id of the owner, not the name'
    );
    assert.deepEqual(
      all.items.map(item => [item.name, item.owner.state]),
      [
        ['Yota', 'gone'],
        ['Zeta', 'deactivated'],
        ['Beta', 'active'],
        ['Alpha', 'active']
      ]
    );
    assert.deepEqual(all.counts, {
      matching: 4,
      total: 4,
      provided: 0,
      shared: 1,
      private: 3,
      canChange: 1,
      withoutAsking: 1,
      withoutAskingOutside: 0,
      paused: 1,
      noOwner: 2
    });
    const only = async filter =>
      (await listAgentsForAdmin(options({ filter }))).items.map(item => item.name);
    assert.deepEqual(await only('canChange'), ['Beta']);
    assert.deepEqual(await only('withoutAsking'), ['Beta']);
    assert.deepEqual(await only('paused'), ['Beta']);
    assert.deepEqual(await only('noOwner'), ['Yota', 'Zeta']);
    const beta = (await listAgentsForAdmin(options({ q: 'beta' }))).items[0];
    assert.equal(beta.paused.reason, 'Wrong ticket');
    const greta = await listAgentsForAdmin(options({ q: 'user-gone' }));
    assert.deepEqual(
      greta.items.map(item => item.name),
      ['Yota'],
      'the search finds the owner by user id'
    );
  });

  it('walks every agent once with the cursor', async () => {
    for (let index = 0; index < 7; index += 1) await newAgent(ADA, `Agent ${index % 3}`);
    const seen = [];
    let cursor;
    do {
      const page = await list({ limit: '3', ...(cursor ? { cursor } : {}) });
      assert.equal(page.statusCode, 200);
      seen.push(...page.body.items.map(item => item.id));
      cursor = page.body.nextCursor;
    } while (cursor);
    assert.equal(seen.length, 7);
    assert.equal(new Set(seen).size, 7);
  });

  it('takes a lookup error or an unrecorded owner for somebody who is there', () => {
    const entry = { ownerId: 'x', ownerRecorded: true };
    assert.equal(
      ownerStateOf(entry, () => ({ found: false, error: new Error('busy') })),
      'active'
    );
    assert.equal(
      ownerStateOf({ ...entry, ownerRecorded: false }, () => ({ found: false })),
      'active'
    );
  });
});

describe('the directory', () => {
  it('follows each change of an agent, and forgets a deleted one', async () => {
    const repo = getAgentRepository();
    const agent = await newAgent(ADA, 'Before');
    assert.deepEqual(names(await list()), ['Before']);
    await repo.update(agent.id, stored => ({ ...stored.content, name: 'After' }), { actor: ADA });
    assert.deepEqual(names(await list({ q: 'after' })), ['After']);
    await repo.delete(agent.id);
    assert.deepEqual(await repo.directory.list(), []);
  });

  it('is built from the stored agents of an installation that has none yet', async () => {
    const agent = await newAgent(ADA, 'From before');
    const { documents } = getStorage();
    for (const key of [
      'state',
      ...Array.from({ length: 64 }, (_, i) => `s${String(i).padStart(2, '0')}`)
    ]) {
      await documents.delete(AGENT_DIRECTORY_NAMESPACE, key).catch(() => {});
    }
    assert.deepEqual(
      (await list()).body.items.map(item => item.id),
      [agent.id]
    );
  });

  it('is built again after an entry could not be written, and the agent is saved', async () => {
    const storage = getStorage();
    let broken = true;
    const documents = new Proxy(storage.documents, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== 'function') return value;
        return (...args) => {
          if (broken && key === 'put' && args[0] === AGENT_DIRECTORY_NAMESPACE) {
            throw new Error('disk full');
          }
          return value.apply(target, args);
        };
      }
    });
    const repo = new AgentRepository({ documents, locks: storage.locks });
    const agent = await repo.create({ owner: ADA, content: { name: 'Unlisted', tools: {} } });
    assert.ok(await repo.get(agent.id));
    broken = false;
    assert.deepEqual(
      (await repo.directory.list()).map(entry => entry.name),
      ['Unlisted']
    );
  });

  it('answers the first page for 20,000 agents in under a second', async () => {
    const people = Array.from({ length: 1000 }, (_, index) => ({
      id: `p${index}`,
      username: `p${index}`,
      name: `Person ${index}`,
      active: true
    }));
    const usersBefore = configCache.get('config/users.json').data;
    configCache.setCacheEntry('config/users.json', {
      users: Object.fromEntries(people.map(person => [person.id, person]))
    });
    const entries = Array.from({ length: 20000 }, (_, index) => ({
      id: `agt_${index.toString(16).padStart(32, '0')}`,
      kind: 'private',
      name: `Agent ${index}`,
      ownerId: `p${index % 1000}`,
      ownerName: `Person ${index % 1000}`,
      ownerRecorded: true,
      integrations: [{ id: index % 2 ? 'crm' : 'wiki', actions: [index % 2 ? 'update' : 'find'] }],
      webSearch: index % 3 === 0,
      withoutAsking: false,
      paused: false
    }));
    const byShard = new Map();
    const { documents } = getStorage();
    entries.forEach((entry, index) => {
      const shard = `s${String(index % 64).padStart(2, '0')}`;
      byShard.set(shard, { ...byShard.get(shard), [entry.id]: entry });
      return entry;
    });
    const repo = getAgentRepository();
    await repo.directory.list();
    for (const [shard, held] of byShard) {
      await documents.put(AGENT_DIRECTORY_NAMESPACE, shard, { entries: held });
    }
    const read = [];
    const repository = {
      directory: repo.directory,
      get: async id => {
        read.push(id);
        const entry = entries[Number.parseInt(id.slice(4), 16)];
        return {
          id,
          ownerId: entry.ownerId,
          ownerName: entry.ownerName,
          version: 1,
          content: { name: entry.name, tools: {} }
        };
      }
    };
    const started = performance.now();
    const page = await listAgentsForAdmin({
      repository,
      reachOf: createReachResolver({ resolve: async id => INSTALLED[id] })
    });
    const took = performance.now() - started;
    configCache.setCacheEntry('config/users.json', usersBefore);
    for (const shard of byShard.keys()) await documents.delete(AGENT_DIRECTORY_NAMESPACE, shard);
    assert.equal(page.items.length, 50);
    assert.equal(page.counts.total, 20000);
    assert.equal(read.length, 50, 'only the agents of the page are read');
    assert.ok(took < 1000, `took ${Math.round(took)} ms`);
  });
});

describe('POST /api/admin/agents/{agentId}/_withdraw-consent', () => {
  it('makes a personal agent ask again', async () => {
    const repo = getAgentRepository();
    const agent = await newAgent(ADA, 'Bold');
    await repo.setConsent(agent.id, null, { build: stored => consentRecord(stored, ADA) });
    const params = { agentId: agent.id };
    const before = await call('get', '/:agentId/overview', { params });
    assert.equal(before.body.consent.givenBy, 'user-ada', 'by user id, not by name');
    assert.equal(before.body.reach.withoutAsking, true);

    const refused = await call('post', '/_withdraw-consent', { params, user: PUBLISHER });
    assert.equal(refused.statusCode, 403);
    assert.equal((await call('post', '/_withdraw-consent', { params })).statusCode, 204);
    assert.equal(hasValidConsent(await repo.get(agent.id)), false);
    assert.equal((await list({ filter: 'withoutAsking' })).body.items.length, 0);
    assert.equal((await call('post', '/_withdraw-consent', { params })).statusCode, 204);

    const missing = { agentId: `agt_${'0'.repeat(32)}` };
    assert.equal((await call('post', '/_withdraw-consent', { params: missing })).statusCode, 404);
  });
});
