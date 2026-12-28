// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `/api/admin/limits`: every installation-wide limit and retention period of
 * Admin → Platform → Limits & retention, from `services/limits/limitCatalog.js`.
 *
 * Pinned here: values stay at the keys the features read (nothing moves);
 * "no limit" and "keep forever" are read and written per field (`0`, absent),
 * never as a number the admin types; `null` restores the built-in default; a
 * write at the current path drops an older legacy key; read-only and unknown
 * ids, fractions and values outside the range are refused with 400; a stale
 * `If-Match` with 412.
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from './helpers/runHandler.js';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-limits-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes, parseLimitsPatch } = await import('../routes/admin/limits.js');
const { adminAuth } = await import('../middleware/adminAuth.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: configCache } = await import('../configCache.js');
const { LIMIT_FIELDS } = await import('../services/limits/limitCatalog.js');

function captureRoutes(register) {
  const routes = [];
  const record =
    method =>
    (routePath, ...handlers) =>
      routes.push({ method, routePath, handlers });
  register({
    get: record('get'),
    put: record('put'),
    patch: record('patch'),
    use: () => {}
  });
  return routes;
}

const routes = captureRoutes(registerRoutes);

function route(method) {
  const found = routes.find(
    entry => entry.method === method && entry.routePath.endsWith('/api/admin/limits')
  );
  assert.ok(found, `${method.toUpperCase()} /api/admin/limits must be registered`);
  return found;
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
  res.type = value => {
    res.headers['content-type'] = value;
    return res;
  };
  res.send = value => {
    res.body = value;
    return res;
  };
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  res.set = res.setHeader;
  return res;
}

async function call(method, body, headers = {}) {
  const { handlers } = route(method);
  const lower = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])
  );
  const req = {
    params: {},
    body,
    query: {},
    headers: lower,
    get: name => lower[String(name).toLowerCase()],
    user: { id: 'admin', username: 'admin', groups: ['admins'] },
    ip: '127.0.0.1',
    originalUrl: '/api/admin/limits'
  };
  const res = makeResponse();
  await runHandler(handlers[handlers.length - 1], req, res);
  return res;
}

const byId = body => Object.fromEntries(body.items.map(item => [item.id, item]));

let stored;
let originals;

before(() => {
  originals = {
    updateJson: configStore.updateJson,
    readJsonStrict: configStore.readJsonStrict,
    refresh: configCache.refreshCacheEntry
  };
  configStore.readJsonStrict = async () => (stored === null ? null : structuredClone(stored));
  configStore.updateJson = async (_file, mutate) => {
    const next = await mutate(structuredClone(stored));
    if (next === undefined) return { data: stored, written: false };
    stored = structuredClone(next);
    return { data: next, written: true };
  };
  configCache.refreshCacheEntry = async () => {
    configCache.setCacheEntry('config/platform.json', structuredClone(stored));
  };
});

after(() => {
  configStore.updateJson = originals.updateJson;
  configStore.readJsonStrict = originals.readJsonStrict;
  configCache.refreshCacheEntry = originals.refresh;
  fsSync.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  stored = {
    defaultLanguage: 'en',
    chats: { enabled: true, retentionDays: 0, maxChatsPerUser: 200 },
    uploads: { maxUserBytes: 52428800, quotas: { maxServerBytes: 0 } },
    usageLimits: { allModels: { day: 1000 } },
    runs: { unattended: { maxConcurrent: 6 } },
    audit: { retentionDays: 30 }
  };
  configCache.setCacheEntry('config/platform.json', structuredClone(stored));
  configCache.setCacheEntry('config/groups.json', {
    groups: {
      interns: { name: 'Interns', usageLimits: { fileStorageBytes: 1000 } },
      agents: { name: 'Agents', runLimits: { interactive: { maxToolRounds: 10 } } },
      legal: { name: 'Legal', retention: { keptChatsDays: 365 } },
      users: { name: 'Users', usageLimits: {} }
    }
  });
});

