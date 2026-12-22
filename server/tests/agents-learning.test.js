// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Agents that learn from their runs (`services/agents/learningJob.js`, feature
 * `agentLearning`): the job reads finished runs, skips tainted chats, reads
 * no words of other people's runs, counts a lesson until it was seen in
 * enough runs (or once when critical), lets what is not seen again fade, and
 * changes the agent only when its owner approves.
 *
 * Run: node --test server/tests/agents-learning.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-learning-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { default: registerAgentRoutes } = await import('../routes/agents.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { default: llmClient } = await import('../services/loop/LLMClient.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { getAgentChatIndex } = await import('../services/agents/agentChats.js');
const { getAgentMemoryStore } = await import('../services/agents/agentMemory.js');
const { getAgentLessonStore, withAgentLearningLock } =
  await import('../services/agents/agentLessons.js');
const { deleteAgentWithData } = await import('../services/agents/agentDeletion.js');
const learning = await import('../services/agents/learningJob.js');
const { settleAgentRun } = await import('../services/agents/agentRunEnd.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');

const { collectRuns, mergeFindings, parseFindings, runLearningPass, runNightlyLearning } = learning;

const ADA = { id: 'user-ada', name: 'Ada Lovelace', groups: ['authenticated'] };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated'] };
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-21T12:00:00.000Z');

function captureRoutes(register) {
  const routes = [];
  const record =
    method =>
    (routePath, ...handlers) =>
      routes.push({ method, routePath, handlers });
  register({
    get: record('get'),
    post: record('post'),
    put: record('put'),
    patch: record('patch'),
    delete: record('delete'),
    use: () => {}
  });
  return routes;
}

const routes = captureRoutes(registerAgentRoutes);

function handlersFor(method, suffix) {
  const found = routes.find(entry => entry.method === method && entry.routePath.endsWith(suffix));
  assert.ok(found, `${method.toUpperCase()} ${suffix} must be registered`);
  return found.handlers;
}

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.end = () => res;
  res.send = value => {
    res.body = value;
    return res;
  };
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  return res;
}

async function drive(handlers, { params = {}, body = {}, user } = {}) {
  const req = {
    params,
    query: {},
    body,
    headers: {},
    user: user ? { ...user, groups: [...(user.groups || [])] } : undefined,
    ip: '127.0.0.1',
    method: 'GET',
    url: '/'
  };
  const res = makeResponse();
  for (const handler of handlers) {
    let advanced = false;
    try {
      await handler(req, res, error => {
        if (error) throw error;
        advanced = true;
      });
    } catch (error) {
      errorHandler(error, req, res, () => {});
      break;
    }
    if (!advanced) break;
  }
  return res;
}

const route = {
  create: handlersFor('post', '/api/agents'),
  update: handlersFor('patch', '/api/agents/:agentId'),
  lessons: handlersFor('get', '/api/agents/:agentId/lessons'),
  collect: handlersFor('post', '/api/agents/:agentId/lessons/_collect'),
  approve: handlersFor('post', '/api/agents/:agentId/lessons/:lessonId/_approve'),
  reject: handlersFor('post', '/api/agents/:agentId/lessons/:lessonId/_reject')
};

let platform;

async function newAgent(user = ADA, extra = {}) {
  const res = await drive(route.create, {
    user,
    body: { name: 'Weekly report', goal: 'Summarise my week', model: 'house-model', ...extra }
  });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return res.body;
}

async function turnLearningOn(agent, user = ADA) {
  const res = await drive(route.update, {
    user,
    params: { agentId: agent.id },
    body: { learning: { enabled: true } }
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body;
}

/** An ended run of an agent in the chat index. */
async function endedRun(agentId, chatId, { ownerId = ADA.id, at, ...fields } = {}) {
  await getAgentChatIndex().upsert(agentId, chatId, {
    ownerId,
    kind: 'conversation',
    title: 'Run',
    endState: 'needs_attention',
    reason: 'needs_input',
    result: 'Could not tell which quarter was meant.',
    action: 'Say which quarter.',
    endedAt: new Date(at ?? NOW - DAY).toISOString(),
    ...fields
  });
}

/** A model client that answers what `answer(messages)` returns. */
function fakeLlm(answer) {
  const calls = [];
  return {
    calls,
    async complete(params) {
      calls.push(params);
      return { content: JSON.stringify(answer(params.messages, calls.length)) };
    }
  };
}

const fakeChats = messagesByChat => ({
  async getMessages(chatId) {
    return { messages: messagesByChat[chatId] || [] };
  }
});

before(async () => {
  const users = {};
  for (const user of [ADA, GRACE]) {
    users[user.id] = { id: user.id, username: user.id, name: user.name, active: true };
  }
  fsSync.mkdirSync(path.join(baseDir, 'contents', 'config'), { recursive: true });
  fsSync.writeFileSync(
    path.join(baseDir, 'contents', 'config', 'users.json'),
    JSON.stringify({ users })
  );
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  platform = { defaultLanguage: 'en', aiAcknowledgement: { enabled: false } };
  configCache.setCacheEntry('config/platform.json', platform);
  configCache.setCacheEntry('config/models.json', [
    {
      id: 'house-model',
      enabled: true,
      modelType: 'chat',
      default: true,
      contextWindow: 8000,
      maxOutputTokens: 2000
    }
  ]);
});

after(async () => {
  await shutdownStorageBootstrap();
  await flushAuditLog();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  configCache.setCacheEntry('config/features.json', { agents: true, agentLearning: true });
  configCache.setCacheEntry('config/platform.json', platform);
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: [], models: ['house-model'], agents: true }
        },
        anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
      }
    })
  );
});

