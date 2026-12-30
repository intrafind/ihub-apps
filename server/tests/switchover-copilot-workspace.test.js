// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Copilot Studio: the folder layout of 2026, damaged files, and files an export only names. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import './support/switchoverTexts.js';
import { convert } from './support/switchoverConvert.js';

const BOT = 'cr_desk';
const GUID = '11111111-2222-3333-4444-555555555555';
const SHOWN = /[^\s•…,]/;

/** Converts, and finds the one line with a title, or whose title starts with a text. */
async function read(contents) {
  const result = await convert(contents);
  const line = what => {
    const exact = result.report.filter(row => row.what === what);
    const found = exact.length > 0 ? exact : result.report.filter(row => row.what.startsWith(what));
    assert.equal(found.length, 1, `one line for ${what}, got ${found.length}`);
    return found[0];
  };
  const values = what => line(what).parts.map(({ value }) => value);
  return { ...result, line, values };
}

const folder = (parts = {}) => ({
  'agent.sync.yaml': 'layoutVersion: 1\n',
  'settings.mcs.yml': `displayName: Desk\nschemaName: ${BOT}\nconfiguration:\n  agentSettings:\n    instructions:\n      segments:\n        - kind: StaticSegment\n          value: Be brief.\n`,
  ...parts
});

const CONNECTOR = `connectors/new_5Frooms-${GUID}`;
const rooms = (more = {}) => ({
  [`${CONNECTOR}/metadata.yml`]: `\uFEFF${JSON.stringify({
    connectorid: GUID,
    name: 'new_5Frooms',
    displayname: 'Rooms',
    connectorinternalid: 'shared_new-5frooms-5f2c520b',
    statecode: 0
  })}`,
  [`${CONNECTOR}/openapidefinition.json`]: {
    swagger: '2.0',
    info: { title: 'Rooms', version: '1' },
    host: 'rooms.example.com',
    basePath: '/v1',
    schemes: ['https'],
    paths: {
      '/book': { post: { operationId: 'Book', responses: {} } },
      '/drop': { post: { operationId: 'Drop', responses: {} } }
    },
    securityDefinitions: { key: { type: 'apiKey', in: 'header', name: 'X-Rooms' } }
  },
  [`${CONNECTOR}/connectionparameters.json`]: { api_key: { type: 'securestring' } },
  [`${CONNECTOR}/policytemplateinstances.json`]: [
    { templateId: 'setheader', parameters: { 'x-ms-apimTemplateParameter.name': 'X-Team' } }
  ],
  [`${CONNECTOR}/iconblob.png`]: new Uint8Array([137, 80, 78, 71]),
  ...more
});
const BOOK_TOOL = `mcs.metadata:
  componentName: Book a room
  description: Books rooms
kind: ConnectorTool
connectionReference: ${BOT}.cr.rooms
connectorId: /providers/Microsoft.PowerApps/apis/shared_new-5frooms-5f2c520b
operationId: Book
`;

