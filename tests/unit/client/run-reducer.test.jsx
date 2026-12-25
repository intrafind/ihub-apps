/**
 * Unit tests for client/src/shared/run/runReducer.js — the one client-side
 * interpretation of SSE v2 envelopes.
 */
import {
  createStreamState,
  reduceRunEvent,
  reduceRunEvents,
  rebuildRunFromLedger,
  getRun,
  getRuns,
  getPendingInteraction,
  getStreamProgress,
  isRunFinished
} from '../../../shared/run/runReducer.js';
import { projectRunToMessage } from '../../../client/src/features/chat/runToMessage.js';

const ts = seq => `2026-09-02T10:00:${String(seq).padStart(2, '0')}.000Z`;
const env = (seq, runId, type, data = {}) => ({ v: 2, seq, runId, ts: ts(seq), type, data });

function fold(envelopes, state = createStreamState('stream')) {
  return reduceRunEvents(state, envelopes);
}

describe('runReducer — chat turn', () => {
  const turn = [
    env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
    env(2, 'run-a', 'run/started', {
      kind: 'chat',
      model: 'gpt-x',
      refs: { chatId: 'chat-1', appId: 'app-1', messageId: 'msg-1' }
    }),
    env(3, 'run-a', 'step/delta', { step: 0, kind: 'text', content: 'Hel' }),
    env(4, 'run-a', 'step/delta', { step: 0, kind: 'text', content: 'lo ' }),
    env(5, 'run-a', 'step/delta', {
      step: 0,
      kind: 'thinking',
      content: 'let me think',
      meta: { name: 'planning' }
    }),
    env(6, 'run-a', 'tool/started', {
      step: 0,
      callId: 'c1',
      toolId: 'webSearch',
      name: 'webSearch',
      args: { q: 'x' },
      execution: 'server'
    }),
    env(7, 'run-a', 'tool/completed', {
      step: 0,
      callId: 'c1',
      toolId: 'webSearch',
      name: 'webSearch',
      resultPreview: { hits: 3 },
      durationMs: 42,
      knowledgeSource: 'websearch'
    }),
    env(8, 'run-a', 'step/delta', { step: 0, kind: 'text', content: 'world' }),
    env(9, 'run-a', 'step/completed', {
      step: 0,
      content: 'Hello world',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 }
    }),
    env(10, 'run-a', 'run/ended', {
      status: 'completed',
      finishReason: 'stop',
      knowledgeSources: ['websearch'],
      answerBasis: [{ kind: 'web' }]
    })
  ];

  test('accumulates text, thinking, tools, sources and lifecycle', () => {
    const state = fold(turn);
    expect(state.connected).toBe(true);
    expect(state.protocol).toBe(2);
    expect(state.lastSeq).toBe(10);
    expect(state.gap).toBeNull();
    expect(state.activeRunId).toBe('run-a');
    expect(state.order).toEqual(['run-a']);

    const run = getRun(state, 'run-a');
    expect(run.kind).toBe('chat');
    expect(run.model).toBe('gpt-x');
    expect(run.refs).toEqual({ chatId: 'chat-1', appId: 'app-1', messageId: 'msg-1' });
    // deltas accumulate; step/completed must not duplicate streamed text
    expect(run.text).toBe('Hello world');
    expect(run.thinking).toEqual([{ name: 'planning', content: 'let me think' }]);
    expect(run.tools).toHaveLength(1);
    expect(run.tools[0]).toMatchObject({
      callId: 'c1',
      status: 'completed',
      result: { hits: 3 },
      durationMs: 42,
      knowledgeSource: 'websearch'
    });
    expect(run.answerBasis).toEqual([{ kind: 'web' }]); // as run/ended named it
    expect(run.steps[0].completed).toBe(true);
    expect(run.steps[0].finishReason).toBe('stop');
    expect(run.status).toBe('completed');
    expect(run.finishReason).toBe('stop');
    expect(run.endedAt).toBe(ts(10));
    expect(run.lastLifecycleAt).toBe(ts(10));
    expect(isRunFinished(run)).toBe(true);
  });

  test('a re-sync page (no deltas) adopts step/completed content as the answer text', () => {
    const state = fold([turn[1], turn[8], turn[9]]);
    expect(getRun(state, 'run-a').text).toBe('Hello world');
  });

  test('step/completed content is authoritative: lost deltas cannot leave the text truncated', () => {
    const state = fold([
      turn[1],
      env(2, 'run-a', 'step/delta', { step: 0, kind: 'text', content: 'Hello' }),
      // the " wor" delta never arrived
      env(4, 'run-a', 'step/completed', { step: 0, content: 'Hello world', toolCalls: [] })
    ]);
    const run = getRun(state, 'run-a');
    expect(run.text).toBe('Hello world');
    expect(run.steps[0].text).toBe('Hello world');

    // a tool-call step without content keeps the streamed text of earlier steps
    const twoSteps = fold([
      turn[1],
      env(2, 'run-a', 'step/delta', { step: 0, kind: 'text', content: 'A' }),
      env(3, 'run-a', 'step/completed', { step: 0, content: 'A', toolCalls: [] }),
      env(4, 'run-a', 'step/delta', { step: 1, kind: 'text', content: 'B' }),
      env(5, 'run-a', 'step/completed', {
        step: 1,
        content: '',
        toolCalls: [{ id: 'c', name: 't', args: {} }]
      })
    ]);
    expect(getRun(twoSteps, 'run-a').text).toBe('AB');
  });

  test('the answer basis is the one run/ended named — tool and step hints never add to it', () => {
    const hinted = [
      turn[1],
      turn[5],
      turn[6],
      env(8, 'run-a', 'step/completed', { step: 0, content: 'Hi', sources: ['websearch', 'file'] })
    ];
    const running = getRun(fold(hinted), 'run-a');
    expect(running.answerBasis).toBeNull();
    expect(running.tools[0].knowledgeSource).toBe('websearch');

    const named = fold([
      ...hinted,
      env(9, 'run-a', 'run/ended', {
        status: 'completed',
        knowledgeSources: ['llm'],
        answerBasis: [{ kind: 'model' }]
      })
    ]);
    expect(getRun(named, 'run-a').answerBasis).toEqual([{ kind: 'model' }]);

    // The old list alone names nothing: it is the ledger's, not the chip's.
    const legacy = fold([
      ...hinted,
      env(9, 'run-a', 'run/ended', { status: 'completed', knowledgeSources: ['websearch'] })
    ]);
    expect(getRun(legacy, 'run-a').answerBasis).toBeNull();

    // A turn that ended without naming any (failed, stopped before it wrote) has none.
    const unnamed = fold([...hinted, env(9, 'run-a', 'run/ended', { status: 'aborted' })]);
    expect(getRun(unnamed, 'run-a').answerBasis).toBeNull();
    const empty = fold([
      ...hinted,
      env(9, 'run-a', 'run/ended', { status: 'completed', answerBasis: [] })
    ]);
    expect(getRun(empty, 'run-a').answerBasis).toBeNull();
  });

  test('ignores malformed envelopes and run-scoped frames without a runId', () => {
    const base = createStreamState('s');
    expect(reduceRunEvent(base, null)).toBe(base);
    expect(reduceRunEvent(base, { v: 1, type: 'run/started' })).toBe(base);
    const next = reduceRunEvent(base, { v: 2, seq: 1, type: 'step/delta', data: { content: 'x' } });
    expect(Object.keys(next.runs)).toHaveLength(0);
  });
});

