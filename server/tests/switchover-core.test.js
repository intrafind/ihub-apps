// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { ExportError, openExport, splitFrontMatter } from '../../shared/switchover/exportFiles.js';
import { Ledger, NOT_WRITTEN, fingerprint } from '../../shared/switchover/ledger.js';
import { convertExport } from '../../shared/switchover/index.js';
import { actionName, prepareOpenApi } from '../../shared/switchover/openApi.js';
import { KNOWLEDGE_EXTENSIONS, toIhub } from '../../shared/switchover/toIhub.js';
import { appConfigSchema } from '../validators/appConfigSchema.js';
import { builderDraftSchema } from '../validators/integrationBuilderSchema.js';
import { ACCEPTED_TYPES } from '../services/projects/extractText.js';

const bytesOf = text => new TextEncoder().encode(text);
const open = (uploads, more) => openExport(uploads, { JSZip, yaml, ...more });
const single = (name, content) =>
  open([{ name, bytes: typeof content === 'string' ? bytesOf(content) : content }]);
const files = await single('any.txt', 'x');
const parse = text => files.parseYaml(text);

/** One assistant through the writer, with its values entered as the document `a.json`. */
function convert(assistant, slots = [], options = {}) {
  const ledger = new Ledger();
  ledger.addDocument('a.json', JSON.parse(JSON.stringify(assistant)));
  for (const [path, slot, reference] of slots) {
    ledger.claim('a.json', path, { assistant: 'a', slot, what: slot, reference });
  }
  const result = toIhub({ key: 'a', product: 'custom-gpt', ...assistant }, ledger, {
    language: 'en',
    parse,
    appIds: new Set(),
    integrationIds: new Set(),
    ...options
  });
  const app = appConfigSchema.safeParse(result.app);
  assert.ok(app.success, JSON.stringify(app.error?.issues));
  for (const { signIn: _s, slot: _slot, auth, ...draft } of result.integrations) {
    const checked = builderDraftSchema.safeParse({
      ...draft,
      auth: auth.mode === 'service-account' ? { ...auth, credentialRef: 'x' } : auth
    });
    assert.ok(checked.success, JSON.stringify(checked.error?.issues));
  }
  return { ...result, ledger, row: slot => ledger.rows().find(row => row.slot === slot) };
}

const spec = (paths, more) => ({
  openapi: '3.1.0',
  servers: [{ url: 'https://api.example.com' }],
  paths,
  ...more
});

// ---------------------------------------------------------------------------
// Ledger

test('a value nobody claims, and a claim nobody resolves, are losses', () => {
  const ledger = new Ledger();
  ledger.addDocument('a.json', { known: 'x', surprise: { deep: [1, null] }, zero: 0 });
  ledger.claim('a.json', '/known', { assistant: 'a', slot: 'name', what: 'Name' });
  const rows = ledger.rows();
  assert.equal(rows.find(row => row.path === '/known').why, String(NOT_WRITTEN));
  assert.equal(rows.find(row => row.path === '/surprise/deep/0').outcome, 'lost');
  assert.equal(rows.find(row => row.path === '/surprise/deep/1').outcome, 'info');
  assert.equal(rows.find(row => row.path === '/zero').outcome, 'lost');
  assert.equal(ledger.totals().entered, ledger.totals().accounted);
});

test('"moved" is refused when the text in iHub differs, is blank or was not readable', () => {
  const ledger = new Ledger();
  ledger.addDocument('a.json', { a: 'x ', b: '  ', c: 'caf\uFFFD', d: 'half \uD83D' });
  for (const key of 'abcd') {
    ledger.claim('a.json', `/${key}`, { assistant: 'a', slot: key, what: key });
    const proof = ledger.valueAt('a.json', `/${key}`);
    ledger.resolve('a', key, { outcome: 'moved', proof: key === 'a' ? proof.trim() : proof });
  }
  assert.deepEqual(
    ledger.rows().map(row => row.outcome),
    ['changed', 'info', 'changed', 'changed']
  );
});

