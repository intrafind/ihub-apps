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
    [
      {
        'instructions.txt': 'x',
        'a.json': api(),
        'b.json': api({ paths: { '/desks': { get: { operationId: 'listDesks' } } } })
      },
      /There are 2 API descriptions: a\.json, b\.json/
    ],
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
  assert.equal(linesOf(toml, 'Author')[0].preview, 'Ann');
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

const filesOf = result => (result.assistants[0].project?.files ?? []).map(({ name }) => name);

test('code and data are knowledge, what nobody reads is left out with a line', async () => {
  const result = await convert({
    'desk/instructions.txt': 'You plan trips.',
    'desk/openapi.json': api(),
    'desk/docs/fares.py': 'print(1)',
    'desk/docs/fares.csv': 'a,b',
    'desk/rates.json': { a: 1 },
    'desk/notes.toml': 'a = 1',
    'desk/setup.exe': 'MZ',
    'desk/old-api.json': '{"openapi": "3.0.0", "paths":'
  });
  assert.deepEqual(filesOf(result).sort(), ['fares.csv', 'fares.py', 'notes.toml', 'rates.json']);
  const [strange] = linesOf(result, 'File desk/setup.exe');
  assert.equal(strange.outcome, 'lost');
  assert.match(strange.why, /import works without it/);
  const [broken] = linesOf(result, 'File desk/old-api.json');
  assert.equal(broken.outcome, 'lost');
  assert.match(broken.why, /starts like an API description/);
});

test('a configuration file beside the instructions is read', async () => {
  const result = await convert({
    'gpt/instructions.txt': 'You plan trips.',
    'gpt/config.json': {
      name: 'Trips',
      description: 'Plans trips',
      instructions: 'You plan trips.',
      conversation_starters: ['Plan a trip'],
      capabilities: { web_browsing: true, code_interpreter: false },
      visibility: 'team',
      tone: 'calm'
    }
  });
  const [{ app }] = result.assistants;
  assert.equal(app.name.en, 'Trips');
  assert.equal(app.description.en, 'Plans trips');
  assert.equal(app.system.en, 'You plan trips.');
  assert.deepEqual(starterTexts(app), ['Plan a trip']);
  assert.equal(app.websearch.enabled, true);
  assert.deepEqual(filesOf(result), []);
  const [copy] = linesOf(result, 'Instructions, second copy');
  assert.equal(copy.outcome, 'info');
  assert.match(linesOf(result, 'Settings not known')[0].why, /does not know: tone\./);
  assert.equal(linesOf(result, 'Sharing')[0].preview, 'team');
  // A package file has a name too, but nothing of a GPT.
  const other = await convert({
    'instructions.txt': 'You plan trips.',
    'package.json': { name: 'tools', description: 'Scripts', version: '1' }
  });
  assert.deepEqual(filesOf(other), ['package.json']);
});

test('a second, different text of the instructions is a loss', async () => {
  const result = await convert({
    'instructions.txt': 'You plan trips.',
    'config.json': { name: 'Trips', instructions: 'You sell shoes.' }
  });
  const [copy] = linesOf(result, 'Instructions, second copy');
  assert.equal(copy.outcome, 'lost');
  assert.equal(copy.preview, 'You sell shoes.');
});

test('other names of the fields are read, so they are not reported as unknown', async () => {
  const result = await convert({
    'instructions.txt': 'You plan trips.',
    'gpt.yaml': 'summary: Plans trips\nexample_prompts:\n  - Plan a trip\n'
  });
  const [{ app }] = result.assistants;
  assert.equal(app.description.en, 'Plans trips');
  assert.deepEqual(starterTexts(app), ['Plan a trip']);
  assert.doesNotMatch(linesOf(result, 'Settings not known')[0].what, /description|starters/);
});

test('notes on how the GPT was built are named, not used as knowledge', async () => {
  const result = await convert({
    'instructions.txt': 'You plan trips.',
    'docs/gpt-setup.md':
      '# Setup\n## 1. Name\nTrips\n## 2. Description\nPlans\n## 3. Conversation starters\n- Go\n## 4. Recommended model\nx\n',
    'docs/publishing.md': '# Publish\nOpen the GPT editor of ChatGPT and choose Publish.',
    'docs/building-rules.md': '# Rules\nThe building closes at six.',
    'docs/fares.md': '# Name\nFares\n# Description\nAll fares\n'
  });
  assert.deepEqual(filesOf(result).sort(), ['building-rules.md', 'fares.md', 'publishing.md']);
  const [notes] = linesOf(result, 'File docs/gpt-setup.md');
  assert.equal(notes.outcome, 'manual');
  assert.match(notes.why, /headings for: name, description, conversation starters, recommended/);
  assert.match(linesOf(result, 'Settings not known')[0].why, /Look first in docs\/gpt-setup\.md/);
  const [advice] = linesOf(result, 'File docs/publishing.md');
  assert.equal(advice.outcome, 'changed');
  assert.match(advice.why, /not what the GPT should know/);
  assert.equal(linesOf(result, 'File docs/building-rules.md')[0].outcome, 'moved');
});

