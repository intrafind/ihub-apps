// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Workflows that run by themselves: schedules and webhooks that act as their
 * owner (`services/workflow/triggers/`).
 *
 * Driven through the real personal workflow routes over a filesystem storage
 * provider, the real trigger store, the real TriggerManager and the version 2
 * engine. What is pinned here:
 *
 *  - a triggered run acts as the trigger's owner, never as `system`, and is
 *    registered under the owner (their My runs);
 *  - only the owner of a personal workflow, with the permission
 *    `userWorkflowTriggers`, sets its triggers; a schedule respects the
 *    shortest interval an admin allows;
 *  - a webhook's secret is minted by the server, shown once and never read back;
 *  - a trigger pauses when its owner may no longer run the workflow, says why,
 *    and resumes by itself; an admin's pause holds until an admin resumes it;
 *  - the webhook calls of a personal workflow are capped per hour;
 *  - a hand-over or a delete takes the triggers with it;
 *  - an admin workflow's trigger is stamped with the admin who sets it, keeps
 *    its secret across saves, and never shows it.
 *
 * Run: node --test server/tests/workflow-triggers.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-workflow-triggers-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: tokenStorageService } = await import('../services/TokenStorageService.js');
tokenStorageService.encryptionKey = 'ab'.repeat(32);

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { locateConfigFile } = await import('../utils/configFileLocation.js');
const { default: registerUserWorkflowRoutes } = await import('../routes/userWorkflowRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { getExecutionRegistry } = await import('../services/workflow/ExecutionRegistry.js');
const { getTriggerManager, resetTriggerManager } =
  await import('../services/workflow/triggers/TriggerManager.js');
const { getWorkflowTriggerStore } = await import('../services/workflow/triggers/triggerStore.js');
const { adminTriggerRunner, SYSTEM_TRIGGER_USER } =
  await import('../services/workflow/triggers/triggerRunner.js');
const { adminTriggersToStore, triggerView, withTriggerViews, triggerChanges } =
  await import('../services/workflow/triggers/workflowTriggers.js');
const { sealTriggerOwner, setOwnerSealKeyForTests } =
  await import('../services/workflow/triggers/ownerSeal.js');
const { forgetAdminTriggerOwner, syncSavedTriggers } =
  await import('../services/workflow/triggers/adminTriggers.js');
const { withoutReservedKeys } = await import('../services/workflow/triggers/webhookCalls.js');
const { openWebhookSecret } = await import('../services/workflow/triggers/webhookSecrets.js');
const { getUserWorkflowRepository } =
  await import('../services/userWorkflows/UserWorkflowRepository.js');
const { triggerRowOf } = await import('../routes/admin/workflowTriggers.js');
const { WorkflowTriggerSource } = await import('../services/scheduler/workflowTriggerSource.js');
const { _resetForTest, tryAcquireSchedulerLock, releaseSchedulerLock } =
  await import('../services/workflow/triggers/schedulerLock.js');

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated'] };
const ROOT = { id: 'user-root', name: 'Root', isAdmin: true, groups: ['admins'] };

const lockPath = path.join(baseDir, 'scheduler.lock');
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
  create: handlersFor('post', '/api/user-workflows'),
  settings: handlersFor('get', '/api/user-workflows/settings'),
  shares: handlersFor('put', '/api/user-workflows/:workflowId/shares'),
  owner: handlersFor('put', '/api/user-workflows/:workflowId/owner'),
  remove: handlersFor('delete', '/api/user-workflows/:workflowId'),
  triggers: handlersFor('get', '/api/user-workflows/:workflowId/triggers'),
  setTriggers: handlersFor('put', '/api/user-workflows/:workflowId/triggers'),
  newSecret: handlersFor('post', '/api/user-workflows/:workflowId/triggers/:triggerId/_new-secret'),
  update: handlersFor('put', '/api/user-workflows/:workflowId')
};

/** The installation key the owner seals are made with here. */
const SEAL_KEY = 'ab'.repeat(32);

/** Start, then a report from the input: runs without a model. */
const REPORT = Object.freeze({
  name: { en: 'Weekly report' },
  description: { en: 'Writes the weekly report' },
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: false } } },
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

