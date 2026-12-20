// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a chat turn did — searches, documents, tool calls, workflow steps — is
 * stored with its answer, so a user who comes back to the chat can see it.
 *
 * Covers the recorder that folds a run's SSE v2 frames on the server
 * (`services/chat/runActivity.js`), the bounds the stored form keeps, what a
 * share carries of it, the materializer writing it, its rebuild from the
 * ledger, and the recovery of a chat whose run died with its process
 * (`services/chat/chatRecovery.js`).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { ChatRepository } from '../services/chat/ChatRepository.js';
import {
  materializeAssistantTurn,
  materializeUserTurn
} from '../services/chat/chatMaterializer.js';
import {
  MAX_STORED_TOOL_ITEMS,
  _resetRunActivity,
  boundStoredActivity,
  isRecordingRunActivity,
  rebuildRunActivity,
  recordRunActivity,
  shareableActivity,
  takeRunActivity
} from '../services/chat/runActivity.js';
import {
  INTERRUPTED_RUN_GRACE_MS,
  RUN_INTERRUPTED,
  deliverResumedWorkflows,
  isChatRunAlive,
  settleInterruptedChat
} from '../services/chat/chatRecovery.js';
import { snapshotMessage } from '../services/chat/ChatShareRepository.js';
import { ChatRunClaims, setChatRunClaimsForTests } from '../services/chat/chatRunClaim.js';
import {
  ChatEvidenceRepository,
  evidenceWritesSettled
} from '../services/chat/ChatEvidenceRepository.js';
import { mentionAccess } from '../services/workflow/workflowAccess.js';
import { getExecutionRegistry } from '../services/workflow/ExecutionRegistry.js';
import { getWorkflowEngine } from '../services/workflow/WorkflowEngine.js';
import { RunStreamEmitter } from '../services/loop/RunStream.js';
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../shared/runEvents.js';

const CHAT_ID = 'chat-activity';
const RUN_ID = 'chat-run-activity';

afterEach(() => _resetRunActivity());

/** An emitter on the chat stream that delivers nowhere — the tap sees it anyway. */
function emitter(runId = RUN_ID) {
  return new RunStreamEmitter({ streamId: CHAT_ID, runId, deliver: () => {} });
}

function quietLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

async function withRepository(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-activity-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const repository = new ChatRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quietLogger()
  });
  try {
    await fn(repository);
  } finally {
    await provider.shutdown();
    await fs.rm(baseDir, { recursive: true, force: true });
  }
}

/** A chat turn that searched the web, read iFinder and answered from both. */
function emitSearchingTurn(stream) {
  stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: { chatId: CHAT_ID } });
  stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
    step: 0,
    callId: 'call-web',
    toolId: 'braveSearch',
    name: 'braveSearch',
    activityKind: 'search',
    args: { query: 'wind power 2026', count: 5 }
  });
  stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
    step: 0,
    callId: 'call-web',
    toolId: 'braveSearch',
    name: 'braveSearch',
    resultPreview: 'a very long preview',
    durationMs: 420,
    knowledgeSource: 'websearch'
  });
  stream.emit(SSE_V2_EVENTS.SOURCES_ADDED, {
    step: 0,
    callId: 'call-web',
    toolId: 'braveSearch',
    items: [
      {
        id: 'url:example.org/wind',
        provider: 'web',
        kind: 'page',
        url: 'https://example.org/wind',
        title: 'Wind',
        private: false
      }
    ],
    queries: ['wind power 2026']
  });
  stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
    step: 0,
    callId: 'call-docs',
    toolId: 'iFinder_search',
    name: 'iFinder_search',
    activityKind: 'search',
    args: { query: 'Windpark Stellungnahme' }
  });
  stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
    step: 0,
    callId: 'call-docs',
    toolId: 'iFinder_search',
    name: 'iFinder_search',
    resultPreview: null,
    knowledgeSource: 'ifinder'
  });
  stream.emit(SSE_V2_EVENTS.SOURCES_ADDED, {
    step: 0,
    callId: 'call-docs',
    toolId: 'iFinder_search',
    items: [
      {
        id: 'ifinder:doc-7',
        provider: 'ifinder',
        kind: 'document',
        title: 'Internal memo',
        url: 'https://ifinder/doc-7',
        ref: { id: 'doc-7' },
        private: true
      }
    ]
  });
  // iAssistant reports its own searches as status events.
  stream.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
    step: 0,
    phase: 'search.status',
    data: { event: 'search.started', queries: ['Windpark'] }
  });
  stream.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
    step: 0,
    phase: 'search.status',
    data: { event: 'search.finished', numberOfHits: 12, sources: ['Intranet'] }
  });
  // Live-only: the page being read right now, and the answer text.
  stream.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
    step: 0,
    phase: 'fetch.started',
    data: { url: 'https://example.org/wind' }
  });
  stream.emit(SSE_V2_EVENTS.STEP_DELTA, { step: 1, kind: 'text', content: 'The answer.' });
  stream.emit(SSE_V2_EVENTS.RUN_ENDED, {
    status: 'completed',
    finishReason: 'stop',
    knowledgeSources: ['websearch', 'ifinder']
  });
}