test('keys with special names are values like any other', () => {
  const ledger = new Ledger();
  ledger.addDocument(
    'a.json',
    JSON.parse('{"__proto__":{"x":1},"constructor":"y","a/b":{"~":2},"":3}')
  );
  assert.equal(ledger.totals().entered, 4);
  assert.equal(ledger.totals().accounted, 4);
  assert.equal(ledger.valueAt('a.json', '/a~1b/~0'), 2);
  assert.equal(ledger.valueAt('a.json', '/toString'), undefined);
  assert.ok(ledger.settle('a.json', '/__proto__', { what: 'x', outcome: 'lost' }));
  assert.equal(ledger.settle('a.json', '/toString', { what: 'x', outcome: 'lost' }), null);
});

test('values of fields named like a secret stay out of the report', () => {
  const ledger = new Ledger();
  ledger.addDocument('a.json', { api_key: 'sk-1', auth: { clientSecret: 'sk-2', max_tokens: 5 } });
  ledger.settle('a.json', '/auth', { what: 'Sign-in', outcome: 'lost' });
  const text = JSON.stringify(ledger.lines());
  assert.doesNotMatch(text, /sk-\d/);
  assert.match(text, /max_tokens/);
});

test('lines of two files are not merged into one', () => {
  const ledger = new Ledger();
  for (const file of ['a.json', 'b.json']) {
    ledger.addDocument(file, { picture: file });
    ledger.settle(file, '/picture', { what: 'Picture', outcome: 'lost', why: 'x' });
  }
  assert.equal(ledger.lines().length, 2);
});

test('an export of a large organisation is accounted for in seconds', () => {
  const ledger = new Ledger();
  const list = Array.from({ length: 3000 }, (_, id) => ({ id, a: 1, b: 2, c: 3, d: 4 }));
  ledger.addDocument('a.json', list);
  const start = Date.now();
  list.forEach((_, i) => ledger.settle('a.json', `/${i}`, { what: 'x', outcome: 'lost' }));
  list.forEach((_, i) => ledger.settle('a.json', `/${i}/none`, { what: 'x', outcome: 'lost' }));
  assert.ok(Date.now() - start < 2000);
});

test('a secret stays hidden at any depth, in a list and beside its name', () => {
  const ledger = new Ledger();
  ledger.addDocument('a.json', {
    apiKey: { key: 'sk-1', iv: 'sk-2' },
    api_keys: ['sk-3'],
    headers: [{ name: 'Authorization', value: 'sk-4' }]
  });
  ledger.settle('a.json', '/headers', { what: 'Headers', outcome: 'lost' });
  ledger.settle('a.json', '/apiKey', { what: 'Key', outcome: 'lost' });
  assert.doesNotMatch(JSON.stringify(ledger.lines()), /sk-\d/);
  assert.equal(ledger.lines().find(line => line.what === 'Key').parts[0].path, '/apiKey/key');
});

test('merged lines count what they stand for and hold every value', () => {
  const ledger = new Ledger();
  const tags = Array.from({ length: 300 }, (_, n) => `tag ${n}`);
  ledger.addDocument('a.json', { tags, one: 'x', long: 'y'.repeat(500) });
  tags.forEach((_, n) =>
    ledger.settle('a.json', `/tags/${n}`, { what: 'Tags', outcome: 'lost', why: 'z' })
  );
  const [line, ...others] = ledger.lines();
  assert.equal(line.count, 300);
  assert.equal(line.leaves, 300);
  assert.deepEqual(
    line.parts.map(({ value }) => value),
    tags
  );
  assert.ok(line.preview.startsWith('tag 0, tag 1, ') && line.preview.length <= 160);
  assert.deepEqual(others.find(({ what }) => what === 'one').parts, []);
  assert.equal(others.find(({ what }) => what === 'long').parts[0].value.length, 500);
});

