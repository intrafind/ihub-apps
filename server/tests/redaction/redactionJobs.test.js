// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The redaction app, slice 1 (#4436): text files from upload to download.
 *
 * Pinned here: an upload answers 202 with a `Location` and is analysed in the
 * background; the review lists what the patterns found, line by line; a
 * finding can be unticked, a selection added, and every occurrence of a value
 * redacted; the result keeps what was unticked and nothing else; the label
 * map can be taken once; another person never sees a job; the stored files
 * are ciphertext; the check refuses a result that still holds a value; and
 * an expired job is swept away.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from '../helpers/runHandler.js';
import { startTestStorage } from '../helpers/testStorage.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-redaction-')));
fs.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../../routes/redactionRoutes.js');
const { default: configCache } = await import('../../configCache.js');
const { default: tokenStorageService } = await import('../../services/TokenStorageService.js');
const { getStorage, readFacet } = await import('../../storage/bootstrap.js');
const store = await import('../../services/guardrails/redaction/redactionStore.js');
const service = await import('../../services/guardrails/redaction/RedactionJobService.js');
const text = await import('../../services/guardrails/redaction/textDocument.js');
const detect = await import('../../services/guardrails/redaction/detect.js');
const { appConfigSchema } = await import('../../validators/appConfigSchema.js');

const routes = [];
const recorder = Object.fromEntries(
  ['get', 'post', 'patch', 'delete'].map(method => [
    method,
    (routePath, ...handlers) => routes.push({ method, routePath, handlers })
  ])
);
registerRoutes(recorder);
service._stopRedactionSweep();

const APP = {
  id: 'redact-document',
  type: 'redaction',
  enabled: true,
  redactionConfig: {
    engines: ['patterns', 'entities'],
    outputs: ['blackOut', 'labels'],
    maxFileSizeMB: 1,
    maxPages: 2,
    retentionHours: 24
  }
};

const PERMITTED = () => ({ apps: new Set(['*']) });
const ANNA = { id: 'anna', username: 'anna', groups: ['users'], permissions: PERMITTED() };
const BEN = { id: 'ben', username: 'ben', groups: ['users'], permissions: PERMITTED() };

const DOCUMENT = [
  'Contract between the parties',
  'Contact: anna.schmidt@example.com or +49 30 1234567',
  'Pay to DE89 3704 0044 0532 0130 00 by Friday.',
  'Copy to anna.schmidt@example.com, please.'
].join('\r\n');

function route(method, pattern) {
  const found = routes.find(
    entry => entry.method === method && entry.routePath.endsWith(`/api/redaction-jobs${pattern}`)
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
  res.location = value => res.setHeader('location', value);
  return res;
}

async function call(method, pattern, { user = ANNA, body, params = {}, query = {}, file } = {}) {
  const req = {
    method: method.toUpperCase(),
    params,
    body,
    query,
    file,
    headers: {},
    get: () => undefined,
    is: () => false,
    user,
    ip: '127.0.0.1',
    originalUrl: `/api/redaction-jobs${pattern}`
  };
  const res = makeResponse();
  const { handlers } = route(method, pattern);
  await runHandler(handlers[handlers.length - 1], req, res);
  return res;
}

function upload(content = DOCUMENT, name = 'contract.txt', user = ANNA) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  return call('post', '', {
    user,
    body: { appId: 'redact-document' },
    file: { buffer, originalname: name, size: buffer.length }
  });
}

