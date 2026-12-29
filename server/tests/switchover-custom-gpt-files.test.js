// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Custom GPTs that come as loose files, what the record of the web app lacks,
 * and what an API description says about signing in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import { readTomlTexts } from '../../shared/switchover/readers/customGpt/toml.js';
import { convert, linesOf } from './support/switchoverConvert.js';

const api = (more = {}) => ({
  openapi: '3.0.0',
  info: { title: 'Rooms', version: '1' },
  servers: [{ url: 'https://rooms.example.com' }],
  paths: { '/rooms': { get: { operationId: 'listRooms', summary: 'All rooms' } } },
  ...more
});
const oauth = flow => ({
  components: { securitySchemes: { login: { type: 'oauth2', flows: { authorizationCode: flow } } } }
});
const compliance = description => ({
  object: 'list',
  data: [
    {
      object: 'compliance.workspace.gpt',
      id: 'g-1',
      latest_config: {
        object: 'list',
        data: [
          {
            object: 'compliance.workspace.gpt.configuration',
            id: 'gzm_cnf_1',
            name: 'Rooms',
            instructions: 'Book rooms.',
            tools: {
              object: 'list',
              data: [
                {
                  type: 'custom_action',
                  action_domain: 'rooms.example.com',
                  action_openapi_raw: JSON.stringify(description),
                  auth_type: 'oauth'
                }
              ]
            }
          }
        ]
      }
    }
  ]
});
const signIn = async description => {
  const result = await convert({ 'gpts.json': compliance(description) });
  const [line, ...others] = linesOf(result, 'Sign-in of rooms.example.com: its settings');
  assert.equal(others.length, 0);
  assert.equal(line.outcome, 'manual');
  return line.why;
};

test('the addresses for signing in are named when the API description has them', async () => {
  const why = await signIn(
    api(
      oauth({
        authorizationUrl: 'https://login.example.com/authorize?key=not-shown',
        tokenUrl: 'https://login.example.com/token',
        scopes: { 'rooms.read': 'Read', 'rooms.book': 'Book' }
      })
    )
  );
  assert.match(why, /authorization URL https:\/\/login\.example\.com\/authorize;/);
  assert.match(why, /token URL https:\/\/login\.example\.com\/token;/);
  assert.match(why, /scope rooms\.read, rooms\.book/);
  assert.match(why, /Missing in the export: client ID, client secret\./);
  assert.doesNotMatch(why, /does not return|not-shown/);
});

test('an address the API description lacks is named as missing', async () => {
  const why = await signIn(api(oauth({ tokenUrl: 'https://login.example.com/token' })));
  assert.match(why, /Missing in the export: client ID, client secret, authorization URL, scope\./);
  const swagger = await signIn({
    swagger: '2.0',
    paths: {},
    securityDefinitions: {
      login: { type: 'oauth2', authorizationUrl: 'https://old.example.com/a', scopes: {} }
    }
  });
  assert.match(swagger, /authorization URL https:\/\/old\.example\.com\/a/);
  assert.match(await signIn(api()), /does not return the client ID, the addresses/);
});

test('the record of the web app: what it lacks is named', async () => {
  const record = (gizmo, auth) => ({
    gizmo: { id: 'g-1', display: { name: 'Rooms' }, ...gizmo },
    tools: [
      {
        type: 'plugins_prototype',
        metadata: { domain: 'rooms.example.com', raw_spec: JSON.stringify(api()), auth }
      }
    ]
  });
  const bare = await convert({ 'g.json': record({ instructions: null }, { type: 'oauth' }) });
  assert.equal(linesOf(bare, 'Instructions are not in the record').length, 1);
  assert.equal(linesOf(bare, 'client ID and client secret').length, 1);
  const [gaps] = linesOf(bare, 'Not in this record of the web app');
  assert.match(gaps.what, /recommended model, connected apps, older versions/);
  const full = await convert({
    'g.json': record({ instructions: 'Book.', default_model: 'm' }, { type: 'none' })
  });
  assert.equal(linesOf(full, 'Instructions are not in the record').length, 0);
  assert.equal(linesOf(full, 'client ID and client secret').length, 0);
  assert.doesNotMatch(linesOf(full, 'Not in this record')[0].what, /recommended model/);
});