test('values below a known record name it, and unclaimed ones belong to its assistant', () => {
  const ledger = new Ledger();
  ledger.addDocument('a.json', [{ id: 'x' }, { title: 'Desk', tools: [{ on: 1 }], note: 'n' }]);
  ledger.record('a.json', '/1', { assistant: 'a', name: 'Desk' });
  ledger.settle('a.json', '/1/note', { what: 'Note', outcome: 'lost' });
  const lines = ledger.lines();
  assert.equal(lines.find(({ what }) => what === 'Note').record, 'Desk');
  const unknown = lines.find(({ path }) => path === '/1/tools/0/on');
  assert.deepEqual(
    [unknown.what, unknown.assistant, unknown.record],
    ['tools › no. 1 › on', 'a', 'Desk']
  );
  const outside = lines.find(({ path }) => path === '/0/id');
  assert.deepEqual([outside.what, outside.assistant, outside.record], ['x › id', null, '']);
});

test('a line about several things says of each value whose it is', () => {
  const ledger = new Ledger();
  for (const [file, name] of [
    ['a.json', 'Right Owner'],
    ['b.json', 'Right Viewer']
  ]) {
    ledger.addDocument(file, { bits: file.length });
    ledger.record(file, '', { assistant: 'a', name, part: true });
    ledger.claim(file, '/bits', {
      assistant: 'a',
      slot: 'rights',
      what: 'Rights',
      reference: true
    });
  }
  ledger.resolve('a', 'rights', { outcome: 'info' });
  const [line, ...others] = ledger.lines();
  assert.deepEqual(others, []);
  assert.equal(line.record, '');
  assert.deepEqual(line.parts, [
    { path: '/bits', value: '6', record: 'Right Owner', file: 'a.json' },
    { path: '/bits', value: '6', record: 'Right Viewer', file: 'b.json' }
  ]);
});

// ---------------------------------------------------------------------------
// Files of an upload

test('JSON that would silently lose a field is not read as JSON', async () => {
  assert.equal((await single('a.json', '{"a":1,"a":2}')).json('a.json'), undefined);
  const fine = '{"a":"\\"b\\": {","c":[{"a" : 1}],"\\\\":"x"}';
  assert.deepEqual((await single('a.json', fine)).json('a.json'), JSON.parse(fine));
});

test('JSON saved as UTF-16 by a Windows tool is read', async () => {
  const utf16 = new Uint8Array(Buffer.from('\uFEFF{"name":"Grüße"}', 'utf16le'));
  assert.deepEqual((await single('a.json', utf16)).json('a.json'), { name: 'Grüße' });
});

test('values nested too deep are left as a file, not walked', async () => {
  const deep = '['.repeat(20000) + ']'.repeat(20000);
  assert.equal((await single('a.json', deep)).json('a.json'), undefined);
});

test('YAML: billion laughs and values that hold themselves are refused, dates stay text', async () => {
  // Of its own: an upload that was too large once stays refused.
  const other = await single('any.txt', 'x');
  const laughs = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
  for (let i = 1; i < 12; i += 1) {
    laughs.push(
      `a${i}: &a${i} [${Array(10)
        .fill(`*a${i - 1}`)
        .join(', ')}]`
    );
  }
  assert.throws(() => other.parseYaml(laughs.join('\n')), { code: 'tooLarge' });
  assert.throws(() => parse('a: &a [*a]'));
  assert.deepEqual(parse('v: 2024-01-02\nb: &b {x: 1}\nc:\n  <<: *b\n  y: 2'), {
    v: '2024-01-02',
    b: { x: 1 },
    c: { x: 1, y: 2 }
  });
  assert.deepEqual(parse('{\n\t"a": 1\n}'), { a: 1 });
});

test('front matter with a colon in a description keeps its fields', () => {
  const text = '---\nname: x\ndescription: Use when: always\n---\n\nBody\n';
  assert.deepEqual(splitFrontMatter(files, text), {
    data: { name: 'x', description: 'Use when: always' },
    body: '\nBody\n'
  });
  const rule = '---\nA text that starts with a rule.\n---\nBody';
  assert.equal(splitFrontMatter(files, rule).body, rule);
});

