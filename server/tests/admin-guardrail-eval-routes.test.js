// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails → Evaluation: `/api/admin/guardrail-eval/*`
 * (`routes/admin/guardrailEval.js`, issue #4433).
 *
 * Pinned here: every route needs a full admin; the shipped sets are listed
 * with their counts and an unknown or path-like set id finds nothing; a run
 * answers 202 with a `Location`, ends `done` and scores the built-in patterns;
 * the drill-down filters by outcome and kind; the last result of a guardrail
 * turns stale when its detectors change; cancel and delete refuse the states
 * they cannot handle; five waiting runs refuse a sixth with 429; reading texts
 * is audited with ids and counts, never with a text; texts a detector could
 * not check stay out of the scores; a detector that keeps failing is skipped;
 * a running run can be cancelled; a pinned detector is resolved when its run
 * starts; and an evaluation records no guardrail event.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from './helpers/runHandler.js';
import { startTestStorage } from './helpers/testStorage.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-guardrail-eval-')));
fs.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../routes/admin/guardrailEval.js');
const { adminAuth } = await import('../middleware/adminAuth.js');
const { default: configCache } = await import('../configCache.js');
const { flushAuditLog, queryAuditLog } = await import('../services/AuditLogService.js');
const { EvalRunner, _setEvalRunnerForTests, MAX_QUEUED } =
  await import('../services/guardrails/evaluation/EvalRunner.js');
const { getRunStore, newRunId } = await import('../services/guardrails/evaluation/runStore.js');
const { readEntries } = await import('../services/guardrails/evaluation/setStore.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { _setEntityModelsDirForTests } =
  await import('../services/guardrails/detectors/entities/modelInfo.js');
const { registerEvalDetector } = await import('../services/guardrails/evaluation/adapters.js');

const routes = [];
registerRoutes(
  Object.fromEntries(
    ['get', 'post', 'put', 'delete'].map(method => [
      method,
      (routePath, ...handlers) => routes.push({ method, routePath, handlers })
    ])
  )
);

function route(method, pattern) {
  const found = routes.find(
    entry =>
      entry.method === method && entry.routePath.endsWith(`/api/admin/guardrail-eval${pattern}`)
  );
  assert.ok(found, `${method} ${pattern} must be registered`);
  return found;
}

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {}, ended: false };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.type = () => res;
  res.send = value => {
    res.body = value;
    return res;
  };
  res.end = () => {
    res.ended = true;
    return res;
  };
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  res.set = res.setHeader;
  return res;
}

async function call(method, pattern, { body, params = {}, query = {} } = {}) {
  const req = {
    method: method.toUpperCase(),
    params,
    body,
    query,
    headers: {},
    get: () => undefined,
    user: { id: 'admin', username: 'admin', groups: ['admins'] },
    ip: '127.0.0.1',
    originalUrl: `/api/admin/guardrail-eval${pattern}`
  };
  const res = makeResponse();
  const { handlers } = route(method, pattern);
  await runHandler(handlers[handlers.length - 1], req, res);
  return res;
}

const PERSONAL_DATA = {
  id: 'personal-data',
  name: { en: 'Personal data' },
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['email', 'iban', 'phone'] }],
  action: 'observe',
  appliesTo: { platform: true }
};

let storage;
let guardrails;
let runner;
const originalGetGuardrails = configCache.getGuardrails;

before(async () => {
  storage = await startTestStorage({ prefix: 'ihub-guardrail-eval-storage-' });
  configCache.getGuardrails = () => guardrails;
});

after(async () => {
  configCache.getGuardrails = originalGetGuardrails;
  await storage.stop();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  // A new object each time: the compiled guardrails are memoised per config object.
  guardrails = { version: 1, guardrails: [structuredClone(PERSONAL_DATA)] };
  runner = new EvalRunner();
  _setEvalRunnerForTests(runner);
  for (const run of await getRunStore().all()) await getRunStore().remove(run.id);
});

