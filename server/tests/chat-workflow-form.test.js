// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A workflow started with its filled-in form in a chat (`workflowStart`), and
 * the questions a person asks about the run afterwards (`chat_workflows_*`):
 *
 * - the run starts with the answers as given, and the message beside them
 *   fills nothing and names no other workflow;
 * - who may start what is decided as for an `@mention`, and a refused form
 *   never goes on to the model as text;
 * - a regenerated form starts again with the answers of its run;
 * - the tools tell the steps, why one was skipped, the queries and the
 *   documents, and only to the person the run belongs to.
 *
 * Run: node --test server/tests/chat-workflow-form.test.js
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../configCache.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { chatContextInventory, runChatContextTool } from '../services/chat/chatContextTools.js';
import { explainRun, explainStep } from '../services/workflow/runExplanation.js';
import { listedRuns } from '../tools/chatWorkflows.js';
import { formStartData } from '../services/workflow/v2/chatInputs.js';
import registerSessionRoutes from '../routes/chat/sessionRoutes.js';
import errorHandler from '../middleware/errorHandler.js';
import runLog, { newRunId } from '../services/loop/RunLog.js';
import { recordStepCall } from '../services/run/stepCall.js';

const APP_ID = 'chat';
const WORKFLOW = {
  id: 'trip-report',
  name: { en: 'Trip report', de: 'Reisebericht' },
  enabled: true,
  chatIntegration: { enabled: true },
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        city: { type: 'text', label: { en: 'City' }, required: true },
        note: { type: 'text', label: { en: 'Note' } },
        long: { type: 'boolean', label: { en: 'Long version' } }
      }
    },
    {
      id: 'which',
      kind: 'branch',
      title: { en: 'Long or short?' },
      when: { equals: [{ ref: 'input.long' }, true] },
      ifTrue: ['long-report'],
      ifFalse: ['short-report']
    },
    {
      id: 'long-report',
      kind: 'write-result',
      title: { en: 'Long report' },
      name: 'long.md',
      template: 'A long report about {{city}}',
      variables: { city: 'input.city' }
    },
    {
      id: 'short-report',
      kind: 'write-result',
      title: { en: 'Short report' },
      name: 'short.md',
      template: 'A short report about {{city}}. Note: {{note}}',
      variables: { city: 'input.city', note: 'input.note' }
    }
  ],
  results: { report: 'steps.short-report.output.artifact.text' }
};

const ADA = {
  id: 'user-ada',
  name: 'Ada',
  permissions: { workflows: new Set([WORKFLOW.id]) }
};
const BOB = { id: 'user-bob', name: 'Bob', permissions: {} };
const TEXT = '**Trip report**\n\nCity: Rome\nNote: write to @someone';

let baseDir;
let chatPost;
let chatSeq = 0;
const nextChat = () => `chat-form-${(chatSeq += 1)}`;

/** POST a message through the real handlers, without the authentication in front. */
async function post(chatId, message, { user = ADA, ...body } = {}) {
  const req = {
    params: { appId: APP_ID, chatId },
    body: { messages: [{ role: 'user', content: TEXT, ...message }], ...body },
    headers: {},
    query: {},
    user
  };
  const res = { statusCode: 200, body: null, headersSent: false };
  res.status = code => Object.assign(res, { statusCode: code });
  res.json = value => Object.assign(res, { body: value });
  res.setHeader = () => res;
  res.end = () => res;
  for (const handler of chatPost.slice(1)) {
    let advanced = false;
    try {
      await handler(req, res, () => (advanced = true));
    } catch (error) {
      errorHandler(error, req, res, () => {});
    }
    if (!advanced) break;
  }
  return res;
}

async function waitFor(probe, what) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** The stored messages of a chat whose turn is over. */
const answered = (chatId, previousRunId = null) =>
  waitFor(async () => {
    const chat = await getChatRepository().getChat(chatId);
    if (!chat || chat.activeRunId !== null) return null;
    const { messages } = await getChatRepository().getMessages(chatId);
    return messages.length === 2 && messages[1].runId !== previousRunId ? messages : null;
  }, `the answer in ${chatId}`);

const start = (inputs, workflowId = WORKFLOW.id) => ({ workflowStart: { workflowId, inputs } });