const scheme = (value, more = {}) => ({
  components: { securitySchemes: { key: value } },
  security: [{ key: [] }],
  ...more
});

test('the kind of sign-in in an API description is reported and set', async () => {
  const cases = [
    [
      scheme({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }),
      { mode: 'service-account', kind: 'bearer' },
      /a Bearer key \(JWT\) in the header Authorization/
    ],
    [
      scheme({ type: 'apiKey', in: 'header', name: 'X-Desk-Key', description: 'API key: <key>' }),
      { mode: 'service-account', kind: 'header', header: 'X-Desk-Key' },
      /a key in the header X-Desk-Key/
    ],
    [
      scheme({ type: 'apiKey', in: 'query', name: 'key' }),
      { mode: 'service-account', kind: 'credential' },
      /as the parameter key/
    ],
    [
      { securityDefinitions: { login: { type: 'basic' } } },
      { mode: 'service-account', kind: 'basic' },
      /user name and a password/
    ],
    [
      {
        components: {
          securitySchemes: {
            a: { type: 'http', scheme: 'basic' },
            b: { type: 'http', scheme: 'bearer' }
          }
        }
      },
      { mode: 'none' },
      /Basic\); a Bearer key .* An admin chooses the sign-in/
    ]
  ];
  for (const [more, auth, why] of cases) {
    const loose = await convert({ 'instructions.txt': 'Be brief.', 'api.json': api(more) });
    assert.deepEqual(loose.assistants[0].integrations[0].auth, auth);
    const [line] = linesOf(loose, 'Sign-in of Rooms');
    assert.match(line.why, why);
    assert.doesNotMatch(line.why, /does not say/);
    // Nothing was removed, so nothing says so.
    assert.ok(!loose.report.some(row => /held a key/.test(row.why)));

    const export_ = compliance(api(more));
    export_.data[0].latest_config.data[0].tools.data[0].auth_type = 'service_http';
    const answers = await convert({ 'gpts.json': export_ });
    assert.deepEqual(answers.assistants[0].integrations[0].auth, auth);
    assert.match(linesOf(answers, 'Sign-in of rooms.example.com')[0].why, why);
  }
});

test('a sign-in in the front matter or in a document about the setup is named', async () => {
  const result = await convert({
    'instructions.md':
      '---\nname: Trips\nauthentication:\n  type: bearer\n  secret: hush-hush\n---\nYou plan trips.',
    'api.json': api(),
    'docs/connect.md':
      '## Authorization URL\nhttps://a.example.com\n## Token URL\nhttps://b.example.com\n'
  });
  assert.equal(result.assistants[0].integrations[0].auth.kind, 'bearer');
  const line = result.report.find(({ what }) => what === 'Sign-in of Rooms');
  assert.match(line.why, /instructions\.md says how the action signed in/);
  assert.match(line.why, /seem to stand in docs\/connect\.md/);
  const [stated] = linesOf(result, 'Sign-in of Rooms, as instructions.md has it');
  assert.match(stated.preview, /bearer/);
  assert.ok(!JSON.stringify(result.report).includes('hush-hush'));
  const nothing = await convert({ 'instructions.txt': 'Be brief.', 'api.json': api() });
  assert.match(linesOf(nothing, 'Sign-in of Rooms')[0].why, /found nothing in the files/);
});

test('a key in an API description is still removed and reported', async () => {
  const result = await convert({
    'instructions.txt': 'Be brief.',
    'api.json': api({
      info: { title: 'Rooms', version: '1', description: 'X-API-Key: a1b2c3d4e5' } // gitleaks:allow
    })
  });
  assert.ok(result.report.some(({ why }) => /The API description held a key/.test(why)));
  assert.ok(!JSON.stringify(result.assistants).includes('a1b2c3d4e5'));
});
