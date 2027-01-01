/**
 * Unit tests for client/src/features/chat/runToMessage.js — the pure
 * projection of a RunState onto the assistant chat message.
 */
import { createStreamState, reduceRunEvents, getRun } from '../../../shared/run/runReducer.js';
import {
  projectRunToMessage,
  projectMessageRuns
} from '../../../client/src/features/chat/runToMessage';
import { buildWorkflowSteps } from '../../../shared/run/runActivity.js';

const ts = seq => `2026-09-02T10:00:${String(seq).padStart(2, '0')}.000Z`;
const env = (seq, type, data = {}, runId = 'run-1') => ({
  v: 2,
  seq,
  runId,
  ts: ts(seq),
  type,
  data
});
const started = env(1, 'run/started', {
  kind: 'chat',
  refs: { chatId: 'chat-1', appId: 'app-1', messageId: 'msg-1' }
});

function runFrom(envelopes) {
  return getRun(reduceRunEvents(createStreamState('chat-1'), envelopes), 'run-1');
}

describe('projectRunToMessage — streaming content', () => {
  test('null run projects to an empty, non-loading message', () => {
    expect(projectRunToMessage(null)).toEqual({ content: '', loading: false, extras: {} });
  });

  test('text, thinking and images while running', () => {
    const run = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'Hello' }),
      env(3, 'step/delta', { step: 0, kind: 'thinking', content: 'hmm' }),
      env(4, 'step/delta', {
        step: 0,
        kind: 'thinking',
        content: 'plan',
        meta: { name: 'Planning' }
      }),
      env(5, 'step/delta', {
        step: 0,
        kind: 'image',
        image: { mimeType: 'image/png', data: 'AAA', thoughtSignature: 'sig' }
      }),
      env(6, 'step/delta', { step: 0, kind: 'text', content: ' world' })
    ]);
    const { content, loading, extras } = projectRunToMessage(run);
    expect(content).toBe('Hello world');
    expect(loading).toBe(true);
    expect(extras.thoughts).toEqual(['hmm', { name: 'Planning', content: 'plan' }]);
    expect(extras.images).toEqual([
      { mimeType: 'image/png', data: 'AAA', thoughtSignature: 'sig' }
    ]);
    expect(extras.finishReason).toBeUndefined();
    expect(extras.answerBasis).toBeUndefined();
  });

  test('completion carries finishReason and answerBasis; the iFinder id stays on the server', () => {
    const run = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'Answer' }),
      env(3, 'meta', { responseMessageId: 'resp-9', title: 'A title' }),
      env(4, 'tool/completed', {
        step: 0,
        callId: 'c1',
        toolId: 'sources',
        name: 'sources',
        resultPreview: null,
        knowledgeSource: 'sources'
      }),
      env(5, 'run/ended', {
        status: 'completed',
        finishReason: 'stop',
        knowledgeSources: ['websearch'],
        answerBasis: [{ kind: 'web' }]
      })
    ]);
    const { content, loading, extras } = projectRunToMessage(run);
    expect(content).toBe('Answer');
    expect(loading).toBe(false);
    expect(extras.finishReason).toBe('stop');
    // Exactly what run/ended named — a tool's own hint is not merged in.
    expect(extras.answerBasis).toEqual([{ kind: 'web' }]);
    expect(extras.answerSource).toBeUndefined();
    expect(extras.ifinderMessageId).toBeUndefined();
  });

  test('run/ended carries the provenance object onto the finished message only', () => {
    const provenance = {
      spec: 'intrafind-provenance/1.0',
      ai_generated: true,
      output_id: '01JC0000000000000000000000'
    };
    const running = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'A' })
    ]);
    expect(projectRunToMessage(running).extras.provenance).toBeUndefined();

    const ended = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'A' }),
      env(3, 'run/ended', { status: 'completed', finishReason: 'stop', provenance })
    ]);
    expect(projectRunToMessage(ended).extras.provenance).toEqual(provenance);
  });

  test('an answer that no message started says what woke the chat from its first word on', () => {
    const wake = { eventId: 'e1', origin: 'child_report', type: 'delegate.report', reports: 1 };
    const woken = env(1, 'run/started', { kind: 'chat', refs: {}, wake });
    const writing = projectRunToMessage(
      runFrom([woken, env(2, 'step/delta', { step: 0, kind: 'text', content: 'The' })])
    );
    expect(writing.loading).toBe(true);
    expect(writing.content).toBe('The');
    expect(writing.extras.wake).toEqual(wake);
    expect(projectRunToMessage(runFrom([started])).extras.wake).toBeUndefined();
  });

  test('the finished message names the model of run/started, for the chip under the answer', () => {
    const withModel = env(1, 'run/started', { kind: 'chat', model: 'gpt-x', refs: {} });
    const ended = runFrom([
      withModel,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'A' }),
      env(3, 'run/ended', { status: 'completed', finishReason: 'stop' })
    ]);
    expect(projectRunToMessage(ended).extras.modelId).toBe('gpt-x');
    const noModel = runFrom([started, env(2, 'run/ended', { status: 'completed' })]);
    expect(projectRunToMessage(noModel).extras.modelId).toBeUndefined();
  });

  test('a stream/error appends the message (legacy error path) and stops loading', () => {
    const run = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'partial' }),
      env(3, 'stream/error', { code: 'LLM_ERROR', message: 'Boom', retryable: false })
    ]);
    const { content, loading } = projectRunToMessage(run);
    expect(content).toBe('partial\n\nBoom');
    expect(loading).toBe(false);

    const noMessage = runFrom([started, env(2, 'stream/error', { code: 'X', message: '' })]);
    expect(projectRunToMessage(noMessage, { fallbackErrorMessage: 'Fallback' }).content).toBe(
      '\n\nFallback'
    );
  });
});