const ask = (toolId, chatId, args = {}, user = ADA) =>
  runChatContextTool(toolId, { ...args, chatId, user, language: 'en' });

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-form-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  configCache.setCacheEntry('config/features.json', { chatPersistence: true, workflows: true });
  configCache.setCacheEntry('config/platform.json', { chats: { enabled: true } });
  configCache.setCacheEntry('config/workflows.json', [
    WORKFLOW,
    { ...WORKFLOW, id: 'not-listed', name: { en: 'Not listed' } }
  ]);
  configCache.setCacheEntry('config/apps.json', [{ id: APP_ID, workflows: [WORKFLOW.id] }]);
  const app = { get() {}, put() {}, patch() {}, delete() {}, use() {} };
  app.post = (route, ...handlers) => {
    if (route.endsWith('/api/apps/:appId/chat/:chatId')) chatPost = handlers;
  };
  registerSessionRoutes(app, { getLocalizedError: async code => code, DEFAULT_TIMEOUT: 5000 });
});

after(async () => {
  configCache.setCacheEntry('config/workflows.json', []);
  configCache.setCacheEntry('config/apps.json', []);
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('a form in a chat message', () => {
  it('starts the workflow with its answers, and the text beside it fills nothing', async () => {
    const chatId = nextChat();
    const res = await post(chatId, start({ city: 'Rome', long: false }));
    assert.deepEqual(res.body, { status: 'streaming', chatId });
    const [question, answer] = await answered(chatId);
    assert.equal(question.content, TEXT);
    assert.deepEqual(question.metadata, { workflowStart: { workflowId: WORKFLOW.id } });
    // The note was left empty: the message text is not taken for it.
    assert.match(answer.content, /A short report about Rome\. Note:\s*$/);
    assert.equal((await getChatRepository().getChat(chatId)).title, 'Trip report');
  });

  it('starts again with the same answers when the answer is regenerated', async () => {
    const chatId = nextChat();
    await post(chatId, { messageId: 'm1', ...start({ city: 'Oslo', note: 'by train' }) });
    const [question, first] = await answered(chatId);
    const res = await post(chatId, { messageId: 'm2' }, { replaceFromMessageId: question.id });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const [again, second] = await answered(chatId, first.runId);
    assert.match(second.content, /A short report about Oslo\. Note: by train/);
    assert.deepEqual(again.metadata, { workflowStart: { workflowId: WORKFLOW.id } });
  });

  it('refuses a workflow the app does not list or the person may not run', async () => {
    const notListed = await post(nextChat(), start({ city: 'Rome' }, 'not-listed'), {
      user: { ...ADA, permissions: { workflows: new Set(['not-listed']) } }
    });
    assert.equal(notListed.statusCode, 400);
    assert.match(notListed.body.detail, /not available in this app/);
    // The same words for one that exists and one that does not.
    for (const id of [WORKFLOW.id, 'no-such-workflow']) {
      const res = await post(nextChat(), start({ city: 'Rome' }, id), { user: BOB });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.detail, 'This workflow is not available to you.');
    }
  });

  it('refuses a form without a workflow or with inputs that are no object', async () => {
    for (const workflowStart of [{}, 'x', { workflowId: WORKFLOW.id, inputs: ['a'] }]) {
      const res = await post(nextChat(), { workflowStart });
      assert.equal(res.statusCode, 400, JSON.stringify(workflowStart));
    }
  });

  it('takes only what the Start step declares', () => {
    assert.deepEqual(
      formStartData(WORKFLOW, { city: 'Rome', note: ' ', long: false, _chatId: 'x', user: 'y' }),
      { city: 'Rome', long: false }
    );
  });
});

describe('questions about a run of the chat', () => {
  it('lists the steps with the inputs, and says why one was skipped', async () => {
    const chatId = nextChat();
    await post(chatId, start({ city: 'Rome', long: false }));
    const [, answer] = await answered(chatId);
    assert.equal((await chatContextInventory({ chatId, user: ADA })).workflows, true);

    const { runs } = await ask('chat_workflows_list', chatId);
    assert.equal(runs.length, 1);
    const [run] = runs;
    assert.equal(run.run, answer.activity.workflowResult.executionId);
    assert.equal(run.workflow, 'Trip report');
    assert.equal(run.status, 'completed');
    assert.deepEqual(run.inputs[0], { name: 'City', value: 'Rome' });
    assert.deepEqual(
      run.steps.map(({ step, status }) => [step, status]),
      [
        ['which', 'completed'],
        ['long-report', 'skipped'],
        ['short-report', 'completed']
      ]
    );
    assert.deepEqual(run.steps[1].skippedBy, {
      step: 'which',
      title: 'Long or short?',
      condition: { equals: [{ ref: 'input.long' }, true] },
      conditionHeld: false
    });
  });

  it('reads one step by its id or its title, and names the steps when there is none', async () => {
    const chatId = nextChat();
    await post(chatId, start({ city: 'Rome', long: false }));
    await answered(chatId);
    const step = await ask('chat_workflows_read', chatId, { step: 'short report' });
    assert.equal(step.step, 'short-report');
    assert.deepEqual(step.inputs[0], { name: 'city', from: ['input: city'], value: 'Rome' });
    assert.match(JSON.stringify(step.output.value), /A short report about Rome/);
    const branch = await ask('chat_workflows_read', chatId, { step: 'which' });
    assert.deepEqual(branch.setup.when, { equals: [{ ref: 'input.long' }, true] });
    const none = await ask('chat_workflows_read', chatId, { step: 'nope' });
    assert.equal(none.code, 'STEP_NOT_FOUND');
    assert.equal(none.steps.length, 4);
    const otherRun = await ask('chat_workflows_read', chatId, { step: 'which', run: 'workflow-x' });
    assert.equal(otherRun.code, 'RUN_NOT_FOUND');
  });

  it('tells a stranger nothing', async () => {
    const chatId = nextChat();
    await post(chatId, start({ city: 'Rome' }));
    const [, { runId }] = await answered(chatId);
    assert.equal((await ask('chat_workflows_list', chatId, {}, BOB)).code, 'CHAT_NOT_FOUND');
    assert.deepEqual(await explainRun({ runId, user: BOB }), { error: 'FORBIDDEN' });
    assert.deepEqual(await explainStep({ runId, user: BOB, step: 'which' }), {
      error: 'FORBIDDEN'
    });
  });

  it('is not offered in a chat where no workflow ran', async () => {
    const chatId = nextChat();
    const repository = getChatRepository();
    await repository.ensureChat({ chatId, ownerId: ADA.id, appId: APP_ID });
    await repository.appendMessage(chatId, { role: 'user', content: 'Hello' });
    assert.equal((await chatContextInventory({ chatId, user: ADA })).workflows, false);
  });
});

describe('what a step searched', () => {
  const RUN = newRunId('workflow');
  const definition = {
    id: 'find',
    name: 'Find',
    schemaVersion: 2,
    steps: [
      { id: 'start', kind: 'start', inputs: {} },
      {
        id: 'find',
        kind: 'find-documents',
        source: 'ifinder',
        queries: ['sick pay', 'Krankengeld']
      }
    ]
  };
  const state = {
    engine: 'v2',
    status: 'completed',
    data: {},
    steps: { start: { status: 'completed' }, find: { status: 'completed', output: {} } }
  };
  const deps = {
    authorize: async () => ({ ok: true }),
    engine: { getState: async () => state },
    definitions: { get: async () => ({ definition, revision: 1 }) }
  };

  before(async () => {
    await runLog.startRun({ kind: 'workflow', runId: RUN, user: ADA });
    for (const [index, query] of ['sick pay', 'Krankengeld'].entries()) {
      const end = recordStepCall(RUN, {
        stepId: 'find',
        toolId: 'iFinder_search',
        display: { integration: 'iFinder', activityKind: 'search' },
        args: { query }
      });
      end({ resultCount: index });
    }
    await runLog.flush();
  });

  it('names every query with its hits, in the overview and in the step', async () => {
    const run = await explainRun({ runId: RUN, user: ADA }, deps);
    assert.deepEqual(run.steps[0].searches, [
      { with: 'iFinder', queries: ['sick pay'], results: 0 },
      { with: 'iFinder', queries: ['Krankengeld'], results: 1 }
    ]);
    const step = await explainStep({ runId: RUN, user: ADA, step: 'find' }, deps);
    assert.deepEqual(
      step.calls.map(({ kind, queries, status }) => [kind, queries[0], status]),
      [
        ['search', 'sick pay', 'completed'],
        ['search', 'Krankengeld', 'completed']
      ]
    );
  });

  it('keeps an answer small whatever a step returned', async () => {
    const big = 'ä'.repeat(4000);
    const large = {
      ...state,
      steps: {
        ...state.steps,
        find: { status: 'completed', output: { documents: Array(60).fill({ title: big }) } }
      }
    };
    const step = await explainStep(
      { runId: RUN, user: ADA, step: 'find' },
      { ...deps, engine: { getState: async () => large } }
    );
    assert.equal(step.output.shortened, true);
    assert.ok(Buffer.byteLength(JSON.stringify(step)) < 60_000);
  });

  it('cuts the longest searches first when the size is small', async () => {
    const ids = ['find', 'find-more'];
    const runId = newRunId('workflow');
    await runLog.startRun({ kind: 'workflow', runId, user: ADA });
    for (const stepId of ids) {
      for (let n = 0; n < 10; n++) {
        recordStepCall(runId, {
          stepId,
          toolId: 'iFinder_search',
          display: { integration: 'iFinder', activityKind: 'search' },
          args: { query: `${n} ${'x'.repeat(1_200)}` }
        })({ resultCount: n });
      }
    }
    await runLog.flush();
    const [start, find] = definition.steps;
    const steps = [start, ...ids.map(id => ({ ...find, id })), { ...find, id: 'quiet' }];
    const done = { status: 'completed', output: {} };
    const run = await explainRun(
      { runId, user: ADA, maxBytes: 16_000 },
      {
        ...deps,
        engine: {
          getState: async () => ({
            ...state,
            steps: { start: done, find: done, 'find-more': done, quiet: done }
          })
        },
        definitions: { get: async () => ({ definition: { ...definition, steps }, revision: 1 }) }
      }
    );
    assert.deepEqual(
      run.steps.map(({ step, status }) => [step, status]),
      [...ids, 'quiet'].map(id => [id, 'completed'])
    );
    assert.equal(run.steps[0].shortened, true);
    assert.ok(run.steps[0].searches.length > 0);
    assert.equal(run.steps[2].shortened, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(run)) < 20_000);
  });

  it('keeps a whole list small, however many runs, steps and long titles it has', async () => {
    const [start, find] = definition.steps;
    const done = { status: 'completed', output: {} };
    const failed = { status: 'failed', error: { code: 'X', message: 'ä'.repeat(900) } };
    const ids = Array.from({ length: 99 }, (_, n) => `s${n}`.padEnd(64, 'x'));
    const steps = [start, ...ids.map(id => ({ ...find, id, title: 'ࠀ'.repeat(500) }))];
    const large = {
      ...deps,
      engine: {
        getState: async () => ({
          ...state,
          steps: { start: done, ...Object.fromEntries(ids.map(id => [id, failed])) }
        })
      },
      definitions: { get: async () => ({ definition: { ...definition, steps }, revision: 1 }) }
    };
    const runs = Array.from({ length: 400 }, (_, n) => ({
      runId: n === 0 ? RUN : `workflow-${n}`,
      turn: 400 - n,
      result: { workflowName: 'ࠀ'.repeat(500), status: 'completed' }
    }));
    const list = await listedRuns(runs, 'en', (_id, maxBytes) =>
      explainRun({ runId: RUN, user: ADA, maxBytes }, large)
    );
    assert.ok(Buffer.byteLength(JSON.stringify(list)) < 60_000);
    assert.deepEqual(
      list.runs[0].steps.map(({ step }) => step),
      ids
    );
    assert.ok(list.runs.length > 1);
    assert.equal(list.runs.length + list.moreRuns, 400);
    assert.match(list.note, /only named/);

    // Small runs leave room for each other.
    const small = await listedRuns(runs.slice(0, 4), 'en', (_id, maxBytes) =>
      explainRun({ runId: RUN, user: ADA, maxBytes }, deps)
    );
    assert.deepEqual(
      small.runs.map(run => Boolean(run.steps)),
      [true, true, true, false]
    );
  });

  const wide = (n, chars) => `${n}${'ࠀ'.repeat(chars)}`;
  for (const [what, args] of [
    [
      'values',
      Object.fromEntries(
        Array.from({ length: 8 }, (_, f) => [
          `field${f}`,
          Array.from({ length: 12 }, (_, n) => wide(`${f}-${n}-`, 900))
        ])
      )
    ],
    ['names', Object.fromEntries(Array.from({ length: 20 }, (_, n) => [wide(n, 490), `v${n}`]))]
  ]) {
    it(`cuts one call with oversized argument ${what} instead of letting it through`, async () => {
      const runId = newRunId('workflow');
      await runLog.startRun({ kind: 'workflow', runId, user: ADA });
      recordStepCall(runId, { stepId: 'find', toolId: 'crm_lookup', display: {}, args })({});
      await runLog.flush();
      const step = await explainStep({ runId, user: ADA, step: 'find' }, deps);
      assert.equal(step.calls.length, 1);
      assert.equal(step.calls[0].shortened, true);
      assert.equal(step.calls[0].status, 'completed');
      assert.ok(Buffer.byteLength(JSON.stringify(step.calls)) <= 16_100);
    });
  }

  it('keeps the failure of a step apart from a failed lookup', async () => {
    const failed = {
      ...state,
      status: 'failed',
      steps: {
        ...state.steps,
        find: { status: 'failed', error: { code: 'SOURCE_DOWN', message: 'No answer' } }
      }
    };
    const step = await explainStep(
      { runId: RUN, user: ADA, step: 'find' },
      { ...deps, engine: { getState: async () => failed } }
    );
    assert.equal(step.error, undefined);
    assert.equal(step.stepError.message, 'No answer');
  });

  it('says so when the run is no longer kept', async () => {
    assert.deepEqual(
      await explainRun(
        { runId: RUN, user: ADA },
        { ...deps, engine: { getState: async () => null } }
      ),
      { error: 'GONE' }
    );
  });
});
