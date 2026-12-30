// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Copilot Studio: files strict YAML refuses, and the parts of agents made since 2026. */
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import { describe, it } from 'node:test';
import { assertFindableIn } from './support/switchoverFindable.js';
import { run } from './support/switchoverFuzz.js';
import { copilotStudio } from '../../shared/switchover/readers/copilotStudio.js';

const BOT = 'cr_desk';
const FLOW = '11111111-2222-3333-4444-555555555555';

async function convert(contents) {
  const result = await run(copilotStudio, contents);
  const { files, ledger, read, assistants } = result;
  assertFindableIn(files, { ledger, read, assistants });
  const lines = ledger.lines();
  const line = what => {
    const found = lines.filter(row => row.what.startsWith(what));
    assert.equal(found.length, 1, `one line for ${what}, got ${found.length}`);
    return found[0];
  };
  return { ...result, lines, line };
}

const filesOf = result =>
  Object.fromEntries(
    (result.assistants[0].project?.files ?? []).map(({ name, bytes }) => [
      name,
      new TextDecoder().decode(bytes)
    ])
  );

const workspace = (parts = {}) => ({
  'settings.mcs.yml': `displayName: Desk\nschemaName: ${BOT}\n`,
  'agent.mcs.yml': 'kind: GptComponentMetadata\ninstructions: Be brief.\n',
  ...parts
});

const component = (schema, type, data, { name = schema, parent, more = '', off } = {}) => ({
  [`botcomponents/${BOT}.${schema}/botcomponent.xml`]: `<botcomponent schemaname="${BOT}.${schema}"><componenttype>${type}</componenttype><name>${name}</name>${
    parent
      ? `<parentbotcomponentid><schemaname>${BOT}.${parent}</schemaname></parentbotcomponentid>`
      : `<parentbotid><schemaname>${BOT}</schemaname></parentbotid>`
  }<statecode>${off ? 1 : 0}</statecode>${more}</botcomponent>`,
  ...(data && { [`botcomponents/${BOT}.${schema}/data`]: data })
});

const solution = (agentSettings = {}, more = {}, ...parts) =>
  Object.assign(
    {
      [`bots/${BOT}/bot.xml`]: `<bot schemaname="${BOT}"><name>Desk</name></bot>`,
      [`bots/${BOT}/configuration.json`]: {
        $kind: 'BotConfiguration',
        recognizer: { $kind: 'CLICopilotRecognizer' },
        agentSettings: {
          $kind: 'AgentSettings',
          instructions: { segments: [{ $kind: 'StaticSegment', value: 'Be brief.' }] },
          ...agentSettings
        },
        ...more
      }
    },
    ...parts
  );

const CONNECTOR = {
  'customizations.xml': `<ImportExportXml><Connectors><Connector>
    <connectorid>c-1</connectorid><displayname>Rooms</displayname><name>new_rooms</name>
    <openapidefinition>/Connector/new_rooms_openapidefinition.json</openapidefinition>
    <connectionparameters>/Connector/new_rooms_connectionparameters.json</connectionparameters>
  </Connector></Connectors></ImportExportXml>`,
  'Connector/new_rooms_connectionparameters.json': '{}',
  'Connector/new_rooms_script.csx': 'class Script {}'
};
const definition = paths => ({
  'Connector/new_rooms_openapidefinition.json': {
    swagger: '2.0',
    info: { title: 'Rooms', version: '1' },
    host: 'rooms.example.com',
    basePath: '/v1',
    schemes: ['https'],
    paths
  }
});
const MCP = {
  '/mcp': { post: { operationId: 'Go', 'x-ms-agentic-protocol': 'mcp-streamable-1.0' } }
};
const BOOK = { '/book': { post: { operationId: 'Book', responses: {} } } };