describe('runReducer — clarification', () => {
  const interaction = {
    id: 'q-1',
    runId: 'run-b',
    step: 1,
    kind: 'question',
    origin: 'tool',
    prompt: { message: 'Which year?', inputType: 'text', allowSkip: true, allowOther: false },
    policy: {},
    status: 'pending',
    source: { toolCallId: 'call-1', toolId: 'ask_user', chatId: 'chat-1' },
    createdAt: ts(3),
    ordinal: 1
  };

  test('interaction/raised + run/paused exposes the pending interaction', () => {
    const state = fold([
      env(1, 'run-b', 'run/started', { kind: 'chat', refs: {} }),
      env(2, 'run-b', 'step/delta', { step: 0, kind: 'text', content: 'Sure.' }),
      env(3, 'run-b', 'interaction/raised', { interaction }),
      env(4, 'run-b', 'run/paused', { reason: 'interaction', interactionId: 'q-1' })
    ]);
    const run = getRun(state, 'run-b');
    expect(run.status).toBe('paused');
    expect(run.pendingInteractionId).toBe('q-1');
    expect(getPendingInteraction(run)).toMatchObject({ id: 'q-1', kind: 'question' });
    expect(isRunFinished(run)).toBe(false);
  });

  test('interaction/answered clears the pending interaction; run/resumed resumes', () => {
    let state = fold([
      env(1, 'run-b', 'run/started', { kind: 'chat', refs: {} }),
      env(2, 'run-b', 'interaction/raised', { interaction }),
      env(3, 'run-b', 'run/paused', { reason: 'interaction', interactionId: 'q-1' })
    ]);
    state = reduceRunEvent(
      state,
      env(4, 'run-b', 'interaction/answered', {
        interactionId: 'q-1',
        kind: 'question',
        answer: { value: '2024', by: 'user', at: ts(4), channel: 'chat' }
      })
    );
    let run = getRun(state, 'run-b');
    expect(getPendingInteraction(run)).toBeNull();
    expect(run.interactions['q-1'].status).toBe('answered');
    expect(run.interactions['q-1'].answer.value).toBe('2024');

    state = reduceRunEvent(state, env(5, 'run-b', 'run/resumed', { interactionId: 'q-1' }));
    run = getRun(state, 'run-b');
    expect(run.status).toBe('running');
    expect(run.pendingInteractionId).toBeNull();
  });
});

