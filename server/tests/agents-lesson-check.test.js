// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The check of a proposed lesson (`services/agents/lessonCheck.js`): the
 * owner's own runs the lesson came from are answered again with and without
 * it, without tools, and a grader says which is better. Tainted chats and
 * other people's runs are never answered again; the result is kept only for
 * the text it checked.
 *
 * Run: node --test server/tests/agents-lesson-check.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-lesson-check-'));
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
const { getAgentLessonStore } = await import('../services/agents/agentLessons.js');
const learning = await import('../services/agents/learningJob.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');
const { checkView } = await import('../services/agents/lessonView.js');

const { runLearningPass } = learning;
const {
  casesOf,
  checkLesson,
  summaryOf,
  parseVerdict,
  agentSystemOf,
  forgetChatInChecks,
  sweepCheckReasons
} = await import('../services/agents/lessonCheck.js');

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
  reject: handlersFor('post', '/api/agents/:agentId/lessons/:lessonId/_reject'),
  check: handlersFor('post', '/api/agents/:agentId/lessons/:lessonId/_check')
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

/** A proposed lesson with evidence from these runs. */
async function proposedLesson(agent, evidence, extra = {}) {
  const store = getAgentLessonStore();
  const lesson = {
    id: `lsn_${String(Math.floor(Math.random() * 1e16)).padStart(16, '0')}`,
    agentId: agent.id,
    kind: 'instruction',
    text: 'Ask which quarter is meant before you write the report.',
    why: 'Runs stopped to ask for the quarter.',
    critical: false,
    status: 'proposed',
    evidence,
    firstSeenAt: new Date(NOW - 3 * DAY).toISOString(),
    lastSeenAt: new Date(NOW - DAY).toISOString(),
    proposedAt: new Date(NOW - DAY).toISOString(),
    ...extra
  };
  await store.put(lesson);
  return lesson;
}

const ev = (chatId, own = true, daysAgo = 1) => ({
  chatId,
  endedAt: new Date(NOW - daysAgo * DAY).toISOString(),
  own
});

/** Chats by id: `{ tainted, request }`. */
const checkChats = byId => ({
  async getChat(chatId) {
    const chat = byId[chatId];
    if (!chat) return null;
    return {
      id: chatId,
      ...(chat.tainted ? { taintedAt: '2026-12-20T00:00:00.000Z' } : {}),
      ...(chat.level ? { sensitivity: { level: chat.level } } : {})
    };
  },
  async getMessages(chatId) {
    const chat = byId[chatId];
    return {
      messages: chat
        ? [
            { role: 'user', content: chat.request },
            { role: 'assistant', content: 'Which quarter?' }
          ]
        : []
    };
  }
});

/**
 * A model client for checks: an answer names whether the lesson was in its
 * instructions; the grader prefers `prefer` ('lesson', 'current' or 'same').
 */
function checkLlm(prefer = 'lesson') {
  const calls = [];
  return {
    calls,
    async complete(params) {
      calls.push(params);
      const system = params.messages[0].content;
      if (params.options?.responseFormat === 'json') {
        const user = params.messages[1].content;
        const a = user.slice(user.indexOf('<answerA>'), user.indexOf('</answerA>'));
        const lessonIsA = a.includes('WITH-LESSON');
        const better = prefer === 'same' ? 'same' : (prefer === 'lesson') === lessonIsA ? 'A' : 'B';
        return { content: JSON.stringify({ better, reason: 'It asks for the quarter first.' }) };
      }
      return {
        content: system.includes('Ask which quarter') ? 'WITH-LESSON answer' : 'CURRENT answer'
      };
    }
  };
}

const MODEL = { id: 'house-model' };

