// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A provided agent that learns from its runs (`services/agents/learningJob.js`,
 * `routes/admin/agentDefinitions.js`): its publishers turn learning on and
 * decide the lessons; a pass reads no words of the people who use it, asks
 * for and keeps only instructions; the nightly pass runs as the agent's own
 * identity, or else as the publisher who saved it, while they may publish.
 *
 * Run: node --test server/tests/agents-learning-provided.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agents-learning-provided-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { default: registerAdminAgentRoutes } = await import('../routes/admin/agentDefinitions.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
const { getAgentChatIndex } = await import('../services/agents/agentChats.js');
const { getAgentLessonStore } = await import('../services/agents/agentLessons.js');
const { PROVIDED_LEARNING_NOTE, learnerOf, runLearningPass, runNightlyLearning } =
  await import('../services/agents/learningJob.js');
const { resolveOwnerPrincipal } = await import('../services/scheduler/tasks/ownerPrincipal.js');
const { USER_CLEANUP_STEPS } = await import('../services/userDeletion.js');

const PUBLISHER = {
  id: 'user-pub',
  name: 'Pat Publisher',
  groups: ['authenticated', 'publishers']
};
const GRACE = { id: 'user-grace', name: 'Grace Hopper', groups: ['authenticated', 'sales'] };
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

const adminRoutes = captureRoutes(registerAdminAgentRoutes);

function handlersFor(method, suffix) {
  const found = adminRoutes.find(
    entry => entry.method === method && entry.routePath.endsWith(suffix)
  );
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
    method: 'POST',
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

const admin = {
  create: handlersFor('post', '/api/admin/agents'),
  update: handlersFor('patch', '/api/admin/agents/:agentId'),
  lessons: handlersFor('get', '/api/admin/agents/:agentId/lessons'),
  approve: handlersFor('post', '/api/admin/agents/:agentId/lessons/:lessonId/_approve'),
  reject: handlersFor('post', '/api/admin/agents/:agentId/lessons/:lessonId/_reject'),
  check: handlersFor('post', '/api/admin/agents/:agentId/lessons/:lessonId/_check')
};

let platform;
let publisherMayPublish = true;

function setGroups() {
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: [], models: ['house-model'], agents: true }
        },
        sales: { id: 'sales', name: 'Sales', permissions: { apps: [] } },
        publishers: {
          id: 'publishers',
          name: 'Publishers',
          permissions: { apps: [], publishAgents: publisherMayPublish }
        },
        anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
      }
    })
  );
}

async function provide(body = {}) {
  const res = await drive(admin.create, {
    user: PUBLISHER,
    body: {
      name: 'Sales helper',
      goal: 'Answer questions about our offers',
      model: 'house-model',
      access: { groups: ['sales'] },
      learning: { enabled: true },
      ...body
    }
  });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return getAgentRepository().get(res.body.id);
}

/** An ended run of a person who uses the agent. */
async function endedRun(agentId, chatId, { at = NOW - DAY, ownerId = GRACE.id } = {}) {
  await getAgentChatIndex().upsert(agentId, chatId, {
    ownerId,
    kind: 'conversation',
    title: 'Run',
    endState: 'needs_attention',
    reason: 'needs_input',
    result: 'Grace asked about the offer for ACME Corp.',
    action: 'Say which customer.',
    endedAt: new Date(at).toISOString(),
    tainted: false
  });
}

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
      { chatId: 'theirs-1', endedAt: new Date(Date.now() - DAY).toISOString(), own: true },
      { chatId: 'theirs-2', endedAt: new Date(Date.now() - DAY).toISOString(), own: false }
    ],
    lastSeenAt: new Date().toISOString()
  };
  await getAgentLessonStore().put(lesson);
  return lesson;
}

before(async () => {
  const users = {};
  for (const user of [PUBLISHER, GRACE]) {
    users[user.id] = { id: user.id, username: user.id, name: user.name, active: true };
  }
  fsSync.mkdirSync(path.join(baseDir, 'contents', 'config'), { recursive: true });
  fsSync.writeFileSync(
    path.join(baseDir, 'contents', 'config', 'users.json'),
    JSON.stringify({
      users: Object.fromEntries(
        Object.entries(users).map(([id, user]) => [
          id,
          { ...user, groups: id === PUBLISHER.id ? ['publishers'] : ['sales'] }
        ])
      )
    })
  );
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
  platform = { defaultLanguage: 'en', aiAcknowledgement: { enabled: false } };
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
  publisherMayPublish = true;
  configCache.setCacheEntry('config/features.json', { agents: true, agentLearning: true });
  configCache.setCacheEntry('config/platform.json', platform);
  setGroups();
});

describe('provided agent learning: a pass', () => {
  it('reads no words of the people who use it, and keeps only instructions', async () => {
    const agent = await provide();
    await endedRun(agent.id, 'g-1');
    const calls = [];
    const llm = {
      async complete(params) {
        calls.push(params);
        const runs = JSON.parse(params.messages[1].content.match(/<runs>\n([\s\S]*)\n<\/runs>/)[1]);
        return {
          content: JSON.stringify({
            lessons: [
              {
                match: null,
                kind: 'instruction',
                text: 'Ask which customer is meant.',
                why: 'A person had to say it.',
                critical: true,
                runs: runs.map(run => run.ref)
              },
              {
                match: null,
                kind: 'memory',
                text: 'Grace works on ACME Corp.',
                why: 'Said in a run.',
                critical: true,
                runs: runs.map(run => run.ref)
              }
            ]
          })
        };
      }
    };
    const chats = {
      async getMessages() {
        return { messages: [{ role: 'user', content: 'My salary is secret' }] };
      }
    };
    const result = await runLearningPass(
      agent,
      { user: PUBLISHER, now: NOW, trigger: 'owner' },
      { llm, model: { id: 'house-model' }, chats }
    );
    assert.equal(result.runs, 1);
    const [system, data] = calls[0].messages;
    assert.ok(system.content.includes(PROVIDED_LEARNING_NOTE));
    assert.doesNotMatch(data.content, /salary|ACME|Say which customer/);
    const lessons = await getAgentLessonStore().list(agent.id);
    assert.deepEqual(
      lessons.map(lesson => lesson.kind),
      ['instruction'],
      'the memory finding is dropped'
    );
  });
});

