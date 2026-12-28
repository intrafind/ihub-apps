// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The agents API (`server/routes/agents.js`) driven through the real route
 * chains over a filesystem store: create with only a name and a goal, every
 * change a version, restore, delete, the per-user limit, who may call it at
 * all, and that nobody reaches another person's agent.
 *
 * Run: node --test server/tests/agents-api.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-api-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { default: registerAgentRoutes } = await import('../routes/agents.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { agentLabelsFor } = await import('../services/agents/agentResolution.js');
const { USER_CLEANUP_STEPS } = await import('../services/userDeletion.js');
const { isAgentId } = await import('../../shared/agentDefinition.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated'] };
const VISITOR = { id: 'user-vis', name: 'Visitor', groups: ['visitors'] };
const ANONYMOUS = { id: 'anonymous', name: 'Anonymous', groups: ['anonymous'] };
const OAUTH_CLIENT = { id: 'client-x', name: 'Client', groups: [], isOAuthClient: true };
const THIRD_PARTY = { ...GRACE, authMode: 'oauth_authorization_code' };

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
  restore: handlersFor('post', '/api/agents/:agentId/versions/:version/_restore')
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
          inherits: ['anonymous'],
          permissions: { apps: ['*'], models: ['house-model'], agents: true }
        },
        visitors: { id: 'visitors', name: 'Visitors', permissions: { apps: ['*'] } },
        anonymous: {
          id: 'anonymous',
          name: 'Anonymous',
          permissions: { apps: [], agents: true }
        }
      }
    })
  );
}

async function create(user, body = { name: 'Weekly report', goal: 'Summarise my week' }) {
  const res = await drive(route.create, { user, body });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res;
}

