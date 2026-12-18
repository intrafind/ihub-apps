// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A workflow started from a chat reads the chat (#3774): the `chat` reference
 * root, what is kept of the chat, and the first Agent step reading it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CHAT_LIMITS,
  EMPTY_CHAT,
  chatMessagesOf,
  chatRootOf,
  chatSourcesOf,
  readChatContext
} from '../services/workflow/v2/chatContext.js';
import { parseReference, resolveReference } from '../services/workflow/v2/references.js';
import {
  chatValuesOf,
  createAgentStep,
  transcriptOf,
  usesChat
} from '../services/workflow/v2/steps/AgentStep.js';
import { stepMessages } from '../services/run/assemble/fromStep.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';

const ADA = { id: 'ada', groups: ['users'], permissions: { models: ['*'] } };

const CHAT = {
  messages: [
    { role: 'user', text: 'What do rivers carry?' },
    { role: 'assistant', text: 'Water, sediment and nutrients.' }
  ],
  sources: [{ title: 'Rivers', url: 'https://example.org/rivers', cited: true }],
  artifacts: []
};

/** A workflow of one Ask the assistant step, as the simple editor writes it. */
const SUMMARY = {
  id: 'summary',
  name: { en: 'Summarise this conversation' },
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: {} },
    { id: 'summary', kind: 'agent-step', instructions: 'Summarise this conversation.' }
  ],
  results: { summary: 'steps.summary.output.text' }
};

describe('the chat reference root', () => {
  it('parses chat.messages, chat.sources and chat.artifacts and nothing else of the chat', () => {
    assert.deepEqual(parseReference('chat.messages'), {
      root: 'chat',
      name: 'messages',
      path: []
    });
    assert.deepEqual(parseReference('chat.artifacts.0.text'), {
      root: 'chat',
      name: 'artifacts',
      path: ['0', 'text']
    });
    assert.equal(parseReference('chat'), null);
    assert.equal(parseReference('chat.users'), null);
    assert.equal(parseReference('chat.messages.__proto__'), null);
  });

  it('reads the chat of the scope, and empty lists outside a chat', () => {
    assert.equal(resolveReference('chat.messages.1.text', { chat: CHAT }), CHAT.messages[1].text);
    assert.deepEqual(resolveReference('chat.sources', {}), []);
    assert.deepEqual(resolveReference('chat.messages', { chat: EMPTY_CHAT }), []);
  });

  it('is a valid reference anywhere in a workflow', () => {
    const workflow = {
      ...SUMMARY,
      description: { en: 'Sums up the chat' },
      version: '1.0.0',
      steps: [
        SUMMARY.steps[0],
        {
          ...SUMMARY.steps[1],
          instructions: 'Summarise {{turns}}.',
          variables: { turns: { ref: 'chat.messages' } }
        }
      ]
    };
    const verdict = workflowConfigSchema.safeParse(workflow);
    assert.equal(verdict.success, true, JSON.stringify(verdict.error?.issues));
    const wrong = structuredClone(workflow);
    wrong.steps[1].variables.turns.ref = 'chat.people';
    assert.equal(workflowConfigSchema.safeParse(wrong).success, false);
  });

  it('keeps only a chat object of lists as a run root', () => {
    assert.deepEqual(chatRootOf({}), EMPTY_CHAT);
    assert.deepEqual(chatRootOf({ _chat: { messages: 'no', sources: [{ title: 'x' }] } }), {
      messages: [],
      sources: [{ title: 'x' }],
      artifacts: []
    });
  });
});

describe('what a run keeps of a chat', () => {
  it('keeps the text of user and assistant turns, the newest within the limit', () => {
    const history = [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: [{ type: 'text', text: 'First' }, { type: 'image_url' }] },
      { role: 'assistant', content: '' },
      ...Array.from({ length: CHAT_LIMITS.messages + 5 }, (_, index) => ({
        role: index % 2 ? 'assistant' : 'user',
        content: `Turn ${index}`
      }))
    ];
    const kept = chatMessagesOf(history);
    assert.equal(kept.length, CHAT_LIMITS.messages);
    assert.deepEqual(kept.at(-1), { role: 'user', text: `Turn ${CHAT_LIMITS.messages + 4}` });
    assert.ok(kept.every(message => message.role !== 'system'));
    assert.deepEqual(chatMessagesOf(history.slice(0, 3)), [{ role: 'user', text: 'First' }]);
  });

  it('cuts the newest message rather than drop it, and stops at the character limit', () => {
    const long = 'x'.repeat(CHAT_LIMITS.messageChars + 10);
    const kept = chatMessagesOf([
      { role: 'user', content: 'older' },
      { role: 'user', content: long }
    ]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].text.length, CHAT_LIMITS.messageChars);
  });

  it('lists each source once, newest answer and cited ones first, with one short passage', () => {
    const sources = chatSourcesOf([
      {
        role: 'assistant',
        sources: { items: [{ id: 'a', title: 'Old', url: 'https://example.org/a', cited: true }] }
      },
      { role: 'user', content: 'More?' },
      {
        role: 'assistant',
        sources: {
          items: [
            { id: 'b', title: 'Seen', url: 'https://example.org/b' },
            {
              id: 'a',
              title: 'Again',
              url: 'https://example.org/a',
              passages: [{ text: 'p'.repeat(CHAT_LIMITS.passageChars + 50) }],
              cited: true
            }
          ]
        }
      }
    ]);
    assert.deepEqual(
      sources.map(source => source.title),
      ['Again', 'Seen']
    );
    assert.equal(sources[0].passage.length, CHAT_LIMITS.passageChars);
    assert.equal(sources[0].cited, true);
  });
});

