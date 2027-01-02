// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `librechat.yaml` of LibreChat: entries of the model menu as apps, what the
 * file only names, and which settings the report shows. Every key here is
 * invented and holds the word `s3cret`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as yaml from 'js-yaml';
import './support/switchoverTexts.js';
import { convert, linesOf } from './support/switchoverConvert.js';
import { isHarmless } from '../../shared/switchover/readers/libreChat/settings.js';

const agent = more => ({
  _id: 'a1',
  id: 'agent_aaaaaaaaaaaaaaaaaaaaa',
  name: 'Desk',
  instructions: 'Be brief.',
  provider: 'openAI',
  model: 'm-1',
  author: 'u1',
  ...more
});
const specs = (...list) => ({ version: '1.3.0', modelSpecs: { enforce: true, list } });
const server = root => ({ 'librechat.yaml': yaml.dump(root) });

const helper = more => ({
  name: 'office',
  label: 'Office helper',
  description: 'Knows the office',
  conversation_starters: ['Where is room 4?'],
  preset: {
    endpoint: 'openAI',
    model: 'm-2',
    promptPrefix: 'Answer about the office.',
    greeting: 'Good morning',
    modelLabel: 'Boss',
    temperature: 0.2
  },
  ...more
});

test('librechat.yaml alone is enough: an entry with instructions becomes an app', async () => {
  const result = await convert(
    server(specs(helper(), { name: 'bare', preset: { endpoint: 'openAI', model: 'm-3' } }))
  );
  assert.equal(result.product, 'librechat');
  assert.equal(result.assistants.length, 1);
  const [{ app }] = result.assistants;
  assert.equal(app.name.en, 'Office helper');
  assert.equal(app.description.en, 'Knows the office');
  assert.equal(app.system.en, 'Answer about the office.');
  assert.equal(app.starterPrompts[0].message.en, 'Where is room 4?');
  assert.equal(app.greeting.en.subtitle, 'Good morning');
  assert.equal(result.totals.unknown, 0);
  const [bare, ...more] = linesOf(result, 'Model specification bare');
  assert.equal(more.length, 0);
  assert.equal(bare.outcome, 'lost');
  assert.match(bare.why, /only opens a model/);
  assert.match(linesOf(result, 'Sharing')[0].why, /does not say who could use this entry/);
});

test('an entry of the model menu tells every field, in either form of the switches', async () => {
  const full = helper({
    label: { de: 'Bürohilfe', en: 'Office helper' },
    order: 2,
    default: true,
    showInMenu: false,
    hideBadgeRow: true,
    iconURL: 'https://pictures.example.com/a.png',
    webSearch: true,
    memory: true,
    executeCode: false,
    vision: false,
    artifacts: true,
    runInBackground: ['slow'],
    deferLoading: false,
    skills: ['tidy'],
    mcpServers: ['wiki', 'ghost'],
    subagents: { enabled: true, agent_ids: ['agent_bbbbbbbbbbbbbbbbbbbbb'] },
    novelty: 'zebra'
  });
  full.preset.ephemeralAgent = {
    mcp: ['wiki'],
    file_search: true,
    skills: true,
    describe_intent: true
  };
  full.preset.endpoint = 'Gateway';
  const result = await convert(
    server({
      ...specs(full),
      mcpServers: { wiki: { type: 'streamable-http', url: 'https://wiki.example.com/mcp' } }
    })
  );
  const [{ app, integrations }] = result.assistants;
  assert.equal(app.name.en, 'Bürohilfe');
  assert.ok(app.websearch.enabled);
  assert.deepEqual(
    integrations.map(({ mcp }) => mcp.url),
    ['https://wiki.example.com/mcp']
  );
  assert.equal(linesOf(result, 'Translation into en (label)')[0].preview, 'Office helper');
  assert.equal(linesOf(result, 'Skill tidy')[0].outcome, 'lost');
  assert.match(linesOf(result, 'Skill tidy')[0].why, /only names this skill/);
  assert.match(linesOf(result, 'MCP server ghost')[0].why, /only names this server/);
  assert.match(linesOf(result, 'Settings of the provider Gateway')[0].why, /only names it/);
  assert.deepEqual(
    result.report
      .filter(({ unknown }) => unknown)
      .map(({ what, assistantName }) => [what, assistantName]),
    [['novelty', 'Bürohilfe']]
  );
});

