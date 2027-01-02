// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import { describe, it } from 'node:test';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { assertFindableIn } from './support/switchoverFindable.js';
import { openExport } from '../../shared/switchover/exportFiles.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import { copilotStudio } from '../../shared/switchover/readers/copilotStudio.js';
import { toIhub } from '../../shared/switchover/toIhub.js';
import { parseXml } from '../../shared/switchover/xml.js';

const encoder = new TextEncoder();
const bytesOf = content => (typeof content === 'string' ? encoder.encode(content) : content);

async function open(entries) {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(entries)) zip.file(path, bytesOf(content));
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return openExport([{ name: 'export.zip', bytes }], { JSZip, yaml: yaml.default ?? yaml });
}

async function convert(entries) {
  const files = await open(entries);
  assert.equal(copilotStudio.detect(files), true);
  const ledger = new Ledger();
  const assistants = copilotStudio.read(files, ledger);
  const options = {
    language: 'en',
    parse: text => files.parseYaml(text),
    appIds: new Set(),
    integrationIds: new Set()
  };
  const results = assistants.map(assistant => toIhub(assistant, ledger, options));
  assertFindableIn(files, { ledger, read: assistants, assistants: results });
  const totals = ledger.totals();
  assert.equal(totals.entered, totals.accounted, 'every value has a fate');
  const lines = ledger.lines();
  const line = what => {
    const found = lines.filter(row => row.what.startsWith(what));
    assert.equal(found.length, 1, `one line for ${what}, got ${found.length}`);
    return found[0];
  };
  return { assistants, results, totals, lines, line };
}

const BOT = 'cr_helpdesk';

const botXml = (name = 'Help desk', language = 1033) => `<bot schemaname="${BOT}">
  <authenticationmode>2</authenticationmode>
  <authenticationtrigger>1</authenticationtrigger>
  <iconbase64>aWNvbg==</iconbase64>
  <language>${language}</language>
  <name>${name}</name>
  <template>default-2.1.0</template>
</bot>`;

const configuration = (more = {}) =>
  JSON.stringify({
    $kind: 'BotConfiguration',
    settings: { GenerativeActionsEnabled: true },
    gPTSettings: { $kind: 'GPTSettings', defaultSchemaName: `${BOT}.gpt.default` },
    recognizer: { $kind: 'GenerativeAIRecognizer' },
    ...more
  });

function component(schema, type, data, { name = schema, description, parent, off, extra } = {}) {
  const folder = `botcomponents/${BOT}.${schema}`;
  return {
    [`${folder}/botcomponent.xml`]: `<botcomponent schemaname="${BOT}.${schema}">
  <componenttype>${type}</componenttype>
  ${description ? `<description>${description}</description>` : ''}
  ${extra || ''}
  <iscustomizable>0</iscustomizable>
  <name>${name}</name>
  ${parent ? `<parentbotcomponentid><schemaname>${BOT}.${parent}</schemaname></parentbotcomponentid>` : ''}
  <parentbotid><schemaname>${BOT}</schemaname></parentbotid>
  <statecode>${off ? 1 : 0}</statecode>
</botcomponent>`,
    ...(data && { [`${folder}/data`]: data })
  };
}

const GPT = `kind: GptComponentMetadata
instructions: |-
  You help colleagues with their computers.
  Answer in {System.User.Language}.
  Use {Topic.Components.Actions.'${BOT}.action.Ticket'.DisplayName} for tickets.
gptCapabilities:
  webBrowsing: true
  codeInterpreter: false
conversationStarters:
  - title: Printer
    text: My printer does not work.
aISettings:
  model:
    modelNameHint: GPT41
`;
const INSTRUCTIONS = `You help colleagues with their computers.
Answer in {System.User.Language}.
Use {Topic.Components.Actions.'${BOT}.action.Ticket'.DisplayName} for tickets.`;
/** As iHub gets them. */
const MOVED = INSTRUCTIONS.replace('{System.User.Language}', '{{locale}}');

const solution = (...parts) =>
  Object.assign(
    {
      [`bots/${BOT}/bot.xml`]: botXml(),
      [`bots/${BOT}/configuration.json`]: configuration()
    },
    component('gpt.default', 15, GPT, { name: 'Help desk', description: 'For all of IT' }),
    ...parts
  );

const customizations = inner => ({
  'customizations.xml': `<ImportExportXml xmlns:xsi="x">${inner}</ImportExportXml>`
});

