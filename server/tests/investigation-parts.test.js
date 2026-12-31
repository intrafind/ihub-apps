// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts of the investigation workspace that other systems touch: iFinder, text recognition,
 * a model that answers badly, and what its telemetry shows.
 *
 * Run: node --test server/tests/investigation-parts.test.js
 */
import './helpers/scratchContents.js';
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fakeLlmClient } from './helpers/fakeLlmClient.js';
import { pdf } from './helpers/pdfFixture.js';
import configCache from '../configCache.js';
import JSZip from 'jszip';
import { readCaseFile, splitPdfText } from '../services/investigation/caseDocuments.js';
import { importFromIFinder } from '../services/investigation/ifinderImport.js';
import { newLoadBudget, readLoadFile } from '../services/investigation/loadFile.js';
import { createCaseCall } from '../services/investigation/modelCall.js';
import { LLMCallTelemetry } from '../telemetry/GenAIInstrumentation.js';
import { initializeMetrics, recordInvestigation } from '../telemetry/metrics.js';

const ADA = { id: 'ada', groups: ['users'], permissions: { integrations: new Set(['*']) } };
const twoPages = () =>
  pdf([
    (page, { write }) => write('Die erste Seite hat genug Text zum Lesen und Pruefen', 60, 700),
    (page, { write }) => write('Die zweite Seite hat genug Text zum Lesen und Pruefen', 60, 700)
  ]);

describe('documents from iFinder', () => {
  const calls = [];
  const search = {
    async search(params) {
      calls.push(params);
      return { results: [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }, { id: 'c' }] };
    }
  };
  const files = data => ({
    async metadata() {
      return { title: 'Gamma' };
    },
    async content({ ref, user, format }) {
      assert.equal(user, ADA);
      if (ref.id === 'b') throw Object.assign(new Error('secret name'), { status: 403 });
      if (ref.id === 'c' && format === 'pdf') {
        throw Object.assign(new Error('none'), { noOriginal: true, status: 500 });
      }
      return format === 'pdf'
        ? { stream: Readable.from([data]) }
        : { body: 'Nur Text', truncated: true };
    }
  });

  it('come as PDF with their pages, with the rights of the person', async () => {
    const { documents, skipped } = await importFromIFinder(
      ADA,
      { query: 'x', searchProfile: 'p' },
      { search, files: files(await twoPages()) }
    );
    assert.deepEqual(
      documents.map(({ title, pages, pagesKnown }) => [title, pages.length, pagesKnown]),
      [
        ['Alpha', 2, true],
        ['Gamma', 1, false]
      ]
    );
    assert.deepEqual(skipped, [{ name: 'b', code: 'FORBIDDEN' }]);
    const [asked] = calls;
    assert.equal(asked.user, ADA);
    // What a case is about stays out of the query log of iFinder.
    assert.equal(asked.queryLogging, false);
  });

  it('say when iFinder cut their text', async () => {
    const { documents } = await importFromIFinder(
      ADA,
      { documentIds: ['a', 'c'] },
      { search, files: files(await twoPages()) }
    );
    assert.deepEqual(
      documents.map(({ truncated }) => truncated),
      [false, true]
    );
  });

  it('are not fetched twice, nor for somebody without the grant', async () => {
    const known = new Set(['a']);
    const { documents } = await importFromIFinder(
      ADA,
      { documentIds: ['a'] },
      { search, files: files(null), known }
    );
    assert.deepEqual(documents, []);
    const nobody = { id: 'x', groups: [], permissions: { integrations: new Set() } };
    await assert.rejects(importFromIFinder(nobody, { query: 'x' }, { search }), {
      code: 'INTEGRATION_NOT_GRANTED'
    });
  });
});

