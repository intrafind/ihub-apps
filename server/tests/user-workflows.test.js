// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Personal workflows — step-by-step workflows users build, share and run —
 * driven through the real route chains.
 *
 * Everything below the handlers is real: a filesystem storage provider over
 * `mkdtemp`, the repository, the access rules, the settings, the capability
 * check and the version 2 engine. What is pinned here:
 *
 *  - a workflow is private until shared; *Can use* runs it and cannot change
 *    it, *Can edit* changes it; only the owner and full admins delete;
 *  - anonymous callers, OAuth clients and agents get a 403 on every route;
 *  - a personal workflow cannot hold iHub's tools, an Action that is not an
 *    integration action, or a setting only admins use (400);
 *  - a step that uses what the installation, the owner or the person running
 *    may not use is refused at save and at the run start, and nothing runs;
 *  - a run acts for the person who starts it and lands on their runs list;
 *  - the limit of workflows per person holds.
 *
 * Run: node --test server/tests/user-workflows.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-user-workflows-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { locateConfigFile } = await import('../utils/configFileLocation.js');
const { isUserWorkflowId } = await import('../services/userWorkflows/UserWorkflowRepository.js');
const { actionToolsFor, webSearchEnginesFor, deniedCapabilities, structuralProblems } =
  await import('../services/userWorkflows/userWorkflowCapabilities.js');
const { userWorkflowSettings } = await import('../services/userWorkflows/userWorkflowSettings.js');
const {
  default: registerUserWorkflowRoutes,
  assertPersonalRestartAllowed,
  personalWorkflowForChat
} = await import('../routes/userWorkflowRoutes.js');
const { startAgentProcedure, tryHandleMentionWorkflow } =
  await import('../services/workflow/mentionWorkflow.js');
const { getUserWorkflowRepository } =
  await import('../services/userWorkflows/UserWorkflowRepository.js');
const { leaveUserWorkflows, sweepOwnerlessUserWorkflows } =
  await import('../services/userWorkflows/userWorkflowOwnership.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { getExecutionRegistry } = await import('../services/workflow/ExecutionRegistry.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { getWorkflowEngineV2 } = await import('../services/workflow/v2/engine.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated'] };
const CAROL = { id: 'user-carol', name: 'Carol Shaw', groups: ['engineers'] };
const ROOT = { id: 'user-root', name: 'Root', isAdmin: true, groups: ['admins'] };
const ANONYMOUS = { id: 'anonymous', name: 'Anonymous', groups: ['anonymous'] };
const OAUTH_CLIENT = { id: 'client-x', name: 'Client', groups: [], isOAuthClient: true };
const THIRD_PARTY = { ...GRACE, authMode: 'oauth_authorization_code' };
const AGENT = { id: 'agent:x', name: 'Agent', groups: ['authenticated'], isAgent: true };

let platform;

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
    delete: record('delete'),
    use: () => {}
  });
  return routes;
}

const routes = captureRoutes(registerUserWorkflowRoutes);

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

async function drive(handlers, { params = {}, query = {}, body = {}, user } = {}) {
  const req = {
    params,
    query,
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
  list: handlersFor('get', '/api/user-workflows'),
  create: handlersFor('post', '/api/user-workflows'),
  settings: handlersFor('get', '/api/user-workflows/settings'),
  targets: handlersFor('get', '/api/user-workflows/share-targets'),
  actions: handlersFor('get', '/api/user-workflows/actions'),
  get: handlersFor('get', '/api/user-workflows/:workflowId'),
  update: handlersFor('put', '/api/user-workflows/:workflowId'),
  remove: handlersFor('delete', '/api/user-workflows/:workflowId'),
  shares: handlersFor('put', '/api/user-workflows/:workflowId/shares'),
  owner: handlersFor('put', '/api/user-workflows/:workflowId/owner'),
  duplicate: handlersFor('post', '/api/user-workflows/:workflowId/_duplicate'),
  versions: handlersFor('get', '/api/user-workflows/:workflowId/versions'),
  run: handlersFor('post', '/api/user-workflows/:workflowId/executions')
};

/** Start, then a report from the input: runs without a model. */
const REPORT = Object.freeze({
  name: { en: 'Weekly report' },
  description: { en: 'Writes the weekly report' },
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
    {
      id: 'report',
      kind: 'write-result',
      name: 'report.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    }
  ],
  results: { report: 'steps.report.output.artifact' }
});

/** An Agent step that calls one Jira action. */
function withJira(tool = 'jira:search') {
  return {
    ...REPORT,
    steps: [
      REPORT.steps[0],
      { id: 'look', kind: 'agent-step', instructions: 'Find the open issues.', tools: [tool] },
      { ...REPORT.steps[1], after: ['look'] }
    ]
  };
}

async function create(user, workflow = REPORT) {
  const res = await drive(route.create, { user, body: { workflow } });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res.body;
}

function share(user, workflowId, shares) {
  return drive(route.shares, { user, params: { workflowId }, body: { shares } });
}

function setSettings(overrides = {}) {
  platform.userWorkflows = {
    limits: { maxWorkflowsPerUser: 20, maxVersions: 20, ...(overrides.limits || {}) },
    sharing: { allowUsers: true, allowGroups: true, allowEveryone: false },
    capabilities: {
      modelChoice: true,
      webSearch: false,
      integrations: [{ id: 'jira', actions: ['search'] }],
      ...(overrides.capabilities || {})
    }
  };
  configCache.setCacheEntry('config/platform.json', platform);
}

function setFeatures(features) {
  configCache.setCacheEntry('config/features.json', features);
}

function setGroups({ adaJira = true } = {}) {
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        admins: {
          id: 'admins',
          name: 'Admins',
          permissions: {
            apps: ['*'],
            models: ['*'],
            integrations: ['*'],
            adminAccess: true,
            userWorkflows: true,
            userWorkflowSharing: true
          }
        },
        engineers: {
          id: 'engineers',
          name: 'Engineers',
          inherits: ['authenticated'],
          permissions: { apps: ['*'], models: ['*'], integrations: ['jira'] }
        },
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          inherits: ['anonymous'],
          permissions: {
            apps: ['*'],
            models: ['*'],
            integrations: adaJira ? ['jira'] : [],
            userWorkflows: true,
            userWorkflowSharing: true
          }
        },
        anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
      }
    })
  );
}