describe('reading the chat at the start', () => {
  /** Readers over one stored chat that `ada` may read. */
  function readersOver(stored, files = []) {
    const reads = [];
    return {
      reads,
      readers: {
        readableChat: async ({ chatId, user }) =>
          chatId === 'chat-1' && user?.id === 'ada'
            ? { repository: { getMessages: async () => ({ messages: stored }) } }
            : null,
        listArtifacts: async () => ({ files }),
        readArtifact: async ({ artifact }) => {
          reads.push(artifact);
          return { text: `Text of ${artifact}` };
        }
      }
    };
  }

  it('reads the turns before the question that started the run, the sources and the files', async () => {
    const files = Array.from({ length: CHAT_LIMITS.artifactTexts + 1 }, (_, index) => ({
      id: `f${index}`,
      name: `file-${index}.md`,
      kind: 'document'
    }));
    const { readers, reads } = readersOver(
      [
        { role: 'user', content: 'What do rivers carry?' },
        {
          role: 'assistant',
          content: 'Water and sediment.',
          sources: { items: [{ id: 's', title: 'Rivers', cited: true }] }
        },
        { role: 'user', content: '@uwf_0123456789abcdef01234567 Summarise' }
      ],
      files
    );
    const chat = await readChatContext({ chatId: 'chat-1', user: ADA, readers });
    assert.deepEqual(chat.messages, [
      { role: 'user', text: 'What do rivers carry?' },
      { role: 'assistant', text: 'Water and sediment.' }
    ]);
    assert.deepEqual(
      chat.sources.map(source => source.title),
      ['Rivers']
    );
    assert.equal(chat.artifacts.length, files.length);
    assert.equal(chat.artifacts[0].text, 'Text of f0');
    assert.equal(chat.artifacts.at(-1).text, undefined);
    assert.equal(reads.length, CHAT_LIMITS.artifactTexts);
  });

  it('reads nothing stored of a chat the person may not read, only the turns given', async () => {
    const { readers } = readersOver([{ role: 'user', content: 'secret' }], [{ id: 'f' }]);
    const chat = await readChatContext({
      chatId: 'chat-1',
      user: { id: 'eve' },
      history: [{ role: 'user', content: 'Hello' }],
      readers
    });
    assert.deepEqual(chat, {
      messages: [{ role: 'user', text: 'Hello' }],
      sources: [],
      artifacts: []
    });
  });

  it('starts with empty parts when the chat cannot be read', async () => {
    const chat = await readChatContext({
      chatId: 'chat-1',
      user: ADA,
      readers: {
        readableChat: async () => {
          throw new Error('store down');
        },
        listArtifacts: async () => ({ files: [] }),
        readArtifact: async () => ({})
      }
    });
    assert.deepEqual(chat, { messages: [], sources: [], artifacts: [] });
  });
});

