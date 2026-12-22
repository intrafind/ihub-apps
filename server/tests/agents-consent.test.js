// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The consent to run without approval (`services/agents/consent.js`): only the
 * owner of a personal agent, or an admin for a provided one, gives and
 * withdraws it; both are audited; the general save cannot set it; it covers
 * the agent as it was (a tool or connected system added: no longer current;
 * new instructions: still current); and the taint gate reads it at the call,
 * so a consent withdrawn mid-run holds the next call.
 *
 * Run: node --test server/tests/agents-consent.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-consent-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { default: registerAgentRoutes } = await import('../routes/agents.js');
const { default: registerAdminAgentRoutes } = await import('../routes/admin/agentDefinitions.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { agentHasConsent, consentScopeHash, hasValidConsent, runAgentOf } =
  await import('../services/agents/consent.js');
const { wokenRunContext } = await import('../services/run/principalResolver.js');
const { taintGate, _resetParkedApprovals } = await import('../services/run/seams/taintGate.js');
const { createRunContext, markRunTainted, withToolGrant } =
  await import('../services/run/RunContext.js');

const OWNER = { id: 'user-owner', name: 'Olga Owner', groups: ['authenticated'] };
const MEMBER = { id: 'user-member', name: 'Max Member', groups: ['authenticated'] };
const ADMIN = { id: 'user-admin', name: 'Ada Admin', groups: ['authenticated', 'admins'] };
const PUBLISHER = {
  id: 'user-pub',
  name: 'Pat Publisher',
  groups: ['authenticated', 'publishers']
};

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

const route = {
  create: handlersFor(userRoutes, 'post', '/api/agents'),
  get: handlersFor(userRoutes, 'get', '/api/agents/:agentId'),
  update: handlersFor(userRoutes, 'patch', '/api/agents/:agentId'),
  shares: handlersFor(userRoutes, 'put', '/api/agents/:agentId/shares'),
  give: handlersFor(userRoutes, 'put', '/api/agents/:agentId/unattended-consent'),
  withdraw: handlersFor(userRoutes, 'delete', '/api/agents/:agentId/unattended-consent')
};
const admin = {
  create: handlersFor(adminRoutes, 'post', '/api/admin/agents'),
  get: handlersFor(adminRoutes, 'get', '/api/admin/agents/:agentId')
};

before(async () => {
  const users = {};
  for (const user of [OWNER, MEMBER, ADMIN, PUBLISHER]) {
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
  configCache.setCacheEntry('config/platform.json', {
    defaultLanguage: 'en',
    aiAcknowledgement: { enabled: false }
  });
  const model = { enabled: true, modelType: 'chat', contextWindow: 8000, maxOutputTokens: 2000 };
  configCache.setCacheEntry('config/models.json', [{ id: 'house-model', default: true, ...model }]);
});

after(async () => {
  await shutdownStorageBootstrap();
  await flushAuditLog();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  _resetParkedApprovals();
  configCache.setCacheEntry('config/features.json', { agents: true });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: [], models: ['house-model'], agents: true, agentSharing: true }
        },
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
});

async function personalAgent() {
  const res = await drive(route.create, {
    user: OWNER,
    body: { name: 'Mail digest', goal: 'Sum up the inbox every morning' }
  });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res.body;
}