test('a provider that the file defines is not said to be missing', async () => {
  const result = await convert(
    server({
      ...specs(helper({ preset: { endpoint: 'Gateway', promptPrefix: 'Hi.' } })),
      endpoints: {
        custom: [{ name: 'Gateway', apiKey: '${KEY}', baseURL: 'https://ai.example.com' }]
      }
    })
  );
  assert.equal(linesOf(result, 'Settings of the provider').length, 0);
});

test('an entry that is no app is one line, and warns about what it only names', async () => {
  const result = await convert({
    'agents.json': [agent()],
    ...server(
      specs(
        {
          name: 'open',
          label: 'Open desk',
          description: 'Opens it',
          group: 'Office',
          preset: {
            endpoint: 'agents',
            agent_id: agent().id,
            iconURL: 'https://p.example.com/x.png'
          }
        },
        {
          name: 'raw',
          mcpServers: ['ghost'],
          skills: ['tidy'],
          preset: { endpoint: 'Gateway', model: 'm-3', stop: ['END', 'FIN'] }
        }
      )
    )
  });
  assert.equal(result.assistants.length, 1);
  const open = linesOf(result, 'Model specification Open desk');
  assert.equal(open.length, 1);
  assert.match(open[0].why, /opens the agent "Desk", which is imported itself/);
  assert.match(open[0].why, /group = Office; preset › endpoint = agents/);
  const raw = linesOf(result, 'Model specification raw');
  assert.deepEqual(
    raw.map(({ what }) => what),
    [
      'Model specification raw',
      'Model specification raw: its MCP servers',
      'Model specification raw: Skill tidy'
    ]
  );
  assert.match(
    linesOf(result, 'Settings of the provider Gateway')[0].why,
    /Model specification raw/
  );
});

test('a server file without any assistant says what has to be beside it', async () => {
  const result = await convert(
    server({ version: '1', mcpServers: { wiki: { url: 'https://w.example.com' } } })
  );
  assert.equal(result.assistants.length, 0);
  assert.match(linesOf(result, 'Assistants')[0].why, /agents or presets/);
  await assert.rejects(convert(server({ version: '1' })), { code: 'unknownFormat' });
});

test('settings of the server show what is harmless and hide what can be a key', async () => {
  const result = await convert({
    'agents.json': [agent()],
    ...server({
      endpoints: {
        custom: [
          {
            name: 'Gateway',
            apiKey: 's3cret1',
            baseURL: 'https://ai.example.com/v1',
            models: { default: ['big-model-2025-01-01-preview', 'small-model'] },
            titleModel: 'small-model',
            headers: { 'X-Team': 's3cret2' },
            addParams: { user: 's3cret3' },
            novelty: 's3cret4'
          },
          { name: 'Other', baseURL: 'https://robin:s3cret5@ai.example.com' }
        ]
      },
      mcpSettings: { allowedDomains: ['wiki.example.com'] },
      mcpServers: {
        spare: {
          type: 'sse',
          title: 'Spare wiki',
          description: 'Knows it all',
          url: 'https://spare.example.com/sse',
          headers: { 'X-Team': 's3cret6' }
        },
        keyed: { type: 'sse', url: 'https://keyed.example.com/sse?team=s3cret7' }
      }
    })
  });
  const text = JSON.stringify(result.report);
  assert.doesNotMatch(text, /s3cret/);
  const shown = title =>
    linesOf(result, title).flatMap(({ parts, preview }) =>
      parts.length > 0 ? parts.map(({ value }) => value) : [preview]
    );
  assert.equal(linesOf(result, 'Setting "endpoints"').length, 1);
  for (const value of [
    'https://ai.example.com/v1',
    'big-model-2025-01-01-preview',
    'small-model',
    '••••'
  ]) {
    assert.ok(shown('Setting "endpoints"').includes(value), value);
  }
  assert.deepEqual(shown('Setting "mcpSettings"'), ['wiki.example.com']);
  assert.deepEqual(shown('MCP server spare'), [
    'sse',
    'Spare wiki',
    'Knows it all',
    'https://spare.example.com/sse',
    '••••'
  ]);
  assert.deepEqual(shown('MCP server keyed'), ['sse', '••••']);
});

