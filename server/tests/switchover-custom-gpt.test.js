// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The promise of the switch-over tool, attacked: every value of a custom GPT
 * export is in iHub or named in the report. The first part breaks valid
 * exports at random (with a fixed seed), the second holds single cases.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { customGpt } from '../../shared/switchover/readers/customGpt.js';
import {
  assertDamageAccounted,
  assertMoved,
  assertUnknownReported,
  randomFrom,
  rowsWith,
  run as runReader
} from './support/switchoverFuzz.js';

const run = contents => runReader(customGpt, contents);

const byWhat = (rows, what) => rows.filter(row => row.what === what);

// ---------------------------------------------------------------------------
// One valid export in each format

const openapi = Object.freeze({
  openapi: '3.1.0',
  info: { title: 'Rooms', version: '1' },
  servers: [{ url: 'https://api.example.com' }],
  paths: {
    '/rooms': { get: { operationId: 'listRooms', summary: 'All rooms' } },
    '/rooms/{id}': { post: { operationId: 'bookRoom', 'x-openai-isConsequential': true } }
  }
});

const config = (more = {}) => ({
  object: 'compliance.workspace.gpt.configuration',
  id: 'gzm_cnf_1',
  name: 'Travel desk',
  description: 'Answers travel questions.',
  categories: ['productivity'],
  conversation_starters: ['What is the hotel limit?', '🧳 مرحبا'],
  created_at: 1700000000,
  instructions: 'Answer only from the policy.\n\n- Be brief. ',
  version_author: { id: 'user-1', email: 'a@example.com' },
  files: {
    object: 'list',
    has_more: false,
    data: [
      { object: 'compliance.workspace.gpt.file', id: 'file-1', name: 'policy.txt', created_at: 1 },
      { object: 'compliance.workspace.gpt.file', id: 'file-12', name: 'rates.csv', created_at: 1 }
    ]
  },
  tools: {
    object: 'list',
    data: [
      { type: 'browser', created_at: 1 },
      {
        type: 'custom_action',
        action_domain: 'api.example.com',
        action_openapi_raw: yaml.dump(openapi),
        action_privacy_policy_url: 'https://example.com/privacy',
        auth_type: 'none'
      }
    ]
  },
  ...more
});

const gpt = (more = {}, configMore = {}) => ({
  object: 'compliance.workspace.gpt',
  id: 'g-1',
  created_at: 1,
  owner_id: 'user-1',
  owner_email: 'a@example.com',
  builder_name: 'A',
  sharing: { visibility: 'workspace', permissions: { can_read: true }, recipients: [] },
  latest_config: { object: 'list', data: [config(configMore)] },
  ...more
});

const list = (...data) => ({ object: 'list', has_more: false, last_id: 'g-1', data });

const gizmo = (more = {}) => ({
  gizmo: {
    id: 'g-1',
    short_url: 'g-1-travel',
    instructions: 'Answer only from the policy.\n\n- Be brief. ',
    author: { user_id: 'user-1', display_name: 'A' },
    display: {
      name: 'Travel desk',
      description: 'Answers travel questions.',
      welcome_message: 'Hello',
      prompt_starters: ['What is the hotel limit?', '🧳 مرحبا'],
      categories: ['productivity'],
      profile_picture_url: 'https://example.com/a.png'
    },
    default_model: 'gpt-5',
    share_recipient: 'workspace',
    current_user_permission: { can_read: true, can_write: true },
    vanity_metrics: { num_conversations: 5 },
    tags: ['private'],
    version: 3,
    ...more
  },
  tools: [
    { id: 't1', type: 'browser', settings: null, metadata: null },
    {
      id: 't2',
      type: 'plugins_prototype',
      metadata: {
        action_id: 'g-x',
        domain: 'api.example.com',
        raw_spec: null,
        json_schema: structuredClone(openapi),
        auth: { type: 'service_http', authorization_type: 'custom', custom_auth_header: 'X-Key' },
        privacy_policy_url: 'https://example.com/privacy'
      }
    }
  ],
  files: [{ id: 'f1', file_id: 'file-1', name: 'policy.txt', type: 'text/plain', size: 4 }],
  product_features: { attachments: { type: 'retrieval', can_accept_all_mime_types: true } }
});