describe('a scan', () => {
  after(() => configCache.setCacheEntry('config/platform.json', {}));
  const configure = (url, investigations = {}) => {
    configCache.setCacheEntry('config/platform.json', { ocr: { modelId: 'eye' }, investigations });
    configCache.setCacheEntry('config/models.json', [
      { id: 'eye', modelId: 'eye', enabled: true, provider: 'openai', url, supportsVision: true }
    ]);
  };
  const scan = () => pdf([() => {}, () => {}]);
  const read = async options => {
    const recognize = async (bytes, params) => {
      assert.equal(params.confidential, true);
      assert.equal(params.name, undefined);
      return { text: '[Page 1]\nGelesen\n\n[Page 2: no extractable text]', recognition: {} };
    };
    return readCaseFile(
      { name: 'scan.pdf', data: await scan() },
      { user: ADA, recognize, ...options }
    );
  };

  it('is read by a model of the organisation only', async () => {
    configure('https://api.example.com/v1');
    await assert.rejects(read(), { code: 'INVESTIGATION_SCAN_CLOUD_REFUSED' });
    configure('https://api.example.com/v1', { allowCloudModels: true });
    assert.equal((await read()).pages.length, 2);
    configure('http://10.0.0.5/v1');
    assert.deepEqual((await read()).pages, [
      { page: 1, text: 'Gelesen' },
      { page: 2, text: '' }
    ]);
  });

  it('is named as one when nothing reads it', async () => {
    configCache.setCacheEntry('config/platform.json', {});
    await assert.rejects(read(), { code: 'INVESTIGATION_NO_TEXT' });
  });
});

it('a line of a PDF that looks like a page marker is text', () => {
  const pages = splitPdfText('[Page 1]\nA\n[Page 9]\nB\n[Page 2 (printed: ii)]\nC');
  assert.deepEqual(pages, [
    { page: 1, text: 'A\n[Page 9]\nB' },
    { page: 2, text: 'C' }
  ]);
});

it('a load file cannot name one text again and again to fill the memory', async () => {
  const zip = new JSZip();
  const rows = Array.from({ length: 50 }, (_, i) => `${i},same.txt`);
  zip.file('load.csv', ['docid,textpath', ...rows].join('\n'));
  zip.file('same.txt', 'a'.repeat(1000));
  const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const read = budget => readLoadFile(data, { user: ADA }, { maxDocuments: 100, budget });
  assert.equal((await read()).documents.length, 50);
  for (const limit of [{ chars: 10_000 }, { bytes: 10_000 }]) {
    await assert.rejects(read(newLoadBudget(limit)), { code: 'INVESTIGATION_FILE_TOO_LARGE' });
  }
  // The files of one request share it.
  const shared = newLoadBudget({ chars: 60_000 });
  await read(shared);
  await assert.rejects(read(shared), { code: 'INVESTIGATION_FILE_TOO_LARGE' });
});