describe('runReducer — workflow stream with two runs', () => {
  const stream = [
    env(1, 'wf-1', 'stream/connected', { runId: 'wf-1', lastSeq: 0, protocol: 2 }),
    env(2, 'wf-1', 'run/started', { kind: 'workflow', refs: { executionId: 'wf-1' } }),
    env(3, 'wf-1', 'progress/node', { nodeId: 'plan', nodeType: 'planner', status: 'running' }),
    env(4, 'wf-2', 'run/started', { kind: 'workflow', parentRunId: 'wf-1', refs: {} }),
    env(5, 'wf-2', 'progress/node', { nodeId: 'task-1', status: 'running' }),
    env(6, 'wf-1', 'tool/progress', {
      phase: 'agent.task.created',
      data: { taskId: 't1', title: 'Do it' }
    }),
    env(7, 'wf-2', 'progress/node', { nodeId: 'task-1', status: 'completed', output: { ok: 1 } }),
    env(8, 'wf-2', 'run/ended', { status: 'completed', finishReason: null }),
    env(9, 'wf-1', 'progress/node', { nodeId: 'plan', status: 'completed', output: { done: 1 } }),
    env(10, 'wf-1', 'run/ended', { status: 'completed', finishReason: 'approved' })
  ];

  test('keeps both runs, tags progress with seq/runId and interleaves by sequence', () => {
    const state = fold(stream);
    expect(state.order).toEqual(['wf-1', 'wf-2']);
    expect(getRuns(state).map(r => r.runId)).toEqual(['wf-1', 'wf-2']);
    expect(getRun(state, 'wf-2').parentRunId).toBe('wf-1');

    const progress = getStreamProgress(state);
    expect(progress.map(p => p.seq)).toEqual([3, 5, 6, 7, 9]);
    expect(progress.map(p => p.runId)).toEqual(['wf-1', 'wf-2', 'wf-1', 'wf-2', 'wf-1']);
    expect(progress[2]).toMatchObject({ kind: 'tool/progress', phase: 'agent.task.created' });

    const root = getRun(state, 'wf-1');
    expect(root.nodes.plan).toMatchObject({ status: 'completed', output: { done: 1 } });
    expect(root.status).toBe('completed');
    expect(root.finishReason).toBe('approved');
    expect(getRun(state, 'wf-2').status).toBe('completed');
  });
});

describe('runReducer — sequence gaps and re-sync', () => {
  const base = [
    env(1, 'run-c', 'run/started', { kind: 'chat', refs: {} }),
    env(2, 'run-c', 'step/delta', { step: 0, kind: 'text', content: 'A' })
  ];

  test('flags a gap when a seq is skipped and keeps lastSeq at the highest seen', () => {
    const state = fold([
      ...base,
      env(5, 'run-c', 'step/delta', { step: 0, kind: 'text', content: 'D' })
    ]);
    expect(state.gap).toEqual({ expected: 3, received: 5, runId: 'run-c' });
    expect(state.lastSeq).toBe(5);
    // the first envelope of a stream never flags a gap (server counters persist)
    expect(fold([env(7, 'r', 'run/started', { kind: 'chat', refs: {} })]).gap).toBeNull();
  });

  test('stream/connected starts a new sequence epoch', () => {
    const live = fold([
      env(1, 'wf-e', 'stream/connected', { runId: 'wf-e', lastSeq: 0, protocol: 2 }),
      env(2, 'wf-e', 'run/started', { kind: 'workflow', refs: { executionId: 'wf-e' } }),
      env(3, 'wf-e', 'progress/node', { nodeId: 'n1', status: 'running' })
    ]);
    expect(live.lastSeq).toBe(3);

    // the same worker keeps counting: nothing was missed
    const continued = reduceRunEvent(
      live,
      env(4, 'wf-e', 'stream/connected', { runId: 'wf-e', lastSeq: 3, protocol: 2 })
    );
    expect(continued.connected).toBe(true);
    expect(continued.gap).toBeNull();
    expect(continued.lastSeq).toBe(4);

    // frames were delivered while disconnected: rebuild the run
    const missed = reduceRunEvent(
      live,
      env(9, 'wf-e', 'stream/connected', { runId: 'wf-e', lastSeq: 8, protocol: 2 })
    );
    expect(missed.gap).toEqual({ expected: 4, received: 9, runId: 'wf-e' });
    expect(missed.lastSeq).toBe(9);

    // the counter restarted (eviction, failover): low seqs are live again
    const restarted = reduceRunEvent(
      live,
      env(1, 'wf-e', 'stream/connected', { runId: 'wf-e', lastSeq: 0, protocol: 2 })
    );
    expect(restarted.gap).toEqual({ expected: 4, received: 1, runId: 'wf-e' });
    expect(restarted.lastSeq).toBe(1);
    const after = reduceRunEvent(
      restarted,
      env(2, 'wf-e', 'progress/node', { nodeId: 'n2', status: 'running' })
    );
    expect(after.lastSeq).toBe(2);
    expect(after.gap).toEqual(restarted.gap); // the pending rebuild is kept
  });

  test('rebuildRunFromLedger replaces the run from its ledger (own seq space) and clears the gap', () => {
    const live = [...base, env(5, 'run-c', 'step/delta', { step: 0, kind: 'text', content: 'D' })];
    const state = fold(live);
    expect(state.gap).not.toBeNull();

    // the ledger projection: its seq starts at 1 and has nothing to do with the stream's
    const page = [
      env(3, 'run-c', 'step/completed', {
        step: 0,
        content: 'ABCD',
        toolCalls: [],
        finishReason: 'stop'
      }),
      env(1, 'run-c', 'run/started', { kind: 'chat', refs: { chatId: 'chat-c' } }),
      env(2, 'run-c', 'tool/started', { step: 0, callId: 'c1', toolId: 't', name: 't', args: {} }),
      env(4, 'run-c', 'run/ended', { status: 'completed', finishReason: 'stop' }),
      env(9, 'other-run', 'step/delta', { step: 0, kind: 'text', content: 'ignored' }),
      { v: 1, seq: 6, type: 'step/delta' }
    ];
    const next = rebuildRunFromLedger(state, 'run-c', page);
    expect(next.gap).toBeNull();
    expect(next.lastSeq).toBe(5); // the stream's own cursor is untouched
    const run = getRun(next, 'run-c');
    expect(run.text).toBe('ABCD');
    expect(run.status).toBe('completed');
    expect(run.tools).toHaveLength(1);
    expect(next.runs['other-run']).toBeUndefined();

    // an empty page (failed re-sync) only clears the gap
    const cleared = rebuildRunFromLedger(state, 'run-c', []);
    expect(cleared.gap).toBeNull();
    expect(getRun(cleared, 'run-c').text).toBe(getRun(state, 'run-c').text);
  });
});