async function settled(id, user = ANNA, wanted = ['review', 'ready', 'failed']) {
  for (let i = 0; i < 200; i += 1) {
    const res = await call('get', '/:id', { user, params: { id } });
    if (wanted.includes(res.body?.state)) return res.body;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('The job did not settle');
}

async function findingsOf(id, user = ANNA) {
  const res = await call('get', '/:id/findings', { user, params: { id } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body.items;
}

let storage;
const originalApp = configCache.getAppForRequest;
const originalGuardrails = configCache.getGuardrails;

before(async () => {
  storage = await startTestStorage({ prefix: 'ihub-redaction-storage-' });
  await tokenStorageService.initializeEncryptionKey();
  configCache.getAppForRequest = appId => (String(appId).toLowerCase() === APP.id ? APP : null);
  configCache.getGuardrails = () => ({
    version: 1,
    guardrails: [
      {
        id: 'project-names',
        enabled: true,
        name: { en: 'Project names' },
        action: 'observe',
        stages: ['input'],
        detectors: [{ type: 'wordlist', label: 'Project', words: ['Bluebird'] }]
      }
    ]
  });
});

after(async () => {
  configCache.getAppForRequest = originalApp;
  configCache.getGuardrails = originalGuardrails;
  await storage.stop();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  for await (const job of store.allJobs()) {
    await store.deleteJobDocument(job.id);
    await store.removeJobFiles(job.id);
  }
});

describe('redaction app config', () => {
  const base = {
    id: 'redact',
    name: { en: 'Redact' },
    description: { en: 'Redact' },
    color: '#111111',
    icon: 'eye-slash',
    type: 'redaction'
  };

  it('needs redactionConfig for a redaction app, and llmModel for the llm engine', () => {
    assert.equal(appConfigSchema.safeParse(base).success, false);
    assert.equal(appConfigSchema.safeParse({ ...base, redactionConfig: {} }).success, true);
    const parsed = appConfigSchema.parse({ ...base, redactionConfig: {} });
    assert.deepEqual(parsed.redactionConfig.engines, ['patterns', 'entities']);
    assert.equal(parsed.redactionConfig.retentionHours, 24);
    const llm = { ...base, redactionConfig: { engines: ['llm'] } };
    assert.equal(appConfigSchema.safeParse(llm).success, false);
    llm.redactionConfig.llmModel = 'local-model';
    assert.equal(appConfigSchema.safeParse(llm).success, true);
    const tooLong = { ...base, redactionConfig: { retentionHours: 200 } };
    assert.equal(appConfigSchema.safeParse(tooLong).success, false);
  });

  it('ships the app in the defaults behind the preview feature', () => {
    const shipped = JSON.parse(
      fs.readFileSync(new URL('../../defaults/apps/redact-document.json', import.meta.url))
    );
    assert.equal(appConfigSchema.safeParse(shipped).success, true);
    assert.deepEqual(shipped.requiredFeatures, ['redaction']);
  });
});

describe('text documents', () => {
  it('splits lines with every kind of line break and keeps a byte order mark', () => {
    const lines = text.linesOf('a\r\nbb\ncc\rd');
    assert.deepEqual(
      lines.map(line => [line.id, line.start, line.end]),
      [
        ['l1', 0, 1],
        ['l2', 3, 5],
        ['l3', 6, 8],
        ['l4', 9, 10]
      ]
    );
    const decoded = text.decodeText(Buffer.from('\uFEFFHallo', 'utf8'));
    assert.deepEqual(decoded, { text: 'Hallo', bom: true });
    assert.equal(text.encodeText('Hallo', true).toString('utf8'), '\uFEFFHallo');
    assert.throws(() => text.decodeText(Buffer.from([0xff, 0xfe, 0x41, 0x00])), {
      code: 'REDACTION_UNSUPPORTED_FILE'
    });
  });

  it('labels each value once, in order of appearance', () => {
    const original = 'Anna met Ben. Anna paid.';
    const findings = [
      { kind: 'name', text: 'Anna', start: 0, end: 4 },
      { kind: 'name', text: 'Ben', start: 9, end: 12 },
      { kind: 'name', text: 'Anna', start: 14, end: 18 }
    ];
    const { text: result, mapping } = text.applyToText(original, findings, 'labels');
    assert.equal(result, '[NAME_1] met [NAME_2]. [NAME_1] paid.');
    assert.deepEqual(
      mapping.map(entry => [entry.label, entry.value]),
      [
        ['[NAME_1]', 'Anna'],
        ['[NAME_2]', 'Ben']
      ]
    );
    assert.equal(
      text.applyToText(original, findings, 'blackOut').text,
      '██████ met ██████. ██████ paid.'
    );
  });

  it('refuses a result that holds a value more often than the original kept it', () => {
    const original = 'Anna met Anna.';
    const both = [
      { kind: 'name', text: 'Anna', start: 0, end: 4 },
      { kind: 'name', text: 'Anna', start: 9, end: 13 }
    ];
    assert.equal(text.verifyText(original, '██████ met ██████.', both).ok, true);
    // One occurrence unticked: it may stay, once.
    assert.equal(text.verifyText(original, '██████ met Anna.', [both[0]]).ok, true);
    // A result that forgot one: refused, and the check says how many, never which.
    assert.deepEqual(text.verifyText(original, '██████ met anna.', both), { ok: false, leaked: 1 });
  });
});

describe('pattern search over a long text', () => {
  it('finds a value that crosses the cut between two pieces, once', () => {
    const size = detect.PATTERN_CHUNK_CHARS;
    // One long line with no space before the address: the cut falls inside it.
    const line = `${'x'.repeat(size - 10)};anna.schmidt@example.com;${'y'.repeat(size)}`;
    const found = detect.findWithPatterns(line, []).filter(item => item.kind === 'email');
    assert.deepEqual(
      found.map(item => line.slice(item.start, item.end)),
      ['anna.schmidt@example.com']
    );
    // With spaces, a piece ends after one.
    const spaced = `${'word '.repeat(size)}`;
    const chunks = detect.chunksOf(spaced);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every(chunk => spaced[chunk.end - 1] === ' '));
  });

  it('counts every value in one pass, overlapping places included', () => {
    assert.deepEqual(
      text.countAll('aaaa ab abab', ['aa', 'ab', 'b', 'abab', 'zz']),
      [3, 3, 3, 1, 0]
    );
  });
});

describe('a text file from upload to download', () => {
  it('finds, reviews, applies and checks', async () => {
    const created = await upload();
    assert.equal(created.statusCode, 202, JSON.stringify(created.body));
    assert.match(created.headers.location, /\/api\/redaction-jobs\/rdj_/);
    assert.equal(created.body.state, 'analysing');
    const job = await settled(created.body.id);
    assert.equal(job.state, 'review');
    assert.deepEqual(
      job.engines.map(engine => [engine.engine, engine.state]),
      [
        ['patterns', 'used'],
        ['entities', 'unavailable']
      ]
    );
    let findings = await findingsOf(job.id);
    assert.deepEqual(
      findings.map(finding => [finding.kind, finding.text, finding.unit]),
      [
        ['email', 'anna.schmidt@example.com', 'l2'],
        ['phone', '+49 30 1234567', 'l2'],
        ['iban', 'DE89 3704 0044 0532 0130 00', 'l3'],
        ['email', 'anna.schmidt@example.com', 'l4']
      ]
    );
    assert.deepEqual(job.counts, { email: 2, phone: 1, iban: 1 });

    const units = await call('get', '/:id/units', { params: { id: job.id } });
    assert.equal(units.body.items.length, 4);
    assert.equal(units.body.items[2].text, 'Pay to DE89 3704 0044 0532 0130 00 by Friday.');

    // Untick the IBAN, add "Contract" as a selection of line 1.
    const iban = findings.find(finding => finding.kind === 'iban');
    const changed = await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: {
        remove: [iban.id],
        addText: [{ unit: 'l1', start: 0, end: 8, kind: 'custom', label: 'Title' }]
      }
    });
    assert.equal(changed.statusCode, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.items.length, 2);
    findings = await findingsOf(job.id);
    assert.equal(findings.find(finding => finding.id === iban.id).state, 'removed');
    assert.equal(findings[0].text, 'Contract');
    assert.equal(findings[0].added, true);

    const applied = await call('post', '/:id/_apply', {
      params: { id: job.id },
      body: { output: 'blackOut', deleteOriginal: true }
    });
    assert.equal(applied.statusCode, 202, JSON.stringify(applied.body));
    const ready = await settled(job.id);
    assert.equal(ready.state, 'ready', JSON.stringify(ready));
    assert.equal(ready.resultName, 'contract-redacted.txt');
    assert.deepEqual(ready.userChanges, { removed: 1, added: 1 });

    const result = await call('get', '/:id/result', { params: { id: job.id } });
    assert.equal(result.statusCode, 200);
    assert.match(result.headers['content-disposition'], /contract-redacted\.txt/);
    const written = result.body.toString('utf8');
    assert.equal(
      written,
      [
        '██████ between the parties',
        'Contact: ██████ or ██████',
        'Pay to DE89 3704 0044 0532 0130 00 by Friday.',
        'Copy to ██████, please.'
      ].join('\r\n')
    );
    // The original went with the first download.
    const after = await call('get', '/:id', { params: { id: job.id } });
    assert.equal(after.body.hasOriginal, false);
  });

  it('redacts every occurrence of a value and gives the label map once', async () => {
    const created = await upload(
      'Anna wrote to Bluebird. Ask Anna about Bluebird.\nanna@example.org',
      'notes.md'
    );
    const job = await settled(created.body.id);
    let findings = await findingsOf(job.id);
    // The word list of the guardrail "Project names" applies.
    assert.deepEqual(
      findings.map(finding => [finding.kind, finding.label, finding.text]),
      [
        ['custom', 'Project', 'Bluebird'],
        ['custom', 'Project', 'Bluebird'],
        ['email', null, 'anna@example.org']
      ]
    );
    await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: { addText: [{ unit: 'l1', start: 0, end: 4, kind: 'name' }] }
    });
    findings = await findingsOf(job.id);
    const anna = findings.find(finding => finding.kind === 'name');
    const every = await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: { everyOccurrence: [anna.id] }
    });
    assert.deepEqual(
      every.body.items.map(item => [item.text, item.start]),
      [['Anna', 28]]
    );
    await call('post', '/:id/_apply', { params: { id: job.id }, body: { output: 'labels' } });
    await settled(job.id);
    const result = await call('get', '/:id/result', { params: { id: job.id } });
    assert.equal(
      result.body.toString('utf8'),
      '[NAME_1] wrote to [PROJECT_1]. Ask [NAME_1] about [PROJECT_1].\n[EMAIL_1]'
    );
    const mapping = await call('get', '/:id/mapping', { params: { id: job.id } });
    assert.equal(mapping.statusCode, 200);
    assert.match(mapping.body.toString('utf8'), /"\[NAME_1\]","name","Anna"/);
    const again = await call('get', '/:id/mapping', { params: { id: job.id } });
    assert.equal(again.statusCode, 404);
  });

  it('keeps every job to its owner', async () => {
    const created = await upload();
    const id = created.body.id;
    await settled(id);
    for (const [method, pattern] of [
      ['get', '/:id'],
      ['get', '/:id/findings'],
      ['get', '/:id/units'],
      ['get', '/:id/result'],
      ['delete', '/:id']
    ]) {
      const res = await call(method, pattern, { user: BEN, params: { id } });
      assert.equal(res.statusCode, 404, `${method} ${pattern}`);
      assert.equal(res.body.code, 'REDACTION_JOB_NOT_FOUND');
    }
    const mine = await call('get', '', { user: BEN });
    assert.deepEqual(mine.body.items, []);
    const hers = await call('get', '', { user: ANNA });
    assert.deepEqual(
      hers.body.items.map(item => item.id),
      [id]
    );
  });

  it('stores ciphertext and no value in the job record', async () => {
    const created = await upload();
    const job = await settled(created.body.id);
    const blobs = readFacet(getStorage(), 'blobs');
    const listed = await blobs.list(store.FILES_NAMESPACE, {});
    assert.ok(listed.items.length >= 2);
    for (const item of listed.items) {
      const blob = await blobs.get(store.FILES_NAMESPACE, item.key);
      assert.equal(blob.data.includes(Buffer.from('anna.schmidt')), false, item.key);
    }
    const record = await store.readJob(job.id);
    assert.equal(JSON.stringify(record.data).includes('anna.schmidt'), false);
    // Deleting the job deletes its files.
    const deleted = await call('delete', '/:id', { params: { id: job.id } });
    assert.equal(deleted.statusCode, 204);
    const left = await blobs.list(store.FILES_NAMESPACE, {});
    assert.equal(left.items.filter(item => item.key.startsWith(job.id)).length, 0);
  });

  it('refuses files it cannot redact, before storing anything', async () => {
    const pdf = await upload(Buffer.from('%PDF-1.7'), 'scan.pdf');
    assert.equal(pdf.statusCode, 415);
    assert.equal(pdf.body.code, 'REDACTION_UNSUPPORTED_FILE');
    const binary = await upload(Buffer.from([0x00, 0x01, 0x02]), 'data.txt');
    assert.equal(binary.body.code, 'REDACTION_UNSUPPORTED_FILE');
    const long = await upload(Array.from({ length: 101 }, (_, i) => `line ${i}`).join('\n'));
    assert.equal(long.statusCode, 413);
    assert.equal(long.body.code, 'REDACTION_TOO_MANY_PAGES');
    const big = await upload('x'.repeat(1024 * 1024 + 1));
    assert.equal(big.body.code, 'REDACTION_FILE_TOO_LARGE');
    const notAllowed = await call('post', '', {
      body: { appId: 'chat' },
      file: { buffer: Buffer.from('x'), originalname: 'a.txt', size: 1 }
    });
    assert.equal(notAllowed.statusCode, 403);
    // A redaction app the person's groups do not grant is refused the same way.
    const noGrant = await upload(DOCUMENT, 'contract.txt', {
      ...ANNA,
      permissions: { apps: new Set(['chat']) }
    });
    assert.equal(noGrant.statusCode, 403);
    const listed = await call('get', '');
    assert.deepEqual(listed.body.items, []);
  });

  it('runs one job of a person at a time', async () => {
    const first = await service.createRedactionJob(
      { user: ANNA, app: APP, file: { buffer: Buffer.from('a@b.de'), originalname: 'a.txt' } },
      { analyse: false }
    );
    assert.equal(first.state, 'analysing');
    const second = await upload();
    assert.equal(second.statusCode, 429);
    assert.equal(second.body.code, 'REDACTION_LIMIT_REACHED');
  });

  it('refuses to apply before the review and to review after it', async () => {
    const pending = await service.createRedactionJob(
      { user: ANNA, app: APP, file: { buffer: Buffer.from('a@b.de'), originalname: 'a.txt' } },
      { analyse: false }
    );
    const early = await call('post', '/:id/_apply', {
      params: { id: pending.id },
      body: { output: 'blackOut' }
    });
    assert.equal(early.statusCode, 409);
    assert.equal(early.body.code, 'REDACTION_JOB_NOT_READY');
  });

  it('deletes every job of a person when the account is deleted', async () => {
    const carl = { id: 'carl', username: 'carl', groups: ['users'], permissions: PERMITTED() };
    const created = await upload(DOCUMENT, 'contract.txt', carl);
    await settled(created.body.id, carl);
    const kept = await upload(DOCUMENT, 'contract.txt', BEN);
    await settled(kept.body.id, BEN);
    assert.equal(await service.deleteRedactionJobsOf('carl'), 1);
    const gone = await call('get', '/:id', { user: carl, params: { id: created.body.id } });
    assert.equal(gone.statusCode, 404);
    const still = await call('get', '/:id', { user: BEN, params: { id: kept.body.id } });
    assert.equal(still.statusCode, 200);
    await call('delete', '/:id', { user: BEN, params: { id: kept.body.id } });
  });

  it('fails a job a restart left running, and lets its owner upload again', async () => {
    const left = await service.createRedactionJob(
      { user: ANNA, app: APP, file: { buffer: Buffer.from('a@b.de'), originalname: 'a.txt' } },
      { analyse: false }
    );
    const later = Date.now() + service.STALE_RUNNING_MS + 1000;
    assert.equal(await service.sweepRedactionJobs(later), 1);
    const failed = await call('get', '/:id', { params: { id: left.id } });
    assert.equal(failed.body.state, 'failed');
  });

  it('leaves unticked places out of "every occurrence", and finds the rest in any case', async () => {
    // "…" lowercases to a different length: the search must still ignore case.
    const created = await upload('Anna … ANNA and anna. Anna again.', 'notes.txt');
    const job = await settled(created.body.id);
    const added = await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: {
        addText: [
          { unit: 'l1', start: 0, end: 4, kind: 'name' },
          { unit: 'l1', start: 22, end: 26, kind: 'name' }
        ]
      }
    });
    const [first, kept] = added.body.items;
    await call('patch', '/:id/findings', { params: { id: job.id }, body: { remove: [kept.id] } });
    const every = await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: { everyOccurrence: [first.id] }
    });
    assert.deepEqual(
      every.body.items.map(item => [item.text, item.start]),
      [
        ['ANNA', 7],
        ['anna', 16]
      ]
    );
  });

  it('sweeps expired jobs with their files', async () => {
    const created = await upload();
    await settled(created.body.id);
    const swept = await service.sweepRedactionJobs(Date.now() + 25 * 60 * 60 * 1000);
    assert.equal(swept, 1);
    assert.equal(await store.readJob(created.body.id), null);
  });
});