test('only what cannot be a key is shown', () => {
  for (const [at, value] of [
    ['/baseURL', 'https://ai.example.com/v1'],
    ['/url', '${WIKI_URL}/mcp'],
    ['/url', 'http://wiki:8080/sse'],
    ['/models/default/0', 'vendor/model-4-20250101'],
    ['/title', 'Wiki'],
    ['/timeout', 3000],
    ['/fetch', true],
    ['/command', 'npx'],
    ['/args/0', '/srv/wiki/server.js']
  ]) {
    assert.equal(isHarmless(at, value), true, `${at} ${value}`);
  }
  for (const [at, value] of [
    ['/url', 'https://wiki.example.com/mcp?page=1'],
    ['/url', 'https://robin@wiki.example.com/mcp'],
    ['/url', 'https://robin:s3cret@wiki.example.com/mcp'],
    ['/url', 'https://wiki.example.com/mcp#s3cret'],
    ['/url', 'https://hooks.example.com/s/a1b2c3d4e5f6a7b8c9d0e1f2/mcp'],
    ['/url', 'wiki.example.com/mcp?x=s3cret'],
    ['/description', 'Try https://wiki.example.com/?x=s3cret'],
    ['/description', 'Authorization: Bearer s3cret1abc'],
    ['/headers/title', 's3cret'],
    ['/env/url', 'https://wiki.example.com'],
    ['/args/0', 'wiki'],
    ['/args/0', '--key=s3cret/x.js'],
    ['/args/0', 'a1b2c3d4e5f6a7b8c9d0e1f2.js'],
    ['/command', 'WIKI_KEY=s3cret npx'],
    ['/apiKey', 's3cret'],
    ['/apiKey/title', 's3cret'],
    ['/password', 1234],
    ['/unheard', 's3cret']
  ]) {
    assert.equal(isHarmless(at, value), false, `${at} ${value}`);
  }
});

test('a password that is a number is hidden too', async () => {
  const result = await convert({
    'agents.json': [agent()],
    ...server({ langfuse: { password: 4711004711, title: 'Traces' } })
  });
  assert.doesNotMatch(JSON.stringify(result.report), /4711004711/);
});

test('a contact without anything in it is empty', async () => {
  const contact = { name: '', email: '' };
  const result = await convert({ 'agents.json': [agent({ support_contact: contact })] });
  assert.equal(linesOf(result, 'Contact for questions').length, 0);
  const rows = result.report.filter(({ path }) => path.includes('support_contact'));
  assert.ok(rows.length > 0);
  for (const { outcome, why } of rows) {
    assert.deepEqual([outcome, why], ['info', 'Empty in the export.']);
  }
});

test('a file of a skill is one line with the name of the skill, in any order', async () => {
  const skill = {
    _id: 's1',
    name: 'tidy',
    description: 'Tidies up',
    body: '# Do it',
    fileCount: 1
  };
  const listed = {
    _id: 'f1',
    skillId: 's1',
    file_id: 'file-1',
    filename: 'sizes.md',
    relativePath: 'references/sizes.md'
  };
  const withContent = more => ({
    filename: 'sizes.md',
    relativePath: 'references/sizes.md',
    content: 'Small and large',
    isBinary: false,
    ...more
  });
  for (const more of [{ file_id: 'file-1' }, {}]) {
    for (const names of [
      ['a.json', 'b.json'],
      ['b.json', 'a.json']
    ]) {
      const result = await convert({
        'agents.json': [agent({ skills_enabled: true, skills: ['s1'] })],
        'skill.json': skill,
        [names[0]]: withContent(more),
        [names[1]]: [listed]
      });
      const lines = linesOf(result, 'File references/sizes.md of the skill').filter(
        ({ outcome }) => outcome !== 'info'
      );
      assert.deepEqual(
        lines.map(({ what, outcome }) => [what, outcome]),
        [['File references/sizes.md of the skill tidy', 'manual']]
      );
      assert.ok(lines[0].why.includes(`the field "content" of ${names[0]}`));
    }
  }
});

/** Invented, in the form of the keys some services put into their address. */
const PATH_KEY = 's3cret1a2b3c4d5e6f'; // gitleaks:allow