describe('projectRunToMessage — clarification', () => {
  const interaction = {
    id: 'q-7',
    runId: 'run-1',
    step: 1,
    kind: 'question',
    origin: 'tool',
    prompt: {
      message: 'Which region?',
      inputType: 'single_select',
      options: [{ value: 'eu', label: 'EU' }],
      allowSkip: true,
      allowOther: true,
      context: 'Needed for pricing',
      placeholder: 'Pick one'
    },
    policy: {},
    status: 'pending',
    source: { toolCallId: 'call-3', toolId: 'ask_user', chatId: 'chat-1', appId: 'app-1' },
    createdAt: ts(2),
    ordinal: 2
  };

  test('pending question → clarification + awaitingInput; paused turn stops loading', () => {
    const raised = runFrom([started, env(2, 'interaction/raised', { interaction })]);
    let projected = projectRunToMessage(raised);
    expect(projected.loading).toBe(true);
    expect(projected.extras.awaitingInput).toBe(true);
    expect(projected.extras.clarification).toEqual({
      questionId: 'q-7',
      toolCallId: 'call-3',
      question: 'Which region?',
      inputType: 'single_select',
      options: [{ value: 'eu', label: 'EU' }],
      allowOther: true,
      allowSkip: true,
      context: 'Needed for pricing',
      placeholder: 'Pick one',
      clarificationNumber: 2,
      maxClarifications: undefined
    });

    const paused = runFrom([
      started,
      env(2, 'interaction/raised', { interaction }),
      env(3, 'run/paused', { reason: 'interaction', interactionId: 'q-7' })
    ]);
    projected = projectRunToMessage(paused);
    expect(projected.loading).toBe(false);
    expect(projected.extras.awaitingInput).toBe(true);
    expect(projected.extras.clarificationAnswered).toBeUndefined();
  });

  test('answered question → clarificationAnswered, no longer awaiting input', () => {
    const run = runFrom([
      started,
      env(2, 'interaction/raised', { interaction }),
      env(3, 'run/paused', { reason: 'interaction', interactionId: 'q-7' }),
      env(4, 'interaction/answered', {
        interactionId: 'q-7',
        kind: 'question',
        answer: { value: 'eu', by: 'user', at: ts(4), channel: 'chat' }
      })
    ]);
    const { extras } = projectRunToMessage(run);
    expect(extras.awaitingInput).toBe(false);
    expect(extras.clarificationAnswered).toBe(true);
    expect(extras.clarification.questionId).toBe('q-7');
  });

  test('an answered interaction without a prompt (answer echoed on a new run) is ignored', () => {
    const run = runFrom([
      started,
      env(2, 'interaction/answered', {
        interactionId: 'q-old',
        kind: 'question',
        answer: { value: 'x', by: 'user', at: ts(2), channel: 'chat' }
      })
    ]);
    expect(projectRunToMessage(run).extras.clarification).toBeUndefined();
  });
});

