// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A case from its first document to the Word draft, over HTTP: who sees it, which model may read
 * it, what a stop and a restart leave, whose decisions are in the review, and what the draft says.
 *
 * Run: node --test server/tests/investigations.test.js
 */
import './helpers/scratchContents.js';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import JSZip from 'jszip';
import request from 'supertest';
import { fakeLlmClient } from './helpers/fakeLlmClient.js';
import { pdf } from './helpers/pdfFixture.js';
import { startTestStorage } from './helpers/testStorage.js';
import configCache from '../configCache.js';
import { ensureMasterKey } from '../crypto/KeyProvider.js';
import errorHandler from '../middleware/errorHandler.js';
import registerInvestigationRoutes from '../routes/investigations.js';
import { Hold, LeaseLostError, runWithHold } from '../services/run/jobs/fencing.js';
import { INVESTIGATION_REVIEW_LIMITS } from '../../shared/investigationReview.js';
import { reportSpec } from '../services/investigation/exportReport.js';
import { newReviewFile, reviewSchema } from '../services/investigation/review.js';
import { InvestigationService } from '../services/investigation/InvestigationService.js';
import { getInvestigationRepository } from '../services/investigation/InvestigationRepository.js';
import {
  executeInvestigationJob,
  investigationJobEnded
} from '../services/investigation/investigationJob.js';
import { recipeOf } from '../services/run/jobs/JobStore.js';
import { sweepInvestigations } from '../services/investigation/investigationRetention.js';

const OWN = { id: 'own', modelId: 'own', provider: 'openai', url: 'http://10.0.0.5/v1' };
const CLOUD = { id: 'cloud', modelId: 'c', provider: 'openai', url: 'https://api.example.com/v1' };
const MODELS = { own: OWN, cloud: CLOUD };
const user = id => ({ id, name: id, groups: ['users'], permissions: { models: new Set(['*']) } });

const REPORT = [
  'Vermerk zum Fall Kornblume',
  'Am 03.02.2025 wurde das Lager in Musterstadt aufgebrochen.',
  'Am 04.02.2025 erstattete Erika Muster Anzeige.'
].join('\n');

/** Reads the numbered lines of a request and reports each with a date; answers nothing else. */
function answerTo({ messages, options }) {
  const keys = Object.keys(options.responseSchema.properties);
  const lines = [...messages.at(-1).content.matchAll(/^\[(\d+)\] (.*)$/gm)];
  if (keys.includes('statements')) {
    return {
      statements: lines.flatMap(([, n, text]) => {
        const day = /(\d\d)\.(\d\d)\.(\d{4})/.exec(text);
        if (!day) return [];
        const d = `${day[3]}-${day[2]}-${day[1]}`;
        return [{ u: [Number(n)], s: text, d, k: 'event' }];
      })
    };
  }
  if (keys.includes('type')) {
    return { type: 'Vermerk', date: null, author: null, person: null, role: null, status: 'none' };
  }
  if (keys.includes('checks')) {
    const count = messages
      .at(-1)
      .content.matchAll(/\(lines [\d, ]+\)$/gm)
      .toArray().length;
    return { checks: Array.from({ length: count }, (_, i) => ({ n: i + 1, ok: true, c: null })) };
  }
  if (keys.includes('both')) {
    return {
      question: 'none',
      a: '',
      b: '',
      both: true,
      topic: '',
      kind: 'other',
      corrected: false
    };
  }
  return Object.fromEntries(keys.map(key => [key, []]));
}

