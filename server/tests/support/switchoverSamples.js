// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Whole exports, small but with every kind of part, for the tests that take one thing away. */

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER_ID = '99999999-2222-3333-4444-555555555555';
const BOT = 'cr_desk';

const component = (schema, type, data, more = '') => ({
  [`botcomponents/${BOT}.${schema}/botcomponent.xml`]: `<botcomponent schemaname="${BOT}.${schema}"><componenttype>${type}</componenttype><name>${schema}</name><description>About ${schema}</description><parentbotid><schemaname>${BOT}</schemaname></parentbotid><statecode>0</statecode>${more}</botcomponent>`,
  ...(data && { [`botcomponents/${BOT}.${schema}/data`]: data })
});

const rooms = {
  swagger: '2.0',
  info: { title: 'Rooms', version: '1' },
  host: 'rooms.example.com',
  basePath: '/v1',
  schemes: ['https'],
  consumes: ['application/json'],
  paths: {
    '/book': {
      post: {
        operationId: 'Book',
        parameters: [{ name: 'day', in: 'query', type: 'string' }],
        responses: { 200: { description: 'ok' } }
      }
    },
    '/mcp': { post: { operationId: 'Go', 'x-ms-agentic-protocol': 'mcp-streamable-1.0' } }
  },
  securityDefinitions: { key: { type: 'apiKey', in: 'header', name: 'X-Rooms' } }
};
const flow = {
  properties: {
    definition: {
      actions: {
        Call_it: {
          type: 'Http',
          inputs: { uri: 'https://api.example.com', headers: { a: 'b' } },
          runAfter: {}
        }
      }
    }
  }
};
const TOPIC = `kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent:
    triggerQueries:
      - opening hours
  actions:
    - kind: SendActivity
      activity: Open from 9 to 5
    - kind: BeginDialog
      dialog: ${BOT}.topic.Next
    - kind: InvokeFlowAction
      flowId: ${ID}
`;
const GREETING = `kind: AdaptiveDialog
beginDialog:
  kind: OnConversationStart
  actions:
    - kind: SendActivity
      activity:
        text:
          - Welcome.
        quickReplies:
          - kind: MessageBack
            text: Hours
`;
const TOOL = `kind: TaskDialog
modelDisplayName: Book
modelDescription: Books a room
inputs:
  - kind: ManualTaskInput
    propertyName: day
    value: monday
action:
  kind: InvokeConnectorTaskAction
  connectionReference: ${BOT}.rooms
  operationId: Book
`;
const CHILD = `kind: AgentDialog
beginDialog:
  kind: OnToolSelected
  description: Writes mails
settings:
  instructions: Write politely.
`;
const GPT = `kind: GptComponentMetadata
instructions: |-
  Be brief. Use {Topic.Components.Topics.'${BOT}.topic.Hours'.DisplayName}.
conversationStarters:
  - title: Hours
    text: When are you open?
gptCapabilities:
  webBrowsing: true
aISettings:
  model:
    modelNameHint: GPT5
`;
const prompt = {
  version: 'GptDynamicPrompt-2',
  prompt: [
    { type: 'literal', text: 'Sort ' },
    { type: 'inputVariable', id: 'mail' }
  ],
  definitions: {
    inputs: [{ id: 'mail', text: 'Mail', type: 'text' }],
    output: { formats: ['json'], jsonSchema: { type: 'object' } }
  },
  modelParameters: { modelType: 'gpt-41-mini', gptParameters: { temperature: 0 } },
  examples: [{ question: 'a', answer: 'b' }]
};