describe('the XML parser', () => {
  it('reads elements, attributes, lists, text and CDATA', () => {
    const value = parseXml(
      '\uFEFF<?xml version="1.0"?><!-- note --><a b="1 &amp; 2"><c>x</c><c> y&#33; </c><d/><e k=\'v\'>t</e><f><![CDATA[<z>]]></f></a>'
    );
    assert.deepEqual(value, {
      a: { '@b': '1 & 2', c: ['x', ' y! '], d: '', e: { '@k': 'v', '#text': 't' }, f: '<z>' }
    });
  });

  it('refuses a document type, unknown entities and broken markup', () => {
    const bad = [
      '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>',
      '<a>&x;</a>',
      '<a>&amp</a>',
      '<a><b></a></b>',
      '<a>',
      '<a b="1" b="2"/>',
      '<a/><b/>',
      'text',
      '<a>&#99999999;</a>',
      '<a'.padEnd(5, ' ')
    ];
    for (const text of bad) assert.throws(() => parseXml(text), Error, text);
    assert.throws(() => parseXml('<a>'.repeat(300) + '</a>'.repeat(300)), /too deeply/);
  });

  it('keeps names of Object.prototype apart from the prototype', () => {
    const value = parseXml('<a><__proto__><x>1</x></__proto__><constructor>c</constructor></a>');
    assert.deepEqual(Object.keys(value.a), ['__proto__', 'constructor']);
    assert.equal({}.x, undefined);
  });
});