describe('the investigation workspace', () => {
  let storage;
  let app;
  let service;
  let executor;
  let model;

  /** Answers like a careful model; `model.before(call, signal)` can throw or wait. */
  function setUp() {
    model = { calls: 0, asked: [], before: () => {} };
    const client = {
      ...fakeLlmClient(async params => {
        model.calls += 1;
        model.asked.push(params);
        await model.before(model.calls, params.signal);
        return { content: JSON.stringify(answerTo(params)), finishReason: 'stop' };
      }),
      findModel: id => MODELS[id] || null,
      resolveModel: ({ modelId }) => MODELS[modelId] || null
    };
    executor = {
      jobs: [],
      async submit(spec) {
        const job = { spec };
        executor.jobs.push(job);
        if (!executor.isHeld) executor.start(job);
      },
      start(job) {
        job.abort = new AbortController();
        const run = () =>
          executeInvestigationJob(
            {
              head: { runId: job.spec.runId, recipe: recipeOf(job.spec.recipe) },
              principal: job.spec.principal,
              signal: job.abort.signal
            },
            { llmClient: client, waits: [1, 1], pipeline: model.pipeline }
          );
        job.ended = executor.hold ? runWithHold(executor.hold, run) : run();
      },
      async cancel(runId) {
        const job = executor.jobs.find(({ spec }) => spec.runId === runId);
        job?.abort?.abort(Object.assign(new Error('stop'), { code: 'STOP_REQUESTED' }));
      }
    };
    service = new InvestigationService({
      executor,
      llmClient: client,
      readContext: { toPdf: null }
    });
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const id = req.get('x-test-user');
      req.user = id ? user(id) : { id: 'anonymous', groups: ['anonymous'] };
      next();
    });
    registerInvestigationRoutes(app, { service });
    app.use(errorHandler);
  }

  const as = id =>
    Object.fromEntries(
      ['get', 'post', 'put', 'patch', 'delete'].map(method => [
        method,
        suffix => request(app)[method](`/api/investigations${suffix}`).set('x-test-user', id)
      ])
    );
  const ada = as('ada');
  const bob = as('bob');

  const configure = investigations =>
    configCache.setCacheEntry('config/platform.json', {
      investigations,
      aiAcknowledgement: { enabled: false }
    });

  async function newCase(files = { 'Vermerk.txt': REPORT }) {
    const { body } = await ada
      .post('')
      .send({ title: 'Kornblume', reference: 'AZ 17/25' })
      .expect(201);
    const upload = ada.post(`/${body.id}/documents`);
    for (const [name, content] of Object.entries(files)) {
      upload.attach('files', Buffer.from(content), name);
    }
    if (Object.keys(files).length) await upload.expect(201);
    return body.id;
  }
  async function finishedCase(files) {
    const id = await newCase(files);
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    assert.deepEqual(await executor.jobs.at(-1).ended, { state: 'done', code: 'DONE' });
    return id;
  }
  const answersOf = async id => {
    const { blobs } = getInvestigationRepository();
    const { items } = await blobs.list('investigation-files', { prefix: `${id}__answer-` });
    return items.length;
  };
  const systemSentences = result =>
    result.report.sections.filter(({ human }) => !human).flatMap(({ sentences }) => sentences);
  /** The visible text of a Word file: body, then header. */
  async function wordText(data) {
    const zip = await JSZip.loadAsync(data);
    const textOf = xml =>
      [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<\/w:p>/g)]
        .map(([, words]) => words ?? '\n')
        .join('')
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&');
    const headers = Object.keys(zip.files).filter(name => /^word\/header\d*\.xml$/.test(name));
    return {
      body: textOf(await zip.file('word/document.xml').async('string')),
      header: (
        await Promise.all(headers.map(async name => textOf(await zip.file(name).async('string'))))
      ).join('\n')
    };
  }
  const exported = async id => {
    const { body, headers } = await ada
      .post(`/${id}/_export`)
      .buffer()
      .parse((res, done) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    return { ...(await wordText(body)), headers };
  };

  before(async () => {
    storage = await startTestStorage();
    await ensureMasterKey();
    configCache.setCacheEntry('config/features.json', { investigations: true });
  });
  after(async () => {
    configCache.setCacheEntry('config/features.json', {});
    await storage.stop();
  });
  beforeEach(async () => {
    configure({});
    setUp();
    for (const { id } of await service.list(user('ada'))) await service.remove(user('ada'), id);
  });

  it('exists only for the person who made it', async () => {
    const id = await finishedCase();
    await request(app).get('/api/investigations').expect(401);
    const { body } = await bob.get('').expect(200);
    assert.deepEqual(body.items, []);
    const review = { revision: 0, review: {} };
    for (const answer of [
      bob.get(`/${id}`),
      bob.patch(`/${id}`).send({ title: 'x' }),
      bob.delete(`/${id}`),
      bob.get(`/${id}/documents`),
      bob.post(`/${id}/documents`).attach('files', Buffer.from('x'), 'a.txt'),
      bob.post(`/${id}/documents/_import-ifinder`).send({ query: 'x' }),
      bob.delete(`/${id}/documents/D01`),
      bob.post(`/${id}/_run`).send({ modelId: 'own' }),
      bob.post(`/${id}/_stop`),
      bob.get(`/${id}/result`),
      bob.get(`/${id}/review`),
      bob.put(`/${id}/review`).send(review),
      bob.post(`/${id}/_export`)
    ]) {
      const { status, body: problem } = await answer;
      assert.deepEqual([status, problem.code], [404, 'INVESTIGATION_NOT_FOUND']);
    }
    await ada.get(`/${id}`).expect(200);
  });

  it('is not there while the feature is off', async () => {
    configCache.setCacheEntry('config/features.json', {});
    try {
      const { status } = await ada.get('');
      assert.ok([403, 404].includes(status));
    } finally {
      configCache.setCacheEntry('config/features.json', { investigations: true });
    }
  });

  it('keeps the pages of a PDF and says when a file has none', async () => {
    const id = await newCase({
      'Anlage.pdf': await pdf([
        (page, { write }) => write('Seite eins der Anlage mit genug Text zum Lesen', 60, 700),
        (page, { write }) => write('Seite zwei der Anlage mit genug Text zum Lesen', 60, 700)
      ]),
      'Vermerk.txt': REPORT
    });
    const { body } = await ada.get(`/${id}/documents`).expect(200);
    const [first, second] = body.items;
    assert.deepEqual([first.id, first.title, first.pagesKnown], ['D01', 'Anlage', true]);
    assert.deepEqual(
      first.pages.map(({ page, text }) => [page, text.includes(page === 1 ? 'eins' : 'zwei')]),
      [
        [1, true],
        [2, true]
      ]
    );
    assert.deepEqual([second.pages.length, second.pagesKnown], [1, false]);
    assert.equal(second.text, undefined);
    // The number of a removed document is not given again.
    await ada.delete(`/${id}/documents/D02`).expect(204);
    const again = await ada
      .post(`/${id}/documents`)
      .attach('files', Buffer.from('Neu'), 'neu.txt')
      .attach('files', Buffer.from('MZ'), 'virus.exe');
    assert.equal(again.body.items[0].id, 'D03');
    assert.deepEqual(again.body.skipped, [
      { name: 'virus.exe', code: 'INVESTIGATION_FILE_UNSUPPORTED' }
    ]);
  });

  it('lists the documents without reading their texts when asked for the summary', async t => {
    const id = await newCase();
    const { body: whole } = await ada.get(`/${id}/documents`).expect(200);
    const read = t.mock.method(getInvestigationRepository(), 'readPages');
    const { body } = await ada.get(`/${id}/documents?fields=summary`).expect(200);
    assert.equal(read.mock.callCount(), 0);
    assert.deepEqual(
      body.items,
      whole.items.map(({ pages: _pages, ...facts }) => facts)
    );
    assert.equal(body.items[0].pageCount, 1);
    assert.equal(body.nextCursor, null);
    const { body: problem } = await ada.get(`/${id}/documents?fields=title`).expect(400);
    assert.equal(problem.code, 'VALIDATION_FAILED');
  });

  it('stores nothing of a case in clear text', async () => {
    const id = await finishedCase();
    const { body } = await ada.get(`/${id}/review`);
    body.review.conclusion.text = 'Kornblume bleibt offen';
    await ada.put(`/${id}/review`).send(body).expect(200);
    const files = await fs.readdir(storage.dir, { recursive: true, withFileTypes: true });
    let looked = 0;
    for (const file of files.filter(entry => entry.isFile())) {
      const content = await fs.readFile(path.join(file.parentPath, file.name), 'latin1');
      looked += 1;
      for (const secret of ['Kornblume', 'Musterstadt', 'AZ 17/25', 'Vermerk.txt']) {
        assert.ok(!content.includes(secret), `${secret} stands in ${file.name}`);
      }
    }
    assert.ok(looked > 3);
  });

  it('tells the model client to keep the text of a case to itself', async () => {
    await finishedCase();
    assert.ok(model.asked.length > 0);
    for (const { telemetry, options } of model.asked) {
      assert.equal(telemetry.confidential, true);
      assert.equal(telemetry.ownModelsOnly, true);
      assert.equal(telemetry.autoRun, false);
      assert.equal(telemetry.runId, undefined);
      assert.equal(telemetry.surface, 'investigation');
      assert.equal(options.user.id, 'ada');
    }
  });

  it('is only read by a model of the organisation, unless an admin allows others', async () => {
    const id = await newCase();
    const run = () => ada.post(`/${id}/_run`).send({ modelId: 'cloud' });
    const refused = await run().expect(403);
    assert.equal(refused.body.code, 'INVESTIGATION_CLOUD_MODEL_REFUSED');
    assert.equal(model.calls, 0);

    // Taken back while the run waits: the job does not send anything either.
    configure({ allowCloudModels: true });
    executor.isHeld = true;
    await run().expect(202);
    configure({});
    executor.start(executor.jobs[0]);
    await executor.jobs[0].ended;
    const { body } = await ada.get(`/${id}`);
    assert.deepEqual(
      [body.status, body.error.code],
      ['failed', 'INVESTIGATION_CLOUD_MODEL_REFUSED']
    );
    assert.equal(model.calls, 0);

    configure({ allowCloudModels: true });
    executor.isHeld = false;
    await run().expect(202);
    assert.equal((await executor.jobs.at(-1).ended).state, 'done');
  });

  it('asks a second model about conflicts when an admin named one, under the same rules', async () => {
    const run = async settings => {
      configure(settings);
      const id = await newCase();
      let made;
      model.pipeline = async args => {
        made = { asks: Boolean(args.recheck) };
        await args.recheck?.({
          step: 'verdict',
          messages: [{ role: 'user', content: 'Which?' }],
          schema: {
            type: 'object',
            properties: { groups: { type: 'array', items: { type: 'string' } } },
            required: ['groups'],
            additionalProperties: false
          },
          maxTokens: 10
        });
        const { buildWorkspace } = await import('../services/investigation/pipeline.js');
        return buildWorkspace(args);
      };
      await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
      const ended = await executor.jobs.at(-1).ended;
      return { ...made, ...ended };
    };
    assert.deepEqual(await run({}), { asks: false, state: 'done', code: 'DONE' });
    assert.deepEqual(await run({ conflictModelId: 'own' }), {
      asks: false,
      state: 'done',
      code: 'DONE'
    });
    const refused = await run({ conflictModelId: 'cloud' });
    assert.equal(refused.code, 'INVESTIGATION_CLOUD_MODEL_REFUSED');
    const allowed = await run({ conflictModelId: 'cloud', allowCloudModels: true });
    assert.deepEqual([allowed.asks, allowed.state], [true, 'done']);
    assert.ok(model.asked.some(asked => asked.model.id === 'cloud'));
  });

  it('goes on after a restart with the answers it has, and forgets them at the end', async () => {
    await finishedCase();
    const needed = model.calls;
    setUp();
    let reached;
    const isThree = new Promise(resolve => (reached = resolve));
    model.before = (call, signal) => {
      if (call < 3) return undefined;
      reached();
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason))
      );
    };
    const id = await newCase();
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    const [job] = executor.jobs;
    await isThree;
    job.abort.abort(Object.assign(new Error('down'), { code: 'SHUTDOWN' }));
    assert.deepEqual(await job.ended, { release: true });
    const kept = await answersOf(id);
    assert.ok(kept > 0);
    assert.equal((await ada.get(`/${id}`)).body.status, 'running');

    model.calls = 0;
    model.before = () => {};
    executor.start(job);
    assert.deepEqual(await job.ended, { state: 'done', code: 'DONE' });
    assert.equal(model.calls, needed - kept);
    assert.equal(await answersOf(id), 0);
  });

  it('asks again when the model does not answer for a moment', async () => {
    model.before = call => {
      if (call === 1) throw Object.assign(new Error('busy'), { retryable: true, code: 'NETWORK' });
    };
    await finishedCase();
  });

  it('leaves the case alone when another server has taken the run over', async () => {
    const id = await newCase();
    let isOurs = true;
    model.before = () => {
      isOurs = false;
      throw new Error('the model went away');
    };
    const check = async () => {
      if (!isOurs) throw new LeaseLostError({ runId: 'run', epoch: 1, highest: 2 });
    };
    executor.hold = Object.assign(Object.create(Hold.prototype), { check });
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    assert.deepEqual(await executor.jobs.at(-1).ended, { state: 'failed', code: 'LEASE_LOST' });
    assert.equal((await ada.get(`/${id}`)).body.status, 'running');
  });

  it('checks between two attempts to store the end that the run is still its own', async t => {
    const id = await newCase();
    let isOurs = true;
    let failures = 0;
    model.before = () => {
      t.mock.method(getInvestigationRepository(), 'update', async () => {
        failures += 1;
        isOurs = false;
        throw new Error('the disk is full');
      });
      throw new Error('the model went away');
    };
    const check = async () => {
      if (!isOurs) throw new LeaseLostError({ runId: 'run', epoch: 1, highest: 2 });
    };
    executor.hold = Object.assign(Object.create(Hold.prototype), { check });
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    assert.deepEqual(await executor.jobs.at(-1).ended, { state: 'failed', code: 'LEASE_LOST' });
    assert.equal(failures, 1);
  });

  it('stops, and leaves no answers behind', async () => {
    const id = await newCase();
    let reached;
    const isAsked = new Promise(resolve => (reached = resolve));
    model.before = (call, signal) => {
      if (call < 2) return undefined;
      reached();
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason))
      );
    };
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    await isAsked;
    const busy = [
      ada.post(`/${id}/_run`).send({ modelId: 'own' }),
      ada.patch(`/${id}`).send({ title: 'x' }),
      ada.delete(`/${id}/documents/D01`),
      ada.post(`/${id}/documents`).attach('files', Buffer.from('x'), 'a.txt')
    ];
    for (const answer of busy) assert.equal((await answer).body.code, 'INVESTIGATION_RUNNING');
    const { body } = await ada.post(`/${id}/_stop`).expect(200);
    assert.equal(body.status, 'cancelled');
    assert.deepEqual(await executor.jobs[0].ended, { state: 'cancelled', code: 'CANCELLED' });
    assert.equal(await answersOf(id), 0);
    assert.equal((await ada.get(`/${id}/result`)).body.code, 'INVESTIGATION_NOT_READY');
  });

  it('says so when its job ended without a word', async () => {
    const id = await newCase();
    executor.isHeld = true;
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    const { runId, recipe } = executor.jobs[0].spec;
    await investigationJobEnded({ runId, recipe }, { state: 'failed', code: 'INTERRUPTED' });
    const { body } = await ada.get(`/${id}`);
    assert.deepEqual([body.status, body.error], ['failed', { code: 'INTERRUPTED' }]);
  });

  it('records on the server who decided what, and refuses an outdated review', async () => {
    const id = await finishedCase();
    const { body: result } = await ada.get(`/${id}/result`).expect(200);
    const [first, second] = systemSentences(result);
    const { body: start } = await ada.get(`/${id}/review`).expect(200);
    assert.equal(start.revision, 0);
    const review = {
      ...start.review,
      sentences: { [first.id]: { state: 'kept' } },
      checkedAt: '1999-01-01T00:00:00.000Z'
    };
    const { body: saved } = await ada
      .put(`/${id}/review`)
      .send({ revision: 0, review })
      .expect(200);
    assert.equal(saved.revision, 1);
    assert.equal(saved.decisions[`sentence:${first.id}`].by.id, 'ada');
    // Not every sentence is checked, whatever the browser says.
    assert.equal(saved.review.checkedAt, null);

    const late = await ada.put(`/${id}/review`).send({ revision: 0, review }).expect(409);
    assert.equal(late.body.code, 'INVESTIGATION_REVIEW_CONFLICT');
    assert.equal(late.body.details.revision, 1);

    const { body: next } = await ada
      .put(`/${id}/review`)
      .send({
        revision: 1,
        review: { ...review, sentences: { [second.id]: { state: 'removed' } } }
      })
      .expect(200);
    assert.deepEqual(
      next.history.map(({ key, state }) => [key, state]),
      [
        [`sentence:${first.id}`, 'kept'],
        [`sentence:${second.id}`, 'removed'],
        [`sentence:${first.id}`, 'withdrawn']
      ]
    );
    await ada
      .put(`/${id}/review`)
      .send({ revision: 2, review: { sentences: { R1: { state: 'guilty' } } } })
      .expect(400);
  });

  it('keeps a decision over a new run only for the same sentence with the same source', async () => {
    const id = await finishedCase();
    const { body: before } = await ada.get(`/${id}/result`);
    const sentences = systemSentences(before);
    const burglary = sentences.find(({ text }) => text.includes('aufgebrochen'));
    const complaint = sentences.find(({ text }) => text.includes('Anzeige'));
    const review = {
      sentences: {
        [burglary.id]: { state: 'kept' },
        [complaint.id]: { state: 'edited', text: 'Eigene Worte' }
      },
      conclusion: { text: 'Mein Schluss' }
    };
    await ada.put(`/${id}/review`).send({ revision: 0, review }).expect(200);

    const other = REPORT.replace('Erika Muster', 'Max Muster').replace('Vermerk zum', 'Notiz zum');
    await ada.post(`/${id}/documents`).attach('files', Buffer.from('Leer'), 'A.txt').expect(201);
    assert.equal((await ada.get(`/${id}`)).body.isResultOutdated, true);
    await ada.delete(`/${id}/documents/D01`).expect(204);
    await ada.post(`/${id}/documents`).attach('files', Buffer.from(other), 'B.txt').expect(201);
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    await executor.jobs.at(-1).ended;
    const { body: carried } = await ada.get(`/${id}/review`);
    // The same words from another document were not checked by anybody.
    assert.deepEqual(carried.review.sentences, {});
    assert.deepEqual(
      carried.review.added.map(({ text }) => text),
      ['Eigene Worte']
    );
    assert.equal(carried.review.conclusion.text, 'Mein Schluss');

    // The same documents again: decisions stay.
    const { body: result } = await ada.get(`/${id}/result`);
    const same = systemSentences(result).find(({ text }) => text.includes('aufgebrochen'));
    await ada
      .put(`/${id}/review`)
      .send({
        revision: carried.revision,
        review: { ...carried.review, sentences: { [same.id]: { state: 'kept' } } }
      })
      .expect(200);
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    await executor.jobs.at(-1).ended;
    const { body: again } = await ada.get(`/${id}/review`);
    assert.deepEqual(Object.values(again.review.sentences), [{ state: 'kept' }]);
  });

  it('exports a draft that names its sources and what nobody checked', async () => {
    const id = await finishedCase({ 'Vermerk *intern*.txt': REPORT });
    const { body: result } = await ada.get(`/${id}/result`);
    const sentences = systemSentences(result);
    const burglary = sentences.find(({ text }) => text.includes('aufgebrochen'));
    const complaint = sentences.find(({ text }) => text.includes('Anzeige'));
    const untouched = await exported(id);
    assert.ok(untouched.header.includes('ENTWURF'));
    assert.ok(untouched.body.includes('Entwurf: Kornblume'));
    assert.ok(
      untouched.body.includes(
        `${sentences.length} von ${sentences.length} Sätzen sind noch nicht geprüft.`
      )
    );
    assert.ok(untouched.body.includes('Die Schlussfolgerung ist noch zu schreiben.'));
    assert.match(untouched.headers['content-disposition'], /Entwurf/);
    // The file has no pages, so none is named.
    assert.ok(untouched.body.includes('aufgebrochen. [D01, ohne Seitenangabe]'));
    assert.ok(untouched.body.includes('Vermerk *intern*'));

    const review = {
      sentences: {
        ...Object.fromEntries(sentences.map(sentence => [sentence.id, { state: 'kept' }])),
        [burglary.id]: { state: 'removed' },
        [complaint.id]: { state: 'edited', text: 'Es gibt eine <b>Anzeige</b>.' }
      },
      added: [{ id: 'a1', sectionId: 'course', afterId: null, text: '1. Eigener Satz' }],
      conclusion: { text: 'Mein Schluss.', decision: 'no' }
    };
    await ada.put(`/${id}/review`).send({ revision: 0, review }).expect(200);
    const { body } = await exported(id);
    assert.ok(body.includes(`Alle ${sentences.length} Sätze sind geprüft.`));
    assert.ok(!body.includes('aufgebrochen. [D01'));
    assert.ok(body.includes('Es gibt eine &lt;b&gt;Anzeige&lt;/b&gt;. [D01'));
    assert.ok(body.includes('1. Eigener Satz'));
    assert.ok(body.includes('von einer Person geschrieben; ada'));
    assert.ok(body.includes('Satz von einer Person geändert; ada'));
    assert.ok(body.includes('Mein Schluss.'));
    assert.ok(body.includes('Feststellung der Sachbearbeitung: Nein'));
    assert.ok(!body.includes('noch zu schreiben'));
  });

  describe('the draft', () => {
    const source = { docId: 'D01', page: 1, quote: 'Zwei\u0001 Uhren\u000Bgehen falsch' };
    const specOf = (conflict, title = 'Fall') =>
      reportSpec({
        caseInfo: { title, reference: 'A\u0002-1', language: 'de' },
        documents: [{ id: 'D01', title: 'Vermerk', pagesKnown: true }],
        result: {
          documents: [],
          report: {
            sections: [
              {
                id: 'course',
                title: 'Verlauf',
                sentences: [{ id: 'R1', text: 'Satz.', sources: [source], conflict: 'W01' }]
              }
            ]
          }
        },
        stored: { ...newReviewFile(), review: reviewSchema.parse({ conflicts: { W01: conflict } }) }
      });

    it('holds an explanation only while the conflict is explained', () => {
      const note = 'Uhr ging nach';
      assert.ok(specOf({ state: 'explained', note }).markdown.includes(note));
      for (const state of ['open', null]) {
        assert.ok(!specOf({ state, note }).markdown.includes(note), `state ${state}`);
      }
    });

    it('has no character that a Word file cannot hold', () => {
      const spec = specOf({ state: 'open' }, 'Fall\u0000 eins');
      assert.ok(spec.markdown.includes('Zwei Uhren gehen falsch'));
      assert.equal(spec.title, 'Entwurf: Fall eins');
      assert.doesNotMatch(JSON.stringify(spec), /\\u00[01]/);
    });
  });

  it('takes texts up to the shared limits, and an explanation without a decision', async () => {
    const { sentence, note, conclusion } = INVESTIGATION_REVIEW_LIMITS;
    const reviewWith = more => ({
      sentences: { R1: { state: 'edited', text: 'x'.repeat(sentence + more) } },
      conflicts: { W01: { state: null, note: 'x'.repeat(note + more) } },
      conclusion: { text: 'x'.repeat(conclusion + more) }
    });
    assert.ok(reviewSchema.safeParse(reviewWith(0)).success);
    assert.equal(reviewSchema.safeParse(reviewWith(1)).error.issues.length, 3);

    const id = await finishedCase();
    const kept = { conflicts: { W01: { state: null, note: 'Uhr' } } };
    const { body } = await ada.put(`/${id}/review`).send({ revision: 0, review: kept }).expect(200);
    assert.deepEqual(body.review.conflicts, kept.conflicts);
    assert.equal(body.history.at(-1).state, 'withdrawn');
  });

  it('puts the passages of a long text without pages at their place', async () => {
    const filler = 'Hier steht ein Absatz ohne Datum, der nur Platz braucht.\n'.repeat(250);
    const text = `${filler}${REPORT.split('\n')[1]}`;
    const id = await finishedCase({ 'Lang.txt': text });
    const { body: result } = await ada.get(`/${id}/result`);
    const { source } = result.statements.find(entry => entry.text.includes('aufgebrochen'));
    assert.equal(source.page, 1);
    const [[start, end]] = source.spans;
    assert.equal(text.slice(start, end), source.quote);
    assert.deepEqual([result.documents[0].pages, result.documents[0].pagesKnown], [1, false]);
  });

  it('does not let two requests take the last place', async () => {
    for (let i = 0; i < 99; i += 1) await service.create(user('ada'), { title: `${i}` });
    const made = await Promise.allSettled(
      [1, 2, 3].map(() => service.create(user('ada'), { title: 'last' }))
    );
    assert.deepEqual(made.map(({ status, reason }) => reason?.code || status).toSorted(), [
      'INVESTIGATION_LIMIT_REACHED',
      'INVESTIGATION_LIMIT_REACHED',
      'fulfilled'
    ]);
    assert.equal((await service.list(user('ada'))).length, 100);
  });

  it('does not run when its last document goes while the model is looked up', async () => {
    const id = await newCase();
    const { _modelFor } = service;
    service._modelFor = async (...args) => {
      await service.removeDocument(user('ada'), id, 'D01');
      return _modelFor.apply(service, args);
    };
    const { body } = await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(409);
    assert.equal(body.code, 'INVESTIGATION_NO_DOCUMENTS');
    assert.equal(executor.jobs.length, 0);
  });

  it('keeps the texts of new documents when an old file cannot be deleted', async t => {
    const id = await newCase();
    const { blobs } = getInvestigationRepository();
    t.mock.method(blobs, 'delete', async () => {
      throw new Error('storage');
    });
    await ada.post(`/${id}/documents`).attach('files', Buffer.from('Neu'), 'neu.txt').expect(201);
    t.mock.restoreAll();
    const { body } = await ada.get(`/${id}/documents`).expect(200);
    assert.deepEqual(
      body.items.map(({ pages }) => pages[0].text),
      [REPORT, 'Neu']
    );
  });

  it('writes the end of a run again when the storage did not take it', async t => {
    const id = await newCase();
    executor.isHeld = true;
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    const repository = getInvestigationRepository();
    const update = repository.update.bind(repository);
    let calls = 0;
    t.mock.method(repository, 'update', (...args) => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('storage')) : update(...args);
    });
    const { runId, recipe } = executor.jobs[0].spec;
    await investigationJobEnded(
      { runId, recipe },
      { state: 'failed', code: 'INTERRUPTED' },
      { waits: [1] }
    );
    assert.equal((await ada.get(`/${id}`)).body.status, 'failed');
  });

  it('leaves the answers of a newer run', async () => {
    const id = await newCase();
    executor.isHeld = true;
    await ada.post(`/${id}/_run`).send({ modelId: 'own' }).expect(202);
    const repository = getInvestigationRepository();
    const record = await repository.get(id);
    await (await repository.answers(record)).put({ q: 1 }, { a: 1 });
    await repository.removeAnswers(id, 'investigation-older');
    assert.equal(await answersOf(id), 1);
    await repository.removeAnswers(id, record.jobRunId);
    assert.equal(await answersOf(id), 0);
  });

  it('exports the result and the review of the same run', async t => {
    const id = await finishedCase();
    const repository = getInvestigationRepository();
    const listDocuments = repository.listDocuments.bind(repository);
    let reads = 0;
    t.mock.method(repository, 'listDocuments', async record => {
      reads += 1;
      if (reads === 1) {
        const review = { conclusion: { text: 'Spaeter geschrieben' } };
        await service.saveReview(user('ada'), id, {
          revision: 0,
          review: { ...(await service.review(user('ada'), id)).review, ...review }
        });
      }
      return listDocuments(record);
    });
    assert.ok((await exported(id)).body.includes('Spaeter geschrieben'));
    assert.equal(reads, 2);
  });

  it('stays when it was changed between the search for old cases and the deletion', async t => {
    const id = await newCase();
    const repository = getInvestigationRepository();
    const now = Date.now() + 181 * 86_400_000;
    const findExpired = repository.findExpired.bind(repository);
    t.mock.method(repository, 'findExpired', async isExpired => {
      const found = await findExpired(isExpired);
      t.mock.timers.enable({ apis: ['Date'], now });
      await service.change(user('ada'), id, { title: 'Neu' });
      t.mock.timers.reset();
      return found;
    });
    assert.equal((await sweepInvestigations({ now })).deleted, 0);
    await ada.get(`/${id}`).expect(200);
  });

  it('goes when its time is over', async () => {
    const id = await finishedCase();
    const DAY = 86_400_000;
    assert.equal((await sweepInvestigations({ now: Date.now() + 179 * DAY })).deleted, 0);
    assert.equal((await sweepInvestigations({ now: Date.now() + 181 * DAY })).deleted, 1);
    await ada.get(`/${id}`).expect(404);
    const { items } = await getInvestigationRepository().blobs.list('investigation-files', {
      prefix: id
    });
    assert.deepEqual(items, []);
  });

  describe('an export of a review platform', () => {
    const q = value => `þ${value}þ`;
    const dat = rows => rows.map(row => row.map(q).join('\u0014')).join('\r\n');
    async function zipOf(files) {
      const zip = new JSZip();
      for (const [name, content] of Object.entries(files)) zip.file(name, content);
      return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    }
    const send = async (id, data) =>
      ada.post(`/${id}/documents`).attach('files', data, 'export.zip');

    it('adds the documents its load file names', async () => {
      const id = await newCase({});
      const zip = await zipOf({
        'VOL1/load.dat': Buffer.from(
          dat([
            ['DOCID', 'TITLE', 'TEXTPATH'],
            ['A-1', 'Größe', '.\\TEXT\\A-1.txt'],
            ['A-2', '', 'missing.txt'],
            ['A-3', 'Leck', '..\\..\\..\\etc\\passwd']
          ]),
          'latin1'
        ),
        'VOL1/TEXT/A-1.txt': 'Erste Seite\fZweite Seite',
        'VOL1/TEXT/A-2.txt': 'Gefunden über die Nummer'
      });
      const { status, body } = await send(id, zip);
      assert.equal(status, 201, JSON.stringify(body));
      assert.deepEqual(
        body.items.map(({ title, fileName, pageCount, pagesKnown }) => [
          title,
          fileName,
          pageCount,
          pagesKnown
        ]),
        [
          ['Größe', 'A-1', 2, true],
          ['A-2', 'A-2', 1, false]
        ]
      );
      assert.deepEqual(body.skipped, [{ name: 'A-3', code: 'INVESTIGATION_NO_TEXT' }]);
    });

    it('reads a CSV with quotes and semicolons', async () => {
      const id = await newCase({});
      const zip = await zipOf({
        'export.csv': 'Document ID;Subject;Text Path\n1;"Rechnung; ""neu""";text/1.txt\n',
        'text/1.txt': 'Betrag 10 Euro'
      });
      const { body } = await send(id, zip);
      assert.equal(body.items[0].title, 'Rechnung; "neu"');
    });

    it('refuses a ZIP with a path that leads out of it', async () => {
      const id = await newCase({});
      const zip = await zipOf({
        'load.csv': 'docid,textpath\n1,../evil.txt\n',
        '../evil.txt': 'x'
      });
      const { status, body } = await send(id, zip);
      assert.deepEqual([status, body.code], [400, 'INVESTIGATION_LOAD_FILE_INVALID']);
    });

    it('refuses a ZIP that is larger than it says, or holds no load file', async () => {
      const id = await newCase({});
      const zip = await zipOf({ 'load.csv': 'docid\n1\n', '1.txt': 'a'.repeat(100_000) });
      // The directory claims a smaller size for the text.
      const at = zip.lastIndexOf(Buffer.from('504b0102', 'hex'));
      zip.writeUInt32LE(10, at + 24);
      assert.equal((await send(id, zip)).body.code, 'INVESTIGATION_LOAD_FILE_INVALID');
      const empty = await zipOf({ 'a.txt': 'x' });
      assert.equal((await send(id, empty)).body.code, 'INVESTIGATION_LOAD_FILE_INVALID');
    });
  });
});
