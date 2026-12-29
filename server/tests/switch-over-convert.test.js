// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reading an export in a process of its own (`services/switchOver/convertProcess.js`): the result
 * is that of the converter, an export that needs too much memory or time ends only that process,
 * and the server goes on answering meanwhile.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { PARTS_KEPT } from '../../shared/switchover/ledger.js';
import { convertUpload } from '../services/switchOver/convert.js';
import { receive, send } from '../services/switchOver/convertPipe.js';
import { convertInProcess, processMemoryMb } from '../services/switchOver/convertProcess.js';
import { SWITCH_OVER_LIMITS } from '../services/switchOver/limits.js';

const MB = 1024 * 1024;
const OPTIONS = {
  limits: SWITCH_OVER_LIMITS.unpacked,
  language: 'en',
  models: {},
  appIds: ['desk'],
  integrationIds: []
};
const file = (name, content) => ({ name, bytes: new TextEncoder().encode(content) });
const gpts = (extra = '') =>
  file(
    'gpts.json',
    `{"object":"list","data":[{"object":"compliance.workspace.gpt","id":"g-1","latest_config":` +
      `{"object":"list","data":[{"object":"compliance.workspace.gpt.configuration","id":"k",` +
      `"name":"Desk","instructions":"Be brief.","files":{"object":"list","data":[{"id":"file-1",` +
      `"object":"compliance.workspace.gpt.file","name":"a.txt","created_at":1}]}${extra}}]}}]}`
  );

describe('an export read in a process of its own', () => {
  it('gives what the converter gives, files included', async () => {
    const uploads = [gpts(), file('a.txt', 'Hello')];
    const here = await convertUpload(uploads, OPTIONS);
    const there = await convertInProcess(uploads, OPTIONS);
    assert.deepEqual(there.assistants, here.assistants);
    assert.deepEqual(there.totals, here.totals);
    assert.deepEqual(JSON.parse(Buffer.from(there.content)), JSON.parse(Buffer.from(here.content)));
    assert.deepEqual([...there.files.keys()], [...here.files.keys()]);
    assert.equal(Buffer.from([...there.files.values()][0]).toString(), 'Hello');
    assert.equal(JSON.parse(Buffer.from(there.content)).assistants[0].app.id, 'desk-2');
  });

  it('refuses what is no export with the same error', async () => {
    await assert.rejects(convertInProcess([file('notes.txt', 'hi')], OPTIONS), {
      name: 'ExportError',
      code: 'unknownFormat'
    });
  });

  it('ends at its memory limit, and this process goes on', async () => {
    const bomb = gpts(`,"extra":[${'0,'.repeat(3_000_000)}0]`);
    await assert.rejects(convertInProcess([bomb], OPTIONS, { memoryMb: 256 }), {
      name: 'ExportError',
      code: 'memory'
    });
  });

  it('ends at its time limit', async () => {
    const started = Date.now();
    await assert.rejects(convertInProcess([gpts()], OPTIONS, { timeoutMs: 1 }), {
      name: 'ExportError',
      code: 'timeout'
    });
    assert.ok(Date.now() - started < 20_000);
  });

  it('leaves the event loop free', async () => {
    const chats = Array.from({ length: 40_000 }, (_, n) => ({
      messageId: `m${n}`,
      conversationId: `c${n >> 1}`,
      parentMessageId: n % 2 ? `m${n - 1}` : null,
      isCreatedByUser: n % 2 === 0,
      text: 'hello world '.repeat(20)
    }));
    const agents = [
      { id: 'agent_1', name: 'A', instructions: 'i', provider: 'openAI', model: 'm' }
    ];
    let turns = 0;
    const timer = setInterval(() => (turns += 1), 20);
    const started = performance.now();
    const { totals } = await convertInProcess(
      [file('agents.json', JSON.stringify(agents)), file('messages.json', JSON.stringify(chats))],
      OPTIONS
    );
    clearInterval(timer);
    const possible = (performance.now() - started) / 20;
    assert.equal(totals.entered, totals.accounted);
    // Converted in this process it would be a handful.
    assert.ok(turns > possible / 4, `${turns} of ${Math.round(possible)} turns`);
  });
});

describe('a report of thousands of chats', () => {
  const agents = JSON.stringify([
    { id: 'agent_1', name: 'A', instructions: 'i', provider: 'openAI', model: 'm', tools: ['x'] }
  ]);
  const read = async uploads => {
    const converted = await convertUpload(uploads, OPTIONS);
    const { report } = JSON.parse(Buffer.from(converted.content));
    return { totals: converted.totals, report };
  };

  it('counts a message as one value and lists only so many of them', async () => {
    const messages = Array.from({ length: PARTS_KEPT + 7 }, (_, n) => ({
      messageId: `m${n}`,
      conversationId: `c${n}`,
      parentMessageId: null,
      isCreatedByUser: true,
      text: `Question ${n}`,
      metadata: { a: { b: n } }
    }));
    const alone = await read([file('agents.json', agents)]);
    const both = await read([
      file('agents.json', agents),
      file('messages.json', JSON.stringify(messages))
    ]);
    assert.equal(both.totals.entered, both.totals.accounted);
    assert.equal(both.totals.entered - alone.totals.entered, messages.length);
    const cut = both.report.filter(({ moreParts }) => moreParts > 0);
    assert.equal(cut.length, 1);
    assert.equal(cut[0].parts.length, PARTS_KEPT);
    assert.equal(cut[0].parts.length + cut[0].moreParts, messages.length);
    // Every setting of the assistant is listed.
    assert.ok(alone.report.every(({ moreParts }) => moreParts === 0));
  });
});

describe('the memory of that process', () => {
  it('is a third of a small container at most', () => {
    assert.equal(processMemoryMb(null), SWITCH_OVER_LIMITS.convert.memoryMb);
    assert.equal(processMemoryMb(16 * 1024 * MB), SWITCH_OVER_LIMITS.convert.memoryMb);
    assert.equal(processMemoryMb(3 * 1024 * MB), 1024);
    assert.equal(processMemoryMb(100 * MB), 256);
  });
});

describe('the pipe to that process', () => {
  const through = async (head, files, cut) => {
    const stream = new PassThrough();
    const got = receive(stream);
    if (!cut) await Promise.all([send(stream, head, files), got.catch(() => {})]);
    else stream.end(Buffer.from([0, 0, 0, 9, 1]));
    return got;
  };

  it('keeps every file as it is, empty ones too', async () => {
    const files = [new Uint8Array(0), Uint8Array.of(1, 2, 3), new Uint8Array(200_000).fill(7)];
    const got = await through({ a: 'ä' }, [...files, new Uint8Array(0)]);
    assert.deepEqual(got.head, { a: 'ä' });
    assert.deepEqual(got.files, [...files, new Uint8Array(0)]);
  });

  it('says when a message is not whole', async () => {
    await assert.rejects(through(null, [], true), /not whole/);
  });
});