// The columns, delimiters, encodings and names are those of the public Nuix Workstation help, "Guide
// to Working with Legal Exports and Load Files"; the documents are invented.
describe('the legal export of Nuix', () => {
  const COLUMNS = [
    'DOCID',
    'PARENT_DOCID',
    'ATTACH_DOCID',
    'BEGINBATES',
    'ENDBATES',
    'BEGINGROUP',
    'ENDGROUP',
    'PAGECOUNT',
    'ITEMPATH',
    'TEXTPATH',
    'PDFPATH',
    'TIFFPATH'
  ];
  const datOf = (columns, rows, lineBreak = '\r\n') =>
    [columns, ...rows.map(row => columns.map(column => row[column] ?? ''))]
      .map(values => values.map(value => `þ${value}þ`).join('\u0014') + lineBreak)
      .join('');
  const row = (n, more) => ({ DOCID: `DOC-00000000${n}`, ...more });
  const textPath = n => `TEXT\\000\\000\\DOC-00000000${n}.txt`;
  async function load(files, maxDocuments = 100) {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(files)) zip.file(name, content);
    const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return readLoadFile(data, { user: ADA }, { maxDocuments });
  }
  const textsOf = ({ documents }) =>
    documents.map(({ pages }) => pages.map(({ text }) => text).join('|'));

  it('keeps an email and its attachment as two documents, next to its other files', async () => {
    const family = { BEGINGROUP: 'DOC-000000001', ENDGROUP: 'DOC-000000002' };
    const { documents, skipped } = await load({
      'loadfile.dat': Buffer.from(
        datOf(
          [...COLUMNS, 'Name', 'Sent Date'],
          [
            row(1, {
              ...family,
              ATTACH_DOCID: 'DOC-000000002',
              TEXTPATH: textPath(1),
              ITEMPATH: 'NATIVE\\000\\000\\DOC-000000001.msg',
              Name: 'Prüfung',
              'Sent Date': '03/11/2021 at 10:15:00 CET'
            }),
            row(2, {
              ...family,
              PARENT_DOCID: 'DOC-000000001',
              TEXTPATH: textPath(2),
              Name: 'Anlage.docx'
            })
          ]
        ),
        'latin1'
      ),
      'loadfile.opt': 'DOC-000000001_0001,,IMAGE\\000\\DOC-000000001_0001.tif,Y,,,1\r\n',
      'summary-report.txt': 'Items: 2',
      'top-level-MD5-digests.txt': '',
      'NATIVE/000/000/DOC-000000001.msg': 'x',
      'TEXT/000/000/DOC-000000001.txt': '\ufeffSeite eins\r\n\fSeite zwei\r\n\f',
      'TEXT/000/000/DOC-000000002.txt': Buffer.from('Größe', 'latin1')
    });
    assert.deepEqual(skipped, []);
    assert.deepEqual(
      documents.map(({ fileName, title, pages, pagesKnown }) => [
        fileName,
        title,
        pages.map(({ text }) => text.trim()),
        pagesKnown
      ]),
      [
        ['DOC-000000001', 'Prüfung', ['Seite eins', 'Seite zwei'], true],
        ['DOC-000000002', 'Anlage.docx', ['Größe'], false]
      ]
    );
  });

  const utf16be = text => Buffer.from(text, 'utf16le').swap16();
  for (const [name, encode] of [
    ['ISO-8859-1', text => Buffer.from(text, 'latin1')],
    ['UTF-8', text => Buffer.from(text)],
    ['UTF-8 with a byte order mark', text => Buffer.from(`\ufeff${text}`)],
    ['UTF-16LE with a byte order mark', text => Buffer.from(`\ufeff${text}`, 'utf16le')],
    ['UTF-16LE without one', text => Buffer.from(text, 'utf16le')],
    ['UTF-16BE without one', utf16be]
  ]) {
    it(`reads ${name}`, async () => {
      const read = await load({
        'loadfile.dat': encode(
          datOf([...COLUMNS, 'SUBJECT'], [row(1, { TEXTPATH: textPath(1), SUBJECT: 'Größe' })])
        ),
        'TEXT/000/000/DOC-000000001.txt': encode('Maß und Länge')
      });
      assert.deepEqual(textsOf(read), ['Maß und Länge']);
      assert.equal(read.documents[0].title, 'Größe');
    });
  }

  for (const [name, lineBreak] of [
    ['LF', '\n'],
    ['CR', '\r']
  ]) {
    it(`reads rows that end with ${name}`, async () => {
      const read = await load({
        'loadfile.dat': datOf(
          COLUMNS,
          [row(1, { TEXTPATH: textPath(1) }), row(2, { TEXTPATH: textPath(2) })],
          lineBreak
        ),
        'TEXT/000/000/DOC-000000001.txt': 'eins',
        'TEXT/000/000/DOC-000000002.txt': 'zwei'
      });
      assert.deepEqual(textsOf(read), ['eins', 'zwei']);
    });
  }

  it('takes þ inside a value and a value over several lines as they are', async () => {
    const { documents } = await load({
      'loadfile.dat': datOf(
        ['DOCID', 'SUBJECT', 'TO', 'TEXTPATH'],
        [row(1, { SUBJECT: 'Norðurþing "Bericht"', TO: 'a@x.test\r\nb@x.test', TEXTPATH: 'a.txt' })]
      ),
      'a.txt': 'eins'
    });
    assert.deepEqual(
      documents.map(({ title }) => title),
      ['Norðurþing "Bericht"']
    );
  });

  for (const [name, loadName, named, textName] of [
    ['with .\\ in front', 'loadfile.dat', '.\\TEXT\\a.txt', 'TEXT/a.txt'],
    ['with \\ in front', 'loadfile.dat', '\\TEXT\\a.txt', 'TEXT/a.txt'],
    ['in a folder around the export', 'Export/loadfile.dat', 'TEXT\\a.txt', 'Export/TEXT/a.txt'],
    [
      'from the volume, with the load file in a folder of its own',
      'Export/VOL001/DATA/loadfile.dat',
      'VOL001\\TEXT\\a.txt',
      'Export/VOL001/TEXT/a.txt'
    ],
    ['with a volume that is not in the ZIP', 'loadfile.dat', 'VOL001\\TEXT\\a.txt', 'TEXT/a.txt']
  ]) {
    it(`finds a path ${name}`, async () => {
      const read = await load({
        [loadName]: datOf(COLUMNS, [row(1, { TEXTPATH: named })]),
        [textName]: 'eins'
      });
      assert.deepEqual(textsOf(read), ['eins']);
    });
  }

  it('does not take another file for one the ZIP does not hold', async () => {
    const { documents, skipped } = await load({
      'loadfile.dat': datOf(COLUMNS, [
        row(1, { TEXTPATH: 'TEXT\\summary-report.txt' }),
        row(2, { TEXTPATH: `TEXT\\${'langer Ordner '.repeat(20)}\\a.txt` })
      ]),
      'summary-report.txt': 'Items: 2'
    });
    assert.deepEqual(documents, []);
    assert.deepEqual(
      skipped.map(({ code }) => code),
      ['INVESTIGATION_NO_TEXT', 'INVESTIGATION_NO_TEXT']
    );
  });

  it('reads the PDF when the text is empty, and the original when the PDF is damaged', async () => {
    const { documents, skipped } = await load({
      'loadfile.dat': datOf(
        [...COLUMNS, 'File Path'],
        [
          row(1, {
            'File Path': 'C:\\Users\\a\\mail.msg',
            ITEMPATH: 'NATIVE\\a.msg',
            TEXTPATH: 'TEXT\\a.txt',
            PDFPATH: 'PDF\\a.pdf'
          }),
          row(2, {
            'File Path': 'C:\\Users\\a\\note.txt',
            ITEMPATH: 'NATIVE\\b.txt',
            PDFPATH: 'PDF\\b.pdf'
          })
        ]
      ),
      'NATIVE/a.msg': 'x',
      'NATIVE/b.txt': 'eine Notiz',
      'TEXT/a.txt': '\r\n',
      'PDF/a.pdf': Buffer.from(await twoPages()),
      'PDF/b.pdf': 'x'
    });
    assert.deepEqual(skipped, []);
    assert.deepEqual(
      documents.map(({ pages, pagesKnown }) => [pages.length, pagesKnown]),
      [
        [2, true],
        [1, false]
      ]
    );
  });

  it('takes the pages from the PDF when the text has none, but not from a PDF that lacks the text', async () => {
    const { pages } = await readCaseFile({ name: 'a.pdf', data: await twoPages() }, { user: ADA });
    const whole = pages.map(({ text }) => text).join('\n');
    const read = await load({
      'loadfile.dat': datOf(COLUMNS, [
        row(1, { TEXTPATH: 'a.txt', PDFPATH: 'a.pdf' }),
        row(2, { TEXTPATH: 'b.txt', PDFPATH: 'a.pdf' }),
        row(3, { TEXTPATH: 'c.txt', PDFPATH: 'a.pdf' })
      ]),
      'a.pdf': Buffer.from(await twoPages()),
      'a.txt': whole,
      'b.txt': `${whole} ${'mehr Text '.repeat(200)}`,
      'c.txt': 'eins\fzwei\fdrei'
    });
    assert.deepEqual(
      read.documents.map(({ pages: own, pagesKnown }) => [own.length, pagesKnown]),
      [
        [2, true],
        [1, false],
        [3, true]
      ]
    );
  });

  it('joins the files of a text that was exported page by page', async () => {
    const read = await load({
      'loadfile.dat': datOf(COLUMNS, [
        row(1, { TEXTPATH: 'TEXT\\001\\DOC-000000001_0001.txt' }),
        row(2)
      ]),
      'TEXT/001/DOC-000000001_0001.txt': 'eins\f',
      'TEXT/001/DOC-000000001_0002.txt': '',
      'TEXT/002/DOC-000000001_0003.txt': 'drei',
      'TEXT/002/DOC-000000002_0001.txt': 'andere'
    });
    assert.deepEqual(textsOf(read), ['eins||drei', 'andere']);
  });

  it('is not misled by a .dat file among the originals', async () => {
    const read = await load({
      'NATIVE/a.dat': Buffer.from([0x78, 0x9f, 0x3e, 0x22, 0, 0, 1, 0]),
      'NATIVE/b.dat': 'a note, not a load file',
      'VOL001/loadfile.dat': datOf(COLUMNS, [row(1, { TEXTPATH: 'TEXT\\a.txt' })]),
      'VOL001/TEXT/a.txt': 'eins'
    });
    assert.deepEqual(textsOf(read), ['eins']);
  });

  it('reads every part of a load file that was split, and counts them together', async () => {
    const files = {
      'VOL001/loadfile.dat': datOf(COLUMNS, [row(1, { TEXTPATH: 'TEXT\\a.txt' })]),
      'VOL001/TEXT/a.txt': 'eins',
      'VOL002/loadfile.dat': datOf(COLUMNS, [
        row(1, { TEXTPATH: 'TEXT\\a.txt' }),
        row(2, { TEXTPATH: 'TEXT\\a.txt' })
      ]),
      'VOL002/TEXT/a.txt': 'zwei'
    };
    assert.deepEqual(textsOf(await load(files)), ['eins', 'zwei']);
    await assert.rejects(load(files, 1), { code: 'INVESTIGATION_LIMIT_REACHED' });
  });

  it('takes BEGINBATES as the number when there is no DOCID', async () => {
    const { documents } = await load({
      'loadfile.dat': datOf(['BEGINBATES', 'ENDBATES'], [{ BEGINBATES: 'X-1', ENDBATES: 'X-2' }]),
      'TEXT/X-1.txt': 'eins'
    });
    assert.deepEqual(
      documents.map(({ fileName }) => fileName),
      ['X-1']
    );
  });
});

