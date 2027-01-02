// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { leavesOf, pointer } from '../../ledger.js';
import {
  newAssistant,
  notePlaceholders,
  noteUploads,
  readModel,
  readParameters
} from './agents.js';
import {
  OFF,
  PICTURE_WHY,
  claim,
  info,
  lost,
  manual,
  settle,
  settleByRules,
  settleMany,
  whenOn
} from './fates.js';
import { mcpName, readMcpTool } from './mcp.js';
import { PRESET_RULES, readTexts } from './presets.js';
import { readNamedSkills } from './skills.js';
import { readTeam } from './team.js';
import { readTool, readTools } from './tools.js';
import { attemptRecord } from '../support.js';
import { isEmpty, isObject, isText, listOf, textOf } from './values.js';

/**
 * The entries of the model menu (`modelSpecs.list` of `librechat.yaml`). An
 * admin writes them, and an entry with a text of its own is an assistant: it
 * becomes an app. Every other entry only opens a model or an agent.
 *
 * @module shared/switchover/readers/libreChat/modelSpecs
 */

/** Providers LibreChat knows by itself. Any other name is one that the server file has to define. */
const OWN_PROVIDERS = new Set(
  'openai azureopenai google anthropic bedrock agents assistants azureassistants gptplugins custom'.split(
    ' '
  )
);

const TEXTS = ['promptPrefix', 'instructions', 'system'];

/** A text, or the first of its translations. */
const firstOf = value =>
  isObject(value) ? textOf(Object.values(value).find(isText)) : textOf(value);

/** Where that text stands. */
const placeOf = (at, value) =>
  isObject(value) ? at + pointer(Object.keys(value).find(key => isText(value[key])) ?? '') : at;

const presetOf = spec => (isObject(spec.preset) ? spec.preset : {});

/** An entry of `librechat.yaml` as a record: `preset` is the part with the settings of the model. */
function recordsOf({ path, value, index }) {
  const at = pointer('modelSpecs', 'list', index);
  return {
    main: { kind: 'spec', path, value, at },
    preset: { kind: 'spec', path, value: presetOf(value), at: `${at}/preset` }
  };
}

const serversOf = spec => [
  ...listOf(spec.mcpServers).map((name, index) => ({ name, at: `/mcpServers/${index}` })),
  ...listOf(presetOf(spec).ephemeralAgent?.mcp).map((name, index) => ({
    name,
    at: `/preset/ephemeralAgent/mcp/${index}`
  }))
];

/** The name LibreChat gives all tools of a server together. */
const allToolsOf = server => `sys__all__sys_mcp_${server}`;

/**
 * Sort the entries: those that become apps get a key and a name, so that
 * everything else in the upload can say who uses it.
 *
 * @returns {Array} The apps as `[key, { main }]`, for the list of who uses which MCP server.
 */
export function prepareSpecs(context) {
  const apps = [];
  context.modelSpecs.forEach((entry, position) => {
    const { value: spec, index } = entry;
    const preset = presetOf(spec);
    const name = firstOf(spec.label) || textOf(spec.name);
    entry.what = say`Model specification ${name || index + 1}`;
    entry.isApp = !isText(preset.agent_id) && TEXTS.some(key => isText(preset[key]));
    if (entry.isApp) {
      const key = `spec:${textOf(spec.name) || position + 1}`;
      entry.key = context.names.has(key) ? `${key}#${position + 1}` : key;
      entry.name = name;
      context.names.set(entry.key, name);
      const tools = serversOf(spec)
        .filter(({ name: server }) => isText(server))
        .map(({ name: server }) => allToolsOf(server));
      apps.push([entry.key, { main: { value: { tools } } }]);
    }
    if (isText(spec.name) && !context.specs.has(spec.name)) context.specs.set(spec.name, entry);
  });
  return apps;
}

export function readModelSpecs(context) {
  for (const entry of context.modelSpecs) {
    attemptRecord(context, entry.main, () =>
      entry.isApp ? readSpec(context, entry) : settleSpec(context, entry)
    );
  }
}

const DISPLAY = info(say`Display in LibreChat`, say`iHub has a look of its own.`);
const TOOL_TIMING = value =>
  value === true || (Array.isArray(value) && value.length > 0)
    ? info(say`How LibreChat runs its tools`, say`iHub decides itself how a tool runs.`)
    : info(say`How LibreChat runs its tools`, OFF);
const GROUP = say`Group in the model menu`;