/** A solution of Power Platform with an agent and everything one can have. */
export const COPILOT_SOLUTION = {
  [`bots/${BOT}/bot.xml`]: `<bot schemaname="${BOT}"><language>1033</language><name>Desk</name><authenticationmode>2</authenticationmode><accesscontrolpolicy>0</accesscontrolpolicy><template>t-1</template></bot>`,
  [`bots/${BOT}/configuration.json`]: {
    $kind: 'BotConfiguration',
    settings: { GenerativeActionsEnabled: true },
    channels: [{ channelId: 'msteams' }],
    gPTSettings: { $kind: 'GPTSettings', defaultSchemaName: `${BOT}.gpt.default` },
    aISettings: { useModelKnowledge: false, contentModeration: 'High' },
    recognizer: { $kind: 'GenerativeAIRecognizer' }
  },
  ...component('gpt.default', 15, GPT),
  ...component('topic.Hours', 9, TOPIC),
  ...component('topic.Hello', 9, GREETING),
  ...component('action.Book', 9, TOOL),
  ...component('agent.Mail', 9, CHILD),
  ...component('mcp.Rooms', 9, `kind: McpTool\nconnectionReference: ${BOT}.rooms\n`),
  ...component(
    'knowledge.Site',
    16,
    'kind: KnowledgeSourceConfiguration\nsource:\n  kind: PublicSiteSearchSource\n  site: https://example.com\n'
  ),
  ...component('skill.Refunds', 9, 'kind: InlineAgentSkill\ncontent: Ask for the number.\n'),
  ...component('hook.Log', 9, `kind: AgentHook\nevent: PreTool\nworkflowId: ${ID}\n`),
  ...component('file.prices', 14, '', '<filedata>prices.txt</filedata>'),
  [`botcomponents/${BOT}.file.prices/filedata/prices.txt`]: 'Prices',
  ...component('test.One', 19, 'kind: TestCase\nquestion: When are you open?\n'),
  'customizations.xml': `<ImportExportXml><Connectors><Connector><connectorid>c-1</connectorid><displayname>Rooms</displayname><name>new_rooms</name><openapidefinition>/Connector/new_rooms_openapidefinition.json</openapidefinition><connectionparameters>/Connector/new_rooms_connectionparameters.json</connectionparameters><policytemplateinstances>/Connector/new_rooms_policytemplateinstances.json</policytemplateinstances><iconblob>/Connector/new_rooms_iconblob.png</iconblob><customcodeblobcontent>/Connector/new_rooms_script.csx</customcodeblobcontent></Connector><Connector><connectorid>c-2</connectorid><displayname>Spare</displayname><name>new_spare</name><openapidefinition>/Connector/new_spare_openapidefinition.json</openapidefinition></Connector></Connectors><connectionreferences><connectionreference connectionreferencelogicalname="${BOT}.rooms"><connectorid>/providers/x/apis/shared_new-rooms-5fee</connectorid><customconnectorid><connectorid>{C-1}</connectorid></customconnectorid></connectionreference></connectionreferences><Workflows><Workflow WorkflowId="{${ID}}" Name="Nightly"><JsonFileName>/Workflows/Nightly-${ID}.json</JsonFileName><StateCode>1</StateCode></Workflow><Workflow WorkflowId="{${OTHER_ID}}" Name="Old"><XamlFileName>/Workflows/Old-${OTHER_ID}.xaml</XamlFileName></Workflow></Workflows><AIModels><AIModel><msdyn_aimodelid>${ID}</msdyn_aimodelid><msdyn_name>Sorter</msdyn_name><AIConfigurations><AIConfiguration><msdyn_aiconfigurationid>p-1</msdyn_aiconfigurationid><msdyn_customconfiguration>${JSON.stringify(prompt)}</msdyn_customconfiguration></AIConfiguration></AIConfigurations></AIModel></AIModels><Entities><Entity><Name LocalizedName="Orders">new_orders</Name></Entity></Entities></ImportExportXml>`,
  'Connector/new_rooms_openapidefinition.json': rooms,
  'Connector/new_rooms_connectionparameters.json': { api_key: { type: 'securestring' } },
  'Connector/new_rooms_policytemplateinstances.json': [{ templateId: 'setheader' }],
  'Connector/new_rooms_iconblob.png': 'picture',
  'Connector/new_rooms_script.csx': 'class Script {}',
  'Connector/new_spare_openapidefinition.json': rooms,
  [`Workflows/Nightly-${ID}.json`]: flow,
  [`Workflows/Old-${OTHER_ID}.xaml`]: '<Activity/>',
  'skills/s-1/skill.xml':
    '<skill skillid="s-1"><name>Tone</name><description>House style</description><body>Short.</body></skill>',
  'skills/s-1/content.md': 'Short.',
  'environmentvariabledefinitions/new_a/environmentvariabledefinition.xml':
    '<environmentvariabledefinition schemaname="new_a"><displayname default="Address"/><type>100000000</type></environmentvariabledefinition>',
  'solution.xml':
    '<ImportExportXml version="9.2"><SolutionManifest><UniqueName>Desk</UniqueName><Version>1.0</Version></SolutionManifest></ImportExportXml>'
};

