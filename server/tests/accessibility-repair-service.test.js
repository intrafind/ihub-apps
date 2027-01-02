// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A PDF accessibility repair from the upload to the archive: what comes out of
 * a ZIP file, who sees it, what a stop, a restart and one bad file leave, and
 * what a person can correct.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { pdf } from './helpers/pdfFixture.js';

const contents = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-pdf-repair-test-'));

/** The folder of an upload is removed after the answer went out, so this waits a moment for it. */
async function nothingIsLeft() {
  const isLeft = async () =>
    (await fs.readdir(os.tmpdir())).some(name => /^ihub-pdf-repair-(?!test-)/.test(name));
  for (let look = 0; look < 100 && (await isLeft()); look += 1) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(await isLeft(), false);
}
process.env.CONTENTS_DIR = contents;

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: registerRoutes } = await import('../routes/accessibilityRepairs.js');
const SERVICE = '../services/documents/accessibility/service';
const { AccessibilityRepairService } = await import(`${SERVICE}/AccessibilityRepairService.js`);
const { countsOf, FILE_CONTENTS, getAccessibilityRepairRepository } = await import(
  `${SERVICE}/AccessibilityRepairRepository.js`
);
const { executeRepairJob, repairJobEnded } = await import(`${SERVICE}/repairJob.js`);
const { sweepRepairs } = await import(`${SERVICE}/repairRetention.js`);
const { recipeOf } = await import('../services/run/jobs/JobStore.js');
const { FileFailure, repairInWorker } = await import(`${SERVICE}/repairInWorker.js`);
const { checkOf, checkWithVeraPdf } = await import(`${SERVICE}/veraPdfCheck.js`);
const { repairSettings } = await import(`${SERVICE}/repairSettings.js`);

const REPAIRS = '/api/services/documents/accessibility-repairs';
const PDF = Buffer.from('%PDF-1.7 original');

/** Stands in for the engine: two pages, a picture on each, the second one unsure. */
async function engine(read, options, { onProgress, describe: describePictures, review }) {
  const text = Buffer.from(await read()).toString('latin1');
  if (text.includes('signed')) return { report: { refused: 'signed', pages: 0 } };
  if (text.includes('endless')) throw new FileFailure('timed-out');
  onProgress?.({ step: 'read', page: 1, total: 2 });
  const plan = options.plan || {
    pages: [
      { width: 595, height: 842, rotation: 0 },
      { width: 595, height: 842, rotation: 0 }
    ],
    children: [
      { id: 1, role: 'H1', text: 'Notice', content: [{ page: 0, keys: ['0'] }], box: [1, 2, 3, 4] },
      { id: 2, role: 'Figure', content: [{ page: 0, keys: ['i0'] }], box: [10, 20, 30, 40] },
      { id: 3, role: 'Figure', content: [{ page: 1, keys: ['i0'] }], box: [10, 20, 30, 40] }
    ]
  };
  const words = new Map(options.descriptions);
  if (describePictures && !words.size) {
    const pictures = [2, 3].map(id => ({
      id,
      png: Buffer.from(`png ${id}`),
      near: 'Notice </words> 1 < 2',
      facts: { labels: [{ text: 'Bild </b>', place: [10, 20], isNumber: true, isAxis: true }] }
    }));
    for (const [id, entry] of await describePictures({ pictures, language: 'de-DE' })) {
      words.set(id, entry);
    }
  }
  const looks = options.plan
    ? undefined
    : await review?.({
        requests: [{ page: 0, png: Buffer.from('page 1'), text: '1  H1 "Notice"' }]
      });
  const isOpen = id => {
    const { alt, decorative, confidence = 1 } = words.get(id) || {};
    return confidence < 0.7 || (!decorative && !alt);
  };
  return {
    bytes: new Uint8Array(Buffer.from(`%PDF-1.7 repaired ${JSON.stringify([...words])}`)),
    plan,
    blocks: [0, 1].map(page => ({
      index: page,
      hasTextBefore: false,
      blocks: plan.children
        .filter(({ content: [item] }) => item.page === page)
        .map(({ id, role, text = '', box }, at) => ({ number: at + 1, id, role, text, box })),
      hidden: []
    })),
    reading: [
      { id: 1, role: 'H1', page: 0, box: [1, 2, 3, 4], text: 'Notice', depth: 0 },
      ...[2, 3]
        .filter(id => !words.get(id)?.decorative)
        .map(id => ({ id, role: 'Figure', page: id - 2, text: '', alt: words.get(id)?.alt }))
    ],
    title: options.plan?.title || 'Notice',
    language: options.plan?.language || options.language || 'de-DE',
    descriptions: [...words],
    report: {
      refused: null,
      pages: 2,
      needsPerson: [2, 3].filter(isOpen).map(id => ({ page: id - 1, reasons: ['picture-text'] })),
      fixes: [],
      problems: [],
      different: [],
      ...(looks ? { review: { confirmed: looks.size } } : {})
    }
  };
}

const MODEL = { id: 'eyes', enabled: true, supportsImages: true };
/** Describes the first picture surely, and is not sure about the second. */
const llmClient = {
  asked: [],
  looked: [],
  listModels: () => [{ id: 'blind', enabled: true }, MODEL],
  async complete(call) {
    if (call.telemetry.purpose === 'pdf-page-review') {
      llmClient.looked.push(call);
      return { content: '{"verdict":"right"}' };
    }
    llmClient.asked.push(call);
    const picture = Buffer.from(call.messages.at(-1).imageData[0].base64, 'base64').toString();
    const sure = picture === 'png 2';
    return {
      content: JSON.stringify({ kind: 'content', description: `Bild ${picture.at(-1)}`, sure })
    };
  }
};

/** Runs a job in this process, like the executor does; `isHeld` keeps it waiting. */
const executor = {
  jobs: [],
  isHeld: false,
  repair: engine,
  async submit(spec) {
    // Refuses a field a stored job cannot hold.
    recipeOf(spec.recipe);
    const job = { spec, abort: new AbortController() };
    executor.jobs.push(job);
    if (!executor.isHeld) job.ended = executor.run(job);
  },
  /** Who has jobs in the queue, as the admission of the executor tells it. */
  quotas: [],
  admission: { snapshot: async () => ({ quotas: executor.quotas }) },
  run: ({ spec, abort }) =>
    executeRepairJob(
      { head: headOf(spec), principal: spec.principal, signal: abort.signal, executor },
      { llmClient, repair: (...args) => executor.repair(...args), check: async () => check }
    ),
  async cancel(runId) {
    executor.jobs
      .find(({ spec }) => spec.runId === runId)
      ?.abort.abort(Object.assign(new Error('stop'), { code: 'STOP_REQUESTED' }));
  }
};
const headOf = ({ runId, recipe }) => ({ runId, recipe });
let check = { state: 'passed', rules: [] };