describe('provided agent learning: publishers decide', () => {
  it('lists lessons with every run as a count, and adds an approved instruction as a version', async () => {
    const agent = await provide();
    const lesson = await proposed(agent, 'instruction', 'Ask which customer is meant.');
    const listed = await drive(admin.lessons, { user: PUBLISHER, params: { agentId: agent.id } });
    assert.equal(listed.statusCode, 200, JSON.stringify(listed.body));
    const item = listed.body.items.find(entry => entry.id === lesson.id);
    assert.deepEqual(item.ownRuns, [], 'no links into the chats of the people who use it');
    assert.equal(item.othersRuns, 2);

    const approved = await drive(admin.approve, {
      user: PUBLISHER,
      params: { agentId: agent.id, lessonId: lesson.id },
      body: { text: 'Ask which customer is meant first.' }
    });
    assert.equal(approved.statusCode, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.agentVersion, agent.version + 1);
    const stored = await getAgentRepository().get(agent.id);
    assert.match(stored.content.instructions, /Ask which customer is meant first\.$/);
  });

  it('refuses to approve a memory lesson, and lets nobody but publishers decide', async () => {
    const agent = await provide();
    const memory = await proposed(agent, 'memory', 'Grace works on ACME Corp.');
    const refused = await drive(admin.approve, {
      user: PUBLISHER,
      params: { agentId: agent.id, lessonId: memory.id }
    });
    assert.equal(refused.statusCode, 400, JSON.stringify(refused.body));
    const rejected = await drive(admin.reject, {
      user: PUBLISHER,
      params: { agentId: agent.id, lessonId: memory.id }
    });
    assert.equal(rejected.statusCode, 200, JSON.stringify(rejected.body));

    const other = await proposed(agent, 'instruction', 'Ask first.');
    const notAllowed = await drive(admin.approve, {
      user: GRACE,
      params: { agentId: agent.id, lessonId: other.id }
    });
    assert.equal(notAllowed.statusCode, 403, JSON.stringify(notAllowed.body));
  });
});

describe('provided agent learning: the check of a proposal', () => {
  it('answers again only runs of its own identity, never of the people who use it', async () => {
    const agent = await provide();
    const lesson = await proposed(agent, 'instruction', 'Ask which customer is meant.');
    const notAllowed = await drive(admin.check, {
      user: GRACE,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(notAllowed.statusCode, 403, JSON.stringify(notAllowed.body));
    const res = await drive(admin.check, {
      user: PUBLISHER,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.lesson.check.status, 'not_possible');
  });
});

describe('provided agent learning: the nightly pass', () => {
  it('runs as the publisher who saved it, while they may publish', async () => {
    const agent = await provide();
    assert.equal(agent.ownerPrincipal?.userId, PUBLISHER.id, 'the save kept a snapshot');
    const learner = await learnerOf(agent, { resolveOwner: resolveOwnerPrincipal });
    assert.equal(learner?.id, PUBLISHER.id);

    const passed = [];
    await runNightlyLearning({
      runPass: async (each, { user }) => passed.push([each.id, user.id])
    });
    assert.deepEqual(
      passed.filter(([id]) => id === agent.id),
      [[agent.id, PUBLISHER.id]]
    );

    publisherMayPublish = false;
    setGroups();
    assert.equal(await learnerOf(agent, { resolveOwner: resolveOwnerPrincipal }), null);
  });

  it('runs as its own identity when it has one', async () => {
    const agent = await provide();
    const withIdentity = { ...agent, identity: { mode: 'own', groups: ['sales'] } };
    const identity = { id: `agent:${agent.id}`, groups: ['sales'] };
    const learner = await learnerOf(withIdentity, {
      resolveOwner: () => assert.fail('the publisher is not asked'),
      resolveIdentity: async () => ({ ok: true, principal: identity })
    });
    assert.equal(learner, identity);
  });

  it('forgets the publisher and who decided its lessons when the publisher is deleted', async () => {
    const agent = await provide();
    const lesson = await proposed(agent, 'instruction', 'Ask first.');
    const approved = await drive(admin.approve, {
      user: PUBLISHER,
      params: { agentId: agent.id, lessonId: lesson.id }
    });
    assert.equal(approved.statusCode, 200, JSON.stringify(approved.body));
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'agents');
    const result = await step.run(PUBLISHER.id);
    assert.ok(result.lessonDecidersForgotten >= 1);
    const stored = await getAgentRepository().get(agent.id);
    assert.equal(stored.ownerPrincipal, undefined);
    const after = await getAgentLessonStore().get(agent.id, lesson.id);
    assert.deepEqual(after.decidedBy, { id: null, name: null });
    assert.equal(after.status, 'approved');
  });
});