describe('Copilot Studio files strict YAML refuses', () => {
  const TOPIC = `kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent:
    triggerQueries:
      - opening hours
  actions:
    - kind: SendActivity
      id: a
      activity: Open: 9 to 5
    - kind: BeginDialog
      dialog: ${BOT}.topic.Next
`;

  it('reads a topic with a colon in its text', async () => {
    const { line, lines } = await convert(
      workspace({
        'topics/Hours.mcs.yml': `# Name: Hours\n${TOPIC}`,
        'topics/Next.mcs.yml': 'kind: AdaptiveDialog\nbeginDialog:\n  kind: OnRedirect\n'
      })
    );
    const hours = line('Topic "Hours" (when someone writes "opening hours")');
    assert.equal(hours.assistant, BOT);
    assert.ok(hours.parts.some(({ value }) => value === 'Open: 9 to 5'));
    assert.ok(!lines.some(({ why }) => /damaged|does not hold it/.test(why)));
  });

  it('moves instructions, name and tools that need quotes', async () => {
    const { assistants, line } = await convert(
      workspace({
        'agent.mcs.yml':
          'mcs.metadata:\n  componentName: Desk\n  description: IT: help for all\nkind: GptComponentMetadata\ninstructions: Rule: be brief.\n',
        'actions/Mail.mcs.yml':
          'kind: TaskDialog\nmodelDisplayName: Mail: send\naction:\n  kind: InvokeFlowTaskAction\n  flowId: x\n'
      })
    );
    assert.equal(assistants[0].app.system.en, 'Rule: be brief.');
    assert.equal(assistants[0].app.description.en, 'IT: help for all');
    assert.equal(line('Instructions').outcome, 'moved');
    assert.equal(line('Tool "Mail: send"').outcome, 'lost');
  });

  it('names agent, kind and part of a file it cannot read, shows the text, and stays true', async () => {
    const long = Array.from({ length: 200 }, (_, n) => `      activity: "line ${n}"`).join('\n');
    const { line, lines } = await convert(
      workspace({
        'topics/Hours.mcs.yml': TOPIC,
        'topics/Next.mcs.yml': `# Name: Next step\nkind: AdaptiveDialog\nbeginDialog: {\n${long}\n`
      })
    );
    const next = line('Topic "Next step"');
    assert.equal(next.assistant, BOT);
    assert.equal(next.outcome, 'lost');
    assert.match(next.why, /cannot read how this file is written/);
    const shown = next.parts.map(({ value }) => value).join(' ');
    for (const n of [0, 100, 199]) assert.ok(shown.includes(`"line ${n}"`), `line ${n}`);
    // Its file is there, so nothing says that the export does not hold it.
    assert.ok(!lines.some(({ why }) => /does not hold it|damaged/.test(why)));
  });

  it('does not say that there are no instructions when it could not read them', async () => {
    const { lines } = await convert(
      workspace({ 'agent.mcs.yml': 'kind: GptComponentMetadata\ninstructions: [Be brief\n' })
    );
    const rows = lines.filter(({ what }) => what === 'Instructions');
    assert.equal(rows.length, 2);
    for (const { why, assistant } of rows) {
      assert.match(why, /cannot read/);
      assert.equal(assistant, BOT);
    }
  });

  it('keeps a key in an unread file out of the report', async () => {
    const { lines } = await convert(
      workspace({
        'actions/A.mcs.yml':
          'kind: TaskDialog\ninputs:\n  - propertyName: api_key\n    value: hush-hush\naction: {\n'
      })
    );
    assert.ok(!JSON.stringify(lines).includes('hush-hush'));
  });

  it('reports a text after "#" that the file format leaves out', async () => {
    const { line } = await convert(
      workspace({ 'agent.mcs.yml': 'kind: GptComponentMetadata\ninstructions: Press #1 first.\n' })
    );
    const row = line('Instructions: text after "#"');
    assert.equal(row.outcome, 'manual');
    assert.equal(row.preview, 'instructions: Press #1 first.');
  });

  it('reports a text after "#" in a value over several lines', async () => {
    const cut = async text => {
      const { lines } = await convert(
        workspace({ 'agent.mcs.yml': `kind: GptComponentMetadata\n${text}` })
      );
      return lines
        .filter(({ what }) => what === 'Instructions: text after "#"')
        .flatMap(({ parts, preview }) =>
          parts.length > 0 ? parts.map(({ value }) => value) : preview
        );
    };
    for (const [text, expected] of [
      ['instructions: Call the desk\n  at # 7 now\n', ['at # 7 now']],
      ['instructions: Call # 7\n', ['instructions: Call # 7']],
      ['instructions:\n  Call the desk\n  at # 7 now\n', ['at # 7 now']],
      ['instructions:\n  Call the desk\n  # 7 now\n', ['# 7 now']],
      ['instructions: Call\n  # 7 now\n', ['# 7 now']],
      ['instructions: "Call" # 7\n', ['instructions: "Call" # 7']],
      ['instructions: "Call\n  at # 7" # now\n', ['# now']],
      [
        'displayName: &a Desk\ndescription: *a\ninstructions: Call # 7\n',
        ['instructions: Call # 7']
      ],
      ['instructions: "Call\n  at # 7 now"\n', []],
      ['instructions: "Call at # 7"\n', []],
      ['instructions: |-\n  Call\n  at # 7 now\n', []],
      ["instructions: It's a#b\n  and c#d\n", []]
    ]) {
      assert.deepEqual(await cut(text), expected, text);
    }
  });

  it('knows a called topic by its file when the settings are missing', async () => {
    const { lines } = await convert({
      'agent.mcs.yml': 'kind: GptComponentMetadata\ninstructions: Be brief.\n',
      'topics/Hours.mcs.yml': TOPIC,
      'topics/next.mcs.yml': 'kind: AdaptiveDialog\nbeginDialog:\n  kind: OnRedirect\n'
    });
    assert.ok(!lines.some(({ why }) => /does not hold it/.test(why)));
  });
});