describe('Copilot Studio solutions', () => {
  it('knows its own exports and no others', async () => {
    assert.equal(copilotStudio.detect(await open(solution())), true);
    assert.equal(copilotStudio.detect(await open({ 'agent.mcs.yml': GPT })), true);
    for (const other of [
      { 'solution.xml': '<ImportExportXml/>' },
      { 'conversations.json': '[]' },
      { 'agent.yaml': 'kind: Other' }
    ]) {
      assert.equal(copilotStudio.detect(await open(other)), false);
    }
  });

  it('moves name, description, instructions and starters word for word', async () => {
    const { results, line, totals } = await convert(solution());
    const { app } = results[0];
    assert.equal(results.length, 1);
    assert.equal(app.name.en, 'Help desk');
    assert.equal(app.description.en, 'For all of IT');
    assert.equal(app.system.en, MOVED); // The tool it names is not in this export.
    assert.deepEqual(app.starterPrompts, [
      { title: { en: 'Printer' }, message: { en: 'My printer does not work.' } }
    ]);
    assert.equal(app.websearch.enabled, true);
    assert.equal(line('Instructions').outcome, 'changed');
    assert.equal(line('Code interpreter').outcome, 'info');
    assert.equal(totals.unknown, 0);
  });

  it('writes the name of a tool into the instructions and names the other placeholders', async () => {
    const { results, line } = await convert(
      solution(
        component(
          'action.Ticket',
          9,
          'kind: TaskDialog\nmodelDisplayName: Open ticket\naction:\n  kind: InvokeFlowTaskAction\n  flowId: x\n'
        )
      )
    );
    const placeholder = line('Placeholder {System.User.Language}');
    assert.equal(placeholder.outcome, 'changed');
    assert.match(placeholder.why, /\{\{locale\}\}, which iHub fills in/);
    const reference = `{Topic.Components.Actions.'${BOT}.action.Ticket'.DisplayName}`;
    assert.equal(results[0].app.system.en, MOVED.replace(reference, 'Open ticket'));
    assert.equal(line('Instructions: ').what, `Instructions: ${reference}`);
    assert.match(line('Instructions: ').why, /"Open ticket"/);
    assert.match(line('Tool "Open ticket"').why, /not in this export/);
  });

  it('reads instructions that are kept in the settings, and names pieces that are no text', async () => {
    const entries = {
      [`bots/${BOT}/bot.xml`]: botXml(),
      [`bots/${BOT}/configuration.json`]: JSON.stringify({
        agentSettings: {
          model: { series: 'Auto' },
          instructions: {
            segments: [
              { $kind: 'StaticSegment', value: 'Be kind.\n' },
              { $kind: 'ToolSegment', tool: 'abc' },
              { $kind: 'StaticSegment', value: 'Be brief.' }
            ]
          },
          web: { enableWebSearch: true },
          memory: { enabled: true }
        }
      })
    };
    const { results, line, lines } = await convert(entries);
    assert.equal(results[0].app.system.en, 'Be kind.\nBe brief.');
    assert.equal(line('Instructions').outcome, 'moved');
    assert.match(line('Piece 2 of the instructions').why, /ToolSegment/);
    const unknown = lines.filter(row => row.unknown).map(row => row.path);
    assert.ok(unknown.includes('/agentSettings/memory/enabled'));
    assert.ok(unknown.includes('/agentSettings/instructions/segments/1/tool'));
  });

  it('puts instructions for the form of answers at the end', async () => {
    const { results, lines } = await convert({
      [`bots/${BOT}/bot.xml`]: botXml(),
      ...component(
        'gpt.default',
        15,
        'instructions: Help.\nkind: GptComponentMetadata\nresponseInstructions: Use lists.'
      )
    });
    assert.equal(results[0].app.system.en, 'Help.\n\nUse lists.');
    assert.equal(lines.find(row => row.what === 'Instructions').outcome, 'changed');
  });

  it('says when an agent may not use general knowledge or answers by topics only', async () => {
    const { line } = await convert({
      ...solution(),
      [`bots/${BOT}/configuration.json`]: configuration({
        settings: { GenerativeActionsEnabled: false, WorkIqAddedByDefault: true, NewSwitch: true },
        aISettings: { useModelKnowledge: false, isFileAnalysisEnabled: true },
        channels: [{ channelId: 'MsTeams' }]
      })
    });
    assert.equal(line('Answers from its own sources only').outcome, 'lost');
    assert.equal(line('Answers by topics only').outcome, 'changed');
    assert.equal(line('Work IQ').outcome, 'lost');
    assert.equal(line('Published to Microsoft Teams').outcome, 'manual');
    assert.equal(line('People can attach files').outcome, 'moved');
    assert.equal(line('settings › NewSwitch').unknown, true);
  });

  it('reports a made-up field and a made-up kind as not recognised', async () => {
    const { lines, totals } = await convert(
      solution(
        component('gpt.default', 15, `${GPT}moodRing: purple\n`),
        component('novelty.One', 77, 'kind: NoveltyConfiguration\nlevel: 3\n', { name: 'Novelty' })
      )
    );
    const unknown = lines.filter(row => row.unknown).map(row => row.preview);
    assert.ok(unknown.includes('purple'));
    assert.ok(unknown.includes('NoveltyConfiguration'));
    assert.ok(unknown.includes('Novelty'));
    assert.ok(totals.unknown >= 4);
  });

  it('moves uploaded files and reports one without content, a damaged and a switched-off part', async () => {
    const pdf = encoder.encode('%PDF-1.7 prices');
    const attachment = name => ({
      name,
      extra: `<filedata mimetype="application/pdf">${encodeURIComponent(name)}</filedata>`
    });
    const { results, line } = await convert(
      solution(
        component('component.a', 14, null, attachment('Price list.pdf')),
        { [`botcomponents/${BOT}.component.a/filedata/Price%20list.pdf`]: pdf },
        component('component.b', 14, null, attachment('Gone.pdf')),
        component('topic.Broken', 9, 'kind: [AdaptiveDialog', { name: 'Broken' }),
        component('topic.Old', 9, 'kind: AdaptiveDialog\nbeginDialog: {kind: OnRedirect}', {
          name: 'Old',
          off: true
        })
      )
    );
    assert.deepEqual(
      results[0].project.files.map(({ name, bytes }) => [name, [...bytes]]),
      [['Price list.pdf', [...pdf]]]
    );
    assert.equal(line('File Price list.pdf').outcome, 'moved');
    assert.equal(line('File Gone.pdf').outcome, 'lost');
    const broken = line('Topic "Broken"');
    assert.equal(broken.assistant, BOT);
    assert.equal(broken.preview, 'kind: [AdaptiveDialog');
    assert.equal(line('Topic "Old"').why, 'Switched off.');
  });

  it('lists knowledge: pages move, SharePoint, Dataverse and unknown sources do not', async () => {
    const source = body => `kind: KnowledgeSourceConfiguration\nsource:\n  ${body}\n`;
    const { results, line, lines } = await convert(
      solution(
        component(
          'knowledge.web',
          16,
          source('kind: PublicSiteSearchSource\n  site: https://example.com/help'),
          {
            name: 'Help pages',
            description: 'Use for printers'
          }
        ),
        component(
          'knowledge.sp',
          16,
          source('kind: SharePointSearchSource\n  site: https://x.sharepoint.com/')
        ),
        component(
          'knowledge.dv',
          16,
          source('kind: DataverseStructuredSearchSource\n  skillConfiguration: S1')
        ),
        component('knowledge.new', 16, source('kind: TelepathySource\n  mind: open')),
        {
          'dvtablesearchs/1/dvtablesearch.xml':
            '<dvtablesearch dvtablesearchid="A1"><name>S1</name></dvtablesearch>',
          'dvtablesearchentities/2/dvtablesearchentity.xml':
            '<dvtablesearchentity><dvtablesearch><dvtablesearchid>a1</dvtablesearchid></dvtablesearch><entitylogicalname>account</entitylogicalname></dvtablesearchentity>'
        }
      )
    );
    assert.equal(results[0].project.links[0].url, 'https://example.com/help');
    assert.equal(line('Pages below https://example.com/help').outcome, 'manual');
    assert.equal(line('Knowledge "Help pages": when').outcome, 'lost');
    assert.equal(line('SharePoint: https://x.sharepoint.com/').outcome, 'lost');
    assert.equal(line('Dataverse tables: account').outcome, 'lost');
    assert.ok(lines.some(row => row.unknown && row.preview === 'TelepathySource'));
  });
});

