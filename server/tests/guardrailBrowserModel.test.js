// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The entity model of the browser check (#4437, level 2), on the server:
 * `services/guardrails/browserModel.js`, the client config, the file route
 * and the reports of browsers (`routes/guardrails.js`).
 *
 * Pinned here: nothing about the model is sent while the feature is off, for
 * a model not offered to browsers, for files over the size limit and for
 * files that differ from the catalogue; only a guardrail that asks for it
 * gets `entities`; a file is served by its hash and may be kept for good; a
 * report counts kinds and outcomes, never text.
 *
 * Run: node --test server/tests/guardrailBrowserModel.test.js
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from './golden/harness.js';
import express from 'express';
import request from 'supertest';
import registerGuardrailRoutes from '../routes/guardrails.js';
import errorHandler from '../middleware/errorHandler.js';
import {
  _resetBrowserModelForTests,
  getBrowserModel
} from '../services/guardrails/browserModel.js';
import { buildClientConfig } from '../services/guardrails/clientConfig.js';
import { compileGuardrail } from '../services/guardrails/guardrailConfig.js';
import { _setEntityModelsDirForTests } from '../services/guardrails/detectors/entities/modelInfo.js';
import { _setEntityModelConfigsForTests } from '../services/guardrails/detectors/entities/entityModels.js';
import { ENTITY_MODEL_CATALOGUE } from '../services/guardrails/detectors/entities/catalogue.js';
import {
  flushGuardrailEvents,
  getGuardrailEventsDir
} from '../services/guardrails/guardrailEvents.js';
import {
  clearGuardrailStatsCache,
  getGuardrailSummary,
  queryGuardrailEvents
} from '../services/guardrails/guardrailStats.js';
import { flushAuditLog, queryAuditLog } from '../services/AuditLogService.js';
import { guardrailSchema } from '../validators/guardrailsConfigSchema.js';
import { modelConfigSchema } from '../validators/modelConfigSchema.js';
import { initializeMetrics, METRIC_LABEL_KEYS } from '../telemetry/metrics.js';
import { MAX_BROWSER_MODEL_BYTES } from '../../shared/guardrails/entityModels.js';
import {
  TINY_ENTITY_SETTINGS,
  writeTinyEntityModel
} from '../../tests/fixtures/tiny-entity-model.mjs';

const model = overrides => ({
  id: 'tiny',
  modelId: 'tiny',
  modelType: 'entities',
  provider: 'onnx',
  name: { en: 'Tiny' },
  description: { en: 'Test' },
  enabled: true,
  entities: { ...TINY_ENTITY_SETTINGS },
  ...overrides
});

const guardrail = overrides => ({
  id: 'people',
  name: { en: 'People' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'entities', model: 'tiny', kinds: ['name'], minScore: 0.7 }],
  action: 'warn',
  message: { en: 'No names, please.' },
  appliesTo: { platform: true },
  browser: { enabled: true, mode: 'active', model: true },
  ...overrides
});

let env;
let app;
let root;
let hashes;
const recorded = {};

function useGuardrails(...guardrails) {
  env.configCache.setCacheEntry('config/guardrails.json', { version: 1, guardrails });
}

function useFeature(on) {
  env.configCache.setCacheEntry('config/features.json', {
    usageTracking: true,
    usageTrackingMode: 'pseudonymous',
    guardrailBrowserModel: on
  });
}

const config = () =>
  request(app).get('/api/guardrails/client-config').query({ appId: 'desk' }).expect(200);
const file = (sha256, name) =>
  request(app).get(`/api/guardrails/browser-model/files/${sha256}/${name}`);
const report = body => request(app).post('/api/guardrails/browser-events').send(body);

async function modelEvents() {
  await flushGuardrailEvents();
  const dir = getGuardrailEventsDir();
  const events = [];
  for (const name of await fs.readdir(dir).catch(() => [])) {
    const lines = (await fs.readFile(path.join(dir, name), 'utf8')).split('\n').filter(Boolean);
    events.push(...lines.map(line => JSON.parse(line)));
  }
  return events.filter(event => event.type === 'browser_model');
}

before(async () => {
  env = await startGoldenEnv({
    features: { usageTracking: true, usageTrackingMode: 'pseudonymous' },
    platform: { auth: {} },
    groups: {
      groups: {
        users: { id: 'users', permissions: { apps: ['desk'], models: ['*'], prompts: [] } }
      }
    }
  });
  const instrument = name => {
    recorded[name] = [];
    const push = (value, labels) => recorded[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback() {} })
    })
  });
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-browser-model-'));
  hashes = await writeTinyEntityModel(path.join(root, 'tiny'));
  _setEntityModelsDirForTests(root);
  const user = env.principal({ id: 'u1', name: 'User One', groups: ['users'] });
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  registerGuardrailRoutes(app);
  app.use(errorHandler);
});

beforeEach(() => {
  _resetBrowserModelForTests();
  _setEntityModelConfigsForTests([model()]);
  useFeature(true);
  useGuardrails(guardrail());
});

