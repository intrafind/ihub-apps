// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Case files (`docs/case-files.md`): what one holds with and without texts, what
 * is replaced in the texts, and who may save one.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_CASE_CHARS, buildCaseFile, caseFileContentOf } from '../services/caseFile/caseFile.js';
import { MAX_TEXT_CHARS, createCaseMasker } from '../services/caseFile/masker.js';

const ADA = {
  id: 'user-7f3',
  name: 'Ada von der Lovelace',
  username: 'alovelace',
  email: 'ada.lovelace@example.com'
};
const SECRET = 'Zq8-installation-key-Xw3Lm';

const hash = character => character.repeat(64);
const ref = character => `sha256:${hash(character)}`;

const QUESTION = 'Ada Lovelace asks: is https://files.example.com/ada?id=1 on 10.1.2.3 safe?';

/** A record as `buildEvidence` writes it, with something private in every place that has a text. */
function fixture() {
  const items = new Map([
    [hash('a'), { role: 'system', content: 'PRIVATE instructions of the customer' }],
    [hash('b'), { role: 'user', content: QUESTION }],
    [
      hash('c'),
      {
        type: 'function',
        function: {
          name: 'crm_search',
          description: 'PRIVATE description',
          parameters: { type: 'object', properties: { query: { type: 'string' } } }
        }
      }
    ],
    [hash('d'), { query: 'PRIVATE query', 'PRIVATE key': 1 }],
    [hash('e'), JSON.stringify({ mail: 'grace@example.com', path: '\\\\srv7\\hr\\pay.xls' })],
    [
      hash('f'),
      {
        content: `Write to grace@example.com. Key ${SECRET}.`,
        toolCalls: [{ id: 'c1', name: 'crm_search', arguments: '{"query":"PRIVATE"}' }],
        finishReason: 'stop',
        usage: { inputTokens: 10, details: { cached: 4 }, note: 'PRIVATE' }
      }
    ],
    [hash('1'), { id: 'private-app', system: 'PRIVATE prompt', name: 'PRIVATE app' }]
  ]);
  const record = {
    v: 2,
    runId: 'run-1',
    chatId: 'PRIVATE-chat',
    messageId: 'PRIVATE-message',
    userId: 'PRIVATE-user',
    startedAt: '2026-01-01T10:00:00.000Z',
    endedAt: '2026-01-01T10:00:03.000Z',
    journalEnded: true,
    ihubVersion: '6.0.0',
    app: { id: 'private-app', config: ref('1') },
    model: {
      id: 'gpt-x',
      provider: 'openai',
      modelId: 'gpt-x-1',
      settings: {
        temperature: 0.2,
        responseFormat: { schema: 'PRIVATE' },
        toolChoice: 'auto'
      }
    },
    status: 'completed',
    output: { finishReason: 'stop', usage: { inputTokens: 10 }, files: [{ artifactId: 'x' }] },
    calls: [
      {
        step: 1,
        model: 'gpt-x',
        status: 'ok',
        startedAt: '2026-01-01T10:00:00.000Z',
        endedAt: '2026-01-01T10:00:01.500Z',
        messageCount: 2,
        messages: {
          from: null,
          append: [
            { role: 'system', message: ref('a') },
            { role: 'user', message: ref('b'), files: [{ fileId: 'PRIVATE-file' }] }
          ]
        },
        tools: [ref('c')],
        config: ref('9'),
        output: ref('f'),
        newField: 'PRIVATE'
      }
    ],
    toolCalls: [
      {
        step: 1,
        toolId: 'crm_search',
        title: 'PRIVATE title',
        integration: 'PRIVATE system',
        activityKind: 'document_search',
        args: ref('d'),
        result: ref('e'),
        resultBytes: 70,
        durationMs: 12,
        error: 'PRIVATE error'
      }
    ],
    errors: [{ step: 1, code: 'TOOL_FAILED', message: 'PRIVATE message', status: 500 }],
    knowledge: [{ projectId: 'PRIVATE-project', mode: 'search', documents: 3 }]
  };
  const feedback = { rating: 1, scale: 'thumbs', comment: 'PRIVATE comment', userId: 'PRIVATE' };
  return { record, items, feedback, summary: { kind: 'chat', refs: { chatId: 'PRIVATE-chat' } } };
}

