// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `/api/admin/run-limits` (#3781): the run limits of `platform.runs` the
 * admin edits on Usage Reports → Limits & quotas.
 *
 * Pinned here: GET lists every enforced limit with its default, range, saved
 * and effective value; PUT writes only `runs` of the stored platform.json,
 * keeps every other key of the block (the kill switch, limits set by hand),
 * removes a value sent as `null` so the default applies, and refuses unknown
 * keys, values outside the range and an empty body with 400 problem+json.
 * Both are behind the admin guard. The group editor accepts `runLimits`.
 * Both answer the revision of the stored platform.json as `ETag`; a PATCH with
 * a stale `If-Match` is refused with 412 PRECONDITION_FAILED and writes nothing.
 * `saved` is read from the stored file, `effective` from the runtime config the
 * run service reads, so an `IHUB_PLATFORM__RUNS__*` override shows in `effective`.
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from './helpers/runHandler.js';
import { byCodeUnit } from './golden/byCodeUnit.js';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-run-limits-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes, describeRunLimits } = await import('../routes/admin/runLimits.js');
const { adminAuth } = await import('../middleware/adminAuth.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: configCache } = await import('../configCache.js');
const { parseGroupRunLimitsInput } = await import('../validators/runLimitsSchema.js');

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
    entry => entry.method === method && entry.routePath.endsWith('/api/admin/run-limits')
  );
  assert.ok(found, `${method.toUpperCase()} /api/admin/run-limits must be registered`);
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
    originalUrl: '/api/admin/run-limits'
  };
  const res = makeResponse();
  await runHandler(handlers[handlers.length - 1], req, res);
  return res;
}

const byKey = body => Object.fromEntries(body.limits.map(limit => [limit.key, limit]));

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
    runs: { chatOnRunService: false, heartbeatMs: 60000, unattended: { maxConcurrent: 6 } },
    scheduledTasks: { maxRunMinutes: 20 }
  };
  configCache.setCacheEntry('config/platform.json', structuredClone(stored));
});

describe('GET /api/admin/run-limits', () => {
  it('lists every enforced limit with default, range, saved and effective value', async () => {
    const res = await call('get');
    assert.equal(res.statusCode, 200);
    const limits = byKey(res.body);
    assert.deepEqual(Object.keys(limits).sort(byCodeUnit), [
      'autonomous.maxContinuations',
      'autonomous.maxTokensPerRun',
      'autonomous.maxToolRounds',
      'autonomous.maxWallClockMinutes',
      'interactive.maxToolRounds',
      'interactive.maxWallClockMinutes',
      'subAgents.maxConcurrent',
      'subAgents.maxConcurrentPerModel',
      'subAgents.maxConcurrentPerUser',
      'subAgents.maxFileChars',
      'subAgents.maxOutputChars',
      'subAgents.maxPerRun',
      'subAgents.maxTokens',
      'subAgents.maxTokensPerAnswer',
      'subAgents.maxToolRounds',
      'subAgents.maxWallClockMinutes',
      'unattended.maxConcurrent',
      'unattended.maxConcurrentPerUser',
      'unattended.maxWallClockMinutes'
    ]);
    assert.deepEqual(limits['unattended.maxConcurrent'], {
      key: 'unattended.maxConcurrent',
      default: 4,
      min: 1,
      max: 100,
      scope: 'installation',
      groupOverride: false,
      saved: 6,
      effective: 6
    });
    assert.equal(limits['interactive.maxWallClockMinutes'].saved, null);
    assert.equal(limits['interactive.maxWallClockMinutes'].effective, 60);
    assert.equal(limits['interactive.maxWallClockMinutes'].groupOverride, true);
  });

  it('is behind the admin guard', () => {
    assert.equal(route('get').handlers[0], adminAuth);
    assert.equal(route('patch').handlers[0], adminAuth);
  });
});