describe('Copilot Studio topics', () => {
  const THANKS = answer => `kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  id: main
  intent:
    displayName: Thank you
    includeInOnSelectIntent: false
    triggerQueries: [thanks, thank you, thanks so much, ty]
  actions:
    - kind: SendActivity
      id: abc
      activity: ${answer}
`;

  it('treats a standard topic as no loss, and any other as one', async () => {
    const { line } = await convert(
      solution(
        component('topic.ThankYou', 9, THANKS("You're welcome."), { name: 'Thank you' }),
        component('topic.Hours', 9, THANKS('We are open from 9 to 5.'), { name: 'Opening hours' })
      )
    );
    assert.equal(line('Standard topics, unchanged: Thank you').outcome, 'info');
    const hours = line('Topic "Opening hours" (when someone writes "thanks" or 3 similar)');
    assert.equal(hours.outcome, 'lost');
    assert.match(hours.why, /fixed answers/);
  });

  it('names standard topics in another language together, not those of the customer', async () => {
    const { line } = await convert({
      ...solution(
        component('topic.ThankYou', 9, THANKS('Gern geschehen.'), { name: 'Danke' }),
        component('topic.Hours', 9, THANKS('Wir haben von 9 bis 17 Uhr offen.'), { name: 'Zeiten' })
      ),
      [`bots/${BOT}/bot.xml`]: botXml('Hilfe', 1031)
    });
    const standard = line('Standard topics in the language of the agent');
    assert.equal(standard.outcome, 'info');
    assert.equal(standard.what.endsWith(': Danke'), true);
    assert.equal(line('Topic "Zeiten"').outcome, 'lost');
  });

  it('asks to read a French standard topic that can hold facts, also under another name', async () => {
    const escalate = `kind: AdaptiveDialog
startBehavior: CancelOtherTopics
beginDialog:
  kind: OnEscalate
  id: main
  intent:
    displayName: Escalader
    includeInOnSelectIntent: false
    triggerQueries: [Parler à un agent]
  actions:
    - kind: SendActivity
      id: a
      conversationOutcome: Escalated
      activity: Demandez à Camille.
`;
    const { line } = await convert({
      ...solution(
        component('topic.Escalader', 9, escalate, { name: 'Escalader' }),
        component('topic.ThankYou', 9, THANKS('Appelez le 1234.'), { name: 'Merci' })
      ),
      [`bots/${BOT}/bot.xml`]: botXml('Aide', 1036)
    });
    const read = line('Standard topics whose text you should read: Escalader, Merci');
    assert.equal(read.outcome, 'manual');
  });

  it('turns a start topic into the greeting and its buttons into starters', async () => {
    const { results, line } = await convert(
      solution(
        component(
          'topic.ConversationStart',
          9,
          `kind: AdaptiveDialog
beginDialog:
  kind: OnConversationStart
  id: main
  actions:
    - kind: SendActivity
      id: x
      activity:
        text: [Welcome to the help desk.]
        quickReplies:
          - kind: MessageBack
            text: Reset my password
    - kind: SetVariable
      variable: Global.x
      value: 1
`,
          { name: 'Conversation Start' }
        )
      )
    );
    const { app } = results[0];
    assert.equal(app.greeting.en.subtitle, 'Welcome to the help desk.');
    assert.equal(app.starterPrompts[1].message.en, 'Reset my password');
    assert.equal(line('Greeting').outcome, 'moved');
    assert.equal(line('Topic "Conversation Start", all but its text').outcome, 'lost');
  });

  it('reports instructions inside a topic on their own, and a topic that is missing', async () => {
    const { line } = await convert(
      solution(
        component(
          'topic.Search',
          9,
          `kind: AdaptiveDialog
beginDialog:
  kind: OnUnknownIntent
  actions:
    - kind: SearchAndSummarizeContent
      additionalInstructions: Talk like a pirate.
    - kind: BeginDialog
      dialog: ${BOT}.topic.Gone
`,
          { name: 'Search' }
        )
      )
    );
    assert.equal(line('Instructions inside topic "Search"').preview, 'Talk like a pirate.');
    assert.equal(line('Topic "Search" (when nothing else fits the question)').outcome, 'lost');
    assert.match(line(`Topic ${BOT}.topic.Gone`).why, /does not hold it/);
  });
});