describe('recording what a turn did', () => {
  it('folds the frames of a recorded run into the activity the chat shows', () => {
    recordRunActivity(RUN_ID);
    emitSearchingTurn(emitter());

    const activity = takeRunActivity(RUN_ID);
    const [web, docs] = activity.toolActivity.items;
    assert.equal(web.kind, 'search');
    // The server's `origin`, not an old web/documents scope, says where a call looked.
    assert.equal('scope' in web, false);
    assert.equal(web.query, 'wind power 2026');
    assert.equal(web.status, 'completed');
    assert.equal(web.durationMs, 420);
    assert.deepEqual(web.sources, [
      {
        id: 'url:example.org/wind',
        provider: 'web',
        kind: 'page',
        url: 'https://example.org/wind',
        title: 'Wind',
        private: false
      }
    ]);
    assert.equal(docs.sources[0].ref.id, 'doc-7');
    // The arguments the row does not show are listed as details.
    assert.deepEqual(web.details, [{ name: 'count', values: [{ text: '5' }], more: 0 }]);
    assert.equal('scope' in docs, false);
    assert.equal(activity.toolActivity.reading, null);

    assert.equal(activity.searchSummary.totalHits, 12);
    assert.deepEqual(activity.searchSummary.queries, ['Windpark']);
    assert.equal(activity.searchSummary.searching, false);
    // What the answer is based on is a field of the message (`answerBasis`), not of its activity.
    assert.equal(activity.answerSource, undefined);
    assert.equal(isRecordingRunActivity(RUN_ID), false, 'taking the activity ends the recording');
  });

  it('keeps the step of each call for a turn that read a message at a step, and only then', () => {
    const turn = readMessage => {
      recordRunActivity(RUN_ID);
      const stream = emitter();
      stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
      for (const [step, callId] of [
        [1, 'call-a'],
        [2, 'call-b']
      ]) {
        if (step === 2 && readMessage) {
          stream.emit(SSE_V2_EVENTS.STEER_APPLIED, {
            id: 'steer-1',
            kind: 'steer',
            text: 'Use the 2025 numbers',
            step: 2,
            activityKind: 'user_message'
          });
        }
        stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
          step,
          callId,
          toolId: 'lookup',
          name: 'lookup',
          args: {}
        });
        stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
          step,
          callId,
          toolId: 'lookup',
          name: 'lookup'
        });
      }
      stream.emit(SSE_V2_EVENTS.RUN_ENDED, { status: 'completed', finishReason: 'stop' });
      return boundStoredActivity(takeRunActivity(RUN_ID)).toolActivity.items;
    };

    // Where the chat places the stored message: before the first call of its step.
    assert.deepEqual(
      turn(true).map(item => [item.id, item.step]),
      [
        ['call-a', 1],
        ['call-b', 2]
      ]
    );
    // The message's text is stored as the message, not in the activity.
    assert.equal(JSON.stringify(turn(true)).includes('2025'), false);
    // A turn that read none stores its activity as before.
    assert.equal(
      turn(false).some(item => 'step' in item),
      false
    );
  });

  it('keeps the step of each call in a share, so a shared chat places a read message', () => {
    recordRunActivity(RUN_ID);
    const stream = emitter();
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
    stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
      step: 1,
      callId: 'call-a',
      toolId: 'lookup',
      name: 'lookup',
      args: {}
    });
    stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
      step: 1,
      callId: 'call-a',
      toolId: 'lookup',
      name: 'lookup'
    });
    stream.emit(SSE_V2_EVENTS.STEER_APPLIED, {
      id: 'steer-1',
      kind: 'steer',
      text: 'Use the 2025 numbers',
      step: 2,
      activityKind: 'user_message'
    });
    stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
      step: 2,
      callId: 'call-b',
      toolId: 'lookup',
      name: 'lookup',
      args: {}
    });
    stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
      step: 2,
      callId: 'call-b',
      toolId: 'lookup',
      name: 'lookup'
    });
    stream.emit(SSE_V2_EVENTS.RUN_ENDED, { status: 'completed', finishReason: 'stop' });
    const shared = shareableActivity(boundStoredActivity(takeRunActivity(RUN_ID)));
    assert.deepEqual(
      shared.toolActivity.items.map(item => [item.id, item.step]),
      [
        ['call-a', 1],
        ['call-b', 2]
      ]
    );
  });

  it('stores the to-do list of a todo_write call, so a reopened chat shows the checklist', () => {
    recordRunActivity(RUN_ID);
    const stream = emitter();
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
    stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
      step: 1,
      callId: 'call-todo',
      toolId: 'todo_write',
      name: 'todo_write',
      args: { items: [] }
    });
    stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
      step: 1,
      callId: 'call-todo',
      toolId: 'todo_write',
      name: 'todo_write'
    });
    stream.emit(SSE_V2_EVENTS.TODO_UPDATED, {
      callId: 'call-todo',
      step: 1,
      items: [
        { text: 'Read the suppliers', status: 'done' },
        { text: 'Compare the prices', status: 'in_progress' }
      ]
    });
    stream.emit(SSE_V2_EVENTS.RUN_ENDED, { status: 'completed', finishReason: 'stop' });
    const [row] = boundStoredActivity(takeRunActivity(RUN_ID)).toolActivity.items;
    assert.deepEqual(row.todo, [
      { text: 'Read the suppliers', status: 'done' },
      { text: 'Compare the prices', status: 'in_progress' }
    ]);
  });

  it('drops the older to-do lists, not every row, when the lists fill the stored activity', () => {
    const list = status =>
      Array.from({ length: 30 }, (_, i) => ({ text: `${i} ${'x'.repeat(196)}`, status }));
    const items = Array.from({ length: 50 }, (_, i) => ({
      callId: `call-${i}`,
      toolId: 'todo_write',
      name: 'todo_write',
      status: 'completed',
      step: i,
      todo: list(i === 49 ? 'done' : 'pending')
    }));
    const stored = boundStoredActivity({ toolActivity: { items } });
    assert.ok(stored, 'the activity is kept');
    assert.equal(stored.toolActivity.items.length, 50, 'every row stays');
    const withList = stored.toolActivity.items.filter(row => row.todo);
    assert.equal(withList.length, 1);
    assert.equal(withList[0].step, 49);
    assert.equal(withList[0].todo[0].status, 'done');
  });

  it('records nothing for a run nobody asked to record', () => {
    emitSearchingTurn(emitter());
    assert.equal(takeRunActivity(RUN_ID), null);
  });

  it('keeps no answer source in the activity, and nothing at all for a plain answer', () => {
    recordRunActivity(RUN_ID);
    const stream = emitter();
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
    stream.emit(SSE_V2_EVENTS.STEP_DELTA, { step: 0, kind: 'text', content: 'hello' });
    stream.emit(SSE_V2_EVENTS.RUN_ENDED, {
      status: 'completed',
      finishReason: 'stop',
      knowledgeSources: ['llm'],
      answerBasis: [{ kind: 'model' }]
    });
    assert.equal(takeRunActivity(RUN_ID), null);
  });

  it('keeps whether each project of the scope contributed', () => {
    const stored = boundStoredActivity({
      knowledgeScope: {
        projects: [
          { id: 'prj_1', name: 'Case', ownership: 'user', mode: 'searched', contributed: true },
          { id: 'faq', name: 'FAQ', ownership: 'admin', mode: 'loaded', contributed: false },
          { id: 'prj_2', name: 'Other', ownership: 'user', mode: 'loaded', contributed: 'yes' }
        ]
      }
    });
    assert.deepEqual(
      stored.knowledgeScope.projects.map(project => project.contributed),
      [true, false, undefined]
    );
  });

  it('keeps the live argument progress and the waiting line out of the stored activity', () => {
    recordRunActivity(RUN_ID);
    const stream = emitter();
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
    stream.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
      step: 1,
      phase: 'model.waiting',
      data: { elapsedMs: 3000, reasoning: true }
    });
    stream.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
      step: 1,
      callId: 'call-art',
      toolId: 'create_web_artifact',
      phase: 'args',
      data: {
        name: 'create_web_artifact',
        outputKind: 'webArtifact',
        argBytes: 4096,
        elapsedMs: 40
      }
    });
    stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
      step: 1,
      callId: 'call-art',
      toolId: 'create_web_artifact',
      name: 'create_web_artifact',
      args: { filename: 'a.html' }
    });
    stream.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
      step: 1,
      callId: 'call-art',
      toolId: 'create_web_artifact',
      phase: 'args.ended',
      data: { outcome: 'ready', argBytes: 8192, elapsedMs: 900 }
    });
    stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
      step: 1,
      callId: 'call-art',
      toolId: 'create_web_artifact',
      name: 'create_web_artifact',
      resultPreview: null
    });
    stream.emit(SSE_V2_EVENTS.RUN_ENDED, { status: 'completed', finishReason: 'stop' });

    const activity = takeRunActivity(RUN_ID);
    const stored = JSON.stringify(activity);
    for (const phase of ['model.waiting', 'args.ended', '"args"']) {
      assert.ok(!stored.includes(phase), `${phase} is not stored`);
    }
    assert.ok(!stored.includes('outputKind'), 'neither is the output kind');
    assert.ok(!stored.includes('argBytes'));
    // The call itself is stored as before: one row, from tool/started and tool/completed.
    assert.equal(activity.toolActivity.items.length, 1);
    assert.equal(activity.toolActivity.items[0].status, 'completed');
  });

  it('keeps the steps and the result of an @mention workflow run', () => {
    const runId = 'workflow-mention';
    recordRunActivity(runId);
    const stream = emitter(runId);
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'workflow', refs: { chatId: CHAT_ID } });
    const node = (nodeName, status) =>
      stream.emit(SSE_V2_EVENTS.PROGRESS_NODE, {
        executionId: runId,
        nodeId: nodeName,
        nodeName,
        nodeType: 'prompt',
        status,
        progress: { workflowName: 'Review', chatVisible: true }
      });
    node('Document 1/2', 'running');
    node('Document 2/2', 'running');
    // A reconnecting client is sent the steps again; that is not a new step.
    stream.emit(SSE_V2_EVENTS.PROGRESS_NODE, {
      executionId: runId,
      nodeId: 'replay-1',
      nodeName: 'Document 2/2',
      status: 'running',
      progress: { workflowName: 'Review', replay: true }
    });
    stream.emit(SSE_V2_EVENTS.META, {
      executionId: runId,
      extra: { workflow: { status: 'completed', workflowName: 'Review', outputFormat: 'markdown' } }
    });
    stream.emit(SSE_V2_EVENTS.RUN_ENDED, { status: 'completed', finishReason: 'stop' });

    const activity = takeRunActivity(runId);
    assert.deepEqual(
      activity.workflowSteps.map(s => [s.nodeName, s.status]),
      [
        ['Document 1/2', 'completed'],
        ['Document 2/2', 'completed']
      ]
    );
    assert.deepEqual(activity.workflowResult, {
      status: 'completed',
      executionId: runId,
      workflowName: 'Review'
    });
    assert.equal(activity.outputFormat, 'markdown');
  });

  it('includes the workflow a tool started inside the turn', () => {
    recordRunActivity(RUN_ID);
    const chat = emitter();
    chat.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
    const child = emitter('workflow-child');
    child.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'workflow', parentRunId: RUN_ID, refs: {} });
    child.emit(SSE_V2_EVENTS.PROGRESS_NODE, {
      executionId: 'workflow-child',
      nodeId: 'n1',
      nodeName: 'Extract',
      status: 'running',
      progress: { workflowName: 'Child' }
    });
    child.emit(SSE_V2_EVENTS.META, {
      executionId: 'workflow-child',
      extra: { workflow: { status: 'failed', workflowName: 'Child' } }
    });
    chat.emit(SSE_V2_EVENTS.RUN_ENDED, { status: 'completed', finishReason: 'stop' });

    const activity = takeRunActivity(RUN_ID);
    assert.deepEqual(activity.workflowSteps, [
      {
        nodeId: 'n1',
        nodeName: 'Extract',
        nodeType: undefined,
        status: 'error',
        workflowName: 'Child',
        chatVisible: undefined
      }
    ]);
    assert.equal(activity.workflowResult.status, 'failed');
  });

  it('settles the steps of each workflow of a turn on their own', () => {
    recordRunActivity(RUN_ID);
    const chat = emitter();
    chat.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
    for (const [childId, reports] of [
      ['workflow-a', true],
      ['workflow-b', false]
    ]) {
      const child = emitter(childId);
      child.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'workflow', parentRunId: RUN_ID, refs: {} });
      child.emit(SSE_V2_EVENTS.PROGRESS_NODE, {
        executionId: childId,
        nodeId: `${childId}-n`,
        nodeName: `Step of ${childId}`,
        status: 'running',
        progress: {}
      });
      if (reports) {
        child.emit(SSE_V2_EVENTS.META, {
          executionId: childId,
          extra: { workflow: { status: 'completed', workflowName: 'A' } }
        });
      }
    }
    chat.emit(SSE_V2_EVENTS.RUN_ENDED, { status: 'completed', finishReason: 'stop' });

    assert.deepEqual(
      takeRunActivity(RUN_ID).workflowSteps.map(s => [s.nodeName, s.status]),
      [
        ['Step of workflow-a', 'completed'],
        ['Step of workflow-b', 'stopped']
      ]
    );
  });

  it('marks a call the run never saw finish as stopped', () => {
    recordRunActivity(RUN_ID);
    const stream = emitter();
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, { kind: 'chat', refs: {} });
    stream.emit(SSE_V2_EVENTS.TOOL_STARTED, {
      step: 0,
      callId: 'c1',
      toolId: 'read_url',
      name: 'read_url',
      activityKind: 'fetch',
      args: { url: 'https://example.org' }
    });
    // No run/ended: the run was superseded or failed around the call.
    const activity = takeRunActivity(RUN_ID);
    assert.equal(activity.toolActivity.items[0].status, 'stopped');
  });
});