test('a key in a field nobody knows is hidden, a plain value is not', async () => {
  const result = await convert({
    'agents.json': [
      agent({
        licence: 's3cretone',
        license: 's3crettwo',
        bearer: 's3cretthree',
        licenceKey: 's3cretfour',
        novelty: PATH_KEY,
        origin: `https://hub.example.com/services/${PATH_KEY}`,
        deep: { bearerToken: ['s3cretfive'], licence: 4711004711 },
        flavour: 'plain-vanilla',
        partnerId: 'a1b2c3d4e5f6a7b8c9d0'
      })
    ],
    ...server({ version: '1' })
  });
  assert.doesNotMatch(JSON.stringify(result), /s3cret|4711004711/);
  const shown = name => linesOf(result, name)[0].preview;
  assert.equal(shown('licence'), '••••');
  assert.equal(shown('origin'), 'https://hub.example.com/services/••••');
  assert.equal(shown('flavour'), 'plain-vanilla');
  assert.equal(shown('partnerId'), 'a1b2c3d4e5f6a7b8c9d0');
});

test('a key in the path of a server address is in no line and in no integration', async () => {
  const result = await convert({
    'agents.json': [agent({ tools: ['find_mcp_wiki'] })],
    ...server({
      mcpServers: {
        wiki: { type: 'sse', url: `https://wiki.example.com/mcp/${PATH_KEY}/sse` },
        spare: { type: 'sse', url: `https://spare.example.com/mcp/${PATH_KEY}/sse` }
      }
    })
  });
  assert.doesNotMatch(JSON.stringify(result), /s3cret/);
  const [made] = result.assistants[0].integrations;
  assert.equal(made.mcp.url, 'https://wiki.example.com/mcp/KEY/sse');
  assert.match(linesOf(result, 'Key in the address')[0].why, /may be a key/);
});

test('names, programs and scripts of a server are shown, its arguments are not', async () => {
  const result = await convert({
    'agents.json': [agent({ tools: ['find_mcp_wiki'] })],
    ...server({
      endpoints: {
        agents: { disableBuilder: true },
        all: { titleModel: 'small' },
        custom: [
          {
            name: 'Gateway',
            customParams: { paramDefinitions: [{ key: 'reasoning', label: 'Thinking' }] }
          }
        ]
      },
      mcpServers: {
        wiki: { command: 'node', args: ['/srv/wiki/server.js', '--team', 's3cret1'] },
        spare: {
          command: 'npx',
          args: ['dist/spare.js', 's3cret2'],
          customUserVars: { SPARE_API_KEY: { title: 'Spare key', description: 'From your page' } }
        }
      }
    })
  });
  const text = JSON.stringify(result.report);
  assert.doesNotMatch(text, /s3cret/);
  const values = result.report.flatMap(({ parts, preview }) => [
    preview,
    ...parts.map(({ value }) => value)
  ]);
  for (const value of [
    'reasoning',
    '/srv/wiki/server.js',
    'npx',
    'dist/spare.js',
    'Spare key',
    'From your page'
  ]) {
    assert.ok(values.includes(value), value);
  }
  const [{ why }] = linesOf(result, 'Setting "endpoints"');
  assert.match(why, /Providers of models: Gateway\./);
});

const entry = (indent, label) =>
  ['- name: x', `  label: ${label}`, '  preset:', '    endpoint: openAI', '    promptPrefix: Help.']
    .map(line => `${indent}${line}\n`)
    .join('');

test('entries of the model menu at the wrong level are one line that says so', async () => {
  const cases = [
    [`modelSpecs:\nlist:\n${entry('  ', 'Desk')}${entry('  ', 'Shop')}`, 'list'],
    [
      'modelSpecs:\n  list:\n  - name: x\n    label: Desk\n    preset:\n    endpoint: openAI\n    promptPrefix: Help.\n',
      'modelSpecs › list › 0'
    ],
    [`interface:\n  modelSpecs:\n    list:\n${entry('      ', 'Desk')}`, 'interface › modelSpecs']
  ];
  for (const [text, place] of cases) {
    const result = await convert({ 'librechat.yaml': `version: '1'\n${text}` });
    assert.equal(result.assistants.length, 0);
    const lines = linesOf(result, 'Model menu at the wrong level');
    assert.equal(lines.length, 1);
    assert.match(lines[0].why, /indentation of this file is broken/);
    assert.ok(lines[0].why.includes(place), lines[0].why);
    assert.match(lines[0].why, /Entries: Desk/);
    assert.ok(!result.report.some(({ unknown }) => unknown));
  }
  const right = await convert({
    'librechat.yaml': `version: '1'\nmodelSpecs:\n  list:\n${entry('    ', 'Desk')}`
  });
  assert.equal(right.assistants.length, 1);
  assert.equal(linesOf(right, 'wrong level').length, 0);
});