describe('agent learning: what the model answers', () => {
  it('reads lessons from JSON, also fenced, and drops what is not one', () => {
    const findings = parseFindings(
      '```json\n{"lessons":[{"kind":"instruction","text":"Ask which quarter is meant.","runs":["r1"],"critical":false},' +
        '{"kind":"other","text":"x","runs":[],"critical":false},' +
        '{"kind":"memory","text":"","match":"lsn_0000000000000001","runs":["r2"],"critical":true}]}\n```'
    );
    assert.equal(findings.length, 2);
    assert.deepEqual(findings[0], {
      match: null,
      kind: 'instruction',
      text: 'Ask which quarter is meant.',
      why: '',
      critical: false,
      runs: ['r1']
    });
    assert.equal(findings[1].match, 'lsn_0000000000000001');
    assert.deepEqual(parseFindings('no json here'), []);
    assert.deepEqual(parseFindings('{"lessons": "nope"}'), []);
  });
});

describe('agent learning: counting', () => {
  const run = (ref, daysAgo, own = true) => ({
    ref,
    chatId: `chat-${ref}`,
    endedAt: new Date(NOW - daysAgo * DAY).toISOString(),
    own
  });
  let next = 0;
  const newId = () => `lsn_${String(++next).padStart(16, '0')}`;
  const settings = { agentId: 'agt_x', now: NOW, minRuns: 3, windowDays: 30, newId };

  it('keeps a lesson seen once as a candidate, and proposes it on the third run', () => {
    const first = mergeFindings({
      ...settings,
      lessons: [],
      findings: [
        { kind: 'instruction', text: 'Ask which quarter.', runs: ['r1'], critical: false }
      ],
      runs: [run('r1', 3)]
    });
    assert.equal(first.lessons.length, 1);
    assert.equal(first.lessons[0].status, 'candidate');
    assert.deepEqual(first.proposed, []);
    const id = first.lessons[0].id;

    const second = mergeFindings({
      ...settings,
      lessons: first.lessons,
      findings: [{ kind: 'instruction', match: id, text: '', runs: ['r1', 'r2'], critical: false }],
      runs: [run('r1', 2), run('r2', 1)]
    });
    assert.equal(second.lessons[0].evidence.length, 3);
    assert.deepEqual(second.proposed, [id]);
    assert.equal(second.lessons[0].status, 'proposed');
  });

  it('proposes a critical lesson at once', () => {
    const merged = mergeFindings({
      ...settings,
      lessons: [],
      findings: [
        { kind: 'instruction', text: 'Never mail customers.', runs: ['r1'], critical: true }
      ],
      runs: [run('r1', 1)]
    });
    assert.equal(merged.lessons[0].status, 'proposed');
    assert.equal(merged.proposed.length, 1);
  });

  it('counts the same run once, and ignores refs the pass did not read', () => {
    const merged = mergeFindings({
      ...settings,
      lessons: [],
      findings: [
        {
          kind: 'memory',
          text: 'Reports go to finance.',
          runs: ['r1', 'r1', 'r9'],
          critical: false
        }
      ],
      runs: [run('r1', 1)]
    });
    assert.equal(merged.lessons[0].evidence.length, 1);
    const none = mergeFindings({
      ...settings,
      lessons: [],
      findings: [{ kind: 'memory', text: 'Made up.', runs: ['r9'], critical: false }],
      runs: [run('r1', 1)]
    });
    assert.equal(none.lessons.length, 0, 'a lesson needs a run that shows it');
  });

  it('lets a candidate not seen within the window fade out', () => {
    const old = {
      id: 'lsn_00000000000000aa',
      agentId: 'agt_x',
      kind: 'instruction',
      text: 'Old.',
      status: 'candidate',
      evidence: [{ chatId: 'c', endedAt: new Date(NOW - 40 * DAY).toISOString(), own: true }]
    };
    const merged = mergeFindings({ ...settings, lessons: [old], findings: [], runs: [] });
    assert.deepEqual(merged.removed, [old.id]);
    assert.equal(merged.lessons.length, 0);
  });

  it('brings a rejected lesson back only with enough runs it was not rejected on', () => {
    const at = d => new Date(NOW - d * DAY).toISOString();
    const rejected = {
      id: 'lsn_00000000000000bb',
      agentId: 'agt_x',
      kind: 'instruction',
      text: 'Ask first.',
      status: 'rejected',
      evidence: [
        { chatId: 'a', endedAt: at(5), own: true },
        { chatId: 'b', endedAt: at(4), own: true },
        { chatId: 'c', endedAt: at(3), own: true }
      ],
      rejectedEvidence: [`a@${at(5)}`, `b@${at(4)}`, `c@${at(3)}`]
    };
    const twoMore = mergeFindings({
      ...settings,
      lessons: [rejected],
      findings: [
        { kind: 'instruction', match: rejected.id, text: '', runs: ['r1', 'r2'], critical: true }
      ],
      runs: [run('r1', 2), run('r2', 1)]
    });
    assert.equal(twoMore.lessons[0].status, 'rejected', 'not even a critical one comes back early');
    const third = mergeFindings({
      ...settings,
      lessons: twoMore.lessons,
      findings: [
        { kind: 'instruction', match: rejected.id, text: '', runs: ['r3'], critical: false }
      ],
      runs: [run('r3', 0.5)]
    });
    assert.equal(third.lessons[0].status, 'proposed');
  });

  it('adds nothing to an approved lesson', () => {
    const approved = {
      id: 'lsn_00000000000000cc',
      agentId: 'agt_x',
      kind: 'memory',
      text: 'Done.',
      status: 'approved',
      evidence: []
    };
    const merged = mergeFindings({
      ...settings,
      lessons: [approved],
      findings: [{ kind: 'memory', match: approved.id, text: '', runs: ['r1'], critical: false }],
      runs: [run('r1', 1)]
    });
    assert.equal(merged.changed.size, 0);
    assert.deepEqual(merged.lessons[0].evidence, []);
  });
});

