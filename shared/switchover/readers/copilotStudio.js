// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../messages.js';
import {
  fate,
  greetingText,
  info,
  readPlaceholders,
  readConfiguration,
  readInstructions,
  readRecord,
  together
} from './copilotStudio/agent.js';
import { readCapability } from './copilotStudio/capabilities.js';
import {
  each,
  enter,
  findRoots,
  idOf,
  isObject,
  isSolutionFile,
  isWorkspace,
  kindOf,
  loadSolution,
  loadWorkspace,
  textOf
} from './copilotStudio/load.js';
import { secretsIn } from './copilotStudio/masking.js';
import {
  bundleOf,
  isBundle,
  readDataverseSkills,
  readSkill,
  skillFile,
  skillFolderOf
} from './copilotStudio/skills.js';
import { readRecords, readUnknownRecord } from './copilotStudio/records.js';
import {
  addHelper,
  connectorStem,
  finishConnectors,
  loadSurroundings,
  readFlows,
  readPrompts,
  readTool,
  settleUnusedConnectors
} from './copilotStudio/tools.js';
import {
  calledTopics,
  greetingOf,
  hasStandardSteps,
  instructionsIn,
  isStandardTopic,
  lossOf,
  mayHoldFacts,
  stepsOf,
  triggerOf
} from './copilotStudio/topics.js';
import { leavesOf, plainText } from '../ledger.js';
import { attempt, isHollow, listed, nameLeftovers, nameSpareFile, savedName } from './support.js';

/**
 * Microsoft Copilot Studio agents, from a solution (ZIP) or a workspace
 * folder of `*.mcs.yml` files. One export can hold several agents. Each agent,
 * each of its child agents and each AI Builder prompt becomes an assistant.
 *
 * Topics, flows and Microsoft's own connectors run only inside Power
 * Platform: they are listed as losses, each by name.
 *
 * @module shared/switchover/readers/copilotStudio
 */

const PRODUCT = 'copilot-studio';

const FILE_ATTACHMENT = '14';
const TRANSLATION = '10';
const VARIABLE = '12';
const TEST_CASE = '19';
const METRIC = '20';

export const copilotStudio = {
  id: PRODUCT,
  label: 'Microsoft Copilot Studio',

  detect(files) {
    return files.paths.some(isSolutionFile) || isWorkspace(files.paths);
  },

  read(files, ledger, assistants = []) {
    const context = {
      files,
      ledger,
      assistants,
      agentKeys: new Map(),
      unread: new Map(),
      lenient: new Map()
    };
    const roots = findRoots(files);
    context.roots = roots;
    for (const root of roots) {
      const load = root.workspace ? loadWorkspace : loadSolution;
      const what = say`List of the parts of the export`;
      attempt(context, { places: [], what }, () => load(context, root));
      attempt(context, { places: [], what }, () => loadSurroundings(context, root));
    }
    // All agents first: one can hand work to another of a later solution.
    for (const root of roots) {
      for (const bot of root.bots) {
        bot.assistant = newAssistant(context, bot.schema || 'agent', { name: bot.name });
        if (!context.agentKeys.has(bot.schema))
          context.agentKeys.set(bot.schema, bot.assistant.key);
      }
      readPrompts(context, root, (key, value) => newAssistant(context, key, value));
    }
    noteTwins(context, roots);
    for (const root of roots) readRoot(context, root);

    settleLenient(context);
    for (const path of files.paths) {
      if (!ledger.has(path))
        nameSpareFile(files, ledger, path, SCREEN_CODE.test(path) ? SCREEN_FILE : SPARE_FILE);
    }
    settleRestUnread(context);
    noteLimits(context, roots);
    for (const assistant of context.assistants) delete assistant.connectorActions;
    return context.assistants;
  }
};

function newAssistant(context, key, value) {
  const taken = new Set(context.assistants.map(assistant => assistant.key));
  let free = key;
  for (let n = 2; taken.has(free); n += 1) free = `${key}#${n}`;
  const assistant = {
    key: free,
    product: PRODUCT,
    starters: [],
    capabilities: {},
    files: [],
    links: [],
    actions: [],
    mcpServers: [],
    helpers: [],
    connectorActions: [],
    ...value
  };
  context.assistants.push(assistant);
  return assistant;
}

const SPARE_FILE = say`Nothing in the export names this file, so no app got it. If it belongs to an agent, add it to the project of that app by hand.`;

/** Program code of a user interface that came with an agent. */
const SCREEN_CODE = /(^|\/)uxagentprojects\/|\.(tsx|jsx|vue|compiled|map)$/i;
const SCREEN_FILE = say`Program code of a user interface. iHub apps have a screen of their own, so no app got it. It is no knowledge for an app either; keep the export if you still need it.`;

/** One agent in two exports, such as a solution and a workspace folder, becomes two apps. */
function noteTwins({ ledger }, roots) {
  const bySchema = new Map();
  for (const root of roots) {
    for (const bot of root.bots) {
      if (bot.schema)
        bySchema.set(bot.schema, [...(bySchema.get(bot.schema) || []), { root, bot }]);
    }
  }
  for (const twins of bySchema.values()) {
    if (twins.length < 2) continue;
    const places = listed(twins.map(({ root }) => root.prefix || say`the top folder`));
    for (const { bot } of twins) {
      ledger.note({
        assistant: bot.assistant.key,
        what: say`The same agent more than once`,
        outcome: 'manual',
        why: say`The upload holds it ${twins.length} times (${places}). Each became an app of its own. Keep one of them.`
      });
    }
  }
}