describe('projectRunToMessage — chat-launched workflow', () => {
  const checkpoint = {
    id: 'ckpt-1',
    runId: 'run-1',
    step: 0,
    kind: 'approval',
    origin: 'node',
    prompt: {
      message: 'Approve the plan?',
      title: 'Plan review',
      inputType: 'single_select',
      options: [
        { value: 'approve', label: 'Approve', style: 'primary' },
        { value: 'reject', label: 'Reject', style: 'danger' }
      ],
      inputSchema: null,
      showData: ['$.data.plan'],
      displayData: { data_plan: 'Step 1' },
      allowSkip: false,
      allowOther: false
    },
    policy: { expiresAt: null, timeoutMs: null, onTimeout: 'fail', fallback: 'park' },
    status: 'pending',
    source: {
      nodeId: 'review',
      nodeName: 'Review',
      executionId: 'wf-exec-1',
      chatId: 'chat-1',
      checkpointId: 'ckpt-1'
    },
    createdAt: ts(3)
  };

  test('steps follow appendWorkflowStep semantics and track the running step', () => {
    const node = (seq, nodeName, status, extra = {}) =>
      env(seq, 'progress/node', {
        executionId: 'wf-exec-1',
        nodeId: nodeName.toLowerCase(),
        nodeName,
        nodeType: 'prompt',
        status,
        progress: { workflowName: 'Research', chatVisible: true },
        ...extra
      });
    const run = runFrom([
      started,
      node(2, 'Search', 'running'),
      node(3, 'Draft', 'running'),
      node(4, 'Draft', 'completed'),
      node(5, 'Verify', 'failed', { error: 'boom' })
    ]);
    const steps = buildWorkflowSteps(run);
    expect(steps).toEqual([
      {
        nodeId: 'search',
        nodeName: 'Search',
        nodeType: 'prompt',
        status: 'completed',
        workflowName: 'Research',
        chatVisible: true
      },
      {
        nodeId: 'draft',
        nodeName: 'Draft',
        nodeType: 'prompt',
        status: 'completed',
        workflowName: 'Research',
        chatVisible: true
      },
      {
        nodeId: 'verify',
        nodeName: 'Verify',
        nodeType: 'prompt',
        status: 'error',
        workflowName: 'Research',
        chatVisible: true
      }
    ]);
    const { extras } = projectRunToMessage(run);
    expect(extras.workflowSteps).toEqual(steps);
    expect(extras.workflowStep).toBeNull();

    const running = runFrom([started, node(2, 'Search', 'running')]);
    expect(projectRunToMessage(running).extras.workflowStep).toMatchObject({
      nodeName: 'Search',
      status: 'running'
    });
  });

  test('checkpoint interaction → workflowCheckpoint (spinner kept while paused), null once answered', () => {
    const paused = runFrom([
      started,
      env(2, 'progress/node', {
        nodeId: 'review',
        nodeName: 'Review',
        nodeType: 'human',
        status: 'running',
        progress: { workflowName: 'Research', chatVisible: true }
      }),
      env(3, 'interaction/raised', { interaction: checkpoint }),
      env(4, 'run/paused', { reason: 'interaction', interactionId: 'ckpt-1' })
    ]);
    const projected = projectRunToMessage(paused);
    expect(projected.loading).toBe(true);
    expect(projected.extras.awaitingInput).toBeUndefined();
    expect(projected.extras.clarification).toBeUndefined();
    expect(projected.extras.workflowCheckpoint).toEqual({
      executionId: 'wf-exec-1',
      checkpoint: {
        id: 'ckpt-1',
        nodeId: 'review',
        nodeName: 'Review',
        type: 'approval',
        message: 'Approve the plan?',
        title: 'Plan review',
        options: checkpoint.prompt.options,
        inputSchema: null,
        showData: ['$.data.plan'],
        displayData: { data_plan: 'Step 1' },
        expiresAt: null,
        timeout: null,
        createdAt: ts(3)
      }
    });

    const answered = runFrom([
      started,
      env(2, 'interaction/raised', { interaction: checkpoint }),
      env(3, 'run/paused', { reason: 'interaction', interactionId: 'ckpt-1' }),
      env(4, 'interaction/answered', {
        interactionId: 'ckpt-1',
        kind: 'approval',
        answer: { value: 'approve', by: 'user', at: ts(4), channel: 'chat' }
      }),
      env(5, 'run/resumed', { interactionId: 'ckpt-1' })
    ]);
    expect(projectRunToMessage(answered).extras.workflowCheckpoint).toBeNull();
  });

  test('meta.extra.workflow finalises steps and sets workflowResult / outputFormat', () => {
    const run = runFrom([
      started,
      env(2, 'progress/node', {
        nodeId: 'search',
        nodeName: 'Search',
        nodeType: 'tool',
        status: 'running',
        progress: { workflowName: 'Research', chatVisible: true }
      }),
      env(3, 'meta', {
        executionId: 'wf-exec-1',
        extra: { workflow: { status: 'failed', workflowName: 'Research', outputFormat: 'html' } }
      })
    ]);
    const { extras } = projectRunToMessage(run);
    expect(extras.workflowSteps).toEqual([
      {
        nodeId: 'search',
        nodeName: 'Search',
        nodeType: 'tool',
        status: 'error',
        workflowName: 'Research',
        chatVisible: true
      }
    ]);
    expect(extras.workflowStep).toBeNull();
    expect(extras.workflowCheckpoint).toBeNull();
    expect(extras.workflowResult).toEqual({
      status: 'failed',
      executionId: 'wf-exec-1',
      workflowName: 'Research'
    });
    expect(extras.outputFormat).toBe('html');

    const completed = runFrom([
      started,
      env(2, 'meta', {
        executionId: 'wf-exec-2',
        extra: { workflow: { status: 'completed', workflowName: 'R' } }
      })
    ]);
    expect(projectRunToMessage(completed).extras.outputFormat).toBe('markdown');
  });

  test('the files a workflow run produced are download cards of the answer', () => {
    const card = { id: 'a'.repeat(32), name: 'Report.md', mimeType: 'text/markdown', bytes: 8 };
    const run = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: '# Rivers' }),
      env(3, 'run/ended', {
        status: 'completed',
        finishReason: 'stop',
        files: [
          { ...card, stored: true },
          { name: 'no id', mimeType: 'text/plain' }
        ]
      })
    ]);
    expect(projectRunToMessage(run).extras.generatedFiles).toEqual([{ ...card, stored: true }]);

    const without = runFrom([started, env(2, 'run/ended', { status: 'completed' })]);
    expect(without.files).toBeUndefined();
    expect(projectRunToMessage(without).extras.generatedFiles).toBeUndefined();
  });
});

