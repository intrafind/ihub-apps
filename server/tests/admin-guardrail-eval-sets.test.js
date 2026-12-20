// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Own sample texts of guardrail evaluation (#4433, slice 4):
 * `POST/PUT/DELETE /api/admin/guardrail-eval/sets`, `_duplicate`, `_export`.
 *
 * Pinned here: a set made in the editor or uploaded as JSONL or CSV answers
 * 201 with a `Location` and can be measured; a problem answers by line and
 * code, never with a text; a save needs the content hash it was made on;
 * shipped sets cannot be changed or deleted but can be copied; deleting a set
 * deletes its evaluations; the stored texts are ciphertext bound to their set;
 * and no text reaches the audit log.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { runHandler } from './helpers/runHandler.js';
import { startTestStorage } from './helpers/testStorage.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-guardrail-sets-')));
fs.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../routes/admin/guardrailEval.js');
const { default: configCache } = await import('../configCache.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog, queryAuditLog } = await import('../services/AuditLogService.js');
const { EvalRunner, _setEvalRunnerForTests } =
  await import('../services/guardrails/evaluation/EvalRunner.js');
const { getRunStore } = await import('../services/guardrails/evaluation/runStore.js');
const { SETS_NAMESPACE, MAX_CUSTOM_SETS, _resetSetStoreForTests } =
  await import('../services/guardrails/evaluation/setStore.js');
const { getStorage, readFacet } = await import('../storage/bootstrap.js');
const { default: tokenStorageService } = await import('../services/TokenStorageService.js');

const SENTINEL = 'ZZ-SENTINEL-7781';

const routes = [];
const recorder = Object.fromEntries(
  ['get', 'post', 'put', 'delete'].map(method => [
    method,
    (routePath, ...handlers) => routes.push({ method, routePath, handlers })
  ])
);
registerRoutes(recorder);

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

async function call(method, pattern, { body, params = {}, query = {}, headers = {} } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = {
    method: method.toUpperCase(),
    params,
    body,
    query,
    headers: lower,
    get: name => lower[String(name).toLowerCase()],
    is: () => false,
    user: { id: 'admin', username: 'admin', groups: ['admins'] },
    ip: '127.0.0.1',
    originalUrl: `/api/admin/guardrail-eval${pattern}`
  };
  const res = makeResponse();
  const { handlers } = route(method, pattern);
  await runHandler(handlers[handlers.length - 1], req, res);
  return res;
}

const ENTRIES = [
  {
    id: 'own-1',
    text: `Bitte überweisen Sie auf DE89 3704 0044 0532 0130 00. ${SENTINEL}`,
    expect: [{ start: 25, end: 52, kind: 'iban' }]
  },
  { id: 'own-2', text: `Hier steht nichts. ${SENTINEL}`, expect: [] }
];

let storage;
let runner;
const originalGetGuardrails = configCache.getGuardrails;

before(async () => {
  storage = await startTestStorage({ prefix: 'ihub-guardrail-sets-storage-' });
  await tokenStorageService.initializeEncryptionKey();
  configCache.getGuardrails = () => ({ version: 1, guardrails: [] });
});

after(async () => {
  configCache.getGuardrails = originalGetGuardrails;
  await storage.stop();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  runner = new EvalRunner();
  _setEvalRunnerForTests(runner);
  _resetSetStoreForTests();
  for (const run of await getRunStore().all()) await getRunStore().remove(run.id);
  const listed = await call('get', '/sets');
  for (const set of listed.body.items.filter(item => !item.shipped)) {
    await call('delete', '/sets/:setId', { params: { setId: set.id } });
  }
});

async function createOwn(entries = ENTRIES, name = 'Support tickets') {
  const res = await call('post', '/sets', { body: { name, language: 'de', entries } });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res.body;
}

describe('own sample texts', () => {
  it('makes a set in the editor, lists it after the shipped ones and measures it', async () => {
    const set = await createOwn();
    assert.match(set.id, /^set_/);
    assert.equal(set.shipped, false);
    assert.equal(set.entries, 2);
    assert.deepEqual(set.kinds, { iban: 1 });
    assert.match(set.contentHash, /^sha256:/);
    assert.equal(set.texts, undefined);
    const listed = await call('get', '/sets');
    const ids = listed.body.items.map(item => item.id);
    assert.deepEqual(ids.slice(0, 2), ['shipped-de-mixed-v1', 'shipped-en-mixed-v1']);
    assert.equal(ids[2], set.id);
    const entries = await call('get', '/sets/:setId/entries', { params: { setId: set.id } });
    assert.equal(entries.body.items[0].text, ENTRIES[0].text);
    const started = await call('post', '/runs', {
      body: {
        setId: set.id,
        detectors: [{ kind: 'detector', type: 'builtin', patterns: ['iban'] }]
      }
    });
    assert.equal(started.statusCode, 202, JSON.stringify(started.body));
    await runner.idle();
    const run = await call('get', '/runs/:runId', { params: { runId: started.body.id } });
    assert.equal(run.body.state, 'done');
    assert.equal(run.body.detectors[0].byKind.iban.recall, 1);
  });

  it('answers a problem by text and code, never with the text', async () => {
    const res = await call('post', '/sets', {
      body: {
        name: 'Broken',
        language: 'de',
        entries: [{ text: SENTINEL, expect: [{ start: 0, end: 3, kind: 'name', value: 'nope' }] }]
      }
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'GUARDRAIL_EVAL_SET_INVALID');
    assert.deepEqual(res.body.details.errors, [
      { line: 1, path: 'expect[0].value', code: 'valueMismatch' }
    ]);
    assert.ok(!JSON.stringify(res.body).includes(SENTINEL));
  });

  it('saves only on the content it was made on', async () => {
    const set = await createOwn();
    const changed = [...ENTRIES, { text: 'Noch ein Text.' }];
    const stale = await call('put', '/sets/:setId', {
      params: { setId: set.id },
      headers: { 'If-Match': '"sha256:other"' },
      body: { name: 'Renamed', language: 'de', entries: changed }
    });
    assert.equal(stale.statusCode, 412);
    assert.equal(stale.body.code, 'GUARDRAIL_EVAL_SET_CHANGED');
    const saved = await call('put', '/sets/:setId', {
      params: { setId: set.id },
      headers: { 'If-Match': `"${set.revision}"` },
      body: { name: 'Renamed', language: 'de', entries: changed }
    });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.name, 'Renamed');
    assert.equal(saved.body.entries, 3);
    assert.notEqual(saved.body.contentHash, set.contentHash);
    const entries = await call('get', '/sets/:setId/entries', { params: { setId: set.id } });
    assert.equal(entries.body.items[2].id, 't-0001');
    // One version of the texts is kept, the old one deleted.
    const blobs = readFacet(getStorage(), 'blobs');
    const keys = (await blobs.list(SETS_NAMESPACE, { prefix: `${set.id}__` })).items.map(
      b => b.key
    );
    assert.equal(keys.length, 1);
  });

  it('needs If-Match, and a rename made meanwhile conflicts too', async () => {
    const set = await createOwn();
    const body = { name: 'Renamed', language: 'de', entries: ENTRIES };
    const without = await call('put', '/sets/:setId', { params: { setId: set.id }, body });
    assert.equal(without.statusCode, 428);
    assert.equal(without.body.code, 'GUARDRAIL_EVAL_SET_IF_MATCH_REQUIRED');
    const renamed = await call('put', '/sets/:setId', {
      params: { setId: set.id },
      headers: { 'If-Match': `"${set.revision}"` },
      body
    });
    assert.equal(renamed.statusCode, 200);
    assert.equal(renamed.headers.etag, `"${renamed.body.revision}"`);
    // Same texts, so the same contentHash: the old revision still conflicts.
    const late = await call('put', '/sets/:setId', {
      params: { setId: set.id },
      headers: { 'If-Match': `"${set.revision}"` },
      body: { ...body, name: 'Other name' }
    });
    assert.equal(late.statusCode, 412);
  });

  it('refuses a change while an evaluation waits for or measures the set', async () => {
    const set = await createOwn();
    await call('post', '/runs', {
      body: {
        setId: set.id,
        detectors: [{ kind: 'detector', type: 'builtin', patterns: ['iban'] }]
      }
    });
    const busy = await call('put', '/sets/:setId', {
      params: { setId: set.id },
      headers: { 'If-Match': `"${set.revision}"` },
      body: { name: 'x', language: 'de', entries: ENTRIES }
    });
    assert.equal(busy.statusCode, 409);
    assert.equal(busy.body.code, 'GUARDRAIL_EVAL_SET_IN_USE');
    await runner.idle();
  });

  it('keeps marks made on decomposed accents and Windows line breaks', async () => {
    // As a browser textarea or a tool counts: on the text as it was pasted.
    const text = 'Zeile eins\r\nHerr Mu\u0308ller ruft an.';
    const start = text.indexOf('Mu');
    const set = await createOwn([
      {
        text,
        expect: [
          { start, end: start + 7, kind: 'name', value: 'Mu\u0308ller' },
          { start, end: start + 7, kind: 'name', value: 'Mu\u0308ller' }
        ]
      }
    ]);
    const entries = await call('get', '/sets/:setId/entries', { params: { setId: set.id } });
    const [entry] = entries.body.items;
    assert.equal(entry.text, 'Zeile eins\nHerr Müller ruft an.');
    // One mark: the same passage twice would always count once as missed.
    assert.deepEqual(entry.expect, [{ start: 16, end: 22, kind: 'name', value: 'Müller' }]);
  });

  it('refuses editor sets larger than an upload may be', async () => {
    const long = 'x'.repeat(19000);
    const entries = Array.from({ length: 300 }, () => ({ text: long }));
    const res = await call('post', '/sets', { body: { name: 'Big', language: 'de', entries } });
    assert.equal(res.statusCode, 413);
    assert.equal(res.body.code, 'GUARDRAIL_EVAL_SET_TOO_LARGE');
  });

  it('keeps shipped sets as they are, but copies them', async () => {
    const params = { setId: 'shipped-de-mixed-v1' };
    const put = await call('put', '/sets/:setId', {
      params,
      body: { name: 'x', language: 'de', entries: [{ text: 'x' }] }
    });
    assert.equal(put.statusCode, 409);
    assert.equal(put.body.code, 'GUARDRAIL_EVAL_SET_READ_ONLY');
    const del = await call('delete', '/sets/:setId', { params });
    assert.equal(del.statusCode, 409);
    const copy = await call('post', '/sets/:setId/_duplicate', { params, body: {} });
    assert.equal(copy.statusCode, 201, JSON.stringify(copy.body));
    assert.match(copy.headers.location, new RegExp(`/sets/${copy.body.id}$`));
    assert.equal(copy.body.entries, 100);
    assert.match(copy.body.name, /\(copy\)$/);
  });

  it('exports JSONL and CSV and audits it with ids and counts only', async () => {
    const set = await createOwn();
    const jsonl = await call('get', '/sets/:setId/_export', { params: { setId: set.id } });
    assert.equal(jsonl.statusCode, 200);
    assert.match(jsonl.headers['content-disposition'], new RegExp(`${set.id}\\.jsonl`));
    assert.equal(jsonl.body.trim().split('\n').length, 2);
    const csv = await call('get', '/sets/:setId/_export', {
      params: { setId: set.id },
      query: { format: 'csv' }
    });
    assert.match(csv.headers['content-type'], /^text\/csv/);
    assert.ok(csv.body.startsWith('id,text,kind,value,start,end,tags'));
    await flushAuditLog();
    const entries = JSON.stringify(await queryAuditLog({ limit: 200 }));
    assert.ok(entries.includes(set.id));
    assert.ok(!entries.includes(SENTINEL));
  });

  it('deletes a set with its evaluations, but not while one measures it', async () => {
    const set = await createOwn();
    const started = await call('post', '/runs', {
      body: {
        setId: set.id,
        detectors: [{ kind: 'detector', type: 'builtin', patterns: ['iban'] }]
      }
    });
    const busy = await call('delete', '/sets/:setId', { params: { setId: set.id } });
    assert.equal(busy.statusCode, 409);
    assert.equal(busy.body.code, 'GUARDRAIL_EVAL_SET_IN_USE');
    await runner.idle();
    const del = await call('delete', '/sets/:setId', { params: { setId: set.id } });
    assert.equal(del.statusCode, 204);
    assert.equal(await getRunStore().get(started.body.id), null);
    const gone = await call('get', '/sets/:setId', { params: { setId: set.id } });
    assert.equal(gone.statusCode, 404);
  });

  it('stores the texts as ciphertext bound to their set', async () => {
    const set = await createOwn();
    const other = await createOwn([{ text: 'Ein anderer Text.' }], 'Other');
    const blobs = readFacet(getStorage(), 'blobs');
    const documents = readFacet(getStorage(), 'documents');
    const [stored] = (await blobs.list(SETS_NAMESPACE, { prefix: `${set.id}__` })).items;
    const blob = await blobs.get(SETS_NAMESPACE, stored.key);
    assert.ok(!blob.data.includes(Buffer.from(SENTINEL)));
    assert.ok(!blob.data.includes(Buffer.from('DE89')));
    // The texts of one set under the other set's record do not open.
    const otherDoc = await documents.get(SETS_NAMESPACE, other.id);
    await blobs.put(SETS_NAMESPACE, otherDoc.data.texts.blobKey, blob.data);
    _resetSetStoreForTests();
    const res = await call('get', '/sets/:setId/entries', { params: { setId: other.id } });
    assert.notEqual(res.statusCode, 200);
    assert.ok(!JSON.stringify(res.body).includes(SENTINEL));
  });

  it(`refuses more than ${MAX_CUSTOM_SETS} own sets`, async () => {
    for (let i = 0; i < MAX_CUSTOM_SETS; i++) await createOwn([{ text: `Text ${i}` }], `Set ${i}`);
    const res = await call('post', '/sets', {
      body: { name: 'One more', language: 'de', entries: [{ text: 'x' }] }
    });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'GUARDRAIL_EVAL_SET_LIMIT');
  });
});