async function finishedRun(detectors = [{ kind: 'guardrail', guardrailId: 'personal-data' }]) {
  const started = await call('post', '/runs', {
    body: { setId: 'shipped-de-mixed-v1', detectors }
  });
  assert.equal(started.statusCode, 202, JSON.stringify(started.body));
  await runner.idle();
  return (await call('get', '/runs/:runId', { params: { runId: started.body.id } })).body;
}

describe('guardrail evaluation routes', () => {
  it('every route needs a full admin', () => {
    assert.ok(routes.length >= 11);
    for (const entry of routes) {
      assert.ok(entry.handlers.includes(adminAuth), `${entry.method} ${entry.routePath}`);
    }
  });

  it('lists the shipped sets with their counts', async () => {
    const res = await call('get', '/sets');
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.nextCursor, null);
    const ids = res.body.items.map(set => set.id);
    assert.deepEqual(ids, ['shipped-de-mixed-v1', 'shipped-en-mixed-v1']);
    for (const set of res.body.items) {
      assert.equal(set.shipped, true);
      assert.equal(set.entries, 100);
      assert.ok(set.kinds.iban > 0);
      assert.equal(set.file, undefined);
    }
  });

  it('an unknown or path-like set id finds nothing', async () => {
    for (const setId of ['nope', '../../config/platform', 'de-mixed-v1.jsonl']) {
      const res = await call('get', '/sets/:setId', { params: { setId } });
      assert.equal(res.statusCode, 404);
      assert.equal(res.body.code, 'GUARDRAIL_EVAL_SET_NOT_FOUND');
    }
  });

  it('pages the texts of a set and audits the read without the text', async () => {
    const first = await call('get', '/sets/:setId/entries', {
      params: { setId: 'shipped-de-mixed-v1' },
      query: { limit: '10' }
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.items.length, 10);
    assert.ok(first.body.nextCursor);
    const second = await call('get', '/sets/:setId/entries', {
      params: { setId: 'shipped-de-mixed-v1' },
      query: { limit: '10', cursor: first.body.nextCursor }
    });
    assert.equal(second.body.items[0].id, 'de-011');
    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'guardrailEvalSet', limit: 10 });
    assert.ok(entries.length >= 2);
    const text = first.body.items[0].text;
    for (const entry of entries) assert.ok(!JSON.stringify(entry).includes(text));
  });

  it('lists the built-in patterns and the guardrails that can be evaluated', async () => {
    guardrails.guardrails.push({
      ...structuredClone(PERSONAL_DATA),
      id: 'only-secrets',
      detectors: [{ type: 'secrets' }]
    });
    const res = await call('get', '/detectors');
    const kinds = res.body.items.map(item => item.guardrailId || item.type);
    assert.ok(kinds.includes('builtin'));
    assert.ok(kinds.includes('personal-data'));
    assert.ok(!kinds.includes('only-secrets'));
  });

  it('runs the patterns of a guardrail over a set and scores them', async () => {
    const started = await call('post', '/runs', {
      body: {
        setId: 'shipped-de-mixed-v1',
        detectors: [
          { kind: 'guardrail', guardrailId: 'personal-data' },
          { kind: 'detector', type: 'builtin', patterns: ['email'] }
        ]
      }
    });
    assert.equal(started.statusCode, 202);
    assert.match(started.headers.location, /\/api\/admin\/guardrail-eval\/runs\/run_/);
    assert.equal(started.body.state, 'queued');
    await runner.idle();
    const run = (await call('get', '/runs/:runId', { params: { runId: started.body.id } })).body;
    assert.equal(run.state, 'done');
    assert.deepEqual(run.progress, { done: 200, total: 200 });
    const guardrail = run.detectors.find(detector => detector.key === 'guardrail:personal-data');
    assert.equal(guardrail.overall.recall, 1);
    assert.ok(guardrail.overall.invented >= 1, 'the order number looks like a phone number');
    assert.deepEqual(guardrail.byKind.name, {
      covered: false,
      expected: guardrail.byKind.name.expected
    });
    assert.equal(guardrail.byKind.iban.right, 10);
    assert.deepEqual(guardrail.snapshot, {
      type: 'guardrail',
      guardrailId: 'personal-data',
      detectorTypes: ['builtin']
    });
    const email = run.detectors.find(detector => detector.type === 'builtin');
    assert.deepEqual(email.kinds, ['email']);
    assert.equal(email.byKind.iban.covered, false);
    // Patterns give no score, so there is no threshold table.
    assert.equal(email.thresholds, null);
    // The run document holds no text of the set.
    const entries = await readEntries('shipped-de-mixed-v1');
    const stored = JSON.stringify(run);
    for (const entry of entries.slice(0, 20)) assert.ok(!stored.includes(entry.text));
  });

  it('measures an NER service an admin placed as an entity model', async () => {
    const entries = await readEntries('shipped-de-mixed-v1');
    const names = new Set(
      entries.flatMap(entry => entry.expect.filter(span => span.kind === 'name').map(s => s.value))
    );
    const received = [];
    // A stand-in for the vLLM NER plugin: finds exactly the expected names.
    const service = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        const { model, data } = JSON.parse(body);
        received.push({ path: req.url, model });
        const entities = [];
        for (const name of names) {
          const at = data.text.indexOf(name);
          if (at >= 0) {
            entities.push({
              entity: 'B-PER',
              // Unsure about some names: the threshold table must show it.
              score: name.charCodeAt(0) % 2 ? 0.55 : 0.99,
              text: name,
              start: at,
              end: at + name.length
            });
          }
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { entities } }));
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    const modelsDir = path.join(ROOT, 'entity-models');
    const dir = path.join(modelsDir, 'ner-service');
    fs.mkdirSync(dir, { recursive: true });
    _setEntityModelsDirForTests(modelsDir);
    fs.writeFileSync(
      path.join(dir, 'labels.json'),
      JSON.stringify({
        name: 'Test NER service',
        kinds: { PER: 'name' },
        licence: { model: 'Apache-2.0' },
        service: { url: `http://127.0.0.1:${service.address().port}`, model: 'test/ner' }
      })
    );
    try {
      const listed = await call('get', '/detectors');
      const item = listed.body.items.find(entry => entry.type === 'entities');
      assert.deepEqual(
        { model: item.model, kinds: item.kinds, service: item.service },
        { model: 'ner-service', kinds: ['name'], service: true }
      );
      const run = await finishedRun([{ kind: 'detector', type: 'entities', model: 'ner-service' }]);
      assert.equal(run.state, 'done');
      const result = run.detectors[0];
      assert.equal(result.key, 'entities:ner-service');
      assert.equal(result.byKind.name.recall, 1);
      assert.equal(result.byKind.address.covered, false);
      // Scores give precision and recall at each threshold: the unsure names
      // drop out from 0.6 on.
      assert.deepEqual(
        result.thresholds.map(row => row.threshold),
        [0.5, 0.6, 0.7, 0.8, 0.9]
      );
      assert.equal(result.thresholds[0].recall, 1);
      assert.ok(result.thresholds[1].recall < 1);
      assert.equal(result.thresholds[1].recall, result.thresholds[4].recall);
      assert.equal(result.snapshot.minScore, null);
      assert.equal(result.errors, 0);
      // The run keeps no address of the service.
      assert.ok(!JSON.stringify(run).includes('127.0.0.1'));
      assert.equal(received.length, 100);
      assert.ok(received.every(call => call.path === '/pooling' && call.model === 'test/ner'));
      const unknown = await call('post', '/runs', {
        body: {
          setId: 'shipped-de-mixed-v1',
          detectors: [{ kind: 'detector', type: 'entities', model: '../ner-service' }]
        }
      });
      assert.equal(unknown.statusCode, 400);
      // A model that drops finds below 0.7 itself was not measured below it:
      // those rows are left out instead of repeating the 0.7 row.
      fs.writeFileSync(
        path.join(dir, 'labels.json'),
        JSON.stringify({
          name: 'Test NER service',
          kinds: { PER: 'name' },
          minScore: 0.7,
          licence: { model: 'Apache-2.0' },
          service: { url: `http://127.0.0.1:${service.address().port}`, model: 'test/ner' }
        })
      );
      const floored = await finishedRun([
        { kind: 'detector', type: 'entities', model: 'ner-service' }
      ]);
      const flooredResult = floored.detectors[0];
      assert.equal(flooredResult.snapshot.minScore, 0.7);
      assert.deepEqual(
        flooredResult.thresholds.map(row => row.threshold),
        [0.7, 0.8, 0.9]
      );
    } finally {
      service.close();
      _setEntityModelsDirForTests(null);
      fs.rmSync(modelsDir, { recursive: true, force: true });
    }
  });

  it('refuses a detector that cannot be evaluated and an unknown set', async () => {
    const secrets = await call('post', '/runs', {
      body: { setId: 'shipped-de-mixed-v1', detectors: [{ kind: 'detector', type: 'secrets' }] }
    });
    assert.equal(secrets.statusCode, 400);
    assert.equal(secrets.body.code, 'GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE');
    const missing = await call('post', '/runs', {
      body: {
        setId: 'shipped-de-mixed-v1',
        detectors: [{ kind: 'guardrail', guardrailId: 'nope' }]
      }
    });
    assert.equal(missing.body.code, 'GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE');
    const set = await call('post', '/runs', {
      body: { setId: 'nope', detectors: [{ kind: 'guardrail', guardrailId: 'personal-data' }] }
    });
    assert.equal(set.statusCode, 404);
    const invalid = await call('post', '/runs', { body: { setId: 'x', detectors: [] } });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.body.code, 'VALIDATION_FAILED');
  });

  it('shows the texts behind a number, filtered by outcome and kind', async () => {
    const run = await finishedRun();
    const invented = await call('get', '/runs/:runId/items', {
      params: { runId: run.id },
      query: { detector: 'guardrail:personal-data', outcome: 'invented' }
    });
    assert.equal(invented.statusCode, 200);
    assert.ok(invented.body.items.length >= 1);
    for (const item of invented.body.items) {
      assert.ok(item.invented.length >= 1);
      assert.equal(typeof item.text, 'string');
    }
    const ibans = await call('get', '/runs/:runId/items', {
      params: { runId: run.id },
      query: { outcome: 'right', kind: 'iban', limit: '50' }
    });
    assert.equal(ibans.body.items.length, 10);
    const wrong = await call('get', '/runs/:runId/items', {
      params: { runId: run.id },
      query: { outcome: 'everything' }
    });
    assert.equal(wrong.statusCode, 400);
    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'guardrailEvalRun', limit: 20 });
    assert.ok(entries.some(entry => /Read \d+ texts/.test(entry.summary)));
    for (const entry of entries) {
      for (const item of ibans.body.items) assert.ok(!JSON.stringify(entry).includes(item.text));
    }
  });

  it('gives the last result of a guardrail and marks it stale after a change', async () => {
    const none = await call('get', '/guardrails/:guardrailId/last-result', {
      params: { guardrailId: 'personal-data' }
    });
    assert.equal(none.statusCode, 200);
    assert.equal(none.body.lastResult, null);
    const run = await finishedRun();
    const fresh = await call('get', '/guardrails/:guardrailId/last-result', {
      params: { guardrailId: 'personal-data' }
    });
    assert.equal(fresh.body.lastResult.runId, run.id);
    assert.equal(fresh.body.lastResult.stale, false);
    assert.equal(fresh.body.lastResult.overall.recall, 1);
    assert.equal(fresh.body.lastResult.errors, 0);
    // A change of action does not make it stale; a change of detectors does.
    guardrails = {
      version: 1,
      guardrails: [{ ...structuredClone(PERSONAL_DATA), action: 'warn' }]
    };
    const sameDetectors = await call('get', '/guardrails/:guardrailId/last-result', {
      params: { guardrailId: 'personal-data' }
    });
    assert.equal(sameDetectors.body.lastResult.stale, false);
    guardrails = {
      version: 1,
      guardrails: [
        {
          ...structuredClone(PERSONAL_DATA),
          detectors: [{ type: 'builtin', patterns: ['email'] }]
        }
      ]
    };
    const changed = await call('get', '/guardrails/:guardrailId/last-result', {
      params: { guardrailId: 'personal-data' }
    });
    assert.equal(changed.body.lastResult.stale, true);
  });

  it('cancels a queued run, refuses to cancel an ended one, deletes only ended runs', async () => {
    const store = getRunStore();
    const queued = {
      id: newRunId(),
      setId: 'shipped-de-mixed-v1',
      state: 'queued',
      progress: { done: 0, total: 100 },
      createdAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
      detectors: []
    };
    await store.create(queued);
    // Marked as this worker's, so the stale check leaves it alone.
    runner.queue.push(queued.id);
    const busy = await call('delete', '/runs/:runId', { params: { runId: queued.id } });
    assert.equal(busy.statusCode, 409);
    assert.equal(busy.body.code, 'GUARDRAIL_EVAL_RUN_STATE');
    const cancelled = await call('post', '/runs/:runId/_cancel', { params: { runId: queued.id } });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.body.state, 'cancelled');
    const again = await call('post', '/runs/:runId/_cancel', { params: { runId: queued.id } });
    assert.equal(again.statusCode, 409);
    const deleted = await call('delete', '/runs/:runId', { params: { runId: queued.id } });
    assert.equal(deleted.statusCode, 204);
    const gone = await call('get', '/runs/:runId', { params: { runId: queued.id } });
    assert.equal(gone.statusCode, 404);
    const bad = await call('get', '/runs/:runId', { params: { runId: '../etc' } });
    assert.equal(bad.statusCode, 404);
  });

  it('refuses the texts of a run whose sample texts changed since it ran', async () => {
    const run = {
      id: newRunId(),
      setId: 'shipped-de-mixed-v1',
      setContentHash: 'sha256:an-older-version',
      state: 'done',
      progress: { done: 0, total: 0 },
      createdAt: new Date().toISOString(),
      detectors: []
    };
    await getRunStore().create(run);
    const res = await call('get', '/runs/:runId/items', { params: { runId: run.id } });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'GUARDRAIL_EVAL_RUN_STATE');
    assert.equal(res.body.details.reason, 'setChanged');
  });

  it('shows no texts for a run without a result', async () => {
    const run = {
      id: newRunId(),
      setId: 'shipped-de-mixed-v1',
      state: 'cancelled',
      progress: { done: 0, total: 0 },
      createdAt: new Date().toISOString(),
      detectors: []
    };
    await getRunStore().create(run);
    const res = await call('get', '/runs/:runId/items', { params: { runId: run.id } });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.details.reason, 'notDone');
  });

  it('marks a run a stopped worker left behind as interrupted', async () => {
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    const left = {
      id: newRunId(),
      setId: 'shipped-de-mixed-v1',
      state: 'running',
      progress: { done: 25, total: 100 },
      createdAt: old,
      heartbeatAt: old,
      detectors: []
    };
    await getRunStore().create(left);
    const res = await call('get', '/runs/:runId', { params: { runId: left.id } });
    assert.equal(res.body.state, 'interrupted');
  });

  it('counts an interruption only when its own write was stored', async () => {
    const counted = [];
    initializeMetrics({
      getMeter: () => ({
        createHistogram: () => ({ record: () => {} }),
        createUpDownCounter: () => ({ add: () => {} }),
        createObservableGauge: () => ({ addCallback: () => {} }),
        createCounter: name => ({
          add: (value, attributes) => {
            if (name === 'ihub.guardrail_eval.runs') counted.push(attributes);
          }
        })
      })
    });
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    const left = { id: newRunId(), state: 'running', createdAt: old, heartbeatAt: old };
    const recover = async stored => {
      const runner = new EvalRunner({
        store: {
          all: async () => [left],
          // The write lost a race, and the run was deleted before the retry.
          update: async (_runId, mutate) => (mutate(left) && stored ? left : null)
        }
      });
      await runner.recoverStale();
    };
    await recover(false);
    assert.deepEqual(counted, []);
    await recover(true);
    assert.deepEqual(counted, [{ 'guardrail_eval.outcome': 'interrupted' }]);
  });

  it('refuses a run when five wait already', async () => {
    const store = getRunStore();
    for (let i = 0; i < MAX_QUEUED; i++) {
      const id = newRunId(Date.now() + i);
      await store.create({
        id,
        setId: 'shipped-de-mixed-v1',
        state: 'queued',
        progress: { done: 0, total: 100 },
        createdAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
        detectors: []
      });
    }
    const res = await call('post', '/runs', {
      body: {
        setId: 'shipped-de-mixed-v1',
        detectors: [{ kind: 'guardrail', guardrailId: 'personal-data' }]
      }
    });
    assert.equal(res.statusCode, 429);
    assert.equal(res.body.code, 'GUARDRAIL_EVAL_QUEUE_FULL');
    assert.equal(res.headers['retry-after'], '60');
  });

  it('gives the newest result of every guardrail in one request', async () => {
    const none = await call('get', '/last-results');
    assert.deepEqual(none.body, { items: [], nextCursor: null });
    const run = await finishedRun();
    const res = await call('get', '/last-results');
    assert.equal(res.body.items.length, 1);
    const [item] = res.body.items;
    assert.equal(item.guardrailId, 'personal-data');
    assert.equal(item.runId, run.id);
    assert.equal(item.stale, false);
    const one = await call('get', '/guardrails/:guardrailId/last-result', {
      params: { guardrailId: 'personal-data' }
    });
    const { guardrailId: _id, ...rest } = item;
    assert.deepEqual(rest, one.body.lastResult);
  });

  it('lists runs newest first, filtered by guardrail', async () => {
    const first = await finishedRun();
    const second = await finishedRun([{ kind: 'detector', type: 'builtin', patterns: ['iban'] }]);
    const all = await call('get', '/runs');
    assert.deepEqual(
      all.body.items.map(run => run.id),
      [second.id, first.id]
    );
    const filtered = await call('get', '/runs', { query: { guardrailId: 'personal-data' } });
    assert.deepEqual(
      filtered.body.items.map(run => run.id),
      [first.id]
    );
    assert.equal(filtered.body.items[0].detectors[0].byKind, undefined);
  });
});

