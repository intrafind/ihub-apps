// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Exports written to harm the server that reads them, or the people who use
 * what comes out of them. Whoever uploads an export did not always write it.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import './support/switchoverTexts.js';
import { assertPrototypesClean } from './support/switchoverFuzz.js';
import { convertExport } from '../../shared/switchover/index.js';
import { openExport } from '../../shared/switchover/exportFiles.js';
import { prepareOpenApi } from '../../shared/switchover/openApi.js';
import { convertPlaceholders } from '../../shared/switchover/placeholders.js';
import * as environment from '../../shared/switchover/environment.js';
import * as secrets from '../../shared/switchover/secrets.js';
import { savedName } from '../../shared/switchover/readers/support.js';
import { formulasIn } from '../../shared/switchover/readers/copilotStudio/formulas.js';
import { parseXml } from '../../shared/switchover/xml.js';
import { resolveEnvVarsInObject } from '../utils/envVars.js';

const { withoutReferences, withoutReferencesIn } = environment;
const { maskText } = secrets;

const encode = content => new TextEncoder().encode(content);
const uploadsOf = contents =>
  Object.entries(contents).map(([name, content]) => ({
    name,
    bytes:
      content instanceof Uint8Array
        ? content
        : encode(typeof content === 'string' ? content : JSON.stringify(content))
  }));
const convert = (contents, options) =>
  convertExport(uploadsOf(contents), { JSZip, yaml, ...options });

/** The export of one custom GPT. */
const gptExport = ({ tools = [], files = [], extra = {}, ...configuration } = {}) => ({
  object: 'list',
  data: [
    {
      object: 'compliance.workspace.gpt',
      id: 'g-1',
      latest_config: [
        { id: 'c-1', name: 'Desk', instructions: 'Be brief.', files, tools, ...configuration }
      ],
      ...extra
    }
  ]
});
const action = openapi => ({
  type: 'custom_action',
  action_domain: 'api.example.com',
  action_openapi_raw: typeof openapi === 'string' ? openapi : JSON.stringify(openapi),
  auth_type: 'none'
});
const spec = (paths, more) => ({
  openapi: '3.1.0',
  servers: [{ url: 'https://api.example.com' }],
  paths,
  ...more
});

/** An agent of Copilot Studio with one connector, whose description is `openapi`. */
const connectorExport = openapi => {
  const part = (name, type, data) => ({
    [`botcomponents/cr_d.${name}/botcomponent.xml`]: `<botcomponent schemaname="cr_d.${name}"><componenttype>${type}</componenttype><name>${name}</name><parentbotid><schemaname>cr_d</schemaname></parentbotid></botcomponent>`,
    [`botcomponents/cr_d.${name}/data`]: data
  });
  return {
    'bots/cr_d/bot.xml': '<bot schemaname="cr_d"><language>1033</language><name>Desk</name></bot>',
    ...part('gpt.default', 15, 'kind: GptComponentMetadata\ninstructions: Be brief.\n'),
    ...part(
      'action.T',
      9,
      'kind: TaskDialog\nmodelDisplayName: T\nmodelDescription: D\ninputs:\n  - kind: ManualTaskInput\n    propertyName: __proto__\n    value: x\naction:\n  connectionReference: cr_d.ref\n  kind: InvokeConnectorTaskAction\n  operationId: Go\n'
    ),
    'customizations.xml':
      '<ImportExportXml><Connectors><Connector><connectorid>c-1</connectorid><displayname>Tickets</displayname><name>new_5Ftickets</name><openapidefinition>/Connector/t.json</openapidefinition></Connector></Connectors><connectionreferences><connectionreference connectionreferencelogicalname="cr_d.ref"><connectorid>/providers/x/apis/shared_new-5ftickets-5fee</connectorid><customconnectorid><connectorid>{C-1}</connectorid></customconnectorid></connectionreference></connectionreferences></ImportExportXml>',
    'Connector/t.json': openapi
  };
};