describe('Copilot Studio tools', () => {
  const CONNECTOR = customizations(`
    <Connectors><Connector>
      <connectorid>c-1</connectorid><displayname>Tickets</displayname><name>new_5Ftickets</name>
      <openapidefinition>/Connector/tickets_openapidefinition.json</openapidefinition>
      <connectionparameters>/Connector/tickets_connectionparameters.json</connectionparameters>
      <policytemplateinstances>/Connector/tickets_policy.json</policytemplateinstances>
    </Connector></Connectors>
    <connectionreferences><connectionreference connectionreferencelogicalname="${BOT}.ref">
      <connectorid>/providers/Microsoft.PowerApps/apis/shared_new-5ftickets-5fee</connectorid>
      <customconnectorid><connectorid>{C-1}</connectorid></customconnectorid>
    </connectionreference></connectionreferences>`);
  const taskOf = (action, more = '') => `kind: TaskDialog
modelDisplayName: Tickets tool
modelDescription: Look up a ticket by number
${more}action:
  connectionReference: ${BOT}.ref
  connectionProperties:
    mode: Invoker
${action}`;

  it('moves the address of an MCP server', async () => {
    const { results, line, totals } = await convert(
      solution(CONNECTOR, {
        ...component(
          'topic.mcp',
          9,
          taskOf(
            '  kind: InvokeExternalAgentTaskAction\n  operationDetails:\n    kind: ModelContextProtocolMetadata\n    operationId: Go\n    tools:\n      kind: UseSpecificTools\n      tools: [find]\n'
          )
        ),
        'Connector/tickets_connectionparameters.json': '{}',
        'Connector/tickets_policy.json': '[]',
        'Connector/tickets_openapidefinition.json': JSON.stringify({
          swagger: '2.0',
          info: { title: 'Tickets' },
          host: 'mcp.example.com',
          basePath: '/v1/',
          schemes: ['https'],
          paths: {
            '/mcp': { post: { operationId: 'Go', 'x-ms-agentic-protocol': 'mcp-streamable-1.0' } }
          }
        })
      })
    );
    const [integration] = results[0].integrations;
    assert.equal(integration.mcp.url, 'https://mcp.example.com/v1/mcp');
    assert.equal(line('MCP server "Tickets tool": chosen tools only').outcome, 'manual');
    assert.match(line('MCP server "Tickets tool": chosen tools only').why, /find/);
    assert.equal(line('MCP server "Tickets tool": when to use it').outcome, 'lost');
    assert.equal(totals.unknown, 0);
  });

  it('rewrites a custom connector as OpenAPI 3 with only the operations the agent used', async () => {
    const { results, line, lines, totals } = await convert(
      solution(CONNECTOR, {
        ...component(
          'action.Ticket',
          9,
          taskOf(
            '  kind: InvokeConnectorTaskAction\n  operationId: GetTicket\n',
            `inputs:
  - kind: ManualTaskInput
    propertyName: lang
    value: de
  - kind: ManualTaskInput
    propertyName: api_key
    value: s3cr3t
  - kind: AutomaticTaskInput
    propertyName: id
    description: The number, such as T-1
`
          )
        ),
        'Connector/tickets_connectionparameters.json': '{"api_key":{"type":"securestring"}}',
        'Connector/tickets_policy.json': '[]',
        'Connector/tickets_openapidefinition.json': JSON.stringify({
          swagger: '2.0',
          info: { title: 'Tickets', version: '1' },
          host: 'api.example.com',
          basePath: '/v1',
          schemes: ['https'],
          definitions: { Ticket: { type: 'object', properties: { id: { type: 'string' } } } },
          securityDefinitions: { key: { type: 'apiKey', in: 'header', name: 'X-Key' } },
          paths: {
            '/tickets/{id}': {
              parameters: [{ name: 'id', in: 'path', type: 'string', required: true }],
              post: {
                operationId: 'GetTicket',
                parameters: [
                  { name: 'lang', in: 'query', type: 'string' },
                  { name: 'body', in: 'body', schema: { $ref: '#/definitions/Ticket' } }
                ],
                responses: { 200: { schema: { $ref: '#/definitions/Ticket' } } }
              },
              delete: { operationId: 'DeleteTicket', responses: {} }
            }
          }
        })
      })
    );
    const [integration] = results[0].integrations;
    const { document } = integration.openapi;
    assert.equal(document.servers[0].url, 'https://api.example.com/v1');
    assert.deepEqual(
      integration.actions.map(action => action.operationId),
      ['GetTicket']
    );
    const operation = document.paths['/tickets/{id}'].post;
    assert.equal(operation.description, 'Look up a ticket by number');
    assert.deepEqual(operation.parameters, [
      {
        name: 'id',
        in: 'path',
        description: 'The number, such as T-1',
        required: true,
        schema: { type: 'string' }
      },
      { name: 'lang', in: 'query', schema: { type: 'string', default: 'de', enum: ['de'] } }
    ]);
    assert.deepEqual(operation.requestBody.content['application/json'].schema, {
      $ref: '#/components/schemas/Ticket'
    });
    assert.deepEqual(integration.auth, {
      mode: 'service-account',
      kind: 'header',
      header: 'X-Key'
    });
    assert.equal(
      lines.some(row => /OpenAPI 3.*the one operation/.test(row.why) && row.outcome === 'changed'),
      true
    );
    assert.equal(line('Connector "Tickets": operations no agent used').outcome, 'info');
    assert.equal(line('Tool "Tickets tool", input "api_key"').preview, '••••');
    assert.equal(JSON.stringify(document).includes('s3cr3t'), false);
    assert.equal(totals.unknown, 0);
  });

  it('names the Microsoft connector or flow a tool ran on, and hides what a flow holds', async () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const { line } = await convert(
      solution(
        customizations(`<connectionreferences><connectionreference connectionreferencelogicalname="${BOT}.ref">
          <connectorid>/providers/Microsoft.PowerApps/apis/shared_msnweather</connectorid>
        </connectionreference></connectionreferences>`),
        component(
          'action.w',
          9,
          taskOf('  kind: InvokeConnectorTaskAction\n  operationId: Today\n')
        ),
        component(
          'action.f',
          9,
          `kind: TaskDialog\nmodelDisplayName: Mail\naction:\n  kind: InvokeFlowTaskAction\n  flowId: ${id}\n`
        ),
        {
          [`Workflows/SendMail-${id.toUpperCase()}.json`]: JSON.stringify({
            properties: { definition: { actions: { Send_mail: { inputs: { key: 'hush' } } } } }
          })
        }
      )
    );
    assert.match(line('Tool "Tickets tool"').why, /"msnweather" \(Today\)/);
    assert.match(line('Tool "Mail"').why, /SendMail/);
    assert.match(line('Flow "SendMail"').why, /Send mail/);
    assert.equal(line('Flow "SendMail"').preview, '••••');
  });

  it('makes child agents apps of their own, with their own tools', async () => {
    const { results, line } = await convert(
      solution(
        component(
          'agent.Mail',
          9,
          'kind: AgentDialog\nbeginDialog:\n  kind: OnToolSelected\n  description: Writes mails\nsettings:\n  instructions: Write politely.\n',
          { name: 'Mail writer' }
        ),
        component('action.x', 9, 'kind: TaskDialog\naction:\n  kind: InvokeSkillTaskAction\n', {
          name: 'Send',
          parent: 'agent.Mail'
        }),
        component(
          'action.other',
          9,
          'kind: TaskDialog\naction:\n  kind: InvokeConnectedAgentTaskAction\n  botSchemaName: cr_elsewhere\n',
          {
            name: 'Elsewhere'
          }
        )
      )
    );
    const child = results.find(result => result.app.name.en === 'Mail writer');
    assert.equal(child.app.system.en, 'Write politely.');
    assert.equal(child.app.description.en, 'Writes mails');
    assert.match(line('Child agent "Mail writer"').why, /app of its own/);
    assert.equal(line('Tool "Send"').assistant, child.key);
    assert.match(line('Other agent "Elsewhere"').why, /not in this export/);
  });

  it('makes an AI Builder prompt an app with a form', async () => {
    const prompt = {
      version: 'GptDynamicPrompt-2',
      prompt: [
        { type: 'literal', text: 'Summarise: ' },
        { type: 'inputVariable', id: 'The_20text' }
      ],
      definitions: {
        inputs: [{ id: 'The_20text', text: 'The text' }],
        output: { formats: ['text'] }
      },
      modelParameters: { modelType: 'gpt-4', gptParameters: { temperature: 0 } }
    };
    const { results, line } = await convert(
      solution(
        customizations(`<AIModels><AIModel><msdyn_aimodelid>{P-1}</msdyn_aimodelid><msdyn_name>Summary</msdyn_name>
          <AIConfigurations><AIConfiguration><msdyn_customconfiguration>${JSON.stringify(prompt)}</msdyn_customconfiguration></AIConfiguration></AIConfigurations>
        </AIModel></AIModels>`),
        component(
          'action.p',
          9,
          'kind: TaskDialog\naction:\n  kind: InvokeAIBuilderModelTaskAction\n  aIModelId: p-1\n',
          { name: 'Sum up' }
        )
      )
    );
    const { app } = results.find(result => result.app.name.en === 'Summary');
    assert.equal(app.system.en, 'Summarise: {{The_20text}}');
    assert.equal(app.variables[0].name, 'The_20text');
    assert.equal(app.startForm.enabled, true);
    assert.equal(line('Text of the prompt').outcome, 'moved');
    assert.match(line('Tool "Sum up"').why, /app of its own/);
  });

  it('lists settings without their values, tables and parts of other solutions', async () => {
    const { line, lines } = await convert(
      solution(
        customizations('<Entities><Entity><Name>x</Name></Entity></Entities><Novel>1</Novel>'),
        {
          'solution.xml':
            '<ImportExportXml><SolutionManifest><MissingDependencies><MissingDependency><Required displayName="Account"/></MissingDependency></MissingDependencies></SolutionManifest></ImportExportXml>',
          'environmentvariabledefinitions/k/environmentvariabledefinition.xml':
            '<environmentvariabledefinition schemaname="k"><defaultvalue>hush</defaultvalue><displayname default="Key"/></environmentvariabledefinition>'
        }
      )
    );
    const setting = lines.find(row => row.what === 'Setting "Key"');
    assert.equal(setting.outcome, 'lost');
    assert.equal(setting.preview, '••••');
    assert.equal(line('Table "x"').outcome, 'lost');
    assert.match(line('Parts the solution needs').what, /Account/);
    assert.equal(line('ImportExportXml › Novel').unknown, true);
  });
});

