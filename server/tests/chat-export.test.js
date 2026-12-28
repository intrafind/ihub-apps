// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An export of chats from the request to the files: who may start, see, download and stop it,
 * what the encrypted files hold, how it goes on after a restart and when it is deleted.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';

const contents = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-export-'));
process.env.CONTENTS_DIR = contents;

const { default: configCache } = await import('../configCache.js');
const { GOVERNANCE_GROUP_ID } = await import('../../shared/governance.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: registerGovernanceRoutes } = await import('../routes/admin/governance.js');
const { default: registerChatExportRoutes } = await import('../routes/chatExports.js');
const {
  default: chatExports,
  ownChatExports,
  sweepChatExports
} = await import('../services/chatExport/ChatExportService.js');
const { chatExportJobEnded, executeChatExportJob } =
  await import('../services/chatExport/chatExportJob.js');
const { getChatExportRepository } = await import('../services/chatExport/ChatExportRepository.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');
const { resolvePrincipal } = await import('../services/loop/runIdentity.js');
const { queryAuditLog, flushAuditLog } = await import('../services/AuditLogService.js');
const { default: tokenStorageService } = await import('../services/TokenStorageService.js');

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPORTS = '/api/admin/governance/exports';
const OWN = '/api/chat-exports';
const SETTINGS = '/api/admin/governance/settings';
const usersFile = path.join(contents, 'config', 'users.json');

const member = (name, internalGroups = [GOVERNANCE_GROUP_ID]) => ({
  username: name.toLowerCase(),
  name,
  email: `${name.toLowerCase()}@example.com`,
  internalGroups
});
const USERS = {
  gwen: member('Gwen'),
  gil: member('Gil'),
  ada: member('Ada', ['users']),
  bob: member('Bob', ['users'])
};
const writeUsers = users => fs.writeFile(usersFile, JSON.stringify({ users }));

/** The caller by a header: `gwen` and `gil` are members, `root` is an admin who is none. */
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const id = req.get('x-user');
  req.user = {
    id,
    username: id,
    isAdmin: id === 'root',
    isGovernance: id in USERS && id[0] === 'g'
  };
  next();
});
registerGovernanceRoutes(app);
registerChatExportRoutes(app);
app.use(errorHandler);
const as = (id, method, url) => request(app)[method](url).set('x-user', id);

/** Runs a job in this process, like the executor does. */
const executor = {
  jobs: [],
  isHeld: false,
  limits: {},
  async submit(spec) {
    const job = { spec, abort: new AbortController() };
    executor.jobs.push(job);
    if (!executor.isHeld) job.ended = executor.run(job);
  },
  run: job =>
    executeChatExportJob(
      { head: { runId: job.spec.runId, recipe: job.spec.recipe }, signal: job.abort.signal },
      { limits: { freeBytes: async () => null, ...executor.limits } }
    ),
  async cancel(runId) {
    const job = executor.jobs.find(({ spec }) => spec.runId === runId);
    job.abort.abort(Object.assign(new Error('stop'), { code: 'STOP_REQUESTED' }));
  }
};

/** The files of a ZIP file by name, opened with the password. */
async function unpack(data, password) {
  const reader = new ZipReader(new Uint8ArrayReader(data), { password });
  const files = {};
  for (const entry of await reader.getEntries()) {
    assert.equal(entry.encrypted, true, entry.filename);
    files[entry.filename] = Buffer.from(await entry.getData(new Uint8ArrayWriter()));
  }
  return files;
}