describe('the stored form of the activity', () => {
  it('keeps the run the plan card reads, also when the activity is cut down', () => {
    assert.equal(boundStoredActivity({ planRunId: 'plan-1' }).planRunId, 'plan-1');
    const huge = {
      planRunId: 'plan-1',
      toolActivity: {
        items: Array.from({ length: MAX_STORED_TOOL_ITEMS }, (_, i) => ({
          id: `c${i}`,
          kind: 'search',
          query: 'q'.repeat(400),
          sources: Array.from({ length: 30 }, (_, j) => ({
            url: `https://a/${i}/${j}`,
            title: 't'.repeat(200)
          }))
        }))
      }
    };
    const stored = boundStoredActivity(huge);
    assert.equal(stored.planRunId, 'plan-1');
    assert.equal(boundStoredActivity({ planRunId: 42 }), null);
  });

  it('bounds lists and strings and keeps only known fields', () => {
    const long = 'x'.repeat(5000);
    const items = Array.from({ length: MAX_STORED_TOOL_ITEMS + 20 }, (_, i) => ({
      id: `c${i}`,
      kind: 'search',
      toolId: 'braveSearch',
      name: 'braveSearch',
      status: 'completed',
      query: long,
      details: [{ name: 'filter', values: [{ text: 'short', full: long }], more: 0 }],
      sources: [
        {
          id: 'url:a',
          provider: 'web',
          kind: 'page',
          url: 'https://a',
          title: 't',
          unexpected: 'dropped'
        }
      ],
      error: null,
      durationMs: 3,
      injected: { anything: true }
    }));
    const stored = boundStoredActivity({ toolActivity: { items, reading: 'x' }, rogue: 1 });

    assert.equal(stored.toolActivity.items.length, MAX_STORED_TOOL_ITEMS);
    assert.equal(stored.toolActivity.reading, null);
    assert.equal(stored.rogue, undefined);
    const [first] = stored.toolActivity.items;
    assert.equal(first.injected, undefined);
    assert.ok(first.query.length <= 2001);
    assert.deepEqual(first.sources, [
      { id: 'url:a', provider: 'web', kind: 'page', url: 'https://a', title: 't', private: false }
    ]);
    // The uncut text of an argument is never kept, only what the row shows.
    assert.deepEqual(first.details[0].values[0], { text: 'short' });
    assert.ok(Buffer.byteLength(JSON.stringify(stored)) <= 256 * 1024);
  });

  it('drops the uncut text of a long argument', () => {
    const long = 'y'.repeat(5000);
    const stored = boundStoredActivity({
      toolActivity: {
        items: [
          {
            id: 'c',
            kind: 'tool',
            toolId: 'x',
            name: 'x',
            status: 'completed',
            details: [{ name: 'text', values: [{ text: 'y…', full: long }], more: 0 }],
            sources: []
          }
        ]
      }
    });
    assert.deepEqual(stored.toolActivity.items[0].details[0].values, [{ text: 'y…' }]);
  });

  it('keeps the end of a long workflow', () => {
    const steps = Array.from({ length: 250 }, (_, i) => ({
      nodeName: `Step ${i}`,
      status: 'completed'
    }));
    const stored = boundStoredActivity({ workflowSteps: steps });
    assert.equal(stored.workflowSteps.length, 200);
    assert.equal(stored.workflowSteps.at(-1).nodeName, 'Step 249');
  });

  it('stays under its size when what is left is long queries and errors', () => {
    const long = 'z'.repeat(5000);
    const items = Array.from({ length: MAX_STORED_TOOL_ITEMS }, (_, i) => ({
      id: `c${i}`,
      kind: 'search',
      toolId: 'braveSearch',
      name: 'braveSearch',
      status: 'completed',
      query: long,
      queries: [long, long, long],
      error: long,
      details: [],
      sources: []
    }));
    const stored = boundStoredActivity({
      toolActivity: { items },
      searchSummary: { queries: Array.from({ length: 50 }, () => long), totalHits: 3 },
      workflowResult: { status: 'completed', executionId: 'wf-1', workflowName: 'Review' }
    });

    assert.ok(Buffer.byteLength(JSON.stringify(stored)) <= 256 * 1024);
    // Every call is still there, only with less text.
    assert.equal(stored.toolActivity.items.length, MAX_STORED_TOOL_ITEMS);
    assert.ok(stored.toolActivity.items[0].query.length <= 201);
    assert.ok(stored.toolActivity.items[0].error.length <= 201);
    assert.equal(stored.searchSummary.queries.length, 5);
    assert.equal(stored.searchSummary.totalHits, 3);
    assert.equal(stored.workflowResult.executionId, 'wf-1');
  });

  it('keeps only the answer source and the workflow result when nothing else fits', () => {
    const label = 'l'.repeat(500);
    const items = Array.from({ length: MAX_STORED_TOOL_ITEMS }, (_, i) => ({
      id: `${i}${label}`,
      kind: 'tool',
      toolId: label,
      name: label,
      status: 'completed',
      url: 'u'.repeat(2000),
      documentId: label,
      title: label,
      details: [],
      sources: []
    }));
    const stored = boundStoredActivity({
      toolActivity: { items },
      workflowResult: { status: 'failed', executionId: 'wf-2', workflowName: 'Review' }
    });

    assert.deepEqual(stored, {
      workflowResult: { status: 'failed', executionId: 'wf-2', workflowName: 'Review' }
    });
  });

  it('keeps which projects the turn reached, bounded', () => {
    const stored = boundStoredActivity({
      knowledgeScope: {
        budgetTokens: 40000,
        projects: [
          {
            id: 'prj_1',
            name: 'Case',
            ownership: 'user',
            origin: 'container',
            mode: 'loaded',
            documents: 2,
            tokens: 120,
            pinned: 1,
            injected: [{ huge: 'x'.repeat(10000) }]
          },
          { id: 'faq', name: 'FAQ', ownership: 'admin', mode: 'bogus', cut: 1, overBudget: true }
        ]
      }
    });
    assert.deepEqual(stored.knowledgeScope, {
      budgetTokens: 40000,
      projects: [
        {
          id: 'prj_1',
          name: 'Case',
          ownership: 'user',
          origin: 'container',
          mode: 'loaded',
          documents: 2,
          tokens: 120,
          pinned: 1
        },
        {
          id: 'faq',
          name: 'FAQ',
          ownership: 'admin',
          mode: 'unavailable',
          overBudget: true,
          cut: 1
        }
      ]
    });
  });

  it('keeps that a searched project contributed excerpts, and nothing else of its text', () => {
    const stored = boundStoredActivity({
      knowledgeScope: {
        projects: [
          { id: 'prj_2', name: 'Manual', mode: 'searched', excerpted: true, injected: ['x'] },
          { id: 'prj_3', name: 'Notes', mode: 'searched', excerpted: 'yes' }
        ]
      }
    });
    assert.deepEqual(stored.knowledgeScope.projects, [
      { id: 'prj_2', name: 'Manual', mode: 'searched', excerpted: true },
      { id: 'prj_3', name: 'Notes', mode: 'searched' }
    ]);
  });

  it('is nothing when there is nothing', () => {
    assert.equal(boundStoredActivity(null), null);
    assert.equal(boundStoredActivity({}), null);
  });
});