test('two uploads of one name keep their ending and their name', async () => {
  const opened = await open([
    { name: 'gpts.json', bytes: bytesOf('[1]') },
    { name: 'gpts.json', bytes: bytesOf('[2]') }
  ]);
  assert.deepEqual(opened.paths, ['gpts.json', 'gpts (2).json']);
  assert.equal(opened.nameOf('gpts (2).json'), 'gpts.json');
  assert.deepEqual(opened.json('gpts (2).json'), [2]);
});

test('ZIP files: path tricks, bombs, damage, twins and nesting', async () => {
  const zipOf = async (entries, options) => {
    const zip = new JSZip();
    for (const [name, content] of entries) zip.file(name, content);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', ...options });
  };
  const slip = await single(
    'a.zip',
    await zipOf([
      ['../../etc/passwd', 'x'],
      ['dir\\in\\b.txt', 'y'],
      ['empty.txt', '']
    ])
  );
  assert.ok(slip.paths.every(path => !path.includes('..')));
  assert.ok(slip.has('dir/in/b.txt'));
  assert.equal(slip.bytes('empty.txt').length, 0);

  const bomb = await zipOf([['big.txt', 'a'.repeat(5_000_000)]]);
  const limits = { files: 10, bytes: 1_000_000, depth: 3 };
  await assert.rejects(open([{ name: 'a.zip', bytes: bomb }], { limits }), { code: 'tooLarge' });

  const damaged = await zipOf([['a.txt', 'hello '.repeat(500)]]);
  damaged.fill(0xff, 36, 50);
  await assert.rejects(single('a.zip', damaged), error => error instanceof ExportError);

  const twins = Buffer.from(
    await zipOf(
      [
        ['one.txt', '1'],
        ['two.txt', '2']
      ],
      { compression: 'STORE' }
    )
  );
  for (let at = twins.indexOf('two.txt'); at >= 0; at = twins.indexOf('two.txt', at)) {
    twins.write('one.txt', at);
  }
  await assert.rejects(single('a.zip', new Uint8Array(twins)), /two files with the same name/);
});

// ---------------------------------------------------------------------------
// OpenAPI

const operations = prepared => prepared.actions.map(({ operationId }) => operationId);

test('operations without a name, with a taken or an unusable one, stay apart', () => {
  const { document, actions, changes } = prepareOpenApi(
    spec({
      '/a': { get: { operationId: 'run' }, post: { operationId: 'run' } },
      '/b': { get: { operationId: 'run_2' }, delete: {} },
      '/c': { get: { operationId: 'x'.repeat(300) }, put: { operationId: 7 } },
      '/d': { get: { operationId: 'list-all.items' } }
    }),
    parse
  );
  assert.equal(actions.length, 7);
  assert.equal(new Set(actions.map(({ name }) => name)).size, 7);
  assert.equal(document.paths['/a'].get.operationId, 'run');
  assert.equal(document.paths['/a'].post.operationId, 'run_3');
  assert.equal(document.paths['/b'].get.operationId, 'run_2');
  for (const { path, method, operationId } of actions) {
    assert.equal(document.paths[path][method].operationId, operationId);
  }
  assert.ok(changes.some(change => String(change).includes('list_all_items')));
});

test('operations behind a $ref and behind a YAML reference are found and stay apart', () => {
  const { document, actions, changes } = prepareOpenApi(
    `openapi: 3.1.0
servers: [{url: https://api.example.com}]
paths:
  /a: {$ref: '#/components/pathItems/shared'}
  /b: {get: &op {operationId: same, summary: B}}
  /c: {get: *op}
  /d: {$ref: 'other.yaml#/x'}
components: {pathItems: {shared: {get: {operationId: shared}}}}`,
    parse
  );
  assert.deepEqual(operations({ actions }), ['shared', 'same', 'same_2']);
  assert.equal(document.paths['/b'].get.operationId, 'same');
  assert.ok(changes.some(change => String(change).includes('other.yaml#/x')));
});