describe('PATCH /api/admin/run-limits', () => {
  it('saves into runs of the stored file and keeps everything else', async () => {
    const res = await call('patch', {
      unattended: { maxConcurrentPerUser: 2 },
      interactive: { maxWallClockMinutes: 45 }
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(stored.runs, {
      chatOnRunService: false,
      heartbeatMs: 60000,
      unattended: { maxConcurrent: 6, maxConcurrentPerUser: 2 },
      interactive: { maxWallClockMinutes: 45 }
    });
    assert.deepEqual(stored.scheduledTasks, { maxRunMinutes: 20 });
    assert.equal(stored.defaultLanguage, 'en');
    const limits = byKey(res.body);
    assert.equal(limits['interactive.maxWallClockMinutes'].effective, 45);
    assert.equal(limits['unattended.maxConcurrentPerUser'].saved, 2);
  });

  it('removes a value sent as null, so the default applies again', async () => {
    const res = await call('patch', { unattended: { maxConcurrent: null } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(stored.runs.unattended, {});
    assert.equal(byKey(res.body)['unattended.maxConcurrent'].effective, 4);
  });

  it('creates the block on an installation that has none', async () => {
    stored = { defaultLanguage: 'en' };
    const res = await call('patch', { unattended: { maxConcurrent: 3 } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(stored.runs, { unattended: { maxConcurrent: 3 } });
  });

  it('refuses unknown keys and values outside the range', async () => {
    const before = structuredClone(stored);
    for (const body of [
      { unattended: { maxConcurrent: 0 } },
      { interactive: { maxWallClockMinutes: 121 } },
      { unattended: { maxWallClockMinutes: 31 } },
      { interactive: { maxWallClockMinutes: 1.5 } },
      { unattended: { maxConcurrentRuns: 2 } },
      { chatOnRunService: true },
      { heartbeatMs: 10000 }
    ]) {
      const res = await call('patch', body);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.equal(typeof res.body?.code, 'string', JSON.stringify(res.body));
    }
    assert.deepEqual(stored, before, 'nothing written');
  });
});

describe('PATCH /api/admin/run-limits with an empty merge patch', () => {
  it('changes nothing and answers the limits as they are', async () => {
    const before = structuredClone(stored);
    const res = await call('patch', {});
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(stored, before, 'nothing written');
    assert.equal(
      byKey(res.body)['unattended.maxConcurrent'].saved,
      before.runs.unattended.maxConcurrent
    );
  });

  it('is not registered as PUT: a partial update is a PATCH', () => {
    assert.equal(
      routes.find(
        entry => entry.method === 'put' && entry.routePath.endsWith('/api/admin/run-limits')
      ),
      undefined
    );
  });
});

describe('If-Match on /api/admin/run-limits', () => {
  it('answers the revision of the stored file as ETag on GET and PATCH', async () => {
    const read = await call('get');
    assert.match(read.headers.etag, /^"[A-Za-z0-9_-]{43}"$/);
    assert.equal(read.headers['cache-control'], 'no-store');
    const saved = await call('patch', { unattended: { maxConcurrent: 3 } });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    assert.match(saved.headers.etag, /^"[A-Za-z0-9_-]{43}"$/);
    assert.notEqual(saved.headers.etag, read.headers.etag, 'the write changed the revision');
    assert.equal((await call('get')).headers.etag, saved.headers.etag);
  });

  it('saves with the ETag of the read the change is based on', async () => {
    const { headers } = await call('get');
    const res = await call(
      'patch',
      { interactive: { maxToolRounds: 50 } },
      { 'If-Match': headers.etag }
    );
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(stored.runs.interactive.maxToolRounds, 50);
  });

  it('refuses a stale If-Match with 412 problem+json and writes nothing', async () => {
    const { headers } = await call('get');
    // Another admin saves in between.
    assert.equal((await call('patch', { unattended: { maxConcurrent: 8 } })).statusCode, 200);
    const before = structuredClone(stored);
    const res = await call(
      'patch',
      { unattended: { maxConcurrent: 2 } },
      { 'If-Match': headers.etag }
    );
    assert.equal(res.statusCode, 412, JSON.stringify(res.body));
    assert.equal(res.body.code, 'PRECONDITION_FAILED');
    assert.equal(res.body.status, 412);
    assert.match(String(res.headers['content-type']), /problem\+json/);
    assert.deepEqual(stored, before, 'nothing written');
  });

  it('refuses a stale If-Match on an empty merge patch too', async () => {
    const res = await call('patch', {}, { 'If-Match': '"stale"' });
    assert.equal(res.statusCode, 412, JSON.stringify(res.body));
    assert.equal(res.body.code, 'PRECONDITION_FAILED');
  });

  it('saves without If-Match, as before', async () => {
    const res = await call('patch', { unattended: { maxWallClockMinutes: 10 } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(stored.runs.unattended.maxWallClockMinutes, 10);
  });
});

describe('effective value with an env override', () => {
  const ENV = 'IHUB_PLATFORM__RUNS__UNATTENDED__MAX_CONCURRENT';

  beforeEach(() => {
    process.env[ENV] = '5';
    stored = { defaultLanguage: 'en' };
    configCache.setCacheEntry('config/platform.json', structuredClone(stored));
  });

  after(() => {
    delete process.env[ENV];
  });

  it('shows the override as effective on GET, and the stored value as saved', async () => {
    assert.equal(configCache.getPlatform().runs?.unattended?.maxConcurrent, 5);
    const limit = byKey((await call('get')).body)['unattended.maxConcurrent'];
    assert.equal(limit.saved, null);
    assert.equal(limit.effective, 5);
  });

  it('shows the override as effective in the PATCH response, and the saved value', async () => {
    const res = await call('patch', { unattended: { maxConcurrent: 3 } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(stored.runs.unattended.maxConcurrent, 3);
    const limit = byKey(res.body)['unattended.maxConcurrent'];
    assert.equal(limit.saved, 3);
    assert.equal(limit.effective, 5);
  });
});

describe('describeRunLimits', () => {
  it('reads defaults when platform.json holds no runs block', () => {
    const limits = byKey(describeRunLimits({}));
    assert.equal(limits['unattended.maxConcurrent'].effective, 4);
    assert.equal(limits['unattended.maxConcurrent'].saved, null);
  });
});

describe('runLimits of a group', () => {
  it('accepts the per-user and per-run limits and -1, and drops empty sections', () => {
    assert.deepEqual(
      parseGroupRunLimitsInput({ interactive: { maxWallClockMinutes: 15 }, unattended: {} }),
      { ok: true, value: { interactive: { maxWallClockMinutes: 15 } } }
    );
    assert.deepEqual(parseGroupRunLimitsInput({ unattended: { maxConcurrentPerUser: -1 } }), {
      ok: true,
      value: { unattended: { maxConcurrentPerUser: -1 } }
    });
    assert.deepEqual(parseGroupRunLimitsInput(null), { ok: true, value: null });
  });

  it('refuses a limit of the whole installation, an unknown key or a value out of range', () => {
    for (const value of [
      { unattended: { maxConcurrent: 2 } },
      { heartbeatMs: 1000 },
      { interactive: { maxWallClockMinutes: 500 } },
      { interactive: { nope: 1 } }
    ]) {
      assert.equal(parseGroupRunLimitsInput(value).ok, false, JSON.stringify(value));
    }
  });
});