describe('uploading a file', () => {
  let server;
  let base;

  before(async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.user = { id: 'admin', username: 'admin', groups: ['admins'] };
      next();
    });
    for (const entry of routes) {
      app[entry.method](entry.routePath, entry.handlers[entry.handlers.length - 1]);
    }
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}${routes[0].routePath.replace(/\/api\/admin\/guardrail-eval.*$/, '')}/api/admin/guardrail-eval`;
  });

  after(() => server.close());

  async function upload(content, { format = 'jsonl', name = 'Uploaded' } = {}) {
    const form = new FormData();
    form.set('name', name);
    form.set('language', 'en');
    form.set('format', format);
    form.set('file', new Blob([content]), `set.${format}`);
    const res = await fetch(`${base}/sets`, { method: 'POST', body: form });
    return { status: res.status, body: await res.json(), location: res.headers.get('location') };
  }

  it('reads JSONL and CSV files', async () => {
    const jsonl = await upload(ENTRIES.map(entry => JSON.stringify(entry)).join('\n'));
    assert.equal(jsonl.status, 201, JSON.stringify(jsonl.body));
    assert.equal(jsonl.body.entries, 2);
    assert.ok(jsonl.location.endsWith(`/sets/${jsonl.body.id}`));
    const csv = await upload(
      'id,text,kind,value\n1,Mail anna@example.org,email,anna@example.org\n',
      {
        format: 'csv'
      }
    );
    assert.equal(csv.status, 201, JSON.stringify(csv.body));
    assert.deepEqual(csv.body.kinds, { email: 1 });
  });

  it('refuses a file that is not UTF-8', async () => {
    // "Müller" as Windows-1252, the default of a CSV saved by German Excel.
    const latin1 = Buffer.from('id,text,kind,value\n1,Herr M\xfcller,name,M\xfcller\n', 'latin1');
    const res = await upload(latin1, { format: 'csv' });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body.details.errors, [{ line: 0, path: '', code: 'notUtf8' }]);
  });

  it('reports a bad line by number and refuses a file over 5 MB before reading it', async () => {
    const bad = await upload(`{"text":"${SENTINEL}"}\n{oops`);
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body.details.errors, [{ line: 2, path: '', code: 'invalidJson' }]);
    assert.ok(!JSON.stringify(bad.body).includes(SENTINEL));
    const large = await upload('x'.repeat(6 * 1024 * 1024));
    assert.equal(large.status, 413);
    assert.equal(large.body.code, 'GUARDRAIL_EVAL_SET_TOO_LARGE');
  });
});