describe('lesson check: the parts', () => {
  it('adds the lesson to the instructions as a paragraph, and says there are no tools', () => {
    const agent = { content: { name: 'Weekly', goal: 'Report', instructions: 'Be brief.' } };
    const without = agentSystemOf(agent, null);
    const withLesson = agentSystemOf(agent, 'Ask first.');
    assert.match(without, /Be brief\./);
    assert.doesNotMatch(without, /Ask first/);
    assert.match(withLesson, /Be brief\.\n\nAsk first\./);
    assert.match(withLesson, /cannot use tools/);
  });

  it('reads the verdict and sums the cases up', () => {
    assert.deepEqual(parseVerdict('{"better":"A","reason":"x"}'), { better: 'A', reason: 'x' });
    assert.equal(parseVerdict('{"better":"C"}'), null);
    assert.equal(parseVerdict('nope'), null);
    assert.equal(summaryOf([{ verdict: 'better' }, { verdict: 'same' }]).verdict, 'better');
    assert.equal(summaryOf([{ verdict: 'worse' }, { verdict: 'better' }]).verdict, 'same');
    assert.equal(summaryOf([{ verdict: 'worse' }]).verdict, 'worse');
  });

  it("answers again only the owner's own runs, never a tainted chat, newest three", async () => {
    const lesson = {
      evidence: [
        ev('own-1', true, 1),
        ev('other-1', false, 1),
        ev('tainted-1', true, 2),
        ev('own-2', true, 3),
        ev('own-3', true, 4),
        ev('own-4', true, 5),
        ev('gone-1', true, 1.5)
      ]
    };
    const cases = await casesOf(lesson, {
      agentId: 'agt_x',
      chats: checkChats({
        'own-1': { request: 'Report on Q3' },
        'other-1': { request: 'Someone else asked this' },
        'tainted-1': { request: 'Read this page', tainted: true },
        'own-2': { request: 'Report on sales' },
        'own-3': { request: 'Report on costs' },
        'own-4': { request: 'Report on hiring' }
      })
    });
    assert.deepEqual(
      cases.map(entry => entry.chatId),
      ['own-1', 'own-2', 'own-3']
    );
    assert.equal(cases[0].request, 'Report on Q3');
  });

  it('decides whose runs are own now, not when the evidence was kept', async () => {
    const lesson = { evidence: [ev('mine', true, 1), ev('since-gone', true, 2)] };
    const chats = checkChats({
      mine: { request: 'Report on Q3' },
      'since-gone': { request: 'Report on Q2' }
    });
    const scopes = [];
    const index = {
      list: async (agentId, scope) => {
        scopes.push(scope);
        return [
          { chatId: 'mine', ownerId: 'owner-now' },
          { chatId: 'since-gone', ownerId: 'identity-removed' }
        ];
      }
    };
    const now = await casesOf(lesson, { agentId: 'agt_x', chats, index, ownerIds: ['owner-now'] });
    assert.deepEqual(
      now.map(entry => entry.chatId),
      ['mine']
    );
    assert.deepEqual(
      scopes,
      [{ ownerIds: ['owner-now'] }],
      "the index is read for the owners only, so other people's chats do not use up its scan"
    );
    const none = await casesOf(lesson, { agentId: 'agt_x', chats, index, ownerIds: [] });
    assert.deepEqual(none, [], 'a provided agent without an identity has no own runs');
  });

  it('shows a check as current only for the same text of the same proposal, and reasons only with links', () => {
    const check = {
      status: 'done',
      text: 'Ask first.',
      proposedAt: '2026-12-20T00:00:00.000Z',
      verdict: 'better',
      better: 1,
      cases: [{ verdict: 'better', reason: 'It asks.', chatId: 'c-1' }]
    };
    const lesson = { text: 'Ask first.', proposedAt: '2026-12-20T00:00:00.000Z', check };
    assert.equal(checkView(lesson).current, true);
    assert.deepEqual(checkView(lesson).cases, [
      { verdict: 'better', reason: 'It asks.', chatId: 'c-1' }
    ]);
    assert.equal(checkView({ ...lesson, proposedAt: '2026-12-22T00:00:00.000Z' }).current, false);
    assert.equal(checkView({ ...lesson, text: 'Ask twice.' }).current, false);
    assert.deepEqual(
      checkView(lesson, { links: false }).cases,
      [{ verdict: 'better' }],
      "a publisher gets no grader's words about a run"
    );
  });

  it('keeps the whole lesson and the same instructions in both answers', () => {
    const lessonText = 'Ask which quarter is meant before you build a report.';
    const agent = { content: { name: 'Weekly', instructions: 'x'.repeat(20000) } };
    const without = agentSystemOf(agent, null, lessonText);
    const withLesson = agentSystemOf(agent, lessonText);
    assert.ok(withLesson.includes(lessonText), 'the lesson is not cut off');
    const base = text => /\n\n(x+)/.exec(text)[1];
    assert.equal(base(without), base(withLesson), 'both see the same instructions');
  });
});