const manifest = (more = {}) => ({
  name: 'travel-desk',
  version: '1.0.0',
  description: 'Answers travel questions.',
  author: { name: 'A' },
  extensions: {
    'com.openai': {
      interface: {
        displayName: 'Travel desk',
        category: 'Productivity',
        defaultPrompt: ['What is the hotel limit?', '🧳 مرحبا'],
        logo: './assets/logo.png'
      }
    }
  },
  ...more
});

const skill = (name = 'travel', body = '\nAnswer only from the policy.\n') =>
  `---\nname: ${name}\ndescription: Answers travel questions.\n---\n${body}`;

const knowledge = { 'files/file-1_policy.txt': 'one', 'files/file-12_rates.csv': 'a;b' };

const mcpServers = {
  docs: { type: 'http', url: 'https://docs.example.com/mcp', headers: { 'X-Key': 'x' } },
  local: { command: 'npx', args: ['x'] }
};

const FORMATS = {
  compliance: { document: 'gpts.json', value: () => list(gpt()), files: knowledge },
  gizmo: { document: 'gizmo.json', value: () => gizmo(), files: knowledge },
  plugin: {
    document: 'p/plugin.json',
    value: () => manifest(),
    files: { 'p/skills/travel/SKILL.md': skill(), 'p/skills/travel/references/policy.txt': 'one' }
  },
  'MCP servers of a plugin': {
    document: 'p/mcp.json',
    value: () => ({ mcpServers: structuredClone(mcpServers) }),
    files: { 'p/plugin.json': manifest({ extensions: {} }), 'p/skills/travel/SKILL.md': skill() }
  }
};

// ---------------------------------------------------------------------------
// The attack

for (const [format, { document, value, files: beside }] of Object.entries(FORMATS)) {
  if (['compliance', 'gizmo', 'plugin'].includes(format))
    test(`${format}: the valid export moves as a whole`, async () => {
      const result = await run({ [document]: value(), ...beside });
      assertMoved(result);
      assert.equal(result.assistants.length, 1);
      assert.equal(result.assistants[0].project.files.length, format === 'compliance' ? 2 : 1);
      assert.equal(result.assistants[0].app.starterPrompts.length, 2);
      assert.equal(result.assistants[0].integrations.length, format === 'plugin' ? 0 : 1);
    });

  test(`${format}: unknown fields anywhere are reported`, () =>
    assertUnknownReported(customGpt, { document, value, beside }, 250));

  test(`${format}: a damaged export never breaks the account`, () =>
    assertDamageAccounted(customGpt, { document, value, beside }, 500));
}

test('damaged plugin text files never break the account', async () => {
  const pieces = ['---\n', 'name: x\n', 'name: [1\n', 'a: &a [*a]\n', '(text): y\n', '\r\n', 'T\n'];
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = randomFrom(seed);
    const text = Array.from({ length: random(9) }, () => pieces[random(pieces.length)]).join('');
    const result = await run({ 'SKILL.md': text });
    assertMoved(result);
    if (text.includes('T\n')) assert.ok(rowsWith(result, 'T').length > 0, `seed ${seed}`);
  }
});

// ---------------------------------------------------------------------------
// Knowledge files

test('an ID that begins another one does not take its file', async () => {
  const { assistants } = await run({
    'gpts.json': list(gpt()),
    'files/file-12_rates.csv': 'rates',
    'files/file-1_policy.txt': 'policy'
  });
  assert.deepEqual(
    assistants[0].project.files.map(({ bytes }) => new TextDecoder().decode(bytes)),
    ['policy', 'rates']
  );
});

const oneFile = (id, fileId) =>
  gpt({ id }, { id: `gzm_${id}`, files: [{ id: fileId, name: 'policy.txt' }] });