test('what the runner does not carry out is said', () => {
  const { changes } = prepareOpenApi(
    spec({
      '/a': {
        trace: {},
        post: {
          operationId: 'send',
          parameters: [{ name: 'sid', in: 'cookie' }],
          requestBody: { content: { 'multipart/form-data': {} } },
          description: 'd'.repeat(4001)
        }
      }
    }),
    parse
  );
  const text = changes.join('\n');
  for (const part of ['TRACE', '"sid"', 'multipart', 'first 4000']) {
    assert.ok(text.includes(part), part);
  }
});

test('the server address is completed or missed out loud', () => {
  const paths = { '/a': { get: { operationId: 'a' } } };
  const swagger = { swagger: '2.0', host: 'api.example.com', basePath: '/v1', paths };
  assert.equal(prepareOpenApi(swagger, parse).baseUrl, 'https://api.example.com/v1');
  const servers = [{ url: 'https://{r}.example.com', variables: { r: { default: 'eu' } } }];
  assert.equal(prepareOpenApi(spec(paths, { servers }), parse).baseUrl, 'https://eu.example.com');
  assert.match(prepareOpenApi({ paths }, parse).changes.join(), /no complete server address/);
  assert.deepEqual(prepareOpenApi(spec(paths), parse).changes, []);
});

test('operations that name another host get an integration of their own', () => {
  const get = (operationId, url) => ({ operationId, ...(url && { servers: [{ url }] }) });
  const openapi = spec(
    {
      '/plain': { get: get('plain') },
      '/same': { get: get('same', 'https://api.example.com/') },
      '/maps': { servers: [{ url: 'https://maps.example.com/v1' }], get: get('maps') },
      '/mail': { get: get('mail', 'https://mail.example.com'), post: get('send', '/v2') }
    },
    {
      servers: ['api', 'maps', 'old'].map(name => ({
        url: `https://${name}.example.com${name === 'maps' ? '/v1' : ''}`
      }))
    }
  );
  const auth = { type: 'bearer' };
  const { integrations, app, row, ledger } = convert(
    { name: 'A', actions: [{ name: 'api.example.com', openapi, auth }] },
    [['/actions/0/openapi', 'action:0']]
  );
  assert.deepEqual(
    integrations.map(({ openapi: made, actions }) => [
      made.baseUrl ?? made.document.servers[0].url,
      actions.map(({ name }) => name)
    ]),
    [
      ['https://api.example.com', ['plain', 'same']],
      ['https://maps.example.com/v1', ['maps']],
      ['https://mail.example.com', ['mail']],
      ['https://api.example.com/v2', ['send']]
    ]
  );
  assert.equal(new Set(integrations.map(({ slot }) => slot)).size, 4);
  for (const { instanceId, actions } of integrations) {
    assert.deepEqual(
      app.integrations[instanceId].actions,
      actions.map(({ name }) => name)
    );
  }
  assert.equal(row('action:0').outcome, 'changed');
  assert.match(row('action:0').why, /Not used: https:\/\/old\.example\.com\./);
  assert.match(row('action:0').why, /4 server addresses/);
  assert.equal(row('action:0:host:1').outcome, 'changed');
  assert.equal(row('action:0:host:1:auth').outcome, 'manual');
  assert.ok(ledger.lines().some(({ slot }) => slot === 'action:0:host:2'));
});

test('several hosts nobody names: all calls go to the first, and the report says so', () => {
  const servers = [{ url: 'https://a.example.com' }, { url: 'https://b.example.com' }];
  const { groups, changes } = prepareOpenApi(
    spec({ '/x': { get: { operationId: 'x' } } }, { servers }),
    parse
  );
  assert.equal(groups.length, 1);
  assert.match(changes.join(), /call the first, https:\/\/a\..*Not used: https:\/\/b\./);
});