async function writeUsers() {
  const users = {};
  for (const user of [ADA, GRACE, CAROL, ROOT]) {
    users[user.id] = {
      ...user,
      username: user.id.replace('user-', ''),
      active: true,
      authMethods: ['local'],
      internalGroups: user.groups
    };
  }
  const usersFile = path.join(baseDir, 'users.json');
  await fs.writeFile(usersFile, JSON.stringify({ users }), 'utf8');
  configCache.setCacheEntry(locateConfigFile(usersFile).cacheKey, { users, metadata: {} });
  return usersFile;
}

before(async () => {
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  const usersFile = await writeUsers();
  platform = {
    defaultLanguage: 'en',
    localAuth: { usersFile },
    aiAcknowledgement: { enabled: false }
  };
  configCache.setCacheEntry('config/integrations.json', {
    installed: [
      { id: 'jira', definition: 'jira', enabled: true },
      { id: 'ihub', definition: 'ihub', enabled: true }
    ]
  });
  configCache.setCacheEntry('config/models.json', [
    { id: 'house-model', enabled: true, modelType: 'chat' }
  ]);
});

after(async () => {
  await shutdownStorageBootstrap();
  await flushAuditLog();
  // A run's summary may still be written: retry the removal of its folder.
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  setSettings();
  setFeatures({ workflows: true, userWorkflows: true });
  setGroups();
});