describe('a case file without texts', () => {
  let file;
  let json;
  before(async () => {
    file = await buildCaseFile(fixture());
    json = JSON.stringify(file);
  });

  it('holds nothing that was said, and no name of a person, chat, app or system', () => {
    assert.doesNotMatch(json, /PRIVATE/iu);
    assert.doesNotMatch(json, /lovelace|grace|example\.com|srv7|10\.1\.2\.3/iu);
    assert.ok(!json.includes(SECRET));
    assert.equal(file.texts, undefined);
  });

  it('says what happened: steps, tools, times, tokens, sizes, codes and the rating', () => {
    assert.equal(file.content, 'none');
    assert.equal(file.ihubVersion, '6.0.0');
    assert.equal(file.run.durationMs, 3000);
    assert.deepEqual(file.model.settings, { temperature: 0.2, toolChoice: 'auto' });
    const [call] = file.calls;
    assert.equal(call.durationMs, 1500);
    assert.deepEqual(call.messages[1], {
      role: 'user',
      files: 1,
      content: { type: 'string', chars: QUESTION.length }
    });
    assert.deepEqual(call.tools, ['crm_search']);
    assert.deepEqual(call.output.usage, { inputTokens: 10, details: { cached: 4 } });
    assert.deepEqual(call.output.toolCalls, ['crm_search']);
    const [tool] = file.toolCalls;
    assert.deepEqual(tool.arguments, {
      named: { query: { type: 'string', chars: 13 } },
      undeclared: 1
    });
    assert.equal(tool.resultBytes, 70);
    assert.equal(file.errors[0].code, 'TOOL_FAILED');
    assert.deepEqual(file.rating, {
      value: 1,
      scale: 'thumbs',
      comment: { type: 'string', chars: 15 }
    });
  });
});

describe('a case file with texts', () => {
  let file;
  let json;
  before(async () => {
    file = await buildCaseFile({ ...fixture(), content: 'masked', person: ADA, secrets: [SECRET] });
    json = JSON.stringify(file);
  });

  it('holds the texts, with what identifies people and systems replaced', () => {
    assert.match(json, /PRIVATE instructions of the customer/u);
    assert.match(json, /PRIVATE comment/u);
    assert.doesNotMatch(json, /lovelace|ada\b|grace|example\.com|srv7|pay\.xls|10\.1\.2\.3/iu);
    assert.ok(!json.includes(SECRET));
    assert.equal(
      file.texts[file.calls[0].messages[1].content.text],
      '[NAME_1] [NAME_2] asks: is [URL_1] on [IP_ADDRESS_1] safe?'
    );
  });

  it('gives one value one placeholder in the whole file, and counts them', () => {
    const answer = file.texts[file.calls[0].output.content.text];
    const result = file.texts[file.toolCalls[0].result.text];
    assert.equal(answer, 'Write to [EMAIL_1]. Key [SECRET_1].');
    assert.equal(JSON.parse(result).mail, '[EMAIL_1]');
    assert.equal(file.masked.EMAIL, 1);
  });

  it('still names no chat, person, project or connected system', () => {
    assert.doesNotMatch(
      json,
      /PRIVATE-(?:chat|message|user|project|file)|PRIVATE system|PRIVATE title/u
    );
  });
});