describe('lesson check: a proposal', () => {
  it('stores which version answered better, with the lesson in a random place', async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('c-1'), ev('c-2', true, 2)]);
    const llm = checkLlm('lesson');
    const chats = checkChats({
      'c-1': { request: 'Report please', level: 'confidential' },
      'c-2': { request: 'Again' }
    });
    let flip = 0;
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm, chats, index: null, model: MODEL, random: () => (flip++ % 2 === 0 ? 0.1 : 0.9) }
    );
    assert.equal(stored.check.status, 'done');
    assert.equal(stored.check.verdict, 'better');
    assert.equal(stored.check.better, 2);
    assert.equal(stored.check.text, lesson.text);
    assert.equal(llm.calls.length, 6, 'two answers and a grade per run');
    // Each call is about one run: its level must be that run's own.
    const runOf = call => (call.messages[1].content.includes('Report please') ? 'c-1' : 'c-2');
    for (const call of llm.calls) {
      assert.equal(
        call.contentLevel ?? null,
        runOf(call) === 'c-1' ? 'confidential' : null,
        "every call about a run carries its chat's level, so an uncleared model refuses it"
      );
    }
    assert.equal(llm.calls.filter(call => runOf(call) === 'c-1').length, 3);
    assert.equal(stored.check.proposedAt, lesson.proposedAt || null);
    for (const call of llm.calls) {
      assert.equal(call.options.user.id, ADA.id, "on the owner's quota");
      assert.equal(call.tools, undefined, 'no tools');
    }
    const graderInputs = llm.calls.filter(call => call.options.responseFormat === 'json');
    assert.ok(
      graderInputs.every(call => !call.messages[1].content.includes(lesson.text)),
      'the grader is not told which answer has the lesson'
    );
    const kept = await getAgentLessonStore().get(agent.id, lesson.id);
    assert.equal(kept.check.verdict, 'better');
  });

  it('says worse when the grader prefers the current instructions', async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('w-1')]);
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      {
        llm: checkLlm('current'),
        chats: checkChats({ 'w-1': { request: 'Go' } }),
        index: null,
        model: MODEL,
        random: () => 0.9
      }
    );
    assert.equal(stored.check.verdict, 'worse');
  });

  it('is not possible without a run of the owner, and calls no model then', async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('o-1', false), ev('t-1')]);
    const llm = checkLlm();
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      {
        llm,
        chats: checkChats({ 'o-1': { request: 'x' }, 't-1': { request: 'y', tainted: true } }),
        index: null,
        model: MODEL
      }
    );
    assert.equal(stored.check.status, 'not_possible');
    assert.equal(llm.calls.length, 0);
  });

  it('checks only a proposal', async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('d-1')], { status: 'approved' });
    await assert.rejects(
      () => checkLesson(agent, lesson.id, { user: ADA }, { llm: checkLlm(), model: MODEL }),
      error => error.code === 'LESSON_DECIDED'
    );
  });

  it('checks only the proposal it was asked for, not one made again since', async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('d-2')]);
    const llm = checkLlm();
    await assert.rejects(
      () =>
        checkLesson(
          agent,
          lesson.id,
          { user: ADA, trigger: 'proposal', proposedAt: '2026-12-01T00:00:00.000Z' },
          { llm, model: MODEL, index: null, chats: checkChats({ 'd-2': { request: 'Go' } }) }
        ),
      error => error.code === 'LESSON_DECIDED'
    );
    assert.equal(llm.calls.length, 0);
  });

  it("reads the chat's sensitivity again before each model call", async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('s-1')]);
    const byId = { 's-1': { request: 'Report please' } };
    const llm = checkLlm();
    const inner = llm.complete;
    llm.complete = async params => {
      // Made more sensitive while the answers are written.
      byId['s-1'].level = 'restricted';
      return inner(params);
    };
    await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm, chats: checkChats(byId), index: null, model: MODEL }
    );
    const grade = llm.calls.find(call => call.options?.responseFormat === 'json');
    assert.equal(grade.contentLevel, 'restricted', 'the grader gets the new level');
  });

  it('keeps no reason of a run whose chat was deleted while it was checked', async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('del-1')]);
    const byId = { 'del-1': { request: 'Report please' } };
    const llm = checkLlm();
    const inner = llm.complete;
    llm.complete = async params => {
      if (params.options?.responseFormat === 'json') delete byId['del-1'];
      return inner(params);
    };
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm, chats: checkChats(byId), index: null, model: MODEL }
    );
    assert.equal(stored.check.status, 'failed');
    assert.equal(stored.check.cases, undefined);
  });

  it('drops the result when the lesson was decided while it was checked', async () => {
    const agent = await newAgent();
    const lesson = await proposedLesson(agent, [ev('r-1')]);
    const store = getAgentLessonStore();
    const llm = checkLlm();
    const inner = llm.complete;
    llm.complete = async params => {
      if (params.options?.responseFormat === 'json') {
        await store.put({ ...(await store.get(agent.id, lesson.id)), status: 'rejected' });
      }
      return inner(params);
    };
    await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm, chats: checkChats({ 'r-1': { request: 'Go' } }), index: null, model: MODEL }
    );
    const kept = await store.get(agent.id, lesson.id);
    assert.equal(kept.status, 'rejected');
    assert.equal(kept.check, undefined);
  });
});