describe('when the account of an owner is deleted', () => {
  const EVA = { id: 'user-eva', name: 'Eva Gone', groups: ['authenticated'] };
  const LATER = Date.now() + 31 * 24 * 60 * 60 * 1000;

  it('deletes what only they used and keeps what they shared, without them, to copy', async () => {
    const own = await create(EVA);
    const shared = await create(EVA);
    await share(EVA, shared.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    const repository = getUserWorkflowRepository();
    assert.deepEqual(await leaveUserWorkflows(EVA.id), { removed: 1, leftWithoutOwner: 1 });
    // A cleanup that is repeated finds nothing more to do.
    assert.deepEqual(await leaveUserWorkflows(EVA.id), { removed: 0, leftWithoutOwner: 0 });
    assert.equal(await repository.get(own.id), null);

    const stored = await repository.get(shared.id);
    const versions = await repository.listVersions(shared.id);
    assert.equal(versions.length, 1);
    assert.ok(!JSON.stringify([stored, versions]).includes(EVA.id), 'the id is gone');
    assert.ok(!JSON.stringify([stored, versions]).includes(EVA.name), 'the name is gone');

    const seen = await drive(route.get, { user: GRACE, params: { workflowId: shared.id } });
    assert.equal(seen.body.permissions.suspended, 'ownerGone');
    assert.equal(seen.body.permissions.canRun, false);
    assert.ok(Date.parse(seen.body.deletesAt) > Date.now());
    const run = await drive(route.run, {
      user: GRACE,
      params: { workflowId: shared.id },
      body: { initialData: { topic: 'x' } }
    });
    assert.equal(run.statusCode, 403);

    const copy = await drive(route.duplicate, { user: GRACE, params: { workflowId: shared.id } });
    assert.equal(copy.statusCode, 201, JSON.stringify(copy.body));
    assert.equal(copy.body.ownerId, GRACE.id);
    const stranger = await drive(route.duplicate, {
      user: CAROL,
      params: { workflowId: shared.id }
    });
    assert.equal(stranger.statusCode, 404);
  });

  it('runs again for a new owner an admin gives it to, and goes after 30 days without one', async () => {
    const kept = await create(EVA);
    const lost = await create(EVA);
    for (const { id } of [kept, lost]) {
      await share(EVA, id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    }
    await leaveUserWorkflows(EVA.id);
    const given = await drive(route.owner, {
      user: ROOT,
      params: { workflowId: kept.id },
      body: { ownerId: CAROL.id }
    });
    assert.equal(given.statusCode, 200, JSON.stringify(given.body));
    assert.equal(given.body.deletesAt, undefined);

    const repository = getUserWorkflowRepository();
    assert.equal((await sweepOwnerlessUserWorkflows()).deleted, 0);
    assert.ok((await sweepOwnerlessUserWorkflows({ now: LATER })).deleted >= 1);
    assert.equal(await repository.get(lost.id), null);
    assert.equal((await repository.get(kept.id)).ownerId, CAROL.id);

    // Given away between the list and the delete: kept, and no failure.
    const stale = { id: kept.id, ownerId: lost.ownerId, ownerLeft: { at: '2020-01-01T00:00:00Z' } };
    const late = {
      listOwned: async () => [stale],
      delete: (id, options) => repository.delete(id, options)
    };
    assert.deepEqual(await sweepOwnerlessUserWorkflows({ now: Date.now(), repository: late }), {
      ownerless: 1,
      deleted: 0,
      failed: 0
    });
    assert.ok(await repository.get(kept.id));
  });
});

describe('who may hold personal workflows', () => {
  it('refuses anonymous callers, OAuth clients, third-party apps and agents on every route', async () => {
    const mine = await create(ADA);
    for (const user of [ANONYMOUS, OAUTH_CLIENT, THIRD_PARTY, AGENT]) {
      for (const [name, handlers] of Object.entries(route)) {
        const res = await drive(handlers, {
          user,
          params: { workflowId: mine.id },
          body: name === 'run' ? {} : { workflow: REPORT }
        });
        assert.equal(res.statusCode, 403, `${name} for ${user.id}: ${JSON.stringify(res.body)}`);
      }
    }
  });

  it('is off until both workflows and personal workflows are on', async () => {
    setFeatures({ workflows: true });
    assert.equal((await drive(route.list, { user: ADA })).statusCode, 403);
    setFeatures({ userWorkflows: true });
    assert.equal((await drive(route.list, { user: ADA })).statusCode, 403);
  });

  it('needs the permission userWorkflows to create one', async () => {
    const res = await drive(route.create, { user: ROOT, body: { workflow: REPORT } });
    assert.equal(res.statusCode, 201);
    const noPermission = { ...CAROL, groups: ['engineers'] };
    setGroups();
    configCache.setCacheEntry(
      'config/groups.json',
      resolveGroupInheritance({
        groups: {
          engineers: { id: 'engineers', name: 'Engineers', permissions: { apps: ['*'] } }
        }
      })
    );
    const refused = await drive(route.create, { user: noPermission, body: { workflow: REPORT } });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'USER_WORKFLOW_FORBIDDEN');
  });
});

describe('creating, reading and changing', () => {
  it('creates a private workflow only its owner sees', async () => {
    const created = await create(ADA);
    assert.ok(isUserWorkflowId(created.id));
    assert.match(created.id, /^uwf_[0-9a-f]{24}$/);
    assert.equal(created.scope, 'mine');
    assert.equal(created.workflow.schemaVersion, 2);
    assert.equal(created.workflow.id, created.id);
    const own = await drive(route.list, { user: ADA, query: { scope: 'mine' } });
    assert.ok(own.body.items.some(item => item.id === created.id));
    const other = await drive(route.get, { user: GRACE, params: { workflowId: created.id } });
    assert.equal(other.statusCode, 404);
    assert.ok(
      !(await drive(route.list, { user: GRACE })).body.items.some(i => i.id === created.id)
    );
  });

  it('refuses a workflow the schema refuses, and settings only admins use', async () => {
    const broken = await drive(route.create, {
      user: ADA,
      body: { workflow: { ...REPORT, steps: [] } }
    });
    assert.equal(broken.statusCode, 400);
    assert.equal(broken.body.code, 'VALIDATION_FAILED');
    for (const key of ['triggers', 'allowedGroups', 'projects', 'chatIntegration']) {
      const res = await drive(route.create, {
        user: ADA,
        body: { workflow: { ...REPORT, [key]: [] } }
      });
      assert.equal(res.statusCode, 400, key);
      assert.equal(res.body.code, 'USER_WORKFLOW_STEP_NOT_ALLOWED');
    }
  });

  it('refuses iHub tools, an Action that is not an integration action, and unnamed actions', async () => {
    for (const workflow of [
      withJira('ihub:ask_user'),
      withJira('jira'),
      withJira('nowhere'),
      {
        ...REPORT,
        steps: [
          REPORT.steps[0],
          { id: 'fetch', kind: 'action', action: 'https://example.com/hook' },
          { ...REPORT.steps[1], after: ['fetch'] }
        ]
      },
      {
        ...REPORT,
        steps: [
          REPORT.steps[0],
          { id: 'memo', kind: 'action', action: 'memory.read-section' },
          { ...REPORT.steps[1], after: ['memo'] }
        ]
      }
    ]) {
      const res = await drive(route.create, { user: ADA, body: { workflow } });
      assert.equal(res.statusCode, 400, JSON.stringify(workflow.steps[1]));
      assert.equal(res.body.code, 'USER_WORKFLOW_STEP_NOT_ALLOWED');
    }
  });

  it('counts what was saved and how it was built, not a save that changed nothing', async () => {
    const saves = [];
    const none = { add() {}, record() {} };
    initializeMetrics({
      getMeter: () => ({
        createCounter: name =>
          name === 'ihub.workflow.saves' ? { add: (_, labels) => saves.push(labels) } : none,
        createHistogram: () => none,
        createUpDownCounter: () => none,
        createGauge: () => none,
        createObservableGauge: () => ({ addCallback() {} }),
        createObservableCounter: () => ({ addCallback() {} }),
        addBatchObservableCallback() {}
      })
    });
    const { body: created } = await drive(route.create, {
      user: ADA,
      query: { builtBy: 'chat' },
      body: { workflow: REPORT }
    });
    const params = { workflowId: created.id };
    for (const name of ['Report', 'Monthly report']) {
      const workflow = name === 'Report' ? REPORT : { ...REPORT, name: { en: name } };
      await drive(route.update, { user: ADA, params, body: { workflow } });
    }
    await drive(handlersFor('post', '/api/user-workflows/:workflowId/_duplicate'), {
      user: ADA,
      params
    });
    assert.deepEqual(
      saves.map(labels => Object.values(labels).join(' ')),
      ['personal created chat', 'personal changed other', 'personal created copy']
    );
  });

  it('saves a change as a new revision and refuses a stale one', async () => {
    const created = await create(ADA);
    const changed = { ...REPORT, name: { en: 'Monthly report' } };
    const saved = await drive(route.update, {
      user: ADA,
      params: { workflowId: created.id },
      body: { workflow: changed, expectedRevision: 1 }
    });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.revision, 2);
    assert.deepEqual(saved.body.name, { en: 'Monthly report' });
    const stale = await drive(route.update, {
      user: ADA,
      params: { workflowId: created.id },
      body: { workflow: REPORT, expectedRevision: 1 }
    });
    assert.equal(stale.statusCode, 409);
    const versions = await drive(route.versions, { user: ADA, params: { workflowId: created.id } });
    assert.deepEqual(
      versions.body.items.map(v => v.revision),
      [2, 1]
    );
  });

  it('keeps at most the configured number of workflows per person', async () => {
    setSettings({ limits: { maxWorkflowsPerUser: 1 } });
    const owner = { ...GRACE, id: 'user-grace' };
    const existing = await drive(route.list, { user: owner, query: { scope: 'mine' } });
    for (const item of existing.body.items) {
      await drive(route.remove, { user: owner, params: { workflowId: item.id } });
    }
    await create(owner);
    const refused = await drive(route.create, { user: owner, body: { workflow: REPORT } });
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.body.code, 'QUOTA_USER_WORKFLOWS');
  });
});