const CONNECTOR = `connectors/new_5Frooms-${OTHER_ID}`;

/** A workspace folder in the layout of 2026. */
export const COPILOT_WORKSPACE = {
  'agent.sync.yaml': 'layoutVersion: 1\n',
  'settings.mcs.yml': `displayName: Desk
schemaName: ${BOT}
authenticationMode: Integrated
accessControlPolicy: Any
configuration:
  recognizer:
    kind: CLICopilotRecognizer
  agentSettings:
    model:
      series: GPT5
    instructions:
      segments:
        - kind: StaticSegment
          value: Be brief.
publishedOn: 2026-08-20T23:11:43Z
`,
  'behaviors/refunds/skill.mcs.yml': `mcs.metadata:\n  componentName: Refunds\n  schemaName: ${BOT}.skill.refunds_x\nkind: InlineAgentSkill\n`,
  'behaviors/refunds/SKILL.md': '---\nname: refunds\ndescription: d\n---\nAsk for the number.',
  'behaviors/refunds/references/limits.md': 'Up to 50.',
  'behaviors/refunds/references/limits.md.mcs.yml':
    'mcs.metadata:\n  componentName: references/limits.md\n',
  'capabilities/tools/Book.mcs.yml': `mcs.metadata:\n  componentName: Book a room\n  description: Books rooms\nkind: ConnectorTool\nconnectionReference: ${BOT}.cr.rooms\nconnectorId: /providers/Microsoft.PowerApps/apis/shared_new-5frooms-5f2c\noperationId: Book\n`,
  'capabilities/tools/Rooms.mcs.yml': `kind: McpTool\nconnectorId: /providers/Microsoft.PowerApps/apis/shared_new-5frooms-5f2c\n`,
  'capabilities/tools/Flow.mcs.yml': `kind: WorkflowTool\nworkflowId: ${ID}\ntoolInputs:\n  - name: text\nconnectionProperties:\n  mode: Invoker\n`,
  'capabilities/tools/Sort.mcs.yml': `kind: TaskDialog\naction:\n  kind: InvokeAIBuilderModelTaskAction\n  aIModelId: ${ID}\n`,
  'capabilities/knowledge/files/prices.txt': 'Prices',
  'capabilities/knowledge/files/prices.txt.mcs.yml':
    'mcs.metadata:\n  componentName: prices.txt\n  description: This knowledge source searches information contained in prices.txt\n',
  [`infrastructure/connections/${BOT}.cr.rooms.sync.yaml`]: `connectionReferences:\n  - connectionReferenceLogicalName: ${BOT}.cr.rooms\n    connectorId: /providers/Microsoft.PowerApps/apis/shared_new-5frooms-5f2c\n`,
  [`${CONNECTOR}/metadata.yml`]: {
    connectorid: OTHER_ID,
    name: 'new_5Frooms',
    displayname: 'Rooms',
    connectorinternalid: 'shared_new-5frooms-5f2c'
  },
  [`${CONNECTOR}/openapidefinition.json`]: rooms,
  [`${CONNECTOR}/connectionparameters.json`]: { api_key: { type: 'securestring' } },
  [`${CONNECTOR}/policytemplateinstances.json`]: [{ templateId: 'setheader' }],
  [`${CONNECTOR}/iconblob.png`]: 'picture',
  [`workflows/Nightly-${ID}/metadata.yml`]: `workflowId: ${ID}\nname: Nightly\nstateCode: 0\n`,
  [`workflows/Nightly-${ID}/workflow.json`]: flow,
  [`prompts/Sort-${ID}/metadata.yml`]: `aIModelId: ${ID}\nname: Sort\n`,
  [`prompts/Sort-${ID}/prompt.json`]: {
    name: 'Sort',
    instruction: 'Sort {{my mail}}.',
    model: 'gpt-41-mini',
    modelParameters: { gptParameters: { temperature: 0 } },
    inputs: [{ id: 'my mail', text: 'Mail', type: 'text' }],
    output: { formats: ['json'], jsonSchema: { type: 'object' } },
    settings: { recordRetrievalLimit: 30 }
  }
};