describe('what a share carries of the activity', () => {
  it('leaves out the run of the plan, which a viewer cannot open', () => {
    const shared = shareableActivity({ planRunId: 'plan-1', outputFormat: 'markdown' });
    assert.equal(shared.planRunId, undefined);
    assert.equal(shared.outputFormat, 'markdown');
  });

  const activity = {
    toolActivity: {
      items: [
        {
          id: 'w',
          kind: 'search',
          toolId: 'braveSearch',
          publicHits: true,
          query: 'public',
          sources: [{ url: 'https://example.org' }]
        },
        {
          id: 'd',
          kind: 'search',
          query: 'Windpark',
          sources: [{ documentId: 'doc-7', title: 'Internal memo' }]
        },
        {
          id: 'r',
          kind: 'fetch',
          documentId: 'doc-7',
          title: 'Internal memo',
          url: 'https://ifinder/doc-7',
          sources: []
        }
      ],
      reading: null
    },
    searchSummary: { queries: ['Windpark'], totalHits: 12, applications: ['HR'], sources: ['x'] }
  };

  it('drops what the owner’s document searches found, and keeps what the turn did', () => {
    const shared = shareableActivity(activity);
    const [web, docs, read] = shared.toolActivity.items;
    assert.deepEqual(web.sources, [{ url: 'https://example.org' }]);
    assert.equal(docs.query, 'Windpark');
    assert.deepEqual(docs.sources, []);
    assert.equal(read.title, undefined);
    assert.equal(read.url, undefined);
    assert.equal(read.documentId, undefined);
    assert.equal(shared.searchSummary.totalHits, 12);
    assert.deepEqual(shared.searchSummary.applications, []);
    assert.deepEqual(shared.searchSummary.sources, []);
  });

  it('keeps a call’s hits only when the server said they are public, never because of its id', () => {
    const hits = [{ url: 'https://example.org' }];
    const shared = shareableActivity({
      toolActivity: {
        items: [
          { id: 'a', kind: 'search', toolId: 'braveSearch', publicHits: true, sources: hits },
          // Named like the shipped engine, but the server did not say its hits are public.
          { id: 'b', kind: 'search', toolId: 'braveSearch', sources: hits }
        ]
      }
    });
    assert.deepEqual(shared.toolActivity.items[0].sources, hits);
    assert.deepEqual(shared.toolActivity.items[1].sources, []);
    // The flag survives storing the activity.
    const stored = boundStoredActivity({
      toolActivity: { items: [{ id: 'a', kind: 'search', toolId: 'x', publicHits: true }] }
    });
    assert.equal(stored.toolActivity.items[0].publicHits, true);
  });

  it('keeps that a private project was used, not which one', () => {
    const shared = shareableActivity({
      knowledgeScope: {
        budgetTokens: 1,
        projects: [
          { id: 'prj_1', name: 'Case', ownership: 'user', mode: 'loaded' },
          { id: 'faq', name: 'FAQ', ownership: 'admin', mode: 'searched' }
        ]
      }
    });
    assert.deepEqual(shared.knowledgeScope.projects, [
      { id: null, name: null, ownership: 'user', mode: 'loaded' },
      { id: 'faq', name: 'FAQ', ownership: 'admin', mode: 'searched' }
    ]);
  });

  it('drops what any non-web tool found, whatever its kind or scope', () => {
    // An iFinder metadata lookup is a plain tool call, an MCP search is
    // classed as a web search — both ran with the owner's permissions.
    const shared = shareableActivity({
      toolActivity: {
        items: [
          {
            id: 'm',
            kind: 'tool',
            toolId: 'iFinder_getMetadata',
            name: 'iFinder_getMetadata',
            status: 'completed',
            details: [{ name: 'documentId', values: [{ text: 'secret-doc-1' }], more: 0 }],
            sources: [{ documentId: 'secret-doc-1', title: 'M&A plan 2027 (confidential)' }]
          },
          {
            id: 'c',
            kind: 'search',
            toolId: 'mcp_confluence_search',
            name: 'Confluence',
            status: 'error',
            query: 'merger',
            error: 'Space HR-Confidential is not readable',
            sources: [{ url: 'https://intranet/wiki/merger' }]
          },
          {
            id: 'n',
            kind: 'search',
            native: true,
            toolId: 'webSearch',
            queries: ['wind'],
            sources: []
          },
          {
            // A host on the SSL whitelist passes the page reader's
            // private-address guard: the page may be an intranet one.
            id: 'p',
            kind: 'fetch',
            toolId: 'read_url',
            name: 'read_url',
            status: 'completed',
            url: 'https://intranet.corp/hr/salaries',
            title: 'Salary bands 2027',
            details: [{ name: 'url', values: [{ text: 'https://intranet.corp/hr/salaries' }] }],
            sources: [{ url: 'https://intranet.corp/hr/salaries', title: 'Salary bands 2027' }]
          }
        ]
      },
      workflowResult: { status: 'completed', executionId: 'wf-1', workflowName: 'Review' }
    });
    const [meta, confluence, native, page] = shared.toolActivity.items;
    assert.deepEqual(meta.sources, []);
    assert.deepEqual(meta.details, []);
    assert.equal(meta.status, 'completed');
    assert.deepEqual(confluence.sources, []);
    assert.equal(confluence.error, undefined);
    assert.equal(confluence.query, 'merger');
    assert.deepEqual(native.queries, ['wind']);
    assert.equal(page.url, undefined);
    assert.equal(page.title, undefined);
    assert.deepEqual(page.details, []);
    assert.deepEqual(page.sources, []);
    assert.equal(page.status, 'completed');
    assert.deepEqual(shared.workflowResult, { status: 'completed', workflowName: 'Review' });
  });

  it('is applied to the snapshot of a shared message', () => {
    const snapshot = snapshotMessage({ id: 'm', role: 'assistant', content: 'a', activity });
    assert.deepEqual(snapshot.activity.toolActivity.items[1].sources, []);
    assert.equal(activity.toolActivity.items[1].sources.length, 1, 'the stored one is untouched');
  });
});

describe('the materializer stores the activity with the answer', () => {
  it('writes what the run recorded', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'search for me'
      });
      recordRunActivity(RUN_ID);
      emitSearchingTurn(emitter());
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'The answer.', finishReason: 'stop' },
        clientConnected: true
      });

      const { messages } = await repository.getMessages(CHAT_ID);
      const answer = messages.find(m => m.role === 'assistant');
      assert.equal(answer.activity.toolActivity.items.length, 2);
      assert.equal(answer.activity.searchSummary.totalHits, 12);
      assert.equal(isRecordingRunActivity(RUN_ID), false);
    });
  });

  it('stores the provenance object of an answer (EU AI Act Art. 50(2)) next to it', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      const provenance = {
        spec: 'intrafind-provenance/1.0',
        ai_generated: true,
        output_id: '01JC0000000000000000000000',
        content_hash: { alg: 'sha-256', normalization: 'nfc-trim', value: 'a'.repeat(64) }
      };
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'The answer.', finishReason: 'stop', provenance },
        clientConnected: true
      });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(messages.find(m => m.role === 'assistant').provenance, provenance);
    });
  });

  it('stores what an answer is based on next to it, bounded to the kinds the server names', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: {
          status: 'success',
          content: 'The answer.',
          finishReason: 'stop',
          answerBasis: [
            { kind: 'project' },
            { kind: 'integration', label: 'Jira' },
            { kind: 'bogus' }
          ]
        },
        clientConnected: true
      });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(messages.find(m => m.role === 'assistant').answerBasis, [
        { kind: 'project' },
        { kind: 'integration', label: 'Jira' }
      ]);
    });
  });

  it('stores no basis for an answer the server named none for', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: { status: 'success', content: 'The answer.', finishReason: 'stop' },
        clientConnected: true
      });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal('answerBasis' in messages.find(m => m.role === 'assistant'), false);
    });
  });

  it('stores an activity handed over on the summary when nothing was recorded', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await materializeAssistantTurn({
        repository,
        chatId: CHAT_ID,
        runId: RUN_ID,
        summary: {
          status: 'error',
          content: '',
          finishReason: 'error',
          errorInfo: { code: 'X', message: 'x' },
          activity: { workflowResult: { status: 'failed', executionId: 'e1', workflowName: 'W' } }
        },
        clientConnected: false
      });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(messages[1].activity.workflowResult.executionId, 'e1');
    });
  });
});