describe('runReducer — streamed reasoning', () => {
  const start = [
    env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
    env(2, 'run-r', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } })
  ];
  const thought = (seq, content, meta) =>
    env(seq, 'run-r', 'step/delta', { step: 0, kind: 'thinking', content, ...(meta && { meta }) });

  test('merges per-token reasoning deltas into one entry', () => {
    // vLLM streams `delta.reasoning` one token at a time; without merging this
    // rendered as one bullet per word.
    const run = getRun(
      fold([...start, thought(3, 'The '), thought(4, 'user '), thought(5, 'is asking')]),
      'run-r'
    );
    expect(run.thinking).toEqual(['The user is asking']);
    expect(run.steps[0].thinking).toEqual(['The user is asking']);
  });

  test('keeps named thoughts discrete and does not merge across them', () => {
    const run = getRun(
      fold([
        ...start,
        thought(3, 'wei'),
        thought(4, 'ghing'),
        thought(5, 'let me think', { name: 'planning' }),
        thought(6, 'now '),
        thought(7, 'answering')
      ]),
      'run-r'
    );
    expect(run.thinking).toEqual([
      'weighing',
      { name: 'planning', content: 'let me think' },
      'now answering'
    ]);
  });
});

describe('runReducer — tool calls whose arguments are still streaming (#3534)', () => {
  const start = [
    env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
    env(2, 'run-t', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } })
  ];
  /** A frame as the server sends it: the frame fields beside `phase`, the payload under `data`. */
  const progress = (seq, phase, frame, data, runId = 'run-t') =>
    env(seq, runId, 'tool/progress', { phase, step: 1, ...frame, data });
  const args = (seq, callId, data) =>
    progress(
      seq,
      'args',
      { callId, toolId: 'create_web_artifact' },
      { name: 'create_web_artifact', outputKind: 'webArtifact', ...data },
      'run-t'
    );
  const ended = (seq, callId, data) =>
    progress(seq, 'args.ended', { callId, toolId: 'create_web_artifact' }, data);
  const waiting = (seq, data) => progress(seq, 'model.waiting', {}, data);
  const toolStarted = (seq, callId) =>
    env(seq, 'run-t', 'tool/started', {
      step: 1,
      callId,
      toolId: 'create_web_artifact',
      name: 'create_web_artifact',
      args: {},
      execution: 'server'
    });
  const runOf = frames => getRun(fold([...start, ...frames]), 'run-t');

  test('keeps one entry per call, updated in place, and none of the frames in run.progress', () => {
    const run = runOf([
      args(3, 'c1', { argBytes: 100, elapsedMs: 10, title: 'Create web artifact' }),
      args(4, 'c1', { argBytes: 5000, elapsedMs: 1010 }),
      args(5, 'c1', { argBytes: 9000, elapsedMs: 2010 })
    ]);
    expect(run.argOrder).toEqual(['c1']);
    expect(Object.keys(run.argStreams)).toEqual(['c1']);
    expect(run.argStreams.c1).toMatchObject({
      callId: 'c1',
      toolId: 'create_web_artifact',
      name: 'create_web_artifact',
      // The display fields of the first frame stay when later frames omit them.
      title: 'Create web artifact',
      outputKind: 'webArtifact',
      argBytes: 9000,
      elapsedMs: 2010,
      ended: null
    });
    expect(run.progress).toEqual([]);
    expect(run.tools).toEqual([]);
  });

  test('other tool/progress phases are still appended to run.progress', () => {
    const run = runOf([
      progress(3, 'fetch.loading', { toolId: 'read_url' }, { url: 'https://example.com' }),
      args(4, 'c1', { argBytes: 100, elapsedMs: 10 })
    ]);
    expect(run.progress.map(entry => entry.phase)).toEqual(['fetch.loading']);
  });

  test('a call keeps its position when its tool/started arrives, and its id', () => {
    const run = runOf([
      args(3, 'c1', { argBytes: 100, elapsedMs: 10 }),
      args(4, 'c2', { argBytes: 50, elapsedMs: 5 }),
      ended(5, 'c1', { outcome: 'ready', argBytes: 200, elapsedMs: 20 }),
      toolStarted(6, 'c1')
    ]);
    // The entries are not touched by tool/started (no replace-and-append):
    expect(run.argOrder).toEqual(['c1', 'c2']);
    expect(run.argStreams.c1.firstSeen).toBe(0);
    expect(run.argStreams.c2.firstSeen).toBe(1);
    // and the tool record carries the same call id.
    expect(run.tools.map(tool => tool.callId)).toEqual(['c1']);
  });

  test('remembers how many calls had started when it first appeared', () => {
    const run = runOf([
      toolStarted(3, 'c0'),
      args(4, 'c1', { argBytes: 100, elapsedMs: 10 }),
      args(5, 'c1', { argBytes: 200, elapsedMs: 1010 })
    ]);
    expect(run.argStreams.c1.afterTools).toBe(1);
  });

  test('argBytes never decreases, whatever order the frames arrive in', () => {
    const run = runOf([
      args(3, 'c1', { argBytes: 9000, elapsedMs: 2010 }),
      args(4, 'c1', { argBytes: 4000, elapsedMs: 1010 })
    ]);
    expect(run.argStreams.c1).toMatchObject({ argBytes: 9000, elapsedMs: 2010 });
  });

  test('records when the size last grew, not when the last frame came', () => {
    const run = runOf([
      args(3, 'c1', { argBytes: 4000, elapsedMs: 1000 }),
      args(4, 'c1', { argBytes: 6000, elapsedMs: 2000 }),
      args(5, 'c1', { argBytes: 6000, elapsedMs: 3000 })
    ]);
    expect(run.argStreams.c1).toMatchObject({ elapsedMs: 3000, grewAtMs: 2000 });
  });

  test('stamps the arrival of a frame with the envelope clock when it has one', () => {
    const first = { ...args(3, 'c1', { argBytes: 100, elapsedMs: 10 }), receivedAt: 5000 };
    const second = { ...args(4, 'c1', { argBytes: 200, elapsedMs: 1010 }), receivedAt: 6000 };
    const run = runOf([first, second]);
    expect(run.argStreams.c1).toMatchObject({ firstReceivedAt: 5000, receivedAt: 6000 });
  });

  test('args.ended closes a call once, with its outcome and the final size', () => {
    const run = runOf([
      args(3, 'c1', { argBytes: 100, elapsedMs: 10 }),
      ended(4, 'c1', { outcome: 'truncated', argBytes: 300, elapsedMs: 2000 }),
      // A second close, or a straggling progress frame, changes nothing.
      ended(5, 'c1', { outcome: 'ready', argBytes: 999, elapsedMs: 9000 }),
      args(6, 'c1', { argBytes: 5000, elapsedMs: 9000 })
    ]);
    expect(run.argStreams.c1).toMatchObject({
      argBytes: 300,
      elapsedMs: 2000,
      ended: { outcome: 'truncated', argBytes: 300, elapsedMs: 2000 }
    });
    expect(run.progress).toEqual([]);
  });

  test('an unknown outcome is read as ready, a close for an unknown call is dropped', () => {
    const run = runOf([
      args(3, 'c1', { argBytes: 100, elapsedMs: 10 }),
      ended(4, 'c1', { outcome: 'surprise', argBytes: 100, elapsedMs: 10 }),
      ended(5, 'ghost', { outcome: 'dropped', argBytes: 1, elapsedMs: 1 })
    ]);
    expect(run.argStreams.c1.ended.outcome).toBe('ready');
    expect(run.argStreams.ghost).toBeUndefined();
  });

  test('a frame without a call id is ignored', () => {
    const run = runOf([progress(3, 'args', { toolId: 'x' }, { argBytes: 1, elapsedMs: 1 })]);
    expect(run.argStreams).toEqual({});
    expect(run.progress).toEqual([]);
  });

  test('every run has its own entries: a new run starts empty', () => {
    const state = fold([
      ...start,
      args(3, 'c1', { argBytes: 100, elapsedMs: 10 }),
      waiting(4, { elapsedMs: 3000 }),
      env(5, 'run-t', 'run/ended', { status: 'completed' }),
      env(6, 'run-u', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } })
    ]);
    expect(getRun(state, 'run-u').argStreams).toEqual({});
    expect(getRun(state, 'run-u').argOrder).toEqual([]);
    expect(getRun(state, 'run-u').waiting).toBeNull();
  });

  describe('model.waiting', () => {
    test('sets the waiting line from the server frame, with the reasoning flag it sent', () => {
      const run = runOf([waiting(3, { elapsedMs: 3000 })]);
      expect(run.waiting).toMatchObject({ elapsedMs: 3000, reasoning: false, step: 1 });
      expect(run.progress).toEqual([]);
      const thinking = runOf([waiting(3, { elapsedMs: 7000, reasoning: true })]);
      expect(thinking.waiting).toMatchObject({ elapsedMs: 7000, reasoning: true });
    });

    test('a newer frame replaces the older one (one line, not a list)', () => {
      const run = runOf([waiting(3, { elapsedMs: 3000 }), waiting(4, { elapsedMs: 4000 })]);
      expect(run.waiting.elapsedMs).toBe(4000);
    });

    test.each([
      ['answer text', env(4, 'run-t', 'step/delta', { step: 1, kind: 'text', content: 'Hi' })],
      ['an image', env(4, 'run-t', 'step/delta', { step: 1, kind: 'image', image: { id: 'i1' } })],
      ['a tool row', toolStarted(4, 'c1')],
      ['an announced call', args(4, 'c1', { argBytes: 1, elapsedMs: 1 })],
      ['the end of the run', env(4, 'run-t', 'run/ended', { status: 'completed' })]
    ])('is cleared by %s', (_name, frame) => {
      const run = runOf([waiting(3, { elapsedMs: 3000 }), frame]);
      expect(run.waiting).toBeNull();
    });

    test('is cleared by the first reasoning token, but kept when the server says it is reasoning', () => {
      const thought = env(4, 'run-t', 'step/delta', { step: 1, kind: 'thinking', content: 'hm' });
      expect(runOf([waiting(3, { elapsedMs: 3000 }), thought]).waiting).toBeNull();
      // The "Thinking" line stays up while the thoughts stream, instead of
      // flickering with every token.
      expect(
        runOf([waiting(3, { elapsedMs: 3000, reasoning: true }), thought]).waiting
      ).not.toBeNull();
    });

    test('a straggler after the run ended is dropped', () => {
      const run = runOf([
        env(3, 'run-t', 'run/ended', { status: 'completed' }),
        waiting(4, { elapsedMs: 9000 })
      ]);
      expect(run.waiting).toBeNull();
    });
  });
});