describe('Copilot Studio agents of the new generation', () => {
  const inline = 'kind: InlineAgentSkill\ndescription: For refunds\n';
  const bundle = (id, name) => ({
    ...component(`skill.${id}`, 9, inline, { name }),
    ...component(`file.${id}`, 14, null, {
      name: 'SKILL.md',
      parent: `skill.${id}`,
      more: '<filedata mimetype="text/markdown">SKILL.md</filedata>'
    }),
    [`botcomponents/${BOT}.file.${id}/filedata/SKILL.md`]: `---\nname: ${id}\n---\nSteps of ${name}`
  });

  it('names each skill of a bundle on its line and its file', async () => {
    const result = await convert(solution({}, {}, bundle('a', 'Refunds'), bundle('b', 'Returns')));
    assert.deepEqual(filesOf(result), {
      'Refunds.md': '---\nname: a\n---\nSteps of Refunds',
      'Returns.md': '---\nname: b\n---\nSteps of Returns'
    });
    for (const name of ['Refunds', 'Returns']) {
      const row = result.line(`Skill "${name}"`);
      assert.equal(row.outcome, 'manual');
      assert.equal(row.assistant, BOT);
      assert.match(row.why, /does not follow it like a skill.*Admin → Skills/);
      assert.equal(row.to, `project › ${name}.md`);
    }
    assert.equal(result.ledger.totals().unknown, 0);
  });

  it('keeps skills of one name and further files of a skill apart', async () => {
    const result = await convert(
      solution({}, {}, bundle('a', 'Refunds'), bundle('b', 'Refunds'), {
        ...component('file.c', 14, null, {
          name: 'table.csv',
          parent: 'skill.a',
          more: '<filedata>table.csv</filedata>'
        }),
        [`botcomponents/${BOT}.file.c/filedata/table.csv`]: 'a;b'
      })
    );
    assert.deepEqual(Object.keys(filesOf(result)).sort(), [
      'Refunds (2).md',
      'Refunds - table.csv',
      'Refunds.md'
    ]);
    assert.equal(result.line('Skill "Refunds": file table.csv').outcome, 'manual');
  });

  it('makes the text of a skill a file that the import of iHub skills takes', async () => {
    const result = await convert(
      solution(
        {},
        {},
        component('skill.a', 9, `${inline}content: |-\n  Ask for the number.\n`, {
          name: 'Refund Help'
        }),
        component('skill.b', 9, inline, { name: 'Empty one' }),
        component('skill.c', 9, `${inline}content: Old\n`, { name: 'Old one', off: true })
      )
    );
    assert.deepEqual(filesOf(result), {
      'Refund Help.md':
        '---\nname: refund-help\ndescription: "For refunds"\n---\nAsk for the number.'
    });
    assert.equal(result.line('Skill "Refund Help"').outcome, 'manual');
    assert.match(result.line('Skill "Empty one"').why, /does not hold its text/);
    assert.equal(result.line('Skill "Old one"').why, 'Switched off.');
  });

  it('reads skill files in a workspace folder', async () => {
    const result = await convert(
      workspace({ 'capabilities/skills/refunds/SKILL.md': '---\nname: refunds\n---\nSteps' })
    );
    assert.deepEqual(Object.keys(filesOf(result)), ['refunds.md']);
    assert.equal(result.line('Skill "refunds"').outcome, 'manual');
  });

  it('takes starters, greeting and memory from the settings', async () => {
    const { assistants, line, ledger } = await convert(
      solution({
        conversationStarters: [
          { $kind: 'ConversationStarter', title: 'Refund', text: 'I want my money back.' },
          { title: 'Only a title' }
        ],
        greetingText: 'Welcome to {System.Bot.Name}.',
        enableMemory: true
      })
    );
    const { app } = assistants[0];
    assert.deepEqual(app.starterPrompts, [
      { title: { en: 'Refund' }, message: { en: 'I want my money back.' } },
      { title: { en: 'Only a title' }, message: { en: 'Only a title' } }
    ]);
    assert.equal(app.greeting.en.subtitle, 'Welcome to Desk.');
    assert.equal(line('Greeting').outcome, 'changed');
    assert.equal(line('Memory').outcome, 'lost');
    assert.equal(ledger.totals().unknown, 0);
    const other = await convert(
      solution({ greetingText: 'Hi {User.Name}' }, { enableMemory: false })
    );
    assert.equal(other.line('Greeting').outcome, 'manual');
    assert.equal(other.line('Memory').outcome, 'info');
  });

  it('connects an McpTool to the server of its custom connector', async () => {
    const { assistants, line, lines } = await convert(
      solution(
        {},
        {},
        CONNECTOR,
        definition(MCP),
        component(
          'mcp.a',
          9,
          'kind: McpTool\nconnectorId: /providers/Microsoft.PowerApps/apis/shared_new-rooms-5fee\ntoolPermissionMode: AlwaysAsk\nmystery: 7\n',
          { name: 'Room server' }
        )
      )
    );
    const [integration] = assistants[0].integrations;
    assert.equal(integration.mcp.url, 'https://rooms.example.com/v1/mcp');
    assert.match(line('MCP server "Room server": permission "AlwaysAsk"').why, /"always"/);
    assert.ok(!lines.some(({ why }) => /No agent of this export uses it/.test(why)));
    assert.equal(line('Program code of connector "Rooms"').assistant, BOT);
    assert.deepEqual(
      lines.filter(({ unknown }) => unknown).map(({ what }) => what),
      ['Room server › mystery']
    );
  });

  it('moves the operation a ConnectorTool uses', async () => {
    const { assistants, lines, line } = await convert(
      solution(
        {},
        {},
        CONNECTOR,
        definition(BOOK),
        component(
          'tool.a',
          9,
          'kind: ConnectorTool\nconnectorId: shared_new-5frooms\nconnectionReference: x.shared_new-rooms-5fee.1\noperationId: Book\ndescription: Book a room\ntoolPermissionMode: Auto\n',
          { name: 'Book' }
        )
      )
    );
    const [integration] = assistants[0].integrations;
    assert.equal(integration.openapi.document.paths['/book'].post.description, 'Book a room');
    assert.match(line('Tool "Book": permission').why, /need the approval/);
    assert.ok(!lines.some(({ unknown }) => unknown));
  });

  it('says who names a connector it cannot take over', async () => {
    const { lines } = await convert(
      solution(
        {},
        {},
        CONNECTOR,
        definition(BOOK),
        component('mcp.a', 9, 'kind: McpTool\nconnectorId: shared_new-rooms-5fee\n', {
          name: 'Room server'
        })
      )
    );
    const rows = lines.filter(
      ({ what, outcome }) => what === 'Connector "Rooms"' && outcome === 'lost'
    );
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.match(row.why, /"Room server" uses it/);
      assert.equal(row.assistant, BOT);
    }
    assert.ok(!lines.some(({ why }) => /No agent of this export/.test(why)));
  });

  it('writes one line for each other tool, agent, hook and Microsoft IQ', async () => {
    const { line, lines } = await convert(
      solution(
        {},
        {},
        component(
          'tool.m',
          9,
          'kind: ConnectorTool\nconnectionReference: x.shared_office365.1\noperationId: SendMail\ntoolPermissionMode: Ask\n',
          { name: 'Send mail' }
        ),
        component('mcp.d', 9, 'kind: McpTool\nconnectorId: shared_docs\n', { name: 'Docs' }),
        component('mcp.e', 9, 'kind: McpTool\nconnectorId: shared_new-5fdesk-5fee\n', {
          name: 'Desk'
        }),
        component('agent.o', 9, 'kind: ConnectedAgentTool\nagentSchemaName: cr_other\n', {
          name: 'Other'
        }),
        component(
          'hook.p',
          9,
          `kind: AgentHook\nevent: PreTool\nfilteredTools:\n  - ${BOT}.tool.m\nworkflowId: ${FLOW}\n`,
          { name: 'Check' }
        ),
        component('iq.w', 9, 'kind: IQCapability\nlevel: 3\n', { name: 'Work' }),
        { [`Workflows/Policy-${FLOW}.json`]: { properties: { definition: { actions: {} } } } }
      )
    );
    assert.match(line('Tool "Send mail"').why, /"office365" \(SendMail\)/);
    assert.match(line('MCP server "Docs"').why, /does not hold its address/);
    assert.match(line('MCP server "Desk"').why, /custom connector .*not in this export/);
    assert.match(line('Other agent "Other"').why, /not in this export/);
    const hook = line('Hook "Check" (before a tool runs)');
    assert.match(hook.why, /workflow "Policy".*Only for these tools: Send mail\..*"always"/);
    assert.equal(line('Microsoft IQ "Work"').outcome, 'lost');
    assert.equal(line('Flow "Policy"').assistant, BOT);
    assert.ok(!lines.some(({ unknown }) => unknown));
  });
});