describe('lesson check: a deleted chat', () => {
  /** One agent for these tests: a person may have only so many. */
  let shared = null;
  async function deletedChatAgent() {
    if (!shared) shared = await newAgent();
    return shared;
  }

  /** A lesson whose check graded these runs. */
  async function checkedLesson(agent, chatIds, extra = {}) {
    const byId = Object.fromEntries(chatIds.map(id => [id, { request: `Report ${id}` }]));
    const lesson = await proposedLesson(
      agent,
      chatIds.map(id => ev(id)),
      extra
    );
    return checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm: checkLlm(), chats: checkChats(byId), index: null, model: MODEL }
    );
  }

  it('drops the run of a deleted chat from a check and sums up the rest again', async () => {
    const agent = await deletedChatAgent();
    const checked = await checkedLesson(agent, ['keep-1', 'gone-1']);
    assert.equal(checked.check.better, 2);
    const other = await checkedLesson(agent, ['keep-2']);

    assert.equal(await forgetChatInChecks(agent.id, 'gone-1'), 1);

    const store = getAgentLessonStore();
    const after = await store.get(agent.id, checked.id);
    assert.equal(after.check.status, 'done');
    assert.deepEqual(
      after.check.cases.map(one => one.chatId),
      ['keep-1']
    );
    assert.equal(after.check.better, 1);
    assert.equal(after.check.text, checked.check.text, 'still the check of the same text');
    assert.deepEqual(await store.get(agent.id, other.id), other, 'other lessons unchanged');
  });

  it('leaves no result to show when the last run of a check is deleted', async () => {
    const agent = await deletedChatAgent();
    const checked = await checkedLesson(agent, ['only-1']);
    await forgetChatInChecks(agent.id, 'only-1');
    const after = await getAgentLessonStore().get(agent.id, checked.id);
    assert.equal(after.check.status, 'not_possible');
    assert.equal(after.check.cases, undefined);
    assert.equal(after.check.verdict, undefined);
    assert.doesNotMatch(JSON.stringify(after), /quarter first/, 'no reason kept');
  });

  it('keeps no reason of a chat deleted after the cases were read again', async () => {
    const agent = await deletedChatAgent();
    const lesson = await proposedLesson(agent, [ev('late-1'), ev('late-2')]);
    const byId = { 'late-1': { request: 'Go' }, 'late-2': { request: 'Go' } };
    const real = getAgentLessonStore();
    // Deleted just before the result is written, after the first look.
    const store = Object.create(real);
    store.getVersioned = async (...args) => {
      delete byId['late-2'];
      return real.getVersioned(...args);
    };
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm: checkLlm(), chats: checkChats(byId), index: null, model: MODEL, store }
    );
    assert.deepEqual(
      stored.check.cases.map(one => one.chatId),
      ['late-1']
    );
    assert.equal(stored.check.better, 1);
  });

  it('never undoes a decision made while it forgets a chat', async () => {
    const agent = await deletedChatAgent();
    const checked = await checkedLesson(agent, ['dec-1', 'dec-2']);
    const real = getAgentLessonStore();
    const store = Object.create(real);
    let first = true;
    store.getVersioned = async (agentId, lessonId) => {
      const read = await real.getVersioned(agentId, lessonId);
      if (first && lessonId === checked.id) {
        first = false;
        // Rejected by the owner between the read and the write.
        await real.put({ ...read.lesson, status: 'rejected' });
      }
      return read;
    };
    assert.equal(await forgetChatInChecks(agent.id, 'dec-2', { store }), 1);
    const after = await real.get(agent.id, checked.id);
    assert.equal(after.status, 'rejected', 'the decision stays');
    assert.deepEqual(
      after.check.cases.map(one => one.chatId),
      ['dec-1']
    );
  });

  it('does not bring back a lesson removed while it forgets a chat', async () => {
    const agent = await deletedChatAgent();
    const checked = await checkedLesson(agent, ['rem-1']);
    const real = getAgentLessonStore();
    const store = Object.create(real);
    store.getVersioned = async (agentId, lessonId) => {
      await real.remove(agentId, lessonId);
      return real.getVersioned(agentId, lessonId);
    };
    assert.equal(await forgetChatInChecks(agent.id, 'rem-1', { store }), 0);
    assert.equal(await real.get(agent.id, checked.id), undefined, 'still removed');
  });

  it('removes at night the reasons of chats deleted since, and keeps those it cannot read', async () => {
    const agent = await deletedChatAgent();
    const checked = await checkedLesson(agent, ['night-kept', 'night-gone', 'night-unreadable']);
    const chats = {
      async getChat(chatId) {
        if (chatId === 'night-unreadable') throw new Error('storage hiccup');
        return chatId === 'night-kept' ? { id: chatId } : null;
      }
    };
    await sweepCheckReasons({ chats });
    const after = await getAgentLessonStore().get(agent.id, checked.id);
    assert.deepEqual(after.check.cases.map(one => one.chatId).sort(), [
      'night-kept',
      'night-unreadable'
    ]);
  });

  it('forgets the chat in the checks when the agent chat is deleted', async () => {
    const agent = await deletedChatAgent();
    const repository = getChatRepository();
    await repository.ensureChat({
      chatId: 'agent-chat-deleted',
      ownerId: ADA.id,
      identityMode: 'default',
      appId: agent.id
    });
    const checked = await checkedLesson(agent, ['agent-chat-deleted', 'agent-chat-kept']);
    await repository.deleteChat('agent-chat-deleted');
    const after = await getAgentLessonStore().get(agent.id, checked.id);
    assert.deepEqual(
      after.check.cases.map(one => one.chatId),
      ['agent-chat-kept']
    );
  });
});