describe('runReducer — knowledge.refresh (the turn waits for outdated documents)', () => {
  const refresh = (seq, total, done) =>
    env(seq, 'run-k', 'tool/progress', { phase: 'knowledge.refresh', data: { total, done } });

  test('shows the counts before the turn starts, and drops the line once it starts', async () => {
    const { buildToolActivity } = await import('../../../shared/run/toolActivity.js');
    let state = fold([refresh(1, 12, 0), refresh(2, 12, 5)]);
    let run = getRun(state, 'run-k');
    expect(run.knowledgeRefresh).toMatchObject({ total: 12, done: 5 });
    expect(run.progress).toEqual([]);
    expect(buildToolActivity(run).idle).toMatchObject({
      kind: 'refreshing',
      total: 12,
      done: 5
    });
    state = fold(
      [env(3, 'run-k', 'run/started', { kind: 'chat', refs: { messageId: 'm1' } })],
      state
    );
    run = getRun(state, 'run-k');
    expect(run.knowledgeRefresh).toBeNull();
    expect(buildToolActivity(run)).toBeNull();
    // A late frame after the start changes nothing.
    run = getRun(fold([refresh(4, 12, 12)], state), 'run-k');
    expect(run.knowledgeRefresh).toBeNull();
  });

  test('ends with a failed turn too', () => {
    const run = getRun(
      fold([
        refresh(1, 3, 0),
        env(2, 'run-k', 'run/started', { kind: 'chat', refs: {} }),
        env(3, 'run-k', 'run/ended', { status: 'error', finishReason: 'error' })
      ]),
      'run-k'
    );
    expect(run.knowledgeRefresh).toBeNull();
  });
});