describe('Copilot Studio folders with behaviors, capabilities and infrastructure', () => {
  it('makes an integration from the folder of a connector', async () => {
    const { assistants, report, line } = await read(
      folder({ ...rooms(), 'capabilities/tools/Book.mcs.yml': BOOK_TOOL })
    );
    const [{ integrations }] = assistants;
    assert.equal(integrations.length, 1);
    const [{ auth, openapi }] = integrations;
    assert.equal(auth.header, 'X-Rooms');
    assert.deepEqual(Object.keys(openapi.document.paths), ['/book']);
    assert.equal(openapi.document.servers[0].url, 'https://rooms.example.com/v1');
    assert.match(line('Connector "Rooms": rules').why, /rewrote requests/);
    assert.equal(line('Connector "Rooms": operations no agent used').outcome, 'info');
    assert.equal(report.filter(({ unknown }) => unknown).length, 0);
    assert.ok(!report.some(({ why }) => /never the description of a custom/.test(why)));
  });

  it('still says that a folder without connectors lacks them', async () => {
    const { report } = await read(folder());
    assert.ok(report.some(({ why }) => /never the description of a custom/.test(why)));
  });

  it('reads a skill with its text and files, and one without settings', async () => {
    const skill = '---\nname: refunds\ndescription: Refunds\n---\nAsk for the number.';
    const { assistants, report, line } = await read(
      folder({
        'behaviors/refunds/skill.mcs.yml': `mcs.metadata:\n  componentName: Refunds\n  schemaName: ${BOT}.skill.refunds_x\nkind: InlineAgentSkill\n`,
        'behaviors/refunds/SKILL.md': skill,
        'behaviors/refunds/references/limits.md': 'Up to 50.',
        'behaviors/refunds/references/limits.md.mcs.yml':
          'mcs.metadata:\n  componentName: references/limits.md\n',
        'behaviors/refunds/scripts/check.py': 'print(1)',
        'behaviors/plain/SKILL.md': skill
      })
    );
    const names = assistants[0].project.files.map(({ name }) => name);
    assert.deepEqual(names.sort(), [
      'Refunds - check.py',
      'Refunds - limits.md',
      'Refunds.md',
      'plain.md'
    ]);
    assert.equal(line('Skill "Refunds": file limits.md').assistant, BOT);
    assert.ok(!report.some(({ why }) => /does not hold its text|names this file/.test(why)));
    assert.equal(report.filter(({ unknown }) => unknown).length, 0);
  });

  it('reads the names of connections, a flow, a tool that runs it, and a prompt', async () => {
    const { assistants, line, values, report } = await read(
      folder({
        [`infrastructure/connections/${BOT}.cr.mail.sync.yaml`]: `connectionReferences:\n  - connectionReferenceLogicalName: ${BOT}.cr.mail\n    connectorId: /providers/Microsoft.PowerApps/apis/shared_office365\n`,
        'capabilities/tools/Mail.mcs.yml': `kind: ConnectorTool\nconnectionReference: ${BOT}.cr.mail\noperationId: Send\n`,
        'capabilities/tools/Flow.mcs.yml': `mcs.metadata:\n  componentName: Nightly\nkind: WorkflowTool\nworkflowId: ${GUID}\ntoolInputs:\n  - name: text\n    displayName: Text\ntoolOutputs:\n  - name: number\nconnectionProperties:\n  mode: Invoker\n`,
        [`workflows/Nightly-${GUID}/metadata.yml`]: `workflowId: ${GUID}\nname: Nightly run\nstateCode: 0\n`,
        [`workflows/Nightly-${GUID}/workflow.json`]: {
          properties: {
            definition: {
              actions: {
                Call_service: {
                  type: 'Http',
                  inputs: {
                    uri: 'https://api.example.com/run',
                    statusCode: 200,
                    headers: { 'x-team': 'hush-hush', 'Content-Type': 'application/json' },
                    authentication: { type: 'Basic', username: 'bob', password: 'hush-hush' }
                  }
                }
              }
            }
          }
        },
        [`prompts/Sum-${GUID}/metadata.yml`]: `aIModelId: ${GUID}\nname: Sum up\n`,
        [`prompts/Sum-${GUID}/prompt.json`]: {
          name: 'Sum up',
          instruction: 'Sum up {{my text}}.',
          model: 'gpt-41-mini',
          inputs: [{ id: 'my text', text: 'Text', type: 'text' }],
          output: {
            formats: ['json'],
            jsonSchema: { a: { type: 'string' }, b: { type: 'number' } }
          }
        }
      })
    );
    assert.match(line('Tool "Mail"').why, /"office365" \(Send\)/);
    assert.match(line('Tool "Nightly"').why, /ran the Power Automate flow "Nightly run"/);
    const flow = line('Flow "Nightly run"');
    assert.match(flow.why, /Call service.*switched off/);
    const shown = values('Flow "Nightly run"');
    for (const value of ['https://api.example.com/run', 'application/json']) {
      assert.ok(
        shown.some(one => one === value),
        value
      );
    }
    assert.ok(!JSON.stringify(report).includes('hush-hush'));
    const prompt = assistants.find(({ name }) => name === 'Sum up');
    assert.equal(prompt.app.system.en, 'Sum up {{my_text}}.');
    assert.equal(line('Text of the prompt').outcome, 'changed');
    assert.equal(line('Fields of the answer').parts.length, 2);
    assert.equal(report.filter(({ unknown }) => unknown).length, 0);
  });

  it('shows the remarks of a file that holds nothing else', async () => {
    const { line } = await read(
      folder({ 'capabilities/knowledge/Old.mcs.yml': '# Name: Old\n# Kept for later\n' })
    );
    const row = line('File capabilities/knowledge/Old.mcs.yml');
    assert.match(row.why, /only remarks and no settings/);
    assert.match(row.preview, /Kept for later/);
  });
});

const classic = (parts = {}) => ({
  'settings.mcs.yml': `displayName: Desk\nschemaName: ${BOT}\n`,
  'agent.mcs.yml': 'kind: GptComponentMetadata\ninstructions: Be brief.\n',
  ...parts
});

