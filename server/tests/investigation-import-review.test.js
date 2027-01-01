// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a case does when something it depends on is not as expected: files of an export or of iFinder
 * that cannot be read, a run that goes on, a model a person may not use, and settings edited by hand.
 *
 * Run: node --test server/tests/investigation-import-review.test.js
 */
import './helpers/scratchContents.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { fakeLlmClient } from './helpers/fakeLlmClient.js';
import { pdf } from './helpers/pdfFixture.js';
import configCache from '../configCache.js';
import { importFromIFinder } from '../services/investigation/ifinderImport.js';
import { InvestigationService } from '../services/investigation/InvestigationService.js';
import { readLoadFile } from '../services/investigation/loadFile.js';
import { createCaseCall } from '../services/investigation/modelCall.js';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { INVESTIGATION_ERROR_CODES } from '../../shared/apiErrors.js';
import {
  DEFAULT_INVESTIGATION_SETTINGS,
  investigationSettings
} from '../../shared/investigationSettings.js';

const ADA = { id: 'ada', groups: ['users'], permissions: { integrations: new Set(['*']) } };

describe('a run that goes on', () => {
  const schema = {
    type: 'object',
    properties: { n: { type: 'integer' } },
    required: ['n'],
    additionalProperties: false
  };
  const kept = new Map();
  /** One start of the run: the same requests, of which every tenth has no usable answer. */
  const runOf = count => {
    const { complete, unusable } = createCaseCall({
      llmClient: fakeLlmClient(async ({ messages }) => ({
        content: messages[0].content.endsWith('0') ? 'kein JSON' : '{"n":1}',
        finishReason: 'stop'
      })),
      model: { id: 'm', modelId: 'm', provider: 'openai' },
      user: ADA,
      signal: new AbortController().signal,
      waits: [1],
      answers: {
        get: async request => kept.get(JSON.stringify(request)),
        put: async (request, value) => void kept.set(JSON.stringify(request), value)
      }
    });
    return (async () => {
      for (let n = 1; n <= count; n += 1) {
        const messages = [{ role: 'user', content: `Frage ${n}` }];
        await complete({ step: 'dates', messages, schema, maxTokens: 100 });
      }
      return unusable();
    })();
  };

  it('counts the answers it has, so the few unusable ones do not end it', async () => {
    assert.deepEqual(await runOf(80), { dates: 8 });
    assert.deepEqual(await runOf(80), { dates: 8 });
  });
});

describe('a load file', () => {
  async function load(files) {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(files)) zip.file(name, content);
    const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return readLoadFile(data, { user: ADA }, { maxDocuments: 10 });
  }
  const textsOf = ({ documents }) =>
    documents.map(({ pages }) => pages.map(({ text }) => text).join('|'));
  const WRITTEN = 'Der Text steht in der Zeile selbst. '.repeat(10);
  const WITH_NUL = Buffer.from('Ein Text mit einem\0 Zeichen, das keines ist');

  it('without a header is passed over, and refused when there is no other', async () => {
    for (const [name, content] of [
      ['a.dat', ''],
      ['a.dat', '\r\nDOCID\r\n1'],
      ['a.csv', ',,,\n1,2,3,4']
    ]) {
      await assert.rejects(load({ [name]: content }), { code: 'INVESTIGATION_LOAD_FILE_INVALID' });
      const read = await load({ [name]: content, 'x/load.csv': 'docid\n1\n', 'x/1.txt': 'eins' });
      assert.deepEqual(textsOf(read), ['eins']);
    }
  });

  it('gives the text of its row when the original cannot be read', async () => {
    const read = await load({
      'load.csv': `docid,extractedtext,nativepath\n1,${WRITTEN},a.msg\n2,,a.msg\n`,
      'a.msg': 'x'
    });
    assert.deepEqual(textsOf(read), [WRITTEN.trim()]);
    assert.deepEqual(read.skipped, [{ name: '2', code: 'INVESTIGATION_FILE_UNSUPPORTED' }]);
  });

  it('gives the original when the text file holds bytes that are no text', async () => {
    const read = await load({
      'load.csv': 'docid,textpath,nativepath\n1,bad.txt,a.txt\n2,bad.txt,\n',
      'bad.txt': WITH_NUL,
      'a.txt': 'das Original'
    });
    assert.deepEqual(textsOf(read), ['das Original']);
    assert.deepEqual(read.skipped, [{ name: '2', code: 'INVESTIGATION_FILE_UNSUPPORTED' }]);
  });
});

