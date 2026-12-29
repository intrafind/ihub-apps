// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as yaml from 'js-yaml';
import JSZip from 'jszip';
import { openExport } from '../../shared/switchover/exportFiles.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import { libreChat } from '../../shared/switchover/readers/libreChat.js';
import { toIhub } from '../../shared/switchover/toIhub.js';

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
  const totals = ledger.totals();
  assert.equal(totals.entered, totals.accounted);
  return { read, assistants, totals, rows: ledger.rows() };
}
const rowsOf = ({ rows }, text) => rows.filter(({ what }) => what.includes(text));
const outcomes = (result, text) => [...new Set(rowsOf(result, text).map(row => row.outcome))];

const ID = 'agent_AAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'agent_BBBBBBBBBBBBBBBBBBBBB';
const INSTRUCTIONS = '  Answer questions about ladders.\n\nToday is {{Current_Date}}.\n';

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

describe('LibreChat reader', () => {
  it('moves the texts of an agent word for word and names each placeholder', async () => {
    const result = await convert(file('agent.json', agent()));
    const [{ app }] = result.assistants;
    assert.equal(app.system.en, INSTRUCTIONS);
    assert.equal(app.name.en, 'Ladder desk');
    assert.equal(app.starterPrompts[0].message.en, 'Which ladder for 3 m?');
    assert.deepEqual(outcomes(result, 'Instructions'), ['moved']);
    const [placeholder] = rowsOf(result, 'Placeholder {{Current_Date}}');
    assert.equal(placeholder.outcome, 'manual');
    assert.match(placeholder.why, /\{\{date_iso\}\}/);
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
    assert.equal(result.assistants[0].app.system.en, INSTRUCTIONS);
    assert.equal(result.read[0].access, 'everyone on the LibreChat server');
    assert.deepEqual(outcomes(result, 'older versions'), ['lost']);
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
    assert.equal(result.assistants[0].app.system.en, INSTRUCTIONS);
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
    assert.equal(missing.assistants[0].app.system.en, INSTRUCTIONS);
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
    assert.equal(result.read[1].access, '1 group');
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
    const [specification] = rowsOf(result, 'Model specification Office helper');
    assert.equal(specification.outcome, 'lost');
    assert.match(specification.why, /instructions of its own/);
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
});