describe('lesson check: check tasks of the owner', () => {
  const TASKS = [
    { request: 'Write the report for Q3.', expect: 'Asks nothing, writes the Q3 report.' },
    { request: 'Write the report.' }
  ];

  /** One agent for these tests: a person may have only so many. */
  let shared = null;
  async function taskAgent(checkTasks = TASKS) {
    if (!shared) shared = await newAgent();
    const res = await drive(route.update, {
      user: ADA,
      params: { agentId: shared.id },
      body: { learning: { enabled: true, checkTasks } }
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return getAgentRepository().get(shared.id);
  }

  it('stores up to three check tasks with the learning settings, and refuses more or a blank one', async () => {
    const agent = await taskAgent([]);
    const saved = await drive(route.update, {
      user: ADA,
      params: { agentId: agent.id },
      body: { learning: { enabled: true, checkTasks: TASKS } }
    });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.learning.checkTasks, [
      { request: 'Write the report for Q3.', expect: 'Asks nothing, writes the Q3 report.' },
      { request: 'Write the report.', expect: '' }
    ]);
    const four = Array.from({ length: 4 }, (_, i) => ({ request: `Task ${i}` }));
    for (const checkTasks of [four, [{ request: '   ' }], [{ request: 'x', other: 1 }]]) {
      const refused = await drive(route.update, {
        user: ADA,
        params: { agentId: agent.id },
        body: { learning: { enabled: true, checkTasks } }
      });
      assert.equal(refused.statusCode, 400, JSON.stringify(checkTasks));
    }
  });

  it('answers the check tasks with and without the lesson, also without runs of the owner', async () => {
    const agent = await taskAgent(TASKS);
    const lesson = await proposedLesson(agent, [ev('other-1', false)]);
    const llm = checkLlm();
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm, chats: checkChats({}), index: null, model: MODEL }
    );
    assert.equal(stored.check.status, 'done');
    assert.deepEqual(
      stored.check.cases.map(({ task, taskText, verdict }) => ({ task, taskText, verdict })),
      [
        { task: 1, taskText: 'Write the report for Q3.', verdict: 'better' },
        { task: 2, taskText: 'Write the report.', verdict: 'better' }
      ]
    );
    assert.equal(stored.check.better, 2);
    const grades = llm.calls.filter(call => call.options?.responseFormat === 'json');
    assert.equal(grades.length, 2);
    assert.match(
      grades[0].messages[1].content,
      /<expected>\n"Asks nothing, writes the Q3 report\."/
    );
    assert.doesNotMatch(grades[0].messages[1].content, /originalRun/);
    assert.doesNotMatch(grades[1].messages[1].content, /<expected>|originalRun/);
    assert.ok(
      llm.calls.every(call => call.contentLevel === undefined),
      'a check task reads no chat, so no chat level'
    );
  });

  it('names the check tasks it could not answer', async () => {
    const agent = await taskAgent(TASKS);
    const lesson = await proposedLesson(agent, [ev('other-1', false)]);
    const base = checkLlm();
    const llm = {
      calls: base.calls,
      async complete(params) {
        // The second task's answers fail; the first is graded.
        if (params.messages.some(m => m.role === 'user' && m.content === 'Write the report.')) {
          throw new Error('model down');
        }
        return base.complete(params);
      }
    };
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      { llm, chats: checkChats({}), index: null, model: MODEL }
    );
    assert.equal(stored.check.status, 'done');
    assert.equal(stored.check.cases.length, 1);
    assert.equal(stored.check.tasksMissed, 1);
    assert.equal(checkView(stored).tasksMissed, 1);
    assert.equal(
      checkView({ ...stored, check: { ...stored.check, tasksMissed: undefined } }).tasksMissed,
      0
    );
  });

  it('answers the runs first, then the check tasks', async () => {
    const agent = await taskAgent([TASKS[0]]);
    const lesson = await proposedLesson(agent, [ev('run-1')]);
    const stored = await checkLesson(
      agent,
      lesson.id,
      { user: ADA },
      {
        llm: checkLlm(),
        chats: checkChats({ 'run-1': { request: 'Go' } }),
        index: null,
        model: MODEL
      }
    );
    assert.deepEqual(
      stored.check.cases.map(one => one.chatId || `task-${one.task}`),
      ['run-1', 'task-1']
    );
  });

  it('shows the reason of a check task to a publisher too, and keeps it when a chat is deleted', async () => {
    const lesson = {
      text: 'Ask first.',
      check: {
        status: 'done',
        text: 'Ask first.',
        verdict: 'better',
        better: 2,
        cases: [
          { verdict: 'better', reason: 'About a run.', chatId: 'c-1' },
          { verdict: 'better', reason: 'About the task.', task: 1, taskText: 'Write it.' }
        ]
      }
    };
    assert.deepEqual(checkView(lesson, { links: false }).cases, [
      { verdict: 'better' },
      { verdict: 'better', task: 1, taskText: 'Write it.', reason: 'About the task.' }
    ]);

    const agent = await taskAgent([TASKS[0]]);
    const checked = await proposedLesson(agent, [ev('gone-run')]);
    await checkLesson(
      agent,
      checked.id,
      { user: ADA },
      {
        llm: checkLlm(),
        chats: checkChats({ 'gone-run': { request: 'Go' } }),
        index: null,
        model: MODEL
      }
    );
    await forgetChatInChecks(agent.id, 'gone-run');
    const after = await getAgentLessonStore().get(agent.id, checked.id);
    assert.deepEqual(
      after.check.cases.map(one => one.task),
      [1]
    );
    assert.equal(after.check.status, 'done');
  });
});