const binary = (res, done) => {
  const chunks = [];
  res.on('data', chunk => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('an export of chats', () => {
  let storage;
  let chats;

  /** A chat of `ownerId`, with a question and an answer. */
  async function addChat(id, ownerId, { at, question = 'Hello?', ...chat } = {}) {
    await chats.ensureChat({ chatId: id, ownerId, appId: 'chat', modelId: 'm1', ...chat });
    await chats.appendMessage(id, { role: 'user', content: question, ts: at });
    return (await chats.appendMessage(id, { role: 'assistant', content: `Re: ${question}` }))
      .message;
  }

  before(async () => {
    await fs.mkdir(path.dirname(usersFile), { recursive: true });
    configCache.setCacheEntry('config/platform.json', {});
    await tokenStorageService.initializeEncryptionKey?.();
    storage = await bootstrapStorage({
      storage: {
        provider: 'filesystem',
        filesystem: { baseDir: path.join(contents, 'data'), flushIntervalMs: 25 }
      }
    });
    chats = getChatRepository();
    chatExports.deps.executor = executor;
    ownChatExports.deps.executor = executor;
  });
  after(async () => {
    await shutdownStorageBootstrap();
    await fs.rm(contents, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  beforeEach(async () => {
    await writeUsers(USERS);
    Object.assign(executor, { jobs: [], isHeld: false, limits: {} });
    const repository = getChatExportRepository();
    for (const { id } of await repository.list()) await repository.remove(id);
    for await (const { key } of storage.documents.scan('chats')) {
      await chats.deleteChat(key);
    }
  });

  const start = async (what = {}, user = 'gwen') => {
    const response = await as(user, 'post', EXPORTS).send(what);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    await executor.jobs.at(-1).ended;
    return response.body;
  };
  const view = async (id, user = 'gwen') => (await as(user, 'get', `${EXPORTS}/${id}`)).body;
  const filesOf = async ({ id, password }) => {
    const { files } = await view(id);
    const all = [];
    for (let number = 1; number <= files.length; number += 1) {
      const response = await as('gwen', 'get', `${EXPORTS}/${id}/files/${number}`)
        .buffer(true)
        .parse(binary);
      assert.equal(response.status, 200);
      assert.equal(response.body.length, files[number - 1].bytes);
      all.push(await unpack(response.body, password));
    }
    return all;
  };
  const storedFiles = async () => {
    const keys = [];
    for await (const { key } of storage.blobs.scan('chat-export-files')) keys.push(key);
    return keys;
  };

  it('is for members of Governance, not for admins', async () => {
    for (const user of ['root', 'ada']) {
      assert.equal((await as(user, 'post', EXPORTS).send({})).status, 403);
      assert.equal((await as(user, 'get', EXPORTS)).status, 403);
    }
    assert.equal(executor.jobs.length, 0);
  });

  it('holds every chat with its texts, files, ratings and owners', async () => {
    const answer = await addChat('chat-a', 'ada', { question: 'Where is **the** report?' });
    await addChat('chat-b', 'someone-gone', { temporary: true });
    const scope = chats.fileScope('chat-a');
    const files = chats.fileStore();
    const put = (id, name, text, original) =>
      files.put(scope, {
        id,
        name,
        mimeType: 'text/plain',
        text,
        originalBuffer: Buffer.from(original),
        ownerId: 'ada'
      });
    await put('f1', 'report.txt', 'read', 'the original');
    await put('f2', 'old.txt', 'only the text', 'gone');
    await files.discardOriginal(scope, 'f2');
    await chats.artifactStore().put(chats.artifactScope('chat-a'), {
      kind: 'file',
      mimeType: 'text/csv',
      data: Buffer.from('a;b'),
      name: 'table.csv'
    });
    await fs.mkdir(path.join(contents, 'data'), { recursive: true });
    await fs.writeFile(
      path.join(contents, 'data', 'feedback.jsonl'),
      [1, 5]
        .map(rating => JSON.stringify({ chatId: 'chat-a', messageId: answer.id, rating }))
        .join('\n')
    );

    const started = await start();
    assert.match(started.password, /^([a-z2-9]{4}-){5}[a-z2-9]{4}$/);
    const done = await view(started.id);
    assert.equal(done.status, 'done');
    assert.equal(done.password, undefined);
    assert.deepEqual(done.counts, { chats: 2, messages: 4, files: 3, missingFiles: 0 });

    const [zip, ...more] = await filesOf(started);
    assert.equal(more.length, 0);
    const day = new Date().toISOString().slice(0, 10);
    const folder = `chats/${day}_chat-a`;
    assert.deepEqual(
      Object.keys(zip).sort(),
      [
        `${folder}/chat.json`,
        `${folder}/chat.md`,
        `${folder}/files/old.txt.txt`,
        `${folder}/files/report.txt`,
        `${folder}/files/table.csv`,
        `chats/${day}_chat-b/chat.json`,
        `chats/${day}_chat-b/chat.md`,
        'README.md',
        'overview.json',
        'people.json'
      ].sort()
    );
    assert.equal(zip[`${folder}/files/report.txt`].toString(), 'the original');
    assert.equal(zip[`${folder}/files/old.txt.txt`].toString(), 'only the text');

    const chat = JSON.parse(zip[`${folder}/chat.json`]);
    assert.equal(chat.version, 1);
    assert.equal(chat.person.name, 'Ada');
    assert.deepEqual(
      chat.messages.map(({ role, text }) => [role, text]),
      [
        ['user', 'Where is **the** report?'],
        ['assistant', 'Re: Where is **the** report?']
      ]
    );
    assert.equal(chat.messages[1].rating.value, 5);
    assert.match(zip[`${folder}/chat.md`].toString(), /- Person: Ada\n/);
    assert.equal(JSON.parse(zip[`chats/${day}_chat-b/chat.json`]).kind, 'temporary');
    assert.deepEqual(
      JSON.parse(zip['people.json']).people.map(({ id, kind }) => [id, kind]),
      [
        ['ada', 'person'],
        ['someone-gone', 'unknown']
      ]
    );
    const overview = JSON.parse(zip['overview.json']);
    assert.equal(overview.chats, 2);
    assert.equal(overview.retention.chatDays, 90);
  });

  it('holds a rating that names the answer by its question, and the latest of both', async () => {
    const { id: chatId } = await chats.ensureChat({ chatId: 'chat-r', ownerId: 'ada' });
    const answers = [];
    for (const runId of ['run-1', 'run-2', 'run-3']) {
      const question = { role: 'user', content: 'Hello?', runId, clientMessageId: `x-${runId}` };
      await chats.appendMessage(chatId, question);
      const answer = { role: 'assistant', content: 'Hi', runId };
      answers.push((await chats.appendMessage(chatId, answer)).message.id);
    }
    const rate = (messageId, rating, day) =>
      JSON.stringify({ chatId, messageId, rating, timestamp: `2026-01-0${day}T00:00:00Z` });
    await fs.writeFile(
      path.join(contents, 'data', 'feedback.jsonl'),
      [
        rate('x-run-1', 4, 1),
        rate(answers[1], 1, 1),
        rate('x-run-2', 5, 2),
        rate('x-run-3', 1, 1),
        rate(answers[2], 3, 2)
      ].join('\n')
    );
    const [zip] = await filesOf(await start());
    const name = Object.keys(zip).find(file => file.endsWith('chat-r/chat.json'));
    assert.deepEqual(
      JSON.parse(zip[name]).messages.map(({ rating }) => rating?.value),
      [undefined, 4, undefined, 5, undefined, 3]
    );
  });

  it('cannot be opened without the password, which is not kept', async () => {
    await addChat('chat-a', 'ada');
    const started = await start();
    await assert.rejects(filesOf({ ...started, password: 'wrong' }));
    assert.equal((await getChatExportRepository().get(started.id)).password, null);
  });

  it('of one person holds what is filed under the id and the pseudonym, and nothing else', async () => {
    const pseudonym = (await resolvePrincipal({ id: 'ada' }, { mode: 'pseudonymized' })).id;
    await addChat('chat-a', 'ada');
    await addChat('chat-p', pseudonym);
    await addChat('chat-b', 'bob');
    const [zip] = await filesOf(await start({ userId: 'ada' }));
    const ids = Object.keys(zip)
      .filter(name => name.endsWith('chat.json'))
      .map(name => JSON.parse(zip[name]))
      .map(({ id, person }) => [id, person.name]);
    assert.deepEqual(ids, [
      ['chat-a', 'Ada'],
      ['chat-p', 'Ada']
    ]);
    assert.equal(JSON.parse(zip['people.json']).people.length, 1);
    assert.equal((await as('gwen', 'post', EXPORTS).send({ userId: 'nobody' })).status, 404);
  });

  it('takes the chats that were active in the period', async () => {
    const { isInPeriod } = await import('../services/chat/chatPeriod.js');
    const chat = { createdAt: '2026-03-10T23:00:00Z', lastMessageAt: '2026-03-20T01:00:00Z' };
    for (const [from, to, expected] of [
      [null, null, true],
      ['2026-03-15', '2026-03-16', true],
      ['2026-03-20', null, true],
      ['2026-03-21', null, false],
      [null, '2026-03-10', true],
      [null, '2026-03-09', false]
    ]) {
      assert.equal(isInPeriod(chat, { from, to }), expected, `${from} ${to}`);
    }
    for (const what of [{ from: '2026-02-30' }, { from: '2026-03-02', to: '2026-03-01' }]) {
      assert.equal((await as('gwen', 'post', EXPORTS).send(what)).status, 400);
    }
  });

  it('is split into files, and goes on with the next chat after a restart', async () => {
    for (const id of ['chat-1', 'chat-2', 'chat-3']) await addChat(id, 'ada');
    executor.isHeld = true;
    // Every chat fills a file.
    executor.limits = { partBytes: 1, chunkBytes: 100 };
    const started = await start();
    const [job] = executor.jobs;
    // The server shuts down after the second chat.
    const repository = getChatExportRepository();
    const update = repository.update.bind(repository);
    repository.update = async (id, change) => {
      const record = await update(id, change);
      if (record?.parts.length === 2) {
        job.abort.abort(Object.assign(new Error('down'), { code: 'SHUTDOWN' }));
      }
      return record;
    };
    try {
      assert.deepEqual(await executor.run(job), { release: true });
    } finally {
      delete repository.update;
    }
    assert.equal((await view(started.id)).status, 'running');
    await repository.putChunk(started.id, 'half', 0, Buffer.from('left by the first process'));

    job.abort = new AbortController();
    assert.equal((await executor.run(job)).state, 'done');
    const files = await filesOf(started);
    assert.equal(files.length, 4);
    const names = files.flatMap(zip => Object.keys(zip).filter(name => name.endsWith('.json')));
    assert.deepEqual(
      names.map(name => name.replace(/^chats\/[\d-]+_/, '')),
      ['chat-1/chat.json', 'chat-2/chat.json', 'chat-3/chat.json', 'people.json', 'overview.json']
    );
    assert.equal(JSON.parse(files[3]['overview.json']).chats, 3);
    assert.equal(JSON.parse(files[3]['overview.json']).zipFiles, 4);
    assert.ok((await storedFiles()).every(key => !key.includes('__half__')));
  });

  it('is seen by every member, downloaded by the one who started it, and stopped by any', async () => {
    await addChat('chat-a', 'ada');
    const { id } = await start();
    const seen = await view(id, 'gil');
    assert.deepEqual([seen.isOwn, seen.startedBy.name], [false, 'Gwen']);
    const refused = await as('gil', 'get', `${EXPORTS}/${id}/files/1`);
    assert.deepEqual([refused.status, refused.body.code], [403, 'CHAT_EXPORT_NOT_YOURS']);
    assert.equal((await as('gwen', 'get', `${EXPORTS}/${id}/files/2`)).status, 404);
    assert.equal((await as('gwen', 'get', `${EXPORTS}/${id}/files/x`)).status, 404);
    assert.equal((await as('gil', 'delete', `${EXPORTS}/${id}`)).status, 204);
    assert.equal((await as('gwen', 'get', `${EXPORTS}/${id}`)).status, 404);
    assert.deepEqual(await storedFiles(), []);
  });

  it('that is stopped while it runs leaves nothing behind', async () => {
    await addChat('chat-a', 'ada');
    executor.isHeld = true;
    const { id } = await start();
    assert.equal((await as('gwen', 'post', EXPORTS).send({})).body.code, 'CHAT_EXPORT_RUNNING');
    const [job] = executor.jobs;
    executor.limits = {
      freeBytes: async () => {
        await as('gwen', 'delete', `${EXPORTS}/${id}`);
        return null;
      }
    };
    assert.equal((await executor.run(job)).state, 'cancelled');
    assert.deepEqual(await storedFiles(), []);
    assert.deepEqual((await as('gwen', 'get', EXPORTS)).body, { items: [] });
  });

  it('fails when there is no space, and when the person lost the right', async () => {
    await addChat('chat-a', 'ada');
    executor.limits = { freeBytes: async () => 1024 };
    const full = await start();
    assert.deepEqual((await view(full.id)).error, { code: 'EXPORT_NO_SPACE' });

    executor.isHeld = true;
    executor.limits = {};
    const late = await start();
    await writeUsers({ ...USERS, gwen: member('Gwen', ['users']) });
    assert.equal((await executor.run(executor.jobs.at(-1))).code, 'EXPORT_RIGHT_LOST');
    const failed = await view(late.id);
    assert.deepEqual([failed.status, failed.files], ['failed', []]);
    assert.equal((await getChatExportRepository().get(late.id)).password, null);
  });

  it('is marked as failed when its job ends without it', async () => {
    executor.isHeld = true;
    const { id } = await start();
    const { runId, recipe } = executor.jobs[0].spec;
    await chatExportJobEnded({ runId, recipe }, { state: 'failed', code: 'RUN_CRASHED' });
    assert.equal((await view(id)).error.code, 'EXPORT_FAILED');
  });

  it('is gone a day after it ended', async () => {
    await addChat('chat-a', 'ada');
    const { id } = await start();
    assert.equal(await sweepChatExports({ now: Date.now() + DAY_MS - 60_000 }), 0);
    assert.equal(await sweepChatExports({ now: Date.now() + DAY_MS + 60_000 }), 1);
    assert.equal(await getChatExportRepository().get(id), null);
    assert.deepEqual(await storedFiles(), []);
  });

  it('is on record: start, end, download and deletion, without a title or a text', async () => {
    await addChat('chat-a', 'ada', { question: 'A secret question' });
    const started = await start({ userId: 'ada', from: '2026-01-01' });
    await filesOf(started);
    await as('gwen', 'delete', `${EXPORTS}/${started.id}`);
    await flushAuditLog?.();
    const { entries } = await queryAuditLog({ resource: 'chatExport', q: started.id });
    assert.deepEqual(entries.map(({ action }) => action).sort(), [
      'create',
      'delete',
      'export',
      'export'
    ]);
    const text = JSON.stringify(entries);
    assert.match(text, /the chats of ada from 2026-01-01/);
    assert.ok(!text.includes('secret'));
    const record = await as('gwen', 'get', '/api/admin/governance/record?kind=exports');
    assert.ok(record.body.items.some(({ resourceId }) => resourceId === started.id));
  });

  describe('of the own chats', () => {
    const platform = (enabled, apps = []) => {
      configCache.setCacheEntry('config/platform.json', { chats: { ownExport: { enabled } } });
      configCache.setCacheEntry('config/apps.json', apps);
    };
    beforeEach(() => platform(true));
    after(() => platform(false));

    const startOwn = async (user = 'ada', what = {}) => {
      const response = await as(user, 'post', OWN).send(what);
      assert.equal(response.status, 201, JSON.stringify(response.body));
      await executor.jobs.at(-1).ended;
      return response.body;
    };
    const download = (user, id) =>
      as(user, 'get', `${OWN}/${id}/files/1`).buffer(true).parse(binary);
    /** The files of a ZIP file that has no password. */
    const open = async data => {
      const files = {};
      for (const entry of await new ZipReader(new Uint8ArrayReader(data)).getEntries()) {
        assert.equal(entry.encrypted, false, entry.filename);
        files[entry.filename] = Buffer.from(await entry.getData(new Uint8ArrayWriter())).toString();
      }
      return files;
    };
    const chatIds = files =>
      Object.keys(files)
        .filter(name => name.endsWith('/chat.json'))
        .map(name => JSON.parse(files[name]).id);

    it('holds only these, without a password', async () => {
      const pseudonym = (await resolvePrincipal({ id: 'ada' }, { mode: 'pseudonymized' })).id;
      await addChat('chat-a', 'ada');
      await addChat('chat-p', pseudonym);
      await addChat('chat-b', 'bob');
      // Naming somebody else changes nothing.
      const started = await startOwn('ada', { userId: 'bob' });
      assert.deepEqual([started.scope, started.person.id], ['own', 'ada']);
      assert.ok(!('password' in started));
      const files = await open((await download('ada', started.id)).body);
      assert.deepEqual(chatIds(files), ['chat-a', 'chat-p']);
      assert.deepEqual(
        JSON.parse(files['people.json']).people.map(({ id }) => id),
        ['ada']
      );
      assert.ok(!/password/.test(files['README.md']));
      assert.ok(!Object.values(files).some(text => text.includes('bob')));
    });

    it('works for a person without a stored account', async () => {
      await addChat('chat-s', 'sso-user');
      const { id } = await startOwn('sso-user');
      const files = await open((await download('sso-user', id)).body);
      assert.deepEqual(chatIds(files), ['chat-s']);
      assert.match(files[Object.keys(files).find(name => name.endsWith('chat.md'))], /sso-user/);
    });

    it('leaves out what iHub keeps for itself, and the chats of apps without exports', async () => {
      platform(true, [{ id: 'closed', enabled: true, features: { export: false } }]);
      await addChat('chat-a', 'ada');
      await chats.appendMessage('chat-a', {
        role: 'assistant',
        content: 'Hi',
        turn: { system: 'internal' }
      });
      await addChat('chat-c', 'ada', { appId: 'closed' });
      const { id } = await startOwn();
      const files = await open((await download('ada', id)).body);
      assert.deepEqual(chatIds(files), ['chat-a']);
      assert.ok(!Object.values(files).some(text => text.includes('internal')));
      const { counts } = (await as('ada', 'get', `${OWN}/${id}`)).body;
      assert.deepEqual([counts.chats, counts.leftOutChats], [1, 1]);
      // Governance gets all of it.
      const [zip] = await filesOf(await start({ userId: 'ada' }));
      assert.deepEqual(Object.keys(zip).filter(name => name.endsWith('chat.json')).length, 2);
    });

    it('is seen by nobody else, not by Governance either', async () => {
      await addChat('chat-a', 'ada');
      const { id } = await startOwn();
      for (const [user, path] of [
        ['bob', OWN],
        ['gwen', OWN],
        ['gwen', EXPORTS]
      ]) {
        assert.deepEqual((await as(user, 'get', path)).body, { items: [] }, `${user} ${path}`);
        for (const method of ['get', 'delete']) {
          assert.equal((await as(user, method, `${path}/${id}`)).status, 404, `${user} ${path}`);
        }
        assert.equal((await as(user, 'get', `${path}/${id}/files/1`)).status, 404);
      }
      assert.equal((await download('ada', id)).status, 200);
      assert.equal((await as('anonymous', 'get', OWN)).status, 401);
    });

    it('is replaced by the next one, and does not stand in the way of Governance', async () => {
      await addChat('chat-g', 'gwen');
      const governance = await start();
      const first = await startOwn('gwen');
      executor.isHeld = true;
      const second = await startOwn('gwen');
      assert.deepEqual(
        (await as('gwen', 'get', OWN)).body.items.map(({ id }) => id),
        [second.id]
      );
      assert.ok(!(await storedFiles()).some(key => key.startsWith(first.id)));
      assert.equal((await as('gwen', 'post', OWN).send({})).body.code, 'CHAT_EXPORT_RUNNING');
      assert.equal((await view(governance.id)).status, 'done');
      await start();
    });

    it('is refused while it is switched off, also when it waits or is finished', async () => {
      await addChat('chat-a', 'ada');
      const done = await startOwn();
      executor.isHeld = true;
      const waiting = await startOwn('bob');
      platform(false);
      for (const response of [
        await as('ada', 'post', OWN).send({}),
        await as('ada', 'get', `${OWN}/${done.id}/files/1`)
      ]) {
        assert.deepEqual([response.status, response.body.code], [403, 'CHAT_EXPORT_NOT_ALLOWED']);
      }
      assert.equal((await executor.run(executor.jobs.at(-1))).code, 'EXPORT_RIGHT_LOST');
      assert.equal((await as('bob', 'get', `${OWN}/${waiting.id}`)).body.status, 'failed');
      assert.equal((await as('ada', 'delete', `${OWN}/${done.id}`)).status, 204);
    });

    it('is switched by admins and members, on record', async () => {
      const file = path.join(contents, 'config', 'platform.json');
      await fs.writeFile(file, JSON.stringify({ chats: { retentionDays: 30 } }));
      await configCache.refreshCacheEntry('config/platform.json');
      assert.deepEqual((await as('root', 'get', SETTINGS)).body, { ownChatExport: false });
      assert.equal((await as('ada', 'get', SETTINGS)).status, 403);
      const set = (user, ownChatExport) => as(user, 'patch', SETTINGS).send({ ownChatExport });
      assert.equal((await set('ada', true)).status, 403);
      assert.equal((await set('root', 'yes')).status, 400);
      for (const user of ['gwen', 'root']) {
        assert.deepEqual((await set(user, true)).body, { ownChatExport: true });
      }
      assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).chats, {
        retentionDays: 30,
        ownExport: { enabled: true }
      });
      assert.deepEqual((await set('root', false)).body, { ownChatExport: false });
      await flushAuditLog?.();
      const { body } = await as('gwen', 'get', '/api/admin/governance/record?kind=changes');
      // The second member changed nothing.
      assert.deepEqual(
        body.items.map(({ summary }) => summary),
        [
          'No longer allows people to export the chats of their own',
          'Allowed people to export the chats of their own'
        ]
      );
    });
  });
});