/**
 * A stand-in detector for the runner tests: finds every expected IBAN of a
 * text, unless `behave(text, call)` throws or returns a promise to wait for.
 */
function fakeDetector(type, { behave = () => undefined, version = () => 1 } = {}) {
  const state = { calls: 0, resolves: 0 };
  registerEvalDetector(type, {
    resolve() {
      state.resolves += 1;
      const pinned = version();
      return {
        key: `${type}:fake`,
        type,
        kinds: ['iban'],
        snapshot: { type, version: pinned },
        configHash: `sha256:${type}-${pinned}`,
        resolveAtStart: true,
        async detect(text) {
          state.calls += 1;
          await behave(text, state.calls);
          const entry = byText.get(text);
          return entry.expect
            .filter(span => span.kind === 'iban')
            .map(({ start, end, kind }) => ({ start, end, kind }));
        }
      };
    }
  });
  return state;
}

let byText;

describe('evaluation runs with failing, slow and changing detectors', () => {
  before(async () => {
    byText = new Map((await readEntries('shipped-de-mixed-v1')).map(entry => [entry.text, entry]));
  });

  it('leaves texts a detector could not check out of the scores and the misses', async () => {
    const texts = [...byText.keys()];
    const failing = new Set(
      texts.filter(text => byText.get(text).expect.some(s => s.kind === 'iban')).slice(0, 3)
    );
    fakeDetector('test-flaky', {
      behave: text => {
        if (failing.has(text)) {
          throw Object.assign(new Error('timed out'), { name: 'GuardrailTimeoutError' });
        }
      }
    });
    const run = await finishedRun([{ kind: 'detector', type: 'test-flaky' }]);
    assert.equal(run.state, 'done');
    const result = run.detectors[0];
    // A text can be in the set twice: each copy is one failure.
    const failures = (await readEntries('shipped-de-mixed-v1')).filter(entry =>
      failing.has(entry.text)
    ).length;
    assert.equal(result.errors, failures);
    // The texts it did check: every IBAN found, none missed because of a failure.
    assert.equal(result.byKind.iban.recall, 1);
    const missed = await call('get', '/runs/:runId/items', {
      params: { runId: run.id },
      query: { detector: result.key, outcome: 'missed' }
    });
    assert.equal(missed.statusCode, 200, JSON.stringify(missed.body));
    assert.deepEqual(missed.body.items, []);
  });

  it('stops asking a detector that keeps failing', async () => {
    const state = fakeDetector('test-down', {
      behave: () => {
        throw Object.assign(new Error('no answer'), { code: 'MODEL_CHANGED' });
      }
    });
    const run = await finishedRun([{ kind: 'detector', type: 'test-down' }]);
    assert.equal(run.state, 'done');
    assert.equal(run.detectors[0].errors, 100);
    assert.equal(state.calls, 5);
  });

  it('cancels a run while it runs', async () => {
    let release;
    const gate = new Promise(resolve => (release = resolve));
    let entered;
    const inside = new Promise(resolve => (entered = resolve));
    fakeDetector('test-slow', {
      behave: (text, callNo) => {
        if (callNo === 1) {
          entered();
          return gate;
        }
        return undefined;
      }
    });
    const started = await call('post', '/runs', {
      body: { setId: 'shipped-de-mixed-v1', detectors: [{ kind: 'detector', type: 'test-slow' }] }
    });
    assert.equal(started.statusCode, 202);
    await inside;
    const running = await call('get', '/runs/:runId', { params: { runId: started.body.id } });
    assert.equal(running.body.state, 'running');
    const cancel = await call('post', '/runs/:runId/_cancel', {
      params: { runId: started.body.id }
    });
    assert.ok(cancel.statusCode < 300, JSON.stringify(cancel.body));
    release();
    await runner.idle();
    const ended = await call('get', '/runs/:runId', { params: { runId: started.body.id } });
    assert.equal(ended.body.state, 'cancelled');
    assert.ok(ended.body.progress.done < 100);
  });

  it('resolves a pinned detector again when its run starts', async () => {
    let version = 1;
    let release;
    const gate = new Promise(resolve => (release = resolve));
    let entered;
    const inside = new Promise(resolve => (entered = resolve));
    fakeDetector('test-blocker', {
      behave: (text, callNo) => {
        if (callNo === 1) {
          entered();
          return gate;
        }
        return undefined;
      }
    });
    const state = fakeDetector('test-pinned', { version: () => version });
    const first = await call('post', '/runs', {
      body: {
        setId: 'shipped-de-mixed-v1',
        detectors: [{ kind: 'detector', type: 'test-blocker' }]
      }
    });
    await inside;
    const queued = await call('post', '/runs', {
      body: { setId: 'shipped-de-mixed-v1', detectors: [{ kind: 'detector', type: 'test-pinned' }] }
    });
    assert.equal(queued.statusCode, 202);
    // The model is updated while the run waits.
    version = 2;
    release();
    await runner.idle();
    const ended = await call('get', '/runs/:runId', { params: { runId: queued.body.id } });
    assert.equal(ended.body.state, 'done');
    assert.equal(ended.body.detectors[0].errors, 0);
    assert.equal(ended.body.detectors[0].snapshot.version, 2);
    assert.equal(state.resolves, 2);
    assert.equal(
      (await call('get', '/runs/:runId', { params: { runId: first.body.id } })).body.state,
      'done'
    );
  });
});

describe('evaluation stays out of the guardrail events', () => {
  it('no evaluation module writes events or guardrail check metrics', () => {
    const dir = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../services/guardrails/evaluation'
    );
    for (const file of fs.readdirSync(dir)) {
      const source = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.ok(
        !/guardrailEvents|recordGuardrailCheck|GuardrailChain|contentGuardrails/.test(source),
        file
      );
    }
  });
});