describe('GET /api/admin/limits', () => {
  it('lists every catalog field in the four categories', async () => {
    const res = await call('get');
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.items.length, LIMIT_FIELDS.length);
    assert.deepEqual(
      [...new Set(res.body.items.map(item => item.category))],
      ['usage', 'storage', 'retention', 'runs']
    );
  });

  it('reads "keep forever" and "no limit" per field, never as a number', async () => {
    const items = byId((await call('get')).body);
    assert.deepEqual(items['retention.keptChats'].saved, { mode: 'none', value: null });
    assert.equal(items['retention.keptChats'].none, 'forever');
    assert.deepEqual(items['storage.maxServerBytes'].effective, { mode: 'none', value: null });
    assert.deepEqual(items['usage.allModels.week'].effective, { mode: 'none', value: null });
    assert.deepEqual(items['usage.allModels.day'].saved, { mode: 'set', value: 1000 });
    assert.equal(items['retention.temporaryChats'].none, null);
  });

  it('shows the built-in default when nothing is saved, and legacy keys', async () => {
    const items = byId((await call('get')).body);
    assert.deepEqual(items['retention.originalFiles'].saved, { mode: 'default', value: null });
    assert.deepEqual(items['retention.originalFiles'].effective, { mode: 'set', value: 14 });
    assert.deepEqual(items['storage.maxUserBytes'].saved, { mode: 'set', value: 52428800 });
    assert.deepEqual(items['runs.unattended.maxConcurrent'].effective, { mode: 'set', value: 6 });
    assert.deepEqual(items['retention.projects'].effective, { mode: 'none', value: null });
    assert.equal(items['retention.groupMax'].none, 'noLimit');
    assert.deepEqual(items['retention.groupMax'].effective, { mode: 'none', value: null });
  });

  it('lists the read-only retention periods with the page that edits them, if any', async () => {
    const items = byId((await call('get')).body);
    // No admin page edits the audit log period, and the service reads it at startup.
    assert.equal(items['retention.auditLog'].readOnly, true);
    assert.equal(items['retention.auditLog'].manageAt, null);
    assert.equal(items['retention.auditLog'].restartRequired, true);
    assert.deepEqual(items['retention.auditLog'].effective, { mode: 'set', value: 30 });
    assert.equal(items['retention.provenance'].manageAt, '/admin/eu-ai-act');
  });

  it('says a period deletes nothing while its cleanup switch is off', async () => {
    stored.workflowState = { cleanupEnabled: false, retentionDays: 30 };
    stored.runLog = { cleanupEnabled: false, retentionDays: 60 };
    configCache.setCacheEntry('config/platform.json', structuredClone(stored));
    const items = byId((await call('get')).body);
    const workflow = items['retention.workflowRuns'];
    assert.equal(workflow.cleanupOff, true);
    assert.equal(workflow.cleanupTurnsOn, true);
    assert.deepEqual(workflow.saved, { mode: 'set', value: 30 });
    assert.deepEqual(workflow.effective, { mode: 'none', value: null });
    const runLog = items['retention.runLog'];
    assert.equal(runLog.cleanupOff, true);
    assert.equal(runLog.cleanupAt, '/admin/chat-history');
    assert.deepEqual(runLog.effective, { mode: 'none', value: null });
    assert.equal(items['retention.keptChats'].cleanupOff, false);
  });

  it('reads a cap of 0, written by hand, as no limit', async () => {
    stored.chats.groupRetentionMaxDays = 0;
    configCache.setCacheEntry('config/platform.json', structuredClone(stored));
    const items = byId((await call('get')).body);
    assert.deepEqual(items['retention.groupMax'].saved, { mode: 'none', value: null });
    assert.deepEqual(items['retention.groupMax'].effective, { mode: 'none', value: null });
  });

  it('names the groups that change a category', async () => {
    const res = await call('get');
    assert.deepEqual(res.body.groupOverrides, [
      { id: 'agents', name: 'Agents', categories: ['runs'] },
      { id: 'interns', name: 'Interns', categories: ['storage'] },
      { id: 'legal', name: 'Legal', categories: ['retention'] }
    ]);
  });

  it('is behind the admin guard', () => {
    assert.equal(route('get').handlers[0], adminAuth);
    assert.equal(route('patch').handlers[0], adminAuth);
  });
});