test('numbers JavaScript rounds are not "moved"', () => {
  const raw = JSON.stringify(spec({ '/a': { get: { operationId: 'a' } } })).replace(
    '"openapi"',
    '"x-max":9223372036854775807,"openapi"'
  );
  const { row } = convert({ actions: [{ name: 'a', openapi: raw, auth: { type: 'none' } }] }, [
    ['/actions/0/openapi', 'action:0']
  ]);
  assert.equal(row('action:0').outcome, 'changed');
  assert.match(row('action:0').why, /rounded/);
});

test('a description that is no API description never throws', () => {
  for (const raw of [null, '', 'x', '[]', '{', 5, [], { paths: 'x' }, { paths: { '/a': 'get' } }]) {
    assert.notEqual(prepareOpenApi(raw, parse).problem, '');
  }
  assert.equal(actionName('予約'), 'action');
});

// ---------------------------------------------------------------------------
// The writer

test('knowledge files: the same types as the server, and never "moved" when it refuses them', () => {
  assert.deepEqual([...KNOWLEDGE_EXTENSIONS].sort(), [...ACCEPTED_TYPES.extensions].sort());
  const cases = [
    ['a.md', 'text', 'moved'],
    ['a.pdf', '%PDF-1.7', 'moved'],
    ['a.pdf', '<html>', 'lost'],
    ['a.docx', 'no package', 'lost'],
    ['a.parquet', 'PAR1', 'lost'],
    ['README', 'text', 'lost'],
    ['empty.txt', '', 'lost'],
    ['other-encoding.csv', new Uint8Array([0x47, 0x81, 0xfc, 0xdf]), 'lost'],
    ['../../x.txt', 'text', 'changed']
  ];
  for (const [name, content, outcome] of cases) {
    const bytes = typeof content === 'string' ? bytesOf(content) : content;
    const ledger = new Ledger();
    ledger.addFile('f', bytes);
    ledger.claim('f', '', { assistant: 'a', slot: 'file:0', what: name });
    const { project } = toIhub({ key: 'a', name: 'A', files: [{ name, bytes }] }, ledger, {
      language: 'en',
      parse,
      appIds: new Set(),
      integrationIds: new Set()
    });
    assert.equal(ledger.rows()[0].outcome, outcome, name);
    assert.equal(Boolean(project), outcome !== 'lost', name);
    if (project) {
      assert.equal(fingerprint(project.files[0].bytes), fingerprint(bytes));
      assert.doesNotMatch(project.files[0].name, /[/\\]/);
    }
  }
});

test('more files than a project takes are said to need an admin', () => {
  const list = Array.from({ length: 101 }, (_, i) => ({ name: `${i}.txt`, bytes: bytesOf('x') }));
  const { row } = convert({ name: 'A', files: list }, [['/files/100/name', 'file:100', true]]);
  assert.equal(row('file:100').outcome, 'manual');
});

test('a text with a placeholder iHub fills is not called the same', () => {
  const { row, app } = convert(
    { name: 'A', instructions: 'Today is {{date}}. {{OTHER}}', starters: [{ text: 'Hi {{x}}' }] },
    [
      ['/instructions', 'instructions'],
      ['/starters/0/text', 'starter:0']
    ]
  );
  assert.equal(app.system.en, 'Today is {{date}}. {{OTHER}}');
  assert.equal(row('instructions').outcome, 'changed');
  assert.match(row('instructions').why, /\{\{date\}\}/);
  assert.equal(row('starter:0').outcome, 'moved');
});

test('names in any script, very long or missing, give valid apps', () => {
  const appIds = new Set();
  const long = '👩‍🔬 مساعد 要約 '.repeat(80);
  for (const name of [long, '', undefined, 42, { a: 1 }, 'new', 'constructor', 'A', 'a', '..']) {
    convert({ name, description: '', starters: [{ text: long }, { text: 7 }, null] }, [], {
      appIds
    });
  }
  assert.equal(appIds.size, 10);
  const { app, project } = convert({
    name: long,
    starters: [{ text: long }],
    files: [{ name: 'a.txt', bytes: bytesOf('x') }]
  });
  assert.doesNotMatch(app.starterPrompts[0].title.en, /\p{Surrogate}/u);
  assert.ok(project.name.length <= 200);
});

