// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The first three steps of the new workflow engine (#3774, slice F PR 61):
 * Start, Find documents and Write result.
 *
 * - The step contract (`tests/steps/contract.js`) holds for the three kinds.
 * - Find documents searches with the rights of the person the run acts for:
 *   a document that person may not see never comes back. It pages through a
 *   result set larger than one page, keeps the first-seen order without
 *   duplicates, stops at its limit and at its round bound, and says so in
 *   `coverage`. Each refine round is an activity of the step and an entry of
 *   its evidence.
 * - Start reads each input in its declared type.
 * - A workflow with several named results hands all of them to its caller.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stepContract } from './steps/contract.js';
import { runStartStep } from '../services/workflow/v2/steps/StartStep.js';
import { runWriteResultStep } from '../services/workflow/v2/steps/WriteResultStep.js';
import {
  createFindDocumentsStep,
  createTextLoader,
  DEFAULT_PER_QUERY_LIMIT,
  isUnloaded,
  modelJudge,
  PAGE_SIZE
} from '../services/workflow/v2/steps/FindDocumentsStep.js';
import { stepSchemaV2 } from '../validators/workflowStepSchemaV2.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import { answerOfResults } from '../services/workflow/v2/engine.js';
import { workflowAnswerParts } from '../services/workflow/answerParts.js';

const ADA = { id: 'ada', groups: ['users'] };
const BOB = { id: 'bob', groups: ['users'] };

/**
 * A recorded index: 250 documents about rivers, every one readable by Ada; the
 * last one hidden from Bob. Plus a few about lakes. Each search answers with
 * the rights of `user`, in pages of at most `size`, as iFinder does.
 */
function recordedIndex() {
  const documents = [];
  for (let i = 1; i <= 250; i += 1) {
    documents.push({
      id: `river-${String(i).padStart(3, '0')}`,
      title: `River ${i}`,
      terms: ['rivers'],
      readers: i === 250 ? ['ada'] : ['ada', 'bob'],
      teasers: [`About river ${i}`]
    });
  }
  for (let i = 1; i <= 5; i += 1) {
    documents.push({
      id: `lake-${i}`,
      title: `Lake ${i}`,
      terms: ['lakes', i <= 2 ? 'rivers-and-lakes' : 'lakes-only'],
      readers: ['ada', 'bob'],
      teasers: []
    });
  }
  // Two queries that hit the same documents, in another order.
  documents.find(doc => doc.id === 'river-002').terms.push('rivers-and-lakes');
  const calls = [];
  const search = async ({ query, user, from, size, filters, profile }) => {
    calls.push({ query, user: user.id, from, size, filters, profile });
    const hits = documents.filter(
      doc => doc.terms.includes(query) && doc.readers.includes(user.id)
    );
    const page = hits.slice(from, from + size).map(doc => ({
      id: doc.id,
      title: doc.title,
      teasers: doc.teasers,
      deepLink: `https://ifinder.example/${doc.id}`
    }));
    return { results: page, totalFound: hits.length };
  };
  const content = async ({ documentId, user }) => `Text of ${documentId} for ${user.id}`;
  return { search, content, calls };
}

function findDocuments({ judge } = {}) {
  const index = recordedIndex();
  const run = createFindDocumentsStep({
    sources: { ifinder: { search: index.search, content: index.content } },
    ...(judge ? { judge } : {})
  });
  return { index, run };
}

const FIND = Object.freeze({
  id: 'find',
  kind: 'find-documents',
  source: 'ifinder',
  queries: [{ ref: 'input.topic' }]
});

// --- the contract -----------------------------------------------------------

stepContract('start', {
  run: runStartStep,
  step: {
    id: 'start',
    kind: 'start',
    inputs: {
      topic: { type: 'text', required: true },
      count: { type: 'number', default: 3 }
    }
  },
  scope: {},
  params: { startData: { topic: 'Rivers', extra: 'never seen' } },
  outputFields: ['topic', 'count'],
  inputChange: {
    params: { startData: { topic: 'Lakes', count: '7' } },
    check: output => assert.deepEqual(output, { topic: 'Lakes', count: 7 })
  },
  option: {
    step: {
      id: 'start',
      kind: 'start',
      inputs: { topic: { type: 'text', default: 'Seas' } }
    },
    check: output => assert.deepEqual(output, { topic: 'Rivers' })
  },
  cancelParams: null
});