/** A RunLog double serving a fixed ledger. */
function fakeRunLog({ events = [], meta = null, ended = false } = {}) {
  const appended = [];
  return {
    appended,
    getRunMeta: () => meta,
    readEvents: async () => events,
    hasEnded: async () => ended,
    readStart: async () => ({ type: RUN_LOG_EVENTS.RUN_START, data: { kind: 'chat' } }),
    appendRecovered: async (runId, type, data) => {
      appended.push({ runId, type, data });
      return { runId, type, data };
    }
  };
}

const LEDGER = [
  { seq: 1, runId: RUN_ID, ts: 't1', type: RUN_LOG_EVENTS.RUN_START, data: { kind: 'chat' } },
  {
    seq: 2,
    runId: RUN_ID,
    ts: 't2',
    type: RUN_LOG_EVENTS.TOOL_CALL,
    data: {
      step: 0,
      callId: 'c1',
      toolId: 'iFinder_search',
      name: 'iFinder_search',
      activityKind: 'search',
      args: { query: 'q' }
    }
  },
  {
    seq: 3,
    runId: RUN_ID,
    ts: 't3',
    type: RUN_LOG_EVENTS.TOOL_RESULT,
    data: {
      step: 0,
      callId: 'c1',
      toolId: 'iFinder_search',
      name: 'iFinder_search',
      resultPreview: '…',
      durationMs: 10
    }
  },
  {
    seq: 4,
    runId: RUN_ID,
    ts: 't4',
    type: RUN_LOG_EVENTS.SOURCES_ADDED,
    data: {
      step: 0,
      callId: 'c1',
      toolId: 'iFinder_search',
      items: [
        {
          id: 'ifinder:d1',
          provider: 'ifinder',
          kind: 'document',
          title: 'Doc',
          ref: { id: 'd1' },
          private: true
        }
      ],
      queries: ['q']
    }
  }
];

describe('rebuilding the activity from the ledger', () => {
  it('recovers the tool calls of a run nobody recorded', async () => {
    const activity = await rebuildRunActivity(fakeRunLog({ events: LEDGER }), RUN_ID);
    const [item] = activity.toolActivity.items;
    assert.equal(item.query, 'q');
    assert.equal(item.status, 'completed');
    assert.deepEqual(item.sources, [
      {
        id: 'ifinder:d1',
        provider: 'ifinder',
        kind: 'document',
        title: 'Doc',
        ref: { id: 'd1' },
        private: true
      }
    ]);
  });

  it('keeps the row of a sub-agent, with how it ended and its report', async () => {
    const child = { runId: `${RUN_ID}~sub~abc`, title: 'Find the open claims' };
    const report = { id: 'art-1', name: 'Report.md', mimeType: 'text/markdown' };
    const events = [
      {
        seq: 1,
        runId: RUN_ID,
        ts: 't1',
        type: RUN_LOG_EVENTS.TOOL_CALL,
        data: {
          step: 0,
          callId: 'd1',
          toolId: 'delegate',
          name: 'delegate',
          activityKind: 'delegate',
          args: { task: child.title },
          child: { ...child, state: 'running' }
        }
      },
      {
        seq: 2,
        runId: RUN_ID,
        ts: 't2',
        type: RUN_LOG_EVENTS.TOOL_RESULT,
        data: {
          step: 0,
          callId: 'd1',
          toolId: 'delegate',
          name: 'delegate',
          resultPreview: '…',
          durationMs: 10,
          child: { ...child, state: 'completed', report, openQuestions: 1 }
        }
      }
    ];
    const activity = await rebuildRunActivity(fakeRunLog({ events }), RUN_ID);
    const [item] = activity.toolActivity.items;
    assert.equal(item.kind, 'delegate');
    assert.deepEqual(item.child, {
      ...child,
      state: 'completed',
      report,
      openQuestions: 1,
      startedAt: 't1'
    });
  });

  it('is nothing for an empty ledger', async () => {
    assert.equal(await rebuildRunActivity(fakeRunLog(), RUN_ID), null);
  });
});

