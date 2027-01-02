// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Consecutive turns of a chat start with the same bytes, so a model server with
 * a prefix cache reads only what is new. Four turns of a stored chat go through
 * the real path (history from the chat store, `RequestBuilder`, `PromptService`,
 * the knowledge planner over a local project, the vLLM adapter) and each prompt
 * is compared with the one before.
 *
 * Run: node --test server/tests/prompt-prefix-stability.test.js
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../configCache.js';
import { bootstrapStorage, getStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { resolveGroupInheritance } from '../utils/authorization.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { historyForPrompt } from '../services/chat/chatTurnStart.js';
import {
  hydrateHistoryForPrompt,
  prepareTurnFiles
} from '../services/chatFiles/ChatFileService.js';
import RequestBuilder from '../services/chat/RequestBuilder.js';
import { read as readChatFile } from '../tools/chatFiles.js';
import { processMessageTemplates } from '../serverHelpers.js';
import { ProjectRepository } from '../services/projects/ProjectRepository.js';
import { setTextReader } from '../services/knowledge/ItemTextService.js';
import { evictProjectIndex } from '../services/knowledge/LocalKnowledgeProvider.js';
import { shutdownSearchPool } from '../services/knowledge/searchPool.js';
import VLLMAdapter from '../adapters/vllm.js';
import { comparePrompts } from './helpers/promptPrefix.js';

const ADA = { id: 'user-ada', name: 'Ada', groups: ['authenticated'] };
const TEXTS = {};
let baseDir;
let repo;
let project;
let counter = 0;

const TOPICS = ['notice period', 'deposit', 'heating costs', 'subletting', 'repairs', 'pets'];

/** A handbook with one section per topic, padded so that the project does not fit. */
function handbook(topics) {
  return topics
    .map(
      topic =>
        `## About ${topic}\n\nThe rule for ${topic}: ${topic} is settled in writing. ` +
        'General remarks without a bearing on the question follow here. '.repeat(20)
    )
    .join('\n\n');
}

function textItem(id, name, text) {
  TEXTS[id] = text;
  return {
    id,
    kind: 'upload',
    name,
    ref: { contentType: 'text/markdown' },
    storage: 'text',
    pinned: false,
    status: 'ready',
    error: null,
    text: {
      blobKey: `${id}__v1`,
      bytes: text.length,
      chars: text.length,
      tokens: Math.ceil(text.length / 4),
      sha256: id,
      format: 'test',
      key: { provider: 'test', keyId: 'k', wrapped: 'x' },
      extractedAt: '2026-10-20T10:00:00Z',
      original: { contentType: 'text/markdown', bytes: text.length }
    },
    provenance: { origin: 'uploaded', by: { id: ADA.id, name: ADA.name } },
    createdAt: '2026-10-20T10:00:00Z',
    updatedAt: '2026-10-20T10:00:00Z'
  };
}

function setPlatform(projects = {}, { chats = {} } = {}) {
  configCache.setCacheEntry('config/platform.json', {
    chats: { enabled: true, ...chats },
    // Search on the event loop: the pool's threads would outlive the test.
    projects: { search: { threads: 0 }, ...projects }
  });
}

/** Run the turns of one chat and return the provider request of each. */
async function runTurns(turns, { app = {}, model = {}, projectId = null } = {}) {
  configCache.setCacheEntry('config/apps.json', [
    {
      id: 'chat',
      name: { en: 'Chat' },
      description: { en: 'Chat' },
      system: { en: 'You help.' },
      enabled: true,
      ...app
    }
  ]);
  const modelConfig = {
    id: 'm',
    modelId: 'served',
    name: 'M',
    provider: 'local',
    url: 'http://127.0.0.1:1/v1/chat/completions',
    enabled: true,
    default: true,
    contextWindow: 20000,
    supportsTools: 'auto',
    ...model
  };
  configCache.setCacheEntry('config/models.json', [modelConfig]);
  const chatId = `prefix-chat-${++counter}`;
  const repository = getChatRepository();
  await repository.ensureChat({ chatId, ownerId: ADA.id, appId: 'chat', title: 'Prefix' });
  const builder = new RequestBuilder();
  builder.apiKeyVerifier = { verifyApiKey: async () => ({ success: true, apiKey: 'k' }) };
  const bodies = [];
  for (const [index, turn] of turns.entries()) {
    const { messages: stored } = await repository.getMessages(chatId);
    const { promptMessage, attachments } = await prepareTurnFiles({
      chatId,
      ownerId: ADA.id,
      message: { role: 'user', ...turn.message }
    });
    const messages = [
      ...historyForPrompt(await hydrateHistoryForPrompt(chatId, stored)),
      promptMessage
    ];
    const prepared = await builder.prepareChatRequest({
      appId: 'chat',
      modelId: 'm',
      messages,
      language: 'en',
      processMessageTemplates,
      user: ADA,
      chatId,
      projectId
    });
    assert.equal(prepared.success, true, prepared.error?.message);
    const { body } = await VLLMAdapter.createCompletionRequest(
      prepared.data.model,
      prepared.data.llmMessages,
      'k',
      { tools: prepared.data.tools, stream: true, maxTokens: 500 }
    );
    bodies.push(body);
    await repository.appendMessage(chatId, {
      role: 'user',
      content: turn.message.content,
      clientMessageId: `u${index}`,
      ...(attachments.length ? { attachments } : {})
    });
    await repository.appendMessage(chatId, {
      role: 'assistant',
      content: turn.answer,
      runId: `run-${index}`,
      ...(turn.sources ? { sources: { items: turn.sources, queries: [] } } : {})
    });
  }
  return bodies;
}

const compareAll = bodies =>
  bodies.slice(1).map((body, index) => comparePrompts(bodies[index], body));

const report = (t, name, steps) =>
  steps.forEach((step, index) =>
    t.diagnostic(
      `${name} turn ${index + 1}->${index + 2}: ${step.sharedTokens} of ${step.beforeTokens} tokens kept` +
        ` (next prompt ${step.afterTokens})${step.brokenBy ? `, broken by ${step.brokenBy}` : ''}`
    )
  );

const ask = (content, answer = 'It is settled in writing.', extra = {}) => ({
  message: { content },
  answer,
  ...extra
});

const PROJECT_TURNS = [
  ask('What does the handbook say about the notice period and the deposit?'),
  ask('Which rule applies to heating costs in the handbook, please?'),
  ask('And the deposit?'),
  ask('What is the rule for subletting and for pets in the handbook?')
];

const systemOf = body => body.messages.find(message => message.role === 'system').content;
const usersOf = body =>
  body.messages.filter(message => message.role === 'user').map(message => message.content);

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-prompt-prefix-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  configCache.setCacheEntry('config/features.json', {
    chatPersistence: true,
    projects: true,
    userProjects: true
  });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: ['*'], projects: true }
        }
      }
    })
  );
  for (const name of ['workflows', 'agents', 'projects', 'tools']) {
    configCache.setCacheEntry(`config/${name}.json`, []);
  }
  setTextReader(async (_project, item) => {
    if (TEXTS[item.id] === undefined) throw new Error('no text');
    return TEXTS[item.id];
  });
  const { documents, blobs, locks } = getStorage();
  repo = new ProjectRepository({ documents, blobs, locks });
  project = await repo.createUser({ owner: ADA, content: { name: 'Tenancy' } });
  project = await repo.mutate(project.id, stored => ({
    ...stored,
    items: [
      textItem('itm_lease', 'Lease.md', handbook(TOPICS)),
      textItem('itm_other', 'Other.md', handbook(Array.from({ length: 60 }, (_, i) => `topic${i}`)))
    ]
  }));
});