describe('lesson check: the route', () => {
  it('refuses a person more than 20 checks an hour', async () => {
    const agent = await newAgent();
    await turnLearningOn(agent);
    const params = { agentId: agent.id, lessonId: 'lsn_00000000000000ff' };
    const statuses = [];
    for (let i = 0; i < 21; i++) {
      const res = await drive(route.check, { user: { ...ADA, id: 'rate-limited-ada' }, params });
      statuses.push(res.statusCode);
      if (res.statusCode === 429) {
        assert.equal(res.body.code, 'RATE_LIMITED');
        assert.deepEqual(res.body.details, { limiter: 'lessonCheck' });
      }
    }
    assert.equal(statuses.filter(status => status === 429).length, 1, statuses.join(','));
    assert.equal(statuses.at(-1), 429);
  });

  it('lets only the owner check, and shows the result with links to their runs', async () => {
    const agent = await newAgent();
    await turnLearningOn(agent);
    const lesson = await proposedLesson(agent, [ev('route-1')]);
    const original = llmClient.complete;
    const llm = checkLlm('lesson');
    llmClient.complete = params => llm.complete(params);
    const repo = getChatRepository();
    await repo.ensureChat({ chatId: 'route-1', ownerId: ADA.id, appId: agent.id });
    await endedRun(agent.id, 'route-1');
    const chats = repo;
    const originalGetMessages = chats.getMessages.bind(chats);
    chats.getMessages = async chatId =>
      chatId === 'route-1'
        ? { messages: [{ role: 'user', content: 'Weekly report, please' }] }
        : originalGetMessages(chatId);
    try {
      const refused = await drive(route.check, {
        user: GRACE,
        params: { agentId: agent.id, lessonId: lesson.id }
      });
      assert.equal(refused.statusCode, 404);
      const res = await drive(route.check, {
        user: ADA,
        params: { agentId: agent.id, lessonId: lesson.id }
      });
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.lesson.check.status, 'done');
      assert.equal(res.body.lesson.check.current, true);
      assert.equal(res.body.lesson.check.cases[0].chatId, 'route-1');
      const listed = await drive(route.lessons, { user: ADA, params: { agentId: agent.id } });
      const item = listed.body.items.find(entry => entry.id === lesson.id);
      assert.equal(item.check.verdict, 'better');
    } finally {
      llmClient.complete = original;
      chats.getMessages = originalGetMessages;
    }
  });
});