test('loose files become one GPT, and the report says what was assumed', async () => {
  const result = await convert({
    'Travel desk/instructions.txt': 'Answer only from the policy.',
    'Travel desk/rooms.json': api(),
    'Travel desk/policy.md': 'Hotels: 120 EUR.',
    'Travel desk/rates.csv': 'a,b'
  });
  assert.equal(result.assistants.length, 1);
  const [{ app, project, integrations }] = result.assistants;
  assert.equal(app.name.en, 'Travel desk');
  assert.match(app.system.en, /Answer only from the policy/);
  assert.equal(integrations.length, 1);
  assert.ok(project);
  assert.equal(linesOf(result, 'Travel desk/policy.md')[0].outcome, 'moved');
  const [read] = linesOf(result, 'Read as one custom GPT');
  assert.equal(read.outcome, 'manual');
  assert.match(read.why, /instructions: Travel desk\/instructions\.txt/);
  assert.match(read.why, /API description: Travel desk\/rooms\.json/);
  assert.match(read.why, /knowledge: Travel desk\/policy\.md, Travel desk\/rates\.csv/);
  assert.match(linesOf(result, 'Name "Travel desk"')[0].why, /from the folder/);
  assert.match(
    linesOf(result, 'Settings not known')[0].what,
    /description, conversation starters, recommended model, capabilities, privacy policy of the action, picture/
  );
  assert.equal(linesOf(result, 'Sharing').length, 1);
  assert.equal(linesOf(result, 'Sign-in of Rooms').length, 1);
});

test('the name comes from the file when the file has one', async () => {
  const result = await convert({ 'Travel desk instructions.md': 'Be brief.' });
  assert.equal(result.assistants[0].app.name.en, 'Travel desk');
  assert.match(linesOf(result, 'Name "Travel desk"')[0].why, /from the file name/);
  assert.match(linesOf(result, 'Settings not known')[0].what, /actions/);
  const nameless = await convert({ 'instructions.md': 'Be brief.' });
  assert.match(linesOf(nameless, 'is an assumption')[1].why, /neither the file name nor a folder/);
  const stated = await convert({ 'prompt.md': '---\nname: Trips\ncolour: red\n---\nBe brief.' });
  assert.equal(stated.assistants[0].app.name.en, 'Trips');
  assert.equal(linesOf(stated, 'Name "').length, 0);
  assert.equal(linesOf(stated, 'colour')[0].outcome, 'lost');
});

test('a TOML file: its fields, or the whole text with a warning', async () => {
  const fields = await convert({
    'gpt.toml': 'name = "Trips"\ncolour = "red"\ninstructions = """\nBe "brief".\nBe kind.\n"""\n',
    'api.json': api()
  });
  assert.equal(fields.assistants[0].app.name.en, 'Trips');
  assert.match(fields.assistants[0].app.system.en, /^Be "brief"\.\nBe kind\./);
  assert.equal(linesOf(fields, 'colour')[0].outcome, 'lost');
  const whole = await convert({ 'instructions.toml': '[gpt]\ntext = "Be brief."\n' });
  assert.match(whole.assistants[0].app.system.en, /\[gpt\]\ntext = "Be brief\."/);
  assert.equal(linesOf(whole, 'The whole file became the instructions').length, 1);
});

test('plain TOML is read as written, everything else is refused', () => {
  assert.deepEqual(
    {
      ...readTomlTexts(
        '# x\na = \'C:\\n\' # y\n\nb = ["1", "2"]\nc = true\nd = """x\\\n  y\\t\\"""""'
      )
    },
    { a: 'C:\\n', b: ['1', '2'], c: true, d: 'xy\t""' }
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        readTomlTexts('a = 1\n[t]\nb = [\n "x", # y\n \'z\',\n]\n[t.u]\n"c d" = """\nq"""\n')
      )
    ),
    { a: 1, t: { b: ['x', 'z'], u: { 'c d': 'q' } } }
  );
  for (const text of [
    '[[t]]\na = 1',
    '[t]\na = 1\n[t]\nb = 1',
    'a = 1979-05-27',
    'a = 1\n[a]',
    'a = 1\na = 2',
    'a = "x',
    'a: 1',
    'a = "\\q"'
  ]) {
    assert.equal(readTomlTexts(text), null, text);
  }
});