beforeEach(() => setPlatform());

after(async () => {
  setTextReader(null);
  evictProjectIndex();
  await shutdownSearchPool();
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('a normal chat', () => {
  it('only ever appends to the prompt', async t => {
    const steps = compareAll(
      await runTurns([ask('Hello there'), ask('Tell me more'), ask('Why?'), ask('Thanks')])
    );
    report(t, 'chat', steps);
    assert.deepEqual(
      steps.map(step => step.appendOnly),
      [true, true, true]
    );
  });
});

describe('a chat with a file', () => {
  const file = {
    fileName: 'report.txt',
    name: 'report.txt',
    fileType: 'text/plain',
    type: 'document',
    content: 'Quarterly report. '.repeat(400)
  };

  it('changes once, when the tools that read chat files appear', async t => {
    const steps = compareAll(
      await runTurns([
        { message: { content: 'Summarize this', fileData: file }, answer: 'A report.' },
        ask('Tell me more'),
        ask('Why?'),
        ask('Thanks')
      ])
    );
    report(t, 'file', steps);
    assert.equal(steps[0].brokenBy, 'tools');
    assert.deepEqual(
      steps.slice(1).map(step => step.appendOnly),
      [true, true]
    );
  });
});

describe('a chat with a long file (maxFileTokens of the model)', () => {
  const content = handbook(
    Array.from({ length: 400 }, (_, i) => `clause${i} of the lease`)
  ).replace('The rule for clause231 of the lease:', 'The deposit for the garage is 450 euros.');
  const file = {
    fileName: 'lease.txt',
    name: 'lease.txt',
    fileType: 'text/plain',
    type: 'document',
    content
  };
  const turns = [
    {
      message: { content: 'How much is the deposit for the garage in euros?', fileData: file },
      answer: '450 euros.'
    },
    ask('How much is the garage deposit in euros?'),
    ask('Summarize the lease.')
  ];
  const model = { contextWindow: 400000, maxFileTokens: 20000 };

  it('sends the whole file without a limit', async () => {
    const [first] = await runTurns(turns.slice(0, 1), { model: { contextWindow: 400000 } });
    assert.ok(usersOf(first)[0].includes('clause399 of the lease is settled'));
    assert.ok(!usersOf(first)[0].includes('partial="true"'));
  });

  it('sends a part over the limit that the model can read on from, and only appends', async t => {
    setPlatform({}, { chats: { contextTools: { fromFirstTurn: true } } });
    const bodies = await runTurns(turns, { model });
    const [asked] = usersOf(bodies[0]);
    assert.ok(asked.includes('partial="true"'));
    assert.ok(asked.includes('The deposit for the garage is 450 euros.'));
    assert.ok(asked.length < 50000, `${asked.length} of ${content.length}`);
    const [, fileId] = asked.match(/<content [^>]*\bid="([^"]+)"/);
    const read = await readChatFile({ fileId, user: ADA, chatId: `prefix-chat-${counter}` });
    assert.ok(read.text.includes('clause0 of the lease is settled'), JSON.stringify(read));
    const steps = compareAll(bodies);
    report(t, 'long file', steps);
    assert.ok(steps.every(step => step.appendOnly));
    for (const body of bodies) assert.ok(JSON.stringify(body).length < 200000);
  });

  it('brings the tool that reads the rest on the first turn', async () => {
    setPlatform({}, {});
    const [first] = await runTurns(turns.slice(0, 1), { model });
    assert.ok(first.tools.some(tool => tool.function.name === 'chat_files_read'));
  });

  it('sends the whole file when the model could not read the rest', async () => {
    const [body] = await runTurns(turns.slice(0, 1), { model: { ...model, supportsTools: false } });
    assert.ok(!usersOf(body)[0].includes('partial="true"'));
    assert.ok(usersOf(body)[0].includes('clause399 of the lease is settled'));
  });
});

describe('a chat whose first answer found sources', () => {
  const sources = [
    {
      id: 'url:example.com/rome',
      provider: 'web',
      kind: 'page',
      title: 'Rome',
      url: 'https://example.com/rome',
      snippet: 'Rome was founded in 753 BC.'
    }
  ];
  const turns = [
    ask('Tell me about Rome', 'Rome is old.', { sources }),
    ask('Tell me more'),
    ask('Why?'),
    ask('Thanks')
  ];

  it('changes once by default, when the tools that read sources appear', async t => {
    const steps = compareAll(await runTurns(turns));
    report(t, 'sources', steps);
    assert.equal(steps[0].brokenBy, 'tools');
    assert.deepEqual(
      steps.slice(1).map(step => step.appendOnly),
      [true, true]
    );
  });

  it('never changes with the tools offered from the first turn', async t => {
    setPlatform({}, { chats: { contextTools: { fromFirstTurn: true } } });
    const bodies = await runTurns(turns);
    const steps = compareAll(bodies);
    report(t, 'sources, tools from the first turn', steps);
    assert.deepEqual(
      steps.map(step => step.appendOnly),
      [true, true, true]
    );
    assert.deepEqual(
      bodies[0].tools.map(tool => tool.function.name),
      [
        'chat_sources_list',
        'chat_sources_read',
        'chat_files_list',
        'chat_files_read',
        'chat_artifacts_list',
        'chat_artifacts_read'
      ]
    );
  });

  it('offers a model without tools none of them', async () => {
    setPlatform({}, { chats: { contextTools: { fromFirstTurn: true } } });
    const [body] = await runTurns(turns.slice(0, 1), { model: { supportsTools: 'none' } });
    assert.equal(body.tools, undefined);
  });
});

describe('a project chat that is searched', () => {
  it('by default changes the system prompt with every question', async t => {
    const bodies = await runTurns(PROJECT_TURNS, { projectId: project.id });
    const steps = compareAll(bodies);
    report(t, 'project, excerpts in the system prompt', steps);
    assert.ok(steps.every(step => step.brokenBy === 'system[0]'));
    assert.ok(bodies.every(body => systemOf(body).includes('excerpt="true"')));
    assert.ok(bodies.every(body => !JSON.stringify(body).includes('project-excerpts')));
  });

  it('keeps the excerpts in the system prompt for a link to a search by the question', async () => {
    setPlatform({ excerpts: { placement: 'message', maxSections: 2 } });
    const linkedTo = async ref => {
      const source = await repo.createUser({ owner: ADA, content: { name: 'Searches' } });
      const search = { ...textItem('itm_search', 'Search', handbook(['fees'])), ref };
      await repo.mutate(source.id, stored => ({
        ...stored,
        items: [{ ...search, kind: 'ifinder-query' }]
      }));
      const holder = await repo.createUser({ owner: ADA, content: { name: 'Links' } });
      const { text: _text, ...link } = textItem('itm_link', 'Search', '');
      await repo.mutate(holder.id, stored => ({
        ...stored,
        items: [
          ...project.items,
          {
            ...link,
            kind: 'project-item',
            storage: 'live',
            ref: { projectId: source.id, itemId: 'itm_search' }
          }
        ]
      }));
      return (await runTurns(PROJECT_TURNS.slice(0, 1), { projectId: holder.id }))[0];
    };
    assert.ok(systemOf(await linkedTo({})).includes('excerpt="true"'));
    assert.match(usersOf(await linkedTo({ query: 'fees' }))[0], /^<project-excerpts>/);
  });

  it('with the excerpts next to the questions only appends', async t => {
    setPlatform({ excerpts: { placement: 'message', maxSections: 2 } });
    const bodies = await runTurns(PROJECT_TURNS, { projectId: project.id });
    const steps = compareAll(bodies);
    report(t, 'project, excerpts next to the questions', steps);
    assert.deepEqual(
      steps.map(step => step.appendOnly),
      [true, true, true]
    );
    const last = bodies.at(-1);
    assert.ok(!systemOf(last).includes('excerpt="true"'));
    assert.match(systemOf(last), /a user message can start with a <project-excerpts> block/);
    const users = usersOf(last);
    assert.match(users[0], /^<project-excerpts>\n/);
    assert.match(users[0], /<document id="itm_lease" name="Lease\.md" project="[^"]+">/);
    assert.match(users[0], /<section id="about-notice-period"/);
    assert.ok(
      users[0].endsWith(
        '</project-excerpts>\n\nWhat does the handbook say about the notice period and the deposit?'
      )
    );
    // "And the deposit?" asks for what the first message shows already.
    assert.match(users[2], /No new sections for this question|match this question too/);
    assert.equal(last.messages[1]._projectExcerpts, undefined, 'the mark stays in iHub');
    // No section stands in the prompt twice.
    const ids = users.join('\n').match(/<section id="[^"]+"/g);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('drops all older excerpts at once when they fill their room, then is stable again', async t => {
    setPlatform({ excerpts: { placement: 'message', maxSections: 2 } });
    const turns = Array.from({ length: 8 }, (_, i) =>
      ask(`What is the rule for topic${i * 2} and for topic${i * 2 + 1} please?`)
    );
    const bodies = await runTurns(turns, {
      projectId: project.id,
      model: { contextWindow: 9000 }
    });
    const steps = compareAll(bodies);
    report(t, 'project, small window', steps);
    const breaks = steps.filter(step => !step.appendOnly);
    assert.ok(breaks.length >= 1 && breaks.length <= 3, `${breaks.length} changes in 7 steps`);
    const broken = steps.findIndex(step => !step.appendOnly);
    const users = usersOf(bodies[broken + 1]);
    assert.ok(users.slice(0, -1).every(text => !text.includes('<project-excerpts>')));
    assert.match(users.at(-1), /<section /);
    assert.equal(steps[broken + 1].appendOnly, true);
  });
});