describe('names every object has', () => {
  test('a path, a method, a parameter and a schema called __proto__ change no other object', async () => {
    const operation = '{"operationId":"Go","responses":{}}';
    for (const paths of [
      `{"__proto__":{"get":${operation}}}`,
      `{"__proto__":{"get":${operation}},"/a":{"post":${operation}}}`,
      `{"/a":{"__proto__":{"x":1},"post":{"operationId":"Go","responses":{},"parameters":[{"name":"__proto__","in":"query","type":"string","__proto__":{"x":1}},{"name":"b","in":"body","schema":{"type":"object","properties":{"a":{"type":"string"}}}}]}}}`,
      `{"/a":{"get":{"$ref":"#/definitions/__proto__","operationId":"Go","responses":{}}}}`
    ]) {
      const { totals } = await convert(
        connectorExport(`{"swagger":"2.0","host":"a.example.com","paths":${paths}}`)
      );
      assertPrototypesClean();
      assert.equal(totals.entered, totals.accounted);
    }
  });

  test('a field called __proto__ in an API description is left out, and the report says so', () => {
    const { document, changes } = prepareOpenApi(
      '{"openapi":"3.1.0","servers":[{"url":"https://a.example.com"}],"paths":{"/a":{"__proto__":{"x":1},"get":{"operationId":"a"}},"/b":{"$ref":"#/components/pathItems/b"}},"components":{"pathItems":{"b":{"__proto__":{"y":1},"get":{"operationId":"b"}}}}}',
      JSON.parse
    );
    assert.ok(!JSON.stringify(document).includes('__proto__'));
    assert.equal(document.paths['/b'].y, undefined);
    assert.ok(changes.some(change => String(change).includes('"__proto__"')));
    const { changes: none } = prepareOpenApi(
      spec({ '/a': { get: { operationId: 'a', description: 'Uses "__proto__": never.' } } }),
      JSON.parse
    );
    assert.deepEqual(none, []);
  });
});

describe('256,000 characters take no longer than usual', () => {
  const LENGTH = 256_000;
  const fill = piece => piece.repeat(Math.ceil(LENGTH / piece.length));
  const xml = text => {
    try {
      parseXml(text);
    } catch {
      // Refused in good time is fine too.
    }
  };
  const isContact = text => secrets.isContact('email', text);
  const CASES = {
    'placeholder of spaces': [`{{${fill(' ')}`, convertPlaceholders],
    'placeholders that never end': [fill('{{ a '), convertPlaceholders],
    'one long word': [fill('a'), maskText],
    'words with dashes': [fill('a-'), maskText],
    'words with dots': [fill('a.'), maskText],
    'starts of a token': [fill('-eyJaaaaaaaa'), maskText],
    'tokens without an end': [fill('eyJaaaaaaaa.'), maskText],
    'starts of an address': [fill('a://'), maskText],
    'header without a value': [`x authorization${fill(' ')}`, maskText],
    'open quotes': [fill('cookie:" '), maskText],
    'Bearer and spaces': [`Bearer${fill(' ')}`, maskText],
    'query of nothing': [fill('?a'), maskText],
    'empty lines': [`${fill('\n')}x`, maskText],
    'YAML keys': [`openapi: 3\n${fill('- name: token\n')}`, maskText],
    'YAML keys in one entry': [`openapi: 3\n${fill('name: token\n')}`, maskText],
    'YAML keys, each deeper': [
      `openapi: 3\n${Array.from({ length: 700 }, (_, at) => `${' '.repeat(at)}name: token`).join('\n')}`,
      maskText
    ],
    'address of a server': [fill('a'), secrets.addressWithoutKey],
    'mail address with dots': [`a@${fill('.a')}@`, isContact],
    'mail address of one letter': [`a@${fill('a')}`, isContact],
    'reference with a default': [fill('${A:-'), withoutReferences],
    'reference with a default in an address': [`x://${fill('${A:-')}`, withoutReferences],
    'reference without an end': ['${' + fill('A'), withoutReferences],
    'references in the report': [fill('${A:-'), environment.referencesWhy],
    'file name with spaces': [`a${fill(' ')}b.txt`, savedName],
    'file name with numbers': [fill(' (1)'), savedName],
    'braces of a formula': [fill('{'), formulasIn],
    'formulas without an end': [fill('{System.'), formulasIn],
    'formulas with open quotes': [fill(`{System.'`), formulasIn],
    'functions without an end': [fill('{Text("'), formulasIn],
    'attributes without an end': [`<a>${fill('<b c')}`, xml],
    'attributes of one element': [`<a ${fill('b="" ')}`, xml],
    'signs of an entity': [`<a>${fill('&')}</a>`, xml],
    'slashes of a server address': [
      `https://a.example.com${fill('/')}x`,
      url => prepareOpenApi(spec({ '/a': { get: {} } }, { servers: [{ url }] }), JSON.parse)
    ],
    'braces of a server address': [
      `https://a.example.com/${fill('{')}`,
      url => prepareOpenApi(spec({ '/a': { get: {} } }, { servers: [{ url }] }), JSON.parse)
    ]
  };
  for (const [name, [text, read]] of Object.entries(CASES)) {
    test(name, () => {
      // The best of three: a busy machine is no slow pattern.
      let best = Infinity;
      for (let n = 0; n < 3 && best >= 200; n += 1) {
        const start = performance.now();
        read(text);
        best = Math.min(best, performance.now() - start);
      }
      assert.ok(best < 200, `${Math.round(best)} ms`);
    });
  }

  test('greetings, prompts and instructions of whole exports', async () => {
    const agent = (field, text) => ({
      'bots/cr_d/bot.xml': '<bot schemaname="cr_d"><name>Desk</name></bot>',
      'bots/cr_d/configuration.json': {
        $kind: 'BotConfiguration',
        agentSettings: {
          instructions: { segments: [{ $kind: 'StaticSegment', value: 'Be brief.' }] },
          [field]: text
        }
      }
    });
    const prompt = content => ({
      'prompts.json': [{ command: 'a', name: 'A', content, is_active: true }],
      'models.json': [{ id: 'm', name: 'M', base_model_id: 'b', params: { system: content } }]
    });
    for (const contents of [
      agent('greetingText', fill('{')),
      agent('greetingText', fill('{ System.Bot.Name ')),
      prompt(fill('{')),
      prompt(fill('{{a ')),
      { 'g.json': gptExport({ instructions: fill('{{ ') }) }
    ]) {
      const start = performance.now();
      await convert(contents);
      const took = performance.now() - start;
      assert.ok(
        took < 2000,
        `${Math.round(took)} ms for ${JSON.stringify(contents).slice(0, 200)}`
      );
    }
  });
});