describe('a case file with more text than fits', () => {
  it('leaves out what does not fit, and says so', async () => {
    const { record, items } = fixture();
    const letters = [...'0123456789abc'].map(character => character.repeat(64));
    letters.forEach((id, n) => items.set(id, { role: 'user', content: `${n} `.repeat(90_000) }));
    record.calls[0].messages.append = letters.map(id => ({
      role: 'user',
      message: `sha256:${id}`
    }));
    const file = await buildCaseFile({ record, items, content: 'masked', person: ADA });
    const texts = Object.values(file.texts).reduce((sum, text) => sum + text.length, 0);
    assert.ok(texts <= MAX_CASE_CHARS);
    assert.equal(file.calls[0].messages.at(-1).content.omitted, true);
  });

  it('counts the texts as they are written, with their placeholders', async () => {
    const { record, items } = fixture();
    const letters = [...'0123456789abc'].map(character => character.repeat(64));
    letters.forEach((id, n) => items.set(id, { role: 'user', content: n + ' Ada'.repeat(49_000) }));
    record.calls[0].messages.append = letters.map(id => ({ message: `sha256:${id}` }));
    // Each name grows from three to eight characters.
    for (const person of [ADA, { name: 'Ada' }]) {
      const file = await buildCaseFile({ record, items, content: 'masked', person });
      const texts = Object.values(file.texts).reduce((sum, text) => sum + (text.length ?? 0), 0);
      assert.ok(texts > MAX_CASE_CHARS / 2 && texts <= MAX_CASE_CHARS);
    }
  });

  it('names a text again that is already in the full file', async () => {
    const { record, items } = fixture();
    const ids = [...'0123456789abc'].map(character => character.repeat(64));
    // The last one repeats the first under another reference.
    ids.forEach((id, n) => items.set(id, { role: 'user', content: `${n % 12} `.repeat(90_000) }));
    record.calls[0].messages.append = ids.map(id => ({ message: `sha256:${id}` }));
    const file = await buildCaseFile({ record, items, content: 'masked', person: ADA });
    const messages = file.calls[0].messages;
    assert.equal(messages.at(-2).content.omitted, true);
    assert.ok(messages.at(-1).content.text);
    assert.equal(messages.at(-1).content.text, messages.at(-13).content.text);
  });
});

