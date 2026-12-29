// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import { describe, it } from 'node:test';
import * as yaml from 'js-yaml';
import JSZip from 'jszip';
import { assertFindableIn } from './support/switchoverFindable.js';
import { ExportError, openExport } from '../../shared/switchover/exportFiles.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import { libreChat } from '../../shared/switchover/readers/libreChat.js';
import { toIhub } from '../../shared/switchover/toIhub.js';
import { damage, randomFrom, rowsWith, run } from './support/switchoverFuzz.js';

const encoder = new TextEncoder();
const file = (name, content) => ({
  name,
  bytes: encoder.encode(typeof content === 'string' ? content : JSON.stringify(content))
});

async function convert(...uploads) {
  const files = await openExport(uploads, { JSZip, yaml });
  assert.equal(libreChat.detect(files), true);
  const ledger = new Ledger();
  const read = libreChat.read(files, ledger);
  const options = {
    language: 'en',
    parse: text => files.parseYaml(text),
    appIds: new Set(),
    integrationIds: new Set()
  };
  const assistants = read.map(assistant => toIhub(assistant, ledger, options));
  assertFindableIn(files, { ledger, read, assistants });
  const totals = ledger.totals();
  assert.equal(totals.entered, totals.accounted);
  return { read, assistants, totals, rows: ledger.rows() };
}
const rowsOf = ({ rows }, text) => rows.filter(({ what }) => what.includes(text));
const outcomes = (result, text) => [...new Set(rowsOf(result, text).map(row => row.outcome))];

const ID = 'agent_AAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'agent_BBBBBBBBBBBBBBBBBBBBB';
const INSTRUCTIONS = '  Answer questions about ladders.\n\nToday is {{Current_Date}}.\n';

/** As iHub gets them: the placeholder has the names iHub fills in. */
const MOVED = INSTRUCTIONS.replace('{{Current_Date}}', '{{date_iso}} ({{day_of_week}})');

const agent = more => ({
  _id: 'a1',
  __v: 0,
  id: ID,
  name: 'Ladder desk',
  description: 'Knows ladders',
  instructions: INSTRUCTIONS,
  provider: 'openAI',
  model: 'gpt-4o',
  model_parameters: {},
  tools: [],
  tool_kwargs: [],
  author: 'u1',
  conversation_starters: ['Which ladder for 3 m?'],
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...more
});

const spec = (operations, host = 'https://stock.example.com') =>
  JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Stock', version: '1' },
    servers: [{ url: host }],
    paths: Object.fromEntries(
      operations.map(name => [
        `/${name}`,
        { get: { operationId: name, responses: { 200: { description: 'ok' } } } }
      ])
    )
  });
const action = (id, operations, metadata = {}) => ({
  _id: `m-${id}`,
  action_id: id,
  agent_id: ID,
  type: 'action_prototype',
  user: 'u1',
  metadata: {
    domain: 'https://stock.example.com',
    raw_spec: spec(operations),
    auth: { type: 'service_http', authorization_type: 'bearer' },
    ...metadata
  }
});
const fileRecord = (id, filename, more) => ({
  _id: `f-${id}`,
  file_id: id,
  filename,
  bytes: 5,
  object: 'file',
  type: 'text/plain',
  user: 'u1',
  ...more
});

const richAgent = more => ({
  _id: 'a1',
  __v: 0,
  id: ID,
  name: 'Desk',
  description: 'Helps',
  instructions: 'Be brief.',
  provider: 'openAI',
  model: 'm',
  model_parameters: { temperature: 0.2 },
  tools: ['find_mcp_wiki', 'web_search', 'op_action_c3RvY2suZX'],
  tool_options: { find_mcp_wiki: { approval_mode: 'ask', defer_loading: true } },
  actions: ['c3RvY2suZX_action_one'],
  author: 'u1',
  conversation_starters: ['Hello'],
  skills_enabled: true,
  skills: ['s1'],
  edges: [{ from: ID, to: [OTHER], edgeType: 'direct', prompt: 'p' }],
  subagents: {
    enabled: true,
    agent_ids: [OTHER],
    graphs: [{ name: 'T', agent_ids: [OTHER], edges: [{ prompt: 'z' }] }]
  },
  mcpServerNames: ['wiki', 'x'],
  isPublic: false,
  versions: [{ name: 'Desk', provider: 'openAI', model: 'k', instructions: 'o' }],
  instructionsPrompt: null,
  ...more
});
/** One of everything the reader knows, for the damage. */
const everything = () => [
  richAgent(),
  richAgent({ _id: 'a2', id: OTHER, name: 'Paint' }),
  {
    resourceType: 'agent',
    resourceId: 'a1',
    principals: [
      { type: 'user', id: 'u1', name: 'Kim', accessRoleId: 'agent_owner' },
      { type: 'group', id: 'g1', name: 'S', accessRoleId: 'agent_viewer' }
    ],
    public: true,
    publicAccessRoleId: 'agent_viewer'
  },
  { _id: 'g1', name: 'S', memberIds: ['u'], source: 'local' },
  {
    _id: 'l1',
    resourceType: 'agent',
    resourceId: 'a2',
    principalType: 'user',
    principalId: 'u7',
    permBits: 3
  },
  {
    _id: 'l2',
    resourceType: 'skill',
    resourceId: 's1',
    principalType: 'group',
    principalId: 'g1',
    permBits: 3
  },
  {
    _id: 's1',
    name: 'sk',
    description: 'd',
    body: 'text',
    allowedTools: ['x'],
    alwaysApply: true,
    frontmatter: { a: 1 },
    author: 'u1',
    authorName: 'K',
    version: 1
  },
  { _id: 's1', name: 'sk', description: 'd', fileCount: 2, author: 'u1' },
  {
    _id: 'f1',
    skillId: 's1',
    relativePath: 'references/a.md',
    file_id: 'ffffffff1',
    filename: 'a.md',
    content: 'c',
    isExecutable: true
  },
  {
    fileId: 'ffffffff1',
    relativePath: 'references/a.md',
    filename: 'a.md',
    mimeType: 't',
    bytes: 1,
    isBinary: false,
    content: 'c'
  },
  { _id: 'r1', skillId: 's1', fromVersion: 1, preImage: { body: 'q' } },
  {
    serverName: 'wiki',
    config: {
      type: 'sse',
      url: 'https://w.example.com/sse',
      oauth: { scope: 'a', client_secret: 'q' },
      headers: { A: 'b' },
      customUserVars: { k: { title: 'K' } },
      tools: 'find, y'
    }
  },
  {
    type: 'sse',
    url: 'https://w.example.com/sse',
    serverName: 'wiki',
    requiresOAuth: true,
    apiKey: { key: 'k', source: 'admin', authorization_type: 'bearer' }
  },
  {
    _id: 'p',
    action_id: 'one',
    agent_id: ID,
    metadata: {
      domain: 'https://s.example.com',
      raw_spec:
        '{"openapi":"3.1.0","servers":[{"url":"https://s.example.com"}],"paths":{"/a":{"get":{"operationId":"op"}}}}',
      auth: { type: 'oauth', scope: 's', client_url: 'https://x.example.com' }
    }
  },
  {
    _id: 'pg',
    name: 'P',
    command: 'c',
    productionId: 'p1',
    productionPrompt: { _id: 'p1', prompt: 't' }
  },
  { _id: 'p1', groupId: 'pg', prompt: 't', type: 'text' },
  { presetId: 'q', title: 'Pre', endpoint: 'openAI', promptPrefix: 'x', spec: 's', tags: ['a'] },
  { file_id: 'ffffffff1', filename: 'a.md', text: 't' }
];