describe('Copilot Studio workspaces', () => {
  it('reads agent, child agent, tools, topics and downloaded files from a folder', async () => {
    const file = encoder.encode('Prices');
    const { results, line, lines } = await convert({
      'Desk/settings.mcs.yml': `displayName: Desk\nschemaName: ${BOT}\naccessControlPolicy: Any\nauthenticationMode: None\nconfiguration:\n  recognizer:\n    kind: GenerativeAIRecognizer\n`,
      'Desk/agent.mcs.yml': `mcs.metadata:\n  componentName: Desk\n  description: For IT\n${GPT}`,
      'Desk/topics/Hours.mcs.yml':
        '# Name: Opening hours\nkind: AdaptiveDialog\nbeginDialog:\n  kind: OnRedirect\n  actions: []\n',
      'Desk/agents/Mail/agent.mcs.yml':
        'mcs.metadata:\n  componentName: Mail writer\nkind: AgentDialog\nbeginDialog:\n  kind: OnToolSelected\nsettings:\n  instructions: Write politely.\n',
      'Desk/agents/Mail/actions/Send.mcs.yml':
        'kind: TaskDialog\naction:\n  kind: InvokeConnectorTaskAction\n  connectionReference: x.shared_office365.1\n',
      'Desk/knowledge/files/prices.txt': file,
      'Desk/.mcs/conn.json': '{"AccountEmail":"nobody@example.com"}',
      'Desk/notes.txt': 'mine'
    });
    const desk = results.find(result => result.app.name.en === 'Desk');
    assert.equal(results.length, 2);
    assert.equal(desk.app.system.en, MOVED);
    assert.equal(desk.app.description.en, 'For IT');
    assert.equal(desk.project.files[0].name, 'prices.txt');
    assert.match(line('Sign-in and access').why, /no sign-in, everyone/);
    assert.equal(line('Topic "Opening hours"').outcome, 'lost');
    const tool = line('Tool "Send"');
    assert.match(tool.why, /"office365"/);
    assert.equal(tool.assistant, results.find(result => result !== desk).key);
    assert.deepEqual(
      lines.filter(row => row.unknown).map(row => row.file),
      ['Desk/notes.txt']
    );
  });
});