describe('the consent: who gives it', () => {
  it('the owner of a personal agent gives and withdraws it; someone it is shared with cannot', async () => {
    const agent = await personalAgent();
    const shared = await drive(route.shares, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { shares: [{ type: 'user', id: MEMBER.id }] }
    });
    assert.equal(shared.statusCode, 200, JSON.stringify(shared.body));

    const refused = await drive(route.give, { user: MEMBER, params: { agentId: agent.id } });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'AGENT_CONSENT_NOT_ALLOWED');
    const stranger = await drive(route.give, { user: PUBLISHER, params: { agentId: agent.id } });
    assert.equal(stranger.statusCode, 404);

    const given = await drive(route.give, { user: OWNER, params: { agentId: agent.id } });
    assert.equal(given.statusCode, 200, JSON.stringify(given.body));
    assert.equal(given.body.givenBy.id, OWNER.id);
    assert.equal(given.body.current, true);
    const view = await drive(route.get, { user: OWNER, params: { agentId: agent.id } });
    assert.equal(view.body.unattendedConsent.current, true);
    const memberView = await drive(route.get, { user: MEMBER, params: { agentId: agent.id } });
    assert.equal(memberView.body.unattendedConsent, undefined, 'members do not see it');

    const withdrawn = await drive(route.withdraw, { user: OWNER, params: { agentId: agent.id } });
    assert.equal(withdrawn.statusCode, 204);
    assert.equal((await getAgentRepository().get(agent.id)).unattendedConsent, undefined);
  });

  it('only an admin gives it to a provided agent, not the publisher', async () => {
    const made = await drive(admin.create, {
      user: PUBLISHER,
      body: { name: 'Sales digest', goal: 'Sum up the offers', access: { groups: ['publishers'] } }
    });
    assert.equal(made.statusCode, 201, JSON.stringify(made.body));
    const refused = await drive(route.give, { user: PUBLISHER, params: { agentId: made.body.id } });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'AGENT_CONSENT_NOT_ALLOWED');
    const given = await drive(route.give, { user: ADMIN, params: { agentId: made.body.id } });
    assert.equal(given.statusCode, 200, JSON.stringify(given.body));
    const shown = await drive(admin.get, { user: ADMIN, params: { agentId: made.body.id } });
    assert.equal(shown.body.unattendedConsent.givenBy.id, ADMIN.id);
  });

  it('the general save cannot set it', async () => {
    const agent = await personalAgent();
    const res = await drive(route.update, {
      user: OWNER,
      params: { agentId: agent.id },
      body: {
        unattendedConsent: { givenBy: { id: OWNER.id }, givenAt: 'now', scopeHash: 'x' }
      }
    });
    assert.notEqual(res.statusCode, 200, 'refused as an unknown field');
    assert.equal((await getAgentRepository().get(agent.id)).unattendedConsent, undefined);
  });
});

describe('the consent: what it covers', () => {
  it('a tool added ends it, and taking the tool away again does not bring it back; new instructions keep it', async () => {
    const agent = await personalAgent();
    await drive(route.give, { user: OWNER, params: { agentId: agent.id } });
    const reworded = await drive(route.update, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { instructions: 'Keep it short.' }
    });
    assert.equal(reworded.statusCode, 200, JSON.stringify(reworded.body));
    assert.equal(reworded.body.unattendedConsent.current, true);
    assert.equal(await agentHasConsent(agent.id, { principalId: OWNER.id }), true);

    const widened = await drive(route.update, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { tools: { webSearch: true } }
    });
    assert.equal(widened.statusCode, 200, JSON.stringify(widened.body));
    assert.equal(widened.body.unattendedConsent, null);
    assert.equal(await agentHasConsent(agent.id, { principalId: OWNER.id }), false);

    const narrowed = await drive(route.update, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { tools: { webSearch: false } }
    });
    assert.equal(narrowed.statusCode, 200, JSON.stringify(narrowed.body));
    assert.equal(narrowed.body.unattendedConsent, null, 'the old scope does not revive it');
    assert.equal(await agentHasConsent(agent.id, { principalId: OWNER.id }), false);
  });

  it('is given only for the configuration the person saw', async () => {
    const agent = await personalAgent();
    const seen = await drive(route.get, { user: OWNER, params: { agentId: agent.id } });
    const updatedAt = seen.body.updatedAt;
    assert.ok(updatedAt, JSON.stringify(seen.body));
    await new Promise(resolve => setTimeout(resolve, 5)); // a later save gets a later time
    const changed = await drive(route.update, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { tools: { webSearch: true } }
    });
    assert.equal(changed.statusCode, 200, JSON.stringify(changed.body));

    const stale = await drive(route.give, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { updatedAt }
    });
    assert.equal(stale.statusCode, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'VERSION_CONFLICT');
    assert.equal(await agentHasConsent(agent.id, { principalId: OWNER.id }), false);

    const fresh = await drive(route.give, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { updatedAt: changed.body.updatedAt }
    });
    assert.equal(fresh.statusCode, 200, JSON.stringify(fresh.body));
    assert.equal(await agentHasConsent(agent.id, { principalId: OWNER.id }), true);
  });

  it('covers a run only when the version it was prepared with had the same scope', async () => {
    const agent = await personalAgent();
    const update = body =>
      drive(route.update, { user: OWNER, params: { agentId: agent.id }, body });
    const wide = await update({ tools: { webSearch: true } });
    assert.equal(wide.statusCode, 200, JSON.stringify(wide.body));
    const narrow = await update({ tools: { webSearch: false } });
    assert.equal(narrow.statusCode, 200, JSON.stringify(narrow.body));
    await drive(route.give, { user: OWNER, params: { agentId: agent.id } });
    const reworded = await update({ instructions: 'Keep it short.' });
    assert.equal(reworded.statusCode, 200, JSON.stringify(reworded.body));
    const has = agentVersion => agentHasConsent(agent.id, { principalId: OWNER.id, agentVersion });
    assert.equal(await has(wide.body.version), false, 'a run of the wider version');
    assert.equal(await has(narrow.body.version), true, 'the version consented to');
    assert.equal(await has(reworded.body.version), true, 'new instructions keep it');
    assert.equal(await has(9999), false, 'a version that cannot be read');
  });

  it('the order of integrations and their actions does not change the scope', () => {
    const scope = integrations => consentScopeHash({ content: { tools: { integrations } } });
    assert.equal(
      scope([
        { id: 'mail', actions: ['read', 'send'] },
        { id: 'jira', actions: ['search'] }
      ]),
      scope([
        { id: 'jira', actions: ['search'] },
        { id: 'mail', actions: ['send', 'read'] }
      ])
    );
    assert.notEqual(
      scope([{ id: 'mail', actions: ['read'] }]),
      scope([{ id: 'mail', actions: ['read', 'send'] }])
    );
  });

  it('an identity changes the scope', () => {
    const base = { content: { tools: {}, mode: 'free' } };
    const own = { ...base, identity: { mode: 'own', groups: ['robots'] } };
    assert.notEqual(consentScopeHash(base), consentScopeHash(own));
    assert.equal(
      consentScopeHash({ ...own, identity: { mode: 'own', groups: ['b', 'a'] } }),
      consentScopeHash({ ...own, identity: { mode: 'own', groups: ['a', 'b'] } }),
      'the order of the groups does not matter'
    );
    assert.equal(hasValidConsent(base), false);
  });
});