describe('Copilot Studio files that are damaged', () => {
  it('reads instructions whose lines lost their indent, and says so', async () => {
    const { assistants, line } = await read(
      classic({
        'agent.mcs.yml':
          'instructions: |\nYou are the desk.\n\n# Tone\n- Be brief.\nNote: never guess.\nkind: GptComponentMetadata\n'
      })
    );
    assert.equal(
      assistants[0].app.system.en,
      'You are the desk.\n\n# Tone\n- Be brief.\nNote: never guess.\n'
    );
    const row = line('Instructions');
    assert.equal(row.outcome, 'manual');
    assert.match(row.why, /damaged.*up to the field "kind".*Compare/);
  });

  it('reads the instructions of a child agent the same way', async () => {
    const { assistants } = await read(
      classic({
        'agents/Mail/agent.mcs.yml':
          'kind: AgentDialog\nsettings:\n  instructions: |\nWrite politely.\n\nSign as Desk.\nbeginDialog:\n  kind: OnToolSelected\n'
      })
    );
    assert.match(assistants[1].app.system.en, /^Write politely\.\n\nSign as Desk\./);
  });

  it('leaves a text alone whose end is not clear, and shows it', async () => {
    const { assistants, report } = await read(
      classic({
        'agent.mcs.yml': 'instructions: |\nHello.\ndescription: x\nkind: GptComponentMetadata\n'
      })
    );
    assert.equal(assistants[0].app.system, undefined);
    const row = report.find(({ why }) => /cannot read how this file/.test(why));
    assert.equal(row.what, 'Instructions');
    assert.ok([row.preview, ...row.parts.map(({ value }) => value)].join('').includes('Hello.'));
  });

  it('reads a field and a value that start with @', async () => {
    const { report, line } = await read(
      classic({
        'actions/Find.mcs.yml':
          'kind: TaskDialog\nmodelDisplayName: Find\ninputs:\n  - kind: ManualTaskInput\n    propertyName: @odata.id\n    value: x\naction:\n  kind: InvokeConnectorTaskAction\n  connectionReference: x.shared_mail.1\n  operationId: Find\n'
      })
    );
    assert.ok(line('Tool "Find"').parts.some(({ value }) => value === '@odata.id'));
    assert.ok(!report.some(({ why }) => /cannot read how/.test(why)));
  });

  it('shows the text of a file nobody can read, without its keys', async () => {
    const { report, line, values } = await read(
      classic({
        'topics/Send.mcs.yml': `kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  actions:
    - kind: HttpRequestAction
      url: https://api.example.com/send
      headers:
        x-team: hush-hush-1
        accept: text/plain
    - kind: SetVariable
      variable: Topic.ApiKey
      value: hush-hush-2
    - {broken: [
      activity: Your order is on its way
`
      })
    );
    const row = line('Topic "Send"');
    assert.match(row.why, /stands in the details/);
    const text = [row.preview, ...values('Topic "Send"')].join('\n');
    assert.match(text, /Your order is on its way/);
    assert.match(text, /api\.example\.com\/send/);
    assert.match(text, SHOWN);
    assert.ok(!JSON.stringify(report).includes('hush-hush'));
  });
});

const solution = (customizations, more = {}) => ({
  [`bots/${BOT}/bot.xml`]: `<bot schemaname="${BOT}"><name>Desk</name></bot>`,
  [`bots/${BOT}/configuration.json`]: {
    agentSettings: { instructions: { segments: [{ $kind: 'StaticSegment', value: 'Be brief.' }] } }
  },
  'customizations.xml': `<ImportExportXml>${customizations}</ImportExportXml>`,
  ...more
});