const DAILY = { id: 'daily', type: 'schedule', cron: '0 7 * * *', timezone: 'Europe/Berlin' };
const HOOK = { id: 'hook', type: 'webhook' };

async function create(user) {
  const res = await drive(route.create, { user, body: { workflow: REPORT } });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res.body;
}

function setTriggers(user, workflowId, triggers) {
  return drive(route.setTriggers, { user, params: { workflowId }, body: { triggers } });
}

function setGroups({ triggers = true } = {}) {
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
            workflows: ['*'],
            adminAccess: true,
            userWorkflows: true,
            userWorkflowSharing: true,
            userWorkflowTriggers: true
          }
        },
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          inherits: ['anonymous'],
          permissions: {
            apps: ['*'],
            models: ['*'],
            workflows: ['*'],
            userWorkflows: true,
            userWorkflowSharing: true,
            userWorkflowTriggers: triggers
          }
        },
        anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
      }
    })
  );
}

async function writeUsers(active = true) {
  const users = {};
  for (const user of [ADA, GRACE, ROOT]) {
    users[user.id] = {
      ...user,
      username: user.id.replace('user-', ''),
      active: user === ADA ? active : true,
      authMethods: ['local'],
      internalGroups: user.groups
    };
  }
  const usersFile = path.join(baseDir, 'users.json');
  await fs.writeFile(usersFile, JSON.stringify({ users }), 'utf8');
  configCache.setCacheEntry(locateConfigFile(usersFile).cacheKey, { users, metadata: {} });
  return usersFile;
}

const { getWorkflowEngineV2 } = await import('../services/workflow/v2/engine.js');

/** A TriggerManager that fires here: an engine attached, unattended runs not paused. */
function manager() {
  const triggers = getTriggerManager();
  triggers.engine = getWorkflowEngineV2();
  triggers.readPause = async () => ({ paused: false });
  triggers.workflowLoader = async () => [];
  return triggers;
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
    aiAcknowledgement: { enabled: false },
    auth: { mode: 'local' },
    userWorkflows: { triggers: { minIntervalMinutes: 60, webhookRunsPerHour: 2 } }
  };
  configCache.setCacheEntry('config/platform.json', platform);
  configCache.setCacheEntry('config/models.json', [
    { id: 'house-model', enabled: true, modelType: 'chat' }
  ]);
  _resetForTest();
  assert.equal(tryAcquireSchedulerLock({ lockPath }), true);
  setOwnerSealKeyForTests(SEAL_KEY);
});