describe('the consent: erasure', () => {
  it('forgets the administrator who gave it on a provided agent, and keeps the consent', async () => {
    const made = await drive(admin.create, {
      user: PUBLISHER,
      body: {
        name: 'Erasure digest',
        goal: 'Sum up the offers',
        access: { groups: ['publishers'] }
      }
    });
    assert.equal(made.statusCode, 201, JSON.stringify(made.body));
    await drive(route.give, { user: ADMIN, params: { agentId: made.body.id } });
    const before = (await getAgentRepository().get(made.body.id)).unattendedConsent;
    assert.equal(before.givenBy.id, ADMIN.id);
    await getAgentRepository().forgetActor(ADMIN.id);
    const after = (await getAgentRepository().get(made.body.id)).unattendedConsent;
    assert.notEqual(after.givenBy.id, ADMIN.id);
    assert.notEqual(after.givenBy.name, ADMIN.name);
    assert.equal(after.scopeHash, before.scopeHash);
  });
});

describe('the consent: whose runs it covers', () => {
  it("covers the owner's runs of a personal agent, never those of a member it is shared with", async () => {
    const agent = await personalAgent();
    await drive(route.shares, {
      user: OWNER,
      params: { agentId: agent.id },
      body: { shares: [{ type: 'user', id: MEMBER.id }] }
    });
    await drive(route.give, { user: OWNER, params: { agentId: agent.id } });
    assert.equal(await agentHasConsent(agent.id, { principalId: OWNER.id }), true);
    assert.equal(await agentHasConsent(agent.id, { principalId: MEMBER.id }), false);
    assert.equal(await agentHasConsent(agent.id), false, 'a run of nobody');
  });

  it("covers everyone a provided agent is provided for, with the person's own settings", async () => {
    const made = await drive(admin.create, {
      user: PUBLISHER,
      body: { name: 'Offer digest', goal: 'Sum up the offers', access: { groups: ['publishers'] } }
    });
    assert.equal(made.statusCode, 201, JSON.stringify(made.body));
    await getAgentRepository().setUserSettableFields(made.body.id, ['skills'], { actor: ADMIN });
    await drive(route.give, { user: ADMIN, params: { agentId: made.body.id } });
    assert.equal(await agentHasConsent(made.body.id, { principalId: MEMBER.id }), true);
    const settings = { get: async () => ({ skills: true }) };
    assert.equal(
      await agentHasConsent(made.body.id, { principalId: MEMBER.id, settings }),
      false,
      'skills switched on by the person are outside the consent'
    );
  });
});