describe('the masker', () => {
  it('drops a value that crosses the cut of a long text as a whole', () => {
    const { text, cut } = createCaseMasker().text(
      `${'x '.repeat(MAX_TEXT_CHARS / 2 - 5)}grace@example.com`
    );
    assert.equal(cut, true);
    assert.doesNotMatch(text, /grace/u);
    assert.ok(text.length <= MAX_TEXT_CHARS);
  });

  it('drops it too when placeholders made the text much shorter', () => {
    const secret = 'Zq8-installation-key-Xw3Lm-0123456789';
    const read = MAX_TEXT_CHARS + 10_000;
    const link = `https://intranet.example.com/${'a'.repeat(100)} `;
    const links = link.repeat(Math.floor((read - 20) / link.length));
    // The part that is read ends in the middle of the key.
    const source = `${links.padEnd(read - 20)}${secret}${' x'.repeat(100)}`;
    const { text, cut } = createCaseMasker({ secrets: [secret] }).text(source);
    assert.equal(cut, true);
    assert.ok(!text.includes('Zq8'));
    assert.match(text, /^\[URL_1\]/u);
  });

  it('decodes a code that is written as a code itself, or drops the text', () => {
    const masker = createCaseMasker();
    const pad = 'x'.repeat(MAX_TEXT_CHARS);
    const nested = levels =>
      `{"data":"{\\"email\\":\\"grace\\${'u005c'.repeat(levels)}u0040example.com`;
    const { text } = masker.text(`${nested(1)}\\"}","pad":"${pad}"}`);
    assert.match(text, /\[EMAIL_1\]/u);
    assert.equal(masker.text(`${nested(19)}\\"}","pad":"${pad}"}`).text, '[NOT_CHECKED]');
  });

  it('finds an address in JSON inside JSON, or drops the text', () => {
    const inside = levels => {
      let json = '{"email":"grace\\u0040example.com"}';
      for (let level = 0; level < levels; level += 1) json = JSON.stringify({ json });
      return JSON.stringify({ json, pad: 'x'.repeat(MAX_TEXT_CHARS) });
    };
    for (const levels of [1, 4, 8]) {
      const { text } = createCaseMasker().text(inside(levels));
      assert.match(text, /\[EMAIL_1\]/u);
      assert.ok(!text.includes('grace'));
    }
    assert.equal(createCaseMasker().text(inside(12)).text, '[NOT_CHECKED]');
  });

  it('is quick with a long run of backslashes', () => {
    const start = performance.now();
    createCaseMasker().text(`${'\\'.repeat(MAX_TEXT_CHARS)}x`);
    assert.ok(performance.now() - start < 5000);
  });

  it('replaces a whole private key, also one without its end', () => {
    const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj\n';
    // In two parts: a scanner takes the whole line for a real key.
    const begin = `-----BEGIN ${'PRIVATE'} KEY-----\n`;
    const masker = createCaseMasker();
    const { text } = masker.text(`Key: ${begin}${body}-----END PRIVATE KEY-----\nThanks`);
    assert.equal(text, 'Key: [PRIVATE_KEY_1]\nThanks');
    assert.ok(!masker.text(`Key: ${begin}${body}`).text.includes('MII'));
    // An invisible character in the first line hides nothing.
    const hidden = begin.replace('PRI', 'PRI\u200b');
    for (const end of ['-----END PRIVATE KEY-----', '']) {
      assert.ok(!masker.text(`Key: ${hidden}${body}${end}`).text.includes('MII'));
    }
  });

  it('replaces a key of the installation that looks like an escape', () => {
    const secret = String.raw`Tr0ub4\u0041dor\/x9`;
    const masker = createCaseMasker({ secrets: [secret] });
    for (const source of [`It is ${secret} here`, JSON.stringify({ key: secret })]) {
      const { text } = masker.text(source);
      assert.match(text, /\[SECRET_1\]/u);
      assert.ok(!text.includes('Tr0ub4'));
    }
  });

  it('keeps the tags of a guardrail apart from its own placeholders', () => {
    const tag = "<pii type='email' id='1'/>";
    const { text } = createCaseMasker().text(`${tag} and grace@example.com`);
    assert.equal(text, `${tag} and [EMAIL_1]`);
  });

  it('replaces a short name and account of the person', () => {
    const { text } = createCaseMasker({ person: { name: 'Li', username: 'xy' } }).text(
      'Li (xy) likes lists.'
    );
    assert.equal(text, '[NAME_1] ([NAME_2]) likes lists.');
  });

  it('reads JSON that cannot be parsed without its escapes', () => {
    const start =
      '{"email":"grace\\u0040example.com","note":"one\\nAda","url":"https:\\/\\/a.example.com\\/x",' +
      '"path":"\\\\\\\\srv7\\\\new\\\\pay.xls","inner":"{\\"mail\\":\\"linus\\\\u0040example.com\\"}"';
    const long = `${start},"rest":"${'x '.repeat(MAX_TEXT_CHARS / 2)}"}`;
    for (const source of [start, `The tool said: ${start}`, long]) {
      const { text } = createCaseMasker({ person: ADA }).text(source);
      assert.doesNotMatch(text, /grace|linus|Ada|a\.example|srv7|pay\.xls/u);
    }
  });

  it('leaves a text with backslashes as it is', () => {
    const source = 'Match \\d+ in C:\\temp\\new, see [1].';
    assert.equal(createCaseMasker().text(source).text, source);
    assert.ok(createCaseMasker().text('\\'.repeat(MAX_TEXT_CHARS)).text.length > 0);
  });

  it('counts the length after the masking', () => {
    const source = 'Ada '.repeat(MAX_TEXT_CHARS / 4);
    const { text, cut } = createCaseMasker({ person: ADA }).text(source);
    assert.equal(cut, true);
    assert.ok(text.length <= MAX_TEXT_CHARS);
    assert.match(text, /\[NAME_1\] $/u);
  });

  it('finds more values of a kind than the detectors report at once', () => {
    const mails = Array.from({ length: 2500 }, (_, n) => `p${n}@example.com`).join(' ');
    const { text } = createCaseMasker().text(mails);
    assert.doesNotMatch(text, /example\.com/u);
  });

  it('leaves the small words of a name and similar words alone', () => {
    const { text } = createCaseMasker({ person: ADA }).text('der Adapter von Ada');
    assert.equal(text, 'der Adapter von [NAME_1]');
  });

  it('reads JSON inside a text, and long numbers', () => {
    const masker = createCaseMasker({ secrets: ['pa"ss-word-long-one'] });
    const inner = JSON.stringify({ key: 'pa"ss-word-long-one' });
    assert.deepEqual(masker.value({ inner }), { inner: '{"key":"[SECRET_1]"}' });
    assert.equal(masker.value(4111111111111111), '[CARD_1]');
    assert.equal(masker.value(42), 42);
  });
});

describe('the level', () => {
  it('is without texts by default and refuses anything else than the two', () => {
    assert.equal(caseFileContentOf(undefined), 'none');
    assert.equal(caseFileContentOf('masked'), 'masked');
    assert.throws(() => caseFileContentOf('full'), { code: 'VALIDATION_FAILED' });
    assert.throws(() => caseFileContentOf('masked', ['none']), { code: 'VALIDATION_FAILED' });
  });
});

