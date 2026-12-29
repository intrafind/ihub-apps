// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The promise of the switch-over tool for every reader: no value of an export
 * disappears, whatever stands in it. A new reader needs a sample here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { convertExport, READERS } from '../../shared/switchover/index.js';
import {
  assertDamageAccounted,
  assertMoved,
  assertPrototypesClean,
  assertUnknownReported,
  run
} from './support/switchoverFuzz.js';

const openapi = {
  openapi: '3.1.0',
  servers: [{ url: 'https://api.example.com' }],
  paths: { '/rooms': { get: { operationId: 'listRooms' } } }
};
const botXml = '<bot schemaname="cr_desk"><language>1033</language><name>Desk</name></bot>';
const gptComponent = `kind: GptComponentMetadata
instructions: Be brief.
conversationStarters:
  - {title: Printer, text: My printer is broken.}
`;
const gptXml = `<botcomponent schemaname="cr_desk.gpt.default"><componenttype>15</componenttype>
<name>Desk</name><parentbotid><schemaname>cr_desk</schemaname></parentbotid></botcomponent>`;

/** Reader ID → samples: the JSON file that is damaged, and the files beside it. */
const SAMPLES = {
  'custom-gpt': [
    {
      document: 'gpts.json',
      value: () => ({
        object: 'list',
        data: [
          {
            object: 'compliance.workspace.gpt',
            id: 'g-1',
            latest_config: [
              {
                id: 'gzm_cnf_1',
                name: 'Desk',
                instructions: 'Be brief.',
                conversation_starters: ['Hello'],
                files: [{ id: 'file-1', name: 'a.txt' }],
                tools: [
                  {
                    type: 'custom_action',
                    action_domain: 'api.example.com',
                    action_openapi_raw: JSON.stringify(openapi),
                    auth_type: 'none'
                  }
                ]
              }
            ]
          }
        ]
      }),
      beside: { 'file-1_a.txt': 'one' }
    }
  ],
  langdock: [
    {
      document: 'agent.json',
      value: () => ({
        status: 'success',
        agent: {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Desk',
          description: 'Sorts requests',
          instruction: 'Be brief.\n',
          model: 'gpt-5-mini',
          temperature: 0.3,
          conversationStarters: ['Hello'],
          inputType: 'STRUCTURED',
          webSearchEnabled: true,
          imageGenerationEnabled: false,
          canvasEnabled: true,
          actions: [],
          inputFields: [
            {
              type: 'SELECT',
              label: 'Team',
              slug: 'team',
              required: true,
              order: 0,
              options: ['A', 'B']
            }
          ],
          attachments: [],
          knowledgeFolderIds: [],
          skillIds: [],
          subAgents: [],
          workflowIds: [],
          createdAt: '2026-05-01T10:00:00.000Z'
        }
      }),
      beside: {}
    }
  ],
  'open-webui': [
    {
      document: 'models.json',
      value: () => [
        {
          id: 'desk',
          user_id: 'u1',
          base_model_id: 'model-a',
          name: 'Desk',
          params: { system: 'Be brief.', temperature: 0.2 },
          meta: {
            description: 'Helps',
            capabilities: { web_search: true, file_upload: true },
            suggestion_prompts: [{ title: ['Say', 'hello'], content: 'Hello' }],
            knowledge: [],
            toolIds: ['calc']
          },
          access_grants: [],
          is_active: true,
          updated_at: 1,
          created_at: 1
        }
      ],
      beside: {}
    }
  ],
  librechat: [
    {
      document: 'agents.json',
      value: () => ({
        object: 'list',
        data: [
          {
            _id: 'a1',
            __v: 0,
            id: 'agent_AAAAAAAAAAAAAAAAAAAAA',
            name: 'Desk',
            description: 'Helps',
            instructions: 'Be brief.',
            provider: 'openAI',
            model: 'gpt-4o',
            model_parameters: { temperature: 0.2 },
            tools: ['web_search'],
            tool_kwargs: [],
            author: 'u1',
            conversation_starters: ['Hello']
          }
        ]
      }),
      beside: {}
    }
  ],
  'copilot-studio': [
    {
      document: 'bots/cr_desk/configuration.json',
      value: () => ({
        $kind: 'BotConfiguration',
        settings: { GenerativeActionsEnabled: true },
        gPTSettings: { $kind: 'GPTSettings', defaultSchemaName: 'cr_desk.gpt.default' },
        recognizer: { $kind: 'GenerativeAIRecognizer' }
      }),
      beside: {
        'bots/cr_desk/bot.xml': botXml,
        'botcomponents/cr_desk.gpt.default/botcomponent.xml': gptXml,
        'botcomponents/cr_desk.gpt.default/data': gptComponent
      }
    },
    {
      document: 'bots/cr_desk/configuration.json',
      value: () => ({
        $kind: 'BotConfiguration',
        agentSettings: {
          instructions: { segments: [{ $kind: 'StaticSegment', value: 'Be brief.' }] },
          conversationStarters: [{ title: 'Hello', text: 'Hello there' }],
          greetingText: 'Welcome.',
          enableMemory: true
        }
      }),
      beside: { 'bots/cr_desk/bot.xml': botXml }
    },
    // JSON is YAML too, so a part of an agent can be damaged like any other document.
    ...[
      { kind: 'InlineAgentSkill', description: 'Refunds', content: 'Ask for the number.' },
      { kind: 'McpTool', connectorId: 'shared_rooms', toolPermissionMode: 'Ask' },
      { kind: 'ConnectorTool', connectionReference: 'x.shared_mail.1', operationId: 'Send' },
      { kind: 'ConnectedAgentTool', agentSchemaName: 'cr_other' },
      { kind: 'AgentHook', event: 'PreTool', filteredTools: ['Send'], workflowId: 'f-1' },
      { kind: 'IQCapability', level: 1 }
    ].map(part => ({
      document: 'botcomponents/cr_desk.part.one/data',
      value: () => structuredClone(part),
      beside: {
        'bots/cr_desk/bot.xml': botXml,
        'botcomponents/cr_desk.gpt.default/botcomponent.xml': gptXml,
        'botcomponents/cr_desk.gpt.default/data': gptComponent,
        'botcomponents/cr_desk.part.one/botcomponent.xml': gptXml
          .replaceAll('gpt.default', 'part.one')
          .replace(/<componenttype>\d+/, '<componenttype>9')
      }
    })),
    // The API description of a connector: the export names its paths, methods and parameters.
    {
      document: 'Connector/t.json',
      value: () => ({
        swagger: '2.0',
        host: 'api.example.com',
        paths: {
          '/rooms': {
            get: {
              operationId: 'Go',
              parameters: [{ name: 'day', in: 'query', type: 'string' }],
              responses: { 200: { description: 'ok' } }
            },
            post: { operationId: 'Book', responses: {} }
          }
        }
      }),
      beside: {
        'bots/cr_desk/bot.xml': botXml,
        'botcomponents/cr_desk.gpt.default/botcomponent.xml': gptXml,
        'botcomponents/cr_desk.gpt.default/data': gptComponent,
        'botcomponents/cr_desk.action.go/botcomponent.xml': gptXml
          .replaceAll('gpt.default', 'action.go')
          .replace(/<componenttype>\d+/, '<componenttype>9'),
        'botcomponents/cr_desk.action.go/data':
          'kind: TaskDialog\nmodelDisplayName: Go\nmodelDescription: Lists rooms\naction:\n  connectionReference: cr_desk.ref\n  kind: InvokeConnectorTaskAction\n  operationId: Go\n',
        'customizations.xml':
          '<ImportExportXml><Connectors><Connector><connectorid>c-1</connectorid><displayname>Rooms</displayname><name>new_5Frooms</name><openapidefinition>/Connector/t.json</openapidefinition></Connector></Connectors><connectionreferences><connectionreference connectionreferencelogicalname="cr_desk.ref"><connectorid>/providers/x/apis/shared_new-5frooms-5fee</connectorid><customconnectorid><connectorid>{C-1}</connectorid></customconnectorid></connectionreference></connectionreferences></ImportExportXml>'
      }
    }
  ]
};