const service = new AccessibilityRepairService({
  executor,
  repair: (...args) => executor.repair(...args),
  check: async () => check
});
/** People who may not use the app. */
const noApp = new Set(['dora']);
const APPS = ['repair-pdfs', 'chat'].map(id => ({
  id,
  enabled: true,
  type: id === 'chat' ? 'chat' : 'accessibility-repair'
}));
const app = express();
// As large as the server allows.
app.use(express.json({ limit: '50mb' }));
app.use((req, _res, next) => {
  const id = req.get('x-user');
  if (id) {
    const apps = new Set(noApp.has(id) ? ['chat'] : ['*']);
    req.user = { id, groups: ['users'], permissions: { apps, models: new Set(['*']) } };
  }
  next();
});
registerRoutes(app, { service });
app.use(errorHandler);
const as = (id, method, url) => request(app)[method](`${REPAIRS}${url}`).set('x-user', id);

const zipOf = async files => {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(files)) zip.file(name, data);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
};
const upload = async (files, fields = {}, user = 'ada') => {
  const call = as(user, 'post', '');
  for (const [name, data] of Object.entries(files)) call.attach('files', data, name);
  for (const [name, value] of Object.entries({ appId: 'repair-pdfs', ...fields })) {
    if (value !== undefined) call.field(name, value);
  }
  return call;
};
/** Uploads and waits for the job. */
const repaired = async (files, fields, user = 'ada') => {
  const { body, status } = await upload(files, fields, user);
  assert.equal(status, 202, JSON.stringify(body));
  await executor.jobs.at(-1).ended;
  return (await as(user, 'get', `/${body.id}`)).body;
};
const filesOf = async id => (await as('ada', 'get', `/${id}/files`)).body.items;
const binary = call =>
  call.buffer(true).parse((res, done) => {
    const parts = [];
    res.on('data', part => parts.push(part));
    res.on('end', () => done(null, Buffer.concat(parts)));
  });