test('files with more than one reading are refused with what to do', async () => {
  const cases = [
    [{ 'a.txt': 'x', 'b.txt': 'y' }, /Each of these may be the instructions: a\.txt, b\.txt/],
    [{ 'A/instructions.txt': 'x', 'B/instructions.txt': 'y' }, /one GPT at a time/],
    [{ 'instructions.txt': 'x', 'a.json': api(), 'b.json': api() }, /There are 2 API/],
    [{ 'instructions.txt': 'x', 'a.json': { a: 1 } }, /Nothing says what this file is: a\.json/],
    [{ 'instructions.txt': 'x', 'a.json': '{"openapi":' }, /what this file is: a\.json/],
    [{ 'instructions.txt': ' ' }, /is empty/],
    [{ 'api.json': api() }, /No text file with instructions/],
    [{ 'readme.md': 'x', 'a.pdf': 'y' }, /Nothing says that readme\.md holds/],
    [{ 'Trips.txt': 'x' }, /Nothing says that Trips\.txt holds/],
    [{ 'a.exe': 'x' }, /Compliance API, as the plugin ZIP/]
  ];
  for (const [contents, message] of cases) {
    await assert.rejects(convert(contents), error => {
      assert.equal(error.code, 'unknownFormat');
      assert.match(error.message, message);
      assert.match(error.message, /one text file called "instructions\.txt"/);
      return true;
    });
  }
});

const FORM = `# Travel desk

## NAME
\`\`\`
Trips
\`\`\`

## DESCRIPTION
\`\`\`
Plans trips
\`\`\`

## INSTRUCTIONS
Copy this:
\`\`\`markdown
You plan trips.
## Rules
Be brief.
\`\`\`

## CONVERSATION STARTERS
- "Plan a trip"
- Find a hotel

## TOOLS TO ENABLE
- [x] Web search
- [ ] Image generation
- Teleporter

## Remarks
Made in May.
`;
const starterTexts = app => app.starterPrompts.map(({ message }) => message.en);

test('a single Markdown file with the headings of a GPT', async () => {
  for (const name of ['anything.md', 'README.md', 'Trips']) {
    const result = await convert({ [name]: FORM });
    const [{ app }] = result.assistants;
    assert.equal(app.name.en, 'Trips');
    assert.equal(app.description.en, 'Plans trips');
    assert.equal(app.system.en, 'You plan trips.\n## Rules\nBe brief.');
    assert.deepEqual(starterTexts(app), ['Plan a trip', 'Find a hotel']);
    assert.equal(app.websearch.enabled, true);
    assert.match(
      linesOf(result, 'Read as one custom GPT')[0].why,
      /headings like the fields of a GPT/
    );
    assert.equal(linesOf(result, 'is an assumption').length, 1);
    assert.equal(linesOf(result, 'Remarks')[0].outcome, 'lost');
    assert.equal(linesOf(result, 'around the block')[0].preview, 'Copy this:');
    assert.equal(linesOf(result, 'Capabilities')[0].preview, 'Teleporter');
    const [unknown] = linesOf(result, 'Settings not known');
    assert.match(
      unknown.what,
      /^Settings not known: recommended model, knowledge files, actions, picture$/
    );
    assert.match(unknown.why, /did not find them/);
    assert.ok(!result.report.some(({ why }) => /do not say|do not hold/.test(why)));
  }
});

test('headings in the text of the instructions stay there', async () => {
  const text = '# Instructions\nBe brief.\n## Tools\nUse none.\n## Name\nSay your name.\n';
  const result = await convert({ 'instructions.md': text });
  assert.equal(result.assistants[0].app.system.en, text);
  const titled = await convert({
    'a.md':
      '# Trips\nmodel: gpt-x\n\n**Description:** Plans\n\n## Instructions\nBe brief.\n### Tools\nNone.\n'
  });
  const [{ app, model }] = titled.assistants;
  assert.equal(app.name.en, 'Trips');
  assert.equal(app.description.en, 'Plans');
  assert.equal(app.system.en, 'Be brief.\n### Tools\nNone.');
  assert.equal(model, 'gpt-x');
  assert.match(linesOf(titled, 'Name "Trips"')[0].why, /from the first heading/);
});