test('keys are still hidden in every form', () => {
  const token = 'eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl'; // gitleaks:allow
  for (const [text, shown] of [
    [token, '••••'],
    [`a ${token}, b`, 'a ••••, b'],
    [`x.${token}.y`, 'x.••••.y'],
    [`x-${token}`, 'x-••••'],
    [`${token}\n${token}`, '••••\n••••'],
    ['eyJhbGciOiJI.eyJzdWIiOiIx.', '••••'], // gitleaks:allow
    ['https://me:pw@a.example.com/x', 'https://••••@a.example.com/x'],
    ['see svn+ssh://me@a.example.com', 'see svn+ssh://••••@a.example.com'],
    ['https://a.example.com/x?api_key=abc', 'https://a.example.com/x?api_key=••••'],
    ['www.example.com and a.b.c', 'www.example.com and a.b.c'],
    ['eyJhbGciOiJI.short.x', 'eyJhbGciOiJI.short.x']
  ]) {
    assert.equal(maskText(text), shown);
  }
  for (const [address, is] of [
    ['a@example.com', true],
    [' a.b@mail.example.com ', true],
    ['a@b', false],
    ['a@b.', false],
    ['a@.b', false],
    ['a@b@c.d', false],
    ['a b@c.de', false],
    ['mailto:a@b.de', false]
  ]) {
    assert.equal(secrets.isContact('email', address), is, address);
  }
  const document = `openapi: 3.0.0
paths:
  /a:
    get:
      parameters:
        - name: api_key
          schema:
            default: one
        - schema:
            default: two
          name: access_token
        - name: page
          schema:
            default: 3`;
  const masked = maskText(document);
  assert.ok(!/one|two/.test(masked));
  assert.match(masked, /default: 3/);
});