test('sign-in: what iHub can send is set up, the rest is not claimed', () => {
  const openapi = spec({ '/a': { get: { operationId: 'a' } } });
  const authOf = auth => convert({ actions: [{ name: 'x', openapi, auth }] }).integrations[0].auth;
  assert.equal(authOf({ type: 'oauth-client' }).kind, 'credential');
  assert.deepEqual(authOf({ type: 'header', header: 'X-Key' }).header, 'X-Key');
  for (const header of ['', undefined, 'not a header', 'x'.repeat(129)]) {
    assert.deepEqual(authOf({ type: 'header', header }), { mode: 'none' });
  }
  assert.deepEqual(authOf({ type: 'oauth-user' }), { mode: 'none' });
});

test('an app that takes files takes Excel and PowerPoint', () => {
  const { app } = convert({ name: 'A', capabilities: { fileUpload: true } });
  const formats = app.upload.fileUpload.supportedFormats.join();
  assert.match(formats, /spreadsheetml/);
  assert.match(formats, /presentationml/);
});

test('placeholders are written the way iHub does, in what the model gets', () => {
  const placeholders = {
    current_date: '{{date_iso}}',
    USER: '{{user_name}}',
    PLACE: '{{location}}'
  };
  const { app, row, ledger } = convert(
    {
      name: 'A',
      instructions: 'On {{ Current_Date }} for {{USER}}, {{user}} at {{PLACE}}.',
      greeting: 'Hi {{USER}}',
      starters: [{ text: 'News of {{current_date}}' }],
      placeholders
    },
    [
      ['/instructions', 'instructions'],
      ['/greeting', 'greeting'],
      ['/starters/0/text', 'starter:0']
    ]
  );
  assert.equal(app.system.en, 'On {{date_iso}} for {{user_name}}, {{user}} at {{location}}.');
  assert.equal(app.starterPrompts[0].message.en, 'News of {{date_iso}}');
  assert.equal(row('instructions').outcome, 'changed');
  assert.match(row('instructions').why, /\{\{ Current_Date \}\} → \{\{date_iso\}\}/);
  assert.match(row('instructions').why, /only for people whose profile has one/);
  assert.equal(row('starter:0').outcome, 'changed');
  // iHub fills nothing in there, so a converted name would be shown as it is.
  assert.equal(app.greeting.en.subtitle, 'Hi {{USER}}');
  assert.ok(ledger.rows().some(({ what }) => what === 'Placeholders in the greeting: {{USER}}'));
});

test('switched-off uploads and pictures stay off, whatever else the assistant could do', () => {
  const upload = capabilities => convert({ name: 'A', capabilities }).app.upload;
  assert.equal(upload({ fileUpload: false, codeInterpreter: true }), undefined);
  assert.equal(upload({ codeInterpreter: true }).imageUpload.enabled, true);
  assert.equal(upload({ fileUpload: true, imageUpload: false }).imageUpload.enabled, false);
});

test('a PDF of pictures only is not called moved, one with text or fonts is', () => {
  const outcomeOf = content => {
    const { row, project } = convert(
      { name: 'A', files: [{ name: 'a.pdf', bytes: bytesOf(content) }] },
      [['/files/0/name', 'file:0', true]]
    );
    assert.equal(project.files.length, 1);
    return row('file:0').outcome;
  };
  const image = '%PDF-1.7 << /Type /XObject /Subtype /Image /Width 9 >>';
  assert.equal(outcomeOf(image), 'manual');
  assert.equal(outcomeOf(`${image} /Type /ObjStm`), 'manual');
  assert.equal(outcomeOf(`${image} << /Font << /F1 3 0 R >> >>`), 'moved');
  assert.equal(outcomeOf(`${image} /Type /ObjStm << /Length1 900 >>`), 'moved');
  assert.equal(outcomeOf('%PDF-1.7 no pictures'), 'moved');
});