describe('the metric', () => {
  it('counts files by level and reader only', async () => {
    const { initializeMetrics, METRIC_LABEL_KEYS, recordCaseFile } =
      await import('../telemetry/metrics.js');
    const counted = [];
    const instrument = name => ({
      add: (value, labels) => name === 'ihub.case_files' && counted.push(labels),
      record: () => {}
    });
    initializeMetrics({
      getMeter: () => ({
        createHistogram: instrument,
        createCounter: instrument,
        createUpDownCounter: instrument,
        createObservableGauge: () => ({ addCallback: () => {} })
      })
    });
    recordCaseFile('masked', 'owner');
    recordCaseFile('run-1', 'ada');
    assert.deepEqual(counted, [
      { 'ihub.case_file.content': 'masked', 'ihub.case_file.reader': 'owner' },
      { 'ihub.case_file.content': 'other', 'ihub.case_file.reader': 'other' }
    ]);
    for (const key of Object.keys(counted[0])) assert.ok(METRIC_LABEL_KEYS.includes(key));
  });
});

describe('the routes', () => {
  let baseDir;
  let shutdown;
  let request;

  before(async () => {
    const { default: configCache } = await import('../configCache.js');
    const storage = await import('../storage/bootstrap.js');
    const { getChatEvidenceRepository, contentItem } =
      await import('../services/chat/ChatEvidenceRepository.js');
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-case-file-'));
    await storage.bootstrapStorage({
      storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
    });
    shutdown = storage.shutdownStorageBootstrap;
    configCache.setCacheEntry('config/features.json', { caseFiles: true });
    configCache.setCacheEntry('config/platform.json', {});
    const text = contentItem({ role: 'user', content: 'PRIVATE question' });
    await getChatEvidenceRepository().writeRecord(
      'run',
      'run-case',
      {
        runId: 'run-case',
        calls: [
          {
            step: 1,
            messages: { from: null, append: [{ role: 'user', message: `sha256:${text.sha256}` }] }
          }
        ]
      },
      new Map([[text.sha256, text.text]]),
      { ownerId: ADA.id, maxContentBytes: 1e6 }
    );

    const { default: registerAdmin } = await import('../routes/admin/evidence.js');
    const { default: errorHandler } = await import('../middleware/errorHandler.js');
    const { adminAuth } = await import('../middleware/adminAuth.js');
    let handlers;
    const ignore = () => {};
    registerAdmin({
      get: (routePath, ...rest) => {
        if (routePath.endsWith('/case-file')) handlers = rest;
      },
      post: ignore,
      put: ignore,
      delete: ignore
    });
    assert.ok(handlers.includes(adminAuth));
    request = async (runId, query = {}) => {
      const req = { params: { runId }, query, headers: {}, user: { id: 'root', isAdmin: true } };
      const res = {
        statusCode: 200,
        status: code => ((res.statusCode = code), res),
        json: body => ((res.body = body), res),
        send: body => ((res.body = body), res),
        type: () => res,
        setHeader: () => res,
        end: () => res
      };
      try {
        await handlers.at(-1)(req, res, ignore);
      } catch (error) {
        errorHandler(error, req, res, ignore);
      }
      return { req, res };
    };
  });

  after(async () => {
    await shutdown();
    await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it('give an admin the file without texts, and write it to the audit log', async () => {
    const { req, res } = await request('run-case');
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.run.id, 'run-case');
    assert.equal(res.body.calls[0].messages[0].content.chars, 16);
    assert.doesNotMatch(JSON.stringify(res.body), /PRIVATE/u);
    assert.equal(req._auditLogged, true);
  });

  it('give an admin no file when the audit entry cannot be written', async t => {
    const open = fs.open;
    t.mock.method(fs, 'open', (file, ...rest) =>
      String(file).includes('audit-log') ? Promise.reject(new Error('ENOSPC')) : open(file, ...rest)
    );
    const { res } = await request('run-case');
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.calls, undefined);
  });

  it('refuse an admin the texts', async () => {
    const { res } = await request('run-case', { content: 'masked' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'VALIDATION_FAILED');
  });

  it('say when no record was kept', async () => {
    const { res } = await request('run-none');
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, 'EVIDENCE_NOT_RECORDED');
  });
});