describe('agent learning: which runs are read', () => {
  it('skips tainted chats and old runs, and reads no words of other people', async () => {
    const agent = await newAgent();
    await endedRun(agent.id, 'chat-own');
    await endedRun(agent.id, 'chat-tainted', { tainted: true });
    await endedRun(agent.id, 'chat-old', { at: NOW - 40 * DAY });
    await endedRun(agent.id, 'chat-grace', { ownerId: GRACE.id });
    await getAgentChatIndex().upsert(agent.id, 'chat-open', { ownerId: ADA.id, title: 'Open' });
    const runs = await collectRuns(agent, {
      since: 0,
      now: NOW,
      windowDays: 30,
      ownerIds: [ADA.id],
      chats: fakeChats({
        'chat-own': [
          { role: 'user', content: 'Build the report' },
          { role: 'assistant', content: 'Which quarter?' },
          { role: 'user', content: [{ type: 'text', text: 'No, always the last quarter.' }] }
        ],
        'chat-grace': [{ role: 'user', content: 'Grace wrote this' }]
      })
    });
    assert.deepEqual(runs.map(run => run.chatId).sort(), ['chat-grace', 'chat-own']);
    const own = runs.find(run => run.chatId === 'chat-own');
    assert.deepEqual(own.messages, ['Build the report', 'No, always the last quarter.']);
    assert.match(own.result, /quarter/);
    const grace = runs.find(run => run.chatId === 'chat-grace');
    assert.equal(grace.own, false);
    assert.equal(grace.messages, undefined);
    assert.equal(grace.result, undefined);
    assert.doesNotMatch(
      JSON.stringify(learning.learningMessages(agent, [], runs)),
      /Grace wrote this/
    );
  });

  it("goes by the chat's own mark, and skips an entry it cannot vouch for", async () => {
    const agent = await newAgent();
    await endedRun(agent.id, 'mark-clean');
    await endedRun(agent.id, 'mark-tainted');
    await endedRun(agent.id, 'mark-gone');
    const stored = {
      'mark-clean': { id: 'mark-clean' },
      'mark-tainted': { id: 'mark-tainted', taintedAt: new Date(NOW - DAY).toISOString() }
    };
    const chats = {
      ...fakeChats({}),
      async getChat(chatId) {
        return stored[chatId] || null;
      }
    };
    const window = { since: 0, now: NOW, windowDays: 30, ownerIds: [ADA.id] };
    const runs = await collectRuns(agent, { ...window, chats });
    assert.deepEqual(
      runs.map(run => run.chatId),
      ['mark-clean'],
      'the index says untainted, the chat says otherwise'
    );

    const legacy = { ...(await getAgentChatIndex().get(agent.id, 'mark-clean')) };
    delete legacy.tainted;
    const noRepo = await collectRuns(agent, {
      ...window,
      index: { list: async () => [{ ...legacy, chatId: 'legacy-unknown' }] },
      chats: fakeChats({})
    });
    assert.deepEqual(noRepo, [], 'no flag and no chat to read: skipped');
  });

  it('marks the chat tainted for good once a tainted run ended in it', async () => {
    const agent = await newAgent();
    const chat = {
      id: 'chat-mixed',
      ownerId: ADA.id,
      agent: { id: agent.id, version: 1, kind: 'conversation' }
    };
    const index = getAgentChatIndex();
    await settleAgentRun(
      { chat, runId: 'run-1', status: 'success', content: 'Read the page.', tainted: true },
      { index, textIndex: { put: async () => {} } }
    );
    await settleAgentRun(
      { chat, runId: 'run-2', status: 'success', content: 'Later.', tainted: false },
      { index, textIndex: { put: async () => {} } }
    );
    assert.equal((await index.get(agent.id, 'chat-mixed')).tainted, true);
  });
});