test('no imported text names a variable of the server, and the report says what changed', () => {
  const name = '${DB_PASSWORD}';
  const ledger = new Ledger();
  ledger.addDocument('a.json', { greeting: `Hi ${name}`, field: name, address: 'x' });
  const claim = (path, slot) =>
    ledger.claim('a.json', path, {
      assistant: 'a',
      slot,
      what: slot,
      reference: slot !== 'greeting'
    });
  claim('/greeting', 'greeting');
  claim('/field', 'variable:0');
  claim('/address', 'mcp:0');
  const made = toIhub(
    {
      key: 'a',
      name: `Desk ${name}`,
      description: `About ${name}`,
      instructions: `Use ${name}.`,
      greeting: `Hi ${name}`,
      starters: [{ title: name, text: `Tell ${name}` }],
      variables: [
        { name: 'f', label: name, description: name, defaultValue: name, options: [name] }
      ],
      startsWithForm: true,
      links: [{ url: `https://example.com/${name}`, title: name }],
      files: [{ name: `${name}.txt`, bytes: new Uint8Array([97]) }],
      mcpServers: [{ name: `Tools ${name}`, url: `https://mcp.example.com/${name}/mcp` }]
    },
    ledger,
    { language: 'en', parse: JSON.parse, appIds: new Set(), integrationIds: new Set() }
  );
  // `name` is only what the report and the page call it.
  const { app, project, integrations } = made;
  assert.doesNotMatch(JSON.stringify({ app, project, integrations }), /\$\{/);
  assert.equal(made.app.greeting.en.subtitle, 'Hi $ {DB_PASSWORD}');
  assert.equal(made.integrations[0].mcp.url, 'https://mcp.example.com/$%7BDB_PASSWORD%7D/mcp');
  for (const row of ledger.rows()) {
    assert.notEqual(row.outcome, 'moved');
    assert.match(row.why, /\$\{DB_PASSWORD\} → \$/);
  }
});

test('a text file of an older Windows program is saved as UTF-8 for iHub', () => {
  const windows = Uint8Array.from([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x80]);
  const convert = bytes => {
    const ledger = new Ledger();
    ledger.addFile('a.txt', bytes);
    ledger.claim('a.txt', '', { assistant: 'a', slot: 'file:0', what: 'File' });
    const made = toIhub(
      { key: 'a', name: 'Desk', instructions: 'Be brief.', files: [{ name: 'a.txt', bytes }] },
      ledger,
      { language: 'en', parse: JSON.parse, appIds: new Set(), integrationIds: new Set() }
    );
    return { file: made.project?.files[0], row: ledger.rows()[0] };
  };
  const { file, row } = convert(windows);
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes), 'Grüße €');
  assert.equal(row.outcome, 'changed');
  assert.match(row.why, /Windows-1252/);
  // 0x81 is no character there: another encoding, such as Shift JIS.
  assert.equal(convert(Uint8Array.from([0x81, 0x41, 0xfc])).row.outcome, 'lost');
  assert.equal(convert(Uint8Array.from([0x00, 0x41, 0xfc])).row.outcome, 'lost');
});

test('an export with skills says once that skills have to be switched on', async () => {
  const about = async files => {
    const uploads = Object.entries(files).map(([name, value]) => ({
      name,
      bytes: new TextEncoder().encode(JSON.stringify(value))
    }));
    const { report } = await convertExport(uploads, { JSZip, yaml });
    return report.filter(({ what }) => what === 'Skills have to be switched on');
  };
  const agent = skillIds => ({
    'agent.json': {
      status: 'success',
      agent: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Desk',
        instruction: 'x',
        model: 'm',
        conversationStarters: [],
        canvasEnabled: true,
        actions: [],
        skillIds
      }
    }
  });
  const [line, ...more] = await about(agent(['22222222-2222-4222-8222-222222222222']));
  assert.equal(line.outcome, 'manual');
  assert.match(line.why, /Admin → Features/);
  assert.equal(more.length, 0);
  assert.equal((await about(agent([]))).length, 0);
});