describe('Copilot Studio: parts in the shape the product writes them', () => {
  const stub = id =>
    `kind: InlineAgentSkill\ncontent: |-\n  ---\n  name: ${id}\n  description: For ${id}\n  ---\n  <!-- bic:bundle=${BOT}.file.${id} -->\n`;
  const file = (id, parent) => ({
    ...component(`file.${id}`, 14, null, {
      name: 'SKILL.md',
      parent,
      more: '<filedata>SKILL.md</filedata>'
    }),
    [`botcomponents/${BOT}.file.${id}/filedata/SKILL.md`]: `Steps of ${id}`
  });

  it('takes the text of a bundled skill from its file, and never the pointer', async () => {
    const result = await convert(
      solution(
        {},
        {},
        component('skill.a', 9, stub('a'), { name: 'Refunds' }),
        file('a', 'skill.a'),
        component('skill.b', 9, stub('b'), { name: 'Returns' }),
        file('b'),
        component('skill.c', 9, stub('c'), { name: 'Lost one' })
      )
    );
    assert.deepEqual(filesOf(result), { 'Refunds.md': 'Steps of a', 'Returns.md': 'Steps of b' });
    const row = result.line('Skill "Returns"');
    assert.equal(row.outcome, 'manual');
    assert.match(
      row.why,
      /file of the export: botcomponents\/cr_desk\.file\.b\/filedata\/SKILL\.md/
    );
    const lost = result.line('Skill "Lost one"');
    assert.equal(lost.outcome, 'lost');
    assert.match(lost.why, /is the file cr_desk\.file\.c, which is not in the export/);
  });

  it('gives two files of one name different names', async () => {
    const attachment = id => ({
      ...component(`file.${id}`, 14, null, {
        name: 'Prices.txt',
        more: '<filedata>Prices.txt</filedata>'
      }),
      [`botcomponents/${BOT}.file.${id}/filedata/Prices.txt`]: `Prices ${id}`
    });
    const result = await convert(solution({}, {}, attachment('a'), attachment('b')));
    assert.deepEqual(filesOf(result), { 'Prices.txt': 'Prices a', 'Prices (2).txt': 'Prices b' });
    assert.ok(result.lines.some(({ why }) => /now called Prices \(2\)\.txt/.test(why)));
  });

  it('reads the event, the tools and the workflow of a hook', async () => {
    const hook = (id, event, action = `{ kind: WorkflowHookAction, workflowId: ${FLOW} }`) =>
      component(`hook.${id}`, 9, `kind: AgentHook\nevent: ${event}\naction: ${action}\n`, {
        name: `Hook ${id}`
      });
    const { line, lines } = await convert(
      solution(
        {},
        {},
        component('tool.m', 9, 'kind: ConnectorTool\nconnectorId: shared_mail\n', { name: 'Mail' }),
        hook('a', `{ kind: PreToolHookEvent, filteredTools: [${BOT}.tool.m] }`),
        hook('b', '{ kind: SessionStartHookEvent }'),
        hook('c', '{ kind: UserPromptSubmittedHookEvent }'),
        hook('d', '{ kind: PostToolHookEvent }'),
        hook('e', '{ kind: PostToolFailureHookEvent }'),
        hook('f', '{ kind: ErrorHookEvent }'),
        hook('g', '{ other: 1 }', '{ kind: Other }'),
        { [`Workflows/Policy-${FLOW}.json`]: { properties: { definition: { actions: {} } } } }
      )
    );
    assert.match(
      line('Hook "Hook a" (before a tool runs)').why,
      /workflow "Policy" by itself\. Only for these tools: Mail\./
    );
    line('Hook "Hook b" (at the start of a chat)');
    line('Hook "Hook c" (when someone sends a message)');
    line('Hook "Hook d" (after a tool ran)');
    line('Hook "Hook e" (after a tool failed)');
    line('Hook "Hook f" (after an error)');
    assert.match(
      line('Hook "Hook g" (this importer did not find when it runs)').why,
      /did not find which one/
    );
    assert.ok(!lines.some(({ what, why }) => /not stated|every time/.test(what + why)));
  });

  it('makes no integration for an MCP server that is program code', async () => {
    const tool = component(
      'mcp.a',
      9,
      'kind: McpTool\nconnectorId: shared_new-rooms-5fee\ntoolPermissionMode: Ask\n',
      { name: 'Room server' }
    );
    for (const [code, host] of [
      ['class Script { /* "tools/list" */ }', 'rooms.example.com'],
      ['class Script {}', 'example.com']
    ]) {
      const described = definition(MCP);
      const [path] = Object.keys(described);
      described[path] = { ...described[path], host, consumes: ['application/json'], produces: [] };
      const { assistants, line, lines } = await convert(
        solution({}, {}, CONNECTOR, described, tool, {
          'Connector/new_rooms_script.csx': code
        })
      );
      assert.deepEqual(assistants[0].integrations, []);
      const servers = lines.filter(({ what }) => what === 'MCP server "Room server"');
      assert.deepEqual(
        servers.map(({ outcome }) => outcome),
        ['lost']
      );
      assert.match(servers[0].why, /program code inside the connector "Rooms"/);
      assert.match(line('Program code of connector').why, /is the MCP server itself/);
      assert.ok(!lines.some(({ why }) => /address moved|changed requests/.test(why)));
      assert.ok(!lines.some(({ unknown }) => unknown));
    }
  });

  it('names the connector of the formats in an API description', async () => {
    const described = definition(MCP);
    Object.assign(Object.values(described)[0], {
      consumes: ['application/json'],
      produces: ['application/json']
    });
    const { line, lines } = await convert(
      solution(
        {},
        {},
        CONNECTOR,
        described,
        component('mcp.a', 9, 'kind: McpTool\nconnectorId: shared_new-rooms-5fee\n')
      )
    );
    assert.equal(line('Connector "Rooms": formats of its data').count, 2);
    assert.ok(!lines.some(({ unknown }) => unknown));
  });

  it('knows the bookkeeping of newer settings', async () => {
    const { lines, line } = await convert(
      solution(
        {},
        {
          authoringModel: 'x',
          deferredProvisioning: true,
          authMode: 'Y',
          syntax: { Elements: [{ PropertyName: 'a' }] },
          channels: [{ channelId: 'msteams', id: 'c-1' }]
        }
      )
    );
    assert.ok(!lines.some(({ unknown }) => unknown));
    assert.equal(line('Way of signing in').outcome, 'info');
  });

  it('says that a topic without phrases starts when another calls it', async () => {
    const { line } = await convert(
      workspace({
        'topics/Hours.mcs.yml': `kind: AdaptiveDialog\nbeginDialog:\n  kind: OnRecognizedIntent\n  intent: {}\n  actions:\n    - kind: BeginDialog\n      dialog: ${BOT}.topic.Next\n`,
        'topics/Next.mcs.yml':
          'kind: AdaptiveDialog\nbeginDialog:\n  kind: OnRecognizedIntent\n  intent: {}\n  actions:\n    - kind: SendActivity\n      activity: Hi\n'
      })
    );
    line('Topic "Next" (when another topic calls it)');
    line('Topic "Hours" (when the model picks it)');
  });
});