const SPEC_RULES = {
  name: () => info(say`ID in LibreChat`),
  order: () => info(say`Place in the model menu`),
  default: whenOn(say`Opened by default`, say`People choose their app in iHub.`),
  softDefault: whenOn(say`Opened by default`, say`People choose their app in iHub.`),
  group: () => lost(GROUP, say`Choose a category for the app in iHub.`),
  groupIcon: () => lost(GROUP, say`Choose a category for the app in iHub.`),
  showIconInMenu: () => DISPLAY,
  showIconInHeader: () => DISPLAY,
  showOnLanding: () => DISPLAY,
  hideBadgeRow: value =>
    value === true
      ? lost(
          say`People could not switch its tools`,
          say`In iHub people can switch some tools of an app off in the chat.`
        )
      : DISPLAY,
  showInMenu: value =>
    value === false
      ? manual(
          say`Hidden in the model menu`,
          say`People did not see this entry. The app is in the list of everyone who may use it.`
        )
      : DISPLAY,
  handoff: whenOn(say`Others may hand a chat to it`, say`An iHub app has no chain of assistants.`),
  authType: () =>
    info(
      say`Who enters the key of the provider`,
      say`In iHub an admin enters it once, with the provider.`
    ),
  runInBackground: TOOL_TIMING,
  describeIntent: TOOL_TIMING,
  deferLoading: TOOL_TIMING
};

/** Switches of the tools, in the entry itself and in its older place in the preset. */
const TOOL_SWITCHES = [
  ['web_search', 'webSearch', say`Web search`],
  ['file_search', 'fileSearch', say`Search in attached files`],
  ['execute_code', 'executeCode', say`Code interpreter`],
  ['memory', 'memory', say`Memory`],
  ['ask_user_question', 'askUserQuestion', say`Questions with buttons`]
];

function readSpec(context, entry) {
  const { ledger } = context;
  const spec = entry.value;
  const { main, preset } = recordsOf(entry);
  const texts = TEXTS.filter(key => isText(preset.value[key]));
  const assistant = newAssistant(context, entry.key, {
    name: entry.name || undefined,
    description: firstOf(spec.description) || undefined,
    instructions: preset.value[texts[0]],
    greeting: isText(preset.value.greeting) ? preset.value.greeting : undefined,
    starters: listOf(spec.conversation_starters).map(text => ({ text: textOf(text) })),
    model: preset.value.model || undefined
  });
  ledger.record(main.path, main.at, { assistant: assistant.key, name: assistant.name || '' });
  ledger.note({
    assistant: assistant.key,
    file: main.path,
    what: say`Made from an entry of the model menu`,
    outcome: 'changed',
    why: say`It is no agent in LibreChat but an entry of the model menu with instructions of its own (${entry.what}). An admin wrote it into librechat.yaml. Do not switch the app on if you do not need it.`
  });

  if (isText(spec.label) || isObject(spec.label)) {
    claim(context, assistant, main, placeOf('/label', spec.label), 'name', say`Name`);
  }
  claim(
    context,
    assistant,
    main,
    placeOf('/description', spec.description),
    'description',
    say`Description`
  );
  for (const key of ['label', 'description']) {
    if (!isObject(spec[key])) continue;
    for (const language of Object.keys(spec[key])) {
      settle(context, assistant, main, pointer(key, language), {
        ...manual(
          say`Translation into ${language} (${key})`,
          say`iHub can hold it, but this import writes one language. Add it in the app editor.`
        )
      });
    }
  }
  listOf(spec.conversation_starters).forEach((_text, index) =>
    claim(
      context,
      assistant,
      main,
      `/conversation_starters/${index}`,
      `starter:${index}`,
      say`Conversation starter`
    )
  );
  readTexts(context, assistant, preset, texts);
  notePlaceholders(ledger, assistant);
  claim(context, assistant, preset, '/greeting', 'greeting', say`Greeting`);
  readModel(context, assistant, preset, 'endpoint');
  noteProvider(context, assistant, entry);
  readParameters(context, assistant, preset, '');
  readTools(context, assistant, preset);
  for (const [older, key, what] of TOOL_SWITCHES) {
    for (const at of [pointer(key), `/preset/ephemeralAgent/${older}`]) {
      const value = ledger.valueAt(main.path, main.at + at);
      if (value === true) readTool(context, assistant, main, at, older);
      else if (value === false) settle(context, assistant, main, at, info(what, OFF));
    }
  }
  for (const at of ['/artifacts', '/preset/artifacts', '/preset/ephemeralAgent/artifacts']) {
    const value = ledger.valueAt(main.path, main.at + at);
    if (isEmpty(value)) continue;
    if (value === false) settle(context, assistant, main, at, info(say`Artifacts`, OFF));
    else {
      assistant.capabilities.canvas = true;
      claim(context, assistant, main, at, 'capability:canvas', say`Artifacts`, { reference: true });
    }
  }
  for (const key of ['run_in_background', 'describe_intent']) {
    const at = `/preset/ephemeralAgent/${key}`;
    const value = ledger.valueAt(main.path, main.at + at);
    if (typeof value === 'boolean') settle(context, assistant, main, at, TOOL_TIMING(value));
  }
  if (typeof spec.vision === 'boolean') {
    assistant.capabilities.imageUpload = spec.vision;
    claim(
      context,
      assistant,
      main,
      '/vision',
      'capability:imageUpload',
      say`Pictures in a question`,
      {
        reference: true
      }
    );
  }
  for (const { name, at } of serversOf(spec)) {
    if (isText(name)) readMcpTool(context, assistant, main, at, allToolsOf(name));
  }
  readNamedSkills(context, assistant, main, ['/skills', '/preset/ephemeralAgent/skills']);
  readTeam(context, assistant, main);
  settle(
    context,
    assistant,
    preset,
    '/modelLabel',
    preset.value.modelLabel === assistant.name
      ? info(say`Name above the answers`, say`The same as the name.`)
      : lost(say`Name above the answers`, say`iHub shows the name of the app.`)
  );
  for (const record of [main, preset]) {
    settle(context, assistant, record, '/iconURL', {
      ...lost(say`Picture`, PICTURE_WHY),
      group: `${assistant.key}/iconURL`
    });
  }
  settleByRules(context, main, SPEC_RULES, assistant);
  settleByRules(context, preset, PRESET_RULES, assistant);
  ledger.note({
    assistant: assistant.key,
    file: main.path,
    what: say`Sharing`,
    outcome: 'manual',
    why: WHO
  });
  noteUploads(ledger, assistant);
}