describe('a chat whose run died with its process', () => {
  const longAgo = new Date(Date.now() - INTERRUPTED_RUN_GRACE_MS - 60_000).toISOString();

  it('is alive while the turn has only just claimed it', () => {
    const chat = {
      id: CHAT_ID,
      activeRunId: RUN_ID,
      status: 'running',
      lastMessageAt: new Date().toISOString()
    };
    assert.equal(isChatRunAlive(chat, { runLog: fakeRunLog() }), true);
  });

  it('is alive while the ledger knows the run — also just after it ended', () => {
    const chat = { id: CHAT_ID, activeRunId: RUN_ID, status: 'running', lastMessageAt: longAgo };
    assert.equal(isChatRunAlive(chat, { runLog: fakeRunLog({ meta: { ended: true } }) }), true);
    assert.equal(isChatRunAlive(chat, { runLog: fakeRunLog() }), false);
  });

  it('is settled with an interrupted answer, what the ledger knows, and a ledger end', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'look it up'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.status, 'running');

      const runLog = fakeRunLog({ events: LEDGER });
      const settled = await settleInterruptedChat(chat, { repository, runLog });

      assert.equal(settled.status, 'error');
      assert.equal(settled.activeRunId, null);
      assert.equal(settled.hasUnseenActivity, true);
      const { messages } = await repository.getMessages(CHAT_ID);
      const answer = messages[1];
      assert.equal(answer.role, 'assistant');
      assert.equal(answer.runId, RUN_ID);
      assert.equal(answer.error.code, RUN_INTERRUPTED);
      assert.equal(answer.activity.toolActivity.items[0].query, 'q');
      assert.deepEqual(
        runLog.appended.map(e => [e.type, e.data.status, e.data.error.code]),
        [[RUN_LOG_EVENTS.RUN_END, 'error', RUN_INTERRUPTED]]
      );

      // Settling again changes nothing: the chat is no longer running.
      assert.equal((await settleInterruptedChat(settled, { repository, runLog })).status, 'error');
      assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 2);
    });
  });

  it('is settled with the answer its journal completed, not as interrupted', async () => {
    // The holder journaled its answer, could read neither its hold nor the
    // answer claim, stored nothing, and its job ended: nobody continues it.
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'look it up'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      const events = [
        ...LEDGER,
        {
          seq: 5,
          runId: RUN_ID,
          ts: 't5',
          type: RUN_LOG_EVENTS.RUN_END,
          data: {
            status: 'completed',
            finishReason: 'stop',
            answer: { content: 'Found it.' }
          }
        }
      ];
      const runLog = fakeRunLog({ events, ended: true });
      const settled = await settleInterruptedChat(chat, { repository, runLog });

      assert.equal(settled.status, 'active');
      assert.equal(settled.activeRunId, null);
      const { messages } = await repository.getMessages(CHAT_ID);
      const answer = messages[1];
      assert.equal(answer.role, 'assistant');
      assert.equal(answer.runId, RUN_ID);
      assert.equal(answer.content, 'Found it.');
      assert.equal(answer.error, undefined, 'no interrupted error over the journaled answer');
      assert.equal(answer.activity.toolActivity.items[0].query, 'q');
      assert.deepEqual(runLog.appended, [], 'the journal has its end already');
    });
  });

  it('is left while its run claim holds (a stored run waits for its place), and settled after', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-activity-claim-'));
    const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
    await provider.initialize();
    const repository = new ChatRepository({
      documents: provider.documents,
      locks: provider.locks,
      logger: quietLogger()
    });
    const options = {
      documents: provider.documents,
      readJob: async () => null,
      groundOf: async () => null
    };
    // The claim was created by another process, which nobody saw end.
    const creator = new ChatRunClaims({ ...options, workerId: 'boota:0:8101' });
    setChatRunClaimsForTests(new ChatRunClaims({ ...options, workerId: 'boota:1:8102' }));
    try {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'look it up'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      assert.equal(
        (await creator.claim({ chatId: CHAT_ID, runId: RUN_ID, ownerId: 'user-1' })).ok,
        true
      );
      const runLog = fakeRunLog();
      const chat = await repository.getChat(CHAT_ID);
      // No ledger entry and no request: only the claim says the run is coming.
      assert.equal(isChatRunAlive(chat, { runLog }), false);
      const kept = await settleInterruptedChat(chat, { repository, runLog });
      assert.equal(kept.status, 'running');
      assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 1);

      await creator.end(CHAT_ID, RUN_ID);
      const settled = await settleInterruptedChat(chat, { repository, runLog });
      assert.equal(settled.status, 'error');
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(messages[1].error.code, RUN_INTERRUPTED);
    } finally {
      setChatRunClaimsForTests(null);
      await provider.shutdown();
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('is left while a job continues its run after a restart; one answer, never "interrupted" first', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'look it up'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const runLog = fakeRunLog();
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(isChatRunAlive(chat, { runLog }), false, 'no process holds it');
      // Its job waits to be picked up (put back at a shutdown, or its process ended).
      let job = { runId: RUN_ID, state: 'queued', latest: { state: 'released', attempt: 1 } };
      const readJob = async runId => (runId === RUN_ID ? job : null);
      const kept = await settleInterruptedChat(chat, { repository, runLog, readJob });
      assert.equal(kept.status, 'running');
      assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 1);
      assert.deepEqual(runLog.appended, [], 'its journal is not ended either');

      // The job ran out of attempts and its process stopped before its host
      // stored the answer: the answer says why, with the job's reason.
      job = {
        runId: RUN_ID,
        state: 'failed',
        latest: { state: 'failed', endState: { code: 'PICKUP_LIMIT' } }
      };
      const settled = await settleInterruptedChat(chat, { repository, runLog, readJob });
      assert.equal(settled.status, 'error');
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.equal(messages.length, 2);
      assert.equal(messages[1].error.code, 'PICKUP_LIMIT');
    });
  });

  it('does not take the text a paused turn stored for the answer of its continuation', async () => {
    await withRepository(async repository => {
      // An approval pause stored text under the run; the continuation (same
      // run id) stored its question and then the process died.
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'change it'
      });
      await repository.appendMessage(CHAT_ID, {
        role: 'assistant',
        content: 'I will update the ticket.',
        finishReason: 'approval',
        runId: RUN_ID
      });
      await repository.releaseRun(CHAT_ID, RUN_ID, { activeRunId: null, status: 'active' });
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'Approved'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      assert.equal(chat.activeRunId, RUN_ID);
      const runLog = fakeRunLog({ events: LEDGER });

      await settleInterruptedChat(chat, { repository, runLog });
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(
        messages.map(m => [m.role, m.content]),
        [
          ['user', 'change it'],
          ['assistant', 'I will update the ticket.'],
          ['user', 'Approved'],
          ['assistant', messages[3]?.content]
        ]
      );
      assert.equal(messages[3].error.code, RUN_INTERRUPTED, 'the continuation is interrupted');
      assert.equal(runLog.appended[0].data.status, 'error', 'not ended as the partial answer');
    });
  });

  it('only releases a chat whose answer was stored before the process died', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await repository.appendMessage(CHAT_ID, {
        role: 'assistant',
        content: 'the answer',
        runId: RUN_ID
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      const runLog = fakeRunLog({ ended: true });

      const settled = await settleInterruptedChat(chat, { repository, runLog });
      assert.equal(settled.activeRunId, null);
      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(
        messages.map(m => m.content),
        ['q', 'the answer']
      );
      assert.deepEqual(runLog.appended, [], 'a ledger that ended is not ended twice');
    });
  });

  it('is settled once when another worker settles it at the same time', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      // The other worker's answer lands after this one read the transcript
      // and found none — the check this one made is already stale.
      let raced = false;
      const racing = Object.create(repository);
      racing.getMessages = async id => {
        const read = await repository.getMessages(id);
        if (!raced) {
          raced = true;
          await repository.appendMessage(CHAT_ID, {
            role: 'assistant',
            content: 'settled by the other worker',
            runId: RUN_ID
          });
        }
        return read;
      };
      const runLog = fakeRunLog({ events: LEDGER });

      await settleInterruptedChat(chat, { repository: racing, runLog });

      const { messages } = await repository.getMessages(CHAT_ID);
      assert.deepEqual(
        messages.map(m => m.content),
        ['q', 'settled by the other worker']
      );
      // Its answer was skipped, but its release took effect: nobody else will
      // end the run, so this worker does — the way the stored answer says.
      assert.deepEqual(
        runLog.appended.map(e => [e.type, e.data.status]),
        [[RUN_LOG_EVENTS.RUN_END, 'completed']]
      );
    });
  });

  it('leaves the ledger to the worker that released the chat', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      // The other worker answers and releases the chat after this one read
      // the transcript.
      let raced = false;
      const racing = Object.create(repository);
      racing.getMessages = async id => {
        const read = await repository.getMessages(id);
        if (!raced) {
          raced = true;
          await repository.appendMessage(CHAT_ID, {
            role: 'assistant',
            content: 'settled by the other worker',
            runId: RUN_ID
          });
          await repository.releaseRun(CHAT_ID, RUN_ID, { activeRunId: null, status: 'active' });
        }
        return read;
      };
      const runLog = fakeRunLog({ events: LEDGER });

      await settleInterruptedChat(chat, { repository: racing, runLog });

      assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 2);
      assert.deepEqual(runLog.appended, [], 'the worker that released it ends the run');
    });
  });

  it('ends the run once when two workers release an answered chat', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await repository.appendMessage(CHAT_ID, {
        role: 'assistant',
        content: 'the answer',
        runId: RUN_ID
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      // Both workers read the chat while it was still running.
      const stale = await repository.getChat(CHAT_ID);
      const runLog = fakeRunLog({ ended: false });

      await settleInterruptedChat(stale, { repository, runLog });
      await settleInterruptedChat(stale, { repository, runLog });

      assert.equal(runLog.appended.length, 1, 'one run/end, from the worker that released it');
      assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 2);
    });
  });

  it('still ends the run on the ledger when its answer cannot be written', async () => {
    await withRepository(async repository => {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'q'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      const failing = Object.create(repository);
      failing.appendMessage = () => Promise.reject(new Error('disk full'));
      const runLog = fakeRunLog({ events: LEDGER });

      const settled = await settleInterruptedChat(chat, { repository: failing, runLog });

      // The chat is released either way, so nothing would settle it again:
      // the ledger has to be closed now.
      assert.equal(settled.activeRunId, null);
      assert.deepEqual(
        runLog.appended.map(e => e.type),
        [RUN_LOG_EVENTS.RUN_END]
      );
    });
  });

  describe('an @workflow run is closed by what its execution says', () => {
    /** Store a running @mention turn whose execution the registry reports as `status`. */
    async function workflowChat(repository, runId, status) {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId,
        content: '@review q'
      });
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      getExecutionRegistry().register(runId, {
        userId: 'user-1',
        workflowId: 'review',
        workflowName: { en: 'Review' },
        status,
        source: 'chat'
      });
      return repository.getChat(CHAT_ID);
    }

    it('says a paused workflow is waiting for input and keeps its run open', async () => {
      await withRepository(async repository => {
        const runId = 'workflow-paused-1';
        const chat = await workflowChat(repository, runId, 'paused');
        const runLog = fakeRunLog();

        const settled = await settleInterruptedChat(chat, { repository, runLog });

        assert.equal(settled.activeRunId, null);
        assert.equal(settled.status, 'active');
        const answer = (await repository.getMessages(CHAT_ID)).messages[1];
        assert.equal(answer.error, undefined);
        assert.deepEqual(answer.activity.workflowResult, {
          status: 'paused',
          executionId: runId,
          workflowName: { en: 'Review' }
        });
        // Still answerable from its execution page: its run must not end.
        assert.deepEqual(runLog.appended, []);
      });
    });

    it('marks a workflow left running as failed, and interrupted', async () => {
      await withRepository(async repository => {
        const runId = 'workflow-running-1';
        const chat = await workflowChat(repository, runId, 'running');
        const runLog = fakeRunLog();

        await settleInterruptedChat(chat, { repository, runLog });

        const answer = (await repository.getMessages(CHAT_ID)).messages[1];
        assert.equal(answer.error.code, RUN_INTERRUPTED);
        assert.equal(answer.activity.workflowResult.status, 'failed');
        assert.equal((await getExecutionRegistry().get(runId)).status, 'failed');
        assert.deepEqual(
          runLog.appended.map(e => [e.type, e.data.error.code]),
          [[RUN_LOG_EVENTS.RUN_END, RUN_INTERRUPTED]]
        );
      });
    });

    describe('a paused workflow that is continued from its execution page', () => {
      /** Answers `getState` from `states` while `fn` runs. */
      async function withExecutionStates(states, fn) {
        const engine = getWorkflowEngine();
        const original = engine.getState;
        engine.getState = async executionId => states[executionId] ?? null;
        try {
          await fn();
        } finally {
          engine.getState = original;
        }
      }

      /**
       * A chat closed as "waiting for your input" at a restart, with an
       * exchange the user had after it, and the execution then ended as `status`.
       */
      async function waitingChat(repository, runId, status) {
        const chat = await workflowChat(repository, runId, 'paused');
        await settleInterruptedChat(chat, { repository, runLog: fakeRunLog() });
        await repository.appendMessage(CHAT_ID, {
          role: 'user',
          content: 'and meanwhile?',
          runId: 'chat-run-later'
        });
        await repository.appendMessage(CHAT_ID, {
          role: 'assistant',
          content: 'meanwhile, this',
          runId: 'chat-run-later'
        });
        getExecutionRegistry().updateStatus(runId, status);
        return repository.getChat(CHAT_ID);
      }

      it('delivers its answer where the chat was waiting, before what came after', async () => {
        await withRepository(async repository => {
          const runId = 'workflow-continued-1';
          const chat = await waitingChat(repository, runId, 'completed');
          const states = {
            [runId]: {
              status: 'completed',
              completedNodes: ['end'],
              data: {
                _workflowDefinition: { nodes: [] },
                report: 'The review.',
                nodeResults: { end: { status: 'completed', output: { output: 'The review.' } } }
              }
            }
          };
          // The engine that ran the resumed workflow ended its run.
          const runLog = fakeRunLog({ ended: true });

          await withExecutionStates(states, async () => {
            const stale = (await repository.getMessages(CHAT_ID)).messages;
            assert.equal(await deliverResumedWorkflows(chat, stale, { repository, runLog }), true);

            const { messages } = await repository.getMessages(CHAT_ID);
            assert.deepEqual(
              messages.map(m => m.content),
              ['@review q', 'The review.', 'and meanwhile?', 'meanwhile, this']
            );
            assert.equal(messages[1].runId, runId);
            assert.equal(messages[1].finishReason, 'stop');
            assert.equal(messages[1].activity.workflowResult.status, 'completed');
            assert.deepEqual(runLog.appended, []);

            // Another worker that read the same transcript finds the waiting
            // answer gone, and leaves the delivered one alone.
            assert.equal(await deliverResumedWorkflows(chat, stale, { repository, runLog }), false);
            assert.equal((await repository.getMessages(CHAT_ID)).messages.length, 4);
          });
        });
      });

      it('keeps waiting while the workflow is still paused', async () => {
        await withRepository(async repository => {
          const runId = 'workflow-continued-2';
          const chat = await waitingChat(repository, runId, 'paused');
          const { messages } = await repository.getMessages(CHAT_ID);

          const changed = await deliverResumedWorkflows(chat, messages, {
            repository,
            runLog: fakeRunLog()
          });

          assert.equal(changed, false);
          const stored = (await repository.getMessages(CHAT_ID)).messages;
          assert.equal(stored[1].activity.workflowResult.status, 'paused');
        });
      });

      it('says why it failed, and ends its run when its engine could not', async () => {
        await withRepository(async repository => {
          const runId = 'workflow-continued-3';
          const chat = await waitingChat(repository, runId, 'failed');
          const states = {
            [runId]: {
              status: 'failed',
              errors: [{ message: 'Workflow was interrupted by a server restart.' }]
            }
          };
          const runLog = fakeRunLog({ ended: false });

          await withExecutionStates(states, async () => {
            const { messages } = await repository.getMessages(CHAT_ID);
            await deliverResumedWorkflows(chat, messages, { repository, runLog });
          });

          const answer = (await repository.getMessages(CHAT_ID)).messages[1];
          assert.equal(answer.error.code, 'WORKFLOW_FAILED');
          assert.equal(
            answer.content,
            'Workflow failed: Workflow was interrupted by a server restart.'
          );
          assert.equal(answer.activity.workflowResult.status, 'failed');
          assert.deepEqual(
            runLog.appended.map(e => [e.type, e.data.error.code]),
            [[RUN_LOG_EVENTS.RUN_END, 'WORKFLOW_FAILED']]
          );
        });
      });
    });

    it('stores a cancelled workflow as a stopped turn', async () => {
      await withRepository(async repository => {
        const runId = 'workflow-cancelled-1';
        const chat = await workflowChat(repository, runId, 'cancelled');
        await settleInterruptedChat(chat, { repository, runLog: fakeRunLog({ ended: true }) });
        const answer = (await repository.getMessages(CHAT_ID)).messages[1];
        assert.equal(answer.error.code, 'ABORTED');
        assert.equal(answer.activity.workflowResult.status, 'cancelled');
      });
    });
  });

  it('counts the grace period from the latest claim, not a stale Responses API one', () => {
    const chat = {
      id: CHAT_ID,
      activeRunId: RUN_ID,
      status: 'running',
      runClaimedAt: longAgo,
      lastMessageAt: new Date().toISOString()
    };
    assert.equal(isChatRunAlive(chat, { runLog: fakeRunLog() }), true);
  });

  it('leaves a live run alone', async () => {
    const chat = { id: CHAT_ID, activeRunId: RUN_ID, status: 'running', lastMessageAt: longAgo };
    const repository = {
      getMessages: () => assert.fail('a live run is not touched')
    };
    const result = await settleInterruptedChat(chat, {
      repository,
      runLog: fakeRunLog({ meta: { ended: false } })
    });
    assert.equal(result, chat);
  });
});