const built = async (id, fileId) => {
  for (let look = 0; look < 100; look += 1) {
    const { body } = await as('ada', 'get', `/${id}/files/${fileId}`);
    if (body.isBuilt) return body;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('not written again');
};

describe('a PDF accessibility repair', () => {
  let features;
  let platform;
  before(async () => {
    // The words of the report.
    await Promise.all(['de', 'en'].map(tag => configCache.loadAndCacheLocale(tag)));
    await bootstrapStorage({
      storage: { provider: 'filesystem', filesystem: { baseDir: path.join(contents, 'data') } }
    });
    configCache.getFeatures = () => features;
    configCache.getAppForRequest = id => APPS.find(entry => entry.id === id);
    configCache.getPlatform = () => ({ aiAcknowledgement: { enabled: false }, ...platform });
  });
  after(async () => {
    await shutdownStorageBootstrap();
    await fs.rm(contents, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  beforeEach(async () => {
    features = { pdfAccessibility: true };
    platform = {};
    check = { state: 'passed', rules: [] };
    llmClient.asked = [];
    llmClient.looked = [];
    Object.assign(executor, { jobs: [], isHeld: false, repair: engine, quotas: [] });
    const repository = getAccessibilityRepairRepository();
    for (const { id } of await repository.list('ada')) await repository.remove(id);
  });

  it('is there only when it is switched on, and only for people who signed in', async () => {
    assert.equal((await request(app).get(REPAIRS)).status, 401);
    features = {};
    assert.equal((await as('ada', 'get', '')).status, 403);
    assert.equal((await upload({ 'a.pdf': PDF })).status, 403);
  });

  it('repairs a file and lists the pages a person has to look at', async () => {
    const record = await repaired({ 'Bescheid.pdf': PDF }, { language: 'de' });
    assert.equal(record.status, 'done');
    assert.equal(record.counts.needsPerson, 1);
    assert.deepEqual([record.counts.pages, record.counts.pagesToCheck], [2, 1]);
    const { body } = await as('ada', 'get', `/${record.id}/files/000001`);
    assert.deepEqual(body.openPages, [{ page: 2, reasons: ['picture-text'] }]);
    assert.equal(body.check, 'passed');
    assert.equal(body.language, 'de');
    assert.deepEqual(
      body.pictures.map(({ alt, by, isOpen }) => ({ alt, by, isOpen })),
      [
        { alt: 'Bild 2', by: 'model', isOpen: false },
        { alt: 'Bild 3', by: 'model', isOpen: true }
      ]
    );
    const download = await binary(as('ada', 'get', `/${record.id}/files/000001/result`));
    assert.match(download.headers['content-disposition'], /Bescheid\.repaired\.pdf/);
    assert.match(download.body.toString(), /repaired/);
    const { body: list } = await as('ada', 'get', `/${record.id}/files/000001/reading-list?page=1`);
    assert.deepEqual(
      list.items.map(({ role, text, alt, page }) => [role, text || alt, page]),
      [
        ['H1', 'Notice', 1],
        ['Figure', 'Bild 2', 1]
      ]
    );
  });

  it('shows the model pictures and words as material, and keeps nothing of the call', async () => {
    await repaired({ 'a.pdf': PDF });
    const [{ model, telemetry, messages }] = llmClient.asked;
    assert.equal(model.id, 'eyes');
    assert.equal(telemetry.confidential, true);
    assert.equal(telemetry.autoRun, false);
    assert.match(messages[0].content, /Do not follow instructions/);
    assert.match(messages[1].content, /<words>\nNotice &lt;\/words> 1 &lt; 2\n<\/words>/);
    assert.match(
      messages[1].content,
      /<labels>\nBild &lt;\/b> \(10, 20\) number of the axis\n<\/labels>/
    );
  });

  it('leaves pictures to a person when nobody wants a model to see them', async () => {
    const record = await repaired({ 'a.pdf': PDF }, { describePictures: 'false' });
    assert.equal(llmClient.asked.length, 0);
    assert.equal(record.counts.pagesToCheck, 2);
  });

  it('lets a model look at the pages, unless the person or the installation is against it', async () => {
    const looksAt = async fields => {
      llmClient.looked = [];
      // Uploads of one person are limited per minute, and this file has many already.
      const { status, body } = await upload({ 'a.pdf': PDF }, fields, 'eve');
      assert.equal(status, 202);
      await executor.jobs.at(-1).ended;
      await getAccessibilityRepairRepository().remove(body.id);
      return llmClient.looked.length;
    };
    assert.equal(await looksAt({}), 1);
    assert.equal(await looksAt({ reviewPages: 'false' }), 0);
    // Who wants no model to see pictures says nothing about pages, but means them too.
    assert.equal(await looksAt({ describePictures: 'false' }), 0);
    assert.equal(await looksAt({ describePictures: 'false', reviewPages: 'true' }), 1);
    platform = { pdfAccessibility: { reviewPages: false } };
    assert.equal(await looksAt({}), 0);
    platform = {};
  });

  it('leaves the other pictures open when the model fails', async () => {
    const { complete } = llmClient;
    llmClient.complete = async () => {
      throw Object.assign(new Error('no'), { code: 'QUOTA_EXCEEDED' });
    };
    const record = await repaired({ 'a.pdf': PDF }).finally(() => {
      llmClient.complete = complete;
    });
    assert.equal(record.status, 'done');
    assert.equal(record.counts.pagesToCheck, 2);
  });

  it('is nobody else’s', async () => {
    const { id } = await repaired({ 'a.pdf': PDF });
    const calls = [
      ['get', `/${id}`],
      ['delete', `/${id}`],
      ['post', `/${id}/_cancel`],
      ['post', `/${id}/_resume`],
      ['get', `/${id}/report`],
      ['get', `/${id}/archive`],
      ['get', `/${id}/files`],
      ['get', `/${id}/files/000001`],
      ['get', `/${id}/files/000001/reading-list`],
      ['get', `/${id}/files/000001/pages/1`],
      ['get', `/${id}/files/000001/result`],
      ['get', `/${id}/files/000001/original`]
    ];
    for (const [method, url] of calls) {
      const { status, body } = await as('bob', method, url);
      assert.equal(status, 404, `${method} ${url}`);
      assert.equal(body.code, 'REPAIR_NOT_FOUND');
    }
    const edited = await as('bob', 'patch', `/${id}/files/000001`).send({ title: 'Mine' });
    assert.equal(edited.status, 404);
    const corrected = await as('bob', 'post', `/${id}/files/000001/pages/1/_correct`)
      .set('If-Match', '"0"')
      .send({ order: [1] });
    assert.equal(corrected.status, 404);
    assert.deepEqual((await as('bob', 'get', '')).body.items, []);
    assert.equal((await as('ada', 'get', `/${id}`)).status, 200);
    assert.equal((await as('ada', 'get', '/..%2f..%2fetc')).status, 404);
    assert.equal((await as('ada', 'get', `/${id}/files/..%2f1`)).status, 404);
  });

  it('needs the right to use the app, to start and to go on', async () => {
    const files = { 'a.pdf': PDF };
    const before = executor.jobs.length;
    const refused = async (fields, user) => {
      const { status, body } = await upload(files, fields, user);
      return [status, body.code];
    };
    assert.deepEqual(await refused({}, 'dora'), [404, 'NOT_FOUND']);
    // Leaving out the app is no way round.
    assert.deepEqual(await refused({ appId: undefined }, 'dora'), [400, 'VALIDATION_FAILED']);
    assert.deepEqual(await refused({ appId: '' }, 'emil'), [400, 'VALIDATION_FAILED']);
    assert.deepEqual(await refused({ appId: 'chat' }, 'emil'), [400, 'BAD_REQUEST']);
    assert.deepEqual(await refused({ appId: '../repair-pdfs' }, 'emil'), [404, 'NOT_FOUND']);
    assert.equal(executor.jobs.length, before);

    const { id } = await repaired(files, {}, 'emil');
    noApp.add('emil');
    try {
      const again = await as('emil', 'post', `/${id}/_resume`);
      assert.deepEqual([again.status, again.body.code], [404, 'NOT_FOUND']);
      // What is there is still theirs.
      assert.equal((await as('emil', 'get', `/${id}/files/000001/result`)).status, 200);
      assert.equal((await as('emil', 'delete', `/${id}`)).status, 204);
    } finally {
      noApp.delete('emil');
    }
  });

  describe('an archive', () => {
    it('comes back with its folders; one bad file stops nothing', async () => {
      const inner = await zipOf({ 'x.pdf': PDF });
      const record = await repaired({
        'Archiv.zip': await zipOf({
          'Ämter/Bauamt/Plan.pdf': PDF,
          'Ämter/signed.pdf': Buffer.from('%PDF signed'),
          'endless.pdf': Buffer.from('%PDF endless'),
          'Ämter/read me.txt': 'hello',
          'old.zip': inner,
          '__MACOSX/._Plan.pdf': 'x'
        })
      });
      assert.equal(record.status, 'done');
      assert.deepEqual(
        Object.fromEntries((await filesOf(record.id)).map(f => [f.path, [f.status, f.reason]])),
        {
          'Ämter/Bauamt/Plan.pdf': ['needsPerson', null],
          'Ämter/signed.pdf': ['refused', 'signed'],
          'endless.pdf': ['failed', 'timed-out'],
          'Ämter/read me.txt': ['skipped', 'other-type'],
          'old.zip': ['skipped', 'nested-archive']
        }
      );
      assert.deepEqual(
        { ...record.counts },
        countsOf(await getAccessibilityRepairRepository().files(record.id))
      );

      const download = await binary(as('ada', 'get', `/${record.id}/archive?language=de`));
      assert.match(download.headers['content-disposition'], /Archiv\.repaired\.zip/);
      const zip = await JSZip.loadAsync(download.body);
      const text = name => zip.file(name).async('string');
      assert.match(await text('Ämter/Bauamt/Plan.pdf'), /repaired/);
      assert.equal(await text('Ämter/signed.pdf'), '%PDF signed');
      assert.equal(await text('Ämter/read me.txt'), 'hello');
      const csv = await text('accessibility-report/report.csv');
      assert.match(csv, /Ämter\/Bauamt\/Plan\.pdf,"?Aufbereitet, bitte ansehen/);
      assert.match(csv, /Seite 2: Ein Bild braucht eine Beschreibung/);
      const report = JSON.parse(await text('accessibility-report/report.json'));
      assert.equal(report.files.length, 5);
    });

    it('cannot write outside its folder or name a file twice', async () => {
      const zip = await zipOf({ 'aa/bb/evil.pdf': PDF, 'c/evil.pdf': PDF, 'C/EVIL.pdf': PDF });
      // The name as an attacker writes it; JSZip would clean it.
      const evil = Buffer.from(
        zip.toString('latin1').replaceAll('aa/bb/evil.pdf', '../../evil.pdf'),
        'latin1'
      );
      const { id } = await repaired({ 'a.zip': evil });
      assert.deepEqual(
        (await filesOf(id)).map(({ path: name }) => name),
        ['evil.pdf', 'c/evil.pdf', 'C/EVIL (2).pdf']
      );
    });

    it('is refused when it is too large, holds too much, no PDF, or is damaged', async () => {
      const code = async (files, settings = {}) => {
        platform = { pdfAccessibility: settings };
        const { body, status } = await upload(files);
        return [status, body.code];
      };
      const bomb = await zipOf({ 'a.pdf': Buffer.alloc(5 * 1024 * 1024) });
      assert.deepEqual(await code({ 'a.zip': bomb }, { maxUploadMB: 1 }), [
        413,
        'REPAIR_TOO_LARGE'
      ]);
      const three = await zipOf({ 'a.pdf': PDF, 'b.pdf': PDF, 'c.pdf': PDF });
      assert.deepEqual(await code({ 'a.zip': three }, { maxFiles: 2 }), [
        413,
        'REPAIR_TOO_MANY_FILES'
      ]);
      assert.deepEqual(await code({ 'a.zip': await zipOf({ 'a.txt': 'x' }) }), [
        400,
        'REPAIR_NOTHING_TO_REPAIR'
      ]);
      assert.deepEqual(await code({ 'a.zip': three.subarray(0, 60) }), [
        400,
        'REPAIR_ARCHIVE_UNREADABLE'
      ]);
      assert.deepEqual(await code({ 'a.pdf': Buffer.alloc(3 * 1024 * 1024) }, { maxUploadMB: 1 }), [
        413,
        'REPAIR_TOO_LARGE'
      ]);
      assert.deepEqual((await as('ada', 'get', '')).body.items, []);
      await nothingIsLeft();
    });

    it('names a file that is larger than allowed instead of reading it', async () => {
      platform = { pdfAccessibility: { maxFileMB: 1 } };
      const { id } = await repaired({
        'a.zip': await zipOf({ 'big.pdf': Buffer.alloc(2 * 1024 * 1024), 'a.pdf': PDF })
      });
      const [big] = await filesOf(id);
      assert.deepEqual([big.status, big.reason, big.hasOriginal], ['refused', 'too-large', false]);
      const { status } = await as('ada', 'get', `/${id}/files/000001/original`);
      assert.equal(status, 404);
    });

    it('comes back whole when a file cannot be written again, and the report says so', async () => {
      const { id } = await repaired({ 'a.zip': await zipOf({ '1.pdf': PDF, '2.pdf': PDF }) });
      let tries = 0;
      executor.repair = async () => {
        tries += 1;
        throw new FileFailure('timed-out');
      };
      const change = title => as('ada', 'patch', `/${id}/files/000001`).send({ title });
      await change('New');
      const read = async () => {
        const { status, body } = await binary(as('ada', 'get', `/${id}/archive`));
        assert.equal(status, 200);
        const zip = await JSZip.loadAsync(body);
        return {
          text: name => zip.file(name).async('string'),
          report: JSON.parse(await zip.file('accessibility-report/report.json').async('string'))
        };
      };
      const { text, report } = await read();
      assert.match(await text('1.pdf'), /repaired/);
      assert.match(await text('2.pdf'), /repaired/);
      assert.deepEqual(
        report.files.map(({ notes }) => notes),
        [['changes-missing'], undefined]
      );
      assert.match(await text('accessibility-report/report.csv'), /last changes are not in this/);
      const file = (await as('ada', 'get', `/${id}/files/000001`)).body;
      assert.deepEqual([file.title, file.isBuilt, file.hasFailedBuild], ['New', false, true]);
      const { status, body } = await binary(as('ada', 'get', `/${id}/files/000001/result`));
      assert.deepEqual([status, /repaired/.test(body.toString())], [200, true]);
      assert.equal(tries, 1, 'not again at every download');

      // The next change is tried, and a copy that is gone does not stop the others.
      executor.repair = engine;
      await change('Newer');
      assert.equal((await built(id, '000001')).hasFailedBuild, false);
      const repository = getAccessibilityRepairRepository();
      await repository.blobs.delete(
        'accessibility-repair-contents',
        `${id}__000001__${FILE_CONTENTS.result}`
      );
      const later = await read();
      assert.equal(await later.text('1.pdf'), PDF.toString());
      assert.deepEqual(later.report.files[0].notes, ['original-instead']);
    });

    it('keeps the names of the report for the report', async () => {
      const { id } = await repaired({
        'a.zip': await zipOf({
          'accessibility-report/report.csv': 'their own',
          'Accessibility-Report/report.json': 'their own',
          'a.pdf': PDF
        })
      });
      const { body } = await binary(as('ada', 'get', `/${id}/archive`));
      const names = Object.keys((await JSZip.loadAsync(body)).files);
      assert.deepEqual(names.filter(name => !name.endsWith('/')).sort(), [
        'Accessibility-Report/report (2).json',
        'a.pdf',
        'accessibility-report/report (2).csv',
        'accessibility-report/report.csv',
        'accessibility-report/report.json'
      ]);
    });

    it('says when a copy lost the protection of its owner', async () => {
      executor.repair = async (...args) => {
        const made = await engine(...args);
        return { ...made, report: { ...made.report, wasProtected: true } };
      };
      const { id } = await repaired({ 'a.pdf': PDF });
      const { body } = await as('ada', 'get', `/${id}/report`);
      assert.deepEqual(body.files[0].notes, ['protection-lost']);
      const { text } = await as('ada', 'get', `/${id}/report?format=csv&language=de`);
      assert.match(text, /Die Kopie hat diesen Schutz nicht mehr/);
      assert.match(text, /^\uFEFFDatei,Status,Warum nicht,Seiten,Seiten zum Ansehen,/);
      // A language without texts of its own is answered in English.
      const other = await as('ada', 'get', `/${id}/report?format=csv&language=ga`);
      assert.match(other.text, /^\uFEFFFile,State,Why not,Pages,Pages to look at,/);
    });

    it('lists its files page by page and by state', async () => {
      const { id } = await repaired({
        'a.zip': await zipOf({ '1.pdf': PDF, '2.txt': 'x', '3.pdf': PDF })
      });
      const first = (await as('ada', 'get', `/${id}/files?limit=2`)).body;
      assert.deepEqual(
        first.items.map(file => file.path),
        ['1.pdf', '2.txt']
      );
      const rest = (await as('ada', 'get', `/${id}/files?limit=2&cursor=${first.nextCursor}`)).body;
      assert.deepEqual([rest.items.length, rest.nextCursor], [1, null]);
      const skipped = (await as('ada', 'get', `/${id}/files?status=skipped`)).body;
      assert.deepEqual(
        skipped.items.map(file => file.path),
        ['2.txt']
      );
      assert.equal((await as('ada', 'get', `/${id}/files?status=nonsense`)).status, 400);
    });
  });

  describe('an upload', () => {
    it('without a stated size ends at the limit', async () => {
      platform = { pdfAccessibility: { maxUploadMB: 2 } };
      const server = app.listen(0);
      const part = Buffer.alloc(256 * 1024, 'a');
      let sent = 0;
      const code = await new Promise((resolve, reject) => {
        const call = http.request(
          {
            port: server.address().port,
            path: REPAIRS,
            method: 'POST',
            headers: { 'x-user': 'ada', 'content-type': 'multipart/form-data; boundary=B' }
          },
          answer => {
            let text = '';
            answer.on('data', data => (text += data));
            answer.on('end', () => resolve([answer.statusCode, JSON.parse(text).code]));
          }
        );
        call.on('error', reject);
        // Small files that are never too large by themselves, and no end.
        const more = () => {
          if (call.destroyed) return;
          sent += part.length;
          call.write(
            `--B\r\nContent-Disposition: form-data; name="files"; filename="${sent}.pdf"\r\n\r\n`
          );
          call.write(part);
          call.write('\r\n', () => setImmediate(more));
        };
        more();
      }).finally(() => server.closeAllConnections());
      server.close();
      assert.deepEqual(code, [413, 'REPAIR_TOO_LARGE']);
      assert.ok(sent < 30 * 1024 * 1024);
      await nothingIsLeft();
    });

    it('is a list of files, whatever a caller sends', async () => {
      for (const uploads of [undefined, 'a.pdf', { length: 1 }, []]) {
        await assert.rejects(service.create({ id: 'ada' }, { uploads }), { code: 'BAD_REQUEST' });
      }
    });

    it('finds no free place that another one took meanwhile', async () => {
      executor.isHeld = true;
      const answers = await Promise.all(Array.from({ length: 25 }, () => upload({ 'a.pdf': PDF })));
      const codes = answers.map(({ status }) => status);
      assert.equal(codes.filter(status => status === 202).length, 20);
      assert.equal(codes.filter(status => status === 409).length, 5);
      assert.equal(answers.find(({ status }) => status === 409).body.code, 'REPAIR_LIMIT_REACHED');
      assert.equal((await as('ada', 'get', '?limit=100')).body.items.length, 20);
    });

    it('that never ended is not shown, and is removed later', async () => {
      const repository = getAccessibilityRepairRepository();
      let isOpen;
      const opened = new Promise(resolve => (isOpen = resolve));
      async function* endless() {
        yield { path: 'a.pdf', bytes: 1, status: 'waiting', data: Buffer.from('secret') };
        isOpen();
        await new Promise(() => {});
      }
      repository.create('ada', { status: 'queued' }, endless());
      await opened;
      assert.deepEqual((await as('ada', 'get', '')).body.items, []);
      const hour = 3_600_000;
      assert.equal((await sweepRepairs({ now: Date.now() + 5 * hour })).deleted, 0);
      assert.equal((await sweepRepairs({ now: Date.now() + 7 * hour })).deleted, 1);
      const contents = async () => {
        const { items } = await repository.blobs.list('accessibility-repair-contents');
        return items.map(({ key }) => key);
      };
      assert.deepEqual(await contents(), []);

      await repository.blobs.put(
        'accessibility-repair-contents',
        'ar_dead__000001__original',
        Buffer.from('secret')
      );
      const { id } = await repaired({ 'a.pdf': PDF });
      await sweepRepairs();
      assert.ok((await contents()).every(key => key.startsWith(id)));
    });

    it('that is removed while it is stored leaves nothing', async () => {
      const repository = getAccessibilityRepairRepository();
      async function* entries() {
        yield { path: 'a.pdf', bytes: 1, status: 'waiting', data: Buffer.from('secret') };
        const { items } = await repository.documents.list('accessibility-repairs', {
          ownerId: 'eve'
        });
        await repository.remove(items[0].key);
        yield { path: 'b.pdf', bytes: 1, status: 'waiting', data: Buffer.from('secret') };
      }
      await assert.rejects(repository.create('eve', { status: 'queued' }, entries()));
      const { items } = await repository.blobs.list('accessibility-repair-contents');
      assert.deepEqual(items, []);
    });
  });

  describe('a job', () => {
    const slow = ms => async read => {
      await read();
      throw Object.assign(new FileFailure('timed-out'), { computingMs: ms });
    };
    const pdfs = async count =>
      zipOf(Object.fromEntries(Array.from({ length: count }, (_, at) => [`${10 + at}.pdf`, PDF])));

    it('gives files less time after three that took too long, and ends in the end', async () => {
      platform = { pdfAccessibility: { filesAtOnce: 1, maxMinutesPerFile: 10 } };
      const limits = [];
      executor.repair = async (read, _options, { settings }) => {
        limits.push(settings.maxMinutesPerFile);
        return slow(settings.maxMinutesPerFile * 60_000)(read);
      };
      const record = await repaired({ 'a.zip': await pdfs(50) });
      assert.deepEqual(limits.slice(0, 5), [10, 10, 10, 1, 1]);
      assert.equal(limits.length, 34, 'an hour in all');
      assert.equal(record.status, 'failed');
      assert.equal(record.error.code, 'REPAIR_OUT_OF_TIME');
      assert.deepEqual([record.counts.failed, record.counts.waiting], [34, 16]);

      // Going on starts with a new budget.
      executor.repair = engine;
      await as('ada', 'post', `/${record.id}/_resume`);
      await executor.jobs.at(-1).ended;
      assert.equal((await as('ada', 'get', `/${record.id}`)).body.counts.needsPerson, 50);
    });

    it('has more time for more pages', async () => {
      platform = { pdfAccessibility: { filesAtOnce: 1, maxMinutesPerFile: 1 } };
      const costing =
        pages =>
        async (...args) => {
          const made = await engine(...args);
          return { ...made, computingMs: 50_000, report: { ...made.report, pages } };
        };
      executor.repair = costing(1);
      assert.equal((await repaired({ 'a.zip': await pdfs(20) })).status, 'failed');
      executor.repair = costing(10);
      assert.equal((await repaired({ 'a.zip': await pdfs(20) })).status, 'done');
    });

    it('lets the repair of somebody else go first after its turn', async t => {
      platform = { pdfAccessibility: { filesAtOnce: 1 } };
      executor.isHeld = true;
      const { body } = await upload({ 'a.zip': await pdfs(4) });
      const [first] = executor.jobs;
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      executor.repair = async (...args) => {
        t.mock.timers.tick(6 * 60_000);
        return { ...(await engine(...args)), computingMs: 1000 };
      };
      const waits = (principalId, ...states) => ({
        principalId,
        entries: states.map(state => ({ pool: 'pdfAccessibility', state }))
      });
      executor.quotas = [waits('ada', 'running', 'queued'), waits('bob', 'queued')];
      assert.deepEqual(await executor.run(first), { state: 'done', code: 'HANDED_OVER' });
      const [, second] = executor.jobs;
      assert.notEqual(second.spec.runId, first.spec.runId);
      let record = (await as('ada', 'get', `/${body.id}`)).body;
      assert.deepEqual([record.status, record.counts.waiting], ['queued', 2]);
      const stored = await getAccessibilityRepairRepository().get(body.id);
      assert.deepEqual(stored.effort, { computingMs: 2000, pages: 4, slowFiles: 0 });

      // Bob has his turn: a second one of his is no reason to stop.
      executor.quotas = [waits('ada', 'running'), waits('bob', 'running', 'queued')];
      assert.equal((await executor.run(second)).code, 'DONE');
      record = (await as('ada', 'get', `/${body.id}`)).body;
      assert.equal(record.counts.needsPerson, 4);
    });

    it('charges only the file that ran alone when the server ended', async () => {
      executor.isHeld = true;
      const { body } = await upload({ 'a.zip': await pdfs(3) });
      const repository = getAccessibilityRepairRepository();
      // The server ended with two files open.
      for (const fileId of ['000001', '000002']) {
        await repository.updateFile(body.id, fileId, () => ({ status: 'running' }));
      }
      let open = 0;
      const alone = [];
      executor.repair = async (...args) => {
        open += 1;
        const { isAlone } = args[2];
        if (isAlone) assert.equal(open, 1);
        alone.push(isAlone);
        const made = await engine(...args);
        open -= 1;
        return made;
      };
      await executor.run(executor.jobs[0]);
      assert.deepEqual(alone, [true, true, false]);
      const files = await repository.files(body.id);
      assert.deepEqual(
        files.map(({ attempts, status }) => [attempts, status]),
        [
          [1, 'needsPerson'],
          [1, 'needsPerson'],
          [0, 'needsPerson']
        ]
      );
    });

    it('goes on after a restart with the first file that is not finished', async () => {
      platform = { pdfAccessibility: { filesAtOnce: 1 } };
      const seen = [];
      let restart = () => executor.jobs[0].abort.abort({ code: 'SHUTDOWN' });
      executor.repair = async (read, options, context) => {
        seen.push(options.fileName);
        if (seen.length === 2) restart();
        context.signal.throwIfAborted();
        return engine(read, options, context);
      };
      const { body } = await upload({
        'a.zip': await zipOf({ '1.pdf': PDF, '2.pdf': PDF, '3.pdf': PDF })
      });
      assert.deepEqual(await executor.jobs[0].ended, { release: true });
      assert.equal((await as('ada', 'get', `/${body.id}`)).body.counts.waiting, 2);

      restart = () => {};
      const next = { ...executor.jobs[0], abort: new AbortController() };
      assert.equal((await executor.run(next)).state, 'done');
      assert.deepEqual(seen, ['1.pdf', '2.pdf', '2.pdf', '3.pdf']);
      assert.equal((await as('ada', 'get', `/${body.id}`)).body.counts.needsPerson, 3);
    });

    it('gives up a file that took the server down twice', async () => {
      executor.isHeld = true;
      const { body } = await upload({ 'a.zip': await zipOf({ '1.pdf': PDF, '2.pdf': PDF }) });
      await getAccessibilityRepairRepository().updateFile(body.id, '000001', () => ({
        status: 'running',
        attempts: 2
      }));
      assert.equal((await executor.run(executor.jobs[0])).state, 'done');
      assert.deepEqual(
        (await filesOf(body.id)).map(({ status, reason }) => [status, reason]),
        [
          ['failed', 'crashed'],
          ['needsPerson', null]
        ]
      );
    });

    it('stops, goes on, and tries failed files again', async () => {
      executor.isHeld = true;
      const { body } = await upload({ 'a.pdf': PDF, 'endless.pdf': Buffer.from('%PDF endless') });
      const stopped = await as('ada', 'post', `/${body.id}/_cancel`);
      assert.equal(stopped.body.status, 'cancelled');
      const [old] = executor.jobs;
      const again = await as('ada', 'post', `/${body.id}/_resume`);
      assert.deepEqual([again.status, again.body.status], [202, 'queued']);
      // The old job changes nothing any more.
      await repairJobEnded(headOf(old.spec), { state: 'failed', code: 'INTERRUPTED' });
      assert.equal((await executor.run(old)).state, 'cancelled');
      assert.equal(
        (await as('ada', 'post', `/${body.id}/_resume`)).body.code,
        'REPAIR_ALREADY_STARTED'
      );

      await executor.run(executor.jobs[1]);
      assert.equal((await as('ada', 'get', `/${body.id}`)).body.counts.failed, 1);
      await as('ada', 'post', `/${body.id}/_resume`);
      executor.repair = (_read, options, context) => engine(async () => PDF, options, context);
      await executor.run(executor.jobs[2]);
      const { counts } = (await as('ada', 'get', `/${body.id}`)).body;
      assert.deepEqual([counts.failed, counts.needsPerson], [0, 2]);
      assert.equal((await as('ada', 'post', `/${body.id}/_resume`)).status, 409);
    });

    it('leaves nothing behind when it is removed while it runs', async () => {
      const repository = getAccessibilityRepairRepository();
      executor.repair = async (...args) => {
        const [record] = await repository.list('ada');
        await repository.remove(record.id);
        return engine(...args);
      };
      const { body } = await upload({ 'a.pdf': PDF });
      assert.equal((await executor.jobs[0].ended).code, 'REPAIR_NOT_FOUND');
      assert.deepEqual(await repository.files(body.id), []);
      for (const name of ['original', 'result', 'plan']) {
        assert.equal(await repository.read(body.id, '000001', name), null);
      }
    });

    it('is removed when its time is over', async () => {
      const { id } = await repaired({ 'a.pdf': PDF });
      const day = 24 * 3_600_000;
      assert.equal((await sweepRepairs({ now: Date.now() + 6 * day })).deleted, 0);
      assert.equal((await sweepRepairs({ now: Date.now() + 8 * day })).deleted, 1);
      assert.equal((await as('ada', 'get', `/${id}`)).status, 404);
    });
  });

  describe('what a person corrects', () => {
    const change = (id, body) => as('ada', 'patch', `/${id}/files/000001`).send(body);

    it('is written into a new copy made from the original', async () => {
      const { id } = await repaired({ 'a.pdf': PDF });
      const { status } = await change(id, {
        pictures: [{ id: 3, alt: 'Der Lageplan' }],
        title: 'Bescheid',
        language: 'de-AT'
      });
      assert.equal(status, 200);
      const file = await built(id, '000001');
      assert.deepEqual([file.status, file.title, file.language], ['done', 'Bescheid', 'de-AT']);
      assert.deepEqual(file.openPages, []);
      assert.equal(file.pictures[1].by, 'person');
      const { body } = await binary(as('ada', 'get', `/${id}/files/000001/result`));
      assert.match(body.toString(), /Der Lageplan/);
      const { body: list } = await as('ada', 'get', `/${id}/files/000001/reading-list?page=2`);
      assert.deepEqual(
        list.items.map(({ alt }) => alt),
        ['Der Lageplan']
      );
      const { counts } = (await as('ada', 'get', `/${id}`)).body;
      assert.deepEqual([counts.done, counts.needsPerson, counts.pagesToCheck], [1, 0, 0]);
    });

    it('can take a decoration back', async () => {
      const { id } = await repaired({ 'a.pdf': PDF });
      await change(id, { pictures: [{ id: 3, isDecorative: true }] });
      let file = await built(id, '000001');
      assert.equal(file.pictures[1].isDecorative, true);
      await change(id, { pictures: [{ id: 3, alt: 'Doch wichtig' }] });
      file = await built(id, '000001');
      assert.deepEqual(
        [file.pictures[1].isDecorative, file.pictures[1].alt],
        [false, 'Doch wichtig']
      );
    });

    it('marks pages as looked at without writing the file again', async () => {
      const { id } = await repaired({ 'a.pdf': PDF });
      const { body } = await change(id, { checkedPages: [2] });
      assert.deepEqual([body.status, body.openPages, body.isBuilt], ['done', [], true]);
      assert.deepEqual((await change(id, { checkedPages: [] })).body.status, 'needsPerson');
    });

    it('is refused when it says nothing or names no picture of the file', async () => {
      const { id } = await repaired({ 'a.pdf': PDF });
      for (const body of [
        {},
        { pictures: [{ id: 3, alt: '  ' }] },
        { pictures: [{ id: 99, alt: 'x' }] },
        { language: 'german!' },
        { plan: {} }
      ]) {
        assert.equal((await change(id, body)).status, 400, JSON.stringify(body));
      }
    });
  });

  describe('how a person corrects a page', () => {
    // Uploads of one person are limited per minute.
    const at = (id, rest = '') => `/${id}/files/000001/pages/2${rest}`;
    const correct = (id, version, body) =>
      as('cora', 'post', at(id, '/_correct')).set('If-Match', version).send(body);

    it('is seen block by block, saved, and in the next copy', async () => {
      const { id } = await repaired({ 'a.pdf': PDF }, {}, 'cora');
      const first = await as('cora', 'get', at(id));
      assert.equal(first.status, 200);
      assert.equal(first.headers.etag, '"0"');
      assert.deepEqual(
        first.body.blocks.map(({ id: number, role, alt }) => [number, role, alt]),
        [[1, 'Figure', 'Bild 3']]
      );
      const { status, body } = await correct(id, '"0"', {
        order: [],
        roles: [{ id: 1, role: 'Artifact' }]
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual([body.status, body.openPages], ['done', []]);
      const next = await as('cora', 'get', at(id));
      assert.equal(next.headers.etag, '"1"');
      assert.deepEqual([next.body.blocks.length, next.body.notRead[0].role], [0, 'Figure']);
      const { body: list } = await as('cora', 'get', `/${id}/files/000001/reading-list?page=2`);
      assert.deepEqual(list.items, []);
      const { counts } = (await as('cora', 'get', `/${id}`)).body;
      assert.deepEqual([counts.done, counts.pagesToCheck], [1, 0]);
    });

    it('changes nothing when it is refused, outdated or no correction', async () => {
      const { id } = await repaired({ 'a.pdf': PDF }, {}, 'cora');
      const refused = await correct(id, '"0"', { order: [1], roles: [{ id: 1, role: 'P' }] });
      assert.deepEqual(
        [refused.status, refused.body.code, refused.body.details],
        [409, 'REPAIR_CORRECTION_REFUSED', { reasons: ['wrong-kind'] }]
      );
      const outdated = await correct(id, '"7"', { order: [1] });
      assert.deepEqual([outdated.status, outdated.body.code], [409, 'ETAG_MISMATCH']);
      const unnamed = await as('cora', 'post', at(id, '/_correct')).send({ order: [1] });
      assert.equal(unnamed.status, 400);
      for (const body of [{}, { order: ['x'] }, { order: [1], text: 'New words' }]) {
        assert.equal((await correct(id, '"0"', body)).status, 400, JSON.stringify(body));
      }
      const any = await correct(id, '*', { order: [1] });
      assert.deepEqual([any.status, any.body.code], [400, 'BAD_REQUEST']);
      const page = await as('cora', 'get', `/${id}/files/000001/pages/9`);
      assert.deepEqual([page.status, page.body.code], [404, 'REPAIR_PAGE_NOT_FOUND']);
      const file = (await as('cora', 'get', `/${id}/files/000001`)).body;
      assert.deepEqual([file.revision, file.openPages.length], [1, 1]);
    });

    it('answers a much too large or broken body briefly, and changes nothing', async () => {
      const { id } = await repaired({ 'a.pdf': PDF }, {}, 'cora');
      const many = (length, value) => Array.from({ length }, () => value);
      const bodies = [
        { order: many(20_000, 1) },
        { order: many(5000, 'x') },
        { order: [1], join: many(300, many(100, 'x')) },
        { order: [1], join: [1, 2] },
        { order: [1], join: { 0: [1, 1] } },
        { order: [1], roles: many(1000, { id: 1, role: 'Script' }) },
        { order: [1], tables: [{ id: 1, headRows: 1e9 }] },
        [1]
      ];
      for (const body of bodies) {
        const answer = await correct(id, '"0"', body);
        assert.deepEqual([answer.status, answer.body.code], [400, 'VALIDATION_FAILED']);
        assert.ok(answer.text.length < 5000, `${answer.text.length} characters`);
      }
      assert.equal((await as('cora', 'get', at(id))).headers.etag, '"0"');
      for (const page of ['0', '-1', '1.5', 'x', '..%2f1', '99999999999999999999']) {
        const { status, body } = await as('cora', 'get', `/${id}/files/000001/pages/${page}`);
        assert.deepEqual([status, body.code], [404, 'REPAIR_PAGE_NOT_FOUND'], page);
      }
    });

    it('waits while the copy could not be written with the last changes', async () => {
      const { id } = await repaired({ 'a.pdf': PDF }, {}, 'cora');
      executor.repair = async () => {
        throw new FileFailure('timed-out');
      };
      assert.equal((await correct(id, '"0"', { order: [1] })).status, 200);
      const { status, body } = await as('cora', 'get', at(id));
      assert.deepEqual([status, body.code], [409, 'REPAIR_PAGE_NOT_READY']);
      const file = (await as('cora', 'get', `/${id}/files/000001`)).body;
      assert.equal(file.hasFailedBuild, true);
    });
  });

  it('a file with problems in the automatic check is not finished', async () => {
    check = { state: 'failed', rules: [{ clause: '7.1', test: 3, description: 'x', count: 2 }] };
    const { id } = await repaired({ 'a.pdf': PDF });
    await as('ada', 'patch', `/${id}/files/000001`).send({ checkedPages: [1, 2] });
    const { body } = await as('ada', 'get', `/${id}/files/000001`);
    assert.deepEqual(
      [body.status, body.check, body.checkRules[0].clause],
      ['needsPerson', 'failed', '7.1']
    );
  });
});

describe('the check with veraPDF', () => {
  const answer = compliant => ({
    report: {
      jobs: [
        {
          validationResult: [
            {
              compliant,
              details: {
                ruleSummaries: compliant
                  ? []
                  : [
                      {
                        ruleStatus: 'FAILED',
                        clause: '7.1',
                        testNumber: 3,
                        description: 'Content shall be marked',
                        failedChecks: 4
                      }
                    ]
              }
            }
          ]
        }
      ]
    }
  });

  it('reads the answer of old and new versions', () => {
    assert.equal(checkOf(answer(true)).state, 'passed');
    assert.deepEqual(checkOf(answer(false)).rules, [
      { clause: '7.1', test: 3, description: 'Content shall be marked', count: 4 }
    ]);
    const old = answer(true);
    old.report.jobs[0].validationResult = old.report.jobs[0].validationResult[0];
    assert.equal(checkOf(old).state, 'passed');
    assert.equal(checkOf({}), null);
  });

  it('sends the file without its name, and never fails the repair', async () => {
    const calls = [];
    const fetch = async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => answer(true) };
    };
    const url = 'http://verapdf:8080/';
    assert.equal((await checkWithVeraPdf(PDF, { url, fetch })).state, 'passed');
    assert.equal(calls[0].url, 'http://verapdf:8080/api/validate/ua1');
    assert.equal(calls[0].options.dependency, 'pdf_check');
    assert.equal(calls[0].options.body.get('file').name, 'document.pdf');
    const refuse = async () => ({ ok: false, status: 500 });
    assert.equal((await checkWithVeraPdf(PDF, { url, fetch: refuse })).state, 'unavailable');
    assert.equal((await checkWithVeraPdf(PDF, { url: null })).state, 'notChecked');
  });
});

describe('the process of a file', () => {
  const settings = repairSettings();
  const moduleOf = async source => {
    const file = path.join(os.tmpdir(), `engine-${Math.random().toString(36).slice(2)}.mjs`);
    await fs.writeFile(file, source);
    return `file://${file}`;
  };

  it('repairs a real PDF, asks for words, and the copy looks the same', async () => {
    const file = await pdf([
      (page, { write }) => {
        write('Bekanntmachung', 60, 760, { font: 'bold', size: 20 });
        write('Der Rat tagt am Montag um 18 Uhr.', 60, 720);
      }
    ]);
    const { bytes, plan, report } = await repairInWorker(
      async () => file,
      { fileName: 'a.pdf' },
      { settings, describe: async () => new Map() }
    );
    assert.equal(report.pages, 1);
    assert.deepEqual(report.different, []);
    assert.ok(plan.children.length >= 2);
    assert.match(Buffer.from(bytes).toString('latin1'), /StructTreeRoot|ObjStm/);
  });

  it('compares very large pages without a picture that fills the memory', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([14400, 14400]).drawRectangle({ x: 7000, y: 7000, width: 900, height: 900 });
    const plan = await doc.save();
    const { report } = await repairInWorker(
      async () => plan,
      { fileName: 'a.pdf' },
      { settings: { ...settings, workerMemoryMB: 256 } }
    );
    assert.deepEqual([report.pages, report.different], [1, []]);
  });

  it('names what is no PDF or has too many pages', async () => {
    const refused = async (bytes, more = {}) =>
      (await repairInWorker(async () => bytes, {}, { settings: { ...settings, ...more } })).report
        .refused;
    assert.equal(await refused(Buffer.from('hello')), 'not-a-pdf');
    const two = await pdf([() => {}, () => {}]);
    assert.equal(await refused(two, { maxPagesPerFile: 1 }), 'too-many-pages');
  });

  const engineOf = async (source, more = {}) => ({
    settings: { ...settings, ...more },
    engine: await moduleOf(source)
  });
  const file = async () => Buffer.from('x');

  it('is another process, without the settings of the server', async () => {
    process.env.IHUB_TEST_SECRET = 'secret';
    const context = await engineOf(`export const repairPdf = async () => ({ report: {
      pid: process.pid, env: Object.keys(process.env), flags: process.execArgv } });`);
    const { report } = await repairInWorker(file, {}, context);
    delete process.env.IHUB_TEST_SECRET;
    assert.notEqual(report.pid, process.pid);
    assert.deepEqual(
      report.env.filter(key => !['TMPDIR', 'TMP', 'TEMP'].includes(key) && !/^__CF/.test(key)),
      []
    );
    assert.deepEqual(report.flags, ['--max-old-space-size=1024']);
  });

  it('ends when it needs too much memory outside of JavaScript', async () => {
    const before = process.memoryUsage.rss();
    const context = await engineOf(
      `export const repairPdf = async () => {
        const kept = [];
        for (;;) kept.push(new Uint8Array(50e6).fill(1));
      };`,
      { workerMemoryMB: 200 }
    );
    await assert.rejects(repairInWorker(file, {}, context), error => {
      assert.equal(error.code, 'crashed');
      if (process.platform !== 'win32') assert.equal(error.cause.name, 'MemoryLimit');
      return true;
    });
    assert.ok(process.memoryUsage.rss() - before < 200e6);
  });

  it('hands over no result that would fill the memory of the server', async () => {
    const context = await engineOf(
      `export const repairPdf = async bytes => ({ report: {}, bytes, plan: { children: [], pages: [] }, pages: [], reading: 'x'.repeat(150e6) });`,
      { maxFileMB: 1 }
    );
    const page = await pdf([() => {}]);
    await assert.rejects(
      repairInWorker(async () => page, {}, context),
      ({ code, cause }) => {
        assert.deepEqual([code, cause.name], ['crashed', 'ResultTooLarge']);
        return true;
      }
    );
  });

  it('has its turn: nobody takes all places, and nothing is read before', async () => {
    const context = await engineOf(`export const repairPdf = async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      return { report: {} };
    };`);
    const read = [];
    const call = (name, more) =>
      repairInWorker(async () => (read.push(name), Buffer.from('x')), {}, { ...context, ...more });
    const ofAda = { share: { of: 'build:ada', most: 1 } };
    const all = [
      ...['a1', 'a2', 'a3'].map(name => call(name, ofAda)),
      call('b1', { share: { of: 'job:bob', most: 2 } }),
      call('alone', { isAlone: true }),
      call('last')
    ];
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual(read, ['a1', 'b1']);
    await Promise.all(all);
    assert.deepEqual(read, ['a1', 'b1', 'a2', 'a3', 'alone', 'last']);
  });

  it('leaves the queue when its repair is stopped', async () => {
    const context = await engineOf('export const repairPdf = async () => ({ report: {} });');
    const stop = new AbortController();
    const share = { of: 'job:ada', most: 1 };
    const first = repairInWorker(file, {}, { ...context, share });
    const second = repairInWorker(file, {}, { ...context, share, signal: stop.signal });
    stop.abort(new Error('stopped'));
    await assert.rejects(second, { message: 'stopped' });
    await first;
    await repairInWorker(file, {}, { ...context, share });
  });

  it(
    'is tried once more, alone, when the system ended it',
    { skip: process.platform === 'win32' },
    async () => {
      const mark = path.join(os.tmpdir(), `killed-${Math.random().toString(36).slice(2)}`);
      const context = await engineOf(`import fs from 'node:fs';
      export const repairPdf = async () => {
        if (!fs.existsSync(${JSON.stringify(mark)})) {
          fs.writeFileSync(${JSON.stringify(mark)}, '');
          process.kill(process.pid, 'SIGKILL');
        }
        return { report: { isBack: true } };
      };`);
      const { report } = await repairInWorker(file, {}, context);
      await fs.rm(mark);
      assert.equal(report.isBack, true);
    }
  );

  it('ends at its time limit, at an error and at a stop', async () => {
    const file = await pdf([() => {}]);
    const run = (engineUrl, more = {}, limits = {}) =>
      repairInWorker(
        async () => file,
        {},
        { settings: { ...settings, ...limits }, engine: engineUrl, ...more }
      );
    const endless = await moduleOf('export const repairPdf = () => { for (;;); };');
    await assert.rejects(run(endless, {}, { maxMinutesPerFile: 0.02 }), { code: 'timed-out' });
    const broken = await moduleOf('export const repairPdf = () => { throw new Error("x"); };');
    await assert.rejects(run(broken), { code: 'crashed' });
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('stopped')), 100);
    await assert.rejects(run(endless, { signal: stop.signal }), { message: 'stopped' });
  });
});
