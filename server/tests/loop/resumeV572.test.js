// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat that v5.7.2 left waiting goes on after the upgrade, exactly once.
 *
 * The chat documents are the fixtures in `server/tests/fixtures/chats-5.7.2/`,
 * in the shape v5.7.2 stored: a call held for an approval
 * (`toolApproval.pending`) and a call that stopped on a missing connection
 * (`pendingConnect`). The continuation runs through `ChatService.runTurn` on
 * the real `AgentLoop`, which now takes the one resume shape
 * (`resume: { messages, pendingCalls }`): the stored call runs once with its
 * stored arguments, the model goes on from its result, and a second answer
 * runs nothing.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ChatService from '../../services/chat/ChatService.js';
import { AgentLoop } from '../../services/loop/AgentLoop.js';
import { startTestStorage } from '../helpers/testStorage.js';
import { RunLog } from '../../services/loop/RunLog.js';
import { InteractionService } from '../../services/loop/InteractionService.js';
import { setEnvelopeDelivery } from '../../services/loop/RunStream.js';
import { routeEnvelope } from '../../sse.js';
import { settleChatApprovals } from '../../services/chat/chatToolApproval.js';
import {
  prepareConnectResume,
  resetResumeLimitForTests
} from '../../services/chat/chatConnectResume.js';
import { makeClient, sseResponse, MODELS } from './helpers/llmFixtures.js';
import { FilesystemStorageProvider } from '../../storage/providers/filesystem/index.js';
import { ChatRepository } from '../../services/chat/ChatRepository.js';
import installedIntegrationService from '../../services/integrations/InstalledIntegrationService.js';

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'chats-5.7.2'
);
const fixture = async name => JSON.parse(await fs.readFile(path.join(FIXTURES, name), 'utf8'));

// The installation the connect fixture's tool belongs to: a turn on the run
// service re-checks each call against it (`ToolRunner`, integration grant).
const installedOf = installedIntegrationService.get.bind(installedIntegrationService);
mock.method(installedIntegrationService, 'get', id =>
  id === 'jira' ? { id, enabled: true } : installedOf(id)
);

test.before(() => setEnvelopeDelivery(() => {}));
test.after(() => setEnvelopeDelivery(routeEnvelope));
test.beforeEach(() => resetResumeLimitForTests());

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
const USER = { id: 'u1', groups: ['users'], permissions: { integrations: ['*'] } };

function textTurn(content) {
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]'
  ];
}

function makeService(turns, runTool) {
  const script = [...turns];
  const requests = [];
  const { client } = makeClient({
    maxRetries: 0,
    transport: async request => {
      requests.push(request);
      const next = script.shift();
      if (!next) throw new Error(`script exhausted after ${requests.length} calls`);
      return sseResponse(next);
    }
  });
  const calls = [];
  const service = new ChatService({
    agentLoop: new AgentLoop({ llmClient: client, logger: silentLogger }),
    logInteraction: async () => {},
    runTool: async (toolId, params) => {
      calls.push({ toolId, params });
      return runTool(toolId, params);
    },
    telemetry: { recordChatCallStart: async () => ({}), recordChatCallEnd: async () => {} },
    runLog: { startRun: async () => ({}), endRun: () => {}, append: () => {} }
  });
  return { service, requests, calls };
}