{
  const { run } = findDocuments();
  stepContract('find-documents', {
    run,
    step: FIND,
    scope: { input: { topic: 'lakes' } },
    params: { user: ADA },
    outputFields: ['documents', 'coverage'],
    inputChange: {
      scope: { input: { topic: 'rivers-and-lakes' } },
      check: output =>
        assert.deepEqual(
          output.documents.map(doc => doc.id),
          ['river-002', 'lake-1', 'lake-2']
        )
    },
    option: {
      step: { ...FIND, limit: 2 },
      check: output => {
        assert.equal(output.documents.length, 2);
        assert.equal(output.coverage.truncated, true);
      }
    }
  });
}

stepContract('write-result', {
  run: runWriteResultStep,
  step: {
    id: 'report',
    kind: 'write-result',
    name: 'brief.md',
    template: '# {{topic}}',
    variables: { topic: 'input.topic' }
  },
  scope: { input: { topic: 'Rivers' } },
  outputFields: ['artifact'],
  inputChange: {
    scope: { input: { topic: 'Lakes' } },
    check: output => assert.equal(output.artifact.text, '# Lakes')
  },
  option: {
    step: {
      id: 'report',
      kind: 'write-result',
      name: 'brief.json',
      template: '{"topic": "{{topic}}"}',
      variables: { topic: 'input.topic' },
      format: 'json'
    },
    check: output => assert.equal(output.artifact.format, 'json')
  },
  cancelParams: null
});

// --- Find documents ---------------------------------------------------------