test('a librechat.yaml that is no YAML says that its indentation is broken', async () => {
  await assert.rejects(
    convert({ 'librechat.yaml': 'modelSpecs:\n list:\n   - name: a\n  label: x\n' }),
    /librechat\.yaml is not valid YAML, most likely because its indentation is broken/
  );
});

test('an agent without its ID is read as one of LibreChat', async () => {
  const { id: _id, _id: _own, author: _author, ...rest } = agent({ model_parameters: {} });
  const result = await convert({ 'agent.json': rest });
  assert.equal(result.product, 'librechat');
  assert.equal(result.assistants[0].app.name.en, 'Desk');
  assert.ok(!result.report.some(({ why }) => /ChatGPT/.test(why)));
});

test('harmless settings of servers are shown, and a list of addresses is no provider', async () => {
  const result = await convert({
    'agents.json': [
      agent({ tools: ['find_mcp_wiki'] }),
      agent({ id: 'agent_b', _id: 'b', name: 'Shop', tools: ['find_mcp_wiki'] })
    ],
    ...server({
      endpoints: {
        allowedAddresses: ['10.0.0.1'],
        openAI: { titlePrompt: 'Make a title' },
        custom: [
          {
            name: 'Mist',
            headers: { 'x-user': '{{LIBRECHAT_USER_ID}}' },
            addParams: { plan: 'gold' }
          }
        ]
      },
      mcpServers: {
        wiki: {
          type: 'streamable-http',
          url: 'https://wiki.example.com/mcp',
          title: 'Wiki search',
          oauth: { scopes: ['read', 'write'] },
          env: { LOG_LEVEL: 'debug', DESK: 's3cret' }
        }
      }
    })
  });
  const [endpoints] = linesOf(result, 'Setting "endpoints"');
  assert.match(endpoints.why, /Providers of models: openAI, Mist\./);
  const shown = endpoints.parts.map(({ value }) => value);
  assert.ok(shown.includes('Make a title'));
  assert.ok(shown.includes('{{LIBRECHAT_USER_ID}}'));
  assert.ok(!shown.includes('gold'));
  assert.match(linesOf(result, 'environment variables')[0].preview, /debug/);
  assert.doesNotMatch(JSON.stringify(result.report), /s3cret/);
  assert.equal(linesOf(result, 'Sign-in of MCP server wiki: 0').length, 0);
  assert.equal(linesOf(result, 'rights it asks for (scopes)').length, 2);
  const [title] = linesOf(result, 'Title of MCP server wiki: Wiki search');
  assert.equal(title.assistantName, 'Shop');
});

test('variables and built-in providers of the server are named, their values are elsewhere', async () => {
  const entry = helper();
  const root = {
    ...specs({ ...entry, preset: { ...entry.preset, endpoint: 'azureOpenAI' } }),
    endpoints: {
      custom: [{ name: 'Hub', apiKey: '${HUB_KEY}', baseURL: '${HUB_URL:-x}/v1' }],
      openAI: { titleConvo: true }
    },
    mcpServers: {
      wiki: {
        url: 'https://wiki.example.com',
        headers: {
          a: '${s3cretQ9x8}',
          b: '${SESAME_1}',
          c: '${HUB_PROXY}',
          d: '${HUB_SUBDOMAIN} ${TEAM_ID}'
        }
      }
    }
  };
  const result = await convert(server(root));
  const variables = result.report.find(({ what }) => what === 'Variables of the LibreChat server');
  assert.match(
    variables.why,
    /"\.env" file of the server, not in this file: HUB_KEY, HUB_URL, HUB_PROXY, HUB_SUBDOMAIN, TEAM_ID\./
  );
  assert.equal(linesOf(result, 'without a clear name: 1').length, 1);
  const [provider] = linesOf(result, 'without settings here');
  assert.match(provider.what, /: azureOpenAI$/);
  assert.doesNotMatch(JSON.stringify(result.report), /s3cretQ9x8|SESAME/);
  const plain = await convert(server({ ...root, mcpServers: {}, endpoints: { azureOpenAI: {} } }));
  assert.equal(linesOf(plain, 'Variables of').length, 0);
  assert.equal(linesOf(plain, 'without settings here').length, 0);
});