describe('Copilot Studio: lines an administrator can use', () => {
  const upload = async contents => {
    const files = await openExport(
      Object.entries(contents).map(([name, content]) => ({ name, bytes: bytesOf(content) })),
      { JSZip, yaml: yaml.default ?? yaml }
    );
    const ledger = new Ledger();
    const assistants = copilotStudio.read(files, ledger);
    const options = {
      language: 'en',
      parse: text => files.parseYaml(text),
      appIds: new Set(),
      integrationIds: new Set()
    };
    const results = assistants.map(assistant => toIhub(assistant, ledger, options));
    assert.equal(ledger.totals().entered, ledger.totals().accounted);
    return { results, lines: ledger.lines() };
  };

  it('says whose an unknown setting is, in the settings and in a part', async () => {
    const { lines } = await convert({
      ...solution(component('gpt.default', 15, `${GPT}moodRing: purple\n`)),
      [`bots/${BOT}/configuration.json`]: configuration({ settings: { NewSwitch: true } })
    });
    assert.deepEqual(
      lines.filter(row => row.unknown).map(({ assistant, what }) => [assistant, what]),
      [
        [BOT, 'settings › NewSwitch'],
        [BOT, 'moodRing']
      ]
    );
  });

  it('takes a file the solution only names from beside it', async () => {
    const parts = solution(
      component('component.a', 14, null, {
        name: 'Price list.pdf',
        extra: '<filedata mimetype="application/pdf">Price%20list.pdf</filedata>'
      })
    );
    const pdf = encoder.encode('%PDF-1.7 prices');
    const { results, lines } = await upload({ ...parts, 'Price list (1).pdf': pdf });
    assert.equal(results[0].project.files.length, 1);
    const line = lines.find(row => row.what === 'File Price list.pdf');
    assert.equal(line.outcome, 'changed');
    assert.match(line.why, /only names this file/);
    const unclear = await upload({ ...parts, 'a/Price list.pdf': pdf, 'b/Price list.pdf': pdf });
    assert.equal(unclear.results[0].project, null);
    assert.ok(unclear.lines.some(({ why }) => /several with this name/.test(why)));
  });

  it('says so when one agent is in the upload twice', async () => {
    const { results, lines } = await upload({
      ...Object.fromEntries(Object.entries(solution()).map(([k, v]) => [`solution/${k}`, v])),
      'clone/settings.mcs.yml': `displayName: Help desk\nschemaName: ${BOT}\n`,
      'clone/agent.mcs.yml': GPT
    });
    assert.equal(results.length, 2);
    assert.equal(lines.filter(row => row.what === 'The same agent more than once').length, 2);
  });

  it('names the groups that may use an agent', async () => {
    const { line } = await convert({
      ...solution(),
      [`bots/${BOT}/bot.xml`]: botXml().replace(
        '</bot>',
        '<accesscontrolpolicy>GroupMembership</accesscontrolpolicy><authorizedsecuritygroupids>aaaa-1</authorizedsecuritygroupids></bot>'
      )
    });
    assert.match(line('Sign-in and access').why, /chosen groups, Microsoft Entra groups aaaa-1/);
  });

  it('does not say that a group of files has no content in the export', async () => {
    const { line } = await convert(
      solution(
        component(
          'knowledge.group',
          16,
          'kind: KnowledgeSourceConfiguration\nsource:\n  kind: FileGroupKnowledgeSource\n  instructions: Use for prices only.\n',
          { name: 'Prices' }
        )
      )
    );
    assert.equal(
      line('Knowledge "Prices": instructions for these files').preview,
      'Use for prices only.'
    );
  });

  it('lists the OAuth settings of a connector, for every agent that uses it', async () => {
    const other = value =>
      Object.fromEntries(
        Object.entries(value).map(([key, content]) => [
          key.replaceAll(BOT, 'cr_second'),
          typeof content === 'string' ? content.replaceAll(BOT, 'cr_second') : content
        ])
      );
    const tool = component(
      'action.Ticket',
      9,
      `kind: TaskDialog\nmodelDisplayName: Tickets\naction:\n  kind: InvokeConnectorTaskAction\n  operationId: GetTicket\n  connectionReference: ref\n`
    );
    const { results, lines } = await convert({
      ...solution(tool),
      ...other(solution(tool)),
      ...customizations(`<Connectors><Connector>
        <connectorid>c-1</connectorid><displayname>Tickets</displayname><name>new_5Ftickets</name>
        <openapidefinition>/Connector/t_openapidefinition.json</openapidefinition>
        <connectionparameters>/Connector/t_connectionparameters.json</connectionparameters>
      </Connector></Connectors>
      <connectionreferences><connectionreference connectionreferencelogicalname="ref">
        <customconnectorid><connectorid>{C-1}</connectorid></customconnectorid>
      </connectionreference></connectionreferences>`),
      'Connector/t_openapidefinition.json': JSON.stringify({
        swagger: '2.0',
        info: { title: 'Tickets', version: '1' },
        host: 'api.example.com',
        schemes: ['https'],
        securityDefinitions: {
          login: {
            type: 'oauth2',
            flow: 'accessCode',
            authorizationUrl: 'https://login.example.com/authorize',
            tokenUrl: 'https://login.example.com/token',
            scopes: { 'tickets.read': 'Read tickets' }
          }
        },
        paths: { '/tickets': { get: { operationId: 'GetTicket', responses: {} } } }
      }),
      'Connector/t_connectionparameters.json': JSON.stringify({
        token: { type: 'oauthSetting', oAuthSettings: { clientId: 'app-1', scopes: ['openid'] } }
      })
    });
    assert.equal(results.length, 2);
    const settings = lines.filter(row => row.what === 'Sign-in of Tickets: OAuth settings');
    assert.equal(settings.length, 2);
    for (const part of [
      'https://login.example.com/authorize',
      'https://login.example.com/token',
      'tickets.read',
      'openid',
      'app-1'
    ]) {
      assert.ok(settings[0].why.includes(part), `${part}: ${settings[0].why}`);
    }
    const owners = lines.filter(row => row.what === 'Sign-in of Tickets').map(row => row.assistant);
    assert.deepEqual([...new Set(owners)].sort(), [BOT, 'cr_second'].sort());
  });
});