test('two GPTs with a file of the same name each get their own, or none', async () => {
  const gpts = list(oneFile('g-1', 'file-a'), oneFile('g-2', 'file-b'));
  const apart = await run({
    'gpts.json': gpts,
    'g-1/policy.txt': 'first',
    'g-2/policy.txt': 'second'
  });
  assert.deepEqual(
    apart.assistants.map(({ project }) => new TextDecoder().decode(project.files[0].bytes)),
    ['first', 'second']
  );
  const unclear = await run({
    'gpts.json': gpts,
    'x/policy.txt': 'first',
    'y/policy.txt': 'second'
  });
  assert.ok(unclear.assistants.every(({ project }) => project === null));
  assert.match(byWhat(unclear.rows, 'File policy.txt')[0].why, /2 different files/);
  const shared = await run({ 'gpts.json': gpts, 'policy.txt': 'only one' });
  assert.ok(byWhat(shared.rows, 'File policy.txt').every(({ outcome }) => outcome === 'changed'));
});

test('a file without a name, an archive and an expired file are all reported', async () => {
  const inside = new JSZip();
  inside.file('a.txt', 'x');
  const files = [
    { id: 'file-7' },
    { created_at: 5 },
    { id: 'file-8', name: 'data.zip' },
    { id: 'file-9', name: 'old.pdf', download_url: null }
  ];
  const { rows } = await run({
    'gpts.json': list(gpt({}, { files })),
    'file-8_data.zip': await inside.generateAsync({ type: 'uint8array' })
  });
  const fate = what => byWhat(rows, what).find(({ outcome }) => outcome === 'lost');
  assert.ok(fate('File file-7'));
  assert.ok(fate('A file without a name'));
  assert.match(fate('File data.zip').why, /archive/);
  assert.ok(fate('File in the archive data.zip'));
  assert.match(fate('File old.pdf').why, /expired/);
});

// ---------------------------------------------------------------------------
// Several records of one GPT

test('two GPTs with one name stay two apps', async () => {
  const { assistants } = await run({ 'gpts.json': list(gpt(), gpt({ id: 'g-2' })) });
  assert.deepEqual(
    assistants.map(({ app }) => app.id),
    ['travel-desk', 'travel-desk-2']
  );
});

test('the web record adds to the Compliance API, whichever file comes first', async () => {
  for (const order of [
    ['a.json', 'b.json'],
    ['b.json', 'a.json']
  ]) {
    const web = gizmo({ instructions: 'Other text' });
    web.tools[1].metadata.json_schema = { ...openapi, info: { title: 'Changed' } };
    const contents = Object.fromEntries(
      order.map(name => [name, name === 'a.json' ? list(gpt()) : web])
    );
    contents['a.json'].data[0].latest_config.data[0].tools.data[1].auth_type = 'service_http';
    const { assistants, rows } = await run(contents);
    assert.equal(assistants.length, 1);
    assert.match(assistants[0].app.system.en, /policy/);
    assert.equal(assistants[0].integrations.length, 1);
    assert.equal(assistants[0].integrations[0].auth.header, 'X-Key');
    assert.equal(assistants[0].app.greeting.en.subtitle, 'Hello');
    assert.equal(byWhat(rows, 'Second copy (instructions)')[0].outcome, 'lost');
    const second = 'Action api.example.com, second copy of its description';
    assert.equal(byWhat(rows, second)[0].outcome, 'lost');
    assert.ok(!rows.some(({ why }) => why.startsWith('The Compliance API does not return')));
  }
});

test('a list of versions belongs to its GPT and the newest one counts', async () => {
  const old = config({ id: 'gzm_cnf_0', created_at: 1, instructions: 'Old' });
  const together = await run({ 'gpts.json': list(gpt()), 'g-1.json': list(old, config()) });
  assert.equal(together.assistants.length, 1);
  assert.equal(byWhat(together.rows, 'Older version gzm_cnf_0')[0].outcome, 'lost');
  const alone = await run({ 'g-1.json': list(old, config()) });
  assert.equal(alone.assistants.length, 1);
  assert.match(alone.assistants[0].app.system.en, /policy/);
  const changed = await run({
    'gpts.json': list(gpt()),
    'g-1.json': list(config({ instructions: 'Not the same' }))
  });
  assert.ok(rowsWith(changed, 'Not the same').some(({ outcome }) => outcome === 'lost'));
});