test('fields in TOML tables, JSON and YAML', async () => {
  const toml = await convert({
    'gpt.toml':
      '[author]\nname = "Ann"\n[prompt]\nname = "Trips"\ninstructions = "Be brief."\nconversation_starters = [\n  "Plan",\n  "Book",\n]\n[capabilities]\nweb_search = true\ncanvas = false\n'
  });
  const json = await convert({
    'trips.json': {
      name: 'Trips',
      instructions: 'Be brief.',
      conversation_starters: ['Plan', { title: 'x', prompt: 'Book' }],
      capabilities: ['Web Browsing']
    }
  });
  const yaml = await convert({
    'trips.yaml':
      'title: Trips\nsystem_prompt: Be brief.\nstarters:\n  - Plan\n  - Book\ntools: web search\n'
  });
  for (const result of [toml, json, yaml]) {
    const [{ app }] = result.assistants;
    assert.equal(app.name.en, 'Trips');
    assert.equal(app.system.en, 'Be brief.');
    assert.deepEqual(starterTexts(app), ['Plan', 'Book']);
    assert.equal(app.websearch.enabled, true);
  }
  assert.equal(linesOf(toml, 'author')[0].preview, 'Ann');
});

test('files called like a field, files without an ending, and files about the folder', async () => {
  const result = await convert({
    'Trips/Instructions': 'Be brief.',
    'Trips/Conversation Starters': '1. Plan\n2. Book\n',
    'Trips/description.txt': 'Plans trips',
    'Trips/capabilities.txt': 'Web search\n',
    'Trips/actions': JSON.stringify(api()),
    'Trips/knowledge/Policy': 'Hotels: 120 EUR.',
    'Trips/knowledge/README.md': 'Read this.',
    'Trips/LICENSE': 'MIT',
    'Trips/NOTICE.md': 'x',
    'Trips/README.md': 'About',
    'Trips/.gitignore': 'x',
    'Trips/empty.md': '\n'
  });
  const [{ app, project, integrations }] = result.assistants;
  assert.equal(app.name.en, 'Trips');
  assert.equal(app.description.en, 'Plans trips');
  assert.deepEqual(starterTexts(app), ['Plan', 'Book']);
  assert.equal(integrations.length, 1);
  assert.deepEqual(project.files.map(({ name }) => name).sort(), ['Policy.txt', 'README.md']);
  for (const name of ['LICENSE', 'NOTICE.md', 'README.md', '.gitignore']) {
    assert.match(linesOf(result, `File Trips/${name}`)[0].why, /about the folder/);
  }
  assert.equal(linesOf(result, 'Trips/empty.md')[0].outcome, 'info');
  assert.match(linesOf(result, 'knowledge/Policy')[0].why, /had no ending.*Policy\.txt/);
  const named = await convert({
    'instructions.txt': 'Be brief.',
    name: 'Trips',
    'meta.json': { description: 'Plans' }
  });
  assert.equal(named.assistants[0].app.name.en, 'Trips');
  assert.equal(named.assistants[0].app.description.en, 'Plans');
});

test('a note beside a document is no GPT, a text to a model is one', async () => {
  for (const contents of [
    { 'meeting.txt': 'We met on Monday.', 'a.pdf': '%PDF-1.4' },
    { 'meeting.txt': 'You are invited to the party.', 'a.pdf': '%PDF-1.4' },
    { 'todo.md': '# Todo\n- buy milk', 'b.csv': 'a,b' },
    { note: 'We met.', 'a.pdf': '%PDF-1.4' }
  ]) {
    await assert.rejects(convert(contents), /Nothing says that \S+ holds the instructions/);
  }
  const { assistants } = await convert({
    'Trips.txt': 'You are a travel agent.',
    'a.csv': 'a,b'
  });
  assert.equal(assistants[0].app.name.en, 'Trips');
});

test('several GPTs in one folder are named as the reason', async () => {
  for (const contents of [
    { 'a.md': FORM, 'b.md': FORM, LICENSE: 'MIT' },
    { 'A/instructions.txt': 'x', 'B/instructions.txt': 'y', 'README.md': 'z' }
  ]) {
    await assert.rejects(convert(contents), /seems to hold several GPTs: \S+, \S+\./);
  }
});

test('an API description that is only written differently has moved', async () => {
  const text = `\n${JSON.stringify(api(), null, 4)}\n`;
  const result = await convert({ 'instructions.txt': 'Be brief.', 'api.json': text });
  const [line] = linesOf(result, 'Action Rooms');
  assert.equal(line.outcome, 'moved');
  assert.doesNotMatch(line.why, /not identical/);
});

test('loose files beside an export stay what they were', async () => {
  const { assistants } = await convert({
    'gpts.json': compliance(api()),
    'instructions.txt': 'Be brief.'
  });
  assert.equal(assistants.length, 1);
});