for (const reader of READERS) {
  test(`${reader.label}: has a sample to damage`, () => assert.ok(SAMPLES[reader.id], reader.id));

  for (const sample of SAMPLES[reader.id] ?? []) {
    const { document, value, beside } = sample;
    test(`${reader.label}: the sample moves and only this reader takes it`, async () => {
      const result = await run(reader, { [document]: value(), ...beside });
      assertMoved(result);
      assert.match(result.assistants[0].app.system.en, /^Be brief\./);
      const uploads = Object.entries({ [document]: value(), ...beside }).map(([name, content]) => ({
        name,
        bytes: new TextEncoder().encode(
          typeof content === 'string' ? content : JSON.stringify(content)
        )
      }));
      assert.equal((await convertExport(uploads, { JSZip, yaml })).product, reader.id);
    });

    test(`${reader.label}: unknown fields anywhere are reported`, () =>
      assertUnknownReported(reader, sample, 150));

    test(`${reader.label}: a damaged export never breaks the account`, () =>
      assertDamageAccounted(reader, sample, 400));
  }
}

test('a plugin with MCP servers is a custom GPT, whatever the other readers look for', async () => {
  const uploads = Object.entries({
    'plugin.json': '{"name":"p"}',
    'mcp.json': '{"mcpServers":{"docs":{"url":"https://docs.example.com/mcp"}}}',
    'skills/a/SKILL.md': '---\nname: a\ndescription: b\n---\nBe brief.'
  }).map(([name, content]) => ({ name, bytes: new TextEncoder().encode(content) }));
  const { product } = await convertExport(uploads, { JSZip, yaml });
  assert.equal(product, 'custom-gpt');
});