before(async () => {
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  platform = { defaultLanguage: 'en', aiAcknowledgement: { enabled: false } };
  configCache.setCacheEntry('config/platform.json', platform);
  configCache.setCacheEntry('config/models.json', [
    { id: 'house-model', enabled: true, modelType: 'chat' },
    { id: 'other-model', enabled: true, modelType: 'chat' }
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

describe('agents API: who may call it', () => {
  it('is refused while the feature is off', async () => {
    configCache.setCacheEntry('config/features.json', { agents: false });
    const res = await drive(route.list, { user: ADA });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'FEATURE_DISABLED');
  });

  it('refuses callers without the permission, anonymous callers and machine clients', async () => {
    const mine = (await create(ADA)).body;
    for (const user of [VISITOR, ANONYMOUS, OAUTH_CLIENT, THIRD_PARTY]) {
      for (const [name, handlers] of Object.entries(route)) {
        const res = await drive(handlers, {
          user,
          params: { agentId: mine.id, version: '1' },
          body: { name: 'x', goal: 'y' }
        });
        assert.equal(res.statusCode, 403, `${name} for ${user.id}`);
        assert.equal(res.body.code, 'AGENTS_NOT_ALLOWED');
      }
    }
  });
});

describe('agents from the marketplace', () => {
  const handlers = handlersFor('get', '/api/agents/templates');

  it('answers the installed ones, and none to a person without the permission', async () => {
    const template = {
      id: 'mail-assistant',
      name: { en: 'Mail assistant' },
      description: { en: 'Sorts mail' },
      goal: { en: 'Keep my inbox sorted' },
      instructions: { en: 'Read, then sort.' }
    };
    configCache.setCacheEntry('config/agent-templates.json', [template]);
    const res = await drive(handlers, { user: ADA });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.nextCursor, null);
    assert.equal(res.body.items[0].goal, 'Keep my inbox sorted');
    assert.equal((await drive(handlers, { user: VISITOR })).body.code, 'AGENTS_NOT_ALLOWED');
  });
});

describe('agentLabelsFor: the agents of a chat list', () => {
  it('names an agent for who may see it, and for nobody else', async () => {
    const agent = (
      await create(ADA, {
        name: 'Weekly report',
        goal: 'My week',
        icon: 'calendar',
        color: '#123456'
      })
    ).body;
    const chats = [{ appId: agent.id }, { appId: agent.id }, { appId: 'chat' }, { appId: null }];
    const withGroups = user => ({ ...user, permissions: { agents: true } });
    assert.deepEqual(
      [...(await agentLabelsFor(chats, withGroups(ADA)))],
      [[agent.id, { name: 'Weekly report', icon: 'calendar', color: '#123456' }]]
    );
    assert.equal((await agentLabelsFor(chats, withGroups(GRACE))).size, 0);
    assert.equal(
      (await agentLabelsFor([{ appId: `agt_${'0'.repeat(32)}` }], withGroups(ADA))).size,
      0
    );
    configCache.setCacheEntry('config/features.json', { agents: false });
    assert.equal((await agentLabelsFor(chats, withGroups(ADA))).size, 0);
  });
});

describe('agents API: an agent and its versions', () => {
  it('creates an agent with only a name and a goal', async () => {
    const res = await create(ADA);
    const agent = res.body;
    assert.ok(isAgentId(agent.id));
    assert.equal(res.headers.location, `/api/agents/${agent.id}`);
    assert.equal(agent.name, 'Weekly report');
    assert.equal(agent.goal, 'Summarise my week');
    assert.equal(agent.mode, 'free');
    assert.equal(agent.delegation, 'normal');
    assert.equal(agent.model, null);
    assert.equal(agent.runsAs, 'owner');
    assert.equal(agent.version, 1);
  });

  it('refuses an agent without a goal and an unknown key', async () => {
    assert.equal(
      (await drive(route.create, { user: ADA, body: { name: 'No goal' } })).statusCode,
      400
    );
    const extra = await drive(route.create, {
      user: ADA,
      body: { name: 'A', goal: 'B', system: 'sneaky' }
    });
    assert.equal(extra.statusCode, 400);
  });

  it('refuses a fixed procedure without a workflow, or with one the owner may not run', async () => {
    const free = await create(ADA);
    assert.equal(free.body.procedure, null);
    const bare = await drive(route.create, {
      user: ADA,
      body: { name: 'A', goal: 'B', mode: 'fixed' }
    });
    assert.equal(bare.statusCode, 400);
    const unknown = await drive(route.create, {
      user: ADA,
      body: {
        name: 'A',
        goal: 'B',
        mode: 'fixed',
        procedure: { workflowId: 'uwf_0123456789abcdef01234567', revision: 1 }
      }
    });
    assert.equal(unknown.statusCode, 400, JSON.stringify(unknown.body));
    assert.equal(unknown.body.code, 'VALIDATION_FAILED');
    assert.equal(unknown.body.errors[0].pointer, '/procedure');
    const changed = await drive(route.update, {
      user: ADA,
      params: { agentId: free.body.id },
      body: {
        mode: 'fixed',
        procedure: { workflowId: 'uwf_0123456789abcdef01234567', revision: 1 }
      }
    });
    assert.equal(changed.statusCode, 400);
  });

  it('offers planned mode only while its flag is on, and keeps the plan approval only there', async () => {
    const body = { name: 'A', goal: 'B', mode: 'planned' };
    const refused = await drive(route.create, { user: ADA, body });
    assert.equal(refused.statusCode, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.errors[0].pointer, '/mode');

    configCache.setCacheEntry('config/features.json', { agents: true, agentPlannedMode: true });
    const planned = await drive(route.create, { user: ADA, body });
    assert.equal(planned.statusCode, 201, JSON.stringify(planned.body));
    assert.equal(planned.body.mode, 'planned');
    assert.deepEqual(planned.body.planApproval, { required: false, coversLaterChanges: true });

    const approved = await drive(route.update, {
      user: ADA,
      params: { agentId: planned.body.id },
      body: { planApproval: { required: true, coversLaterChanges: false } }
    });
    assert.equal(approved.statusCode, 200, JSON.stringify(approved.body));
    assert.deepEqual(approved.body.planApproval, { required: true, coversLaterChanges: false });

    // An agent that is already planned stays editable after the flag is turned off.
    configCache.setCacheEntry('config/features.json', { agents: true });
    const renamed = await drive(route.update, {
      user: ADA,
      params: { agentId: planned.body.id },
      body: { name: 'Renamed', mode: 'planned' }
    });
    assert.equal(renamed.statusCode, 200, JSON.stringify(renamed.body));

    const free = await drive(route.update, {
      user: ADA,
      params: { agentId: planned.body.id },
      body: { mode: 'free' }
    });
    assert.equal(free.statusCode, 200, JSON.stringify(free.body));
    assert.equal(free.body.planApproval, null);
  });

  it('refuses a model the owner may not use', async () => {
    const res = await drive(route.create, {
      user: ADA,
      body: { name: 'A', goal: 'B', model: 'other-model' }
    });
    assert.equal(res.statusCode, 400);
    const ok = await create(ADA, { name: 'A', goal: 'B', model: 'house-model' });
    assert.equal(ok.body.model, 'house-model');
  });

  it('makes every change a version, and a restore a new one', async () => {
    const agent = (await create(ADA)).body;
    const changed = await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { goal: 'Summarise my month', expectedVersion: 1 }
    });
    assert.equal(changed.statusCode, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.version, 2);
    assert.equal(changed.body.name, 'Weekly report');

    const same = await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { goal: 'Summarise my month' }
    });
    assert.equal(same.body.version, 2, 'a change that changes nothing keeps the version');

    const stale = await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { goal: 'Late', expectedVersion: 1 }
    });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.code, 'VERSION_CONFLICT');

    const versions = await drive(route.versions, { user: ADA, params: { agentId: agent.id } });
    assert.deepEqual(
      versions.body.items.map(item => item.version),
      [2, 1]
    );
    assert.equal(versions.body.nextCursor, null);

    const blindRestore = await drive(route.restore, {
      user: ADA,
      params: { agentId: agent.id, version: '1' },
      body: {}
    });
    assert.equal(
      blindRestore.statusCode,
      400,
      'a restore must name the version it was chosen against'
    );

    const staleRestore = await drive(route.restore, {
      user: ADA,
      params: { agentId: agent.id, version: '1' },
      body: { expectedVersion: 1 }
    });
    assert.equal(staleRestore.statusCode, 409, 'a restore chosen against an old version');
    assert.equal(staleRestore.body.code, 'VERSION_CONFLICT');

    const restored = await drive(route.restore, {
      user: ADA,
      params: { agentId: agent.id, version: '1' },
      body: { expectedVersion: 2 }
    });
    assert.equal(restored.statusCode, 200);
    assert.equal(restored.body.version, 3);
    assert.equal(restored.body.goal, 'Summarise my week');
    const after = await drive(route.versions, { user: ADA, params: { agentId: agent.id } });
    assert.equal(after.body.items[0].restoredFrom, 1);
  });

  it('answers the counts for the delete dialog, and deletes with the versions', async () => {
    const agent = (await create(ADA)).body;
    const one = await drive(route.get, { user: ADA, params: { agentId: agent.id } });
    assert.deepEqual(one.body.counts, { chats: 0, scheduledRuns: 0, memory: 0, tasks: 0 });
    const removed = await drive(route.remove, { user: ADA, params: { agentId: agent.id } });
    assert.equal(removed.statusCode, 204);
    assert.equal(await getAgentRepository().get(agent.id), null);
    assert.deepEqual(await getAgentRepository().listVersions(agent.id), []);
    const gone = await drive(route.get, { user: ADA, params: { agentId: agent.id } });
    assert.equal(gone.statusCode, 404);
  });
});