describe('projectRunToMessage — tool side channels', () => {
  test('skills, search status and the documents iAssistant found', () => {
    const doc = {
      id: 'ifinder:d1',
      provider: 'ifinder',
      kind: 'document',
      title: 'Policy',
      ref: { id: 'd1' },
      markers: ['r:1'],
      private: true
    };
    const run = runFrom([
      started,
      env(2, 'tool/progress', {
        phase: 'skill.activation',
        message: 'Research',
        data: { skillName: 'Research', description: 'Deep research' }
      }),
      env(3, 'tool/progress', { phase: 'search.status', data: { phase: 'searching', query: 'x' } }),
      env(4, 'sources/added', { step: 0, items: [doc] }),
      env(5, 'step/completed', { step: 0, content: '', toolCalls: [], finishReason: null })
    ]);
    const { extras } = projectRunToMessage(run);
    expect(extras.activeSkills).toEqual([{ name: 'Research', description: 'Deep research' }]);
    expect(extras.searchStatus).toEqual({ phase: 'searching', query: 'x' });
    expect(extras.sources).toEqual({ items: [doc], queries: [], supports: [] });
    expect(extras.citations).toBeUndefined();
  });
});

describe('projectMessageRuns — chat run + tool-launched workflow child run', () => {
  test('text and lifecycle come from the chat run, workflow state from the child', () => {
    const state = reduceRunEvents(createStreamState('chat-1'), [
      env(1, 'run/started', { kind: 'chat', refs: { chatId: 'chat-1', messageId: 'msg-1' } }),
      env(2, 'tool/started', {
        step: 0,
        callId: 'c1',
        toolId: 'workflow_review',
        name: 'workflow_review',
        args: {},
        execution: 'passthrough'
      }),
      env(
        3,
        'run/started',
        { kind: 'workflow', parentRunId: 'run-1', refs: { chatId: 'chat-1', executionId: 'wf-1' } },
        'wf-1'
      ),
      env(
        4,
        'progress/node',
        {
          executionId: 'wf-1',
          nodeId: 'plan',
          nodeName: 'Plan',
          nodeType: 'prompt',
          status: 'running',
          progress: { workflowName: 'Review', chatVisible: true }
        },
        'wf-1'
      ),
      env(
        5,
        'interaction/raised',
        {
          interaction: {
            id: 'ckpt-1',
            runId: 'wf-1',
            step: 1,
            kind: 'approval',
            origin: 'node',
            prompt: { message: 'Approve?', inputType: 'confirm' },
            policy: {},
            status: 'pending',
            source: { nodeId: 'approval', executionId: 'wf-1', checkpointId: 'ckpt-1' },
            createdAt: ts(5)
          }
        },
        'wf-1'
      ),
      env(6, 'run/paused', { reason: 'interaction', interactionId: 'ckpt-1' }, 'wf-1'),
      env(7, 'step/delta', { step: 0, kind: 'text', content: 'Working on it' })
    ]);
    const parent = getRun(state, 'run-1');
    const child = getRun(state, 'wf-1');
    expect(child.parentRunId).toBe('run-1');

    const { content, loading, extras } = projectMessageRuns(parent, [child]);
    expect(content).toBe('Working on it');
    expect(loading).toBe(true); // the chat run is still running
    expect(extras.workflowSteps).toEqual([
      expect.objectContaining({ nodeName: 'Plan', status: 'running', workflowName: 'Review' })
    ]);
    expect(extras.workflowCheckpoint).toEqual({
      checkpoint: expect.objectContaining({ id: 'ckpt-1', type: 'approval' }),
      executionId: 'wf-1'
    });

    // without children the projection is the plain chat run projection
    expect(projectMessageRuns(parent, [])).toEqual(projectRunToMessage(parent));
  });
});