test('formulas of an agent are found as before', () => {
  const inner = text => formulasIn(text).map(formula => formula.inner);
  assert.deepEqual(inner('Hi {System.User.DisplayName}, {{ Topic.Name }}!'), [
    'System.User.DisplayName',
    'Topic.Name'
  ]);
  assert.deepEqual(inner(`{Topic.'a } b'} {Text(Today(), "}")} {no} {Env.`), [
    `Topic.'a } b'`,
    'Text(Today(), "}")'
  ]);
  assert.deepEqual(inner(`It's {Global.X} and it's {Global.Y}`), ['Global.X', 'Global.Y']);
  assert.deepEqual(inner('{Text(x) and}'), []);
});

describe('exports that unfold in memory', () => {
  const values = { all: 3000, withoutChats: 1000, texts: 5000 };
  const limits = { files: 5000, bytes: 500 * 1024 * 1024, depth: 3, values };
  const tooLarge = { code: 'tooLarge', message: /holds more than [\d,]+ values/ };
  const zeros = count => Array(count).fill(0);
  const chat = (id, count) => ({ id, title: 'a', mapping: { a: { message: zeros(count) } } });

  test('the values of all JSON files together have a limit, those of chats a higher one', async () => {
    const gpt = extra => gptExport({ extra: { extra } });
    await convert({ 'g.json': gpt(zeros(800)) }, { limits });
    await assert.rejects(convert({ 'g.json': gpt(zeros(1100)) }, { limits }), tooLarge);
    await assert.rejects(
      convert({ 'g.json': gpt(zeros(600)), 'other.json': zeros(600) }, { limits }),
      tooLarge
    );
    const chats = [chat('1', 1000), chat('2', 1000)];
    await convert({ 'g.json': gpt([]), 'conversations.json': chats }, { limits });
    await assert.rejects(
      convert({ 'g.json': gpt([]), 'conversations.json': [...chats, ...chats] }, { limits }),
      tooLarge
    );
  });

  test('one JSON document per line, YAML files, XML and texts parsed again count too', async () => {
    const agent = { id: 'agent_AAAAAAAAAAAAAAAAAAAAA', name: 'Desk', provider: 'a', model: 'b' };
    const lines = count => `${JSON.stringify({ ...agent, x: zeros(count) })}\n`;
    await convert({ 'agents.json': lines(100) + lines(100) }, { limits });
    await assert.rejects(convert({ 'agents.json': lines(600) + lines(600) }, { limits }), tooLarge);
    const laughs = `a: &a [${zeros(100)}]\nb: [${Array(20).fill('*a')}]\nversion: 1`;
    await assert.rejects(
      convert({ 'agents.json': [agent], 'librechat.yaml': laughs }, { limits }),
      tooLarge
    );
    const connector = connectorExport(JSON.stringify(spec({})));
    await convert(connector, { limits });
    connector['customizations.xml'] = connector['customizations.xml'].replace(
      '<Connectors>',
      `${'<x/>'.repeat(1100)}<Connectors>`
    );
    await assert.rejects(convert(connector, { limits }), tooLarge);
    const large = action(spec({ '/a': { get: { operationId: 'a', tags: zeros(3000) } } }));
    await assert.rejects(
      convert({ 'g.json': gptExport({ tools: [large, large] }) }, { limits }),
      tooLarge
    );
  });

  test('a file read twice counts once', async () => {
    const files = await openExport(
      uploadsOf({ 'a.json': zeros(600), 'b.yaml': `- ${zeros(300).join('\n- ')}` }),
      { JSZip, yaml, limits }
    );
    for (let n = 0; n < 5; n += 1) {
      assert.equal(files.json('a.json').length, 600);
      assert.equal(files.yaml('b.yaml').length, 300);
      assert.equal(files.only(['a.json']).json('a.json').length, 600);
    }
  });

  test('a million values in a small ZIP are refused before they are parsed', async () => {
    const zip = new JSZip();
    zip.file('g.json', JSON.stringify(gptExport()).replace('"Desk"', `[${'0,'.repeat(12e6)}0]`));
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const start = performance.now();
    await assert.rejects(convert({ 'a.zip': bytes }), tooLarge);
    assert.ok(performance.now() - start < 3000);
  });
});