after(async () => {
  _setEntityModelConfigsForTests(null);
  _setEntityModelsDirForTests(null);
  await fs.rm(root, { recursive: true, force: true });
  await env?.stop();
});

test('the client config names the model and what each guardrail looks for', async () => {
  const { body } = await config();
  assert.deepEqual(body.guardrails[0].entities, { kinds: ['name'], minScore: 0.7 });
  assert.deepEqual(body.guardrails[0].detectors, []);
  assert.equal(body.browserModel.id, 'tiny');
  assert.deepEqual(body.browserModel.settings, {
    kinds: { PERSON: 'name', ADDRESS: 'address' },
    minScore: 0.5
  });
  assert.deepEqual(
    Object.fromEntries(body.browserModel.files.map(each => [each.name, each.sha256])),
    hashes
  );
  assert.ok(body.browserModel.files.every(each => each.size > 0));
  // Never where the files are stored.
  assert.equal(JSON.stringify(body).includes(root), false);
});

test('nothing is sent while the feature is off, or without a guardrail that asks', async () => {
  useFeature(false);
  let { body } = await config();
  assert.deepEqual([body.guardrails, body.browserModel], [[], null]);

  useFeature(true);
  useGuardrails(
    guardrail({
      detectors: [{ type: 'builtin', patterns: ['iban'] }],
      browser: { enabled: true, mode: 'active' }
    })
  );
  ({ body } = await config());
  assert.equal(body.guardrails.length, 1);
  assert.equal(body.guardrails[0].entities, undefined);
  assert.equal(body.browserModel, null);
});

test('a guardrail without an entity model on the server looks for names and addresses', async () => {
  const compiled = compileGuardrail(
    guardrailSchema.parse(guardrail({ detectors: [{ type: 'builtin', patterns: ['iban'] }] }))
  );
  const browserModel = await getBrowserModel();
  const { guardrails } = buildClientConfig({ user: null, guardrails: [compiled], browserModel });
  assert.deepEqual(guardrails[0].entities, { kinds: ['name', 'address'] });
});

test('only an installed ONNX model offered to browsers is used, the first by id', async () => {
  const entities = { ...TINY_ENTITY_SETTINGS };
  _setEntityModelConfigsForTests([
    model({ id: 'a-not-offered', entities: { ...entities, browser: false } }),
    model({ id: 'b-no-files' }),
    model({ id: 'c-service', provider: 'ner-service', url: 'http://ner.test' }),
    model({ enabled: false })
  ]);
  assert.equal(await getBrowserModel(), null);
  _setEntityModelConfigsForTests([model(), model({ id: 'b-no-files' })]);
  assert.equal((await getBrowserModel()).id, 'tiny');
});

test('files over the size limit, or other than the catalogue pins, stay on the server', async () => {
  const dir = path.join(root, 'large');
  await writeTinyEntityModel(dir);
  await fs.truncate(path.join(dir, 'model.onnx'), MAX_BROWSER_MODEL_BYTES + 1);
  _setEntityModelConfigsForTests([model({ id: 'large' })]);
  assert.equal(await getBrowserModel(), null);

  _setEntityModelConfigsForTests([
    model({ entities: { ...TINY_ENTITY_SETTINGS, catalogueId: 'newmean-pii-small' } })
  ]);
  assert.equal(await getBrowserModel(), null);
  await flushAuditLog();
  const { entries } = await queryAuditLog({ resource: 'entityModelFiles', limit: 10 });
  assert.deepEqual(
    entries.map(entry => [entry.action, entry.result, entry.resourceId, entry.source]),
    [['verify', 'failure', 'tiny', 'system']]
  );
});

test('browsers look for names and addresses only, whatever else the model knows', async () => {
  const kinds = { ...TINY_ENTITY_SETTINGS.kinds, DOB: 'dateOfBirth' };
  _setEntityModelConfigsForTests([model({ entities: { ...TINY_ENTITY_SETTINGS, kinds } })]);
  const browserModel = await getBrowserModel();
  assert.deepEqual(browserModel.kinds, ['name', 'address']);
  assert.equal('DOB' in browserModel.settings.kinds, false);
  const compiled = compileGuardrail(
    guardrailSchema.parse(guardrail({ detectors: [{ type: 'entities', model: 'tiny' }] }))
  );
  const { guardrails } = buildClientConfig({ user: null, guardrails: [compiled], browserModel });
  assert.deepEqual(guardrails[0].entities.kinds, ['name', 'address']);
});

test('a changed file gives a new version and a new address', async () => {
  const dir = path.join(root, 'changing');
  await writeTinyEntityModel(dir);
  _setEntityModelConfigsForTests([model({ id: 'changing' })]);
  const first = await getBrowserModel();
  await fs.writeFile(path.join(dir, 'tokenizer_config.json'), '{"unk_token":"[UNK]" }');
  const second = await getBrowserModel();
  assert.notEqual(second.version, first.version);
  assert.notDeepEqual(second.files, first.files);
});