async function chatStore(t) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-572-chats-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const repository = new ChatRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: silentLogger
  });
  t.after(async () => {
    await provider.shutdown();
    await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return repository;
}

/** A chat of the user with the fixture's fields, as v5.7.2 left it. */
async function storedChat(t, fields) {
  const repository = await chatStore(t);
  const chatId = `chat-572-${crypto.randomUUID().slice(0, 8)}`;
  await repository.ensureChat({
    chatId,
    ownerId: USER.id,
    identityMode: 'default',
    appId: 'app1',
    modelId: MODELS.openai.id
  });
  await repository.updateChat(chatId, fields);
  return { chatId, repository };
}

function turn(service, { chatId, tools, content, repository, ...rest }) {
  return service.runTurn({
    prep: {
      app: { id: 'app1' },
      model: MODELS.openai,
      llmMessages: [{ role: 'user', content }],
      tools,
      maxTokens: 256,
      llmOptions: {}
    },
    chatId,
    streaming: true,
    buildLogData: () => ({}),
    language: 'en',
    user: USER,
    getLocalizedError: async () => null,
    persistence: {
      repository,
      ownerId: USER.id,
      identityMode: 'default',
      content: '',
      silent: true
    },
    ...rest
  });
}

const GATED = {
  id: 'dangerous',
  name: 'dangerous',
  description: 'Changes something',
  parameters: { type: 'object', properties: { target: { type: 'string' } } },
  approval: 'always',
  approvalSource: 'tool',
  sideEffect: 'write',
  sideEffectSource: 'tool',
  dataFlow: 'external'
};

const JIRA_TOOL = {
  id: 'jira_search',
  name: 'jira_search',
  description: 'Search Jira',
  parameters: { type: 'object', properties: { jql: { type: 'string' } } },
  _integration: { instanceId: 'jira', instanceLabel: 'Jira', actionTitle: 'Search issues' }
};

test('a pending approval written by v5.7.2 is answered and its call runs once', async t => {
  const storage = await startTestStorage({ prefix: 'resume-572-approval-' });
  const runLog = new RunLog({ forceEnabled: true, getPlatformConfig: () => ({}) });
  const interactions = new InteractionService({ runLog });
  t.after(async () => {
    await interactions.stop?.();
    await runLog.stop();
    await storage.stop();
  });

  const { toolApproval } = await fixture('pending-approval.json');
  const { pending } = toolApproval;
  const { chatId, repository } = await storedChat(t, {});
  // The approval card v5.7.2 raised for the call, still pending.
  const interaction = await interactions.raise({
    runId: pending.runId,
    kind: 'approval',
    origin: 'tool',
    prompt: {
      message: 'Run dangerous?',
      inputType: 'confirm',
      displayData: { toolId: 'dangerous', args: pending.call.args }
    },
    policy: { timeoutMs: 60_000 },
    source: { chatId, toolCallId: pending.call.id, toolId: 'dangerous' }
  });
  await repository.updateChat(chatId, {
    toolApproval: { ...toolApproval, pending: { ...pending, interactionId: interaction.id } }
  });

  const answer = async () =>
    settleChatApprovals({
      chatId,
      user: USER,
      chat: await repository.getChat(chatId),
      lastMessage: {
        role: 'user',
        approvalResponse: { interactionId: interaction.id, decision: 'approve' }
      },
      repository,
      interactionService: interactions,
      authorizeInteraction: async () => true
    });
  const settled = await answer();
  assert.equal(settled.refusal, null);
  assert.equal(settled.resume.outcome, 'approved');

  const { service, requests, calls } = makeService([textTurn('ACME-12 was changed.')], () => ({
    ok: true
  }));
  const summary = await turn(service, {
    chatId,
    repository,
    tools: [GATED],
    content: 'Approved: dangerous',
    toolApproval: { grants: settled.grants, resume: settled.resume }
  });
  assert.equal(summary.status, 'completed');
  assert.equal(calls.length, 1, 'the stored call ran once');
  assert.equal(calls[0].toolId, 'dangerous');
  assert.equal(calls[0].params.target, 'ACME-12', 'with the stored arguments');
  assert.equal(requests.length, 1, 'the model was not asked to make the call again');
  const toolMessage = requests[0].body.messages.find(m => m.role === 'tool');
  assert.deepEqual(JSON.parse(toolMessage.content), { ok: true }, 'the result took its place');
  assert.equal(requests[0].body.messages[0].content, 'Please change ACME-12');

  assert.equal((await repository.getChat(chatId)).toolApproval?.pending ?? null, null);
  const again = await answer();
  assert.ok(again.refusal, 'a second answer continues nothing');
  assert.equal(again.resume, null);
});

test('a pending connect written by v5.7.2 runs its stored call once after the connect', async t => {
  const { pendingConnect } = await fixture('pending-connect.json');
  // v5.7.2 kept a record for 15 minutes: this one was written a minute ago.
  const createdAt = new Date(Date.now() - 60_000);
  const record = {
    ...pendingConnect,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + 15 * 60_000).toISOString()
  };
  const { chatId, repository } = await storedChat(t, { pendingConnect: record });

  const resume = async () => {
    const prepared = await prepareConnectResume({
      chatId,
      user: USER,
      appId: 'app1',
      chat: await repository.getChat(chatId),
      ownerId: USER.id,
      lastMessage: { connectResume: { id: record.id } },
      repository,
      isConnected: async () => true
    });
    if (prepared.refusal) return { refusal: prepared.refusal };
    return prepared.commit();
  };
  const committed = await resume();
  assert.equal(committed.refusal, null);

  const { service, requests, calls } = makeService(
    [textTurn('You have one open ticket: ACME-1.')],
    (_toolId, params) => ({ issues: [`ACME-1 for ${params.jql}`] })
  );
  const summary = await turn(service, {
    chatId,
    repository,
    tools: [JIRA_TOOL],
    content: 'What are my open tickets?',
    connectResume: committed.resume
  });
  assert.equal(summary.status, 'completed');
  assert.equal(calls.length, 1, 'the stored call ran once');
  assert.equal(calls[0].toolId, 'jira_search');
  assert.equal(calls[0].params.jql, 'assignee = currentUser()', 'with the stored arguments');
  assert.equal(requests.length, 1);
  const toolMessage = requests[0].body.messages.find(m => m.role === 'tool');
  assert.deepEqual(JSON.parse(toolMessage.content), {
    issues: ['ACME-1 for assignee = currentUser()']
  });

  const again = await resume();
  assert.ok(again.refusal, 'the record is used up');
});