describe('sharing', () => {
  it('Can use runs it and cannot change it; Can edit changes it', async () => {
    const created = await create(ADA);
    const shared = await share(ADA, created.id, [
      { type: 'user', id: GRACE.id, permission: 'use' }
    ]);
    assert.equal(shared.statusCode, 200, JSON.stringify(shared.body));

    const seen = await drive(route.get, { user: GRACE, params: { workflowId: created.id } });
    assert.equal(seen.statusCode, 200);
    assert.equal(seen.body.permissions.canRun, true);
    assert.equal(seen.body.permissions.canEdit, false);
    assert.ok(
      (await drive(route.list, { user: GRACE, query: { scope: 'shared' } })).body.items.some(
        item => item.id === created.id
      )
    );
    const change = await drive(route.update, {
      user: GRACE,
      params: { workflowId: created.id },
      body: { workflow: REPORT }
    });
    assert.equal(change.statusCode, 403);
    const remove = await drive(route.remove, { user: GRACE, params: { workflowId: created.id } });
    assert.equal(remove.statusCode, 403);

    await share(ADA, created.id, [{ type: 'user', id: GRACE.id, permission: 'edit' }]);
    const edited = await drive(route.update, {
      user: GRACE,
      params: { workflowId: created.id },
      body: { workflow: { ...REPORT, name: { en: 'Shared report' } } }
    });
    assert.equal(edited.statusCode, 200, JSON.stringify(edited.body));

    await share(ADA, created.id, []);
    const gone = await drive(route.get, { user: GRACE, params: { workflowId: created.id } });
    assert.equal(gone.statusCode, 404);
  });

  it('refuses everyone when the installation does not offer it', async () => {
    const created = await create(ADA);
    const res = await share(ADA, created.id, [{ type: 'everyone', permission: 'use' }]);
    assert.equal(res.statusCode, 403);
  });

  it('lets a full admin delete one, and never run or change it', async () => {
    const created = await create(ADA);
    const seen = await drive(route.get, { user: ROOT, params: { workflowId: created.id } });
    assert.equal(seen.statusCode, 200);
    assert.equal(seen.body.permissions.canRun, false);
    const run = await drive(route.run, {
      user: ROOT,
      params: { workflowId: created.id },
      body: { initialData: { topic: 'x' } }
    });
    assert.equal(run.statusCode, 403);
    const removed = await drive(route.remove, { user: ROOT, params: { workflowId: created.id } });
    assert.equal(removed.statusCode, 204);
  });
});