describe('runReducer — tool calls that run side by side (#2485)', () => {
  const started = (seq, callId, extra = {}) =>
    env(seq, 'run-a', 'tool/started', {
      step: 1,
      callId,
      toolId: 'braveSearch',
      name: 'braveSearch',
      args: { query: callId },
      execution: 'server',
      ...extra
    });
  const completed = (seq, callId) =>
    env(seq, 'run-a', 'tool/completed', {
      step: 1,
      callId,
      toolId: 'braveSearch',
      name: 'braveSearch',
      resultPreview: {}
    });
  const begin = env(1, 'run-a', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } });
  const rows = state => getRun(state, 'run-a').tools.map(tool => tool.callId);

  test('the rows of a batch stand in the order the server gave, whichever call starts first', () => {
    const batch = { parallelGroup: 0 };
    const inOrder = fold([
      begin,
      started(2, 'c1', { ...batch, callIndex: 0 }),
      started(3, 'c2', { ...batch, callIndex: 1 }),
      started(4, 'c3', { ...batch, callIndex: 2 })
    ]);
    const reversed = fold([
      begin,
      started(2, 'c3', { ...batch, callIndex: 2 }),
      started(3, 'c2', { ...batch, callIndex: 1 }),
      started(4, 'c1', { ...batch, callIndex: 0 })
    ]);
    const mixed = fold([
      begin,
      started(2, 'c2', { ...batch, callIndex: 1 }),
      started(3, 'c3', { ...batch, callIndex: 2 }),
      started(4, 'c1', { ...batch, callIndex: 0 })
    ]);
    for (const state of [inOrder, reversed, mixed]) expect(rows(state)).toEqual(['c1', 'c2', 'c3']);
    expect(getRun(reversed, 'run-a').tools[0]).toMatchObject({ parallelGroup: 0, callIndex: 0 });
  });

  test('a call that finishes first keeps its row where it is', () => {
    const batch = { parallelGroup: 0 };
    const state = fold([
      begin,
      started(2, 'c1', { ...batch, callIndex: 0 }),
      started(3, 'c2', { ...batch, callIndex: 1 }),
      completed(4, 'c2'),
      completed(5, 'c1')
    ]);
    expect(rows(state)).toEqual(['c1', 'c2']);
    expect(getRun(state, 'run-a').tools.map(tool => tool.status)).toEqual([
      'completed',
      'completed'
    ]);
  });

  test('a batch never moves in front of the calls before it', () => {
    const state = fold([
      begin,
      started(2, 'alone'),
      completed(3, 'alone'),
      started(4, 'c2', { parallelGroup: 1, callIndex: 2 }),
      started(5, 'c1', { parallelGroup: 1, callIndex: 1 }),
      // The next batch of the same step: its rows follow, in their own order.
      started(6, 'd2', { parallelGroup: 2, callIndex: 4 }),
      started(7, 'd1', { parallelGroup: 2, callIndex: 3 })
    ]);
    expect(rows(state)).toEqual(['alone', 'c1', 'c2', 'd1', 'd2']);
  });

  test('a batch of a later step does not sort into one of an earlier step', () => {
    const state = fold([
      begin,
      started(2, 'a2', { parallelGroup: 0, callIndex: 1 }),
      started(3, 'a1', { parallelGroup: 0, callIndex: 0 }),
      env(4, 'run-a', 'tool/started', {
        step: 2,
        callId: 'b1',
        toolId: 'braveSearch',
        name: 'braveSearch',
        args: {},
        parallelGroup: 0,
        callIndex: 0
      })
    ]);
    expect(rows(state)).toEqual(['a1', 'a2', 'b1']);
  });

  test('without the two fields a call takes the end of the list, as before', () => {
    const state = fold([begin, started(2, 'c2'), started(3, 'c1')]);
    expect(rows(state)).toEqual(['c2', 'c1']);
    expect('parallelGroup' in getRun(state, 'run-a').tools[0]).toBe(false);
    expect('callIndex' in getRun(state, 'run-a').tools[0]).toBe(false);
    // One field without the other names no batch.
    const half = fold([
      begin,
      started(2, 'c2', { callIndex: 1 }),
      started(3, 'c1', { callIndex: 0 })
    ]);
    expect(rows(half)).toEqual(['c2', 'c1']);
  });
});

