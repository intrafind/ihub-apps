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
import express from 'express';
import JSZip from 'jszip';
import request from 'supertest';
import { pdf } from './helpers/pdfFixture.js';

const contents = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-pdf-repair-test-'));
process.env.CONTENTS_DIR = contents;

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: registerRoutes } = await import('../routes/accessibilityRepairs.js');
const SERVICE = '../services/documents/accessibility/service';
const { AccessibilityRepairService } = await import(`${SERVICE}/AccessibilityRepairService.js`);
const { countsOf, getAccessibilityRepairRepository } = await import(
  `${SERVICE}/AccessibilityRepairRepository.js`
);
const { executeRepairJob, repairJobEnded } = await import(`${SERVICE}/repairJob.js`);
const { sweepRepairs } = await import(`${SERVICE}/repairRetention.js`);
const { recipeOf } = await import('../services/run/jobs/JobStore.js');
const { FileFailure, repairInWorker } = await import(`${SERVICE}/repairInWorker.js`);
const { checkOf, checkWithVeraPdf } = await import(`${SERVICE}/veraPdfCheck.js`);
const { DEFAULT_REPAIR_SETTINGS } = await import(`${SERVICE}/repairSettings.js`);

const REPAIRS = '/api/services/documents/accessibility-repairs';
const PDF = Buffer.from('%PDF-1.7 original');

/** Stands in for the engine: two pages, a picture on each, the second one unsure. */
async function engine(bytes, options, { onProgress, describe: describePictures }) {
  const text = Buffer.from(bytes).toString('latin1');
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
    const pictures = [2, 3].map(id => ({ id, png: Buffer.from(`png ${id}`), near: 'Notice' }));
    for (const [id, entry] of await describePictures({ pictures, language: 'de-DE' })) {
      words.set(id, entry);
    }
  }
  const isOpen = id => {
    const { alt, decorative, confidence = 1 } = words.get(id) || {};
    return !decorative && (!alt || confidence < 0.7);
  };
  return {
    bytes: new Uint8Array(Buffer.from(`%PDF-1.7 repaired ${JSON.stringify([...words])}`)),
    plan,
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
      different: []
    }
  };
}

const MODEL = { id: 'eyes', enabled: true, supportsImages: true };
/** Describes the first picture surely, and is not sure about the second. */
const llmClient = {
  asked: [],
  listModels: () => [{ id: 'blind', enabled: true }, MODEL],
  async complete(call) {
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
  run: ({ spec, abort }) =>
    executeRepairJob(
      { head: headOf(spec), principal: spec.principal, signal: abort.signal },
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
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const id = req.get('x-user');
  if (id) req.user = { id, groups: ['users'], permissions: { models: new Set(['*']) } };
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
  for (const [name, value] of Object.entries(fields)) call.field(name, value);
  return call;
};
/** Uploads and waits for the job. */
const repaired = async (files, fields) => {
  const { body, status } = await upload(files, fields);
  assert.equal(status, 202, JSON.stringify(body));
  await executor.jobs.at(-1).ended;
  return (await as('ada', 'get', `/${body.id}`)).body;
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
    await bootstrapStorage({
      storage: { provider: 'filesystem', filesystem: { baseDir: path.join(contents, 'data') } }
    });
    configCache.getFeatures = () => features;
    configCache.getPlatform = () => ({ aiAcknowledgement: { enabled: false }, ...platform });
  });
  after(async () => {
    await shutdownStorageBootstrap();
    await fs.rm(contents, { recursive: true, force: true });
  });
  beforeEach(async () => {
    features = { pdfAccessibility: true };
    platform = {};
    check = { state: 'passed', rules: [] };
    llmClient.asked = [];
    Object.assign(executor, { jobs: [], isHeld: false, repair: engine });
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
    assert.match(messages[1].content, /<words>\nNotice\n<\/words>/);
  });

  it('leaves pictures to a person when nobody wants a model to see them', async () => {
    const record = await repaired({ 'a.pdf': PDF }, { describePictures: 'false' });
    assert.equal(llmClient.asked.length, 0);
    assert.equal(record.counts.pagesToCheck, 2);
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
    assert.deepEqual((await as('bob', 'get', '')).body.items, []);
    assert.equal((await as('ada', 'get', `/${id}`)).status, 200);
    assert.equal((await as('ada', 'get', '/..%2f..%2fetc')).status, 404);
    assert.equal((await as('ada', 'get', `/${id}/files/..%2f1`)).status, 404);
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
      const bomb = await zipOf({ 'a.pdf': Buffer.alloc(3 * 1024 * 1024) });
      assert.deepEqual(await code({ 'a.zip': bomb }, { maxUnpackedMB: 2 }), [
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
      const leftovers = (await fs.readdir(os.tmpdir())).filter(name =>
        name.startsWith('ihub-pdf-repair-')
      );
      assert.deepEqual(
        leftovers.filter(name => !name.startsWith('ihub-pdf-repair-test-')),
        []
      );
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

  describe('a job', () => {
    it('goes on after a restart with the first file that is not finished', async () => {
      platform = { pdfAccessibility: { filesAtOnce: 1 } };
      const seen = [];
      let restart = () => executor.jobs[0].abort.abort({ code: 'SHUTDOWN' });
      executor.repair = async (bytes, options, context) => {
        seen.push(options.fileName);
        if (seen.length === 2) restart();
        context.signal.throwIfAborted();
        return engine(bytes, options, context);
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
      executor.repair = (bytes, options, context) => engine(PDF, options, context);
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

describe('the thread of a file', () => {
  const settings = { ...DEFAULT_REPAIR_SETTINGS };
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
      file,
      { fileName: 'a.pdf' },
      { settings, describe: async () => new Map() }
    );
    assert.equal(report.pages, 1);
    assert.deepEqual(report.different, []);
    assert.ok(plan.children.length >= 2);
    assert.match(Buffer.from(bytes).toString('latin1'), /StructTreeRoot|ObjStm/);
  });

  it('names what is no PDF or has too many pages', async () => {
    const refused = async (bytes, more = {}) =>
      (await repairInWorker(bytes, {}, { settings: { ...settings, ...more } })).report.refused;
    assert.equal(await refused(Buffer.from('hello')), 'not-a-pdf');
    const two = await pdf([() => {}, () => {}]);
    assert.equal(await refused(two, { maxPagesPerFile: 1 }), 'too-many-pages');
  });

  it('ends at its time limit, at an error and at a stop', async () => {
    const file = await pdf([() => {}]);
    const run = (engineUrl, more = {}, limits = {}) =>
      repairInWorker(
        file,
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