const AGENT = 'agent_AAAAAAAAAAAAAAAAAAAAA';
const HELPER = 'agent_BBBBBBBBBBBBBBBBBBBBB';
const openapi = {
  openapi: '3.1.0',
  info: { title: 'Rooms', version: '1' },
  servers: [{ url: 'https://api.example.com' }],
  paths: { '/rooms': { get: { operationId: 'listRooms' } } },
  components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } }
};

export const LIBRECHAT = {
  'agents.json': [
    {
      _id: 'a1',
      id: AGENT,
      name: 'Desk',
      description: 'Helps',
      instructions: 'Be brief.',
      provider: 'openAI',
      model: 'm',
      model_parameters: { temperature: 0.2 },
      tools: ['find_mcp_wiki', 'web_search', 'listRooms_action_YXBpLmV4YW1wbGU'],
      actions: ['YXBpLmV4YW1wbGU_action_one'],
      tool_resources: { file_search: { file_ids: ['f-1'] } },
      author: 'u1',
      conversation_starters: ['Hello'],
      skills: ['s1'],
      edges: [{ from: AGENT, to: [HELPER], edgeType: 'direct', prompt: 'p' }]
    },
    {
      _id: 'a2',
      id: HELPER,
      name: 'Helper',
      instructions: 'Help.',
      provider: 'openAI',
      model: 'm',
      author: 'u1'
    }
  ],
  'actions.json': [
    {
      _id: 'm1',
      action_id: 'one',
      agent_id: AGENT,
      type: 'action_prototype',
      user: 'u1',
      metadata: {
        domain: 'https://api.example.com',
        raw_spec: JSON.stringify(openapi),
        auth: { type: 'service_http', authorization_type: 'bearer' }
      }
    }
  ],
  'files.json': [
    { _id: 'x1', file_id: 'f-1', filename: 'a.txt', bytes: 5, object: 'file', type: 'text/plain' }
  ],
  'f-1__a.txt': 'Hello',
  'skills.json': [{ _id: 's1', name: 'tone', description: 'd', body: 'Short.', author: 'u1' }],
  'presets.json': [
    { _id: 'p1', presetId: 'p1', title: 'Mail', endpoint: 'openAI', promptPrefix: 'Write mails.' }
  ],
  'librechat.yaml': `version: 1.3.0
mcpServers:
  wiki:
    type: streamable-http
    url: https://wiki.example.com/mcp
    timeout: 1000
endpoints:
  custom:
    - name: Gateway
      apiKey: "\${KEY}"
      baseURL: https://ai.example.com
modelSpecs:
  enforce: true
  list:
    - name: office
      label: Office
      preset:
        endpoint: openAI
        promptPrefix: Answer about the office.
`
};