describe('runReducer — a run that waits for a place (run/queued)', () => {
  const queued = env(1, 'run-q', 'run/queued', {
    kind: 'chat',
    refs: { chatId: 'chat-1', messageId: 'msg-1' }
  });

  test('names the run as queued; run/started starts it as any run', () => {
    const waiting = fold([queued]);
    expect(getRun(waiting, 'run-q')).toMatchObject({
      status: 'queued',
      kind: 'chat',
      refs: { chatId: 'chat-1', messageId: 'msg-1' },
      startedAt: null
    });
    expect(waiting.order).toEqual(['run-q']);
    expect(isRunFinished(getRun(waiting, 'run-q'))).toBe(false);

    const started = fold(
      [
        env(2, 'run-q', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
        env(3, 'run-q', 'step/delta', { step: 0, kind: 'text', content: 'Hi' })
      ],
      waiting
    );
    expect(getRun(started, 'run-q')).toMatchObject({ status: 'running', text: 'Hi' });
    expect(started.order).toEqual(['run-q']);
    expect(started.activeRunId).toBe('run-q');
  });

  test('a late run/queued of a run that started changes nothing', () => {
    const running = fold([
      env(1, 'run-q', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } })
    ]);
    const after = reduceRunEvent(running, { ...queued, seq: 2 });
    expect(getRun(after, 'run-q').status).toBe('running');
  });
});