describe('projectRunToMessage — a skill activated more than once', () => {
  test('is listed once in activeSkills', () => {
    const activation = (seq, activatedBy) =>
      env(seq, 'tool/progress', {
        phase: 'skill.activation',
        message: 'Research',
        data: { skillName: 'Research', skillId: 'research', description: 'Deep', activatedBy }
      });
    const run = runFrom([
      started,
      activation(2, 'model'),
      activation(3, 'model'),
      activation(4, 'user')
    ]);
    expect(projectRunToMessage(run).extras.activeSkills).toEqual([
      { name: 'Research', description: 'Deep', id: 'research', activatedBy: 'user' }
    ]);
  });
});

describe('projectRunToMessage — context window counted by the server', () => {
  const usage = inputTokens => ({
    contextWindow: 100000,
    inputTokens,
    maxOutputTokens: 4000,
    source: 'provider'
  });

  test('the latest context/usage frame rides on the message while the run streams', () => {
    const run = runFrom([
      started,
      env(2, 'context/usage', { ...usage(1200), source: 'estimate' }),
      env(3, 'context/usage', usage(48000))
    ]);
    expect(projectRunToMessage(run).extras.context).toEqual(usage(48000));
  });

  test('run/ended keeps the state the run ended with', () => {
    const run = runFrom([
      started,
      env(2, 'context/usage', usage(48000)),
      env(3, 'run/ended', { status: 'completed', context: usage(52000) })
    ]);
    expect(projectRunToMessage(run).extras.context).toEqual(usage(52000));
  });

  test('a run that reported none leaves the message without one', () => {
    const run = runFrom([started, env(2, 'run/ended', { status: 'completed' })]);
    expect(projectRunToMessage(run).extras.context).toBeUndefined();
  });
});

describe('projectRunToMessage — why the server stopped the answer', () => {
  test('an aborted run carries the cause the server named, as a stored answer does', () => {
    const cause = {
      kind: 'time_limit',
      message: 'Reached the time limit for an answer',
      at: ts(4),
      actor: { type: 'system' },
      origin: { via: 'ChatHost.ceiling' },
      limit: { key: 'runs.interactive.maxWallClockMinutes', value: 60, unit: 'minutes' }
    };
    const run = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'Partial' }),
      env(3, 'run/ended', { status: 'aborted', finishReason: 'connection_closed', cause })
    ]);
    const { content, extras } = projectRunToMessage(run);
    expect(content).toBe('Partial');
    expect(extras.abortCause).toEqual(cause);
  });

  test('a run that ended normally carries none', () => {
    const run = runFrom([
      started,
      env(2, 'step/delta', { step: 0, kind: 'text', content: 'Done' }),
      env(3, 'run/ended', { status: 'completed', finishReason: 'stop' })
    ]);
    expect(projectRunToMessage(run).extras.abortCause).toBeUndefined();
  });
});