describe('Find documents', () => {
  it('runs as a step of the engine', () => {
    assert.equal(typeof executorFor('find-documents'), 'function');
  });

  it('never returns a document the person may not see', async () => {
    const { run, index } = findDocuments();
    const step = { ...FIND, perQueryLimit: 'none' };
    const forBob = await run({ step, scope: { input: { topic: 'rivers' } }, user: BOB });
    assert.ok(!forBob.output.documents.some(doc => doc.id === 'river-250'));
    assert.equal(forBob.output.documents.length, 249);
    const forAda = await run({ step, scope: { input: { topic: 'rivers' } }, user: ADA });
    assert.ok(forAda.output.documents.some(doc => doc.id === 'river-250'));
    // Every search went out as the person the run acts for.
    assert.ok(index.calls.every(call => call.user === 'bob' || call.user === 'ada'));
    assert.ok(index.calls.filter(call => call.user === 'bob').length >= 3);
  });

  it('refuses to search without a signed-in person, and an unknown source', async () => {
    const { run } = findDocuments();
    const scope = { input: { topic: 'rivers' } };
    for (const user of [null, { id: 'anonymous' }, { id: 'system' }]) {
      await assert.rejects(run({ step: FIND, scope, user }), {
        code: 'STEP_NEEDS_SIGNED_IN_USER'
      });
    }
    await assert.rejects(run({ step: { ...FIND, source: 'elsewhere' }, scope, user: ADA }), {
      code: 'STEP_SOURCE_NOT_AVAILABLE'
    });
  });

  it('goes through every document of a picked search, inside its filters, compiled for the person', async () => {
    const index = recordedIndex();
    const scopes = [];
    const run = createFindDocumentsStep({
      sources: {
        ifinder: {
          search: index.search,
          content: index.content,
          searchScope: async ({ filters, sort, searchProfile, user }) => {
            scopes.push({ filters, sort, searchProfile, user: user.id });
            return { searchProfile: 'archive', filter: ['(type:"pdf")'], sort: ['date:desc'] };
          }
        }
      }
    });
    const step = {
      id: 'find',
      kind: 'find-documents',
      source: 'ifinder',
      search: { ref: 'input.scope' },
      limit: 10000,
      perQueryLimit: 'none'
    };
    const picked = {
      query: 'rivers',
      searchProfile: 'archive',
      filters: [{ facet: 'type', values: ['pdf'] }],
      sort: '-date'
    };
    const result = await run({ step, scope: { input: { scope: picked } }, user: ADA });
    // All 250 rivers, over three pages: the search is a scope, not a sample.
    assert.equal(result.output.documents.length, 250);
    assert.deepEqual(scopes, [
      { filters: picked.filters, sort: '-date', searchProfile: 'archive', user: 'ada' }
    ]);
    assert.ok(index.calls.length >= 3);
    assert.ok(
      index.calls.every(
        call =>
          call.query === 'rivers' &&
          call.profile === 'archive' &&
          call.filters.includes('(type:"pdf")')
      )
    );
  });

  it('checks a picked profile for the person also without filters, and lifts the per-query cap', async () => {
    const index = recordedIndex();
    const scopes = [];
    const run = createFindDocumentsStep({
      sources: {
        ifinder: {
          search: index.search,
          content: index.content,
          searchScope: async ({ filters, searchProfile, user }) => {
            scopes.push({ filters, searchProfile, user: user.id });
            if (searchProfile === 'closed') {
              throw Object.assign(new Error('not allowed'), {
                code: 'INTEGRATION_SCOPE_NOT_ALLOWED'
              });
            }
            return { searchProfile };
          }
        }
      }
    });
    const step = {
      id: 'find',
      kind: 'find-documents',
      source: 'ifinder',
      search: { ref: 'input.scope' },
      limit: 10000
    };
    await assert.rejects(
      run({
        step,
        scope: { input: { scope: { query: 'rivers', searchProfile: 'closed', filters: [] } } },
        user: ADA
      })
    );
    assert.deepEqual(scopes, [{ filters: [], searchProfile: 'closed', user: 'ada' }]);
    assert.equal(index.calls.length, 0, 'nothing is searched in a profile the person may not use');

    // No per-query cap on the picked search: all 250, not the default 100.
    const result = await run({
      step,
      scope: { input: { scope: { query: 'rivers', searchProfile: 'archive', filters: [] } } },
      user: ADA
    });
    assert.equal(result.output.documents.length, 250);
  });

  it('runs every document of a search without words, and refuses a step with neither', async () => {
    const { run, index } = findDocuments();
    const step = {
      id: 'find',
      kind: 'find-documents',
      source: 'ifinder',
      search: { ref: 'input.scope' }
    };
    await run({ step, scope: { input: { scope: { query: '' } } }, user: ADA });
    assert.equal(index.calls[0].query, '*');
    await assert.rejects(run({ step, scope: { input: { scope: null } }, user: ADA }), {
      code: 'STEP_INPUT_MISSING'
    });
    await assert.rejects(
      run({
        step: { id: 'find', kind: 'find-documents', source: 'ifinder' },
        scope: {},
        user: ADA
      }),
      { code: 'STEP_INPUT_MISSING' }
    );
  });

  it('pages through a result set larger than one page, in first-seen order', async () => {
    const { run, index } = findDocuments();
    const step = { ...FIND, queries: ['rivers', 'rivers-and-lakes'], perQueryLimit: 'none' };
    const { output } = await run({ step, scope: {}, user: ADA });
    const ids = output.documents.map(doc => doc.id);
    assert.equal(ids.length, 252, '250 rivers and two lakes, each once');
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids.slice(0, 3), ['river-001', 'river-002', 'river-003']);
    assert.deepEqual(ids.slice(-2), ['lake-1', 'lake-2']);
    assert.equal(output.documents[1].query, 'rivers', 'found first by the first query');
    const pages = index.calls.filter(call => call.query === 'rivers');
    assert.deepEqual(
      pages.map(call => [call.from, call.size]),
      [
        [0, PAGE_SIZE],
        [100, PAGE_SIZE],
        [200, PAGE_SIZE]
      ]
    );
    assert.deepEqual(output.coverage.perQuery, [
      { hits: 250, total: 250, added: 250 },
      { hits: 3, total: 3, added: 2 }
    ]);
    assert.equal(output.coverage.truncated, false);
  });

  it('takes at most perQueryLimit hits of a query (default 100) and stops at limit', async () => {
    const { run } = findDocuments();
    const scope = { input: { topic: 'rivers' } };
    const plain = await run({ step: FIND, scope, user: ADA });
    assert.equal(plain.output.documents.length, DEFAULT_PER_QUERY_LIMIT);
    const fewer = await run({ step: { ...FIND, perQueryLimit: 30 }, scope, user: ADA });
    assert.equal(fewer.output.documents.length, 30);
    const capped = await run({
      step: { ...FIND, perQueryLimit: 'none', limit: 120 },
      scope,
      user: ADA
    });
    assert.equal(capped.output.documents.length, 120);
    assert.equal(capped.output.coverage.truncated, true);
  });

  it('reads each document with content: full, as the person', async () => {
    const { run } = findDocuments();
    const { output } = await run({
      step: { ...FIND, content: 'full' },
      scope: { input: { topic: 'lakes' } },
      user: BOB
    });
    assert.equal(output.documents[0].text, 'Text of lake-1 for bob');
    assert.equal(output.documents[0].snippet, undefined);
  });

  it('asks the source for as much of each text as maxChars says', async () => {
    const asked = [];
    const run = createFindDocumentsStep({
      recordCall: () => () => {},
      sources: {
        ifinder: {
          search: async () => ({ results: [{ id: 'd', title: 'D' }], totalFound: 1 }),
          content: async ({ maxChars }) => {
            asked.push(maxChars);
            return { text: 'x'.repeat(10), length: 500_000 };
          }
        }
      }
    });
    const scope = { input: { topic: 'lakes' } };
    await run({ step: { ...FIND, content: 'full' }, scope, user: ADA });
    const { output } = await run({
      step: { ...FIND, content: 'full', maxChars: 400_000 },
      scope,
      user: ADA
    });
    assert.deepEqual(asked, [50_000, 400_000]);
    assert.equal(output.documents[0].length, 500_000);
  });

  it('with content: on-demand says how to load each text, and the loader does it', async () => {
    const asked = [];
    const sources = {
      ifinder: {
        search: async () => ({ results: [{ id: 'd', title: 'D' }], totalFound: 1 }),
        content: async ({ documentId, user, profile, maxChars }) => {
          asked.push({ documentId, user: user.id, profile, maxChars });
          return { text: 'words', length: 900 };
        }
      }
    };
    const run = createFindDocumentsStep({ recordCall: () => () => {}, sources });
    const { output } = await run({
      step: { ...FIND, content: 'on-demand', profile: 'cases' },
      scope: { input: { topic: 'lakes' } },
      user: ADA
    });
    const [document] = output.documents;
    assert.deepEqual(asked, [], 'the step itself loads nothing');
    assert.equal(document.text, undefined);
    assert.deepEqual(document.load, { source: 'ifinder', profile: 'cases', maxChars: 400_000 });
    assert.equal(isUnloaded(document), true);
    const loaded = await createTextLoader(sources)(document, { user: BOB, executionId: 'wf-1' });
    assert.deepEqual(asked, [
      { documentId: 'd', user: BOB.id, profile: 'cases', maxChars: 400_000 }
    ]);
    assert.deepEqual(loaded, { id: 'd', title: 'D', query: 'lakes', text: 'words', length: 900 });
    assert.equal(isUnloaded(loaded), false);
    await assert.rejects(
      createTextLoader(sources)({ ...document, load: { source: 'constructor' } }, { user: ADA }),
      { code: 'STEP_SOURCE_NOT_AVAILABLE' }
    );
  });

  it('takes maxChars only with the whole text, and only as much text as a run may keep', () => {
    const problems = step =>
      (stepSchemaV2.safeParse({ ...FIND, ...step }).error?.issues || []).map(({ path }) =>
        path.join('.')
      );
    assert.deepEqual(problems({ content: 'full', maxChars: 400_000, limit: 62 }), []);
    assert.deepEqual(problems({ content: 'full', maxChars: 400_000, limit: 63 }), ['maxChars']);
    assert.deepEqual(problems({ content: 'full', maxChars: 50_000 }), []);
    assert.deepEqual(problems({ content: 'full', maxChars: 50_001 }), ['maxChars']);
    assert.deepEqual(problems({ content: 'full', maxChars: 400_001, limit: 1 }), ['maxChars']);
    assert.deepEqual(problems({ maxChars: 1000 }), ['maxChars']);
    // On demand the texts are not kept: any number of documents.
    assert.deepEqual(problems({ content: 'on-demand', maxChars: 400_000, limit: 10_000 }), []);
    // Without maxChars a file keeps working, whatever its limit.
    assert.deepEqual(problems({ content: 'full', limit: 10_000 }), []);
  });

  it('refines in bounded rounds: each is an activity and an evidence entry', async () => {
    const asked = [];
    const judge = async ({ round, queries, user }) => {
      asked.push({ round, queries: [...queries], user: user.id });
      return round === 1 ? ['lakes', 'rivers'] : [`lakes-${round}`, 'lakes-only'];
    };
    const { run } = findDocuments({ judge });
    const notes = [];
    const step = {
      ...FIND,
      queries: ['rivers-and-lakes'],
      refine: { maxRounds: 2, judge: 'Is this enough about lakes?' }
    };
    const { output, evidence } = await run({
      step,
      scope: {},
      user: ADA,
      activity: note => notes.push(note)
    });
    assert.equal(asked.length, 2, 'the round bound holds');
    assert.deepEqual(asked[0], { round: 1, queries: ['rivers-and-lakes'], user: 'ada' });
    assert.deepEqual(evidence.rounds, [
      { round: 1, queries: 2, added: 102, enough: false },
      { round: 2, queries: 2, added: 0, enough: false }
    ]);
    assert.equal(output.coverage.rounds, 2);
    assert.deepEqual(
      notes.map(note => note.message),
      [
        '1 searches, 3 documents',
        'Round 1: 2 more searches, 105 documents',
        'Round 2: 2 more searches, 105 documents'
      ]
    );
    // The notes name counts, never what was searched for.
    assert.ok(notes.every(note => !/lakes|rivers/.test(note.message)));
  });

  it('ends the rounds when the judge finds the documents enough', async () => {
    const { run } = findDocuments({ judge: async () => [] });
    const notes = [];
    const { evidence } = await run({
      step: { ...FIND, refine: { maxRounds: 5, judge: 'Enough?' } },
      scope: { input: { topic: 'lakes' } },
      user: ADA,
      language: 'de',
      activity: note => notes.push(note)
    });
    assert.deepEqual(evidence.rounds, [{ round: 1, queries: 0, added: 0, enough: true }]);
    assert.equal(notes.at(-1).message, 'Runde 1: die gefundenen Dokumente reichen aus');
  });
});