after(async () => {
  setOwnerSealKeyForTests(null);
  resetTriggerManager();
  releaseSchedulerLock({ lockPath });
  _resetForTest();
  await shutdownStorageBootstrap();
  await flushAuditLog();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(async () => {
  configCache.setCacheEntry('config/features.json', { workflows: true, userWorkflows: true });
  setGroups();
  await writeUsers();
});

describe('the triggers of a personal workflow', () => {
  it('are set by the owner with the permission, and say so in the settings', async () => {
    const mine = await create(ADA);
    const settings = await drive(route.settings, { user: ADA });
    assert.equal(settings.body.canSetTriggers, true);
    assert.deepEqual(settings.body.triggers, { minIntervalMinutes: 60, webhookRunsPerHour: 2 });

    const res = await setTriggers(ADA, mine.id, [DAILY, HOOK]);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const [daily, hook] = res.body.items;
    assert.equal(daily.cron, '0 7 * * *');
    assert.deepEqual(daily.owner, { id: ADA.id, name: ADA.name });
    assert.equal(hook.hasSecret, false, 'a new webhook has no secret yet');

    // The scheduler finds the schedule without reading the workflow.
    const states = await getWorkflowTriggerStore().list({ workflowId: mine.id });
    const schedule = states.find(state => state.triggerId === 'daily');
    assert.equal(schedule.personal, true);
    assert.equal(schedule.cron, '0 7 * * *');
    assert.equal(schedule.ownerId, ADA.id);
  });

  it('two saves at once leave the scheduler with the triggers written last', async () => {
    const mine = await create(ADA);
    const seven = { ...DAILY, cron: '0 7 * * *' };
    const nine = { ...DAILY, cron: '0 9 * * *' };
    const [first, second] = await Promise.all([
      setTriggers(ADA, mine.id, [seven]),
      setTriggers(ADA, mine.id, [nine])
    ]);
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    const stored = (await getUserWorkflowRepository().get(mine.id)).triggers;
    const states = await getWorkflowTriggerStore().list({ workflowId: mine.id });
    assert.equal(states.find(state => state.triggerId === 'daily').cron, stored[0].cron);
  });

  it('refuses a caller without the permission, and anyone but the owner', async () => {
    const mine = await create(ADA);
    setGroups({ triggers: false });
    const refused = await setTriggers(ADA, mine.id, [DAILY]);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'WORKFLOW_TRIGGER_NOT_ALLOWED');
    assert.equal((await setTriggers(ADA, mine.id, [])).statusCode, 200, 'removing needs no right');

    setGroups();
    await drive(route.shares, {
      user: ADA,
      params: { workflowId: mine.id },
      body: { shares: [{ type: 'user', id: GRACE.id, permission: 'edit' }] }
    });
    const editor = await setTriggers(GRACE, mine.id, [DAILY]);
    assert.equal(editor.statusCode, 403, 'an editor never sets what runs as the owner');
    assert.equal(editor.body.code, 'WORKFLOW_TRIGGER_NOT_ALLOWED');
  });

  it('refuses a schedule that runs more often than an admin allows', async () => {
    const mine = await create(ADA);
    const res = await setTriggers(ADA, mine.id, [
      { id: 'often', type: 'schedule', cron: '*/15 * * * *' }
    ]);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'WORKFLOW_TRIGGER_TOO_OFTEN');
    assert.equal(res.body.details.minIntervalMinutes, 60);
  });

  it('mints a webhook secret once and never shows it again', async () => {
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [HOOK]);
    const minted = await drive(route.newSecret, {
      user: ADA,
      params: { workflowId: mine.id, triggerId: 'hook' }
    });
    assert.equal(minted.statusCode, 200);
    assert.ok(minted.body.secret.length >= 16);

    const listed = await drive(route.triggers, { user: ADA, params: { workflowId: mine.id } });
    assert.equal(listed.body.items[0].hasSecret, true);
    assert.equal(JSON.stringify(listed.body).includes(minted.body.secret), false);

    // A save that sends no secret keeps it.
    await setTriggers(ADA, mine.id, [{ ...HOOK, secret: 'sent-by-a-client-0000' }]);
    const ref = await getTriggerManager().resolveWebhook(mine.id, 'hook');
    assert.equal(ref.trigger.config.secret, minted.body.secret);
    assert.equal(ref.personal, true);
  });

  it('runs as its owner and lands on their runs', async () => {
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [DAILY]);
    const fired = await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
    assert.equal(fired.fired, true, JSON.stringify(fired));
    const execution = await getExecutionRegistry().get(fired.executionId);
    assert.equal(execution.userId, ADA.id);
    assert.equal(execution.source, 'schedule');
    const state = await getWorkflowTriggerStore().get(mine.id, 'daily');
    assert.equal(state.lastOutcome, 'started');
    assert.equal(state.lastRunId, fired.executionId);
  });

  it('tells the engine that a schedule started the run, and not when a person starts it by hand', async () => {
    const states = getWorkflowEngineV2().stateManager;
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [DAILY]);
    const fired = await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
    assert.equal(fired.fired, true, JSON.stringify(fired));
    const byTrigger = await states.get(fired.executionId);
    assert.equal(byTrigger.data._workflow.triggeredBy, 'schedule');
    assert.equal(byTrigger.job, false, 'a triggered run is not an interactive job');

    const byHand = await manager().fireTrigger(
      mine.id,
      { id: 'daily', type: 'schedule' },
      { user: ADA }
    );
    assert.equal(byHand.fired, true, JSON.stringify(byHand));
    const started = await states.get(byHand.executionId);
    assert.equal(started.data._workflow.triggeredBy, undefined);
  });

  it('runs in the language of the installation, unless the call names one', async () => {
    const states = getWorkflowEngineV2().stateManager;
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [DAILY, HOOK]);
    const languageOf = async trigger => {
      const fired = await manager().fireTrigger(mine.id, trigger);
      return (await states.get(fired.executionId)).data.language;
    };
    const getPlatform = configCache.getPlatform;
    configCache.getPlatform = () => ({ ...getPlatform.call(configCache), defaultLanguage: 'de' });
    try {
      assert.equal(await languageOf({ id: 'daily', type: 'schedule' }), 'de');
      assert.equal(
        await languageOf({ id: 'hook', type: 'webhook', initialData: { language: 'en' } }),
        'en'
      );
    } finally {
      configCache.getPlatform = getPlatform;
    }
  });

  it('changes other systems without asking only when its owner said so, and never by hand', async () => {
    const states = getWorkflowEngineV2().stateManager;
    const mine = await create(ADA);
    const fire = options =>
      manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' }, options);
    const waivedBy = async fired =>
      (await states.get(fired.executionId)).data._workflow.withoutAsking;

    await setTriggers(ADA, mine.id, [DAILY]);
    assert.equal(await waivedBy(await fire()), undefined, 'off by default');

    const res = await setTriggers(ADA, mine.id, [{ ...DAILY, withoutAsking: true }]);
    assert.equal(res.body.items[0].withoutAsking, true);
    assert.equal(await waivedBy(await fire()), true);
    assert.equal(await waivedBy(await fire({ user: ADA })), undefined, 'a person is there');

    const wrong = await setTriggers(ADA, mine.id, [{ ...DAILY, withoutAsking: 'yes' }]);
    assert.equal(wrong.statusCode, 400);
  });

  it('hands the engine an owner without admin rights, and a person who starts it by hand with them', async () => {
    const { actorSnapshot, resolveExecutionActor } =
      await import('../services/workflow/executionActor.js');
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [DAILY]);
    const { engineForWorkflow } = await import('../services/workflow/startWorkflow.js');
    const started = [];
    const engine = engineForWorkflow({ schemaVersion: 2 });
    const start = engine.start;
    engine.start = async (_workflow, _data, options) => {
      started.push(options.user);
      return null;
    };
    try {
      await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
      await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' }, { user: ROOT });
    } finally {
      engine.start = start;
    }
    // The manager removes them itself.
    assert.equal(started[0].id, ADA.id);
    assert.equal(started[0].adminRightsRemoved, true);
    assert.equal(started[1].isAdmin, true);
    assert.equal(started[1].adminRightsRemoved, undefined);
    // What the engine keeps for the time after an answer says so as well.
    const kept = actorSnapshot({ ...ROOT, isAdmin: false, adminRightsRemoved: true });
    const rebuilt = resolveExecutionActor(kept);
    assert.equal(rebuilt.ok, true);
    assert.equal(rebuilt.user.isAdmin, false);
    assert.equal(rebuilt.user.permissions.adminAccess, false);
    assert.equal(actorSnapshot(ROOT).adminRightsRemoved, undefined);
  });

  it('pauses when its owner may no longer let it run, says why, and resumes by itself', async () => {
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [DAILY]);
    setGroups({ triggers: false });
    const refused = await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
    assert.equal(refused.paused, true);
    assert.equal(refused.reason, 'not_allowed');
    const listed = await drive(route.triggers, { user: ADA, params: { workflowId: mine.id } });
    assert.equal(listed.body.items[0].paused.reason, 'not_allowed');

    await writeUsers(false);
    setGroups();
    const inactive = await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
    assert.equal(inactive.reason, 'owner_inactive');

    await writeUsers(true);
    const again = await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
    assert.equal(again.fired, true);
    assert.equal((await getWorkflowTriggerStore().get(mine.id, 'daily')).paused, null);
  });

  it("holds an admin's pause until an admin resumes it", async () => {
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [DAILY]);
    const store = getWorkflowTriggerStore();
    await store.setPaused(mine.id, 'daily', true, { actor: ROOT });
    const paused = await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
    assert.equal(paused.reason, 'admin');
    // A save of the owner does not lift it.
    await setTriggers(ADA, mine.id, [DAILY]);
    assert.equal((await store.get(mine.id, 'daily')).paused.reason, 'admin');
    await store.setPaused(mine.id, 'daily', false, { actor: ROOT });
    assert.equal(
      (await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' })).fired,
      true
    );
  });

  it('caps the webhook calls of an hour', async () => {
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [HOOK]);
    const store = getWorkflowTriggerStore();
    assert.equal((await store.countWebhookCall(mine.id, 'hook', 2)).allowed, true);
    assert.equal((await store.countWebhookCall(mine.id, 'hook', 2)).allowed, true);
    const refused = await store.countWebhookCall(mine.id, 'hook', 2);
    assert.equal(refused.allowed, false);
    assert.equal(refused.count, 2);
    assert.ok(refused.retryAfterSeconds > 0 && refused.retryAfterSeconds <= 3600);
    // A call that started no run gives its count back.
    await store.releaseWebhookCall(mine.id, 'hook');
    assert.equal((await store.countWebhookCall(mine.id, 'hook', 2)).allowed, true);
    // 0 means no limit.
    assert.equal((await store.countWebhookCall(mine.id, 'hook', 0)).allowed, true);
  });

  it('pause when someone else changes the steps, until the owner saves', async () => {
    const mine = await create(ADA);
    await drive(route.shares, {
      user: ADA,
      params: { workflowId: mine.id },
      body: { shares: [{ type: 'user', id: GRACE.id, permission: 'edit' }] }
    });
    await setTriggers(ADA, mine.id, [DAILY]);
    const record = await getUserWorkflowRepository().get(mine.id);
    const changed = {
      ...REPORT,
      steps: REPORT.steps.map(step =>
        step.id === 'report' ? { ...step, template: '# {{topic}} (edited)' } : step
      )
    };
    const saved = await drive(route.update, {
      user: GRACE,
      params: { workflowId: mine.id },
      body: { workflow: changed, expectedRevision: record.revision }
    });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    const store = getWorkflowTriggerStore();
    assert.equal((await store.get(mine.id, 'daily')).paused.reason, 'changed_by_editor');
    const held = await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' });
    assert.equal(held.reason, 'changed_by_editor', 'no fire lifts it');

    await setTriggers(ADA, mine.id, [DAILY]);
    assert.equal((await store.get(mine.id, 'daily')).paused, null, "the owner's save lifts it");
    assert.equal(
      (await manager().fireTrigger(mine.id, { id: 'daily', type: 'schedule' })).fired,
      true
    );
  });

  it('go with a hand-over and with a delete', async () => {
    const mine = await create(ADA);
    await setTriggers(ADA, mine.id, [DAILY]);
    const handed = await drive(route.owner, {
      user: ADA,
      params: { workflowId: mine.id },
      body: { ownerId: GRACE.id }
    });
    assert.equal(handed.statusCode, 200, JSON.stringify(handed.body));
    assert.deepEqual(await getWorkflowTriggerStore().list({ workflowId: mine.id }), []);
    const listed = await drive(route.triggers, { user: GRACE, params: { workflowId: mine.id } });
    assert.deepEqual(listed.body.items, []);

    const other = await create(ADA);
    await setTriggers(ADA, other.id, [DAILY]);
    await drive(route.remove, { user: ADA, params: { workflowId: other.id } });
    assert.deepEqual(await getWorkflowTriggerStore().list({ workflowId: other.id }), []);
  });

  it('reach the scheduler, which fires them', async () => {
    const fired = [];
    const now = Date.parse('2026-12-17T05:59:30Z');
    const source = new WorkflowTriggerSource({
      getWorkflows: () => ({ data: [], etag: 'x' }),
      isEnabled: () => true,
      fireHeld: async () => 0,
      fire: async (workflowId, trigger) => fired.push([workflowId, trigger.id]),
      getPersonal: async () => ({
        items: [{ workflowId: 'uwf_abc', triggers: [{ ...DAILY }] }],
        generation: 1
      }),
      storeGeneration: async () => 1
    });
    await source.rebuild({ now });
    await source.runDue({ now });
    assert.equal(source.describe().length, 1);
    // 07:00 in Berlin is 06:00 UTC.
    await source.runDue({ now: Date.parse('2026-12-17T06:00:05Z') });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fired, [['uwf_abc', 'daily']]);
  });
});