describe('lesson check: after a pass', () => {
  it('checks each lesson a pass proposes', async () => {
    const agent = await newAgent();
    await turnLearningOn(agent);
    const repoAgent = await getAgentRepository().get(agent.id);
    for (const [i, chatId] of ['p-1', 'p-2', 'p-3'].entries()) {
      await endedRun(agent.id, chatId, { at: NOW - (i + 1) * DAY, tainted: false });
    }
    const calls = [];
    const llm = {
      calls,
      async complete(params) {
        calls.push(params);
        if (params.options?.responseSchema?.properties?.lessons) {
          return {
            content: JSON.stringify({
              lessons: [
                {
                  kind: 'instruction',
                  text: 'Ask which quarter is meant before you write the report.',
                  why: 'Every run stopped to ask.',
                  runs: ['r1', 'r2', 'r3'],
                  critical: false
                }
              ]
            })
          };
        }
        return checkLlm('lesson').complete(params);
      }
    };
    const chats = {
      async getChat(chatId) {
        return { id: chatId };
      },
      async getMessages(chatId) {
        return { messages: [{ role: 'user', content: `Report ${chatId}` }] };
      }
    };
    const result = await runLearningPass(
      repoAgent,
      { user: ADA, trigger: 'schedule', now: NOW },
      { llm, chats, model: MODEL, ownerIds: [ADA.id] }
    );
    assert.equal(result.proposed, 1);
    await result[learning.PROPOSAL_CHECKS];
    assert.equal(Object.keys(result).includes('proposedIds'), false);
    const [lesson] = (await getAgentLessonStore().list(agent.id)).filter(
      entry => entry.status === 'proposed'
    );
    assert.equal(lesson.check?.status, 'done');
    assert.equal(lesson.check.better, 3);
  });
});

describe('lesson check: queued after a pass', () => {
  it('reads the agent again before a queued check, and checks nothing for an agent gone since', async () => {
    const agent = await newAgent();
    await turnLearningOn(agent);
    const real = getAgentRepository();
    const repoAgent = await real.get(agent.id);
    for (const [i, chatId] of ['q-1', 'q-2', 'q-3'].entries()) {
      await endedRun(agent.id, chatId, { at: NOW - (i + 1) * DAY, tainted: false });
    }
    let gone = false;
    const repo = { get: async id => (gone ? null : real.get(id)) };
    const checks = [];
    const llm = {
      async complete(params) {
        if (params.options?.responseSchema?.properties?.lessons) {
          return {
            content: JSON.stringify({
              lessons: [
                {
                  kind: 'instruction',
                  text: 'Name the quarter in the title of every report.',
                  why: 'Every run was asked for it.',
                  runs: ['r1', 'r2', 'r3'],
                  critical: false
                }
              ]
            })
          };
        }
        checks.push(params);
        return checkLlm('lesson').complete(params);
      }
    };
    const chats = {
      async getChat(chatId) {
        return { id: chatId };
      },
      async getMessages(chatId) {
        return { messages: [{ role: 'user', content: `Report ${chatId}` }] };
      }
    };
    const result = await runLearningPass(
      repoAgent,
      { user: ADA, trigger: 'schedule', now: NOW },
      { llm, chats, model: MODEL, ownerIds: [ADA.id], repo }
    );
    assert.equal(result.proposed, 1);
    // Deleted (or its identity removed) after the pass, before its check began.
    gone = true;
    await result[learning.PROPOSAL_CHECKS];
    assert.equal(checks.length, 0, 'no run is answered again for an agent that is gone');
  });
});

