// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The promise of the switch-over tool for every reader: no value of an export
 * disappears, whatever stands in it. A new reader needs a sample here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { convertExport, READERS } from '../../shared/switchover/index.js';
import {
  assertDamageAccounted,
  assertMoved,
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