test('versions without an ID in two files are two GPTs', async () => {
  const bare = name => list(config({ id: undefined, name }));
  const { assistants } = await run({ 'a.json': bare('A'), 'b.json': bare('B') });
  assert.equal(assistants.length, 2);
});

test('an empty list of versions is a GPT without a configuration', async () => {
  const { assistants, rows } = await run({
    'gpts.json': list(gpt({ latest_config: { object: 'list', data: [] } }))
  });
  assert.equal(assistants.length, 0);
  assert.ok(rows.some(({ why }) => why.includes('no configuration')));
});

test('a custom header without a name is not made up', async () => {
  const web = gizmo();
  web.tools[1].metadata.auth.custom_auth_header = '';
  const { assistants, rows } = await run({ 'a.json': web });
  assert.equal(assistants[0].integrations[0].auth.mode, 'none');
  assert.match(byWhat(rows, 'Sign-in of api.example.com')[0].why, /does not say how/);
});

// ---------------------------------------------------------------------------
// Plugins

test('a plugin with several skills gives each its own files and names what fits none', async () => {
  const { assistants, rows } = await run({
    'plugin.json': manifest(),
    'skills/a/SKILL.md': skill('a'),
    'skills/a/references/a.txt': 'A',
    'skills/a/references/plugin.json': '{"name":"an example"}',
    'skills/b/SKILL.md': skill('b'),
    'skills/b/nested/SKILL.md': skill('c'),
    'skills/b/nested/c.txt': 'C'
  });
  assert.deepEqual(
    assistants.map(({ app, project }) => [app.name.en, project?.files.map(({ name }) => name)]),
    [
      ['a', ['a.txt', 'plugin.json']],
      ['b', undefined],
      ['c', ['c.txt']]
    ]
  );
  assert.equal(byWhat(rows, 'Conversation starters of the plugin')[0].outcome, 'lost');
});

test('of two manifests the portable one counts and what differs is reported', async () => {
  const older = {
    name: 'travel-desk',
    description: 'Another text.',
    interface: { displayName: 'Travel desk', defaultPrompt: ['Only here'] }
  };
  for (const names of [
    ['plugin.json', '.codex-plugin/plugin.json'],
    ['.codex-plugin/plugin.json', 'plugin.json']
  ]) {
    const contents = { 'skills/a/SKILL.md': skill() };
    for (const name of names) contents[name] = name === 'plugin.json' ? manifest() : older;
    const result = await run(contents);
    assert.equal(result.assistants[0].app.starterPrompts.length, 2);
    for (const text of ['Another text.', 'Only here']) {
      assert.ok(rowsWith(result, text).some(({ outcome }) => outcome === 'lost'));
    }
  }
});

test('a description that only the manifest has is moved, not a second copy', async () => {
  const { assistants, rows } = await run({
    'plugin.json': manifest(),
    'skills/a/SKILL.md': '---\nname: a\n---\nBody'
  });
  assert.equal(assistants[0].app.description.en, 'Answers travel questions.');
  assert.equal(byWhat(rows, 'Description')[0].outcome, 'moved');
});