describe('LibreChat reader', () => {
  it('moves the texts of an agent word for word and names each placeholder', async () => {
    const result = await convert(file('agent.json', agent()));
    const [{ app }] = result.assistants;
    assert.equal(app.system.en, MOVED);
    assert.equal(app.name.en, 'Ladder desk');
    assert.equal(app.starterPrompts[0].message.en, 'Which ladder for 3 m?');
    const [line] = rowsOf(result, 'Instructions');
    assert.equal(line.outcome, 'changed');
    assert.match(line.why, /\{\{Current_Date\}\} → \{\{date_iso\}\}/);
    const role = agent({ instructions: 'For {{LIBRECHAT_USER_ROLE}} {{current_user}}' });
    const [placeholder, ...others] = rowsOf(await convert(file('a.json', role)), 'Placeholder');
    assert.equal(placeholder.what, 'Placeholder {{LIBRECHAT_USER_ROLE}}');
    assert.equal(placeholder.outcome, 'manual');
    assert.deepEqual(others, []);
  });

  it('reports a field it does not know, and nothing else as unknown', async () => {
    const result = await convert(
      file('agent.json', agent({ telepathy: { range: 9 }, model_parameters: { mood: 'glad' } }))
    );
    const unknown = result.rows.filter(row => row.unknown).map(row => row.path);
    assert.deepEqual(unknown.sort(), ['/model_parameters/mood', '/telepathy/range']);
  });

  it('makes one app of the list, the full record, the view-only record and the history', async () => {
    const full = agent({ tools: ['calculator'], owner_contact: { name: 'Kim' } });
    const list = agent({ isEditable: true, isPublic: true });
    const viewer = agent({ tools: [] });
    for (const partial of [list, viewer]) {
      delete partial.instructions;
      delete partial.__v;
    }
    const current = { ...full };
    for (const key of ['_id', '__v', 'id', 'owner_contact']) delete current[key];
    const history = [{ ...current, id: ID, instructions: 'Older text' }, current];
    const result = await convert(
      file('list.json', { object: 'list', data: [list], has_more: true }),
      file('viewer.json', viewer),
      file('full.json', full),
      file('versions.json', history)
    );
    assert.equal(result.assistants.length, 1);
    assert.equal(result.assistants[0].app.system.en, MOVED);
    assert.match(String(result.read[0].access), /^everyone on the LibreChat server\./);
    const [shared] = rowsOf(result, 'Sharing').filter(({ why }) => why.startsWith('Who may'));
    assert.equal(shared.outcome, 'manual');
    assert.deepEqual(outcomes(result, 'older version'), ['lost']);
    assert.deepEqual(outcomes(result, 'the current version'), ['info']);
    assert.deepEqual(outcomes(result, 'only editors see'), []);
    assert.deepEqual(outcomes(result, 'More entries'), ['lost']);
    assert.equal(result.totals.unknown, 0);
  });

  it('reports a value that differs between two files about one agent', async () => {
    const result = await convert(
      file('old.json', agent({ updatedAt: '2025-01-01', model: 'gpt-4', instructions: 'Old' })),
      file('new.json', agent())
    );
    assert.equal(result.assistants[0].app.system.en, MOVED);
    assert.deepEqual(outcomes(result, 'Differs in another file (model)'), ['lost']);
    assert.deepEqual(outcomes(result, 'Differs in another file (instructions)'), ['lost']);
  });

  it('says loudly that a view-only agent came without its instructions', async () => {
    const viewer = agent({ tools: ['file_search'] });
    delete viewer.instructions;
    delete viewer.__v;
    const result = await convert(file('viewer.json', viewer));
    const [row] = rowsOf(result, 'only editors see');
    assert.equal(row.outcome, 'lost');
    assert.match(row.why, /Do not use this app yet/);
    assert.deepEqual(outcomes(result, 'Search in files'), ['lost']);
  });

  it('uses the linked prompt, which replaces the typed instructions', async () => {
    const link = {
      source: 'native',
      groupId: 'g1',
      selection: { type: 'production' }
    };
    const group = { _id: 'g1', name: 'Ladders', productionId: 'p2', author: 'u1' };
    const prompts = [
      { _id: 'p1', groupId: 'g1', prompt: 'First try', type: 'text' },
      { _id: 'p2', groupId: 'g1', prompt: 'You are the ladder expert.', type: 'text' }
    ];
    const agents = [agent({ instructionsPrompt: link })];
    const found = await convert(
      file('agents.json', agents),
      file('promptgroups.json', [group]),
      file('prompts.json', prompts)
    );
    assert.equal(found.assistants[0].app.system.en, 'You are the ladder expert.');
    assert.deepEqual(outcomes(found, 'Instructions (from a linked prompt)'), ['moved']);
    assert.deepEqual(outcomes(found, 'Instructions typed in the agent'), ['info']);
    assert.deepEqual(outcomes(found, 'Prompt Ladders, older versions'), ['lost']);

    const missing = await convert(file('agents.json', agents));
    assert.equal(missing.assistants[0].app.system.en, MOVED);
    const [row] = rowsOf(missing, 'Instructions from a linked prompt');
    assert.equal(row.outcome, 'lost');
    assert.match(row.why, /did not use/);
  });

  it('keeps searched and fully read files apart, and reports files without content', async () => {
    const [searched, whole, textOnly, missing, unnamed] = [
      'aaaaaaaa-0000-4000-8000-000000000001',
      'aaaaaaaa-0000-4000-8000-000000000002',
      'aaaaaaaa-0000-4000-8000-000000000003',
      'aaaaaaaa-0000-4000-8000-000000000004',
      'aaaaaaaa-0000-4000-8000-000000000005'
    ];
    const result = await convert(
      file(
        'agent.json',
        agent({
          tools: ['file_search', 'context'],
          tool_resources: {
            file_search: { file_ids: [searched, missing, unnamed] },
            context: { file_ids: [whole, textOnly] }
          }
        })
      ),
      file('files.json', [
        fileRecord(searched, 'rules.json', { bytes: 7 }),
        fileRecord(whole, 'sizes.txt', { bytes: 99 }),
        fileRecord(textOnly, 'plan.pdf', { text: 'Text of the plan' }),
        fileRecord(missing, 'gone.docx'),
        fileRecord('unused-file-id', 'holiday.png')
      ]),
      file(`${searched}_rules.json`, '{"a":1}'),
      file(`${whole}_sizes.txt`, 'sizes')
    );
    const [{ project }] = result.assistants;
    assert.deepEqual(
      project.files.map(({ name }) => name),
      ['rules.json', 'sizes.txt', 'plan.pdf.txt']
    );
    assert.equal(new TextDecoder().decode(project.files[2].bytes), 'Text of the plan');
    assert.deepEqual(outcomes(result, 'File rules.json (searched)'), ['moved']);
    const [sizes] = rowsOf(result, 'File sizes.txt (read in full)');
    assert.equal(sizes.outcome, 'changed');
    assert.match(sizes.why, /recorded 99/);
    assert.deepEqual(outcomes(result, 'File gone.docx'), ['lost']);
    assert.deepEqual(outcomes(result, `File ${unnamed}`), ['lost']);
    assert.deepEqual(outcomes(result, 'File holiday.png'), ['lost']);
    assert.equal(result.totals.unknown, 0);
  });

  it('joins action tools through the action, also when two hosts share the cut-off name', async () => {
    const result = await convert(
      file(
        'agent.json',
        agent({
          actions: ['c3RvY2suZX_action_one', 'c3RvY2suZX_action_two', 'bm9uZS5leG_action_gone'],
          tools: [
            'getStock_action_c3RvY2suZX',
            'getPrice_action_c3RvY2suZX',
            'nothing_action_bm9uZS5leG'
          ]
        })
      ),
      file('actions.json', [
        action('one', ['getStock', 'dropStock'], { api_key: 'aa11:FAKE-SECRET' }),
        action('two', ['getPrice'], {
          domain: 'https://stock.example.org',
          raw_spec: spec(['getPrice'], 'https://stock.example.org'),
          auth: { type: 'oauth', authorization_url: 'https://stock.example.org/auth' }
        })
      ])
    );
    const [{ integrations }] = result.assistants;
    assert.deepEqual(
      integrations.map(({ actions }) => actions.map(({ name }) => name)),
      [['getStock', 'dropStock'], ['getPrice']]
    );
    assert.deepEqual(
      integrations.map(({ signIn }) => signIn.type),
      ['bearer', 'oauth-user']
    );
    assert.deepEqual(outcomes(result, 'Action stock.example.org'), ['moved']);
    assert.deepEqual(outcomes(result, 'Action stock.example.com: dropStock'), ['manual']);
    assert.deepEqual(outcomes(result, 'Tool nothing of'), ['lost']);
    const [key] = rowsOf(result, 'Key of stock.example.com');
    assert.equal(key.outcome, 'manual');
    assert.equal(JSON.stringify(result.rows.map(({ preview }) => preview)).includes('FAKE'), false);
  });

  it('connects MCP servers whose address is known and reports the others', async () => {
    const result = await convert(
      file(
        'agent.json',
        agent({ tools: ['find_mcp_wiki', 'sys__all__sys_mcp_local', 'run_mcp_nowhere'] })
      ),
      file('mcpservers.json', [
        {
          serverName: 'wiki',
          author: 'u1',
          config: {
            type: 'streamable-http',
            url: 'https://wiki.example.com/mcp',
            headers: { Authorization: 'Bearer FAKE-TOKEN' }
          }
        },
        { serverName: 'local', author: 'u1', config: { type: 'stdio', command: 'npx' } }
      ])
    );
    assert.deepEqual(
      result.assistants[0].integrations.map(({ mcp }) => mcp.url),
      ['https://wiki.example.com/mcp']
    );
    assert.deepEqual(outcomes(result, 'MCP server wiki, tool find'), ['manual']);
    assert.deepEqual(outcomes(result, 'MCP server local (all tools)'), ['lost']);
    assert.deepEqual(outcomes(result, 'MCP server nowhere, tool run'), ['lost']);
    assert.equal(JSON.stringify(result.rows.map(({ preview }) => preview)).includes('FAKE'), false);
  });

  it('lists every assistant an agent works with', async () => {
    const result = await convert(
      file('agents.json', [
        agent({
          edges: [{ from: ID, to: [OTHER], edgeType: 'handoff', description: 'Paint' }],
          subagents: { enabled: true, allowSelf: false, agent_ids: ['agent_missing'] }
        }),
        agent({ _id: 'a2', id: OTHER, name: 'Paint desk', subagents: { enabled: false } })
      ])
    );
    assert.deepEqual(result.read[0].helpers, [
      { name: 'Paint desk', key: OTHER },
      { name: 'agent_missing' }
    ]);
    assert.deepEqual(outcomes(result, 'Hands questions over to Paint desk'), ['lost']);
    assert.deepEqual(outcomes(result, 'Uses agent_missing as a helper'), ['lost']);
    assert.equal(result.totals.unknown, 0);
  });

  it('reads a database export with one document per line, and hides people', async () => {
    const lines = [agent(), agent({ id: OTHER, name: 'Paint desk' })]
      .map((entry, index) =>
        JSON.stringify({
          ...entry,
          _id: { $oid: `a${index}` },
          recursion_limit: { $numberInt: '30' },
          updatedAt: { $date: { $numberLong: '1767312000000' } }
        })
      )
      .join('\n');
    const result = await convert(
      file('agents.json', lines),
      file('aclentries.json', [
        {
          _id: { $oid: 'x' },
          resourceType: 'agent',
          resourceId: { $oid: 'a1' },
          principalType: 'group',
          principalId: { $oid: 'g' },
          permBits: 1
        }
      ]),
      file('users.json', [{ email: 'kim@example.com', password: 'FAKE-HASH' }])
    );
    assert.equal(result.assistants.length, 2);
    assert.match(String(result.read[1].access), /^group with the ID g \(may use it\)/);
    assert.equal(result.totals.unknown, 0);
    assert.equal(JSON.stringify(result.rows).includes('FAKE-HASH'), false);
  });

  it('reads presets of the Export button, old and new, and switches that are off', async () => {
    const result = await convert(
      file('new.json', {
        presetId: 'p-new',
        title: 'Short answers',
        endpoint: 'openAI',
        model: 'gpt-4o',
        promptPrefix: 'Be short.\n',
        greeting: 'Hi!',
        temperature: 0,
        presence_penalty: 0,
        thinking: false,
        stop: ['END']
      }),
      file('old.json', {
        presetId: 'p-old',
        title: 'Plain',
        chatGptLabel: 'Plain',
        endpoint: 'OpenRouter',
        endpointType: 'custom',
        model: 'x/y',
        promptPrefix: null
      }),
      file('shortcut.json', {
        presetId: 'p-agent',
        title: 'My agent',
        endpoint: 'agents',
        agent_id: ID
      })
    );
    assert.equal(result.assistants.length, 2);
    const [fresh, plain] = result.assistants;
    assert.equal(fresh.app.system.en, 'Be short.\n');
    assert.equal(fresh.app.greeting.en.subtitle, 'Hi!');
    assert.equal(plain.app.system, undefined);
    assert.deepEqual(outcomes(result, 'Temperature'), ['lost']);
    assert.deepEqual(outcomes(result, 'Presence penalty'), ['info']);
    assert.deepEqual(outcomes(result, 'Thinking'), ['info']);
    assert.deepEqual(outcomes(result, 'Stop words'), ['lost']);
    assert.deepEqual(outcomes(result, 'Preset My agent'), ['lost']);
    assert.equal(result.totals.unknown, 0);
  });

  it('keeps the thinking level, and says that writing calls now ask first', async () => {
    const document = JSON.parse(spec(['getStock']));
    document.paths['/order'] = { post: { operationId: 'order', responses: {} } };
    const result = await convert(
      file(
        'agent.json',
        agent({
          model_parameters: { reasoning_effort: 'low' },
          actions: ['c3RvY2suZX_action_one']
        })
      ),
      file('actions.json', [action('one', [], { raw_spec: JSON.stringify(document) })])
    );
    assert.equal(result.assistants[0].app.thinking.level, 'low');
    assert.deepEqual(outcomes(result, 'Thinking level'), ['changed']);
    const [row] = rowsOf(result, 'Action stock.example.com');
    assert.equal(row.outcome, 'changed');
    assert.match(row.why, /without asking/);
  });

  it('keeps files in the prompt when the agent had no other files', async () => {
    const id = 'aaaaaaaa-0000-4000-8000-000000000009';
    const result = await convert(
      file('agent.json', agent({ tool_resources: { context: { file_ids: [id] } } })),
      file(`${id}_sizes.txt`, 'sizes')
    );
    assert.equal(result.assistants[0].app.projects[0].mode, 'context');
    assert.deepEqual(outcomes(result, 'File sizes.txt'), ['moved']);
  });

  it('reads MCP servers from librechat.yaml and never shows its keys', async () => {
    const result = await convert(
      file('agent.json', agent({ tools: ['find_mcp_wiki', 'get_mcp_old'] })),
      file(
        'librechat.yaml',
        [
          'version: 1.3.0',
          'endpoints:',
          '  custom:',
          '    - name: Gateway',
          '      apiKey: FAKE-1',
          'mcpServers:',
          '  wiki:',
          '    type: streamable-http',
          '    url: https://wiki.example.com/mcp?key=FAKE-2',
          '    headers:',
          '      Authorization: Bearer FAKE-3',
          '  old:',
          '    url: https://old.example.com/sse',
          '  spare:',
          '    type: sse',
          '    url: https://spare.example.com/sse?key=FAKE-4',
          'modelSpecs:',
          '  list:',
          '    - name: helper',
          '      label: Office helper',
          '      preset:',
          '        endpoint: openAI',
          '        promptPrefix: Be kind.',
          'novelty: 7'
        ].join('\n')
      )
    );
    assert.equal(result.assistants.length, 1);
    assert.deepEqual(
      result.assistants[0].integrations.map(({ mcp }) => mcp),
      [
        { transport: 'streamableHttp', url: 'https://wiki.example.com/mcp' },
        { transport: 'sse', url: 'https://old.example.com/sse' }
      ]
    );
    assert.deepEqual(outcomes(result, 'Key in the address of MCP server wiki'), ['manual']);
    assert.deepEqual(outcomes(result, 'MCP server spare'), ['lost']);
    const [specification] = rowsOf(result, 'Model specification Office helper: instructions');
    assert.equal(specification.outcome, 'manual');
    assert.match(specification.why, /a text of its own/);
    assert.deepEqual(
      result.rows.filter(row => row.unknown).map(row => row.path),
      ['/novelty']
    );
    assert.equal(JSON.stringify(result.rows.map(({ preview }) => preview)).includes('FAKE'), false);
  });

  it('takes the first question of a chat for the agent that answered it', async () => {
    const message = (id, parent, text, more) => ({
      messageId: id,
      parentMessageId: parent,
      conversationId: 'c1',
      text,
      isCreatedByUser: false,
      ...more
    });
    const result = await convert(
      file('agents.json', [agent(), agent({ _id: 'a2', id: OTHER, name: 'Paint desk' })]),
      file('messages.json', [
        message('m4', 'm3', 'Later answer', { model: ID }),
        message('m1', '00000000', 'Which ladder?', { isCreatedByUser: true }),
        message('m2', 'm1', 'First try', { model: ID, createdAt: '2026-01-01' }),
        message('m2b', 'm1', '', {
          model: ID,
          createdAt: '2026-01-02',
          content: [{ type: 'text', text: 'The long one.' }]
        }),
        message('m3', 'm2b', 'And then?', { isCreatedByUser: true })
      ]),
      file('chat.json', {
        conversationId: 'c2',
        endpoint: 'agents',
        title: 'Paint',
        options: { endpoint: 'agents', agent_id: OTHER },
        messagesTree: [
          {
            messageId: 'n1',
            text: 'Which paint?',
            isCreatedByUser: true,
            children: [
              { messageId: 'n2', parentMessageId: 'n1', text: 'Red.', isCreatedByUser: false }
            ]
          }
        ]
      }),
      file('foreign.json', {
        conversationId: 'c3',
        endpoint: 'openAI',
        messages: [
          { messageId: 'o1', text: 'Hello', isCreatedByUser: true },
          { messageId: 'o2', parentMessageId: 'o1', text: 'Hi', isCreatedByUser: false }
        ]
      })
    );
    assert.deepEqual(
      result.assistants.map(({ pastAnswers }) => pastAnswers),
      [
        [{ question: 'Which ladder?', answer: 'The long one.' }],
        [{ question: 'Which paint?', answer: 'Red.' }]
      ]
    );
    assert.deepEqual(outcomes(result, '2 questions with their old answers'), ['info']);
    assert.deepEqual(outcomes(result, 'Old chats'), ['lost']);
    assert.equal(JSON.stringify(result.rows).includes('Which paint?'), false);
  });

  it('knows only its own exports and never throws', async () => {
    const detect = async content =>
      libreChat.detect(await openExport([file('a.json', content)], { JSZip, yaml }));
    assert.equal(await detect('not JSON'), false);
    assert.equal(await detect('null'), false);
    assert.equal(await detect([]), false);
    assert.equal(await detect([{ id: 'x', meta: {}, params: { system: 'Hi' } }]), false);
    assert.equal(await detect({ gizmo: { id: 'g-1', display: {} } }), false);
    assert.equal(await detect({ file_id: 'x', filename: 'y' }), false);
  });

  it('says where the text of a skill is, who used it, and names its files', async () => {
    const skill = (id, name, more) => ({
      _id: id,
      name,
      description: `Use for ${name}`,
      author: 'u1',
      authorName: 'Kim Example',
      version: 1,
      source: 'inline',
      fileCount: 1,
      ...more
    });
    const skillFile = more => ({
      _id: 'sf1',
      skillId: 's1',
      relativePath: 'references/sizes.md',
      file_id: 'dddddddd-0000-4000-8000-000000000001',
      filename: 'sizes.md',
      filepath: '/x',
      source: 'local',
      mimeType: 'text/markdown',
      bytes: 5,
      category: 'reference',
      isExecutable: false,
      author: 'u1',
      ...more
    });
    const upload = [
      file('agents.json', [
        agent({ skills_enabled: true, skills_scope: 'selected', skills: ['s1', 's2', 's9'] }),
        agent({ _id: 'a2', id: OTHER, name: 'Paint desk', skills_enabled: true }),
        agent({
          _id: 'a3',
          id: `${OTHER}3`,
          name: 'Off desk',
          skills_enabled: false,
          skills: ['s1']
        })
      ]),
      file('skills.json', {
        skills: [skill('s1', 'ladder-check'), skill('s2', 'paint-check', { alwaysApply: true })],
        has_more: false
      }),
      file(
        'skill.json',
        skill('s1', 'ladder-check', {
          body: 'Check every rung.',
          allowedTools: ['calculator'],
          disableModelInvocation: true
        })
      ),
      file('skill-files.json', {
        files: [
          skillFile(),
          skillFile({
            _id: 'sf2',
            relativePath: 'scripts/a.sh',
            isExecutable: true,
            file_id: 'dddddddd-0000-4000-8000-000000000002'
          })
        ]
      }),
      file('files.json', [fileRecord('dddddddd-0000-4000-8000-000000000001', 'sizes.md')]),
      file('dddddddd-0000-4000-8000-000000000001_sizes.md', 'sizes')
    ];
    const result = await convert(...upload);
    const line = (assistant, what) =>
      result.rows.find(row => row.assistant === assistant && row.what === what);
    assert.equal(line(ID, 'Skill ladder-check').outcome, 'manual');
    assert.match(line(ID, 'Skill ladder-check').why, /Its text is in skill\.json/);
    assert.equal(line(ID, 'Skill paint-check').outcome, 'lost');
    assert.match(line(ID, 'Skill paint-check').why, /not its text/);
    assert.match(line(ID, 'Skill with the ID s9').why, /only by its ID/);
    assert.equal(line(`${OTHER}3`, 'Skill ladder-check').outcome, 'info');
    assert.match(line(OTHER, 'Skills switched on (all)').why, /ladder-check, paint-check/);

    const [text] = rowsOf(result, 'Skill ladder-check: instructions');
    assert.equal(text.outcome, 'manual');
    assert.equal(text.preview, 'Check every rung.');
    assert.match(text.why, /^Used by Ladder desk, Paint desk\./);
    assert.match(rowsOf(result, 'Skill ladder-check: its tools')[0].why, /calculator/);
    assert.deepEqual(outcomes(result, 'Skill ladder-check: only people start it'), ['manual']);
    assert.deepEqual(outcomes(result, 'Skill paint-check: used in every chat'), ['manual']);
    const files = rowsOf(result, 'File references/sizes.md of the skill ladder-check');
    assert.ok(files.some(({ outcome, why }) => outcome === 'manual' && /sizes\.md/.test(why)));
    assert.deepEqual(outcomes(result, 'File scripts/a.sh of the skill ladder-check: may run'), [
      'lost'
    ]);
    assert.equal(
      result.rows.some(({ why }) => /No assistant in this export uses this file/.test(why)),
      false
    );
    assert.equal(result.totals.unknown, 0);
  });

  it('finds the text of a skill in its unpacked folder', async () => {
    const zip = new JSZip();
    zip.file('ladder-check/SKILL.md', '---\nname: ladder-check\ndescription: x\n---\nCheck.');
    zip.file('ladder-check/references/a.md', 'A');
    const result = await convert(
      file('agent.json', agent({ skills_enabled: true, skills: ['s1'] })),
      file('skills.json', {
        skills: [{ _id: 's1', name: 'ladder-check', description: 'x', fileCount: 1 }]
      }),
      { name: 'skills.zip', bytes: await zip.generateAsync({ type: 'uint8array' }) }
    );
    const [used] = rowsOf(result, 'Skill ladder-check').filter(({ assistant }) => assistant === ID);
    assert.match(used.why, /SKILL\.md/);
    assert.equal(rowsOf(result, 'Skill ladder-check: references/a.md')[0].outcome, 'manual');
    assert.equal(result.totals.unknown, 0);
  });

  it('names everyone an assistant was shared with and what they may do', async () => {
    const result = await convert(
      file('agents.json', [
        agent({ isPublic: false }),
        agent({ _id: 'a2', id: OTHER, name: 'Paint' })
      ]),
      file('ladder-permissions.json', {
        resourceType: 'agent',
        resourceId: 'a1',
        principals: [
          { type: 'user', id: 'u1', name: 'Kim Example', accessRoleId: 'agent_owner' },
          { type: 'group', id: 'g1', name: 'Sales', accessRoleId: 'agent_editor' },
          {
            type: 'role',
            id: 'USER',
            name: 'USER',
            accessRoleId: 'agent_viewer',
            viewInsights: true
          }
        ],
        public: true,
        publicAccessRoleId: 'agent_viewer'
      }),
      file('groups.json', [{ _id: 'g1', name: 'Sales', memberIds: ['x', 'y'], source: 'local' }]),
      file('users.json', [{ _id: 'u7', name: 'Lee Example', password: 'FAKE-HASH' }]),
      file('aclentries.json', [
        {
          _id: 'l1',
          resourceType: 'agent',
          resourceId: 'a2',
          principalType: 'user',
          principalId: 'u7',
          permBits: 3
        },
        {
          _id: 'l2',
          resourceType: 'agent',
          resourceId: 'a2',
          principalType: 'group',
          principalId: 'g1',
          permBits: 1
        },
        {
          _id: 'l3',
          resourceType: 'remoteAgent',
          resourceId: 'a2',
          principalType: 'group',
          principalId: 'g1',
          permBits: 1
        },
        {
          _id: 'l4',
          resourceType: 'agent',
          resourceId: 'zz',
          principalType: 'group',
          principalId: 'g1',
          permBits: 1
        }
      ])
    );
    const why = what => rowsOf(result, what)[0].why;
    assert.match(why('Sharing with person Kim Example'), /owner.*change and share/i);
    assert.match(why('Sharing with group Sales'), /may use and change it/);
    assert.match(why('Sharing with role USER'), /may use it, and see how it is used/);
    assert.match(why('Sharing with everyone on the LibreChat server'), /may use it/);
    assert.match(why('Sharing with person Lee Example'), /may use and change it/);
    assert.match(why('Use by other programs: group Sales'), /may use it/);
    assert.match(
      why('Sharing of Assistant with the ID zz with group Sales'),
      /Nothing in this export/
    );
    assert.match(why('Group Sales'), /2 members\. It could use Paint, Ladder desk/);
    for (const { access } of result.read) {
      assert.doesNotMatch(String(access), /does not say/);
    }
    assert.equal(JSON.stringify(result.rows).includes('FAKE-HASH'), false);
    assert.equal(result.totals.unknown, 0);
  });

  it('makes one app of a preset that is there twice, and names what differs', async () => {
    const preset = { presetId: 'p', title: 'Short', endpoint: 'openAI', promptPrefix: 'Be short.' };
    const result = await convert(
      file('a.json', { ...preset, greeting: 'Hi', model: 'gpt-4o' }),
      file('b.json', { ...preset, model: 'gpt-4.1' })
    );
    assert.equal(result.assistants.length, 1);
    const [other] = result.rows.filter(({ preview }) => preview === 'gpt-4.1');
    assert.equal(other.outcome, 'lost');
    assert.equal(result.totals.unknown, 0);
  });

  it('says that access is set per group, also when the export has no sharing', async () => {
    const result = await convert(
      file('agent.json', agent()),
      file('preset.json', { presetId: 'p', title: 'Short', endpoint: 'openAI', promptPrefix: 'Hi' })
    );
    const lines = result.rows.filter(({ what }) => what === 'Sharing');
    assert.equal(lines.length, 2);
    for (const { outcome, why } of lines) {
      assert.equal(outcome, 'manual');
      assert.match(why, /^Who may use it is set per group in iHub\./);
    }
    assert.match(lines[0].why, /the export does not say/);
    assert.match(lines[1].why, /only the person who made it/);
  });

  it('lists each setting of an OAuth sign-in with its value', async () => {
    const auth = {
      type: 'oauth',
      authorization_url: 'https://login.example.com/auth',
      client_url: 'https://login.example.com/token?code=FAKE-1',
      scope: 'stock.read stock.write',
      token_exchange_method: 'basic_auth_header',
      authorization_content_type: 'application/x-www-form-urlencoded'
    };
    const result = await convert(
      file('agent.json', agent({ actions: ['c3RvY2suZX_action_one'] })),
      file('actions.json', [action('one', ['getStock'], { auth, oauth_client_id: 'aa:bb' })]),
      file('actions-api.json', [action('one', ['getStock'], { auth })])
    );
    for (const [key, value] of Object.entries(auth)) {
      if (key === 'type') continue;
      const [row, ...more] = rowsOf(result, `Sign-in of stock.example.com: `).filter(({ what }) =>
        what.includes(`(${key})`)
      );
      assert.equal(more.length, 0, key);
      assert.equal(row.outcome, 'manual');
      assert.ok(row.why.includes(value.split('?')[0]), row.why);
    }
    assert.deepEqual(outcomes(result, 'Key of stock.example.com (oauth_client_id)'), ['manual']);
    assert.equal(JSON.stringify(result.rows).includes('FAKE-1'), false);
  });

  it('shows the texts of a hand-over and of a team one by one', async () => {
    const result = await convert(
      file('agents.json', [
        agent({
          edges: [
            {
              from: ID,
              to: OTHER,
              edgeType: 'direct',
              prompt: 'Check {results} twice',
              promptKey: 'facts',
              excludeResults: false,
              description: 'When paint is asked for'
            },
            { from: ID, to: ID, edgeType: 'handoff' }
          ],
          subagents: {
            enabled: true,
            graphsEnabled: true,
            graphs: [
              {
                type: 't',
                name: 'Review team',
                description: 'Reviews',
                agent_ids: [OTHER],
                edges: [{ from: OTHER, to: OTHER, edgeType: 'direct', prompt: 'Be strict' }],
                entry_agent_id: OTHER,
                result_agent_id: OTHER
              }
            ]
          }
        }),
        agent({ _id: 'a2', id: OTHER, name: 'Paint desk' })
      ])
    );
    const row = part => rowsOf(result, 'on to Paint desk').find(({ what }) => what.includes(part));
    assert.equal(row('(prompt)').preview, 'Check {results} twice');
    assert.equal(row('(prompt)').outcome, 'lost');
    assert.equal(row('(promptKey)').preview, 'facts');
    assert.equal(row('(description)').preview, 'When paint is asked for');
    assert.match(row('(excludeResults)').why, /saw the earlier answers/);
    assert.equal(rowsOf(result, 'Team Review team: prompt')[0].preview, 'Be strict');
    assert.match(rowsOf(result, 'Team Review team').at(-1).why, /Paint desk/);
    assert.deepEqual(outcomes(result, 'Passes work on to itself'), ['lost']);
    assert.equal(result.totals.unknown, 0);
  });

  it('reads one MCP server in two shapes, and names the tools the assistant had', async () => {
    const answer = {
      type: 'streamable-http',
      url: 'https://wiki.example.com/mcp',
      title: 'Wiki',
      requiresOAuth: false,
      capabilities: '{"tools":{}}',
      tools: 'find, read, drop',
      toolFunctions: { find_mcp_wiki: { type: 'function', function: { name: 'find_mcp_wiki' } } },
      initDuration: 12,
      source: 'user',
      dbId: 'm1',
      serverInstructions: 'Ask before you read.'
    };
    const result = await convert(
      file('agents.json', [
        agent({ tools: ['find_mcp_wiki', 'read_mcp_wiki'], mcpServerNames: ['wiki', 'ghost'] }),
        agent({ _id: 'a2', id: OTHER, name: 'Paint desk', tools: ['find_mcp_hidden'] })
      ]),
      file('servers.json', {
        wiki: answer,
        hidden: { type: 'sse', title: 'Hidden', source: 'yaml', initDuration: 3 }
      }),
      file('mcpservers.json', [
        {
          _id: 'm1',
          serverName: 'wiki',
          normalizedServerName: 'wiki',
          author: 'u1',
          config: {
            ...answer,
            headers: { 'X-Team': 'FAKE-2' },
            apiKey: {
              source: 'admin',
              authorization_type: 'custom',
              custom_header: 'X-Key',
              key: 'FAKE-3'
            }
          }
        }
      ])
    );
    assert.equal(result.totals.unknown, 0);
    assert.equal(result.assistants[0].integrations.length, 1);
    const [choice] = rowsOf(result, 'Tools of MCP server wiki');
    assert.equal(choice.outcome, 'manual');
    assert.match(choice.why, /Ladder desk could use only find, read\./);
    assert.match(rowsOf(result, 'HTTP headers (headers)')[0].why, /X-Team/);
    assert.match(rowsOf(result, '(custom_header)')[0].why, /X-Key/);
    assert.equal(rowsOf(result, 'MCP server wiki: key')[0].preview, '••••');
    const [instructions, ...again] = rowsOf(result, 'Instructions of MCP server wiki');
    assert.equal(instructions.outcome, 'manual');
    assert.equal(again.length, 0);
    assert.match(rowsOf(result, 'MCP server hidden, tool find')[0].why, /without its address/);
    assert.deepEqual(outcomes(result, 'MCP server ghost'), ['lost']);
    assert.equal(JSON.stringify(result.rows).includes('FAKE'), false);
  });

  it('gives a server two assistants use one set of lines that names both', async () => {
    const result = await convert(
      file('agents.json', [
        agent({ tools: ['find_mcp_wiki'] }),
        agent({ _id: 'a2', id: OTHER, name: 'Paint desk', tools: ['find_mcp_wiki'] })
      ]),
      file(
        'librechat.yaml',
        'mcpServers:\n  wiki:\n    url: https://wiki.example.com/sse\n    serverInstructions: Be kind.\n'
      )
    );
    const rows = rowsOf(result, 'Instructions of MCP server wiki');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].assistant, null);
    assert.match(rows[0].why, /It concerns Ladder desk, Paint desk\./);
  });

  it('gives an unknown field the name of its assistant, and never shows a key in it', async () => {
    const result = await convert(
      file('agents.json', [
        agent({ telepathy: { apiKey: { value: 'FAKE-4' }, range: 9 } }),
        agent({ _id: 'a2', id: OTHER, name: 'Paint desk', actions: ['c3RvY2suZX_action_one'] })
      ]),
      file('actions.json', [{ ...action('one', ['getStock']), agent_id: OTHER, mood: 'glad' }])
    );
    const unknown = result.rows.filter(row => row.unknown);
    assert.deepEqual(
      unknown.map(({ assistant, what, outcome }) => [assistant, what, outcome]).sort(),
      [
        [ID, 'telepathy › apiKey › value', 'lost'],
        [ID, 'telepathy › range', 'lost'],
        [OTHER, 'mood', 'lost']
      ]
    );
    assert.equal(JSON.stringify(result.rows).includes('FAKE-4'), false);
  });

  it('warns about a PDF whose pages are pictures, and prefers the text LibreChat read', async () => {
    const [scan, read, plain] = [1, 2, 3].map(n => `eeeeeeee-0000-4000-8000-00000000000${n}`);
    const picture = '%PDF-1.4\n1 0 obj <</Type/XObject /Subtype /Image /Width 1>> endobj\n%%EOF';
    const result = await convert(
      file('agent.json', agent({ tool_resources: { context: { file_ids: [scan, read, plain] } } })),
      file('files.json', [fileRecord(read, 'read.pdf', { text: 'Text from the scan' })]),
      file(`${scan}_scan.pdf`, picture),
      file(`${read}_read.pdf`, picture),
      file(`${plain}_plain.pdf`, '%PDF-1.4\n<</Font <</F1 2 0 R>>>> /Subtype /Image\n%%EOF')
    );
    const [first] = rowsOf(result, 'File scan.pdf');
    assert.equal(first.outcome, 'manual');
    assert.match(first.why, /only pictures of pages/);
    const [second] = rowsOf(result, 'File read.pdf');
    assert.match(second.why, /The app got the text LibreChat had read/);
    assert.deepEqual(
      result.assistants[0].project.files.map(({ name }) => name),
      ['scan.pdf', 'read.pdf.txt', 'plain.pdf']
    );
    assert.deepEqual(outcomes(result, 'File plain.pdf'), ['moved']);
  });

  it('names the provider in a line of its own', async () => {
    const result = await convert(
      file('p.json', {
        presetId: 'p',
        title: 'T',
        endpoint: 'Gateway',
        endpointType: 'custom',
        model: null
      })
    );
    const [provider] = rowsOf(result, 'Provider of the model: Gateway');
    assert.equal(provider.outcome, 'manual');
    assert.doesNotMatch(provider.why, /It ran on/);
    assert.match(rowsOf(result, 'Kind of provider: custom')[0].why, /OpenAI-compatible/);
    assert.equal(result.totals.unknown, 0);
  });

  it('counts a version and a prompt once, wherever they stand', async () => {
    const old = {
      name: 'Ladder desk',
      provider: 'openAI',
      model: 'gpt-4',
      tools: [],
      instructions: 'Old'
    };
    const older = { ...old, instructions: 'Older' };
    const group = {
      _id: 'g1',
      name: 'Ladders',
      command: 'ladders',
      oneliner: 'About ladders',
      productionId: 'p1',
      productionPrompt: { _id: 'p1', prompt: 'You know ladders.', type: 'text' },
      author: 'u1'
    };
    const prompt = { _id: 'p1', groupId: 'g1', prompt: 'You know ladders.', type: 'text' };
    const free = {
      ...group,
      _id: 'g2',
      name: 'Free',
      command: 'free',
      productionId: 'p2',
      productionPrompt: { _id: 'p2', prompt: 'Free text' }
    };
    const result = await convert(
      file(
        'agent.json',
        agent({
          versions: [older, old],
          instructionsPrompt: { source: 'native', groupId: 'g1', selection: { type: 'production' } }
        })
      ),
      file(`${ID}-versions.json`, [older, old]),
      file('groups-of-prompts.json', { promptGroups: [group, free] }),
      file('promptgroups.json', [group, free]),
      file('prompts.json', [prompt, { ...prompt, _id: 'p2', groupId: 'g2', prompt: 'Free text' }])
    );
    const lost = rowsOf(result, 'Version history').filter(({ outcome }) => outcome === 'lost');
    assert.equal(new Set(lost.map(({ file: path }) => path)).size, 1);
    assert.match(lost[0].what, /2 older versions/);
    assert.match(lost[0].why, /instructions/);
    assert.equal(result.rows.filter(({ what }) => what === 'Prompt Free').length, 1);
    const details = rowsOf(result, 'Prompt Ladders: name').filter(
      ({ outcome }) => outcome === 'manual'
    );
    assert.equal(new Set(details.map(({ file: path }) => path)).size, 1);
    assert.match(details[0].why, /command = ladders/);
    assert.equal(result.totals.unknown, 0);
  });

  it('gives every line a reason, and names every field a line stands for', async () => {
    const result = await convert(
      file('agents.json', [
        agent({
          code_environment_id: 'env-7',
          code_workspace_id: 'ws-8',
          tool_options: { find: { approval_mode: 'ask', allowed_callers: ['code_execution'] } },
          marketplace: { listingId: 'x', disabled: true },
          subagents: { enabled: true, allowSelf: true }
        })
      ]),
      file('preset.json', {
        presetId: 'p',
        title: 'Spec',
        endpoint: 'openAI',
        promptPrefix: 'Hi',
        spec: 'helper',
        tags: ['a'],
        additional_instructions: 'Be fast'
      }),
      file(
        'librechat.yaml',
        'interface:\n  agents: true\nregistration:\n  socialLogins: [x]\nmodelSpecs:\n  enforce: true\n  list:\n    - name: helper\n      label: Helper\n      group: Office\n      preset:\n        endpoint: openAI\n        temperature: 0.4\n        promptPrefix: Be kind.\n'
      )
    );
    const silent = result.rows.filter(
      ({ outcome, why }) => ['info', 'lost'].includes(outcome) && !why
    );
    assert.deepEqual(silent, []);
    const [code] = rowsOf(result, 'Code environment');
    assert.match(code.why, /code_environment_id = env-7; code_workspace_id = ws-8/);
    assert.deepEqual(outcomes(result, 'Approval of find: ask'), ['manual']);
    assert.match(rowsOf(result, 'How find may run (allowed_callers)')[0].why, /code_execution/);
    assert.deepEqual(outcomes(result, 'Blocked in the marketplace'), ['lost']);
    assert.deepEqual(outcomes(result, 'Helpers (allowSelf)'), ['lost']);
    // The specification is in this upload, so the report must not say it is missing.
    assert.match(rowsOf(result, 'Model specification helper')[0].why, /See the lines/);
    const [text] = rowsOf(result, 'Model specification Helper: instructions');
    assert.equal(text.preview, 'Be kind.');
    assert.match(
      result.rows.find(({ what }) => what === 'Model specification Helper').why,
      /group = Office; preset › endpoint = openAI; preset › temperature = 0\.4/
    );
    assert.deepEqual(outcomes(result, 'Setting "interface"'), ['manual']);
    assert.deepEqual(outcomes(result, 'Setting "registration"'), ['manual']);
    assert.equal(result.totals.unknown, 0);
  });

  it('does not say that nobody uses a thing when an assistant came without its files', async () => {
    const viewer = agent();
    delete viewer.instructions;
    delete viewer.__v;
    const result = await convert(
      file('viewer.json', viewer),
      file('files.json', [fileRecord('f1', 'a.txt')])
    );
    assert.match(
      rowsOf(result, 'File a.txt')[0].why,
      /as far as it shows: Ladder desk came without/
    );
  });

  it('reports an unknown field in any kind of record as a loss', async () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const root = everything();
      const injected = damage(root, randomFrom(seed), { inject: 4, twist: 0 });
      const result = await run(libreChat, { 'agents.json': root });
      for (const mark of injected) {
        const rows = rowsWith(result, mark);
        assert.ok(
          rows.some(({ outcome }) => outcome !== 'info'),
          `seed ${seed}: ${mark} is called irrelevant (${rows[0]?.what}, ${rows[0]?.path})`
        );
      }
    }
  });

  it('accounts for damaged records of every kind and never throws', async () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const random = randomFrom(seed * 7919);
      const root = { wrapped: everything() };
      damage(root, random, { inject: random(3), twist: 1 + random(8) });
      try {
        await run(libreChat, { 'agents.json': root.wrapped });
      } catch (error) {
        if (error instanceof ExportError) continue;
        error.message = `seed ${seed}: ${error.message}`;
        throw error;
      }
    }
  });
});
