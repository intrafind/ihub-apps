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
