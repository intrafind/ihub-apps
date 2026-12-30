// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Copilot Studio: records with a folder of their own, and settings a connector reads. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './support/switchoverTexts.js';
import { convert, linesOf } from './support/switchoverConvert.js';

const BOT = 'cr_desk';
const tool = `kind: TaskDialog
modelDisplayName: Book
action:
  kind: InvokeConnectorTaskAction
  connectionReference: ${BOT}.rooms
  operationId: Book
`;
const api = more => ({
  swagger: '2.0',
  info: { title: 'Rooms', version: '1' },
  host: '@environmentVariables("new_Host")',
  basePath: '/v1',
  schemes: ['https'],
  paths: { '/book': { post: { operationId: 'Book', responses: {} } } },
  ...more
});
const solution = ({ customizations = '', document = api(), action = tool, ...more } = {}) => ({
  [`bots/${BOT}/bot.xml`]: `<bot schemaname="${BOT}"><name>Desk</name></bot>`,
  [`bots/${BOT}/configuration.json`]: {
    agentSettings: { instructions: { segments: [{ $kind: 'StaticSegment', value: 'Be brief.' }] } }
  },
  [`botcomponents/${BOT}.action.Book/botcomponent.xml`]: `<botcomponent schemaname="${BOT}.action.Book"><componenttype>9</componenttype><name>Book</name><parentbotid><schemaname>${BOT}</schemaname></parentbotid></botcomponent>`,
  [`botcomponents/${BOT}.action.Book/data`]: action,
  'customizations.xml': `<ImportExportXml><Connectors><Connector><connectorid>c-1</connectorid><displayname>Rooms</displayname><name>new_rooms</name><openapidefinition>/Connector/new_rooms_openapidefinition.json</openapidefinition></Connector></Connectors><connectionreferences><connectionreference connectionreferencelogicalname="${BOT}.rooms"><customconnectorid><connectorid>c-1</connectorid></customconnectorid></connectionreference></connectionreferences>${customizations}</ImportExportXml>`,
  'Connector/new_rooms_openapidefinition.json': document,
  ...more
});
const variable = more => ({
  'environmentvariabledefinitions/new_Host/environmentvariabledefinition.xml': `<environmentvariabledefinition schemaname="new_Host"><displayname default="Rooms host"/>${more}</environmentvariabledefinition>`
});

test('an address that is a setting without a value makes no address, and is no password', async () => {
  const result = await convert(solution(variable('')));
  const [{ integrations }] = result.assistants;
  assert.equal(integrations.length, 1);
  assert.doesNotMatch(JSON.stringify(integrations), /environmentVariables/i);
  assert.equal(integrations[0].openapi.document.servers, undefined);
  const [line] = linesOf(result, 'address of the server');
  assert.match(line.why, /setting of the environment: Rooms host \(new_Host\)/);
  assert.match(line.why, /@environmentVariables\("new_Host"\)\/v1/);
  assert.ok(!result.report.some(({ why }) => /held a key or a password/.test(why)));
});

test('an address takes the value of its setting, the current one first', async () => {
  const own = variable('<defaultvalue>https://rooms.example.com/</defaultvalue>');
  const first = await convert(solution(own));
  assert.equal(
    first.assistants[0].integrations[0].openapi.document.servers[0].url,
    'https://rooms.example.com/v1'
  );
  assert.match(linesOf(first, 'address of the server')[0].why, /new_Host\) = https:\/\/rooms/);
  const second = await convert(
    solution({
      ...own,
      'environmentvariabledefinitions/new_Host/environmentvariablevalues.json': {
        environmentvariablevalues: { environmentvariablevalue: { value: 'live.example.com' } }
      }
    })
  );
  assert.equal(
    second.assistants[0].integrations[0].openapi.document.servers[0].url,
    'https://live.example.com/v1'
  );
});

test('an MCP server whose address is a setting makes no connection', async () => {
  const document = api({
    paths: {
      '/mcp': {
        post: { operationId: 'Mcp', 'x-ms-agentic-protocol': 'mcp-streamable-1.0', responses: {} }
      }
    }
  });
  const action = tool
    .replace('InvokeConnectorTaskAction', 'InvokeExternalAgentTaskAction')
    .replace('operationId: Book', 'operationId: Mcp');
  const result = await convert(solution({ document, action }));
  assert.equal(result.assistants[0].integrations.length, 0);
  assert.match(linesOf(result, 'MCP server "Book"')[0].why, /setting of the environment: new_Host/);
});

test('columns with files are one line, a connector as an action is another', async () => {
  const parameter = name =>
    `<aipluginoperationparameter><name>${name}</name><aipluginoperationid><aipluginid><name>new_plug</name></aipluginid><name>Book</name></aipluginoperationid></aipluginoperationparameter>`;
  const result = await convert(
    solution({
      customizations: `<aipluginoperationparameters>${parameter('room')}${parameter('day')}</aipluginoperationparameters>`,
      'dvfilesearchs/g-1/dvfilesearch.xml':
        '<dvfilesearch dvfilesearchid="g-1"><name>Docs</name><statecode>0</statecode></dvfilesearch>',
      'dvfilesearchentities/g-2/dvfilesearchentity.xml':
        '<dvfilesearchentity><entitylogicalname>new_order</entitylogicalname></dvfilesearchentity>',
      'dvfilesearchattributes/a/dvfilesearchattribute.xml':
        '<dvfilesearchattribute><attributelogicalname>new_scan</attributelogicalname><entityid><logicalname>new_order</logicalname></entityid></dvfilesearchattribute>',
      'aiplugins/new_plug/aiplugin.xml':
        '<aiplugin name="new_plug"><humanname>Room desk</humanname><connectorid><connectorid>c-1</connectorid></connectorid></aiplugin>',
      'aipluginoperations/k-1/aipluginoperation.xml':
        '<aipluginoperation><name>Book</name><isconsequential>1</isconsequential></aipluginoperation>'
    })
  );
  const [columns, ...none] = linesOf(result, 'Columns with files');
  assert.equal(none.length, 0);
  assert.match(columns.what, /new_order\.new_scan$/);
  assert.ok(columns.parts.some(({ value }) => value === 'Docs'));
  const [action, ...others] = linesOf(result, 'Connector "Rooms" as the action "Room desk"');
  assert.equal(others.length, 0);
  assert.match(action.why, /operations: Book \(asked first\)/);
  assert.ok(action.parts.some(({ value }) => value === 'day'));
  assert.ok(!result.report.some(({ unknown }) => unknown));
});