describe('lesson check: queued nightly check after the learner changed', () => {
  it('runs no nightly check on the person before, once someone else saved learning on', async () => {
    const agent = await newAgent();
    await turnLearningOn(agent);
    const real = getAgentRepository();
    const repoAgent = await real.get(agent.id);
    for (const [i, chatId] of ['l-1', 'l-2', 'l-3'].entries()) {
      await endedRun(agent.id, chatId, { at: NOW - (i + 1) * DAY, tainted: false });
    }
    let learnerId = ADA.id;
    const repo = {
      get: async id => {
        const current = await real.get(id);
        return (
          current && {
            ...current,
            ownerPrincipal: { ...current.ownerPrincipal, userId: learnerId }
          }
        );
      }
    };
    const checked = [];
    const checkLesson = async (current, lessonId, params) => {
      checked.push(params);
      return null;
    };
    const llm = {
      async complete(params) {
        if (params.options?.responseSchema?.properties?.lessons) {
          return {
            content: JSON.stringify({
              lessons: [
                {
                  kind: 'instruction',
                  text: 'Say which data the report uses.',
                  why: 'Every run was asked for it.',
                  runs: ['r1', 'r2', 'r3'],
                  critical: false
                }
              ]
            })
          };
        }
        throw new Error('no check model call expected');
      }
    };
    const chats = {
      async getChat(chatId) {
        return { id: chatId };
      },
      async getMessages(chatId) {
        return { messages: [{ role: 'user', content: `Report ${chatId}` }] };
      }
    };
    const run = trigger =>
      runLearningPass(
        repoAgent,
        { user: ADA, trigger, now: NOW },
        { llm, chats, model: MODEL, ownerIds: [ADA.id], checkLesson, repo }
      );
    // Another publisher saved learning on after the pass: the snapshot is theirs.
    learnerId = 'someone-else';
    const nightly = await run('schedule');
    assert.equal(nightly.proposed, 1);
    await nightly[learning.PROPOSAL_CHECKS];
    assert.equal(checked.length, 0, 'no check on the model and quota of the person before');
  });
});

describe('lesson check: identity removed between queued checks', () => {
  it('checks the second proposal with the agent as it is then, without the removed identity', async () => {
    const agent = await newAgent();
    await turnLearningOn(agent);
    const repoAgent = await getAgentRepository().get(agent.id);
    for (const [i, chatId] of ['i-1', 'i-2', 'i-3'].entries()) {
      await endedRun(agent.id, chatId, { at: NOW - (i + 1) * DAY, tainted: false });
    }
    // As the queued checks read it: provided with its own identity, which an
    // admin removes while the first check runs.
    const provided = { ...repoAgent, provided: true, ownerId: '__provided__' };
    let identity = { mode: 'own', groups: ['sales'] };
    const repo = {
      get: async id => (id === agent.id ? { ...provided, ...(identity ? { identity } : {}) } : null)
    };
    const checked = [];
    const checkLesson = async (current, lessonId, params) => {
      checked.push({ current, lessonId, params });
      identity = null;
      return null;
    };
    const llm = {
      async complete(params) {
        if (params.options?.responseSchema?.properties?.lessons) {
          return {
            content: JSON.stringify({
              lessons: [
                {
                  kind: 'instruction',
                  text: 'Name the customer in the first line of every answer.',
                  why: 'Every run was asked for it.',
                  runs: ['r1', 'r2', 'r3'],
                  critical: false
                },
                {
                  kind: 'instruction',
                  text: 'Give prices without tax and say so.',
                  why: 'Every run was asked about tax.',
                  runs: ['r1', 'r2', 'r3'],
                  critical: false
                }
              ]
            })
          };
        }
        throw new Error('no check model call expected');
      }
    };
    const chats = {
      async getChat(chatId) {
        return { id: chatId };
      },
      async getMessages(chatId) {
        return { messages: [{ role: 'user', content: `Offer ${chatId}` }] };
      }
    };
    const result = await runLearningPass(
      repoAgent,
      { user: ADA, trigger: 'schedule', now: NOW },
      { llm, chats, model: MODEL, ownerIds: [ADA.id], checkLesson, repo }
    );
    assert.equal(result.proposed, 2);
    await result[learning.PROPOSAL_CHECKS];
    assert.equal(checked.length, 2);
    assert.equal(checked[0].current.identity?.mode, 'own', 'the first check sees the identity');
    assert.equal(checked[1].current.identity, undefined, 'the second sees it removed');
    assert.deepEqual(
      await learning.ownRunOwnerIds(checked[1].current, ADA),
      [],
      'so the second check has no own runs to answer again'
    );
    for (const { params } of checked) assert.ok(params.proposedAt, 'each names its proposal');
  });
});

describe('lesson check: signals', () => {
  it('labels a check by outcome and trigger only, from closed sets', async () => {
    const { METRIC_LABEL_KEYS, AGENT_LESSON_CHECK_OUTCOMES, AGENT_LESSON_CHECK_TRIGGERS } =
      await import('../telemetry/metrics.js');
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_learning.check_outcome'));
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_learning.check_trigger'));
    assert.deepEqual(AGENT_LESSON_CHECK_OUTCOMES, [
      'better',
      'same',
      'worse',
      'not_possible',
      'failed',
      'other'
    ]);
    assert.deepEqual(AGENT_LESSON_CHECK_TRIGGERS, ['proposal', 'owner', 'other']);
  });
});