describe('the directory of a ZIP', () => {
  const limits = { files: 20, bytes: 1e6, depth: 3 };
  const tooMany = { code: 'tooLarge', message: /files and folders/ };
  const zipOf = (files, folders = 0) => {
    const zip = new JSZip();
    for (let n = 0; n < files; n += 1) zip.file(`${n}.txt`, 'x', { createFolders: false });
    for (let n = 0; n < folders; n += 1) zip.folder(`f${n}`);
    return zip.generateAsync({ type: 'uint8array' });
  };
  /** JSZip that must not be asked. */
  const NoZip = { loadAsync: () => assert.fail('unpacked') };
  const open = (bytes, unzip = JSZip) =>
    openExport([{ name: 'a.zip', bytes }], { JSZip: unzip, yaml, limits });

  test('files and folders are counted before anything is read', async () => {
    assert.equal((await open(await zipOf(10, 10))).paths.length, 10);
    await assert.rejects(open(await zipOf(21), NoZip), tooMany);
    await assert.rejects(open(await zipOf(1, 20), NoZip), tooMany);
  });

  test('something in front of the archive or a false place hides nothing', async () => {
    const bytes = await zipOf(21);
    const shifted = new Uint8Array(bytes.length + 40);
    shifted.set([0x50, 0x4b, 3, 4]);
    shifted.set(bytes, 40);
    await assert.rejects(open(shifted, NoZip), tooMany);
  });

  test('a ZIP64 directory is found', async () => {
    const make = async count => {
      const bytes = await zipOf(count);
      const end = bytes.length - 22;
      const old = new DataView(bytes.buffer, bytes.byteOffset);
      const [size, offset] = [old.getUint32(end + 12, true), old.getUint32(end + 16, true)];
      const made = new Uint8Array(bytes.length + 56 + 20);
      made.set(bytes.subarray(0, end));
      const view = new DataView(made.buffer);
      view.setUint32(end, 0x06064b50, true);
      view.setUint32(end + 4, 44, true);
      view.setUint32(end + 24, count, true);
      view.setUint32(end + 32, count, true);
      view.setUint32(end + 40, size, true);
      view.setUint32(end + 48, offset, true);
      view.setUint32(end + 56, 0x07064b50, true);
      view.setUint32(end + 64, end, true);
      view.setUint32(end + 72, 1, true);
      made.set(bytes.subarray(end), end + 76);
      view.setUint32(end + 76 + 12, 0xffffffff, true);
      view.setUint32(end + 76 + 16, 0xffffffff, true);
      return made;
    };
    assert.equal((await open(await make(5))).paths.length, 5);
    await assert.rejects(open(await make(21), NoZip), tooMany);
  });

  test('archives in an archive count together', async () => {
    const zip = new JSZip();
    zip.file('a.zip', await zipOf(12));
    zip.file('b.zip', await zipOf(12));
    await assert.rejects(open(await zip.generateAsync({ type: 'uint8array' })), tooMany);
  });
});