describe('the consent: the scope a run was prepared with', () => {
  it("does not cover a run prepared with the person's own skills after they are turned off", async () => {
    const made = await drive(admin.create, {
      user: PUBLISHER,
      body: {
        name: 'Prepared digest',
        goal: 'Sum up the offers',
        access: { groups: ['publishers'] }
      }
    });
    assert.equal(made.statusCode, 201, JSON.stringify(made.body));
    await getAgentRepository().setUserSettableFields(made.body.id, ['skills'], { actor: ADMIN });
    const stored = await getAgentRepository().get(made.body.id);
    // The run started while the person had skills on.
    const prepared = consentScopeHash({ ...stored, content: { ...stored.content, skills: true } });
    // Then they turned skills off, and an administrator gave the consent.
    await drive(route.give, { user: ADMIN, params: { agentId: made.body.id } });
    const has = scopeHash => agentHasConsent(made.body.id, { principalId: MEMBER.id, scopeHash });
    assert.equal(await has(prepared), false, 'the run keeps the wider scope');
    assert.equal(
      await has(consentScopeHash(stored)),
      true,
      'a run prepared with the consented scope'
    );
  });
});

describe('the consent at the call', () => {
  it('is read at every call: withdrawn mid-run, the next external write waits', async () => {
    const agent = await personalAgent();
    await drive(route.give, { user: OWNER, params: { agentId: agent.id } });
    const run = withToolGrant(
      createRunContext({
        principal: { id: OWNER.id, groups: ['authenticated'], permissions: { tools: ['*'] } },
        origin: 'schedule',
        schedule: { taskId: 't', runId: 'r' },
        agentId: agent.id
      }),
      ['mail_send'],
      { runId: 'chat-consent-run' }
    );
    markRunTainted(run);
    const raised = [];
    const gate = taintGate({
      run,
      resolveTrust: async () => ({ sideEffect: 'write', dataFlow: 'external' }),
      raise: async () => {
        raised.push(1);
        return { id: `i-${raised.length}` };
      },
      onParked: () => {}
    });
    const info = id => ({
      toolId: 'mail_send',
      name: 'mail_send',
      toolDef: { id: 'mail_send' },
      call: { id },
      args: { to: 'a@example.com' }
    });
    assert.equal(await gate.preTool({}, info('call-1')), null, 'with the consent it runs');
    await drive(route.withdraw, { user: OWNER, params: { agentId: agent.id } });
    const out = await gate.preTool({}, info('call-2'));
    assert.equal(out.terminate.finishReason, 'approval', 'without it the call waits');
    assert.equal(raised.length, 1);
  });

  it('a woken run keeps the scope it was prepared with: consent for a narrower one does not pass its call', async () => {
    const made = await drive(admin.create, {
      user: PUBLISHER,
      body: { name: 'Woken digest', goal: 'Sum up the offers', access: { groups: ['publishers'] } }
    });
    assert.equal(made.statusCode, 201, JSON.stringify(made.body));
    await getAgentRepository().setUserSettableFields(made.body.id, ['skills'], { actor: ADMIN });
    const stored = await getAgentRepository().get(made.body.id);
    // The run was woken while the person had skills on.
    const agent = runAgentOf({
      record: { ...stored, content: { ...stored.content, skills: true } },
      version: stored.version
    });
    const woken = wokenRunContext(
      { id: MEMBER.id, groups: ['authenticated', 'publishers'], permissions: { tools: ['*'] } },
      { origin: 'followup', generation: 1, taint: true, agent }
    );
    assert.equal(woken.ok, true, JSON.stringify(woken));
    const run = withToolGrant(woken.context, ['mail_send'], { runId: 'woken-consent-run' });
    assert.equal(run.agentScopeHash, agent.scopeHash);
    // Then they turned skills off, and an administrator gave the consent.
    await drive(route.give, { user: ADMIN, params: { agentId: made.body.id } });
    const raised = [];
    const gate = taintGate({
      run,
      resolveTrust: async () => ({ sideEffect: 'write', dataFlow: 'external' }),
      raise: async () => {
        raised.push(1);
        return { id: `i-${raised.length}` };
      },
      onParked: () => {}
    });
    const out = await gate.preTool(
      {},
      {
        toolId: 'mail_send',
        name: 'mail_send',
        toolDef: { id: 'mail_send' },
        call: { id: 'woken-call-1' },
        args: { to: 'a@example.com' }
      }
    );
    assert.ok(out?.terminate, 'the call is held, not run');
  });
});