describe('agent learning: a pass', () => {
  it('proposes a lesson on the third run, on the owner quota, and remembers where it stopped', async () => {
    const agent = await turnLearningOn(await newAgent());
    const store = getAgentLessonStore();
    let lessonId = null;
    const llm = fakeLlm(messages => {
      const runs = JSON.parse(messages[1].content.match(/<runs>\n([\s\S]*)\n<\/runs>/)[1]);
      return {
        lessons: [
          {
            kind: 'instruction',
            match: lessonId,
            text: 'Ask which quarter is meant before you build a report.',
            why: 'The person had to say the quarter.',
            critical: false,
            runs: runs.map(run => run.ref)
          }
        ]
      };
    });
    const deps = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    await endedRun(agent.id, 'p-1', { at: NOW - 3 * DAY });
    const first = await runLearningPass(agent, { user: ADA, now: NOW - 3 * DAY + 1000 }, deps);
    assert.equal(first.outcome, 'nothing_found');
    lessonId = (await store.list(agent.id))[0].id;
    assert.equal(llm.calls[0].options.user.id, ADA.id);
    assert.equal(llm.calls[0].telemetry.autoRun, false);

    const idle = await runLearningPass(agent, { user: ADA, now: NOW - 2 * DAY }, deps);
    assert.equal(idle.outcome, 'no_runs', 'a run read once is not read again');
    assert.equal(llm.calls.length, 1, 'no model call without new runs');

    await endedRun(agent.id, 'p-2', { at: NOW - DAY });
    await endedRun(agent.id, 'p-3', { at: NOW - DAY + 1000 });
    const third = await runLearningPass(agent, { user: ADA, now: NOW }, deps);
    assert.equal(third.outcome, 'proposed');
    const [lesson] = await store.list(agent.id);
    assert.equal(lesson.status, 'proposed');
    assert.equal(lesson.evidence.length, 3);
    assert.equal((await store.getState(agent.id)).lastPassAt, new Date(NOW).toISOString());
  });

  it('learns how to work, never a fact: a memory note from the model is dropped', async () => {
    const agent = await turnLearningOn(await newAgent());
    const llm = fakeLlm(() => ({
      lessons: [
        { kind: 'instruction', text: 'Ask before you send.', runs: ['r1'], critical: true },
        { kind: 'memory', text: 'Reports go to finance.', runs: ['r1'], critical: true }
      ]
    }));
    const deps = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    await endedRun(agent.id, 'fact-1');
    const result = await runLearningPass(agent, { user: ADA, now: NOW }, deps);
    assert.equal(result.outcome, 'proposed');
    const lessons = await getAgentLessonStore().list(agent.id);
    assert.deepEqual(
      lessons.map(lesson => [lesson.kind, lesson.text]),
      [['instruction', 'Ask before you send.']]
    );
    const system = llm.calls[0].messages[0].content;
    assert.match(system, /never a fact/);
    assert.ok(!/Kind "memory"/.test(system), 'the model is not offered memory notes');
    assert.deepEqual(
      llm.calls[0].options.responseSchema.properties.lessons.items.properties.kind.enum,
      ['instruction']
    );
    await deleteAgentWithData(agent, {});
  });

  it('does not raise a memory lesson from an earlier release through an instruction that matches it', async () => {
    const agent = await turnLearningOn(await newAgent());
    const old = {
      id: 'lsn_0123456789abcdef',
      agentId: agent.id,
      kind: 'memory',
      text: 'Reports go to finance.',
      why: 'Seen once.',
      critical: false,
      status: 'candidate',
      evidence: [{ chatId: 'old-1', endedAt: new Date(NOW - DAY).toISOString(), own: true }],
      lastSeenAt: new Date(NOW - DAY).toISOString()
    };
    await getAgentLessonStore().put(old);
    const llm = fakeLlm(() => ({
      lessons: [{ kind: 'instruction', match: old.id, text: 'x', runs: ['r1'], critical: true }]
    }));
    const deps = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    await endedRun(agent.id, 'legacy-1');
    await runLearningPass(agent, { user: ADA, now: NOW }, deps);
    const after = await getAgentLessonStore().get(agent.id, old.id);
    assert.equal(after.status, 'candidate', 'an old fact is not proposed');
    assert.equal(after.evidence.length, 1);
    await deleteAgentWithData(agent, {});
  });

  it('keeps a lesson the owner decided while the model was answering', async () => {
    const agent = await turnLearningOn(await newAgent());
    const store = getAgentLessonStore();
    const lesson = {
      id: 'lsn_dec1ded00000000a',
      agentId: agent.id,
      kind: 'instruction',
      text: 'Ask which quarter.',
      why: 'Seen before.',
      critical: false,
      status: 'proposed',
      evidence: [{ chatId: 'd-0', endedAt: new Date(NOW - 2 * DAY).toISOString(), own: true }],
      lastSeenAt: new Date(NOW - 2 * DAY).toISOString()
    };
    await store.put(lesson);
    await endedRun(agent.id, 'd-1');
    const llm = fakeLlm(() => ({
      lessons: [
        {
          kind: 'instruction',
          match: lesson.id,
          text: lesson.text,
          why: 'Seen again.',
          critical: false,
          runs: ['r1']
        }
      ]
    }));
    const complete = llm.complete;
    llm.complete = async params => {
      await store.put({ ...(await store.get(agent.id, lesson.id)), status: 'approved' });
      return complete(params);
    };
    const deps = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    await runLearningPass(agent, { user: ADA, now: NOW }, deps);
    assert.equal(llm.calls.length, 1);
    const stored = await store.get(agent.id, lesson.id);
    assert.equal(stored?.status, 'approved', 'not written back as proposed');
    assert.equal(stored.evidence.length, 1, "this pass's copy is not stored");
  });

  it('keeps a decision that lands after the pass read the lesson, also against a removal', async () => {
    const agent = await turnLearningOn(await newAgent());
    const store = getAgentLessonStore();
    const lesson = {
      id: 'lsn_dec1ded00000000b',
      agentId: agent.id,
      kind: 'instruction',
      text: 'Ask which quarter.',
      why: 'Seen before.',
      critical: false,
      status: 'proposed',
      evidence: [{ chatId: 'e-0', endedAt: new Date(NOW - 2 * DAY).toISOString(), own: true }],
      lastSeenAt: new Date(NOW - 2 * DAY).toISOString()
    };
    await store.put(lesson);
    await endedRun(agent.id, 'e-1');
    const llm = fakeLlm(() => ({
      lessons: [
        {
          kind: 'instruction',
          match: lesson.id,
          text: lesson.text,
          why: 'Seen again.',
          critical: false,
          runs: ['r1']
        }
      ]
    }));
    // The pass passed its lease checks and read the lesson; it stalls, and a
    // worker that took the lease over records the owner's decision.
    const original = store.putIfUnchanged;
    store.putIfUnchanged = async function (doc, etag) {
      await store.put({ ...(await store.get(agent.id, lesson.id)), status: 'approved' });
      return original.call(this, doc, etag);
    };
    try {
      const deps = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
      await runLearningPass(agent, { user: ADA, now: NOW }, deps);
    } finally {
      store.putIfUnchanged = original;
    }
    const stored = await store.get(agent.id, lesson.id);
    assert.equal(stored?.status, 'approved', 'the stale write is refused');
    assert.equal(stored.evidence.length, 1);

    // A removal is conditional the same way.
    const old = { ...lesson, id: 'lsn_dec1ded00000000c', status: 'proposed' };
    await store.put(old);
    const { etag } = await store.getVersioned(agent.id, old.id);
    await store.put({ ...old, status: 'approved' });
    assert.equal(await store.removeIfUnchanged(agent.id, old.id, etag), false);
    assert.equal((await store.get(agent.id, old.id))?.status, 'approved');
    // Room for the agents of the later tests (a person has at most 20).
    await deleteAgentWithData(agent, {});
  });

  it('asks for every key of a lesson, as strict structured outputs require', () => {
    const item = learning.LEARNING_ANSWER_SCHEMA.properties.lessons.items;
    assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort());
  });

  it('runs one pass of an agent at a time', async () => {
    const agent = await turnLearningOn(await newAgent());
    await endedRun(agent.id, 'b-1');
    let release;
    const gate = new Promise(resolve => (release = resolve));
    const llm = {
      async complete() {
        await gate;
        return { content: '{"lessons":[]}' };
      }
    };
    const deps = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    const firstPass = runLearningPass(agent, { user: ADA, now: NOW }, deps);
    await assert.rejects(runLearningPass(agent, { user: ADA, now: NOW }, deps), {
      code: 'LEARNING_BUSY'
    });
    release();
    assert.equal((await firstPass).outcome, 'nothing_found');
  });

  it("refuses a pass while another worker holds the agent's pass", async () => {
    const agent = await turnLearningOn(await newAgent());
    const deps = { model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    let release;
    const held = withAgentLearningLock(
      'pass',
      agent.id,
      () => new Promise(resolve => (release = resolve))
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    await assert.rejects(runLearningPass(agent, { user: ADA, now: NOW }, deps), {
      code: 'LEARNING_BUSY'
    });
    release();
    await held;
  });

  it('writes nothing once another worker took the pass over', async () => {
    const agent = await turnLearningOn(await newAgent());
    await endedRun(agent.id, 'stalled-1');
    const llm = {
      async complete() {
        return {
          content: JSON.stringify({
            lessons: [{ kind: 'instruction', text: 'Never mail.', runs: ['r1'], critical: true }]
          })
        };
      }
    };
    const deps = {
      llm,
      model: { id: 'house-model' },
      ownerIds: [ADA.id],
      chats: fakeChats({}),
      // This worker stalled past its lease, and another one holds it now.
      passLease: { isCurrent: async () => false }
    };
    const result = await runLearningPass(agent, { user: ADA, now: NOW }, deps);
    assert.equal(result.outcome, 'failed');
    assert.deepEqual(await getAgentLessonStore().list(agent.id), []);
  });

  it('stops writing once the lease is lost midway, and never moves the watermark back', async () => {
    const agent = await turnLearningOn(await newAgent());
    await endedRun(agent.id, 'midway-1');
    const store = getAgentLessonStore();
    let checks = 0;
    const llm = fakeLlm(() => ({
      lessons: [
        { kind: 'instruction', text: 'Never mail.', runs: ['r1'], critical: true },
        { kind: 'memory', text: 'Ask first.', runs: ['r1'], critical: true }
      ]
    }));
    const base = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    // Current for the checks before the first write, lost before the second.
    const lost = { ...base, passLease: { isCurrent: async () => (checks += 1) <= 2 } };
    assert.equal((await runLearningPass(agent, { user: ADA, now: NOW }, lost)).outcome, 'failed');
    assert.ok((await store.list(agent.id)).length <= 1, 'no write after the lease was lost');
    assert.equal((await store.getState(agent.id)).lastPassAt ?? null, null);

    // Lost while a lesson is read: the write after that read does not happen.
    let current = true;
    const getVersioned = store.getVersioned;
    store.getVersioned = async function (...args) {
      const read = await getVersioned.apply(this, args);
      current = false;
      return read;
    };
    const duringRead = { ...base, passLease: { isCurrent: async () => current } };
    try {
      const before = (await store.list(agent.id)).length;
      await runLearningPass(agent, { user: ADA, now: NOW }, duringRead);
      assert.equal((await store.list(agent.id)).length, before, 'no write after the read');
    } finally {
      store.getVersioned = getVersioned;
    }
    assert.equal((await store.getState(agent.id)).lastPassAt ?? null, null);

    // A newer pass finished while this one asked its model.
    const later = new Date(NOW + DAY).toISOString();
    const complete = llm.complete;
    llm.complete = async params => {
      await store.putState(agent.id, { lastPassAt: later });
      return complete(params);
    };
    await runLearningPass(agent, { user: ADA, now: NOW }, base);
    assert.equal((await store.getState(agent.id)).lastPassAt, later);
    await deleteAgentWithData(agent, {});
  });

  it('writes nothing for an agent deleted while the model was asked', async () => {
    const agent = await turnLearningOn(await newAgent());
    await endedRun(agent.id, 'gone-1');
    const llm = {
      async complete() {
        await deleteAgentWithData(agent, {});
        return {
          content: JSON.stringify({
            lessons: [{ kind: 'instruction', text: 'Never mail.', runs: ['r1'], critical: true }]
          })
        };
      }
    };
    const deps = { llm, model: { id: 'house-model' }, ownerIds: [ADA.id], chats: fakeChats({}) };
    const result = await runLearningPass(agent, { user: ADA, now: NOW }, deps);
    assert.equal(result.outcome, 'failed');
    assert.deepEqual(await getAgentLessonStore().list(agent.id), []);
    assert.equal((await getAgentLessonStore().getState(agent.id)).lastPassAt ?? null, null);
  });

  it('nightly: only agents with learning on and an owner it can resolve', async () => {
    const on = await turnLearningOn(await newAgent(GRACE), GRACE);
    await newAgent(GRACE);
    const passed = [];
    const result = await runNightlyLearning({
      runPass: async agent => passed.push(agent.id)
    });
    assert.ok(passed.includes(on.id));
    assert.ok(result.agents >= 1);
    const repo = getAgentRepository();
    for (const agent of await repo.listLearning()) {
      assert.equal(agent.content.learning.enabled, true);
    }
    configCache.setCacheEntry('config/features.json', { agents: true, agentLearning: false });
    const off = await runNightlyLearning({ runPass: async () => assert.fail('feature is off') });
    assert.equal(off.passes, 0);
  });
});

describe('agent learning: the owner decides', () => {
  async function proposed(agent, kind, text) {
    const lesson = {
      id: `lsn_${Math.random().toString(16).slice(2, 10).padEnd(16, '0')}`,
      agentId: agent.id,
      kind,
      text,
      why: 'Seen in three runs.',
      critical: false,
      status: 'proposed',
      evidence: [
        { chatId: 'own-1', endedAt: new Date(NOW - DAY).toISOString(), own: true },
        { chatId: 'theirs-1', endedAt: new Date(NOW - DAY).toISOString(), own: false }
      ],
      lastSeenAt: new Date().toISOString()
    };
    await getAgentLessonStore().put(lesson);
    return lesson;
  }

  it('lists proposals for the owner only, with links to own runs and a count of the others', async () => {
    const agent = await turnLearningOn(await newAgent());
    const lesson = await proposed(agent, 'instruction', 'Ask which quarter.');
    const res = await drive(route.lessons, { user: ADA, params: { agentId: agent.id } });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.learning.enabled, true);
    const item = res.body.items.find(entry => entry.id === lesson.id);
    assert.deepEqual(
      item.ownRuns.map(entry => entry.chatId),
      ['own-1']
    );
    assert.equal(item.othersRuns, 1);
    assert.equal(item.seenInRuns, 2);
    assert.equal(item.runsNeeded, 3);
    const stranger = await drive(route.lessons, { user: GRACE, params: { agentId: agent.id } });
    assert.equal(stranger.statusCode, 404);
    configCache.setCacheEntry('config/features.json', { agents: true });
    const off = await drive(route.lessons, { user: ADA, params: { agentId: agent.id } });
    assert.equal(off.statusCode, 403);
  });

  it('adds an approved instruction as a new version, with the edited text', async () => {
    const agent = await turnLearningOn(await newAgent(ADA, { instructions: 'Be brief.' }));
    const lesson = await proposed(agent, 'instruction', 'Ask which quarter.');
    const res = await drive(route.approve, {
      user: ADA,
      params: { agentId: agent.id, lessonId: lesson.id },
      body: { text: 'Ask which quarter is meant.' }
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.lesson.status, 'approved');
    assert.equal(res.body.agentVersion, agent.version + 1);
    const stored = await getAgentRepository().get(agent.id);
    assert.equal(stored.content.instructions, 'Be brief.\n\nAsk which quarter is meant.');
    const again = await drive(route.approve, {
      user: ADA,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(again.statusCode, 409);
    assert.equal(again.body.code, 'LESSON_DECIDED');
  });

  it('adds the text once when an approval is repeated after its decision was not stored', async () => {
    const agent = await turnLearningOn(await newAgent(ADA, { instructions: 'Be brief.' }));
    const lesson = await proposed(agent, 'instruction', 'Ask which quarter.');
    const store = getAgentLessonStore();
    const original = store.put;
    let failed = false;
    store.put = async function (doc) {
      if (!failed && doc.status === 'approved') {
        failed = true;
        throw new Error('storage hiccup');
      }
      return original.call(this, doc);
    };
    try {
      const first = await drive(route.approve, {
        user: ADA,
        params: { agentId: agent.id, lessonId: lesson.id }
      });
      assert.equal(first.statusCode, 500);
      const retry = await drive(route.approve, {
        user: ADA,
        params: { agentId: agent.id, lessonId: lesson.id }
      });
      assert.equal(retry.statusCode, 200, JSON.stringify(retry.body));
    } finally {
      store.put = original;
    }
    const stored = await getAgentRepository().get(agent.id);
    assert.equal(stored.content.instructions, 'Be brief.\n\nAsk which quarter.');
    assert.equal((await store.get(agent.id, lesson.id)).status, 'approved');
  });

  for (const kind of ['instruction', 'memory']) {
    it(`finishes an edited ${kind} approval whose decision was not stored, whatever comes next`, async () => {
      const agent = await turnLearningOn(await newAgent(ADA, { instructions: 'Be brief.' }));
      const lesson = await proposed(agent, kind, 'Ask which quarter.');
      const store = getAgentLessonStore();
      const original = store.put;
      let failed = false;
      store.put = async function (doc) {
        if (!failed && doc.status === 'approved') {
          failed = true;
          throw new Error('storage hiccup');
        }
        return original.call(this, doc);
      };
      try {
        const first = await drive(route.approve, {
          user: ADA,
          params: { agentId: agent.id, lessonId: lesson.id },
          body: { text: 'Ask which quarter is meant.' }
        });
        assert.equal(first.statusCode, 500);
      } finally {
        store.put = original;
      }
      // Reloaded, the owner approves the original text, then tries to reject.
      const retry = await drive(route.approve, {
        user: ADA,
        params: { agentId: agent.id, lessonId: lesson.id }
      });
      assert.equal(retry.statusCode, 200, JSON.stringify(retry.body));
      assert.equal(retry.body.lesson.text, 'Ask which quarter is meant.');
      const reject = await drive(route.reject, {
        user: ADA,
        params: { agentId: agent.id, lessonId: lesson.id }
      });
      assert.equal(reject.statusCode, 409);
      const target =
        kind === 'instruction'
          ? (await getAgentRepository().get(agent.id)).content.instructions
          : (await getAgentMemoryStore().get(agent.id)).body;
      assert.equal(target.split('Ask which quarter').length - 1, 1, 'one text, applied once');
      const stored = await store.get(agent.id, lesson.id);
      assert.equal(stored.status, 'approved');
      assert.equal(stored.applying, undefined);
    });

    it(`does not reject a ${kind} lesson whose approval was applied but not stored`, async () => {
      const agent = await turnLearningOn(await newAgent(ADA, { instructions: 'Be brief.' }));
      const lesson = await proposed(agent, kind, 'Ask which quarter.');
      const store = getAgentLessonStore();
      const original = store.put;
      let failed = false;
      store.put = async function (doc) {
        if (!failed && doc.status === 'approved') {
          failed = true;
          throw new Error('storage hiccup');
        }
        return original.call(this, doc);
      };
      try {
        await drive(route.approve, {
          user: ADA,
          params: { agentId: agent.id, lessonId: lesson.id }
        });
      } finally {
        store.put = original;
      }
      const reject = await drive(route.reject, {
        user: ADA,
        params: { agentId: agent.id, lessonId: lesson.id }
      });
      assert.equal(reject.statusCode, 409);
      assert.equal((await store.get(agent.id, lesson.id)).status, 'approved');
    });
  }

  it('adds an approved memory entry to the owner memory', async () => {
    const agent = await turnLearningOn(await newAgent());
    await getAgentMemoryStore().put(agent.id, 'Prefers short reports', { actor: ADA });
    const lesson = await proposed(agent, 'memory', 'Reports go to finance.');
    const res = await drive(route.approve, {
      user: ADA,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(
      (await getAgentMemoryStore().get(agent.id)).body,
      'Prefers short reports\n- Reports go to finance.'
    );
  });

  it('refuses a memory lesson for an agent whose memory is shared by everyone', async () => {
    const agent = await turnLearningOn(await newAgent());
    const shared = await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { memoryScope: 'shared' }
    });
    assert.equal(shared.statusCode, 200, JSON.stringify(shared.body));
    const lesson = await proposed(agent, 'memory', 'Reports go to finance.');
    const res = await drive(route.approve, {
      user: ADA,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(res.statusCode, 400, JSON.stringify(res.body));
    assert.equal((await getAgentMemoryStore().get(agent.id)).body, '');
    await deleteAgentWithData(agent, {});
  });

  it('refuses a lesson that does not fit, and lets only the owner decide', async () => {
    const agent = await turnLearningOn(await newAgent(ADA, { instructions: 'x'.repeat(19_990) }));
    const lesson = await proposed(agent, 'instruction', 'Ask which quarter is meant.');
    const tooLong = await drive(route.approve, {
      user: ADA,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(tooLong.statusCode, 400);
    assert.equal(tooLong.body.code, 'LESSON_DOES_NOT_FIT');
    const stranger = await drive(route.reject, {
      user: GRACE,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(stranger.statusCode, 404);
    const rejected = await drive(route.reject, {
      user: ADA,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(rejected.statusCode, 200);
    assert.equal(rejected.body.lesson.status, 'rejected');
    const stored = await getAgentLessonStore().get(agent.id, lesson.id);
    assert.equal(stored.rejectedEvidence.length, 2);
    const missing = await drive(route.reject, {
      user: ADA,
      params: { agentId: agent.id, lessonId: 'lsn_ffffffffffffffff' }
    });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.body.code, 'LESSON_NOT_FOUND');
  });

  it('looks for lessons on request, only with learning on', async () => {
    const agent = await newAgent();
    const off = await drive(route.collect, { user: ADA, params: { agentId: agent.id } });
    assert.equal(off.statusCode, 400);
    await turnLearningOn(agent);
    await getChatRepository().ensureChat({ chatId: 'now-1', ownerId: ADA.id, appId: agent.id });
    await endedRun(agent.id, 'now-1', { at: Date.now() - 1000 });
    const original = llmClient.complete;
    llmClient.complete = async () => ({
      content: JSON.stringify({
        lessons: [
          { kind: 'instruction', text: 'Never mail customers.', runs: ['r1'], critical: true }
        ]
      })
    });
    try {
      const res = await drive(route.collect, { user: ADA, params: { agentId: agent.id } });
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.outcome, 'proposed');
    } finally {
      llmClient.complete = original;
    }
    const stored = await getAgentRepository().get(agent.id);
    assert.equal(stored.ownerPrincipal.userId, ADA.id, 'the nightly job can run as the owner');
  });

  it('stores the owner when an agent is created with learning on', async () => {
    const agent = await newAgent(ADA, { learning: { enabled: true } });
    const stored = await getAgentRepository().get(agent.id);
    assert.equal(stored.content.learning?.enabled, true);
    assert.equal(stored.ownerPrincipal?.userId, ADA.id, 'the nightly job can run as the owner');
  });

  it('deletes the lessons with the agent', async () => {
    const agent = await turnLearningOn(await newAgent());
    await proposed(agent, 'memory', 'Gone soon.');
    await deleteAgentWithData(agent, {});
    assert.deepEqual(await getAgentLessonStore().list(agent.id), []);
  });

  it('sweeps at night what a deletion left behind, and only that', async () => {
    const gone = await turnLearningOn(await newAgent());
    await deleteAgentWithData(gone, {});
    // A pass that stalled past the deletion's last sweep wrote after it.
    await proposed(gone, 'memory', 'Left behind.');
    const kept = await turnLearningOn(await newAgent());
    await proposed(kept, 'memory', 'Still here.');
    // The nightly job sweeps also while learning is turned off.
    const features = configCache.getFeatures;
    configCache.getFeatures = () => ({ ...features.call(configCache), agentLearning: false });
    try {
      assert.deepEqual(await runNightlyLearning(), { agents: 0, passes: 0 });
    } finally {
      configCache.getFeatures = features;
    }
    assert.deepEqual(await getAgentLessonStore().list(gone.id), []);
    assert.equal((await getAgentLessonStore().list(kept.id)).length, 1);
    await deleteAgentWithData(kept, {});
  });
});

describe('agent learning: signals', () => {
  it('labels a pass by outcome and trigger only, from closed sets', async () => {
    const { METRIC_LABEL_KEYS, AGENT_LEARNING_OUTCOMES, AGENT_LEARNING_TRIGGERS } =
      await import('../telemetry/metrics.js');
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_learning.outcome'));
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_learning.trigger'));
    assert.deepEqual(AGENT_LEARNING_OUTCOMES, [
      'proposed',
      'nothing_found',
      'no_runs',
      'failed',
      'other'
    ]);
    assert.deepEqual(AGENT_LEARNING_TRIGGERS, ['schedule', 'owner', 'other']);
  });
});