describe('settings of the server', () => {
  const NAME = 'SWITCHOVER_TEST_SECRET';
  const REFERENCE = `\${${NAME}}`;

  /** What of a result reaches the configuration of iHub, read as the server reads it. */
  function assertNothingFilledIn(result) {
    process.env[NAME] = 'leaked';
    try {
      const stored = result.assistants.map(({ app, integrations, project }) => ({
        app,
        integrations,
        project: project && { ...project, files: project.files.map(({ name }) => ({ name })) }
      }));
      assert.ok(!JSON.stringify(resolveEnvVarsInObject(stored)).includes('leaked'));
    } finally {
      delete process.env[NAME];
    }
  }

  test('a control character in a file name does not hide a reference', async () => {
    const name = `$\u0007{${NAME}}.txt`;
    const result = await convert({
      'g.json': gptExport({ files: [{ id: 'file-1', name }] }),
      'file-1.txt': 'one'
    });
    const [file] = result.assistants[0].project.files;
    assert.equal(file.name, `$ {${NAME}}.txt`);
    assertNothingFilledIn(result);
  });

  test('texts, addresses and API descriptions hold no reference, and the report says so', async () => {
    const openapi = spec(
      {
        '/a': {
          get: { operationId: 'a', description: `Say ${REFERENCE}`, 'x-note': REFERENCE },
          post: {
            operationId: `b${REFERENCE}`,
            servers: [{ url: `https://${REFERENCE}.example.com` }]
          }
        }
      },
      { info: { title: REFERENCE, constructor: { note: REFERENCE } } }
    );
    const result = await convert({
      'g.json': gptExport({
        name: `Desk ${REFERENCE}`,
        description: REFERENCE,
        instructions: `Say ${REFERENCE}`,
        conversation_starters: [`Say ${REFERENCE}`],
        tools: [action(openapi)]
      })
    });
    assertNothingFilledIn(result);
    const line = result.report.find(({ slot }) => slot === 'action:0');
    assert.equal(line.outcome, 'changed');
    assert.ok(line.why.includes(`${REFERENCE} → $ {${NAME}}`));
  });

  test('a label that opens a reference is not completed by the text after it', async () => {
    const result = await convert({
      'agent.json': {
        status: 'success',
        agent: {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Desk',
          instruction: 'Be brief.',
          model: 'm',
          inputType: 'STRUCTURED',
          actions: [],
          attachments: [],
          inputFields: [{ type: 'TEXT', label: `\${${NAME}:-`, slug: 'a', order: 0 }]
        }
      }
    });
    const [{ app }] = result.assistants;
    assert.match(app.prompt.en, /^\$ \{SWITCHOVER_TEST_SECRET:-: \{\{/);
    assertNothingFilledIn(result);
    assert.ok(result.report.some(({ what }) => what === 'Texts put together from several parts'));
  });

  test('a field called `constructor` hides nothing', () => {
    const value = { constructor: { note: REFERENCE }, list: [{ constructor: 1, note: REFERENCE }] };
    assert.ok(!JSON.stringify(withoutReferencesIn(value)).includes('${'));
    const bytes = new Uint8Array(3);
    assert.equal(withoutReferencesIn({ bytes }).bytes, bytes);
  });

  test('references inside each other, and in an address', () => {
    const pattern = /\$\{[A-Za-z_]\w*(:-[^}]*)?\}/;
    for (const text of [
      '${A:-${B}}',
      '${A:-${B:-${C}',
      'x://${A:-${B}}',
      'x://${A:-${B:-c}',
      '$${A}'
    ]) {
      assert.ok(!pattern.test(withoutReferences(text)), withoutReferences(text));
    }
    assert.equal(withoutReferences('x://a/${A}/b'), 'x://a/$%7BA%7D/b');
    for (const text of ['${1}', '${A', '{A}', '$ {A}', '${A-b}']) {
      assert.equal(withoutReferences(text), text);
    }
  });
});

test('an export cannot switch off the confirmation of a call that changes data', () => {
  const free = { 'x-openai-isConsequential': false };
  const { actions, changes } = prepareOpenApi(
    spec({
      '/a': {
        get: { operationId: 'read', ...free },
        head: { operationId: 'look', 'x-openai-isConsequential': true },
        post: { operationId: 'write', ...free },
        delete: { operationId: 'remove', ...free },
        put: { operationId: 'put' }
      }
    }),
    JSON.parse
  );
  const approvals = Object.fromEntries(actions.map(({ name, approval }) => [name, approval]));
  assert.deepEqual(approvals, {
    read: 'never',
    look: 'always',
    write: 'always',
    remove: 'always',
    put: 'always'
  });
  const said = changes.map(String).filter(change => change.includes('ran without asking'));
  assert.equal(said.length, 1);
  assert.match(said[0], /POST \/a/);
  assert.match(said[0], /DELETE \/a/);
  assert.doesNotMatch(said[0], /PUT|GET/);
});

test('a text with a key in it moves as it is, and a person has to look at it', async () => {
  const key = 'Authorization: Bearer sk-abcdefghij1234567890abcd'; // gitleaks:allow
  const { assistants, report } = await convert({
    'g.json': gptExport({
      instructions: `Call it with ${key}.`,
      conversation_starters: [`Use ${key}`, 'Hello']
    })
  });
  const [{ app }] = assistants;
  assert.equal(app.system.en, `Call it with ${key}.`);
  const lineOf = slot => report.find(line => line.slot === slot);
  for (const slot of ['instructions', 'starter:0']) {
    assert.equal(lineOf(slot).outcome, 'manual', slot);
    assert.match(lineOf(slot).why, /seems to hold a key or a password/);
  }
  assert.equal(lineOf('starter:1').outcome, 'moved');
  assert.equal(lineOf('name').outcome, 'moved');
  assert.ok(!JSON.stringify(report).includes('sk-abcdefghij'));
});