export const OPEN_WEBUI = {
  'models.json': [
    {
      id: 'desk',
      user_id: 'u1',
      base_model_id: 'model-a',
      name: 'Desk',
      params: { system: 'Be brief.', temperature: 0.2 },
      meta: {
        description: 'Helps',
        capabilities: { web_search: true },
        suggestion_prompts: [{ title: ['Say', 'hello'], content: 'Hello' }],
        knowledge: [{ id: ID, name: 'Rules', type: 'collection' }],
        toolIds: ['calc', 'server:mcp:wiki'],
        filterIds: ['clean'],
        tags: [{ name: 'office' }]
      },
      access_grants: [{ principal_type: 'group', principal_id: 'g1', permission: 'read' }],
      is_active: true,
      updated_at: 1,
      created_at: 1
    }
  ],
  'tools.json': [
    {
      id: 'calc',
      user_id: 'u1',
      name: 'Calculator',
      content: 'class Tools:\n    def add(self, a):\n        return a\n',
      specs: [{ name: 'add', description: 'Adds', parameters: { type: 'object' } }],
      meta: { description: 'Sums' },
      valves: { limit: 5 }
    }
  ],
  'functions.json': [
    {
      id: 'clean',
      user_id: 'u1',
      name: 'Cleaner',
      type: 'filter',
      content: 'class Filter:\n    pass\n',
      meta: { description: 'Cleans' },
      is_active: true,
      is_global: false,
      valves: { priority: 1 }
    }
  ],
  'prompts.json': [{ command: '/mail', user_id: 'u1', title: 'Mail', content: 'Write {{text}}' }],
  'groups.json': [{ id: 'g1', name: 'Support', permissions: null, member_count: 3 }],
  'knowledge.json': [
    {
      id: ID,
      user_id: 'u1',
      name: 'Rules',
      description: 'r',
      files: [{ id: OTHER_ID }],
      access_control: null
    }
  ],
  [`${OTHER_ID}_leave.txt`]: 'Leave'
};

export const LANGDOCK = {
  'agent.json': {
    status: 'success',
    agent: {
      id: ID,
      name: 'Desk',
      description: 'Sorts requests',
      instruction: 'Be brief.',
      model: 'gpt-5-mini',
      temperature: 0.3,
      conversationStarters: ['Hello'],
      inputType: 'STRUCTURED',
      webSearchEnabled: true,
      inputFields: [
        { type: 'SELECT', label: 'Team', slug: 'team', required: true, order: 0, options: ['A'] }
      ],
      attachments: [],
      knowledgeFolderIds: ['folder-1'],
      skillIds: [],
      subAgents: [],
      actions: [],
      createdAt: '2026-05-01T10:00:00.000Z'
    }
  }
};

export const CUSTOM_GPT = {
  'gpts.json': {
    object: 'list',
    data: [
      {
        object: 'compliance.workspace.gpt',
        id: 'g-1',
        owner_email: 'a@example.com',
        sharing: { visibility: 'workspace', permissions: { can_read: true }, recipients: [] },
        latest_config: [
          {
            id: 'gzm_cnf_1',
            name: 'Desk',
            description: 'Helps',
            instructions: 'Be brief.',
            conversation_starters: ['Hello'],
            files: [{ id: 'file-1', name: 'a.txt' }],
            tools: [
              { type: 'browser' },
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
  },
  'file-1_a.txt': 'one'
};

export const PLUGIN = {
  'p/plugin.json': {
    name: 'desk',
    version: '1.0.0',
    author: { name: 'A' },
    extensions: { 'com.openai': { interface: { displayName: 'Desk', defaultPrompt: ['Hello'] } } }
  },
  'p/mcp.json': { mcpServers: { docs: { type: 'http', url: 'https://docs.example.com/mcp' } } },
  'p/skills/desk/SKILL.md': '---\nname: desk\ndescription: d\n---\nBe brief.',
  'p/skills/desk/references/policy.txt': 'one'
};
