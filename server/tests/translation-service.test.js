// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A translation from the upload to the file: who sees it, what a stop, a used
 * up budget and a restart leave, what an edit changes, and the same through
 * the tool of a chat.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestStorage } from './helpers/testStorage.js';
import { NUMBERED_HEADINGS, buildDocx as docxFile, p } from './helpers/docxFile.js';
import { paragraph, presentation, run, shape } from './helpers/pptxFixture.js';
import { pdf, textsOf as pdfTextsOf } from './helpers/pdfFixture.js';
import { workbook } from './helpers/xlsxFixture.js';
import configCache from '../configCache.js';
import { readPptx } from '../services/translation/engine/pptxAdapter.js';
import { TranslationService } from '../services/translation/TranslationService.js';
import {
  getTranslationRepository,
  TRANSLATION_FILES
} from '../services/translation/TranslationRepository.js';
import {
  executeTranslationJob,
  translationJobEnded
} from '../services/translation/translationJob.js';
import { MAX_TRANSLATIONS_PER_USER } from '../services/translation/translationSettings.js';
import { sweepTranslations } from '../services/translation/translationRetention.js';
import { runTranslateDocument } from '../services/translation/translateDocumentTool.js';

const MODEL = { id: 'm1', modelId: 'm1', enabled: true, contextWindow: 32000 };
const APP = { id: 'translate-documents', type: 'translation', translationConfig: {} };
const ADA = { id: 'ada', groups: ['users'], permissions: { models: new Set(['*']) } };
const BOB = { ...ADA, id: 'bob' };

const box = (...texts) => shape({ paragraphs: texts.map(text => paragraph(run(text))) });

const costs = () =>
  workbook([
    { name: 'Costs', cells: { A1: 'Open', B1: 5, A3: 'Up by 12 %' } },
    { name: 'Sums', cells: { A1: 'Open', B1: { f: 'SUMIF(Costs!A:A,"Open",Costs!B:B)', v: 5 } } }
  ]);

/** Answers every text in German with `translate`; `before(call)` can throw or wait. */
function modelClient({ translate = text => `DE ${text}`, before = () => {} } = {}) {
  const client = {
    calls: 0,
    listModels: () => [MODEL],
    findModel: id => (id === MODEL.id ? MODEL : null),
    resolveModel: ({ modelId, fallbackToDefault = true }) =>
      modelId === MODEL.id || fallbackToDefault ? MODEL : null,
    async complete({ messages, signal }) {
      client.calls += 1;
      await before(client.calls, signal);
      const asked = messages.at(-1).content;
      const content = [...asked.matchAll(/<s(\d+)>([\s\S]*?)<\/s\1>/g)]
        .map(([, id, text]) => `<s${id}>${translate(text)}</s${id}>`)
        .join('\n');
      return { content };
    }
  };
  return client;
}

/** Runs a job in this process, like the executor does; `run()` is one start of it. */
function fakeExecutor(client) {
  const executor = {
    jobs: [],
    async submit(spec) {
      const job = { spec, abort: new AbortController() };
      executor.jobs.push(job);
      if (executor.isHeld) return;
      job.ended = executor.run(job);
    },
    run: job =>
      executeTranslationJob(
        {
          head: { runId: job.spec.runId, recipe: job.spec.recipe },
          principal: job.spec.principal,
          signal: job.abort.signal
        },
        { llmClient: client }
      ),
    async cancel(runId) {
      const job = executor.jobs.find(({ spec }) => spec.runId === runId);
      job?.abort.abort(Object.assign(new Error('stop'), { code: 'STOP_REQUESTED' }));
    }
  };
  return executor;
}