describe('the judge of a refine round', () => {
  it('runs on the run service for the person, under the run', async () => {
    const calls = [];
    const service = {
      runSegment: async (runId, spec) => {
        calls.push({ runId, spec });
        return { status: 'ok', text: '{"queries": ["lakes"]}' };
      }
    };
    const queries = await modelJudge({
      prompt: 'Enough?',
      round: 1,
      queries: ['rivers'],
      documents: [{ title: 'River 1' }],
      model: 'any-model',
      user: ADA,
      executionId: 'wf-1',
      stepId: 'find',
      language: 'en',
      service
    });
    assert.deepEqual(queries, ['lakes']);
    // The run service applies the person's usage limit and files the call under the run
    assert.equal(calls[0].runId, 'wf-1');
    assert.equal(calls[0].spec.principal, ADA);
    assert.equal(calls[0].spec.segment, 'step:find:judge:1');
  });
});

// --- Start ------------------------------------------------------------------

describe('Start', () => {
  it('keeps a picked iFinder search as a search, with only what Find documents reads', async () => {
    const step = {
      id: 'start',
      kind: 'start',
      inputs: { scope: { type: 'search', required: true } }
    };
    const picked = {
      query: ' statements ',
      searchProfile: 'archive',
      filters: [{ facet: 'type', values: ['pdf'] }],
      sort: '-date',
      name: 'Statements 2026',
      extra: 'dropped'
    };
    const { output } = await runStartStep({ step, startData: { scope: picked } });
    assert.deepEqual(output.scope, {
      query: 'statements',
      searchProfile: 'archive',
      filters: picked.filters,
      sort: '-date',
      name: 'Statements 2026'
    });
    assert.deepEqual((await runStartStep({ step, startData: { scope: 'rivers' } })).output.scope, {
      query: 'rivers'
    });
    await assert.rejects(runStartStep({ step, startData: { scope: [1] } }), {
      code: 'STEP_INPUT_INVALID'
    });
    await assert.rejects(runStartStep({ step, startData: {} }), { code: 'STEP_INPUT_MISSING' });
  });

  it('needs a search that Find documents runs in, even when it is not marked required', async () => {
    const start = { id: 'start', kind: 'start', inputs: { scope: { type: 'search' } } };
    const definition = {
      schemaVersion: 2,
      steps: [
        start,
        { id: 'find', kind: 'find-documents', source: 'ifinder', search: { ref: 'input.scope' } }
      ]
    };
    await assert.rejects(runStartStep({ step: start, startData: {}, definition }), {
      code: 'STEP_INPUT_MISSING'
    });
    // Read by no step: it stays optional.
    const alone = { schemaVersion: 2, steps: [start] };
    const { output } = await runStartStep({ step: start, startData: {}, definition: alone });
    assert.equal(output.scope, null);
  });

  const step = {
    id: 'start',
    kind: 'start',
    inputs: {
      count: { type: 'number' },
      urgent: { type: 'boolean' },
      size: { type: 'select', options: [1, 2, 3] },
      topics: { type: 'lines' },
      files: { type: 'files', maxFiles: 2 }
    }
  };

  it('reads each input in its declared type', async () => {
    const { output } = await runStartStep({
      step,
      startData: {
        count: '4',
        urgent: 'true',
        size: '2',
        topics: ' rivers \n\n lakes ',
        files: { id: 'f1' }
      }
    });
    assert.deepEqual(output, {
      count: 4,
      urgent: true,
      size: 2,
      topics: ['rivers', 'lakes'],
      files: [{ id: 'f1' }]
    });
  });

  it('takes structured data: an object, a list, or a text of JSON', async () => {
    const data = { id: 'start', kind: 'start', inputs: { event: { type: 'data' } } };
    const eventOf = async event =>
      (await runStartStep({ step: data, startData: { event } })).output;
    const event = { action: 'opened', labels: ['a'] };
    assert.deepEqual(await eventOf(event), { event });
    assert.deepEqual(await eventOf(JSON.stringify(event)), { event });
    assert.deepEqual(await eventOf([1, 2]), { event: [1, 2] });
    for (const wrong of ['not json', '"text"', 7]) {
      await assert.rejects(eventOf(wrong), { code: 'STEP_INPUT_INVALID' });
    }
  });

  it('fails on a value of the wrong type', async () => {
    for (const startData of [
      { count: 'many' },
      { urgent: 'yes' },
      { size: 9 },
      { files: [1, 2, 3] }
    ]) {
      await assert.rejects(runStartStep({ step, startData }), { code: 'STEP_INPUT_INVALID' });
    }
  });

  it('gives empty lists for empty list inputs and null for the rest', async () => {
    const { output } = await runStartStep({ step, startData: {} });
    assert.deepEqual(output, { count: null, urgent: null, size: null, topics: [], files: [] });
  });
});

// --- results ----------------------------------------------------------------

describe('the results a caller gets', () => {
  const artifact = { name: 'brief.md', text: '# Rivers', bytes: 8 };

  it('one result is the answer as it is; an artifact as its text', () => {
    assert.equal(answerOfResults({ report: artifact }), '# Rivers');
    assert.deepEqual(answerOfResults({ count: { n: 3 } }), { n: 3 });
    assert.equal(answerOfResults({}), null);
  });

  it('several named results reach API, MCP and A2A callers by name', () => {
    const results = { report: artifact, count: 3 };
    const parts = workflowAnswerParts({
      status: 'completed',
      executionId: 'wf-exec-1',
      output: { output: answerOfResults(results), results }
    });
    assert.equal(parts.ok, true);
    assert.deepEqual(parts.json, { output: results });
    assert.deepEqual(JSON.parse(parts.text), results);
  });
});
