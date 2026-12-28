#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every workflow ends with an output.
 *
 * Every end step has an `output`: the answer a chat shows as it is, and what an
 * API, MCP or A2A caller receives. It may pass on additional information next to
 * it, but there is nothing to select and nothing to guess. These tests pin the
 * pieces: what counts as an output, how an answer is read from a finished run, that
 * an old workflow of nodes without an output is refused, and what a run
 * through the chat runner hands back.
 *
 * Run: node --test server/tests/workflow-end-output.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { hasEndOutput } from '../../shared/workflowEndOutput.js';
import { startTestStorage } from './helpers/testStorage.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import {
  answerOf,
  chatAnswerFormat,
  chatAnswerOf,
  executionAnswerOf,
  executionOutputOf,
  isJsonAnswer
} from '../../shared/workflowChatOutput.js';
import configCache from '../configCache.js';
import { observeEmittedEnvelopes } from '../services/loop/RunStream.js';
import workflowRunner from '../tools/workflowRunner.js';
import { resetWorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { buildDefaultWorkflowForProfile } from '../agents/profile/profileWorkflowSerializer.js';

describe('what counts as an output', () => {
  it('is a text that is not blank, or an object whose fields all are', () => {
    for (const spec of ['report', ' report ', '{{x}}', { a: 'a' }, { a: { b: 'b' } }]) {
      assert.equal(hasEndOutput(spec), true, JSON.stringify(spec));
    }
  });

  it('is not nothing, a blank text, an empty object, a blank field or a list', () => {
    for (const spec of [
      undefined,
      null,
      42,
      '',
      '   ',
      {},
      { a: '' },
      { a: '  ' },
      { '': 'a' },
      { a: {} },
      { a: ['x'] },
      ['x']
    ]) {
      assert.equal(hasEndOutput(spec), false, JSON.stringify(spec));
    }
  });

  it('is not an object nested deeper than anyone writes one', () => {
    let spec = 'x';
    for (let depth = 0; depth < 12; depth += 1) spec = { a: spec };
    assert.equal(hasEndOutput(spec), false);
  });
});

describe('the answer keeps its type', () => {
  it('is the value the output is: text, JSON, a number or a boolean', () => {
    assert.equal(answerOf({ output: 'text', more: 1 }), 'text');
    assert.deepEqual(answerOf({ output: { verdict: 'ok' } }), { verdict: 'ok' });
    assert.deepEqual(answerOf({ output: ['a'] }), ['a']);
    assert.equal(answerOf({ output: 0 }), 0);
    assert.equal(answerOf({ output: false }), false);
  });

  it('is nothing for an empty output', () => {
    for (const value of [undefined, null, '', {}, { output: '' }, { output: null }]) {
      assert.equal(answerOf(value), null, JSON.stringify(value));
    }
  });

  it('is a value an end step reduced its output to, a list included', () => {
    assert.equal(answerOf('reduced'), 'reduced');
    assert.deepEqual(answerOf(['a', 'b']), ['a', 'b']);
  });

  it('knows JSON from text and scalars', () => {
    assert.equal(isJsonAnswer({ a: 1 }), true);
    assert.equal(isJsonAnswer([1]), true);
    for (const value of ['text', 3, false, null, undefined]) {
      assert.equal(isJsonAnswer(value), false, String(value));
    }
  });

  it('is shown in a chat as a JSON block, whatever format the workflow asks for', () => {
    const json = { output: { verdict: 'ok' } };
    for (const format of ['markdown', 'text', 'json', undefined]) {
      assert.equal(chatAnswerFormat(json, format), 'json', String(format));
    }
    assert.equal(chatAnswerFormat({ output: 'text' }, 'text'), 'text');
    assert.equal(chatAnswerFormat({ output: 'text' }), 'markdown');
    assert.equal(chatAnswerFormat({ output: 3 }, 'markdown'), 'markdown');
  });

  it('is read from the end step an execution finished at, as the output and as text', () => {
    const state = {
      completedNodes: ['start', 'end'],
      data: { nodeResults: { end: { status: 'completed', output: { output: { a: 1 } } } } }
    };
    assert.deepEqual(executionOutputOf(state), { output: { a: 1 } });
    assert.equal(executionAnswerOf(state), '{\n  "a": 1\n}');
  });
});

describe('the answer a chat shows', () => {
  it('is the output of the workflow, as it is', () => {
    assert.equal(chatAnswerOf({ output: '# Report', topic: 'wind' }), '# Report');
  });

  it('is never guessed from other variables, whatever they are called', () => {
    assert.equal(chatAnswerOf({ finalReport: '# Report', result: 'r', text: 't' }), null);
  });

  it('shows an output that is not text as JSON', () => {
    assert.equal(chatAnswerOf({ output: { verdict: 'ok' } }), '{\n  "verdict": "ok"\n}');
    assert.equal(chatAnswerOf({ output: 3 }), '3');
    assert.equal(chatAnswerOf({ output: false }), 'false');
    assert.equal(chatAnswerOf({ output: ['a'] }), '[\n  "a"\n]');
  });

  it('is none for an empty output', () => {
    for (const value of [undefined, null, '', { output: '' }, { output: null }, {}]) {
      assert.equal(chatAnswerOf(value), null, JSON.stringify(value));
    }
  });

  it('is a value an end step reduced its output to', () => {
    assert.equal(chatAnswerOf('reduced to text'), 'reduced to text');
    assert.equal(chatAnswerOf(7), '7');
  });

  it('is read from the end step an execution finished at', () => {
    const state = {
      completedNodes: ['start', 'end'],
      data: {
        nodeResults: {
          start: { status: 'completed', output: { output: 'not this' } },
          end: { status: 'completed', output: { output: 'the answer' } }
        }
      }
    };
    assert.equal(executionAnswerOf(state), 'the answer');
    assert.equal(executionAnswerOf({ completedNodes: [], data: {} }), null);
    assert.equal(executionAnswerOf(undefined), null);
  });
});

describe('saving a workflow', () => {
  const node = (id, type, config = {}) => ({
    id,
    type,
    name: { en: id },
    position: { x: 0, y: 0 },
    config
  });
  const workflow = endConfig => ({
    id: 'wf',
    name: { en: 'Workflow' },
    description: { en: 'A workflow.' },
    version: '1.0.0',
    nodes: [node('start', 'start'), node('end', 'end', endConfig)],
    edges: [{ id: 'e1', source: 'start', target: 'end' }]
  });

  it('needs an output on every end node', () => {
    assert.equal(workflowConfigSchema.safeParse(workflow({ output: 'report' })).success, true);
    for (const config of [{}, { output: '' }, { output: '  ' }, { outputVariables: ['report'] }]) {
      const result = workflowConfigSchema.safeParse(workflow(config));
      assert.equal(result.success, false, JSON.stringify(config));
      assert.match(result.error.issues[0].message, /Every end node needs an output/);
    }
  });

  it('takes an object as the output, and refuses one that is empty or has a blank field', () => {
    assert.equal(
      workflowConfigSchema.safeParse(
        workflow({ output: { topic: 'topic', report: 'finalReport' } })
      ).success,
      true
    );
    for (const output of [{}, { topic: '' }, { '': 'topic' }, { topic: ['x'] }, ['topic']]) {
      const result = workflowConfigSchema.safeParse(workflow({ output }));
      assert.equal(result.success, false, JSON.stringify(output));
      assert.match(result.error.issues[0].message, /or to an object of fields/);
    }
  });

  it('refuses a workflow in which only one of two end nodes has an output', () => {
    const wf = workflow({ output: 'report' });
    wf.nodes.push(node('end-b', 'end', {}));
    wf.edges.push({ id: 'e2', source: 'start', target: 'end-b' });
    assert.equal(workflowConfigSchema.safeParse(wf).success, false);
    wf.nodes[2].config = { output: 'other' };
    assert.equal(workflowConfigSchema.safeParse(wf).success, true);
  });

  it('no longer takes a primary output of the chat integration', () => {
    const result = workflowConfigSchema.safeParse({
      ...workflow({ output: 'report' }),
      chatIntegration: { enabled: true, primaryOutput: 'report', outputFormat: 'markdown' }
    });
    assert.equal(result.success, true);
    assert.equal('primaryOutput' in result.data.chatIntegration, false);
  });

  it('no longer takes a passthrough result: the answer is always shown as it is', () => {
    const result = workflowConfigSchema.safeParse({
      ...workflow({ output: 'report' }),
      chatIntegration: { enabled: true, passthroughResult: true }
    });
    assert.equal(result.success, true);
    assert.equal('passthroughResult' in result.data.chatIntegration, false);
  });
});

describe('a run through the chat runner', () => {
  const USER = { id: 'u1', permissions: { workflows: new Set(['*']) } };
  const APP = { id: 'chat', workflows: ['answers'] };
  const envelopes = [];
  let stopObserving;
  let chatSeq = 0;

  let runnerStorage;
  before(async () => {
    // The runner takes the shared engine, which keeps its state in the process-wide provider.
    resetWorkflowEngineV2();
    runnerStorage = await startTestStorage({ prefix: 'ihub-runner-' });
    stopObserving = observeEmittedEnvelopes(envelope => envelopes.push(envelope));
  });
  after(async () => {
    stopObserving();
    configCache.setCacheEntry('config/workflows.json', []);
    resetWorkflowEngineV2();
    await runnerStorage.stop();
  });

  const workflow = (results, { outputFormat, inputs } = {}) => ({
    id: 'answers',
    name: { en: 'Answers' },
    version: '1.0.0',
    schemaVersion: 2,
    enabled: true,
    chatIntegration: { enabled: true, ...(outputFormat ? { outputFormat } : {}) },
    steps: [
      { id: 'start', kind: 'start', inputs: inputs || { topic: { type: 'text' } } },
      { id: 'report', kind: 'write-result', name: 'report.md', template: 'x', variables: {} }
    ],
    results
  });

  /** Run the workflow for a chat; resolve with what the runner returned and what the chat was told. */
  async function run(definition, input = 'wind') {
    envelopes.length = 0;
    configCache.setCacheEntry('config/workflows.json', [definition]);
    const result = await workflowRunner({
      workflowId: 'answers',
      chatId: `answers-chat-${(chatSeq += 1)}`,
      user: USER,
      appConfig: APP,
      passthrough: false,
      input
    });
    const meta = envelopes.find(e => e.type === 'meta' && e.data?.extra?.workflow);
    const streamed = envelopes.filter(e => e.type === 'step/delta').map(e => e.data.content);
    return { result, told: meta?.data.extra.workflow, streamed: streamed.join('') };
  }

  it('returns named results as JSON, and tells the chat to show them as JSON', async () => {
    const { result, told, streamed } = await run(
      workflow({ topic: 'input.topic', again: 'input.topic' }, { outputFormat: 'markdown' })
    );
    assert.equal(result.status, 'completed');
    assert.deepEqual(JSON.parse(result.outputText), { topic: 'wind', again: 'wind' });
    assert.deepEqual(JSON.parse(streamed), { topic: 'wind', again: 'wind' });
    assert.equal(told.outputFormat, 'json');
  });

  it('keeps the format the workflow asks for when the answer is text', async () => {
    for (const format of ['markdown', 'text']) {
      const { result, told, streamed } = await run(
        workflow({ text: 'input.topic' }, { outputFormat: format }),
        '# The report'
      );
      assert.equal(result.outputText, '# The report');
      assert.equal(streamed, '# The report');
      assert.equal(told.outputFormat, format);
    }
  });

  it('puts the chat message in the text input, never in a project input before it', async () => {
    const { result } = await run(
      workflow(
        { text: 'input.topic' },
        { inputs: { case: { type: 'project' }, topic: { type: 'text' } } }
      ),
      'Summarize the lease'
    );
    assert.equal(result.status, 'completed');
    assert.equal(result.outputText, 'Summarize the lease');
  });

  it('refuses a workflow of nodes and edges, and says why', async () => {
    await assert.rejects(
      run({
        id: 'answers',
        name: { en: 'Answers' },
        enabled: true,
        chatIntegration: { enabled: true },
        nodes: [{ id: 'start', type: 'start', config: {} }],
        edges: []
      }),
      { code: 'WORKFLOW_FORMAT_UNSUPPORTED' }
    );
  });
});

describe('workflows that are built by code end with an output as well', () => {
  const PROFILES = {
    simple: { id: 'p-simple' },
    'drain only': { id: 'p-drain', dynamicTasks: { enabled: true } },
    planner: { id: 'p-planner', planner: { enabled: true } },
    'planner without synthesizer': {
      id: 'p-planner-plain',
      planner: { enabled: true },
      synthesizer: { enabled: false }
    },
    'inbox worker': { id: 'p-inbox', inboxId: 'inbox-1' },
    'inbox worker without synthesizer': {
      id: 'p-inbox-plain',
      inboxId: 'inbox-1',
      synthesizer: { enabled: false }
    }
  };

  for (const [shape, profile] of Object.entries(PROFILES)) {
    it(`an agent profile (${shape}) has an end step with an output`, () => {
      const { nodes } = buildDefaultWorkflowForProfile(profile);
      const ends = nodes.filter(node => node.type === 'end');
      assert.equal(ends.length, 1);
      assert.equal(typeof ends[0].config?.output, 'string');
      assert.notEqual(ends[0].config.output.trim(), '');
    });
  }

  it('an agent profile ends with what its last step produced', () => {
    const output = profile =>
      buildDefaultWorkflowForProfile(profile).nodes.find(node => node.type === 'end').config.output;
    assert.equal(output(PROFILES.simple), '$.data.nodeResults.agent.content');
    assert.equal(output(PROFILES.planner), '_synthesizerOutput');
    assert.equal(output(PROFILES['planner without synthesizer']), '_taskResults');
    assert.equal(output(PROFILES['inbox worker']), '_synthesizerOutput');
  });
});