const WHO = say`librechat.yaml does not say who could use this entry. LibreChat keeps the rights of roles and groups in its database. Look there before you switch the app on.`;

/** A provider that is only named: neither its address nor its models are in the export. */
function noteProvider(context, assistant, { value: spec, path, what, root }) {
  const provider = textOf(presetOf(spec).endpoint);
  const isDefined = listOf(root.endpoints?.custom).some(({ name } = {}) => name === provider);
  if (!provider || OWN_PROVIDERS.has(provider.toLowerCase()) || isDefined) return;
  context.ledger.note({
    assistant: assistant?.key ?? null,
    file: path,
    record: assistant ? '' : what,
    what: say`Settings of the provider ${provider}`,
    outcome: 'manual',
    why: say`${what} runs on it, but this file only names it: its address, its models and its key are not here. Look them up in LibreChat.`
  });
}

/** An entry that is no assistant: it opens an agent, or a model with some settings. */
function settleSpec(context, entry) {
  const { ledger, of } = context;
  const { value: spec, path, what } = entry;
  const { main: record } = recordsOf(entry);
  const preset = presetOf(spec);
  for (const key of [...TEXTS, 'greeting']) {
    settle(
      context,
      null,
      record,
      pointer('preset', key),
      manual(
        key === 'greeting' ? say`${what}: greeting (${key})` : say`${what}: instructions (${key})`,
        say`It has a text of its own. Create an app with it if people need it.`
      )
    );
  }
  settle(
    context,
    null,
    record,
    '/conversation_starters',
    manual(say`${what}: conversation starters`, say`Add them to the app you create for it.`)
  );
  const rest = Object.keys(spec).flatMap(key =>
    key === 'preset' ? Object.keys(preset).map(name => pointer(key, name)) : [pointer(key)]
  );
  const agent = textOf(preset.agent_id);
  let why = say`An entry of the model menu without instructions of its own: it only opens a model. It is not imported.`;
  if (agent && context.names.has(agent)) {
    why = say`An entry of the model menu that opens the agent "${context.names.get(agent)}", which is imported itself.`;
  } else if (agent) {
    why = say`An entry of the model menu that opens an agent. The agent is not in this upload: export it too.`;
  }
  settleMany(
    context,
    null,
    record,
    rest.filter(at => leavesOf(ledger.valueAt(path, record.at + at)).length > 0),
    // One line, wherever in the entry a value stands.
    { ...lost(what, why), group: `specification ${record.at}` }
  );
  noteProvider(context, null, entry);
  const known = new Set(of.mcp.map(mcpName));
  const servers = serversOf(spec).filter(({ name }) => isText(name) && !known.has(name));
  if (servers.length > 0) {
    ledger.note({
      file: path,
      record: what,
      what: say`${what}: its MCP servers`,
      outcome: 'manual',
      why: say`This file only names ${joined(
        servers.map(({ name }) => name),
        ', '
      )} and does not say where to reach them. Look them up in LibreChat if people need them.`
    });
  }
  readNamedSkills(context, null, record, ['/skills'], what);
}