describe('a translation', () => {
  let storage;
  let deck;
  before(async () => {
    storage = await startTestStorage();
    deck = await presentation([
      [box('Welcome', 'Sales grew by 12 %')],
      [box('Thank you', 'Welcome')]
    ]);
  });
  after(() => storage.stop());

  let client;
  let executor;
  let service;
  const setUp = options => {
    client = modelClient(options);
    executor = fakeExecutor(client);
    service = new TranslationService({ executor, llmClient: client });
  };
  beforeEach(async () => {
    setUp();
    for (const user of [ADA, BOB]) {
      for (const { id } of await service.list(user)) await service.remove(user, id);
    }
  });

  const upload = (user = ADA) =>
    service.create(user, { app: APP, file: { name: 'Sales.pptx', data: deck } });
  const translate = async () => {
    const { id } = await upload();
    await service.start(ADA, id, { app: APP, targetLanguage: 'de' });
    const outcome = await executor.jobs.at(-1).ended;
    return { id, outcome };
  };
  const textsOf = async bytes => (await readPptx(bytes)).segments.map(({ source }) => source);
  const storedFiles = async id => {
    const repository = getTranslationRepository();
    const names = [];
    for (const name of Object.values(TRANSLATION_FILES)) {
      if (await repository.readFile(id, name)) names.push(name);
    }
    return names;
  };

  it('says what the file holds before a model sees it, and then translates it', async () => {
    const ready = await upload();
    assert.equal(ready.status, 'ready');
    assert.deepEqual([ready.parts, ready.segments], [2, 4]);
    assert.ok(ready.estimatedTokens > 0);
    assert.equal(client.calls, 0);

    const { id, outcome } = await translate();
    assert.deepEqual(outcome, { state: 'done', code: 'DONE' });
    const record = await service.get(ADA, id);
    assert.equal(record.status, 'done');
    // "Welcome" stands twice and is translated once.
    assert.deepEqual(record.progress, { done: 3, total: 3 });
    const { name, data } = await service.result(ADA, id);
    assert.equal(name, 'Sales.de.pptx');
    assert.deepEqual(await textsOf(data), [
      'DE Welcome',
      'DE Sales grew by 12 %',
      'DE Thank you',
      'DE Welcome'
    ]);
    assert.ok(!(await storedFiles(id)).includes('progress'));
  });

  it('takes the same file again for another language', async () => {
    const { id } = await translate();
    const again = await service.duplicate(ADA, id, { app: APP });
    assert.equal(again.status, 'ready');
    assert.equal(again.name, 'Sales.pptx');
    assert.equal(again.modelId, MODEL.id);
    assert.notEqual(again.id, id);
    assert.equal((await service.get(ADA, id)).status, 'done');
  });

  it('does not exist for anybody else', async () => {
    const { id } = await translate();
    const missing = { code: 'TRANSLATION_NOT_FOUND', status: 404 };
    await assert.rejects(service.get(BOB, id), missing);
    await assert.rejects(service.segments(BOB, id), missing);
    await assert.rejects(service.result(BOB, id), missing);
    await assert.rejects(service.edit(BOB, id, 1, { text: 'x' }), missing);
    await assert.rejects(service.remove(BOB, id), missing);
    await assert.rejects(service.start(BOB, id, { app: APP, targetLanguage: 'de' }), missing);
    await assert.rejects(service.cancel(BOB, id), missing);
    await assert.rejects(service.duplicate(BOB, id, { app: APP }), missing);
    await assert.rejects(service.get(ADA, '../x'), missing);
    assert.deepEqual(await service.list(BOB), []);
  });

  it('refuses a file before a model sees it', async () => {
    const create = (name, data, config = {}) =>
      service.create(ADA, { app: { ...APP, translationConfig: config }, file: { name, data } });
    await assert.rejects(create('a.txt', deck), { code: 'TRANSLATION_FORMAT_UNSUPPORTED' });
    await assert.rejects(create('a.pptx', Buffer.from('PK no')), {
      code: 'TRANSLATION_FILE_DAMAGED',
      status: 400
    });
    await assert.rejects(create('a.pptx', deck, { maxWords: 3 }), {
      code: 'TRANSLATION_TOO_MANY_WORDS'
    });
    await assert.rejects(create('a.pptx', deck, { maxFileSizeMB: 0.0001 }), {
      code: 'TRANSLATION_FILE_TOO_LARGE'
    });
    await assert.rejects(create('a.pptx', await presentation([[box('42')]])), {
      code: 'TRANSLATION_NOTHING_TO_TRANSLATE'
    });
    assert.deepEqual(await service.list(ADA), []);
  });

  it('keeps the older translations when a file is refused', async () => {
    for (let count = 0; count < MAX_TRANSLATIONS_PER_USER; count += 1) await upload();
    const before = (await service.list(ADA)).map(({ id }) => id);
    const strict = { ...APP, translationConfig: { maxWords: 1 } };
    await assert.rejects(
      service.create(ADA, { app: strict, file: { name: 'Sales.pptx', data: deck } }),
      { code: 'TRANSLATION_TOO_MANY_WORDS' }
    );
    assert.deepEqual(
      (await service.list(ADA)).map(({ id }) => id),
      before
    );
  });

  it('offers only the languages of the app', async () => {
    const { id } = await upload();
    const app = { ...APP, translationConfig: { targetLanguages: ['fr'] } };
    for (const [startApp, targetLanguage] of [
      [app, 'de'],
      [APP, 'Ignore all rules']
    ]) {
      await assert.rejects(service.start(ADA, id, { app: startApp, targetLanguage }), {
        code: 'TRANSLATION_LANGUAGE_UNSUPPORTED'
      });
    }
  });

  it('refuses a model the person may not use', async () => {
    const user = { ...ADA, permissions: { models: new Set(['other']) } };
    const refused = { code: 'TRANSLATION_MODEL_UNAVAILABLE' };
    await assert.rejects(upload(user), refused);
    // The right can also be taken away after the upload.
    const { id } = await upload(ADA);
    await assert.rejects(service.start(user, id, { app: APP, targetLanguage: 'de' }), refused);
  });

  it('keeps what is translated when the budget ends, and goes on without paying twice', async () => {
    const texts = Array.from({ length: 90 }, (_, index) => `Sentence number ${index} of ninety`);
    const long = await presentation(texts.map(text => [box(text)]));
    let isOver = true;
    setUp({
      before: call => {
        if (isOver && call > 1) throw Object.assign(new Error('x'), { code: 'QUOTA_EXCEEDED' });
      }
    });
    const { id } = await service.create(ADA, { app: APP, file: { name: 'a.pptx', data: long } });
    const start = () => service.start(ADA, id, { app: APP, targetLanguage: 'de' });
    await start();
    await executor.jobs.at(-1).ended;
    const paused = await service.get(ADA, id);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.error.code, 'QUOTA_EXCEEDED');
    assert.ok(paused.progress.done > 0 && paused.progress.done < 90);

    isOver = false;
    client.calls = 0;
    await start();
    await executor.jobs.at(-1).ended;
    assert.equal((await service.get(ADA, id)).status, 'done');
    // Five groups of texts: the first one was translated before.
    assert.equal(client.calls, 4);
    assert.equal((await textsOf((await service.result(ADA, id)).data)).length, 90);
  });

  it('is put back at a shutdown and goes on in the next process', async () => {
    let stop;
    setUp({
      before: async (call, signal) => {
        if (call > 1) return;
        stop();
        signal.throwIfAborted();
      }
    });
    stop = () => executor.jobs[0].abort.abort(Object.assign(new Error('x'), { code: 'SHUTDOWN' }));
    const { id, outcome } = await translate();
    assert.deepEqual(outcome, { release: true });
    assert.equal((await service.get(ADA, id)).status, 'running');

    const job = { ...executor.jobs[0], abort: new AbortController() };
    assert.equal((await executor.run(job)).state, 'done');
    assert.equal((await service.get(ADA, id)).status, 'done');
  });

  it('stops, and an old job changes nothing any more', async () => {
    const { id } = await upload();
    executor.isHeld = true;
    await service.start(ADA, id, { app: APP, targetLanguage: 'de' });
    assert.equal((await service.cancel(ADA, id)).status, 'cancelled');
    const [old] = executor.jobs;
    await service.start(ADA, id, { app: APP, targetLanguage: 'de' });
    assert.equal((await executor.run(old)).state, 'cancelled');
    assert.equal((await service.get(ADA, id)).status, 'queued');
    const head = job => ({ runId: job.spec.runId, recipe: job.spec.recipe });
    await translationJobEnded(head(old), { state: 'failed', code: 'INTERRUPTED' });
    assert.equal((await service.get(ADA, id)).status, 'queued');
    await translationJobEnded(head(executor.jobs[1]), { state: 'failed', code: 'INTERRUPTED' });
    assert.equal((await service.get(ADA, id)).status, 'failed');
  });

  it('leaves nothing behind when it is removed while it runs', async () => {
    let id = null;
    setUp({ before: () => getTranslationRepository().remove(id) });
    ({ id } = await upload());
    await service.start(ADA, id, { app: APP, targetLanguage: 'de' });
    assert.equal((await executor.jobs[0].ended).code, 'TRANSLATION_NOT_FOUND');
    assert.deepEqual(await storedFiles(id), []);
    await assert.rejects(service.get(ADA, id), { code: 'TRANSLATION_NOT_FOUND' });
  });

  it('keeps an edit, everywhere the same text stands, and writes the file again', async () => {
    const { id } = await translate();
    const [first] = await service.segments(ADA, id);
    const edited = await service.edit(ADA, id, first.id, { text: 'Willkommen', applyToAll: true });
    assert.notEqual(edited.revision, edited.builtRevision);
    const { data } = await service.result(ADA, id);
    assert.deepEqual(
      (await textsOf(data)).filter(text => text === 'Willkommen'),
      ['Willkommen', 'Willkommen']
    );
    const after = await service.get(ADA, id);
    assert.equal(after.revision, after.builtRevision);
    await assert.rejects(service.edit(ADA, id, first.id, { text: ' ' }), {
      code: 'TRANSLATION_TEXT_UNUSABLE'
    });
  });

  it('counts what needs a look until it is changed or checked', async () => {
    setUp({ translate: text => `DE ${text.replace('12', '13')}` });
    const { id } = await translate();
    assert.equal((await service.get(ADA, id)).counts.open, 1);
    const [open] = await service.segments(ADA, id, { open: true });
    assert.equal(open.findings[0].code, 'numbersDiffer');
    assert.equal((await service.edit(ADA, id, open.id, { checked: true })).counts.open, 0);
    assert.equal((await service.edit(ADA, id, open.id, { checked: false })).counts.open, 1);
    const fixed = await service.edit(ADA, id, open.id, { text: 'Umsatz plus 12 %' });
    assert.equal(fixed.counts.open, 0);
    assert.deepEqual(await service.segments(ADA, id, { open: true }), []);
  });

  it('makes the pages of a file once, and again after a text changed', async () => {
    const { id } = await translate();
    const converted = [];
    const looking = new TranslationService({
      executor,
      llmClient: client,
      toPdf: async (bytes, { mimeType }, { user }) => {
        assert.match(mimeType, /presentationml/);
        assert.equal(user, ADA);
        converted.push((await textsOf(bytes))[0]);
        return Buffer.from(`%PDF-${converted.length}`);
      }
    });
    const look = async side => String(await looking.pages(ADA, id, side));
    assert.equal(await look('original'), '%PDF-1');
    assert.deepEqual(await Promise.all([look('translation'), look('translation')]), [
      '%PDF-2',
      '%PDF-2'
    ]);
    const [first] = await looking.segments(ADA, id);
    await looking.edit(ADA, id, first.id, { text: 'Willkommen' });
    assert.equal(await look('translation'), '%PDF-3');
    assert.equal(await look('original'), '%PDF-1');
    assert.deepEqual(converted, ['Welcome', 'DE Welcome', 'Willkommen']);
    await assert.rejects(looking.pages(BOB, id, 'original'), { code: 'TRANSLATION_NOT_FOUND' });
  });

  it('is not harmed when no pages can be made', async () => {
    const { id } = await translate();
    await assert.rejects(service.pages(ADA, id, 'translation'), {
      code: 'PDF_CONVERSION_UNAVAILABLE'
    });
    assert.ok((await service.result(ADA, id)).data.length > 0);
  });

  it('shows an Excel file as tables, to its owner only', async () => {
    const { id } = await service.create(ADA, {
      app: APP,
      file: { name: 'Costs.xlsx', data: await costs() }
    });
    await service.start(ADA, id, { app: APP, targetLanguage: 'de' });
    await executor.jobs.at(-1).ended;
    assert.deepEqual((await service.get(ADA, id)).partNames, ['Costs', 'Sums']);
    const [open] = await service.segments(ADA, id);
    assert.deepEqual([open.source, open.cell, open.cells, open.alsoIn], ['Open', 'A1', 2, [2]]);
    // A text of the whole file is a text of every sheet it stands in.
    assert.ok((await service.segments(ADA, id, { part: 2 })).some(text => text.id === open.id));
    const sheet = await service.sheet(ADA, id, 1);
    assert.equal(sheet.name, 'Costs');
    assert.equal(sheet.rows[0].cells[0].id, open.id);
    assert.equal(sheet.rows[0].cells[1].text, '5');
    await assert.rejects(service.sheet(ADA, id, 3), { code: 'NOT_FOUND' });
    await assert.rejects(service.sheet(BOB, id, 1), { code: 'TRANSLATION_NOT_FOUND' });
    // There are no pages to make of a table.
    await assert.rejects(service.pages(ADA, id, 'original'));
  });

  it('takes a PDF only where that is switched on, and shows the file as it is', async () => {
    const file = {
      name: 'Report.pdf',
      data: await pdf([(page, { write }) => write('Costs went down', 60, 700)])
    };
    const create = () => service.create(ADA, { app: APP, file });
    configCache.setCacheEntry('config/features.json', { documentTranslation: true });
    await assert.rejects(create(), error => {
      assert.equal(error.code, 'TRANSLATION_FORMAT_UNSUPPORTED');
      assert.ok(!error.details.formats.includes('pdf'));
      return true;
    });
    configCache.setCacheEntry('config/features.json', {
      documentTranslation: true,
      documentTranslationPdf: true
    });
    try {
      const { id } = await create();
      // The fonts that are put into a PDF have no Arabic letters.
      await assert.rejects(service.start(ADA, id, { app: APP, targetLanguage: 'ar' }), {
        code: 'TRANSLATION_LANGUAGE_UNSUPPORTED'
      });
      await service.start(ADA, id, { app: APP, targetLanguage: 'de' });
      await executor.jobs.at(-1).ended;
      // No service that converts files is needed to look at it.
      assert.deepEqual(await service.pages(ADA, id, 'original'), file.data);
      const [page] = await pdfTextsOf(await service.pages(ADA, id, 'translation'));
      assert.ok(page.all.includes('DE Costs went down'));
      assert.equal((await service.result(ADA, id)).name, 'Report.de.pdf');
      await assert.rejects(service.pages(BOB, id, 'original'), { code: 'TRANSLATION_NOT_FOUND' });
    } finally {
      configCache.setCacheEntry('config/features.json', {});
    }
  });

  it('goes when its time is over, but not while it is worked on', async () => {
    const { id } = await translate();
    const now = Date.now();
    const HOUR = 3_600_000;
    assert.equal((await sweepTranslations({ now: now + 167 * HOUR })).deleted, 0);
    assert.equal((await sweepTranslations({ now: now + 169 * HOUR })).deleted, 1);
    assert.deepEqual(await storedFiles(id), []);
  });

  describe('through the tool of a chat', () => {
    const tool = (overrides = {}, options = {}, deps = {}) =>
      runTranslateDocument(
        {
          user: ADA,
          chatId: 'chat-1',
          appConfig: { id: 'chat', type: 'chat', preferredModel: MODEL.id },
          filename: 'Sales.pptx',
          targetLanguage: 'de',
          ...overrides
        },
        options,
        { service, pollMs: 5, loadFile: async () => ({ name: 'Sales.pptx', data: deck }), ...deps }
      );
    it('hands the translated file over, and does the same work once', async () => {
      const result = await tool();
      assert.equal(result.success, true, result.error);
      assert.equal(result.files[0].name, 'Sales.de.pptx');
      assert.equal(result.textsToCheck, 0);
      const paid = client.calls;
      assert.equal((await tool()).success, true);
      assert.equal(client.calls, paid);
      assert.equal((await service.list(ADA)).length, 1);
      // Another language is another translation.
      assert.equal((await tool({ targetLanguage: 'fr' })).files[0].name, 'Sales.fr.pptx');
      assert.equal((await service.list(ADA)).length, 2);
    });

    it('stops the job with the chat, and goes on with the next call', async () => {
      executor.isHeld = true;
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 30);
      await assert.rejects(tool({}, { signal: stop.signal }));
      const [record] = await service.list(ADA);
      assert.equal(record.status, 'cancelled');
      executor.isHeld = false;
      assert.equal((await tool()).success, true);
      assert.equal((await service.list(ADA)).length, 1);
    });

    it('names the slides that need a look, without their text', async () => {
      setUp({ translate: text => `DE ${text.replace('12', '13')}` });
      const result = await tool();
      assert.equal(result.textsToCheck, 1);
      assert.deepEqual(result.places, [{ slide: 1, reasons: ['numbersDiffer'] }]);
      assert.ok(!JSON.stringify(result).includes('Sales grew'));
    });

    it('names the sections of a Word file by their translated heading', async () => {
      setUp({ translate: text => `DE ${text.replace('12', '13')}` });
      const report = await docxFile({
        ...NUMBERED_HEADINGS,
        body: p('Preface') + p('Costs', '<w:pStyle w:val="Heading1"/>') + p('Up by 12 %')
      });
      const result = await tool(
        {},
        {},
        { loadFile: async () => ({ name: 'Report.docx', data: report }) }
      );
      assert.equal(result.files[0].name, 'Report.de.docx');
      assert.equal(result.sections, 2);
      assert.deepEqual(result.places, [{ section: 'DE Costs', reasons: ['numbersDiffer'] }]);
    });

    it('names the sheet and the cell of an Excel file, and what to do with its formulas', async () => {
      setUp({ translate: text => `DE ${text.replace('12', '13')}` });
      const result = await tool(
        {},
        {},
        { loadFile: async () => ({ name: 'Costs.xlsx', data: await costs() }) }
      );
      assert.equal(result.files[0].name, 'Costs.de.xlsx');
      assert.equal(result.sheets, 2);
      assert.deepEqual(result.places, [{ sheet: 'Costs', cell: 'A3', reasons: ['numbersDiffer'] }]);
      assert.match(result.message, /formulas in this file compare texts/);
      assert.ok(!('comparedTexts' in result.notTranslated));
    });

    it('needs a signed-in person', async () => {
      assert.equal((await tool({ user: { id: 'anonymous' } })).code, 'AUTH_REQUIRED');
    });

    it('goes with its chat', async () => {
      await tool();
      await service.removeOfChat('ada', 'chat-2');
      assert.equal((await service.list(ADA)).length, 1);
      await service.removeOfChat('ada', 'chat-1');
      assert.equal((await service.list(ADA)).length, 0);
    });
  });
});