test('MCP servers, connected apps and the look of a skill come out of a plugin', async () => {
  const { assistants, rows } = await run({
    'plugin.json': manifest({
      extensions: { 'com.openai': { apps: './.app.json' } }
    }),
    'mcp.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        docs: {
          type: 'streamable-http',
          url: 'https://docs.example.com/mcp?key=hidden-1',
          headers: { 'X-Team': 'hidden-2' },
          new_setting: 'surprise'
        },
        local: { command: 'npx', args: ['--key=hidden-3'], env: { KEY: 'hidden-4' } }
      }
    },
    '.app.json': { apps: { notion: { id: 'plugin_asdk_app_1' }, drive: { id: 'connector_2' } } },
    'skills/a/SKILL.md': skill('a'),
    'skills/a/agents/openai.yaml': `interface:
  display_name: Travel helper
  default_prompt: Plan a trip
  icon_small: ./assets/a.svg
policy: {allow_implicit_invocation: false}
dependencies:
  tools:
    - {type: mcp, value: docs, transport: streamable_http, url: 'https://docs.example.com/mcp'}
    - {type: mcp, value: maps, url: 'https://maps.example.com/mcp'}
`
  });
  const [{ app, integrations }] = assistants;
  assert.equal(app.name.en, 'Travel helper');
  assert.equal(app.starterPrompts[0].message.en, 'Plan a trip');
  assert.deepEqual(integrations.map(({ mcp }) => mcp.url).sort(), [
    'https://docs.example.com/mcp',
    'https://maps.example.com/mcp'
  ]);
  assert.doesNotMatch(JSON.stringify([rows.map(({ preview }) => preview), assistants]), /hidden-/);
  assert.equal(byWhat(rows, 'Connected app notion')[0].outcome, 'manual');
  assert.equal(byWhat(rows, 'Connected app drive')[0].outcome, 'manual');
  assert.equal(byWhat(rows, 'MCP server local')[0].outcome, 'lost');
  assert.equal(byWhat(rows, 'Picture')[0].outcome, 'lost');
  assert.deepEqual(
    rows.filter(({ unknown }) => unknown).map(({ path }) => path),
    ['/mcpServers/docs/new_setting']
  );
});

test('every skill of a plugin gets its MCP server, and each app says so', async () => {
  const { assistants, rows } = await run({
    '.codex-plugin/plugin.json': { name: 'p', mcpServers: './tools.json' },
    'tools.json': { docs: { url: 'https://docs.example.com/mcp', bearer_token_env_var: 'T' } },
    'skills/a/SKILL.md': skill('a'),
    'skills/b/SKILL.md': skill('b')
  });
  assert.deepEqual(
    assistants.map(({ integrations }) => integrations.length),
    [1, 1]
  );
  assert.equal(new Set(byWhat(rows, 'MCP server docs').map(row => row.assistant)).size, 2);
  assert.ok(!rows.some(({ unknown }) => unknown));
});

test('people can attach files to every app that was a GPT', async () => {
  for (const contents of [
    { 'a.json': list(gpt({}, { tools: [] })) },
    { 'a.json': gizmo() },
    { 'SKILL.md': skill() }
  ]) {
    const { assistants, rows } = await run(contents);
    assert.equal(assistants[0].app.upload.fileUpload.enabled, true);
    assert.equal(byWhat(rows, 'Files people attach in the chat')[0].outcome, 'changed');
  }
});

// ---------------------------------------------------------------------------
// Chats

const message = (role, text, more) => ({ author: { role }, content: { parts: [text] }, ...more });
const chat = (messages, more) => ({
  gizmo_id: 'g-1',
  current_node: String(messages.length - 1),
  mapping: Object.fromEntries(
    messages.map((entry, i) => [String(i), { message: entry, parent: i ? String(i - 1) : null }])
  ),
  ...more
});

test('old chats: the shown branch, no attachments, and every chat counted', async () => {
  const branched = chat([message('user', 'Q'), message('assistant', 'thrown away')]);
  branched.mapping.kept = { message: message('assistant', 'A'), parent: '0' };
  branched.current_node = 'kept';
  const circle = chat([message('user', 'Q')]);
  circle.mapping['0'].parent = '0';
  const { assistants, rows } = await run({
    'gpts.json': list(gpt()),
    'conversations.json': [
      null,
      branched,
      circle,
      chat([
        { author: { role: 'user' }, content: { parts: [{ image: 1 }, 'What is this?'] } },
        message('assistant', 'A cat')
      ]),
      chat([message('user', 'Q')], { mapping: null }),
      chat([message('user', 'Q'), message('assistant', 'A')], { gizmo_id: 'g-gone' }),
      chat([message('user', 'Q')], { gizmo_id: null })
    ]
  });
  assert.deepEqual(
    assistants[0].pastAnswers.map(({ question, answer }) => [question, answer]),
    [['Q', 'A']]
  );
  const notes = rows.map(({ what }) => what);
  for (const what of [
    '1 questions with their old answers',
    '1 chats began with a picture or a file',
    '2 chats have no question with an answer',
    '2 chats without a GPT',
    'GPT g-gone (1 chats)'
  ]) {
    assert.ok(notes.includes(what), what);
  }
});