describe('what the steps may use', () => {
  it('refuses at save an action the installation does not allow', async () => {
    const res = await drive(route.create, {
      user: ADA,
      body: { workflow: withJira('jira:create') }
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'USER_WORKFLOW_CAPABILITY_DENIED');
    assert.equal(res.body.details.denied[0].reason, 'offOnInstallation');
  });

  it('refuses at the run start an integration the person running may not use; nothing runs', async () => {
    // Carol's `engineers` grant jira; Grace has only `authenticated`, which no longer does.
    const created = await create(CAROL, withJira());
    await share(CAROL, created.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    setGroups({ adaJira: false });
    const registry = getExecutionRegistry();
    const before = (await registry.getByUser(GRACE.id)).length;
    const res = await drive(route.run, {
      user: GRACE,
      params: { workflowId: created.id },
      body: { initialData: { topic: 'Rivers' } }
    });
    assert.equal(res.statusCode, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'USER_WORKFLOW_CAPABILITY_DENIED');
    assert.match(res.body.detail, /jira:search/);
    assert.equal(res.body.details.denied[0].reason, 'youMayNot');
    assert.equal((await registry.getByUser(GRACE.id)).length, before);
  });

  it('runs a shared workflow for the person who starts it', async () => {
    const created = await create(ADA);
    await share(ADA, created.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    const res = await drive(route.run, {
      user: GRACE,
      params: { workflowId: created.id },
      body: { initialData: { topic: 'Rivers' } }
    });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.body.workflowId, created.id);
    assert.match(res.headers.location, /\/api\/workflows\/executions\//);
    await getWorkflowEngineV2().settled?.(res.body.executionId);
    const runs = await getExecutionRegistry().getByUser(GRACE.id);
    assert.ok(runs.some(run => run.executionId === res.body.executionId));
  });
});

describe('the actions an Action step may name', () => {
  const BRAVE = { id: 'brave', definition: 'com.intrafind/brave-search', enabled: true };
  const tool = (instanceId, action) => ({
    id: `${instanceId}__${action}`,
    name: action,
    _integration: { instanceId, instanceLabel: instanceId, action }
  });
  const tools = [
    tool('jira', 'search'),
    tool('jira', 'create'),
    tool('off', 'search'),
    tool('ihub', 'ask_user'),
    { id: 'write_memory', name: 'Write memory' }
  ];
  const catalog = {
    models: [],
    installations: [
      { id: 'jira', definition: 'jira', enabled: true },
      { id: 'off', definition: 'off', enabled: false },
      { id: 'ihub', definition: 'ihub', enabled: true }
    ]
  };
  const settings = userWorkflowSettings({
    userWorkflows: {
      capabilities: {
        integrations: [
          { id: 'jira', actions: ['search'] },
          { id: 'off', actions: ['search'] }
        ]
      }
    }
  });
  const idsFor = integrations =>
    actionToolsFor(tools, {
      user: { ...ADA, permissions: { integrations: new Set(integrations) } },
      settings,
      catalog
    }).map(entry => entry.id);

  it('lists what the installation allows, is switched on and the person may use', () => {
    assert.deepEqual(idsFor(['*']), ['jira__search']);
    assert.deepEqual(idsFor([]), []);
  });

  it('is closed to a person who may hold no personal workflow', async () => {
    assert.equal((await drive(route.actions, { user: ANONYMOUS })).statusCode, 403);
    const res = await drive(route.actions, { user: ADA });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.body.items));
    assert.ok(res.body.items.every(entry => entry.integration.instanceId === 'jira'));
    assert.deepEqual(res.body.webSearchEngines, []);
  });

  it('lists the search engines only where web search is allowed, for who may use them', () => {
    const engines = { installations: [...catalog.installations, BRAVE] };
    const found = (webSearch, integrations, tools = [tool('brave', 'search')]) =>
      webSearchEnginesFor(tools, {
        user: { ...ADA, permissions: { integrations: new Set(integrations) } },
        settings: userWorkflowSettings({ userWorkflows: { capabilities: { webSearch } } }),
        catalog: engines
      });
    assert.deepEqual(found(true, ['*']), [{ id: 'brave', name: 'brave' }]);
    assert.deepEqual(found(true, ['jira']), []);
    assert.deepEqual(found(false, ['*']), []);
    assert.deepEqual(found(true, ['*'], []), [], 'an engine without a loaded action');
  });
});

describe('a personal workflow started from a chat', () => {
  const mention = (user, workflowId, appWorkflows) => {
    configCache.setCacheEntry('config/apps.json', [{ id: 'chat', workflows: appWorkflows }]);
    return tryHandleMentionWorkflow({
      messages: [{ role: 'user', content: `@${workflowId} Rivers` }],
      conversation: [{ role: 'user', content: `@${workflowId} Rivers` }],
      chatId: `chat-${workflowId}-${user.id}`,
      appId: 'chat',
      messageId: null,
      user: { ...user, groups: [...user.groups] },
      clientLanguage: 'en',
      persistence: null
    });
  };

  after(() => configCache.setCacheEntry('config/apps.json', []));

  it('is found for its owner and for someone it is shared with to use, never for anyone else', async () => {
    const created = await create(ADA);
    const own = await personalWorkflowForChat({ ...ADA, groups: [...ADA.groups] }, created.id);
    assert.equal(own.workflow.id, created.id);
    assert.equal(own.workflow.schemaVersion, 2);

    const grace = { ...GRACE, groups: [...GRACE.groups] };
    assert.equal(await personalWorkflowForChat(grace, created.id), null, 'not shared: nothing');
    await share(ADA, created.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    assert.equal((await personalWorkflowForChat(grace, created.id)).workflow.id, created.id);
    assert.equal(await personalWorkflowForChat(grace, 'law-consultation-ifinder'), null);
  });

  it('is refused with the reason when a step needs what the person chatting may not use', async () => {
    const created = await create(CAROL, withJira());
    await share(CAROL, created.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    setGroups({ adaJira: false });
    await assert.rejects(
      personalWorkflowForChat({ ...GRACE, groups: [...GRACE.groups] }, created.id),
      { code: 'USER_WORKFLOW_CAPABILITY_DENIED' }
    );
    setGroups();
  });

  it('starts from a mention in an app that offers workflows, and only there', async () => {
    const created = await create(ADA);
    const started = await mention(ADA, created.id, ['any-workflow']);
    assert.equal(started.handled, true);
    assert.equal(started.response.status, 'streaming');

    const refused = await mention(ADA, created.id, []);
    assert.equal(refused.handled, true);
    assert.equal(refused.statusCode, 400);
    assert.match(refused.response.message, /not available in this app/);

    // Someone it was not shared with: the mention stays ordinary text.
    assert.deepEqual(await mention(GRACE, created.id, ['any-workflow']), { handled: false });
  });
});

describe('the procedure of a fixed agent', () => {
  const ada = () => ({ ...ADA, groups: [...ADA.groups] });

  it('runs the revision the agent pinned, and refuses one that is no longer kept', async () => {
    const created = await create(ADA);
    const saved = await drive(route.update, {
      user: ADA,
      params: { workflowId: created.id },
      body: { workflow: { ...REPORT, name: { en: 'Monthly report' } }, expectedRevision: 1 }
    });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));

    const pinned = await personalWorkflowForChat(ada(), created.id, { revision: 1 });
    assert.deepEqual(pinned.workflow.name, { en: 'Weekly report' });
    assert.equal(pinned.record.revision, 1);
    const current = await personalWorkflowForChat(ada(), created.id, { revision: 2 });
    assert.deepEqual(current.workflow.name, { en: 'Monthly report' });
    await assert.rejects(personalWorkflowForChat(ada(), created.id, { revision: 9 }), {
      code: 'USER_WORKFLOW_VERSION_GONE'
    });
  });

  it('lets only who may edit the workflow pin an earlier revision', async () => {
    const created = await create(ADA);
    await drive(route.update, {
      user: ADA,
      params: { workflowId: created.id },
      body: { workflow: { ...REPORT, name: { en: 'Monthly report' } }, expectedRevision: 1 }
    });
    const grace = () => ({ ...GRACE, groups: [...GRACE.groups] });
    await share(ADA, created.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    await assert.rejects(
      personalWorkflowForChat(grace(), created.id, { revision: 1, pinning: true }),
      { code: 'USER_WORKFLOW_FORBIDDEN' }
    );
    const current = await personalWorkflowForChat(grace(), created.id, {
      revision: 2,
      pinning: true
    });
    assert.equal(current.record.revision, 2);
    // A run keeps the pin the agent was saved with.
    const run = await personalWorkflowForChat(grace(), created.id, { revision: 1 });
    assert.equal(run.record.revision, 1);
    await share(ADA, created.id, [{ type: 'user', id: GRACE.id, permission: 'edit' }]);
    const editor = await personalWorkflowForChat(grace(), created.id, {
      revision: 1,
      pinning: true
    });
    assert.equal(editor.record.revision, 1);
    const owner = await personalWorkflowForChat(ada(), created.id, { revision: 1, pinning: true });
    assert.equal(owner.record.revision, 1);
  });

  it('starts in the agent chat without the app offering workflows, and only for who may run it', async () => {
    const created = await create(ADA);
    const start = user =>
      startAgentProcedure({
        procedure: { workflowId: created.id, revision: 1 },
        app: { id: 'agt_x' },
        messages: [{ role: 'user', content: 'Rivers to ada@example.org' }],
        conversation: [{ role: 'user', content: 'Rivers to ada@example.org' }],
        chatId: `chat-procedure-${user.id}`,
        appId: 'agt_x',
        messageId: null,
        user: { ...user, groups: [...user.groups] },
        clientLanguage: 'en',
        persistence: null
      });
    const started = await start(ADA);
    assert.equal(started.handled, true);
    assert.equal(started.response.status, 'streaming');

    const refused = await start(GRACE);
    assert.equal(refused.statusCode, 400);
    assert.match(refused.response.message, /no longer available/);
  });
});

describe('keeping what a run is held to current', () => {
  it("refreshes the owner's snapshot when the owner lists their workflows", async () => {
    const created = await create(ADA);
    const moved = { ...ADA, groups: ['authenticated', 'engineers'] };
    const res = await drive(route.list, { user: moved });
    assert.equal(res.statusCode, 200);
    const stored = await getUserWorkflowRepository().get(created.id);
    assert.deepEqual([...stored.ownerPrincipal.groups].sort(), ['authenticated', 'engineers']);
  });

  it('refuses to start a run again once the share is taken back, or the action is no longer allowed', async () => {
    const created = await create(CAROL, withJira());
    await share(CAROL, created.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    const definition = (await getUserWorkflowRepository().get(created.id)).definition;
    const req = () => ({ user: { ...GRACE, groups: [...GRACE.groups] } });

    await assertPersonalRestartAllowed(req(), created.id, definition);

    setSettings({ capabilities: { integrations: [] } });
    await assert.rejects(assertPersonalRestartAllowed(req(), created.id, definition), {
      code: 'USER_WORKFLOW_CAPABILITY_DENIED'
    });
    setSettings();

    await share(CAROL, created.id, []);
    await assert.rejects(assertPersonalRestartAllowed(req(), created.id, definition), {
      code: 'USER_WORKFLOW_FORBIDDEN'
    });
    // A run of an admin workflow is not a personal one: nothing to check here.
    await assertPersonalRestartAllowed(req(), 'law-consultation-ifinder', definition);
  });

  it('looks up users and groups to share with only for someone who may share', async () => {
    const allowed = await drive(route.targets, { user: ADA, query: { q: 'gr' } });
    assert.equal(allowed.statusCode, 200, JSON.stringify(allowed.body));
    assert.ok(allowed.body.users.some(user => user.id === GRACE.id));
    // Signed in, but in no group that grants sharing.
    const dan = { id: 'user-dan', name: 'Dan', groups: ['anonymous'] };
    const refused = await drive(route.targets, { user: dan, query: { q: 'gr' } });
    assert.equal(refused.statusCode, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'USER_WORKFLOW_FORBIDDEN');
  });
});

describe('drafting steps from a description', () => {
  const draftRoute = handlersFor('post', '/api/user-workflows/_draft-steps');
  // Every handler but the last: the checks, the AI acknowledgement and the budget.
  const checks = draftRoute.slice(0, -1);
  const body = workflowId => ({ text: 'Find the documents', workflow: REPORT, workflowId });
  // Carol's group without the right to create workflows; she keeps what is shared with her.
  const withoutCreateRight = () =>
    configCache.setCacheEntry(
      'config/groups.json',
      resolveGroupInheritance({
        groups: {
          engineers: { id: 'engineers', name: 'Engineers', permissions: { apps: ['*'] } },
          authenticated: {
            id: 'authenticated',
            name: 'Authenticated',
            permissions: { apps: ['*'], userWorkflows: true, userWorkflowSharing: true }
          }
        }
      })
    );

  it('lets an editor through sharing draft, without the right to create workflows', async () => {
    const created = await create(ADA);
    await share(ADA, created.id, [{ type: 'user', id: CAROL.id, permission: 'edit' }]);
    withoutCreateRight();
    const passed = await drive(checks, { user: CAROL, body: body(created.id) });
    assert.notEqual(passed.statusCode, 403, JSON.stringify(passed.body));
    assert.equal(passed.body, null);
  });

  it('refuses, before the budget counts, someone who may only use the workflow or names none', async () => {
    const created = await create(ADA);
    await share(ADA, created.id, [{ type: 'user', id: CAROL.id, permission: 'use' }]);
    const other = await create(ADA);
    withoutCreateRight();
    // Only the check: a refusal there never reaches the limiter after it.
    const check = draftRoute.slice(0, draftRoute.length - 2);
    const onlyUse = await drive(check, { user: CAROL, body: body(created.id) });
    assert.equal(onlyUse.statusCode, 403);
    const none = await drive(check, { user: CAROL, body: body(null) });
    assert.equal(none.statusCode, 403);
    // A workflow nobody shared with her confirms nothing.
    const hidden = await drive(check, { user: CAROL, body: body(other.id) });
    assert.equal(hidden.statusCode, 404);
  });
});

describe('drafting a whole workflow in a conversation', () => {
  const draftRoute = handlersFor('post', '/api/user-workflows/_draft');
  // Only the check: a refusal there never reaches the limiter or the model.
  const check = draftRoute.slice(0, draftRoute.length - 2);
  const body = workflowId => ({
    messages: [{ role: 'user', text: 'Find the contracts' }],
    workflow: REPORT,
    workflowId
  });

  it('refuses anonymous callers, OAuth clients and agents before the budget counts', async () => {
    for (const user of [ANONYMOUS, OAUTH_CLIENT, THIRD_PARTY, AGENT]) {
      const res = await drive(check, { user, body: body(null) });
      assert.equal(res.statusCode, 403, `${user.id}: ${JSON.stringify(res.body)}`);
    }
  });

  it('lets someone who may create workflows through, and refuses a bad conversation', async () => {
    const passed = await drive(check, { user: ADA, body: body(null) });
    assert.notEqual(passed.statusCode, 403, JSON.stringify(passed.body));
    assert.equal(passed.body, null);
    const bad = await drive(check, {
      user: ADA,
      body: { messages: [{ role: 'assistant', text: 'Hi' }], workflow: REPORT }
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.code, 'VALIDATION_FAILED');
  });
});

describe('testing a workflow from the editor', () => {
  const testRoute = handlersFor('post', '/api/user-workflows/_test');
  const test = (user, body) => drive(testRoute, { user, body });

  it('runs the unsaved draft for the caller, marked as a test, and saves no workflow', async () => {
    const before = (await drive(route.list, { user: GRACE })).body.items.length;
    const res = await test(GRACE, { workflow: REPORT, initialData: { topic: 'Mice' } });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.body.workflowId, 'unsaved-draft');
    const { executionId } = res.body;
    assert.match(res.headers.location, new RegExp(`/api/workflows/executions/${executionId}$`));
    const engine = getWorkflowEngineV2();
    await engine.settled(executionId);
    const state = await engine.getState(executionId);
    assert.equal(state.status, 'completed');
    assert.equal(state.results.report.text, '# Mice');
    assert.equal(state.data._workflow.test, true);
    const runs = await getExecutionRegistry().getByUser(GRACE.id, {});
    assert.equal(runs.find(run => run.executionId === executionId).source, 'test');
    assert.equal((await drive(route.list, { user: GRACE })).body.items.length, before);
  });

  it('runs the changed steps of a stored workflow for its editors only', async () => {
    const mine = await create(ADA);
    const changed = {
      ...REPORT,
      steps: [REPORT.steps[0], { ...REPORT.steps[1], template: 'New: {{topic}}' }]
    };
    const body = { workflow: changed, workflowId: mine.id, initialData: { topic: 'x' } };
    assert.equal((await test(GRACE, body)).statusCode, 404);
    await share(ADA, mine.id, [{ type: 'user', id: GRACE.id, permission: 'use' }]);
    assert.equal((await test(GRACE, body)).statusCode, 403);
    const res = await test(ADA, body);
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(res.body.workflowId, mine.id);
    const engine = getWorkflowEngineV2();
    await engine.settled(res.body.executionId);
    const state = await engine.getState(res.body.executionId);
    assert.equal(state.results.report.text, 'New: x');
  });

  it('checks the steps as a save and a run do', async () => {
    const tool = await test(ADA, { workflow: withJira('jira:delete') });
    assert.equal(tool.statusCode, 403, JSON.stringify(tool.body));
    const invalid = await test(ADA, { workflow: { ...REPORT, steps: [] } });
    assert.equal(invalid.statusCode, 400);
    assert.equal((await test(ANONYMOUS, { workflow: REPORT })).statusCode, 403);
  });
});

describe('the capability check', () => {
  const settings = userWorkflowSettings({
    userWorkflows: { capabilities: { integrations: [{ id: 'jira', actions: ['search'] }] } }
  });
  const catalog = {
    models: [{ id: 'm1', enabled: true, modelType: 'chat' }],
    installations: [
      { id: 'jira', definition: 'jira', enabled: true },
      { id: 'ihub', definition: 'ihub', enabled: true }
    ]
  };
  const who = (models, integrations) => ({
    id: 'u',
    permissions: { models: new Set(models), integrations: new Set(integrations) }
  });
  const definition = {
    steps: [
      { id: 'start', kind: 'start' },
      { id: 'a', kind: 'agent-step', instructions: 'x', model: 'm1', tools: ['jira:search'] }
    ]
  };

  it('grants what the installation, the owner and the runner all allow', () => {
    const user = who(['*'], ['jira']);
    assert.deepEqual(
      deniedCapabilities(definition, { owner: user, runner: user, settings, catalog }),
      []
    );
  });

  it('names the first side that withholds it', () => {
    const full = who(['*'], ['jira']);
    const reasons = (owner, runner, extra = {}) =>
      deniedCapabilities(definition, { owner, runner, settings, catalog, ...extra }).map(
        entry => `${entry.capability}:${entry.reason}`
      );
    assert.deepEqual(reasons(who([], ['jira']), full), ['model:m1:ownerMayNot']);
    assert.deepEqual(reasons(full, who(['*'], [])), ['integration:jira:search:youMayNot']);
    assert.deepEqual(reasons(null, full), [
      'model:m1:ownerInactive',
      'integration:jira:search:ownerInactive'
    ]);
    assert.deepEqual(reasons(full, full, { ownerStale: true }), [
      'model:m1:ownerStale',
      'integration:jira:search:ownerStale'
    ]);
    const noChoice = userWorkflowSettings({
      userWorkflows: { capabilities: { modelChoice: false } }
    });
    assert.deepEqual(
      deniedCapabilities(definition, {
        owner: full,
        runner: full,
        settings: noChoice,
        catalog
      }).map(entry => entry.reason),
      ['offOnInstallation', 'offOnInstallation']
    );
  });

  it('finds what a personal workflow may never hold', () => {
    const problems = structuralProblems(
      {
        steps: [
          { id: 'a', kind: 'agent-step', instructions: 'x', tools: ['ihub:ask_user', 'jira'] },
          { id: 'b', kind: 'action', action: 'http.request' }
        ]
      },
      catalog
    );
    assert.deepEqual(
      problems.map(problem => `${problem.stepId}.${problem.field}`),
      ['a.tools', 'a.tools', 'b.action']
    );
  });
});

describe('a finished plan saved as a personal workflow', () => {
  const RUN_ID = 'wf-plan-1';
  let state;
  let record;

  async function fromPlanRoutes() {
    const { buildPlanDefinition, checkModelPlan, planContextOf, planToolGrantOf } =
      await import('../services/agents/planMode.js');
    const agent = {
      id: `agt_${'b'.repeat(32)}`,
      content: {
        name: 'Scout',
        goal: 'Find tickets',
        instructions: 'Be brief.',
        mode: 'planned',
        planApproval: { required: true },
        tools: { integrations: [{ id: 'jira', actions: ['search'] }] }
      }
    };
    const checked = checkModelPlan(
      {
        doneCriteria: ['Lists the open tickets'],
        steps: [
          {
            id: 'find',
            title: 'Find tickets',
            kind: 'agent',
            instructions: 'Search',
            tools: ['jira']
          },
          {
            id: 'write',
            title: 'Write it up',
            kind: 'agent',
            instructions: 'Write',
            uses: ['find']
          }
        ]
      },
      { grant: planToolGrantOf(agent.content.tools) }
    );
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    const context = planContextOf({ agent, plan: checked.plan, modelId: 'house-model' });
    record = {
      definition: buildPlanDefinition(checked.plan, context, { name: 'Scout' }),
      source: { locked: false },
      revision: 1
    };
    state = { engine: 'v2', status: 'completed', data: { _workflow: { startedBy: ADA.id } } };
    const engine = { getState: async id => (id === RUN_ID ? state : null) };
    const definitions = { get: async () => record };
    return captureRoutes(app =>
      registerUserWorkflowRoutes(app, {
        workflowEngineV2: engine,
        workflowDefinitions: definitions
      })
    ).find(entry => entry.method === 'post' && entry.routePath.endsWith('/_from-plan')).handlers;
  }

  it('creates a workflow of the plan without its approval, owned by the person who ran it', async () => {
    const handlers = await fromPlanRoutes();
    const res = await drive(handlers, {
      user: ADA,
      body: { runId: RUN_ID, name: 'Ticket digest' }
    });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.match(res.headers.location, /\/api\/user-workflows\/uwf_/);
    assert.equal(res.body.ownerId, ADA.id);
    assert.deepEqual(res.body.name, { en: 'Ticket digest' });
    const steps = res.body.workflow.steps;
    assert.deepEqual(
      steps.map(step => step.id),
      ['start', 'find', 'write', 'plan-check']
    );
    assert.ok(steps.every(step => step.system === undefined));
    const stored = await getUserWorkflowRepository().get(res.body.id);
    assert.deepEqual(stored.copiedFrom, { scope: 'run', id: RUN_ID });
  });

  it('refuses a run of someone else as unknown, and a run that did not finish or follows a workflow', async () => {
    const handlers = await fromPlanRoutes();
    const other = await drive(handlers, { user: GRACE, body: { runId: RUN_ID } });
    assert.equal(other.statusCode, 404);
    assert.equal(
      (await drive(handlers, { user: ADA, body: { runId: 'wf-nope' } })).statusCode,
      404
    );
    state.status = 'running';
    const running = await drive(handlers, { user: ADA, body: { runId: RUN_ID } });
    assert.equal(running.statusCode, 400);
    assert.match(running.body.detail, /finished/);
    state.status = 'completed';
    record.source.locked = true;
    const fixed = await drive(handlers, { user: ADA, body: { runId: RUN_ID } });
    assert.equal(fixed.statusCode, 400);
    assert.match(fixed.body.detail, /follows a workflow/);
  });

  it('holds the plan to what a personal workflow may use', async () => {
    const handlers = await fromPlanRoutes();
    setGroups({ adaJira: false });
    const res = await drive(handlers, { user: ADA, body: { runId: RUN_ID } });
    assert.equal(res.statusCode, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'USER_WORKFLOW_CAPABILITY_DENIED');
  });
});