test('a file is served by its hash and may be kept for good', async () => {
  const res = await file(hashes['model.onnx'], 'model.onnx').expect(200);
  assert.equal(res.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal(res.headers.etag, `"${hashes['model.onnx']}"`);
  assert.match(res.headers['content-type'], /application\/octet-stream/);
  assert.deepEqual(res.body, await fs.readFile(path.join(root, 'tiny', 'model.onnx')));
  await file(hashes['model.onnx'], 'model.onnx')
    .set('If-None-Match', `"${hashes['model.onnx']}"`)
    .expect(304);
  // The browser's second try after a wrong copy: the file itself, not "304, keep yours".
  const again = await file(hashes['model.onnx'], 'model.onnx')
    .set('If-None-Match', `"${hashes['model.onnx']}"`)
    .set('Cache-Control', 'no-cache');
  assert.equal(again.status, 200);
});

test('other files, other hashes and a switched-off feature give an error', async () => {
  assert.equal((await file('0'.repeat(64), 'model.onnx')).status, 404);
  assert.equal((await file(hashes['model.onnx'], 'config.json')).status, 404);
  assert.equal((await file(hashes['model.onnx'], 'NOTICE')).status, 400);
  assert.equal((await file('x', 'model.onnx')).status, 400);
  assert.equal((await file(hashes['model.onnx'], '..%2Fsecret')).status, 400);
  useFeature(false);
  const off = await file(hashes['model.onnx'], 'model.onnx');
  assert.equal(off.status, 403);
  assert.equal(off.body.code, 'FEATURE_DISABLED');
});

test('browsers report whether the model ran: counted, measured, without a person or text', async () => {
  await report({ model: { outcome: 'loaded', durationMs: 2400 } }).expect(202);
  await report({ model: { outcome: 'skipped', reason: 'device' } }).expect(202);
  await report({ model: { outcome: 'late' } }).expect(202);

  const reports = recorded['ihub.guardrail.browser.model.reports'];
  assert.deepEqual(
    reports.map(([, labels]) => [
      labels['guardrail.browser_model_outcome'],
      labels['guardrail.browser_model_reason']
    ]),
    [
      ['loaded', 'none'],
      ['skipped', 'device'],
      ['late', 'none']
    ]
  );
  for (const [, labels] of reports) {
    for (const key of Object.keys(labels)) assert.ok(METRIC_LABEL_KEYS.includes(key), key);
  }
  assert.deepEqual(recorded['ihub.guardrail.browser.model.load_duration'], [[2.4, {}]]);

  const events = await modelEvents();
  assert.equal(events.length, 3);
  assert.ok(events.every(event => event.src === 'browser' && event.uid !== 'u1'));
  clearGuardrailStatsCache();
  const summary = await getGuardrailSummary({ range: '24h' });
  assert.deepEqual(summary.browser.model, { loaded: 1, failed: 0, skipped: 1, late: 1 });
  assert.equal(summary.browser.people, 0, 'a loaded model is nothing a person did');
  assert.deepEqual(summary.bySource, [], 'no finding, so no row of the browser');
  assert.deepEqual((await queryGuardrailEvents({ range: '24h' })).items, []);
  const asked = await queryGuardrailEvents({ range: '24h', type: 'browser_model' });
  assert.equal(asked.items.length, 3);

  assert.equal((await report({ model: { outcome: 'fast' } })).status, 400);
  assert.equal((await report({ model: { outcome: 'failed', reason: 'My text' } })).status, 400);
  assert.equal((await report({})).status, 400);
});

test('a report may name only the kinds the browser was asked to find', async () => {
  const item = kinds => ({
    items: [{ guardrailId: 'people', type: 'masked_in_browser', kinds, appId: 'desk' }]
  });
  await report(item({ name: 1 })).expect(202);
  assert.equal((await report(item({ address: 1 }))).status, 400);
  useFeature(false);
  assert.equal((await report(item({ name: 1 }))).status, 400);
});

test('the schemas: a browser check on names needs the browser model; the catalogue offers one', () => {
  const parse = value => guardrailSchema.safeParse(value).success;
  assert.equal(parse(guardrail()), true);
  assert.equal(parse(guardrail({ browser: { enabled: true, mode: 'test' } })), false);
  const offered = ENTITY_MODEL_CATALOGUE.filter(entry => entry.settings.browser);
  assert.deepEqual(
    offered.map(entry => entry.id),
    ['newmean-pii-small']
  );
  const bytes = offered[0].files.reduce((sum, each) => sum + each.size, 0);
  assert.ok(bytes <= 15_000_000, 'the size agreed for browsers');
  assert.equal(modelConfigSchema.safeParse(model()).success, true);
});

// Last: it uses up the limit of the person.
test('too many downloads are refused with 429', async () => {
  let last;
  for (let i = 0; i < 260; i += 1) {
    last = await file(hashes['config.json'], 'config.json');
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.code, 'RATE_LIMITED');
});