/** The samples of several products as one upload; a sample file can come under another name. */
async function convertTogether(contents) {
  const uploads = Object.entries(contents).map(([name, content]) => ({
    name,
    bytes: new TextEncoder().encode(typeof content === 'string' ? content : JSON.stringify(content))
  }));
  const result = await convertExport(uploads, { JSZip, yaml });
  assertPrototypesClean();
  assert.equal(result.totals.entered, result.totals.accounted);
  return result;
}
const sampleOf = id => {
  const [{ document, value, beside }] = SAMPLES[id];
  return { [document]: value(), ...beside };
};

test('an upload with exports of all five products: each is read, and every value once', async () => {
  const all = Object.assign({}, ...READERS.map(({ id }) => sampleOf(id)));
  const together = await convertTogether(all);
  const products = together.assistants.map(({ product }) => product);
  assert.deepEqual([...products].sort(), READERS.map(({ id }) => id).sort());
  assert.equal(new Set(together.assistants.map(({ key }) => key)).size, 5);
  assert.equal(new Set(together.assistants.map(({ app }) => app.id)).size, 5);
  assert.equal(together.label.split(' + ').length, 5);
  assert.equal(together.totals.unknown, 0);
  let entered = 0;
  for (const { id } of READERS) entered += (await convertTogether(sampleOf(id))).totals.entered;
  assert.equal(together.totals.entered, entered);
  assert.equal(together.report.filter(({ what }) => what.startsWith('Export of ')).length, 5);
});

test('two products with one assistant key stay apart, in the report too', async () => {
  const [agent] = sampleOf('librechat')['agents.json'].data;
  const { assistants, report } = await convertTogether({
    'models.json': sampleOf('open-webui')['models.json'].map(model => ({ ...model, id: agent.id })),
    'agents.json': { data: [{ ...agent, name: 'Second' }] },
    'letter.txt': 'Nobody asked for this.'
  });
  assert.deepEqual(
    assistants.map(({ key }) => key),
    [agent.id, `librechat:${agent.id}`]
  );
  const nameLines = report.filter(({ what }) => what === 'Name');
  assert.deepEqual(
    nameLines.map(({ assistant, assistantName }) => [assistant, assistantName]),
    [
      [agent.id, 'Desk'],
      [`librechat:${agent.id}`, 'Second']
    ]
  );
  assert.equal(report.filter(({ file }) => file === 'letter.txt').length, 1);
});

test('a skill in the export of another product is no custom GPT', async () => {
  const { product, assistants } = await convertTogether({
    ...sampleOf('open-webui'),
    'tone/SKILL.md': '---\nname: tone\ndescription: House style\n---\nShort.'
  });
  assert.equal(product, 'open-webui');
  assert.equal(assistants.length, 1);
});

test('GPT records in a `gpts` list are read', async () => {
  const gizmo = {
    id: 'g-abc',
    instructions: 'Be brief.',
    display: { name: 'Desk', description: 'Helps', prompt_starters: ['Hello'] }
  };
  for (const entry of [
    { gizmo, tools: [], files: [] },
    { ...gizmo, tools: [], files: [] }
  ]) {
    const { product, assistants, totals } = await convertTogether({
      'export.json': { gpts: [entry] }
    });
    assert.equal(product, 'custom-gpt');
    assert.equal(assistants[0].app.system.en, 'Be brief.');
    assert.equal(totals.unknown, 0);
  }
});