describe('who may start a workflow by @mention', () => {
  const workflow = { id: 'review' };
  const permitted = { permissions: { workflows: new Set(['review']) } };

  it('needs the app to list it and the user’s groups to grant it', () => {
    assert.deepEqual(mentionAccess({ user: permitted, app: { workflows: ['review'] }, workflow }), {
      allowed: true
    });
    assert.deepEqual(mentionAccess({ user: permitted, app: { workflows: [] }, workflow }), {
      allowed: false,
      reason: 'not_in_app'
    });
    assert.deepEqual(
      mentionAccess({
        user: { permissions: { workflows: new Set() } },
        app: { workflows: ['review'] },
        workflow
      }),
      { allowed: false, reason: 'not_permitted' }
    );
  });

  it('does not tell a caller about a workflow they may not run, listed or not', () => {
    // "Not available in this app" names the workflow; for one the caller may
    // not run at all, that would confirm it exists.
    const restricted = { permissions: { workflows: new Set(['other']) } };
    assert.deepEqual(mentionAccess({ user: restricted, app: { workflows: [] }, workflow }), {
      allowed: false,
      reason: 'not_permitted'
    });
  });

  it('matches ids the way the rest of the platform does, ignoring case', () => {
    assert.deepEqual(mentionAccess({ user: permitted, app: { workflows: ['Review'] }, workflow }), {
      allowed: true
    });
  });

  it('lets an administrator run any workflow the app lists', () => {
    assert.deepEqual(
      mentionAccess({
        user: { isAdmin: true, permissions: { adminAccess: true } },
        app: { workflows: ['review'] },
        workflow
      }),
      { allowed: true }
    );
  });
});