describe('the triggers of an admin workflow', () => {
  const admin = { ...ROOT, username: 'root', authMode: 'local' };

  const sealed = (owner, triggerId, workflowId = 'report') =>
    sealTriggerOwner(owner, workflowId, triggerId);

  it('are stamped with the admin who sets them and keep their secret', () => {
    const oldAdmin = { userId: 'old-admin', capturedAt: '2026-01-01T00:00:00.000Z' };
    const stored = [
      { id: 'hook', type: 'webhook', secret: 'a'.repeat(32), owner: sealed(oldAdmin, 'hook') },
      { id: 'daily', type: 'schedule', cron: '0 7 * * *', owner: sealed(oldAdmin, 'daily') }
    ];
    const saved = adminTriggersToStore(
      [
        { id: 'hook', type: 'webhook', hasSecret: true, owner: { id: 'someone-else' } },
        { id: 'daily', type: 'schedule', cron: '0 8 * * *' },
        { id: 'new', type: 'schedule', cron: '0 9 * * 1' }
      ],
      stored,
      admin,
      'report'
    );
    assert.notEqual(saved[0].secret, 'a'.repeat(32), 'a clear secret is encrypted by a save');
    assert.equal(openWebhookSecret(saved[0].secret), 'a'.repeat(32), 'the stored secret stays');
    assert.equal(saved[0].owner.userId, 'old-admin', 'an unchanged trigger keeps its owner');
    assert.equal(saved[0].hasSecret, undefined);
    assert.equal(saved[1].owner.userId, ROOT.id, 'a changed trigger runs as the saving admin');
    assert.equal(saved[2].owner.userId, ROOT.id);
    assert.match(saved[2].owner.mac, /^[0-9a-f]{64}$/, 'the owner is sealed');
    assert.deepEqual(
      triggerChanges(stored, saved).changed.map(item => item.id),
      ['daily']
    );
  });

  it('belong to the admin who lets their runs change other systems without asking', () => {
    const oldAdmin = { userId: 'old-admin', capturedAt: '2026-01-01T00:00:00.000Z' };
    const daily = { id: 'daily', type: 'schedule', cron: '0 7 * * *' };
    const [saved] = adminTriggersToStore(
      [{ ...daily, withoutAsking: true }],
      [{ ...daily, owner: sealed(oldAdmin, 'daily') }],
      admin,
      'report'
    );
    assert.equal(saved.withoutAsking, true);
    assert.equal(saved.owner.userId, ROOT.id, 'nobody waives the question for another person');
  });

  it('make a content admin who saves the owner of every trigger, also an unchanged one', () => {
    const oldAdmin = { userId: 'old-admin', capturedAt: '2026-01-01T00:00:00.000Z' };
    const editor = {
      id: 'user-editor',
      name: 'Editor',
      isAdmin: false,
      isContentAdmin: true,
      groups: ['content-admins'],
      authMode: 'local'
    };
    const stored = [
      { id: 'hook', type: 'webhook', secret: 'a'.repeat(32), owner: sealed(oldAdmin, 'hook') }
    ];
    const [saved] = adminTriggersToStore(
      [{ id: 'hook', type: 'webhook', hasSecret: true }],
      stored,
      editor,
      'report'
    );
    assert.equal(saved.owner.userId, editor.id, 'the steps the editor changed run as the editor');
    assert.equal(openWebhookSecret(saved.secret), 'a'.repeat(32), 'the secret stays');
  });

  it('take a new snapshot of the same admin on a save, and trust no unsealed owner', () => {
    const before = sealed(
      { userId: ROOT.id, name: ROOT.name, groups: [], capturedAt: '2026-01-01T00:00:00.000Z' },
      'daily'
    );
    const trigger = { id: 'daily', type: 'schedule', cron: '0 7 * * *' };
    const [again] = adminTriggersToStore(
      [trigger],
      [{ ...trigger, owner: before }],
      admin,
      'report'
    );
    assert.notEqual(again.owner.capturedAt, before.capturedAt, 'the same admin restamps it');
    assert.deepEqual(again.owner.groups, admin.groups);

    // An owner that came in the file (a marketplace item, a hand edit) is not kept.
    const forged = { userId: 'x', authMode: 'oidc', groups: ['admins'] };
    const [taken] = adminTriggersToStore(
      [trigger],
      [{ ...trigger, owner: forged }],
      admin,
      'report'
    );
    assert.equal(taken.owner.userId, ROOT.id);
  });

  it('never show a secret', () => {
    const view = triggerView(
      {
        id: 'hook',
        type: 'webhook',
        secret: 'b'.repeat(32),
        owner: sealed({ userId: ROOT.id, name: ROOT.name }, 'hook')
      },
      'report'
    );
    assert.deepEqual(view, {
      id: 'hook',
      type: 'webhook',
      hasSecret: true,
      owner: { id: ROOT.id, name: ROOT.name }
    });
    assert.equal(
      JSON.stringify(
        withTriggerViews({ id: 'w', triggers: [{ type: 'webhook', secret: 'c'.repeat(20) }] })
      ).includes('ccc'),
      false
    );
  });

  it('run as their owner, pause when the owner cannot run the workflow, and as system without one', () => {
    const workflow = { id: 'report', allowedGroups: ['*'] };
    const owner = sealed({ userId: ROOT.id, name: ROOT.name, authMode: 'local' }, 'daily');
    const resolved = adminTriggerRunner(
      workflow,
      { id: 'daily', type: 'schedule', owner },
      {
        platform,
        resolve: () => ({ ok: true, user: { ...ROOT, permissions: { adminAccess: true } } })
      }
    );
    assert.equal(resolved.ok, true);
    assert.equal(resolved.user.id, ROOT.id);

    const gone = adminTriggerRunner(
      workflow,
      { id: 'daily', type: 'schedule', owner },
      { platform, resolve: () => ({ ok: false, action: 'disable' }) }
    );
    assert.deepEqual(gone, {
      ok: false,
      pause: 'owner_inactive',
      owner: { id: ROOT.id, name: ROOT.name }
    });

    const noAccess = adminTriggerRunner(
      workflow,
      { id: 'daily', type: 'schedule', owner },
      {
        platform,
        resolve: () => ({
          ok: true,
          user: { id: 'u', groups: [], permissions: { workflows: new Set() } }
        })
      }
    );
    assert.equal(noAccess.pause, 'owner_no_access');

    const legacy = adminTriggerRunner(workflow, { id: 'daily', type: 'schedule' });
    assert.equal(legacy.user.id, SYSTEM_TRIGGER_USER.id);
  });

  it('run an owner that was not sealed here as system, never as the owner it names', () => {
    const workflow = { id: 'report', allowedGroups: ['*'] };
    const forged = { userId: 'x', authMode: 'oidc', groups: ['admins'] };
    const resolve = () => assert.fail('an unsealed owner is never resolved');
    for (const owner of [
      forged,
      { ...forged, mac: '0'.repeat(64) },
      sealed(forged, 'other-trigger'),
      sealed(forged, 'daily', 'other-workflow')
    ]) {
      const runner = adminTriggerRunner(
        workflow,
        { id: 'daily', type: 'schedule', owner },
        { platform, resolve }
      );
      assert.equal(runner.user.id, SYSTEM_TRIGGER_USER.id);
      assert.equal(runner.owner, null);
    }
  });

  it("keep an identity provider admin's snapshot current from their sign-ins", async () => {
    const workflow = { id: 'report', allowedGroups: ['*'] };
    const now = Date.parse('2026-12-17T08:00:00Z');
    const owner = sealed(
      {
        userId: 'oidc-admin',
        name: 'Oidc Admin',
        authMode: 'oidc',
        groups: ['admins'],
        capturedAt: '2026-10-01T00:00:00.000Z'
      },
      'daily'
    );
    const trigger = { id: 'daily', type: 'schedule', owner };
    let groupsSeen = null;
    const resolve = ({ owner: snapshot }) => {
      groupsSeen = snapshot.groups;
      return { ok: true, user: { id: 'oidc-admin', groups: snapshot.groups, isAdmin: true } };
    };
    const stale = adminTriggerRunner(workflow, trigger, { platform, now, resolve });
    assert.equal(stale.pause, 'owner_inactive', 'a snapshot older than 30 days pauses');

    const store = getWorkflowTriggerStore();
    await store.syncWorkflow(
      { id: 'report', triggers: [trigger] },
      { personal: false, ownerOf: () => ({ id: 'oidc-admin', name: 'Oidc Admin' }) }
    );
    const user = { id: 'oidc-admin', groups: ['admins', 'editors'], authMode: 'oidc' };
    assert.equal(await store.noteOwnerSeen(user, { now: now - 60_000 }), 1);
    const state = await store.get('report', 'daily');
    const fresh = adminTriggerRunner(workflow, trigger, { state, platform, now, resolve });
    assert.equal(fresh.ok, true, JSON.stringify(fresh));
    assert.deepEqual(groupsSeen, ['admins', 'editors'], 'the groups of the last request count');
    await store.removeWorkflow('report');
  });

  it('keep nothing of a deleted owner, and start nothing until an admin saves them', async () => {
    const owner = sealed({ userId: GRACE.id, name: GRACE.name, email: 'g@example.com' }, 'daily');
    const files = [
      {
        path: 'workflows/report.json',
        data: { id: 'report', triggers: [{ id: 'daily', type: 'schedule', owner }] }
      },
      { path: 'workflows/other.json', data: { id: 'other', triggers: [] } }
    ];
    const written = [];
    const configStoreStub = {
      listDocuments: async () => files,
      writeJson: async (file, data) => written.push([file, data])
    };
    assert.equal(await forgetAdminTriggerOwner(GRACE.id, { store: configStoreStub }), 1);
    assert.equal(written.length, 1);
    const [, data] = written[0];
    assert.deepEqual(Object.keys(data.triggers[0].owner), ['removedAt']);
    assert.equal(JSON.stringify(data).includes(GRACE.name), false);

    const runner = adminTriggerRunner({ id: 'report' }, data.triggers[0], { platform });
    assert.deepEqual(runner, { ok: false, pause: 'owner_inactive', owner: null });

    // A fire that starts nothing files a new state under nobody.
    const store = getWorkflowTriggerStore();
    await store.recordFire('report', 'daily', {
      outcome: 'paused',
      kind: 'schedule',
      pause: { reason: 'owner_inactive' },
      owner: { id: GRACE.id, name: GRACE.name }
    });
    const state = await store.get('report', 'daily');
    assert.equal(state.ownerId, 'system');
    assert.equal(state.ownerName, null);
    await store.removeWorkflow('report');
  });

  it('show in the admin list with owner, next run and last outcome', () => {
    const row = triggerRowOf({
      workflow: { id: 'report', name: { en: 'Report' } },
      trigger: { id: 'daily', type: 'schedule', cron: '0 7 * * *', timezone: 'UTC' },
      state: { paused: null, lastOutcome: 'started', lastFiredAt: '2026-12-16T07:00:00.000Z' },
      owner: { id: ROOT.id, name: ROOT.name },
      personal: false,
      now: Date.parse('2026-12-17T05:00:00Z')
    });
    assert.equal(row.nextRun, '2026-12-17T07:00:00.000Z');
    assert.equal(row.lastOutcome, 'started');
    const paused = triggerRowOf({
      workflow: { id: 'report', name: 'Report' },
      trigger: { id: 'daily', type: 'schedule', cron: '0 7 * * *' },
      state: { paused: { reason: 'admin' } },
      owner: null,
      personal: false
    });
    assert.equal(paused.nextRun, null, 'a paused trigger has no next run');
  });
});