describe('a document of iFinder', () => {
  const upstream = status => Object.assign(new Error('failed'), { status });
  /** Import one document whose PDF is `made`, or fails with it when it is an error. */
  async function fetched(made, body = 'Text aus iFinder') {
    const formats = [];
    const files = {
      async content({ format }) {
        formats.push(format);
        if (format === 'text') return { body };
        if (made instanceof Error) throw made;
        return { stream: Readable.from([made]) };
      }
    };
    const search = { search: async () => ({ results: [{ id: 'a', title: 'Alpha' }] }) };
    const { documents, skipped } = await importFromIFinder(ADA, { query: 'x' }, { search, files });
    return {
      formats,
      codes: skipped.map(({ code }) => code),
      texts: documents.map(({ pages, pagesKnown }) => [pages[0].text, pagesKnown])
    };
  }
  const scan = () => pdf([() => {}]);
  const recognition = (ocr, models = []) => {
    configCache.setCacheEntry('config/platform.json', { ocr });
    configCache.setCacheEntry('config/models.json', models);
  };

  it('is taken as text, without pages, when its PDF cannot be read', async () => {
    const cloud = {
      id: 'c',
      modelId: 'c',
      enabled: true,
      provider: 'openai',
      url: 'https://api.example.com/v1',
      supportsVision: true
    };
    const expected = { formats: ['pdf', 'text'], codes: [], texts: [['Text aus iFinder', false]] };
    recognition({ enabled: false });
    for (const made of [await scan(), Buffer.from('kein PDF'), upstream(502), upstream(504)]) {
      assert.deepEqual(await fetched(made), expected);
    }
    recognition({ modelId: 'c' }, [cloud]);
    assert.deepEqual(await fetched(await scan()), expected);
    // Without a text either, the reason is that of the PDF.
    const { codes } = await fetched(await scan(), '');
    assert.deepEqual(codes, ['INVESTIGATION_SCAN_CLOUD_REFUSED']);
  });

  it('is not asked for again when the person may not read it or it is gone', async () => {
    for (const [status, code] of [
      [403, 'FORBIDDEN'],
      [404, 'INVESTIGATION_DOCUMENT_NOT_FOUND']
    ]) {
      assert.deepEqual(await fetched(upstream(status)), {
        formats: ['pdf'],
        codes: [code],
        texts: []
      });
    }
  });
});

it('the files of one case are listed without a look at those of the others', async () => {
  const baseDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ihub-case-files-'));
  const provider = new FilesystemStorageProvider({ baseDir, fenceSweepIntervalMs: 0 });
  const readdir = fs.promises.readdir;
  const read = [];
  try {
    await provider.initialize();
    for (const id of ['inv_a', 'inv_b']) {
      await provider.blobs.put('investigation-files', `${id}__answer-1`, 'x');
    }
    fs.promises.readdir = (dir, ...rest) => {
      read.push(String(dir));
      return readdir.call(fs.promises, dir, ...rest);
    };
    const { items } = await provider.blobs.list('investigation-files', {
      prefix: 'inv_a__answer-'
    });
    assert.deepEqual(
      items.map(({ key }) => key),
      ['inv_a__answer-1']
    );
    assert.deepEqual(
      read.filter(dir => path.basename(dir) === 'investigation-files'),
      []
    );
    assert.ok(read.some(dir => dir.endsWith(path.join('.prefixes', 'inv_a'))));
  } finally {
    fs.promises.readdir = readdir;
    await provider.shutdown();
    await fs.promises.rm(baseDir, { recursive: true, force: true });
  }
});

it('a model a person cannot use for a case is their mistake, not an outage', async () => {
  const models = {
    fixed: { id: 'fixed', provider: 'openai', url: 'http://10.0.0.5/v1' },
    free: { id: 'free', provider: 'openai', supportsStructuredOutput: false }
  };
  const service = new InvestigationService({
    repository: { get: async () => ({ ownerId: 'ada', status: 'draft', documentCount: 1 }) },
    llmClient: { resolveModel: ({ modelId }) => models[modelId] || null }
  });
  const run = (modelId, granted) =>
    service.run({ ...ADA, permissions: { models: new Set(granted) } }, 'inv_a', { modelId });
  for (const refused of [run('gone', ['*']), run('free', ['*']), run('fixed', ['other'])]) {
    await assert.rejects(refused, { code: 'INVESTIGATION_MODEL_NOT_USABLE' });
  }
  assert.equal(INVESTIGATION_ERROR_CODES.INVESTIGATION_MODEL_NOT_USABLE, 400);
  assert.equal(INVESTIGATION_ERROR_CODES.INVESTIGATION_MODEL_UNAVAILABLE, 503);
});

it('numbers edited by hand are whole and in their range', () => {
  const read = investigations => {
    const { retentionDays, maxJobMinutes, maxConcurrentJobs, callsPerJob } = investigationSettings({
      investigations
    });
    return [retentionDays, maxJobMinutes, maxConcurrentJobs, callsPerJob];
  };
  assert.deepEqual(
    read({ retentionDays: 1e6, maxJobMinutes: 1e5, maxConcurrentJobs: 1e9, callsPerJob: 2.6 }),
    [3650, 2880, 100, 3]
  );
  assert.deepEqual(read({ retentionDays: 0.2, maxJobMinutes: 1 }).slice(0, 2), [1, 10]);
  // No number at all must not become the shortest period: that would delete cases.
  const { retentionDays, maxJobMinutes } = DEFAULT_INVESTIGATION_SETTINGS;
  assert.deepEqual(read({ retentionDays: -1, maxJobMinutes: '60' }).slice(0, 2), [
    retentionDays,
    maxJobMinutes
  ]);
});