describe('PATCH /api/admin/limits', () => {
  it('writes each value at the key the feature reads, and keeps everything else', async () => {
    const res = await call('patch', {
      'retention.keptChats': 30,
      'storage.maxChatFiles': 'none',
      'runs.interactive.maxToolRounds': 20,
      'storage.evictOldestOriginals': false
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(stored.chats, { enabled: true, retentionDays: 30, maxChatsPerUser: 200 });
    assert.equal(stored.uploads.quotas.maxChatFiles, 0);
    assert.equal(stored.uploads.evictOldestOriginalsOnQuota, false);
    assert.deepEqual(stored.runs, {
      unattended: { maxConcurrent: 6 },
      interactive: { maxToolRounds: 20 }
    });
    assert.equal(stored.defaultLanguage, 'en');
    const items = byId(res.body);
    assert.deepEqual(items['retention.keptChats'].effective, { mode: 'set', value: 30 });
  });

  it('takes the sub-agent limits, and reads sub-agents per answer without a number as the level', async () => {
    const before = byId((await call('get')).body);
    assert.equal(before['runs.subAgents.maxPerRun'].none, 'byLevel');
    assert.deepEqual(before['runs.subAgents.maxPerRun'].effective, { mode: 'none', value: null });
    assert.deepEqual(before['runs.subAgents.maxTokens'].effective, { mode: 'set', value: 200000 });
    assert.equal(before['runs.subAgents.maxTokens'].unit, 'tokens');
    assert.equal(before['runs.subAgents.maxWallClockMinutes'].unit, 'minutes');

    const res = await call('patch', {
      'runs.subAgents.maxPerRun': 5,
      'runs.subAgents.maxWallClockMinutes': 20
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(stored.runs.subAgents, { maxPerRun: 5, maxWallClockMinutes: 20 });
    const after = byId(res.body);
    assert.deepEqual(after['runs.subAgents.maxPerRun'].effective, { mode: 'set', value: 5 });

    // Back to the level's own number, and out of range is refused.
    const back = await call('patch', { 'runs.subAgents.maxPerRun': 'none' });
    assert.equal(back.statusCode, 200, JSON.stringify(back.body));
    assert.equal(Object.hasOwn(stored.runs.subAgents, 'maxPerRun'), false);
    assert.equal((await call('patch', { 'runs.subAgents.maxPerRun': 51 })).statusCode, 400);
  });

  it('switches background sub-agents on and off', async () => {
    const before = byId((await call('get')).body);
    assert.equal(before['runs.subAgents.background'].unit, 'switch');
    assert.deepEqual(before['runs.subAgents.background'].effective, { mode: 'set', value: false });

    const on = await call('patch', { 'runs.subAgents.background': true });
    assert.equal(on.statusCode, 200, JSON.stringify(on.body));
    assert.equal(stored.runs.subAgents.background, true);
    assert.deepEqual(byId(on.body)['runs.subAgents.background'].effective, {
      mode: 'set',
      value: true
    });
    assert.equal((await call('patch', { 'runs.subAgents.background': 1 })).statusCode, 400);
  });

  it('removes the key for null, and "none" without a stored number when absent means none', async () => {
    const res = await call('patch', { 'retention.keptChats': null, 'usage.allModels.day': 'none' });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(Object.hasOwn(stored.chats, 'retentionDays'), false);
    assert.deepEqual(stored.usageLimits.allModels, {});
    assert.deepEqual(byId(res.body)['retention.keptChats'].effective, { mode: 'set', value: 90 });
  });

  it('turns workflow cleanup on with a period, and leaves the run log switch to Chat History', async () => {
    stored.workflowState = { cleanupEnabled: false };
    stored.runLog = { cleanupEnabled: false };
    const res = await call('patch', { 'retention.workflowRuns': 7, 'retention.runLog': 30 });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(stored.workflowState, { cleanupEnabled: true, retentionDays: 7 });
    assert.deepEqual(stored.runLog, { cleanupEnabled: false, retentionDays: 30 });
    const items = byId(res.body);
    assert.deepEqual(items['retention.workflowRuns'].effective, { mode: 'set', value: 7 });
    assert.equal(items['retention.runLog'].cleanupOff, true);
  });

  it('keeps workflow cleanup off when the period is "keep forever"', async () => {
    stored.workflowState = { cleanupEnabled: false };
    await call('patch', { 'retention.workflowRuns': 'none' });
    assert.deepEqual(stored.workflowState, { cleanupEnabled: false, retentionDays: 0 });
  });

  it('drops the legacy key when the current one is written', async () => {
    await call('patch', { 'storage.maxUserBytes': 104857600 });
    assert.equal(stored.uploads.quotas.maxUserBytes, 104857600);
    assert.equal(Object.hasOwn(stored.uploads, 'maxUserBytes'), false);
  });

  it('refuses unknown, read-only, out-of-range and fractional values and writes nothing', async () => {
    const before = structuredClone(stored);
    for (const body of [
      { 'retention.nope': 1 },
      { 'retention.auditLog': 10 },
      { 'retention.temporaryChats': 0 },
      { 'retention.temporaryChats': 'none' },
      { 'retention.keptChats': 1.5 },
      { 'storage.evictOldestOriginals': 1 }
    ]) {
      const res = await call('patch', body);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.equal(res.body.code, 'VALIDATION_FAILED');
    }
    assert.deepEqual(stored, before);
  });

  it('refuses a stale If-Match with 412', async () => {
    const res = await call('patch', { 'retention.keptChats': 30 }, { 'If-Match': '"stale"' });
    assert.equal(res.statusCode, 412);
    assert.equal(stored.chats.retentionDays, 0);
  });

  it('collects every error of a body', () => {
    assert.throws(
      () => parseLimitsPatch({ a: 1, 'retention.keptChats': -5 }),
      error => error.details.issues.length === 2
    );
  });
});