describe('bringing the trigger store in step after a save', () => {
  it('tries a failed write again, and says when it still fails', async () => {
    let calls = 0;
    const flaky = {
      syncWorkflow: async () => {
        calls += 1;
        if (calls < 3) throw new Error('storage busy');
      }
    };
    const workflow = { id: 'report', triggers: [] };
    assert.equal(
      await syncSavedTriggers(workflow, { personal: false, ownerOf: () => null, store: flaky }),
      true
    );
    assert.equal(calls, 3);
    const broken = {
      syncWorkflow: async () => {
        throw new Error('storage down');
      }
    };
    assert.equal(
      await syncSavedTriggers(workflow, { personal: false, ownerOf: () => null, store: broken }),
      false
    );
  });
});

describe('the body of a webhook', () => {
  it('loses its top-level keys that start with _, which the engine keeps for itself', () => {
    assert.deepEqual(
      withoutReservedKeys({ topic: 'x', _workflowDefinition: {}, _workflow: { startedBy: 'a' } }),
      { topic: 'x' }
    );
    assert.deepEqual(withoutReservedKeys({ nested: { _kept: 1 } }), { nested: { _kept: 1 } });
    assert.deepEqual(withoutReservedKeys([1, 2]), [1, 2]);
    assert.equal(withoutReservedKeys('text'), 'text');
  });
});