describe('the answers of the model', () => {
  const schema = {
    type: 'object',
    properties: { n: { type: 'integer' } },
    required: ['n'],
    additionalProperties: false
  };
  const model = { id: 'm', modelId: 'm', provider: 'openai' };
  const call = answer => {
    const kept = new Map();
    const llmClient = fakeLlmClient(async () => answer());
    return createCaseCall({
      llmClient,
      model,
      user: ADA,
      signal: new AbortController().signal,
      waits: [1],
      answers: {
        get: async request => kept.get(JSON.stringify(request)),
        put: async (request, value) => void kept.set(JSON.stringify(request), value)
      }
    });
  };
  const ask = (complete, n = 0) =>
    complete({
      step: 'dates',
      messages: [{ role: 'user', content: `Frage ${n}` }],
      schema,
      maxTokens: 100
    });

  it('that cannot be read are counted, and too many end the run', async () => {
    const { complete, unusable } = call(() => ({ content: 'kein JSON', finishReason: 'stop' }));
    for (let n = 0; n < 4; n += 1) assert.deepEqual(await ask(complete, n), {});
    assert.deepEqual(unusable(), { dates: 4 });
    await assert.rejects(ask(complete, 5), { code: 'INVESTIGATION_MODEL_FAILED' });
  });

  it('that a safety rule held back end the run', async () => {
    const { complete } = call(() => ({ content: 'Hinweis', finishReason: 'guardrail' }));
    await assert.rejects(ask(complete), { code: 'INVESTIGATION_BLOCKED' });
  });

  it('are asked for once', async () => {
    let calls = 0;
    const { complete } = call(() => {
      calls += 1;
      return { content: '{"n":1}', finishReason: 'stop' };
    });
    assert.deepEqual(await ask(complete), { n: 1 });
    assert.deepEqual(await ask(complete), { n: 1 });
    assert.equal(calls, 1);
  });
});