describe('Copilot Studio: fewer and truer lines about a solution', () => {
  it('does not call the tables empty beside their own files', async () => {
    const { lines, line } = await convert(
      solution(
        {},
        {},
        {
          'customizations.xml': '<ImportExportXml><Entities/><Roles/></ImportExportXml>',
          'Entities/new_desk/Entity.xml': '<Entity/>'
        }
      )
    );
    assert.ok(!lines.some(({ what }) => /^Tables, their/.test(what)));
    assert.equal(line('Empty sections of the solution').outcome, 'info');
  });

  it('puts all tests in one line, with the category', async () => {
    const test = (id, question) =>
      component(`test.${id}`, 19, `kind: TestCase\nquestion: ${question}\n`, {
        name: `Case ${id}`,
        more: '<category>2</category>'
      });
    const { line, lines } = await convert(
      solution({}, {}, test('a', 'Open?'), test('b', 'Price?'))
    );
    const tests = line('Tests: Case a, Case b');
    assert.equal(tests.outcome, 'lost');
    assert.ok(tests.parts.some(({ record, value }) => record === 'Case b' && value === 'Price?'));
    assert.ok(!lines.some(({ unknown }) => unknown));
  });

  it('names each table once, and says that its rows are missing', async () => {
    const { line } = await convert(
      solution(
        {},
        {},
        {
          'customizations.xml':
            '<ImportExportXml><Entities><Entity><Name LocalizedName="Room">new_room</Name></Entity></Entities></ImportExportXml>',
          'Entities/new_desk/Entity.xml': '<Entity/>',
          'Entities/new_desk/FormXml/main.xml': '<forms/>'
        }
      )
    );
    assert.equal(line('Table "Room"').outcome, 'lost');
    assert.equal(line('Table "new_desk"').count, 2);
    assert.match(line('Rows of the tables: Room, new_desk').why, /never their rows/);
    assert.equal(line('Settings of the channels').outcome, 'lost');
  });

  it('gives no wrong advice on files of an unpacked solution', async () => {
    const { lines, line } = await convert(
      solution(
        {},
        {},
        {
          'Other/Relationships.xml': '<EntityRelationships/>',
          'Other/Relationships/Account.xml': '<EntityRelationships/>',
          'OptionSets/new_kind.xml': '<optionset/>',
          'Other/FieldSecurityProfiles.xml': '<x/>',
          [`Workflows/Policy-${FLOW}.json`]: { properties: {} },
          [`Workflows/Policy-${FLOW}.json.data.xml`]: '<Workflow/>',
          'Things/a.data.xml': '<a/>',
          'letter.txt': 'mine'
        }
      )
    );
    const spare = lines.filter(({ why }) => /add it to the project of that app/.test(why));
    assert.deepEqual(
      spare.map(({ file }) => file),
      ['letter.txt']
    );
    assert.equal(line('Choice lists of tables: new_kind').outcome, 'lost');
    assert.equal(line('Flow "Policy": entry in the solution').outcome, 'info');
    assert.match(line('Record of kind "Things": Things').why, /no knowledge for an app/);
  });
});