describe('Copilot Studio solutions that name what they do not hold', () => {
  it('names the missing files of a connector and imports the rest', async () => {
    const { assistants, line } = await read(
      solution(`<Connectors><Connector><connectorid>c-1</connectorid><displayname>Rooms</displayname><name>new_rooms</name>
        <openapidefinition>/Connector/new_rooms_openapidefinition.json</openapidefinition>
        <connectionparameters>/Connector/new_rooms_connectionparameters.json</connectionparameters>
        <policytemplateinstances>/Connector/new_rooms_policytemplateinstances.json</policytemplateinstances>
        <iconblob>/Connector/new_rooms_iconblob.Png</iconblob>
        <customcodeblobcontent>/Connector/new_rooms_script.csx</customcodeblobcontent>
      </Connector></Connectors>`)
    );
    assert.equal(assistants[0].app.system.en, 'Be brief.');
    const { why } = line('Connector "Rooms": missing files');
    for (const ending of ['definition.json', 'parameters.json', 'instances.json', 'Png', 'csx']) {
      assert.ok(why.includes(ending), ending);
    }
  });

  it('names the file of a workflow, reads an older one, and says what was switched off', async () => {
    const flow = (id, name, more) =>
      `<Workflow WorkflowId="{${id}}" Name="${name}">${more}</Workflow>`;
    const other = GUID.replace('1111', '9999');
    const off = GUID.replace('1111', '8888');
    const { line, report } = await read(
      solution(
        `<Workflows>${flow(GUID, 'Gone', `<JsonFileName>/Workflows/Gone-${GUID}.json</JsonFileName>`)}${flow(other, 'Old', `<XamlFileName>/Workflows/Old-${other}.xaml</XamlFileName>`)}${flow(off, 'Approve authorization: urgent', `<JsonFileName>/Workflows/A-${off}.json</JsonFileName><StateCode>0</StateCode>`)}</Workflows>`,
        {
          [`Workflows/Old-${other}.xaml`]: '<Activity/>',
          [`Workflows/A-${off}.json`]: { properties: { definition: { actions: { Wait: {} } } } }
        }
      )
    );
    assert.match(line('Flow "Gone"').why, /Gone-.*json.*not in the ZIP/);
    assert.ok(report.some(({ what, why }) => what === 'Flow "Old"' && /older workflow/.test(why)));
    assert.ok(!report.some(({ why }) => /Nothing in the export names/.test(why)));
    const waits = report.find(({ why }) => /\(Wait\)/.test(why));
    assert.match(waits.why, /switched off/);
    assert.doesNotMatch(waits.why, /keeps running/);
  });

  it('reads a skill of Dataverse that no agent uses, with the file beside it', async () => {
    const { report, line } = await read(
      solution('', {
        'skills/s-1/skill.xml':
          '<skill skillid="s-1"><name>Refunds</name><description>How to refund</description><body>Ask for the number.</body><statecode>0</statecode></skill>',
        'skills/s-1/content.md': '# Limits\nUp to 50.'
      })
    );
    const row = line('Skill "Refunds"');
    assert.match(row.why, /No agent of this export uses it/);
    assert.ok(row.parts.some(({ value }) => value === 'Ask for the number.'));
    assert.match(line('Skill "Refunds": file content.md').preview, /Up to 50/);
    assert.equal(report.filter(({ unknown }) => unknown).length, 0);
  });

  it('gives a prompt of AI Builder one line for its fields and one for its examples', async () => {
    const fields = Object.fromEntries(
      Array.from({ length: 60 }, (_, at) => [`field${at}`, { type: 'string' }])
    );
    const configuration = {
      version: 'GptDynamicPrompt-2',
      prompt: [{ type: 'literal', text: 'Sort it.' }],
      definitions: {
        inputs: [],
        output: { formats: ['json'], jsonSchema: { type: 'object', properties: fields } }
      },
      examples: Array.from({ length: 30 }, (_, at) => ({ question: `q${at}`, answer: `a${at}` }))
    };
    const { report, line } = await read(
      solution(
        `<AIModels><AIModel><msdyn_aimodelid>${GUID}</msdyn_aimodelid><msdyn_name>Sorter</msdyn_name><AIConfigurations><AIConfiguration><msdyn_customconfiguration>${JSON.stringify(configuration)}</msdyn_customconfiguration></AIConfiguration></AIConfigurations></AIModel></AIModels>`
      )
    );
    assert.equal(line('Fields of the answer').parts.length, 61);
    assert.equal(line('Examples of the prompt').parts.length, 60);
    assert.ok(report.length < 30, `${report.length} lines`);
  });

  it('says once which settings have no value, and knows the fields of a setting', async () => {
    const variable = (name, more) => ({
      [`environmentvariabledefinitions/${name}/environmentvariabledefinition.xml`]: `<environmentvariabledefinition schemaname="${name}"><displayname default="${name}"/>${more}</environmentvariabledefinition>`
    });
    const { report, line } = await read(
      solution('', {
        ...variable('new_a', '<parameterkey>dataset</parameterkey>'),
        ...variable(
          'new_b',
          '<parentdefinitionid><schemaname>new_a</schemaname></parentdefinitionid>'
        ),
        ...variable('new_c', '<defaultvalue>5</defaultvalue>')
      })
    );
    assert.match(line('Settings without a value').what, /new_a, new_b$/);
    assert.equal(report.filter(({ unknown }) => unknown).length, 0);
  });

  it('writes the name of a topic or tool where the instructions point to it', async () => {
    const { assistants, line } = await read(
      classic({
        'agent.mcs.yml': `kind: GptComponentMetadata\ninstructions: "Use {System.Bot.Components.Topics.'${BOT}.topic.Hours'.DisplayName} or {Topic.Components.Topics.'${BOT}.topic.Hours'}."\n`,
        'topics/Hours.mcs.yml':
          '# Name: Hours\nkind: AdaptiveDialog\nbeginDialog:\n  kind: OnRedirect\n'
      })
    );
    assert.equal(assistants[0].app.system.en, 'Use Hours or Hours.');
    assert.match(line('Instructions').why, /in place of formulas/);
  });

  it('does not send code of a screen to the knowledge of an app', async () => {
    const { report } = await read(solution('', { 'uxagentprojects/a/App.tsx': 'export {}' }));
    const row = report.find(({ file }) => file.endsWith('App.tsx'));
    assert.match(row.why, /user interface/);
    assert.doesNotMatch(row.why, /add it to the project/);
  });
});