describe("agents API: one person never reaches another one's agent", () => {
  it('answers 404 to every route of another person', async () => {
    const adas = (await create(ADA)).body;
    for (const [name, handlers] of Object.entries(route)) {
      if (name === 'list' || name === 'create') continue;
      const res = await drive(handlers, {
        user: GRACE,
        params: { agentId: adas.id, version: '1' },
        body: { goal: 'Taken over' }
      });
      assert.equal(res.statusCode, 404, name);
      assert.equal(res.body.code, 'AGENT_NOT_FOUND');
    }
    const list = await drive(route.list, { user: GRACE });
    assert.ok(!list.body.items.some(item => item.id === adas.id));
    assert.equal((await getAgentRepository().get(adas.id)).content.goal, 'Summarise my week');
  });
});

describe('agents API: the limit per person', () => {
  it('refuses the agent past platform.agents.maxAgentsPerUser', async () => {
    configCache.setCacheEntry('config/platform.json', {
      ...platform,
      agents: { maxAgentsPerUser: 1 }
    });
    const someone = { id: 'user-lim', name: 'Lim', groups: ['authenticated'] };
    await create(someone);
    const res = await drive(route.create, { user: someone, body: { name: 'A', goal: 'B' } });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'AGENT_LIMIT_REACHED');
    assert.equal(res.body.details.limit, 1);
  });
});

describe('agents API: user deletion', () => {
  it('removes the agents of a deleted user with their versions', async () => {
    const someone = { id: 'user-gone', name: 'Gone', groups: ['authenticated'] };
    const agent = (await create(someone)).body;
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'agents');
    assert.ok(step);
    assert.deepEqual(await step.run(someone.id), {
      removed: 1,
      leftWithoutOwner: 0,
      sharesDropped: 0,
      memoriesRemoved: 0,
      proposalsRemoved: 0,
      entriesRemoved: 0,
      settingsRemoved: 0,
      chatAccessRemoved: 0,
      actorsForgotten: 0,
      lessonDecidersForgotten: 0
    });
    assert.equal(await getAgentRepository().get(agent.id), null);
    assert.deepEqual(await getAgentRepository().listVersions(agent.id), []);
  });
});