test('a record nobody knows is shown with its fields, without its keys', async () => {
  const result = await convert(
    solution({
      'newthings/one/newthing.xml':
        '<newthing name="Alpha"><purpose>Sorts letters</purpose><apikey>hush-hush</apikey></newthing>'
    })
  );
  const [line] = linesOf(result, 'Record of kind "newthings": Alpha');
  assert.ok(line.parts.some(({ value }) => value === 'Sorts letters'));
  assert.doesNotMatch(JSON.stringify(result.report), /hush-hush|Nothing in the export names/);
});

test('a flow a topic runs is named when it is not in the folder', async () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const result = await convert({
    'agent.sync.yaml': 'layoutVersion: 1\n',
    'settings.mcs.yml': `displayName: Desk\nschemaName: ${BOT}\n`,
    'topics/Send.mcs.yml': `mcs.metadata:\n  componentName: Send\nkind: AdaptiveDialog\nbeginDialog:\n  kind: OnRecognizedIntent\n  id: main\n  actions:\n    - kind: InvokeFlowAction\n      id: a\n      flowId: ${id}\n`
  });
  const [line] = linesOf(result, 'Flow of the topic "Send"');
  assert.match(line.why, /not in this export/);
  assert.ok(line.why.includes(id));
  assert.match(line.why, /as a solution/);
});

test('a sign-in in front of a setting that is the host is in no line and no address', async () => {
  const values = {
    'environmentvariabledefinitions/new_Host/environmentvariablevalues.json': {
      environmentvariablevalues: { environmentvariablevalue: { value: 'live.example.com' } }
    }
  };
  for (const host of [
    'ann:sesame@environmentVariables("new_Host")',
    'ann:sesame@@{environmentVariables("new_Host")}',
    'https://ann:sesame@environmentVariables("new_Host")'
  ]) {
    for (const more of [{}, values]) {
      const result = await convert(solution({ ...variable(''), ...more, document: api({ host }) }));
      assert.doesNotMatch(JSON.stringify([result.report, result.assistants]), /sesame/, host);
      assert.match(linesOf(result, 'address of the server')[0].why, /new_Host/);
    }
  }
});

test('an MCP server without an address: one true line, and the path is shown', async () => {
  const document = api({
    basePath: '/v7',
    paths: {
      '/mcp-room': {
        post: { operationId: 'Mcp', 'x-ms-agentic-protocol': 'mcp-streamable-1.0', responses: {} }
      }
    },
    securityDefinitions: {
      api_key: { type: 'apiKey', in: 'header', name: 'X-R', default: 'sesame' }
    }
  });
  const action = tool
    .replace('InvokeConnectorTaskAction', 'InvokeExternalAgentTaskAction')
    .replace('operationId: Book', 'operationId: Mcp');
  const result = await convert(solution({ document, action }));
  const [line] = linesOf(result, 'Connector "Rooms"');
  const values = JSON.stringify(line.parts);
  for (const text of ['/v7', 'Rooms', 'mcp-room', 'X-R']) assert.ok(values.includes(text), text);
  const all = JSON.stringify(result.report);
  assert.doesNotMatch(all, /sesame|Enter the address in the integration/);
  assert.match(all, /there is no integration for it yet/);
});

test('a topic nobody can parse still names its missing flow', async () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const result = await convert({
    'agent.sync.yaml': 'layoutVersion: 1\n',
    'settings.mcs.yml': `displayName: Desk\nschemaName: ${BOT}\n`,
    'topics/Send.mcs.yml': `kind: AdaptiveDialog\nbeginDialog:\n  actions:\n    - kind: InvokeFlowAction\n      flowId: ${id}\n   bad: [\n`
  });
  assert.ok(linesOf(result, 'Flow of the topic')[0].why.includes(id));
});

test('a connector shows how its parameter called token signs in', async () => {
  const files = solution({
    'Connector/new_rooms_connectionparameters.json': {
      token: {
        type: 'oauthSetting',
        defaultValue: 's3cret-1',
        oAuthSettings: { identityProvider: 'aad', clientId: 'rooms-client', clientSecret: 's3cret' }
      },
      'token:TenantId': { type: 'string', metadata: { sourceType: 'AzureActiveDirectoryTenant' } }
    }
  });
  // No tool of the agent uses it, so the report shows all of it.
  delete files[`botcomponents/${BOT}.action.Book/botcomponent.xml`];
  delete files[`botcomponents/${BOT}.action.Book/data`];
  files['customizations.xml'] = files['customizations.xml'].replace(
    '</openapidefinition>',
    '</openapidefinition><connectionparameters>/Connector/new_rooms_connectionparameters.json</connectionparameters>'
  );
  const { report } = await convert(files);
  const shown = JSON.stringify(report);
  for (const text of ['oauthSetting', 'aad', 'rooms-client', 'AzureActiveDirectoryTenant']) {
    assert.match(shown, new RegExp(text));
  }
  assert.doesNotMatch(shown, /s3cret/);
});