describe('Chat with Results: a stored chat about an execution', () => {
  const STATE = {
    executionId: 'wf-exec-1',
    workflowId: 'review',
    status: 'completed',
    completedNodes: ['start', 'end'],
    data: {
      topic: 'Wind farm statements',
      finalReport: '# Report\n\nThree statements object.',
      shortNote: 'n/a',
      nodeResults: {
        end: {
          status: 'completed',
          output: { output: '# Report\n\nThree statements object.', shortNote: 'n/a' }
        }
      },
      _workflowDefinition: {
        id: 'review',
        name: { en: 'Statement review', de: 'Stellungnahmen-Prüfung' },
        nodes: [
          { type: 'start', config: { inputVariables: [{ name: 'topic', type: 'string' }] } },
          { id: 'end', type: 'end', config: { output: 'finalReport' } }
        ],
        chatIntegration: { outputFormat: 'markdown' }
      }
    }
  };

  it('asks what the execution was asked and answers with its output', async () => {
    const { createExecutionChat } = await import('../services/workflow/executionChat.js');
    await withRepository(async repository => {
      const { chatId } = await createExecutionChat({
        repository,
        state: STATE,
        executionId: 'wf-exec-1',
        appId: 'chat',
        ownerId: 'user-1',
        identityMode: 'default',
        language: 'de',
        // Only used when the execution had no text input.
        contextMessage: 'Here are the results'
      });

      const chat = await repository.getChat(chatId);
      assert.equal(chat.ownerId, 'user-1');
      assert.equal(chat.appId, 'chat');
      assert.equal(chat.status, 'active');
      assert.deepEqual(chat.origin, { createdVia: 'workflow-execution', executionId: 'wf-exec-1' });
      const { messages } = await repository.getMessages(chatId);
      assert.deepEqual(
        messages.map(m => [m.role, m.content]),
        [
          ['user', 'Wind farm statements'],
          ['assistant', '# Report\n\nThree statements object.']
        ]
      );
      // The answer names the execution it came from.
      assert.deepEqual(messages[1].activity.workflowResult, {
        status: 'completed',
        executionId: 'wf-exec-1',
        workflowName: 'Stellungnahmen-Prüfung'
      });
      // Its own run — deleting the chat must not cascade to the execution.
      assert.notEqual(messages[0].runId, 'wf-exec-1');
    });
  });

  it('opens with the client’s question when the execution had no text input', async () => {
    const { createExecutionChat } = await import('../services/workflow/executionChat.js');
    await withRepository(async repository => {
      const state = { ...STATE, data: { ...STATE.data, topic: undefined } };
      const { chatId } = await createExecutionChat({
        repository,
        state,
        executionId: 'wf-exec-1',
        appId: 'chat',
        ownerId: 'user-1',
        identityMode: 'default',
        contextMessage: 'Here are the results from the workflow "Statement review":'
      });
      const chat = await repository.getChat(chatId);
      assert.equal(chat.title, 'Statement review');
      const { messages } = await repository.getMessages(chatId);
      assert.equal(
        messages[0].content,
        'Here are the results from the workflow "Statement review":'
      );
    });
  });

  /** STATE with these start inputs and data. */
  const withInputs = (inputVariables, data) => ({
    ...STATE,
    data: {
      ...STATE.data,
      topic: undefined,
      ...data,
      _workflowDefinition: {
        ...STATE.data._workflowDefinition,
        nodes: [
          { type: 'start', config: { inputVariables } },
          { id: 'end', type: 'end', config: { output: 'finalReport' } }
        ]
      }
    }
  });
  const openingOf = async state => {
    const { createExecutionChat } = await import('../services/workflow/executionChat.js');
    let opening;
    await withRepository(async repository => {
      const { chatId } = await createExecutionChat({
        repository,
        state,
        executionId: 'wf-exec-1',
        appId: 'chat',
        ownerId: 'user-1',
        identityMode: 'default',
        contextMessage: 'Here are the results from the workflow "Statement review":'
      });
      opening = (await repository.getMessages(chatId)).messages[0].content;
    });
    return opening;
  };

  it('opens with the client’s question, not the project id, when the only input is a project', async () => {
    const state = withInputs([{ name: 'case', type: 'project' }], { case: 'prj_case' });
    assert.equal(
      await openingOf(state),
      'Here are the results from the workflow "Statement review":'
    );
  });

  it('leaves a project id out of the opening question of an execution with text inputs too', async () => {
    const state = withInputs(
      [
        { name: 'case', type: 'project' },
        { name: 'topic', type: 'string' }
      ],
      { case: 'prj_case', topic: 'Wind farm statements' }
    );
    assert.equal(await openingOf(state), 'Wind farm statements');
  });

  it('answers with the output of the end step the execution finished at, as an @workflow run does', async () => {
    const { executionHandoff } = await import('../services/workflow/executionChat.js');
    const { outputText } = executionHandoff({
      completedNodes: ['start', 'end'],
      data: {
        summary: 'not this one, although it is a long text result',
        nodeResults: {
          end: {
            status: 'completed',
            output: { output: '# The report', summary: 'not this one either' }
          }
        },
        _workflowDefinition: { nodes: [] }
      }
    });
    assert.equal(outputText, '# The report');
  });

  it('shows an output that is not text as JSON, and no answer when the end step left none', async () => {
    const { executionHandoff } = await import('../services/workflow/executionChat.js');
    const finishedWith = output =>
      executionHandoff({
        completedNodes: ['end'],
        data: { nodeResults: { end: { status: 'completed', output } }, _workflowDefinition: {} }
      }).outputText;
    assert.equal(finishedWith({ output: { verdict: 'ok' } }), '{\n  "verdict": "ok"\n}');
    assert.equal(finishedWith({ output: '', other: 'x' }), '');
    assert.equal(finishedWith(undefined), '');
  });

  it('opens no half chat when the results cannot be stored', async () => {
    const { createExecutionChat } = await import('../services/workflow/executionChat.js');
    await withRepository(async repository => {
      const failing = Object.create(repository);
      failing.appendMessage = (chatId, message, options) =>
        message.role === 'assistant'
          ? Promise.reject(new Error('disk full'))
          : repository.appendMessage(chatId, message, options);
      const result = await createExecutionChat({
        repository: failing,
        state: STATE,
        executionId: 'wf-exec-1',
        appId: 'chat',
        ownerId: 'user-1',
        identityMode: 'default'
      });
      assert.deepEqual(result, { error: 'NOT_STORED' });
      const { items } = await repository.listChats('user-1');
      assert.deepEqual(items, [], 'the question alone is not left behind');
    });
  });

  it('refuses an execution without results', async () => {
    const { createExecutionChat } = await import('../services/workflow/executionChat.js');
    const result = await createExecutionChat({
      repository: null,
      state: { status: 'completed', data: { _internal: 'x' } },
      executionId: 'e',
      appId: 'chat',
      ownerId: 'u',
      identityMode: 'default'
    });
    assert.deepEqual(result, { error: 'NO_RESULTS' });
  });

  it('refuses an execution that has not finished', async () => {
    const { createExecutionChat } = await import('../services/workflow/executionChat.js');
    // What a running or paused execution holds is partial, not its answer.
    for (const status of ['running', 'paused', 'pending', 'failed']) {
      const result = await createExecutionChat({
        repository: null,
        state: { ...STATE, status },
        executionId: 'e',
        appId: 'chat',
        ownerId: 'u',
        identityMode: 'default'
      });
      assert.deepEqual(result, { error: 'NOT_FINISHED' }, status);
    }
  });
});

describe('the evidence record of a recovered turn', () => {
  it('is built from the journal the dead process left, without its end', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-evidence-recovery-'));
    const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
    await provider.initialize();
    const evidence = new ChatEvidenceRepository({
      documents: provider.documents,
      blobs: provider.blobs
    });
    const repository = new ChatRepository({
      documents: provider.documents,
      locks: provider.locks,
      logger: quietLogger(),
      evidence
    });
    try {
      await materializeUserTurn({
        repository,
        chatId: CHAT_ID,
        ownerId: 'user-1',
        identityMode: 'default',
        appId: 'chat',
        runId: RUN_ID,
        content: 'look it up'
      });
      const longAgo = new Date(Date.now() - INTERRUPTED_RUN_GRACE_MS - 60_000).toISOString();
      await repository.updateChat(CHAT_ID, { lastMessageAt: longAgo });
      const chat = await repository.getChat(CHAT_ID);
      const header = {
        seq: 5,
        runId: RUN_ID,
        ts: 't5',
        type: RUN_LOG_EVENTS.REQUEST_HEADER,
        data: { step: 1, requestId: 'r1', reason: 'initial', messages: [], callConfig: {} }
      };
      await settleInterruptedChat(chat, {
        repository,
        runLog: fakeRunLog({ events: [...LEDGER, header] })
      });

      await evidenceWritesSettled();
      const answer = (await repository.getMessages(CHAT_ID)).messages[1];
      const doc = await evidence.getRecord('chat', CHAT_ID, answer.id);
      assert.equal(doc.ownerId, 'user-1');
      assert.equal(doc.data.journalEnded, false);
      assert.equal(doc.data.status, 'error');
      assert.deepEqual(
        doc.data.toolCalls.map(call => [call.callId, call.activityKind, call.resultSource]),
        [['c1', 'search', 'preview']]
      );
    } finally {
      await provider.shutdown();
      await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