const holdsConnector = root =>
  root.connectors.size > 0 || root.paths.some(path => /(^|\/)connectors\/[^/]+\//i.test(path));

/** What Microsoft leaves out of every export, so that no file can show it. */
function noteLimits(context, roots) {
  const { ledger } = context;
  ledger.note({
    what: say`Past chats, statistics, and comments inside topics`,
    why: say`Microsoft puts none of these into an export.`
  });
  if (roots.some(root => !root.workspace)) {
    ledger.note({
      what: say`Parts that were added to the agent later`,
      outcome: 'manual',
      why: say`A solution holds only what was put into it. If "Add required objects" was not used before the export, tools, flows or files can be missing. Compare the lists in Copilot Studio with this report.`
    });
  }
  if (roots.some(root => root.bots.length > 0)) {
    ledger.note({
      what: say`Settings of the channels`,
      why: say`An export can lack the details of the channels, such as Teams or a website. Look them up in Copilot Studio under Channels if you still need them.`
    });
  }
  const tables = roots.filter(root => !root.workspace).flatMap(tablesIn);
  if (tables.length > 0) {
    ledger.note({
      what: say`Rows of the tables: ${listed([...new Set(tables)])}`,
      why: say`A solution holds how its tables are built, never their rows. If the app needs the content, export the rows from Power Apps as Excel or CSV files and add them to the project.`
    });
  }
  if (roots.some(root => root.workspace)) {
    ledger.note({
      what: say`Uploaded files and connectors`,
      outcome: 'manual',
      why: roots.some(root => root.workspace && holdsConnector(root))
        ? say`A workspace folder holds an uploaded file or a custom connector only if someone downloaded it. If one is missing, export the agent as a solution.`
        : say`A workspace folder holds an uploaded file only if someone downloaded it, and never the description of a custom connector. Export the agent as a solution to get both.`
    });
  }
}

function readRoot(context, root) {
  const byBot = new Map(root.bots.map(bot => [bot.schema, bot]));
  attachCollections(context, root, byBot);

  // Child agents before the rest: their tools and sources belong to them.
  const owners = new Map();
  for (const part of root.components) {
    if (part.data?.value.kind !== 'AgentDialog' || part.off) continue;
    const bot = byBot.get(part.bot);
    if (!bot) continue;
    const before = context.assistants.length;
    const child = onPart(context, bot.assistant, part, () =>
      readChildAgent(context, bot.assistant, part)
    );
    part.own = child ?? context.assistants[before] ?? null;
    if (part.own) owners.set(part.schema, part.own);
  }

  const names = new Map(root.components.map(part => [part.schema, part]));
  // A skill can name the file with its text, and the file its skill: one of the two is enough.
  for (const skill of root.components.filter(part => kindOf(part) === 'InlineAgentSkill')) {
    const bundle = bundleOf(skill.data?.value);
    const file = root.components.find(part => isBundle(part, bundle));
    if (!file) continue;
    file.isBundle = true;
    if (!names.has(file.parent)) file.parent = skill.schema;
  }
  const parts = root.components.map(part => {
    // A file can belong to a skill, and the skill to a child agent.
    const above = [part];
    while (names.has(above.at(-1).parent) && !above.includes(names.get(above.at(-1).parent))) {
      above.push(names.get(above.at(-1).parent));
    }
    const bot = byBot.get(above.map(one => one.bot).find(Boolean));
    const owner = above.map(one => owners.get(one.parent)).find(Boolean);
    part.assistant = owner || bot?.assistant || null;
    part.skill = above.slice(1).find(one => kindOf(one) === 'InlineAgentSkill');
    return { part, bot, assistant: part.assistant };
  });
  for (const { part, assistant } of parts) {
    onPart(context, assistant, part, () => settleRemarks(context, assistant, part));
  }
  root.nameOf = schema => {
    const part = names.get(schema);
    return part && (part.data?.value.modelDisplayName || part.name || part.schema);
  };

  for (const bot of root.bots) {
    const own = parts.filter(entry => entry.bot === bot);
    const assistant = bot.assistant.key;
    const of = place => (place ? [[place.file, place.at]] : []);
    const settings = { places: of(bot.record), what: say`Settings of the agent`, assistant };
    attempt(context, settings, () => readRecord(context, bot.assistant, bot));
    attempt(context, { ...settings, places: of(bot.config) }, () =>
      readConfiguration(context, bot.assistant, bot, {
        hasMicrosoftSources: own.some(({ part }) =>
          MICROSOFT_SOURCES.has(part.data?.value.source?.kind)
        )
      })
    );
    const places = own
      .filter(({ part }) => kindOf(part) === 'GptComponentMetadata' && part.data)
      .map(({ part }) => [part.data.file, '']);
    attempt(context, { places, what: say`Instructions`, assistant }, () =>
      readMainInstructions(context, bot, own)
    );
  }
  for (const entry of parts) {
    onPart(context, entry.assistant, entry.part, () => readPart(context, root, entry));
  }
  for (const { part, assistant } of parts) {
    nameFlowOwner(root, assistant, part);
    noteMissingFlows(context, root, assistant, part);
  }
  for (const bot of root.bots) {
    const topics = parts
      .filter(({ part, bot: owner }) => owner === bot && isTopic(part))
      .map(({ part }) => part);
    const places = topics.map(part => [part.data.file, '']);
    attempt(context, { places, what: say`Topics`, assistant: bot.assistant.key }, () =>
      readTopics(context, root, bot, topics)
    );
  }
  const places = [];
  attempt(context, { places, what: say`Tests` }, () => readTests(context, parts));
  const records = { places, what: say`Names and descriptions of its parts` };
  attempt(context, records, () => settleRecords(context, parts));

  for (const [schema, child] of owners) {
    // A child agent runs on the model of its agent.
    child.model ||= byBot.get(names.get(schema).bot).assistant.model;
  }
  for (const assistant of [...root.bots.map(bot => bot.assistant), ...owners.values()]) {
    finishConnectors(context, assistant);
    const placeholders = { places, what: say`Placeholders`, assistant: assistant.key };
    attempt(context, placeholders, () => readPlaceholders(context, assistant, root.nameOf));
  }
  settleUnusedConnectors(context, root);
  const rest = { places, what: say`Other parts of the export` };
  attempt(context, rest, () => settleBookkeeping(context, root, parts));
  readFlows(context, root);
  attempt(context, rest, () => {
    if (root.workspace) readWorkspaceRest(context, root);
    else readSolutionRest(context, root);
  });
  for (const { record, config, assistant } of root.bots) {
    for (const place of [record, config]) {
      if (place) nameLeftovers(context.ledger, place.file, place.at, assistant);
    }
  }
  for (const { part, assistant } of parts) {
    for (const file of [part.source, part.meta?.file]) {
      if (!file) continue;
      if (assistant) nameLeftovers(context.ledger, file, '', assistant, ownName(part));
      else if (part.name) context.ledger.record(file, '', { name: part.name });
    }
  }
}

/** Read something about one part of an agent. An error costs this part only. */
function onPart(context, assistant, part, read) {
  const places = [part.source, part.meta?.file].filter(Boolean).map(file => [file, '']);
  return attempt(context, { places, what: titleOf(part), assistant: assistant?.key ?? null }, read);
}

/** What people call a part of an agent. The part with the instructions is the agent itself. */
const ownName = ({ data, name, base }) =>
  data?.value.kind === 'GptComponentMetadata' || name === base ? '' : name;

/** Fields that say how a file is built or stored, wherever they stand, and say nothing about the agent. */
const BOOKKEEPING =
  /^(\/configuration)?\/(mcs\.metadata\/(schemaName|bundle|manifestSchemaName)|syntax|deferredProvisioning|authoringModel|channels\/\d+\/id)(\/|$)/;
const AUTH_MODE = /\/authMode$/;

function settleBookkeeping(context, root, parts) {
  const { ledger } = context;
  const own = new Map();
  for (const { config, assistant } of root.bots) if (config) own.set(config.file, assistant);
  for (const { part, assistant } of parts) if (part.data) own.set(part.data.file, assistant);
  for (const [file, assistant] of own) {
    for (const [at] of leavesOf(ledger.valueAt(file))) {
      if (BOOKKEEPING.test(at)) {
        info(context, assistant, [file, at], say`Bookkeeping of Power Platform`);
      } else if (AUTH_MODE.test(at)) {
        info(
          context,
          assistant,
          [file, at],
          say`Way of signing in`,
          say`People sign in to iHub the way iHub is set up, and an integration has a sign-in of its own.`
        );
      }
    }
  }
}

const isTopic = part => part.data?.value.kind === 'AdaptiveDialog';

/** A flow or workflow a part names runs for the agent of this part. */
function nameFlowOwner(root, assistant, part) {
  if (!assistant || !part.data) return;
  for (const [at, value] of leavesOf(part.data.value)) {
    const flow = /\/(flow|workflow)Id$/i.test(at) && root.flows.get(idOf(value));
    if (flow) flow.owner ||= assistant.key;
  }
}

/** The flows a file names that nobody could parse. */
const FLOW_IN_TEXT =
  /\bflowId["']?[ \t]*:[ \t]*["']?(\{?[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\}?)/gi;

/** A topic or a trigger can run a flow the export only names: then nobody sees what it did. */
function noteMissingFlows({ files, ledger }, root, assistant, part) {
  const isTrigger = isObject(part.data?.value.externalTriggerSource);
  const isUnread = Boolean(part.unread) && kindOf(part) === 'AdaptiveDialog';
  if (!assistant || part.off || !(isTopic(part) || isTrigger || isUnread)) return;
  const named = isUnread
    ? [...files.text(part.source).matchAll(FLOW_IN_TEXT)].map(([, id]) => id)
    : leavesOf(part.data.value)
        .filter(([at, value]) => /\/flowId$/i.test(at) && plainText(value).trim() !== '')
        .map(([, value]) => value);
  const missing = named.map(idOf).filter(id => !root.flows.has(id));
  if (missing.length === 0) return;
  const title = (part.name || part.schema).trim();
  ledger.note({
    assistant: assistant.key,
    file: part.data?.file ?? part.source,
    what: isTrigger ? say`Flow behind the trigger "${title}"` : say`Flow of the topic "${title}"`,
    outcome: 'manual',
    why: say`It runs a flow that is not in this export, so this report cannot say what the flow does: ${listed([...new Set(missing)])}. ${
      root.workspace
        ? say`Export the agent as a solution to see it, or look it up in Power Automate.`
        : say`Add the flow to the solution and export it again, or look it up in Power Automate.`
    }`
  });
}

/** Lines whose end stands after a `#` without quotes, which YAML leaves out. */
function settleRemarks(context, assistant, part) {
  each(part.data?.value['#remarks'], '/#remarks').forEach(([, at]) =>
    fate(
      context,
      assistant,
      [part.data.file, at],
      say`${titleOf(part)}: text after "#"`,
      'manual',
      say`This line holds a "#" without quotes. What stands after it counts as a remark in this file format, so it was left out. If it belongs to the text, add it by hand.`
    )
  );
}

/** A text that was read although its lines had lost their indent: people have to compare it. */
function settleLenient(context) {
  for (const [path, fields] of context.lenient) {
    const root = context.roots.find(({ paths }) => paths.includes(path));
    const part = root?.components.find(({ source }) => source === path);
    const assistant =
      part?.own ?? part?.assistant ?? (root?.workspace ? root.bots[0]?.assistant : null) ?? null;
    for (const { key, until } of fields) {
      const why = until
        ? say`This file is damaged: the lines of this text have lost their indent. It was read all the same, up to the field "${until}". Compare it with the other product.`
        : say`This file is damaged: the lines of this text have lost their indent. It was read all the same, up to the end of the file. Compare it with the other product.`;
      if (key === 'instructions' && assistant?.instructions && !part?.off) {
        assistant.whyInstructions = why;
        continue;
      }
      const title = part ? titleOf(part) : say`File ${path}`;
      context.ledger.note({
        assistant: assistant?.key ?? null,
        what: say`${title}: the text "${key}"`,
        outcome: 'manual',
        file: path,
        why
      });
    }
  }
}

const TITLES = {
  AdaptiveDialog: name => say`Topic "${name}"`,
  TaskDialog: name => say`Tool "${name}"`,
  AgentDialog: name => say`Child agent "${name}"`,
  GptComponentMetadata: () => say`Instructions`,
  KnowledgeSourceConfiguration: name => say`Knowledge "${name}"`,
  ExternalTriggerConfiguration: name => say`Trigger "${name}"`,
  InlineAgentSkill: name => say`Skill "${name}"`,
  AgentHook: name => say`Hook "${name}"`,
  McpTool: name => say`MCP server "${name}"`,
  ConnectorTool: name => say`Tool "${name}"`,
  WorkflowTool: name => say`Tool "${name}"`
};

/** What a part is, and its name. */
function titleOf(part) {
  const kind = kindOf(part);
  const name = part.name || part.schema;
  return Object.hasOwn(TITLES, kind)
    ? TITLES[kind](name)
    : say`"${name}" (${kind || say`part without a kind`})`;
}

const UNREAD = say`This importer cannot read how this file is written, so nothing in it was moved. Open this part in Copilot Studio and take over by hand what you need; the text of the file stands in the details of this line. Only if it is cut off there, export the agent again.`;

const BLANK = say`This file is empty in the export, so there was nothing to move. Look at this part in Copilot Studio.`;

/** A part whose file is no readable YAML: its text, under its own name. */
function settleUnread(context, assistant, part) {
  const { shown, isBlank } = part.unread;
  const isMain = part.unread.kind === 'GptComponentMetadata';
  if (isMain && assistant && !part.off) {
    assistant.whyNoInstructions = say`The export holds them, but this importer cannot read the file. Copy them from Copilot Studio. Without them it is a plain chat.`;
  }
  const what = titleOf(part);
  if (part.off) info(context, assistant, [part.source, ''], what, say`Switched off.`);
  else
    fate(context, assistant, [part.source, ''], what, 'lost', isBlank ? BLANK : UNREAD, { shown });
}

/** Files that are no part of an agent, such as its settings. */
function settleRestUnread(context) {
  for (const [path, { shown, isBlank }] of context.unread) {
    const root = context.roots.find(({ paths }) => paths.includes(path));
    const assistant = root?.workspace ? root.bots[0]?.assistant : null;
    fate(context, assistant, [path, ''], say`File ${path}`, 'lost', isBlank ? BLANK : UNREAD, {
      shown
    });
  }
}

/** A component collection is shared by agents; its parts go to the first that uses it. */
function attachCollections(context, root, byBot) {
  const users = new Map();
  const path = root.paths.find(p => /(^|\/)assets\/bot_botcomponentcollectionset\.xml$/i.test(p));
  const links =
    path && enter(context, path)?.bot_botcomponentcollectionset?.bot_botcomponentcollection;
  for (const [link] of each(links, '')) {
    const collection = link?.['@botcomponentcollectionid.schemaname'];
    const bot = link?.['@botid.schemaname'];
    if (collection && byBot.has(bot))
      users.set(collection, [...(users.get(collection) || []), bot]);
  }
  for (const part of root.components) {
    if (!part.bot && part.collection) part.bot = users.get(part.collection)?.[0] || '';
  }
  for (const collection of root.collections) {
    const used = users.get(collection.schema) || [];
    info(context, null, [collection.file, ''], say`Component collection "${collection.name}"`);
    if (collection.config) {
      const what = say`Component collection "${collection.name}": its settings`;
      info(context, null, [collection.config, ''], what);
    }
    if (used.length > 1) {
      context.ledger.note({
        what: say`Component collection "${collection.name}"`,
        outcome: 'manual',
        file: collection.file,
        why: say`Several agents share it. Its files and tools went to ${byBot.get(used[0]).name} only; add them to ${used
          .slice(1)
          .map(name => byBot.get(name).name)
          .join(', ')} too.`
      });
    }
  }
}

function readChildAgent(context, parent, part) {
  const { file, value } = part.data;
  const child = newAssistant(context, `${parent.key}/${part.schema}`, {
    name: part.name,
    description: value.beginDialog?.description || part.description
  });
  const { ledger } = context;
  addHelper(
    context,
    parent,
    part.name,
    child.key,
    [file, '/beginDialog/kind'],
    say`Child agent "${part.name}"`
  );
  ledger.claim(...part.nameAt, { assistant: child.key, slot: 'name', what: say`Name` });
  ledger.claim(file, '/beginDialog/description', {
    assistant: child.key,
    slot: 'description',
    what: say`Description`
  });
  if (!value.beginDialog?.description) {
    ledger.claim(...part.descriptionAt, {
      assistant: child.key,
      slot: 'description',
      what: say`Description`
    });
  }
  readInstructions(context, child, file, '/settings', value.settings);
  for (const key of ['id', 'priority']) {
    info(context, child, [file, `/beginDialog/${key}`], say`Bookkeeping of the dialog`);
  }
  fate(
    context,
    child,
    [file, '/beginDialog/condition'],
    say`When it may be used`,
    'lost',
    say`The main agent used it only under a condition. In iHub it is an app of its own that people open.`
  );
  for (const key of ['inputs', 'inputType', 'outputType']) {
    fate(
      context,
      child,
      [file, `/${key}`],
      say`Values it exchanged with the main agent`,
      'lost',
      say`As an app of its own it gets only what the person writes.`
    );
  }
  info(context, child, [file, '/kind'], say`Kind of record`);
  return child;
}

/** The main instructions: the component the settings name, or the only one. */
function readMainInstructions(context, bot, own) {
  const { ledger } = context;
  const { assistant } = bot;
  const all = own.filter(({ part }) => part.data?.value.kind === 'GptComponentMetadata');
  const wanted = bot.config?.value.gPTSettings?.defaultSchemaName;
  const main = all.find(({ part }) => part.schema === wanted) || all[0];
  for (const { part } of all) {
    if (part === main?.part) continue;
    fate(
      context,
      assistant,
      [part.data.file, ''],
      say`Second set of instructions "${part.name}"`,
      'lost',
      say`The agent does not use it by default. An iHub app has one set of instructions.`
    );
  }
  if (!main) return;
  const { part } = main;
  const { file, value } = part.data;
  // The workspace has the name of the agent in its settings, if they are there.
  if (!assistant.name) {
    assistant.name = value.displayName || (part.nameAt[1] === '/#comments' ? '' : part.name);
    const at = value.displayName ? [file, '/displayName'] : part.nameAt;
    ledger.claim(...at, { assistant: assistant.key, slot: 'name', what: say`Name` });
  }
  for (const place of [[file, '/displayName'], part.nameAt]) {
    const other = ledger.valueAt(...place);
    info(
      context,
      assistant,
      place,
      say`Name in the instructions`,
      other === assistant.name ? '' : say`The app is called "${assistant.name}", like the agent.`
    );
  }
  assistant.description = part.description;
  ledger.claim(...part.descriptionAt, {
    assistant: assistant.key,
    slot: 'description',
    what: say`Description`
  });
  readInstructions(context, assistant, file, '', value);
}

// ---------------------------------------------------------------------------
// Parts of an agent

function readPart(context, root, { part, assistant }) {
  if (part.known) return;
  part.known = true;
  if (part.type === FILE_ATTACHMENT) {
    part.claim = readAttachment(context, root, assistant, part);
    return;
  }
  const { data } = part;
  if (part.unread) {
    settleUnread(context, assistant, part);
    return;
  }
  if (!data) {
    // A data file that cannot be read has its own line.
    return;
  }
  const { file, value } = data;
  const whole = [file, ''];
  const name = part.name || part.schema;
  const kind = kindOf(part);
  if (kind === 'GptComponentMetadata' && assistant) return;
  if (isTopic(part) && assistant) return;
  if (part.type === TEST_CASE && assistant) return;
  if (!assistant) {
    fate(
      context,
      null,
      whole,
      say`"${name}" (${kind || say`part without a kind`})`,
      'lost',
      say`It belongs to no agent of this export, so no app got it. Export it together with the agent that uses it.`
    );
    return;
  }

  if (kind === 'AgentDialog') {
    if (part.off) info(context, assistant, whole, say`Child agent "${name}"`, say`Switched off.`);
  } else if (kind === 'TaskDialog') {
    part.known = readTool(context, root, assistant, part);
  } else if (kind === 'InlineAgentSkill') {
    const files = root.components.filter(
      other => other.skill === part && other.type === FILE_ATTACHMENT
    );
    readSkill(context, root, assistant, part, files, file => {
      readPart(context, root, { part: file, assistant });
      return file.claim;
    });
  } else if (readCapability(context, root, assistant, part)) {
    // It has its line.
  } else if (kind === 'KnowledgeSourceConfiguration') {
    part.known = readKnowledge(context, root, assistant, part);
  } else if (kind === 'ExternalTriggerConfiguration') {
    readTrigger(context, root, assistant, part);
  } else if (/Entity$/.test(kind)) {
    fate(
      context,
      assistant,
      whole,
      say`Entity "${name}"`,
      'lost',
      say`It told topics how to recognise a value in a message. Topics are not moved.`
    );
  } else if (part.type === VARIABLE || kind === 'GlobalVariableComponent') {
    fate(
      context,
      assistant,
      whole,
      say`Variable "${name}"`,
      'lost',
      say`It carried a value from topic to topic. Topics are not moved.`
    );
  } else if (kind === 'SkillDefinition') {
    const actions = [value.actions].flat().filter(isObject);
    fate(
      context,
      assistant,
      whole,
      say`Skill "${name}"`,
      'lost',
      say`An outside program (Bot Framework skill). iHub cannot call it. Number of its actions: ${actions.length}.`
    );
  } else if (kind === 'DefaultFeedbackCollection' || kind === 'NoFeedbackCollection') {
    const off = kind === 'NoFeedbackCollection';
    fate(
      context,
      assistant,
      whole,
      off ? say`Feedback buttons switched off` : say`Feedback buttons`,
      'changed',
      off
        ? say`iHub shows its own feedback buttons under every answer.`
        : say`iHub has its own feedback buttons under every answer.`
    );
  } else if (kind === 'ContentModerationSettings') {
    fate(
      context,
      assistant,
      [file, '/moderatedCustomResponse'],
      say`Own text for blocked questions`,
      'lost',
      say`An app has no text of its own for this. iHub shows its standard message.`
    );
    info(context, assistant, [file, '/kind'], say`Kind of record`);
  } else if (/Voice|Ivr/.test(kind)) {
    fate(
      context,
      assistant,
      whole,
      say`Settings for phone calls`,
      'lost',
      say`An iHub app cannot be reached by phone.`
    );
  } else if (part.type === TRANSLATION) {
    fate(
      context,
      assistant,
      whole,
      say`Translation "${name}"`,
      'lost',
      say`It translates the texts of topics, and topics are not moved. Translations of the app are entered in the app editor.`
    );
  } else if (part.type === METRIC) {
    fate(
      context,
      assistant,
      whole,
      say`Own statistic "${name}"`,
      'lost',
      say`iHub counts other things. An app cannot bring its own.`
    );
  } else {
    // Another kind stays unclaimed, so that it shows as "not recognised".
    part.known = false;
  }
}

/** @returns {object|null} The claim on the file, for whatever else belongs to it. */
function readAttachment(context, root, assistant, part) {
  const { files, ledger } = context;
  const { meta, skill } = part;
  const isOff = part.off || skill?.off;
  // Every skill has a file of the same name: beside the export, nobody can tell whose it is.
  const isClear = !skill || root.components.filter(other => other.skill).length === 1;
  const beside =
    part.attachments.length === 0 && !isOff && assistant && isClear
      ? findBeside(context, part)
      : {};
  const path = part.attachments[0] ?? beside.path;
  if (path && !ledger.has(path)) ledger.addFile(path, files.bytes(path));
  const own = fileName(part, meta.value.filedata);
  const { what, ...named } = skill
    ? skillFile(
        assistant ?? { files: [] },
        skill.name || skill.schema,
        part.isBundle ? 'SKILL.md' : own
      )
    : { name: own, what: say`File ${part.name}` };
  if (isOff || !assistant) {
    const [outcome, why] = isOff
      ? ['info', say`Switched off.`]
      : ['lost', say`It belongs to no agent of this export.`];
    const places = [
      ...(path ? [[path, '']] : []),
      part.nameAt,
      [meta.file, '/botcomponent/filedata']
    ];
    for (const [file, at] of places) {
      ledger.settle(file, at, { assistant: assistant?.key, what, outcome, why });
    }
    return null;
  }
  const claim = {
    assistant: assistant.key,
    slot: `file:${assistant.files.length}`,
    what
  };
  assistant.files.push({
    ...(path && {
      ...(skill && { todo: named.todo }),
      bytes: files.bytes(path),
      why: joined([
        part.isBundle && say`The text of the skill is this file of the export: ${path}.`,
        beside.why,
        named.why
      ])
    }),
    name: named.name,
    ...(!path && {
      why:
        beside.why ||
        say`The solution names this file but does not contain it. Download it from Copilot Studio or take your own copy, and add it to the project of the app.`
    })
  });
  if (path) ledger.claim(path, '', claim);
  ledger.claim(...part.nameAt, { ...claim, reference: true });
  ledger.claim(meta.file, '/botcomponent/filedata', { ...claim, reference: true });
  settleRoutingHint(context, assistant, part, what);
  return claim;
}

/** A file the solution only names, uploaded beside it under its own name. */
function findBeside({ files, ledger }, part) {
  const name = savedName(fileName(part, part.meta.value.filedata));
  const found = files.paths.filter(
    path => !ledger.has(path) && savedName(files.nameOf(path)) === name
  );
  if (found.length > 1) {
    return {
      why: say`The solution names this file but does not contain it, and the upload holds several with this name (${listed(found)}). Add the right one by hand.`
    };
  }
  return found.length === 0
    ? {}
    : {
        path: found[0],
        why: say`The solution only names this file. The one uploaded beside it (${found[0]}) was taken; check that it is the right one.`
      };
}

/** The name people gave a file, with the ending of the stored one if theirs has none. */
function fileName(part, filedata) {
  let stored = textOf(filedata);
  try {
    stored = decodeURIComponent(stored);
  } catch {
    // Not encoded.
  }
  const ending = /\.[a-z0-9]{1,8}$/i;
  if (!part.name) return stored || 'file';
  return ending.test(part.name) ? part.name : part.name + (ending.exec(stored)?.[0] || '');
}

/** The description of a source or file, which tells the model when to look there. */
function settleRoutingHint(context, assistant, part, what) {
  if (
    /^This knowledge source (searches information|answers questions) .*(found|contained) in/i.test(
      part.description
    )
  ) {
    info(
      context,
      assistant,
      part.descriptionAt,
      say`${what}: description`,
      say`The standard text of Copilot Studio.`
    );
    return;
  }
  fate(
    context,
    assistant,
    part.descriptionAt,
    say`${what}: when to look there`,
    'lost',
    say`It told the model when to use this source. iHub searches all files and pages of the project every time.`
  );
}

const MICROSOFT_SOURCES = new Set([
  ...['SharePointSearchSource', 'GraphConnectorSearchSource', 'EmailSearchSource'],
  ...['MeetingSearchSource', 'TeamsMessageSearchSource', 'OneDriveSearchSource']
]);

const LOST_SOURCES = {
  FederatedStructuredSearchSource: say`It searched a business system through a Microsoft connector`,
  GraphConnectorSearchSource: say`It searched content that a Microsoft 365 connector collects`,
  AzureAISearchSource: say`It searched an index in Azure AI Search`,
  AzureOpenAIOnYourDataKnowledgeSource: say`It searched data connected to Azure OpenAI`,
  FabricAISkillSource: say`It asked a data agent of Microsoft Fabric`,
  BingCustomSearchSource: say`It searched the web with a custom Bing search`,
  CustomKnowledgeSource: say`A topic delivered its content`,
  EmailSearchSource: say`It searched e-mails`,
  MeetingSearchSource: say`It searched meetings`,
  TeamsMessageSearchSource: say`It searched Teams messages`
};

/** @returns {boolean} Whether this kind of source is known. */
function readKnowledge(context, root, assistant, part) {
  const { file, value } = part.data;
  const { ledger } = context;
  const source = isObject(value.source) ? value.source : {};
  const what = say`Knowledge "${part.name}"`;
  const whole = [file, ''];
  if (part.off) {
    info(context, assistant, whole, what, say`Switched off.`);
    return true;
  }
  const url = source.kind === 'PublicSiteSearchSource' ? source.site : source.siteUrl;
  if (
    (source.kind === 'PublicSiteSearchSource' || source.kind === 'WebsiteKnowledgeSource') &&
    /^https?:\/\//i.test(url || '')
  ) {
    const slot = `link:${assistant.links.length}`;
    assistant.links.push({ url, title: part.name || url });
    for (const [from, at] of [[file, '/source/site'], [file, '/source/siteUrl'], part.nameAt]) {
      ledger.claim(from, at, {
        assistant: assistant.key,
        slot,
        what: say`Web page ${url}`,
        reference: true
      });
    }
    // The kind of source is what says "the whole site".
    for (const at of ['/source/kind', '/source/includeSubPages']) {
      if (at.endsWith('SubPages') && source.includeSubPages === false) continue;
      fate(
        context,
        assistant,
        [file, at],
        say`Pages below ${url}`,
        'manual',
        say`Copilot Studio searched the whole site below this address. iHub reads this one page. Add the pages that matter with the site search of the project.`
      );
    }
    info(context, assistant, [file, '/source/includeSubPages'], say`Only this page`);
    fate(
      context,
      assistant,
      [file, '/source/triggerCondition'],
      say`${what}: when it may be used`,
      'changed',
      say`It was not used for every question. The iHub app always searches its whole project.`
    );
    info(context, assistant, [file, '/kind'], say`Kind of record`);
    settleRoutingHint(context, assistant, part, what);
    return true;
  }
  if (/^SharePoint(Search|Knowledge)Source$/.test(source.kind)) {
    fate(
      context,
      assistant,
      whole,
      say`SharePoint: ${source.site || part.name}`,
      'lost',
      say`It searched this place with the rights of each person. The export holds only its address. Add the documents that matter to the project of the app.`
    );
  } else if (source.kind === 'DataverseStructuredSearchSource') {
    const tables = tablesOf(context, root, source.skillConfiguration);
    fate(
      context,
      assistant,
      whole,
      say`Dataverse tables: ${tables.join(', ') || part.name}`,
      'lost',
      say`It looked up rows in these tables. The export holds only their names, and iHub has no access to Dataverse.`
    );
  } else if (source.kind === 'FileGroupKnowledgeSource') {
    fate(
      context,
      assistant,
      [file, '/source/instructions'],
      say`${what}: instructions for these files`,
      'lost',
      say`They told the agent how to use this group of files. Add them to the instructions of the app if they still matter.`
    );
    fate(
      context,
      assistant,
      whole,
      what,
      'lost',
      say`It put uploaded files into a group. The files have lines of their own; an iHub project has no groups.`
    );
  } else if (LOST_SOURCES[source.kind]) {
    fate(
      context,
      assistant,
      whole,
      what,
      'lost',
      say`${LOST_SOURCES[source.kind]}. The export does not hold the content, and iHub cannot reach it this way.`
    );
  } else {
    return false;
  }
  settleRoutingHint(context, assistant, part, what);
  return true;
}

/** The tables behind a Dataverse source: source → search → its entries. */
function tablesOf(context, root, configuration) {
  const read = pattern =>
    root.paths.filter(path => pattern.test(path)).map(path => enter(context, path));
  const search = read(/(^|\/)dvtablesearchs\/[^/]+\/[^/]+\.xml$/i)
    .map(value => value?.dvtablesearch)
    .find(entry => entry && textOf(entry.name) === configuration);
  if (!search) return [];
  return read(/(^|\/)dvtablesearchentities\/[^/]+\/[^/]+\.xml$/i)
    .map(value => value?.dvtablesearchentity)
    .filter(
      entry =>
        idOf(textOf(entry?.dvtablesearch?.dvtablesearchid)) === idOf(search['@dvtablesearchid'])
    )
    .map(entry => textOf(entry.entitylogicalname) || textOf(entry.name));
}

function readTrigger(context, root, assistant, part) {
  const { file, value } = part.data;
  const flow = root.flows.get(idOf(value.externalTriggerSource?.flowId));
  if (flow) flow.owner ||= assistant.key;
  const from = value.extensionData?.triggerConnectionType;
  fate(
    context,
    assistant,
    [file, ''],
    say`Trigger "${part.name}"${from ? ` (${from})` : ''}`,
    part.off ? 'info' : 'lost',
    part.off
      ? say`Switched off.`
      : say`The agent started by itself on this event. An iHub app starts when someone writes. For work without a person, iHub has workflows with a schedule or a webhook.`
  );
}

/** All tests of an agent are one line; its details hold each question under the name of the test. */
function readTests(context, parts) {
  for (const assistant of new Set(parts.map(entry => entry.assistant))) {
    const tests = parts
      .filter(({ part }) => assistant && part.assistant === assistant && part.type === TEST_CASE)
      .map(({ part }) => part);
    const inUse = tests.filter(part => !part.off && !part.unread);
    const settle = (own, slot, outcome, why) =>
      together(
        context,
        assistant,
        slot,
        own.flatMap(part => [
          ...(part.data ? [[part.data.file, '']] : []),
          ...(part.meta ? [[part.meta.file, `${part.meta.at}/category`]] : [])
        ]),
        say`Tests: ${listed(own.map(part => part.name || part.schema))}`,
        outcome,
        why
      );
    settle(
      inUse,
      'tests',
      'lost',
      say`Their questions are not imported. Use them for the comparison of old and new answers.`
    );
    settle(
      tests.filter(part => part.off),
      'tests:off',
      'info',
      say`Switched off.`
    );
  }
}

// ---------------------------------------------------------------------------
// Topics

function readTopics(context, root, bot, topics) {
  const { ledger } = context;
  const { assistant } = bot;
  const english = String(bot.record?.value.language ?? '1033') === '1033';
  const missing = new Set();
  const called = new Set(
    root.components
      .flatMap(part => calledTopics(part.data?.value))
      .map(schema => withoutAgent(schema))
  );
  const standard = [];
  const translated = [];

  for (const part of topics) {
    const { file, value } = part.data;
    const whole = [file, ''];
    if (isStandardTopic(value)) {
      standard.push(part);
      continue;
    }
    const topicName = (part.name || part.schema).trim();
    const name = say`Topic "${topicName}"`;
    if (part.off) {
      info(context, assistant, whole, name, say`Switched off.`);
      continue;
    }
    for (const schema of calledTopics(value)) if (!isHeld(root, schema)) missing.add(schema);
    for (const [step] of stepsOf(value)) {
      const flow = step.flowId && root.flows.get(idOf(step.flowId));
      if (flow) flow.owner ||= assistant.key;
    }
    for (const [at] of instructionsIn(value)) {
      fate(
        context,
        assistant,
        [file, at],
        say`Instructions inside topic "${topicName}"`,
        'lost',
        say`They counted only for answers of this topic, besides the instructions of the agent. Add them to the instructions of the app if they still matter.`
      );
    }
    if (readGreeting(context, assistant, file, value)) {
      fate(
        context,
        assistant,
        whole,
        say`${name}, all but its text`,
        'lost',
        say`Pictures, cards, further texts and steps at the start of a chat. The iHub app greets with one text.`
      );
      continue;
    }
    if (!english && hasStandardSteps(value, part.schema)) {
      translated.push(part);
      continue;
    }
    fate(
      context,
      assistant,
      whole,
      say`${name} (${triggerOf(value, called.has(withoutAgent(part.schema)))})`,
      'lost',
      lossOf(value),
      { secret: secretsIn(value) }
    );
  }

  const list = parts => parts.map(part => (part.name || part.schema).trim()).join(', ');
  const placesOf = parts => parts.map(part => [part.data.file, '']);
  together(
    context,
    assistant,
    'topics:standard',
    placesOf(standard),
    say`Standard topics, unchanged: ${list(standard)}`,
    'info',
    say`Every new agent has them. The app greets, thanks and asks back by itself.`
  );
  const toRead = translated.filter(part => mayHoldFacts(part.data.value));
  const plain = translated.filter(part => !toRead.includes(part));
  together(
    context,
    assistant,
    'topics:translated',
    placesOf(plain),
    say`Standard topics in the language of the agent: ${list(plain)}`,
    'info',
    say`Their steps are the standard ones. Their texts could not be compared, but hold no number or address. The app greets, thanks and asks back by itself.`
  );
  together(
    context,
    assistant,
    'topics:read',
    placesOf(toRead),
    say`Standard topics whose text you should read: ${list(toRead)}`,
    'manual',
    say`Their steps are the standard ones, but the text can hold facts of yours, such as whom to call. If so, add these to the instructions.`
  );
  for (const schema of missing) {
    ledger.note({
      assistant: assistant.key,
      what: say`Topic ${schema}`,
      why: say`Another topic calls it, but the export does not hold it.`
    });
  }
}

/** The name of a topic inside its agent: without its settings a folder does not say how that is called. */
const withoutAgent = schema => schema.slice(schema.indexOf('.')).toLowerCase();

/** Whether the export has a topic, under its full name or, in a folder, as a file. */
function isHeld(root, schema) {
  const wanted = schema.toLowerCase();
  const own = withoutAgent(schema);
  return (
    root.components.some(part =>
      [wanted, ...(root.bots[0]?.schema ? [] : [own])].includes(part.schema.toLowerCase())
    ) ||
    root.paths.some(path => {
      const lower = path.slice(root.prefix.length).toLowerCase();
      return lower.startsWith(`botcomponents/${wanted}/`);
    })
  );
}

/** A start topic that greets: its text is the greeting, its quick replies are starters. */
function readGreeting(context, assistant, file, topic) {
  const greeting = greetingOf(topic);
  if (!greeting || assistant.greeting) return false;
  const text = greetingText(assistant, greeting.text);
  if (!text) return false;
  assistant.greeting = text;
  const { ledger } = context;
  ledger.claim(file, greeting.at, {
    assistant: assistant.key,
    slot: 'greeting',
    what: say`Greeting`
  });
  for (const { text: reply, at } of greeting.replies) {
    const slot = `starter:${assistant.starters.length}`;
    assistant.starters.push({ text: reply });
    ledger.claim(file, `${at}/text`, {
      assistant: assistant.key,
      slot,
      what: say`Button at the start`
    });
    info(context, assistant, [file, `${at}/kind`], say`Kind of record`);
  }
  for (const at of [
    '/kind',
    '/beginDialog/kind',
    '/beginDialog/id',
    '/beginDialog/actions/0/kind',
    '/beginDialog/actions/0/id'
  ]) {
    info(context, assistant, [file, at], say`Kind of record`);
  }
  info(
    context,
    assistant,
    [file, '/beginDialog/actions/0/activity/speak'],
    say`Greeting for phone calls`,
    say`Only spoken, never shown in a chat.`
  );
  return true;
}

// ---------------------------------------------------------------------------
// Everything around the agents

const RECORD_FIELDS = [
  ...['@schemaname', 'componenttype', 'iscustomizable', 'statecode', 'statuscode', 'parentbotid'],
  ...['parentbotcomponentid', 'parentbotcomponentcollectionid', 'iconurl', 'language', 'helplink'],
  ...['accentcolor', 'reusepolicy', 'timezoneruleversionnumber', 'overriddencreatedon']
];

/** What is left of each `botcomponent.xml`, or of the metadata in a workspace file. */
function settleRecords(context, parts) {
  for (const assistant of new Set(parts.map(entry => entry.assistant))) {
    const own = parts.filter(entry => entry.assistant === assistant).map(({ part }) => part);
    together(
      context,
      assistant,
      'parts:names',
      // The name of a part nobody recognised stays unclaimed, like the part.
      own.filter(part => part.known).flatMap(part => [part.nameAt, part.descriptionAt]),
      say`Names and descriptions of its parts`,
      'info',
      say`Each part has a line of its own.`
    );
    together(
      context,
      assistant,
      'parts:records',
      own.flatMap(({ meta, links }) => [
        ...(meta ? RECORD_FIELDS.map(field => [meta.file, `${meta.at}/${field}`]) : []),
        ...(links ? [[links, '']] : [])
      ]),
      say`Bookkeeping of Power Platform`,
      'info',
      ''
    );
  }
}

/** Folders and sections of a solution that are never part of an agent. */
const OTHER_FOLDERS = {
  canvasapps: say`Canvas apps`,
  webresources: say`Web resources`,
  pluginassemblies: say`Plug-ins`,
  sdkmessageprocessingsteps: say`Plug-ins`,
  appactions: say`Buttons of Power Apps`,
  appsettings: say`Settings of Power Apps`,
  reports: say`Reports`,
  controls: say`Controls of Power Apps`,
  entities: say`Tables`,
  roles: say`Security roles`,
  dashboards: say`Dashboards`,
  formulas: say`Table formulas`,
  optionsets: say`Choice lists of tables`
};
const OTHER_SECTIONS = {
  Entities: say`Tables, their forms and views`,
  EntityRelationships: say`Relations between tables`,
  EntityMaps: say`Relations between tables`,
  Roles: say`Security roles`,
  FieldSecurityProfiles: say`Security roles`,
  AppModules: say`Model-driven apps`,
  AppModuleSiteMaps: say`Model-driven apps`,
  SiteMap: say`Model-driven apps`,
  Dashboards: say`Dashboards`,
  WebResources: say`Web resources`,
  CanvasApps: say`Canvas apps`,
  optionsets: say`Choice lists of tables`,
  Templates: say`Document templates`,
  CustomControls: say`Controls of Power Apps`,
  EntityDataProviders: say`Data providers`,
  OrganizationSettings: say`Settings of the environment`,
  SolutionPluginAssemblies: say`Plug-ins`,
  SdkMessageProcessingSteps: say`Plug-ins`,
  RibbonDiffXml: say`Buttons of Power Apps`
};
const NOT_AN_AGENT = say`Part of the Power Platform solution, not of an agent. iHub has no counterpart; keep the solution if you still need it.`;

/** A table in the solution file by the name people see, else the one inside. */
const tableName = entity =>
  String(entity?.Name?.['@LocalizedName'] || textOf(entity?.Name) || '').trim();

/** The tables a solution brings along: in its one large file, or a folder each. */
function tablesIn(root) {
  const names = new Map();
  const add = name => name && !names.has(name.toLowerCase()) && names.set(name.toLowerCase(), name);
  const { value } = root.customizations ?? {};
  for (const [entity] of each(value?.Entities?.Entity, '')) add(tableName(entity));
  for (const path of root.paths) {
    add(/^entities\/([^/]+)\//i.exec(path.slice(root.prefix.length))?.[1]);
  }
  return [...names.values()];
}

/** What a file of an unpacked solution describes that is no part of an agent. */
function describesOther(relative) {
  if (/^other\/relationships(\.xml|\/)/i.test(relative)) return say`Relations between tables`;
  const [folder, item, ...below] = relative.split('/');
  const what =
    Object.hasOwn(OTHER_FOLDERS, folder.toLowerCase()) && OTHER_FOLDERS[folder.toLowerCase()];
  if (what && item) {
    const name = below.length > 0 ? item : item.replace(/(\.data|\.meta)?\.xml$/i, '');
    return folder.toLowerCase() === 'entities' ? say`Table "${name}"` : say`${what}: ${name}`;
  }
  return null;
}

/** The connector a file such as `Connector/new_tickets_script.csx` belongs to. */
function connectorByFile(root, path) {
  const stem = connectorStem(path);
  return [...root.connectors.values()].find(
    ({ code, definition, parameters }) =>
      code === path || [definition, parameters].some(file => file && connectorStem(file) === stem)
  );
}

function readSolutionRest(context, root) {
  const { ledger } = context;
  const relative = path => path.slice(root.prefix.length);
  const at = (path, pointer) => [path, pointer];

  if (root.customizations) {
    const { file, value } = root.customizations;
    const top = '/ImportExportXml';
    for (const [entity, below] of each(value.Entities?.Entity, `${top}/Entities/Entity`)) {
      const name = tableName(entity);
      if (name) fate(context, null, at(file, below), say`Table "${name}"`, 'lost', NOT_AN_AGENT);
    }
    for (const [section, what] of Object.entries(OTHER_SECTIONS)) {
      const place = at(file, `${top}/${section}`);
      if (isHollow(ledger.valueAt(...place) ?? null)) {
        info(context, null, place, say`Empty sections of the solution`, say`Empty.`);
      } else fate(context, null, place, what, 'lost', NOT_AN_AGENT);
    }
    for (const key of Object.keys(value)) {
      if (key.startsWith('@'))
        info(context, null, at(file, `${top}/${key}`), say`Version of Power Platform`);
    }
    info(context, null, at(file, `${top}/Languages`), say`Languages of the environment`);
    info(
      context,
      null,
      at(file, `${top}/connectionreferences`),
      say`Names of the connections`,
      say`The sign-ins themselves are never in an export.`
    );
  }

  readDataverseSkills(context, root);
  readRecords(context, root);
  settleBareSettings(context, root);
  for (const path of root.paths) {
    const part = { places: [[path, '']], what: say`File ${relative(path)}` };
    attempt(context, part, () => readSolutionFile(context, root, path));
  }
}

function readSolutionFile(context, root, path) {
  const { files, ledger } = context;
  const name = path.slice(root.prefix.length).toLowerCase();
  const at = (file, pointer) => [file, pointer];
  if (name === 'solution.xml' || name === 'other/solution.xml') readManifest(context, path);
  else if (name === '[content_types].xml') {
    if (enter(context, path) !== undefined)
      info(context, null, at(path, ''), say`File list of the ZIP`);
  } else if (/^assets\/botcomponent_[^/]+\.xml$/.test(name)) {
    if (enter(context, path) !== undefined) {
      info(context, null, at(path, ''), say`Which tool uses which connection, flow or table`);
    }
  } else if (/^assets\/bot_botcomponentcollectionset\.xml$/.test(name)) {
    if (enter(context, path) !== undefined) {
      info(context, null, at(path, ''), say`Which agent uses which component collection`);
    }
  } else if (/^dvtablesearch(s|entities)\//.test(name)) {
    if (enter(context, path) !== undefined) {
      info(
        context,
        null,
        at(path, ''),
        say`Tables a knowledge source searches`,
        say`They are named at the knowledge source.`
      );
    }
  } else if (/^environmentvariabledefinitions\//.test(name)) {
    readEnvironmentVariable(context, path);
  } else if (/^connectors?\//.test(name) && !ledger.has(path)) {
    // A script of a connector, or a file the solution does not list.
    ledger.addFile(path, files.bytes(path));
    if (/\.csx?$/.test(name)) {
      const connector = connectorByFile(root, path);
      fate(
        context,
        connector?.owner,
        at(path, ''),
        say`Program code of connector "${connector?.name || files.nameOf(path)}"`,
        'lost',
        connector?.isServer
          ? say`This code is the MCP server itself. It runs only inside Power Platform, so it is not moved.`
          : say`The connector has program code of its own, which can change requests and answers. iHub does not run it; check whether the tool still works.`
      );
    }
  } else if (!ledger.has(path)) {
    readOtherFile(context, root, path);
  }
}

/** Files of an unpacked solution beside the agents. What it does not know stays for `nameSpareFile`. */
function readOtherFile(context, root, path) {
  const { files, ledger } = context;
  const relative = path.slice(root.prefix.length);
  const flowId = /^workflows\/.*?-([0-9a-f-]{36})\.json\.data\.xml$/i.exec(relative)?.[1];
  const flow = flowId && root.flows.get(idOf(flowId));
  const what = describesOther(relative);
  if (flow) {
    ledger.addFile(path, files.bytes(path));
    const assistant = flow.owner ? { key: flow.owner } : null;
    info(context, assistant, [path, ''], say`Flow "${flow.name}": entry in the solution`);
  } else if (what) {
    ledger.addFile(path, files.bytes(path));
    // All files of one table are one line.
    const [folder, item] = relative.toLowerCase().split('/');
    const group = `solution:${folder}/${item}`;
    fate(context, null, [path, ''], what, 'lost', NOT_AN_AGENT, { group });
  } else if (/\.xml$/i.test(relative)) {
    readUnknownRecord(context, root, path);
  }
}

function readManifest(context, path) {
  const value = enter(context, path);
  const manifest = value?.ImportExportXml?.SolutionManifest;
  if (!isObject(manifest)) return;
  const top = '/ImportExportXml';
  const needed = each(manifest.MissingDependencies?.MissingDependency, '').map(
    ([entry]) =>
      entry?.Required?.['@displayName'] || entry?.Required?.['@schemaName'] || say`unnamed`
  );
  const missing = [path, `${top}/SolutionManifest/MissingDependencies`];
  if (needed.length === 0)
    info(context, null, missing, say`Empty sections of the solution`, say`Empty.`);
  else {
    fate(
      context,
      null,
      missing,
      say`Parts the solution needs but does not hold: ${joined([...new Set(needed)], ', ')}`,
      'lost',
      say`Microsoft lists them in the export itself. They come from other solutions.`
    );
  }
  info(
    context,
    null,
    [path, `${top}/SolutionManifest/RootComponents`],
    say`List of the parts of the solution`
  );
  for (const key of [
    'UniqueName',
    'LocalizedNames',
    'Descriptions',
    'Version',
    'Managed',
    'Publisher'
  ]) {
    info(
      context,
      null,
      [path, `${top}/SolutionManifest/${key}`],
      say`Name, version and publisher of the solution`
    );
  }
  for (const key of Object.keys(value.ImportExportXml)) {
    if (key.startsWith('@'))
      info(context, null, [path, `${top}/${key}`], say`Version of Power Platform`);
  }
}

const VARIABLE_FILE =
  /^environmentvariabledefinitions\/[^/]+\/environmentvariabledefinition\.xml$/i;

/** Settings without a default value: what they are set to is in no export either. */
function settleBareSettings(context, root) {
  const own = path => path.slice(root.prefix.length);
  const names = root.paths
    .filter(path => VARIABLE_FILE.test(own(path)))
    .filter(path => {
      const folder = path.slice(0, path.lastIndexOf('/') + 1).toLowerCase();
      return !root.paths.some(other =>
        /^environmentvariablevalues\.(json|xml)$/i.test(
          other.toLowerCase().startsWith(folder) ? other.slice(folder.length) : ''
        )
      );
    })
    .map(path => enter(context, path)?.environmentvariabledefinition)
    .filter(entry => isObject(entry) && textOf(entry.defaultvalue).trim() === '')
    .map(entry => textOf(entry.displayname) || textOf(entry['@schemaname']));
  if (names.length === 0) return;
  context.ledger.note({
    what: say`Settings without a value: ${listed([...new Set(names)])}`,
    outcome: 'manual',
    why: say`Flows, connectors and skills read these settings. They have no default value, and their current value is not in the export. Look it up in Power Apps under Solutions when you set up an integration.`
  });
}

function readEnvironmentVariable(context, path) {
  const value = enter(context, path);
  if (value === undefined) return;
  if (/\.json$/i.test(path)) {
    fate(
      context,
      null,
      [path, ''],
      say`Current values of settings`,
      'lost',
      say`Settings that flows, connectors and skills read. Look them up when you set up an integration.`,
      { secret: true }
    );
    return;
  }
  const entry = value.environmentvariabledefinition;
  if (!isObject(entry)) return;
  const at = '/environmentvariabledefinition';
  const name = textOf(entry.displayname) || entry['@schemaname'];
  fate(
    context,
    null,
    [path, `${at}/defaultvalue`],
    say`Setting "${name}"`,
    'lost',
    say`A value that flows, connectors and skills read. Look it up when you set up an integration.`,
    { secret: true }
  );
  for (const key of [
    ...['@schemaname', 'displayname', 'description', 'introducedversion', 'iscustomizable'],
    ...['isrequired', 'secretstore', 'type', 'valueschema', 'hint', 'apiid'],
    ...['parameterkey', 'parentdefinitionid']
  ]) {
    info(context, null, [path, `${at}/${key}`], say`Setting "${name}": name and type`);
  }
}

function readWorkspaceRest(context, root) {
  const { ledger } = context;
  const assistant = root.bots[0]?.assistant;
  for (const file of root.connectionFiles) {
    if (context.unread.has(file)) continue;
    info(
      context,
      assistant,
      [file, ''],
      say`Names of the connections`,
      say`The sign-ins themselves are never in an export.`
    );
  }
  for (const { path, value } of root.companions) settleCompanion(context, assistant, path, value);
  const skills = new Map(
    root.components
      .filter(part => kindOf(part) === 'InlineAgentSkill' && skillFolderOf(part.source))
      .map(part => [skillFolderOf(part.source)[1], part])
  );
  for (const path of root.paths) {
    if (ledger.has(path)) continue;
    const part = { places: [[path, '']], what: say`File ${path}`, assistant: assistant?.key };
    attempt(context, part, () => readWorkspaceFile(context, root, assistant, skills, path));
  }
}

/** A file that only says how the file beside it is called, or holds nothing but remarks. */
function settleCompanion(context, assistant, path, value) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const metadata = value['mcs.metadata'];
  if (!isObject(metadata)) {
    fate(
      context,
      assistant,
      [path, ''],
      say`File ${path}`,
      'manual',
      say`This file holds only remarks and no settings, so there was nothing to move. Look at this part in Copilot Studio if the remarks matter.`
    );
    return;
  }
  const own = plainText(metadata.componentName).replace(/^\.\//, '') || name;
  const what = say`File ${own}`;
  const part = {
    description: plainText(metadata.description),
    descriptionAt: [path, '/mcs.metadata/description']
  };
  settleRoutingHint(context, assistant, part, what);
  info(context, assistant, [path, ''], say`${what}: its name in Copilot Studio`);
}

function readWorkspaceFile(context, root, assistant, skills, path) {
  const { files, ledger } = context;
  const name = path.slice(root.prefix.length);
  if (/^\.mcs\//i.test(name)) {
    ledger.addFile(path, files.bytes(path));
    info(context, assistant, [path, ''], say`Working files of Visual Studio Code`);
  } else if (/^icon\.\w+$/i.test(name)) {
    ledger.addFile(path, files.bytes(path));
    fate(
      context,
      assistant,
      [path, ''],
      say`Picture`,
      'lost',
      say`iHub apps use an icon and a colour. Choose them in the app editor.`
    );
  } else if (/^agent\.sync\.ya?ml$/i.test(name)) {
    if (enter(context, path) !== undefined)
      info(context, assistant, [path, ''], say`Version of the folder layout`);
  } else if (/^connectors\/[^/]+\//i.test(name)) {
    ledger.addFile(path, files.bytes(path));
    const [, folder] = name.split('/');
    const connector = [...root.connectors.values()].find(one =>
      [one.definition, one.entry?.[0]].some(file =>
        file?.startsWith(`${root.prefix}connectors/${folder}/`)
      )
    );
    fate(
      context,
      connector?.owner,
      [path, ''],
      say`Connector "${connector?.name ?? folder}": file ${files.nameOf(path)}`,
      'lost',
      /\.csx?$/i.test(name)
        ? say`The connector has program code of its own, which can change requests and answers. iHub does not run it; check whether the tool still works.`
        : say`This importer does not read this file of the connector.`
    );
  } else if (skillFolderOf(name)) {
    const [, inFolder, file] = skillFolderOf(name);
    const skill = skills.get(inFolder);
    const folder = skill?.name || inFolder;
    if (skill?.off) {
      ledger.addFile(path, files.bytes(path));
      info(context, assistant, [path, ''], say`Skill "${folder}"`, say`Switched off.`);
      return;
    }
    const {
      isMain: _isMain,
      what,
      ...entry
    } = skillFile(assistant, folder, file.slice(file.lastIndexOf('/') + 1));
    ledger.addFile(path, files.bytes(path));
    const slot = `file:${assistant.files.length}`;
    ledger.claim(path, '', { assistant: assistant.key, slot, what });
    assistant.files.push({ ...entry, bytes: files.bytes(path) });
  } else if (/(^|\/)knowledge\/files\/[^/]+$/i.test(name)) {
    const title = name.slice(name.lastIndexOf('/') + 1);
    ledger.addFile(path, files.bytes(path));
    ledger.claim(path, '', {
      assistant: assistant.key,
      slot: `file:${assistant.files.length}`,
      what: say`File ${title}`
    });
    assistant.files.push({ name: title, bytes: files.bytes(path) });
  }
}