describe('telemetry', () => {
  let recorded;
  beforeEach(() => {
    recorded = {};
    const instrument = name => {
      const keep = (value, labels) => (recorded[name] ??= []).push([value, labels]);
      return { add: keep, record: keep };
    };
    initializeMetrics({
      getMeter: () => ({
        createHistogram: instrument,
        createCounter: instrument,
        createUpDownCounter: instrument,
        createObservableGauge: () => ({ addCallback: () => {} })
      })
    });
  });

  it('says how a run ended and how long it took, with labels from a closed set', () => {
    recordInvestigation({ outcome: 'done', seconds: 60, pages: 12 });
    recordInvestigation({ outcome: 'Fall Muster', seconds: 1, pages: 3 });
    assert.deepEqual(recorded['ihub.investigation.pages'], [[12, {}]]);
    const outcomes = recorded['ihub.investigation.duration'].map(
      ([, labels]) => labels['ihub.investigation.outcome']
    );
    assert.equal(outcomes[0], 'done');
    assert.ok(!outcomes.includes('Fall Muster'));
  });

  it('never captures the texts of a confidential call', () => {
    const config = { events: { enabled: true, includePrompts: true, includeCompletions: true } };
    const attributesOf = confidential => {
      const call = new LLMCallTelemetry(config, {
        operation: 'chat',
        provider: 'openai',
        model: { modelId: 'm' },
        confidential
      });
      const seen = {};
      call.span = {
        isRecording: true,
        setAttributes: attributes => Object.assign(seen, attributes),
        end() {}
      };
      call.recordRequest([{ role: 'user', content: 'Kornblume' }]);
      call.succeed({ outputText: 'Kornblume' });
      return JSON.stringify(seen);
    };
    assert.ok(attributesOf(false).includes('Kornblume'));
    assert.ok(!attributesOf(true).includes('Kornblume'));
  });
});