describe('runReducer — a run continued after a restart', () => {
  test('run/resumed with an attempt drops the text that streamed and keeps the calls', () => {
    let state = fold([
      env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
      env(2, 'run-r', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
      env(3, 'run-r', 'tool/started', { step: 1, callId: 'c1', toolId: 'lookup', name: 'lookup' }),
      env(4, 'run-r', 'tool/completed', {
        step: 1,
        callId: 'c1',
        toolId: 'lookup',
        name: 'lookup'
      }),
      env(5, 'run-r', 'step/delta', { step: 2, kind: 'text', content: 'Half an ans' })
    ]);
    expect(getRun(state, 'run-r').text).toBe('Half an ans');

    // The server restarted; the next process continues the run (a new connection).
    state = fold(
      [
        env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
        env(2, 'run-r', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
        env(3, 'run-r', 'run/resumed', { attempt: 2, reason: 'pickup' }),
        env(4, 'run-r', 'step/delta', { step: 1, kind: 'text', content: 'The whole answer.' }),
        env(5, 'run-r', 'run/ended', { status: 'completed', finishReason: 'stop' })
      ],
      state
    );
    const run = getRun(state, 'run-r');
    expect(run.text).toBe('The whole answer.');
    expect(run.text).not.toContain('Half');
    expect(run.tools.map(tool => tool.callId)).toEqual(['c1']);
    expect(run.resumedAfterRestart).toEqual({ attempt: 2, reason: 'pickup', at: ts(3) });
    expect(run.status).toBe('completed');
  });

  test('run/resumed without an attempt (an answered question) keeps the text', () => {
    const state = fold([
      env(1, 'run-q', 'run/started', { kind: 'chat' }),
      env(2, 'run-q', 'step/delta', { step: 0, kind: 'text', content: 'Before the pause.' }),
      env(3, 'run-q', 'run/paused', { reason: 'interaction', interactionId: 'q-1' }),
      env(4, 'run-q', 'run/resumed', { interactionId: 'q-1' })
    ]);
    const run = getRun(state, 'run-q');
    expect(run.text).toBe('Before the pause.');
    expect(run.resumedAfterRestart).toBeUndefined();
    expect(run.status).toBe('running');
  });
});

describe('runReducer — an answer a model check withdrew (#4435)', () => {
  it('drops what the step showed, then shows the guardrail message in its place', () => {
    const state = fold([
      env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
      env(2, 'run-w', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
      env(3, 'run-w', 'step/delta', { step: 0, kind: 'thinking', content: 'hmm' }),
      env(4, 'run-w', 'step/delta', { step: 0, kind: 'text', content: 'The secret ' }),
      env(5, 'run-w', 'guardrail/notice', {
        step: 0,
        kind: 'blocked',
        stage: 'input',
        withdrawn: true,
        checkedBy: 'modelCheck',
        message: 'Stopped.'
      }),
      env(6, 'run-w', 'step/delta', { step: 0, kind: 'text', content: 'Stopped.' })
    ]);
    const run = getRun(state, 'run-w');
    expect(run.text).toBe('Stopped.');
    expect(run.steps[0].text).toBe('Stopped.');
    expect(run.steps[0].thinking).toEqual([]);
    expect(run.thinking).toEqual([]);
    expect(run.guardrailNotices).toHaveLength(1);
    // The live message loses what it showed: empty lists, not left-out fields.
    const message = projectRunToMessage(run);
    expect(message.extras.thoughts).toEqual([]);
    expect(message.extras.images).toEqual([]);
  });

  it('keeps the text of an answer a notice did not withdraw', () => {
    const state = fold([
      env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
      env(2, 'run-k', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
      env(3, 'run-k', 'step/delta', { step: 0, kind: 'text', content: 'Fine.' }),
      env(4, 'run-k', 'guardrail/notice', { step: 0, kind: 'warning', message: 'Careful.' })
    ]);
    expect(getRun(state, 'run-k').text).toBe('Fine.');
  });

  it("keeps a model check's warning and a pattern warning on the same answer, once each", () => {
    const pattern = { step: 0, kind: 'warning', stage: 'output', message: 'No IBANs.' };
    const check = { ...pattern, checkedBy: 'modelCheck', message: 'Looks like a leak.' };
    const state = fold([
      env(1, 'chat-1', 'stream/connected', { runId: 'chat-1', lastSeq: 0, protocol: 2 }),
      env(2, 'run-2w', 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
      env(3, 'run-2w', 'guardrail/notice', check),
      env(4, 'run-2w', 'guardrail/notice', pattern),
      env(5, 'run-2w', 'guardrail/notice', check)
    ]);
    const messages = getRun(state, 'run-2w').guardrailNotices.map(n => n.message);
    expect(messages).toEqual(['Looks like a leak.', 'No IBANs.']);
  });
});