describe('the first Agent step reads the chat', () => {
  it('gives the first step of the conversation the parts of the chat that are not empty', () => {
    const values = chatValuesOf(SUMMARY, { chat: CHAT }, SUMMARY.steps[1]);
    assert.deepEqual(Object.keys(values), ['conversation', 'chatSources']);
    assert.deepEqual(values.conversation, CHAT.messages);
  });

  it('gives nothing outside a chat, to a later step, to a fresh step or by hand', () => {
    const later = { id: 'later', kind: 'agent-step', instructions: 'Shorter.' };
    const workflow = { ...SUMMARY, steps: [...SUMMARY.steps, later] };
    assert.deepEqual(chatValuesOf(workflow, { chat: EMPTY_CHAT }, SUMMARY.steps[1]), {});
    const answered = { chat: CHAT, steps: { summary: { output: { text: 'A summary' } } } };
    assert.deepEqual(chatValuesOf(workflow, answered, later), {});
    const fresh = { ...SUMMARY.steps[1], freshContext: true };
    assert.deepEqual(
      chatValuesOf({ ...SUMMARY, steps: [SUMMARY.steps[0], fresh] }, { chat: CHAT }, fresh),
      {}
    );
    const byHand = {
      ...SUMMARY,
      steps: [
        SUMMARY.steps[0],
        { ...SUMMARY.steps[1], variables: { sources: { ref: 'chat.sources' } } }
      ]
    };
    assert.deepEqual(chatValuesOf(byHand, { chat: CHAT }, byHand.steps[1]), {});
  });

  it('gives the chat to the first step that runs when a Branch skipped the one before', () => {
    const later = { id: 'later', kind: 'agent-step', instructions: 'Shorter.' };
    const workflow = { ...SUMMARY, steps: [...SUMMARY.steps, later] };
    const values = chatValuesOf(workflow, { chat: CHAT, steps: {} }, later);
    assert.deepEqual(Object.keys(values), ['conversation', 'chatSources']);
  });

  it('replays the chat with the first answer, so later steps see it too', () => {
    const later = { id: 'later', kind: 'agent-step', instructions: 'Shorter.' };
    const workflow = { ...SUMMARY, steps: [...SUMMARY.steps, later] };
    const scope = { chat: CHAT, steps: { summary: { output: { text: 'A summary' } } } };
    const transcript = transcriptOf(workflow, scope, later);
    assert.equal(transcript.length, 1);
    assert.deepEqual(transcript[0].values.conversation, CHAT.messages);
    const messages = stepMessages(
      { mode: 'segment', transcript, instructions: later.instructions, values: {} },
      'ihub-data-test'
    );
    assert.match(messages[1].content, /«conversation»/);
    assert.match(messages[1].content, /rivers carry/);
    assert.equal(messages[2].content, 'A summary');
  });

  it('reads the chat only for a workflow that can use it', () => {
    assert.equal(usesChat(SUMMARY), true);
    assert.equal(
      usesChat({
        schemaVersion: 2,
        steps: [
          { id: 'start', kind: 'start', inputs: {} },
          { id: 'one', kind: 'agent-step', instructions: 'x', freshContext: true }
        ]
      }),
      false
    );
  });

  it('keeps a value of the step that has the same name', async () => {
    const step = {
      ...SUMMARY.steps[1],
      variables: { conversation: { ref: 'input.notes' } }
    };
    const calls = [];
    const run = createAgentStep({
      runService: {
        async runSegment(runId, params) {
          calls.push(params);
          return { status: 'ok', text: 'Done' };
        }
      }
    });
    await run({
      step,
      scope: { input: { notes: 'mine' }, chat: CHAT },
      user: ADA,
      executionId: 'wf-exec-1',
      definition: { ...SUMMARY, steps: [SUMMARY.steps[0], step] }
    });
    assert.equal(calls[0].values.conversation, 'mine');
    assert.deepEqual(calls[0].values.chatSources, CHAT.sources);
  });
});

describe('a run started from a chat', () => {
  async function engineOver(t, seen) {
    const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-chat-'));
    const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
    await provider.initialize();
    t.after(async () => {
      await provider.shutdown();
      await fsp.rm(baseDir, { recursive: true, force: true });
    });
    const quiet = { debug() {}, info() {}, warn() {}, error() {} };
    const repository = new WorkflowStateRepository({
      documents: provider.documents,
      locks: provider.locks,
      logger: quiet
    });
    const agent = createAgentStep({
      runService: {
        async runSegment(runId, params) {
          seen.push(params.values);
          return { status: 'ok', text: 'A summary' };
        }
      }
    });
    const engine = new WorkflowEngineV2({
      stateManager: new StateManager({ repository }),
      definitions: new DefinitionStore({ documents: () => provider.documents }),
      stepStates: new StepStateStore({ documents: () => provider.documents }),
      jobs: async () => null,
      events: { emit: () => {} },
      ledger: { startRun: async () => {}, endRun: () => {}, append: () => {} },
      registry: () => ({ updateStatus: () => {} }),
      controller: async () => ({ startControllerRun: async () => {} }),
      executorFor: kind => (kind === 'agent-step' ? agent : executorFor(kind)),
      evidence: async () => {}
    });
    return { engine, repository };
  }

  it('keeps the chat read at the start and summarises its turns in one step', async t => {
    const seen = [];
    const { engine, repository } = await engineOver(t, seen);
    const started = await engine.start(SUMMARY, {}, { user: ADA, chatContext: CHAT });
    await engine.settled(started.executionId);
    const state = await repository.read(started.executionId);
    assert.equal(state.status, WorkflowStatus.COMPLETED, JSON.stringify(state.errors));
    assert.deepEqual(state.data._chat, CHAT);
    assert.deepEqual(seen[0].conversation, CHAT.messages);
  });

  it('never takes a chat the caller put into the start data', async t => {
    const seen = [];
    const { engine, repository } = await engineOver(t, seen);
    const started = await engine.start(SUMMARY, { _chat: CHAT }, { user: ADA });
    await engine.settled(started.executionId);
    const state = await repository.read(started.executionId);
    assert.equal(state.status, WorkflowStatus.COMPLETED, JSON.stringify(state.errors));
    assert.equal(state.data._chat, undefined);
    assert.deepEqual(seen[0], {});
  });
});
