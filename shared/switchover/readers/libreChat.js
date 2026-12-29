// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText, canonical, leavesOf, plainText, pointer } from '../ledger.js';

/**
 * LibreChat has no export of agents, so they come from one of three places:
 *
 * 1. **API answers** saved as JSON: the agent list, `/agents/{id}/expanded`,
 *    `/versions`, `/agents/actions`, `/files/agent/{id}`, presets, prompts.
 * 2. **Database collections** from `mongoexport` (a JSON array, or one
 *    document per line): `agents`, `actions`, `files`, `presets`, …
 * 3. **Preset files** of the Export button, one JSON object each.
 *
 * `librechat.yaml` adds the addresses of MCP servers, and exported chats (or
 * the `messages` collection) add questions with the answers people got.
 *
 * All of them can be dropped together, with the original files named
 * `<file_id>_<name>`. What describes the same assistant twice becomes one app:
 * the most complete record is read, and the others are compared with it.
 *
 * @module shared/switchover/readers/libreChat
 */

const PRODUCT = 'librechat';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';
const listOf = value => (Array.isArray(value) ? value : []);
const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  (typeof value === 'object' && Object.keys(value).length === 0);
const baseName = path => path.slice(path.lastIndexOf('/') + 1);

// ---------------------------------------------------------------------------
// Which record is what

const AGENT_FIELDS = [
  'provider',
  'model_parameters',
  'tool_kwargs',
  'conversation_starters',
  'author',
  'instructions'
];

const isAgent = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  value.id.startsWith('agent_') &&
  AGENT_FIELDS.some(key => key in value);
/** An entry of an agent's history: the whole agent, often without any ID. */
const isSnapshot = value =>
  isObject(value) &&
  !('_id' in value) &&
  !('presetId' in value) &&
  typeof value.provider === 'string' &&
  'model' in value &&
  ['instructions', 'tools', 'model_parameters', 'conversation_starters'].some(key => key in value);
function isHistory(value) {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isSnapshot)) return false;
  const ids = value.map(entry => entry.id).filter(Boolean);
  if (value.length === 1) return ids.length === 0;
  return new Set(ids).size <= 1;
}
const isFileRecord = value =>
  isObject(value) && typeof value.file_id === 'string' && typeof value.filename === 'string';
const isChat = value =>
  isObject(value) &&
  typeof value.conversationId === 'string' &&
  ['messages', 'messagesTree', 'messageId', 'endpoint'].some(key => key in value);
const isPreset = value =>
  isObject(value) &&
  'endpoint' in value &&
  ['presetId', 'promptPrefix', 'chatGptLabel', 'modelLabel'].some(key => key in value);
const isAction = value =>
  isObject(value) && typeof value.action_id === 'string' && isObject(value.metadata);
const isPromptGroup = value =>
  isObject(value) &&
  typeof value.name === 'string' &&
  ('productionId' in value || isObject(value.productionPrompt));
const isPrompt = value =>
  isObject(value) && typeof value.prompt === 'string' && 'groupId' in value && !('from' in value);
const isAcl = value =>
  isObject(value) && 'resourceType' in value && 'principalType' in value && 'permBits' in value;
const isAccessRole = value => isObject(value) && 'accessRoleId' in value && 'permBits' in value;
const isMcpServer = value =>
  isObject(value) &&
  ((typeof value.serverName === 'string' && isObject(value.config)) ||
    (/^(stdio|sse|websocket|streamable-http|http)$/.test(value.type) &&
      (typeof value.url === 'string' || typeof value.command === 'string')));

const KINDS = [
  ['agent', isAgent],
  ['history', isHistory],
  ['file', isFileRecord],
  ['chat', isChat],
  ['preset', isPreset],
  ['action', isAction],
  ['promptGroup', isPromptGroup],
  ['prompt', isPrompt],
  ['acl', isAcl],
  ['accessRole', isAccessRole],
  ['mcp', isMcpServer]
];
/** Kinds that only LibreChat writes. The others are read when one of these is there too. */
const PROOF = new Set(['agent', 'preset', 'action', 'promptGroup', 'acl']);
const isProof = ({ kind, value }) =>
  PROOF.has(kind) ||
  (kind === 'history' && value.some(({ id }) => asText(id).startsWith('agent_')));

function findRecords(root) {
  const found = [];
  const visit = (value, at, depth) => {
    if (depth > 5 || value === null || typeof value !== 'object') return;
    const kind = KINDS.find(([, is]) => is(value))?.[0];
    if (kind) {
      found.push({ kind, value, at });
      return;
    }
    for (const [key, child] of Object.entries(value)) visit(child, at + pointer(key), depth + 1);
  };
  visit(root, '', 0);
  return found;
}

/** `{"$oid": x}`, `{"$date": x}` and the number forms of a database export as plain values. */
function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (!isObject(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1) {
    const [key] = keys;
    if (key === '$oid') return value.$oid;
    if (key === '$date') return plain(value.$date);
    if (['$numberInt', '$numberLong', '$numberDouble', '$numberDecimal'].includes(key)) {
      return Number(value[key]);
    }
  }
  return Object.fromEntries(keys.map(key => [key, plain(value[key])]));
}

/** A JSON file, or one JSON document per line, which is what `mongoexport` writes by default. */
function parseFile(files, path) {
  if (!/\.(json|jsonl|ndjson)$/i.test(path)) return undefined;
  const root = files.json(path);
  if (root !== undefined) return plain(root);
  try {
    const lines = (files.text(path) || '').split(/\r?\n/).filter(line => line.trim());
    return lines.length > 0 ? lines.map(line => plain(JSON.parse(line))) : undefined;
  } catch {
    return undefined;
  }
}

/** Collections of a full database copy that hold people and passwords. Never shown. */
const PRIVATE_COLLECTION =
  /^(?:.*\.)?(users|sessions|tokens|keys|pluginauths|agentsecrets|agentapikeys)\.(json|jsonl|ndjson)$/i;

export const libreChat = {
  id: PRODUCT,
  label: 'LibreChat',

  detect(files) {
    return files.paths.some(path => {
      const root = parseFile(files, path);
      return root !== undefined && findRecords(root).some(isProof);
    });
  },

  read(files, ledger) {
    const context = {
      files,
      ledger,
      assistants: [],
      contents: [],
      of: {},
      takenContents: new Set()
    };
    openDocuments(context);
    const agents = groupAgents(context);
    const presets = groupById(
      context.of.preset,
      ({ value, path, at }) => value.presetId || path + at
    );
    context.names = new Map(
      [...agents, ...presets].map(([id, { main }]) => [id, main.value.name || main.value.title])
    );
    for (const [id, group] of agents) readAgent(context, id, group);
    for (const [id, group] of presets) readPreset(context, id, group);
    readChats(context);
    readLeftovers(context);
    return context.assistants;
  }
};

/** Enter every structured file and sort its records by kind; the rest are file contents. */
const SERVER_FILE = /^librechat[^/]*\.ya?ml$/i;

/** Settings of the whole server in librechat.yaml. An admin of iHub makes them there. */
const SERVER_SETTINGS =
  'version cache endpoints interface registration balance transactions speech ocr actions mcpSettings mcpAppSandbox fileConfig fileStrategy fileStrategies fileListLimit fileSearchMaxLength fileTrashRetentionDays fileTrashPurgeIntervalHours fileTrashPurgeLeaseHours rateLimits webSearch memory summarization secureImageLinks imageOutputType includedTools filteredTools turnstile telemetry langfuse cloudfront skillSync skillDeletion server roleCache agentPlugins clientLimits projects toolCallPreviews credentials envDestinations nameChange emailChange backgroundSignIn twoFactor passkeys passwordHashing timeouts imageEdit violationLog messages concurrency config'.split(
    ' '
  );

/** librechat.yaml: addresses of MCP servers, and a list of what else the server offered. */
function readServerFile(context, path, root) {
  const { ledger, of } = context;
  ledger.addDocument(path, root);
  if (isObject(root.mcpServers)) {
    for (const [name, value] of Object.entries(root.mcpServers)) {
      if (isObject(value))
        of.mcp.push({ kind: 'mcp', path, value, at: pointer('mcpServers', name) });
    }
  }
  listOf(root.modelSpecs?.list).forEach((spec, index) => {
    if (!isObject(spec)) return;
    const preset = isObject(spec.preset) ? spec.preset : {};
    const label = isObject(spec.label) ? Object.values(spec.label)[0] : spec.label;
    const own = ['promptPrefix', 'instructions', 'system'].some(key => isText(preset[key]));
    ledger.settle(
      path,
      pointer('modelSpecs', 'list', index),
      lost(
        `Model specification ${label || spec.name || index + 1}`,
        isText(preset.agent_id)
          ? 'An entry of the model menu that opens an agent. Agents are imported by themselves.'
          : `An entry of the model menu, set up by an admin. It is not imported.${own ? ' It has instructions of its own: create an app with them if people need it.' : ''}`
      )
    );
  });
  ledger.settle(path, '/modelSpecs', info('Settings of the model menu'));
  for (const key of SERVER_SETTINGS) {
    if (isEmpty(root[key])) continue;
    ledger.settle(path, pointer(key), {
      ...manual(
        'Settings of the LibreChat server',
        'They hold for the whole server, not for one assistant. An admin sets up models, search, limits and sign-in in iHub.'
      ),
      secret: true
    });
  }
}

function openDocuments(context) {
  const { files, ledger, of } = context;
  for (const [kind] of KINDS) of[kind] = [];
  const documents = [];
  for (const path of files.paths) {
    if (PRIVATE_COLLECTION.test(baseName(path))) {
      ledger.addFile(path, files.bytes(path));
      ledger.settle(path, '', {
        what: `Collection ${baseName(path)}`,
        outcome: 'lost',
        secret: true,
        why: 'People, sign-ins and stored keys are not imported. Sign-in is set up in iHub, and an admin enters the keys of tools again. Delete this file when you no longer need it.'
      });
      continue;
    }
    if (SERVER_FILE.test(baseName(path)) && isObject(files.yaml(path))) {
      readServerFile(context, path, files.yaml(path));
      continue;
    }
    const root = parseFile(files, path);
    const records = root === undefined ? [] : findRecords(root);
    if (records.length > 0 || (root !== undefined && isEmpty(root))) {
      documents.push({ path, root, records });
    } else context.contents.push(path);
  }
  // A JSON file can itself be a knowledge file; its name says so.
  const ids = documents.flatMap(({ records }) =>
    records.filter(({ kind }) => kind === 'file').map(({ value }) => value.file_id)
  );
  for (const { path, root, records } of documents) {
    if (ids.some(id => id.length > 8 && baseName(path).startsWith(id))) {
      context.contents.push(path);
      continue;
    }
    ledger.addDocument(path, root);
    settleListFields(ledger, path, root);
    for (const record of records) of[record.kind].push({ ...record, path });
  }
}

/** Paging fields around the records. */
function settleListFields(ledger, path, root) {
  if (!isObject(root) || findRecords(root).some(({ at }) => at === '')) return;
  for (const key of [
    'object',
    'first_id',
    'last_id',
    'has_more',
    'after',
    'nextCursor',
    'pageNumber',
    'pageSize',
    'pages'
  ]) {
    if (!isEmpty(root[key]) && typeof root[key] !== 'object') {
      ledger.settle(path, pointer(key), { what: 'Paging of the list', outcome: 'info' });
    }
  }
  if (root.has_more === true) {
    ledger.note({
      what: 'More entries',
      file: path,
      why: 'The list says that more entries follow. This file does not hold all of them; export the next pages too.'
    });
  }
}

/** Newest last. An entry with the instructions counts as more complete than any without. */
function completeness({ value }) {
  const texts =
    isText(value.instructions) || isText(value.promptPrefix) || value.instructionsPrompt;
  return [
    texts ? 1 : 0,
    '_id' in value ? 1 : 0,
    asText(value.updatedAt || ''),
    Object.keys(value).length
  ];
}
function compareRecords(a, b) {
  const [left, right] = [completeness(a), completeness(b)];
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

/** id → `{ main, copies }`, with the most complete record as `main`. */
function groupById(records, idOf) {
  const groups = new Map();
  for (const record of records) {
    const id = idOf(record);
    groups.set(id, [...(groups.get(id) || []), record]);
  }
  return new Map(
    [...groups].map(([id, list]) => {
      const main = list.reduce((best, next) => (compareRecords(best, next) < 0 ? next : best));
      return [id, { main, copies: list.filter(record => record !== main), histories: [] }];
    })
  );
}

function groupAgents(context) {
  const groups = groupById(context.of.agent, ({ value }) => value.id);
  for (const history of context.of.history) {
    const newest = history.value.at(-1);
    const id =
      history.value.find(entry => entry.id)?.id ||
      [...groups.keys()].find(key => history.path.includes(key)) ||
      [...groups].find(
        ([, { main }]) =>
          main.value.name === newest.name && main.value.instructions === newest.instructions
      )?.[0] ||
      history.path + history.at;
    if (!groups.has(id)) {
      // Only the history was exported. Its newest entry is the whole agent.
      const index = history.value.length - 1;
      groups.set(id, {
        main: { ...history, value: newest, at: history.at + pointer(index) },
        copies: [],
        histories: []
      });
    }
    groups.get(id).histories.push(history);
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Fates of single fields

const info = (what, why = '') => ({ what, outcome: 'info', why });
const lost = (what, why) => ({ what, outcome: 'lost', why });
const manual = (what, why) => ({ what, outcome: 'manual', why });
const OFF = 'Switched off.';

/** A switch: nothing is lost while it is off. */
const whenOn = (what, why) => value =>
  value === false || value === 'none' || value === 'off' ? info(what, OFF) : lost(what, why);
/** A value that has no effect while it is the usual one. */
const unless = (usual, what, why) => value =>
  usual.includes(value) ? info(what, 'At its usual value.') : lost(what, why);

const NO_SAMPLING = 'An iHub app has no such setting; the model decides.';
const NO_LENGTH = 'In iHub this limit belongs to the model and is the same for all apps.';
/** Three providers, three names for one setting. */
const THINKING_KEYS = ['reasoning_effort', 'thinkingLevel', 'effort'];

/** Model settings, in `model_parameters` of an agent and at the top of a preset. */
const PARAMETER_RULES = {
  top_p: unless([1], 'Top P', NO_SAMPLING),
  topP: unless([1], 'Top P', NO_SAMPLING),
  topK: () => lost('Top K', NO_SAMPLING),
  presence_penalty: unless([0], 'Presence penalty', NO_SAMPLING),
  frequency_penalty: unless([0], 'Frequency penalty', NO_SAMPLING),
  max_tokens: () => lost('Longest answer', NO_LENGTH),
  maxTokens: () => lost('Longest answer', NO_LENGTH),
  max_output_tokens: () => lost('Longest answer', NO_LENGTH),
  maxOutputTokens: () => lost('Longest answer', NO_LENGTH),
  maxContextTokens: () => lost('Length of the remembered chat', NO_LENGTH),
  max_context_tokens: () => lost('Length of the remembered chat', NO_LENGTH),
  fileTokenLimit: () => lost('Limit for text from files', NO_LENGTH),
  stop: () =>
    lost(
      'Stop words',
      'An iHub app cannot end an answer at a certain word. Say it in the instructions.'
    ),
  thinking: value =>
    value === false
      ? info('Thinking', OFF)
      : manual(
          'Thinking',
          'Switch on thinking in the app editor if the model does not think by itself.'
        ),
  thinkingBudget: () =>
    lost(
      'Thinking budget',
      'iHub has thinking levels instead of a budget. Choose one in the app editor.'
    ),
  reasoning_summary: whenOn('Summary of the reasoning', NO_SAMPLING),
  reasoning_mode: unless(['standard'], 'Reasoning mode', NO_SAMPLING),
  reasoning_context: () => lost('Reasoning context', NO_SAMPLING),
  verbosity: () => lost('Verbosity', `${NO_SAMPLING} Say it in the instructions.`),
  url_context: whenOn(
    'Reading of web addresses',
    'The model read addresses in a question by itself.'
  ),
  resendFiles: value =>
    value === false
      ? lost('Files are sent once only', 'iHub keeps the files of a chat for later questions.')
      : info(
          'Files are sent again with later questions',
          'iHub keeps them for later questions too.'
        ),
  resendImages: whenOn('Images are sent again', 'Decided by iHub.'),
  imageDetail: unless(['auto'], 'Image detail', NO_SAMPLING),
  promptCache: () => info('Prompt cache', 'Changes cost and speed, not the answers.'),
  promptCacheTtl: () => info('Prompt cache', 'Changes cost and speed, not the answers.'),
  useResponsesApi: () => info('OpenAI interface', 'In iHub this belongs to the model.'),
  disableStreaming: whenOn(
    'Answers appear in one piece',
    'iHub shows an answer while it is written.'
  ),
  region: value =>
    manual(
      'Region of the model',
      `The model ran in ${value}. If the place matters, pick a model in the same region.`
    )
};

const OWNER_WHY = 'An iHub app has no owner. The administrators look after it.';
const CODING_WHY = 'It belongs to the coding workspace of LibreChat, which iHub does not have.';
const SKILLS_WHY =
  'The export names or allows skills but does not hold their texts. iHub has skills too: add them there and assign them to the app.';
const PICTURE_WHY = 'iHub apps use an icon and a colour. Choose them in the app editor.';

/** Fields of an agent whose fate depends on nothing else in the export. */
const AGENT_RULES = {
  _id: () => info('Bookkeeping of LibreChat'),
  __v: () => info('Bookkeeping of LibreChat'),
  id: () => info('ID in LibreChat'),
  author: () => info('ID of the owner'),
  updatedBy: () => info('Bookkeeping of LibreChat'),
  tenantId: () => info('Bookkeeping of LibreChat'),
  createdAt: () => info('Dates'),
  updatedAt: () => info('Dates'),
  version: () => info('Number of versions'),
  actionsHash: () => info('Bookkeeping of LibreChat'),
  isEditable: () => info('Rights of the person who made the export'),
  access_level: () => info('Bookkeeping of LibreChat'),
  favoriteCount: () => info('Popularity'),
  favoriteRaisedAt: () => info('Popularity'),
  mcpServerNames: () => info('Names of the MCP servers', 'Taken from the list of tools.'),
  mcpServerGrants: () => info('Names of the MCP servers', 'Taken from the list of tools.'),
  marketplace: () => info('Origin in the marketplace'),
  authorName: () => lost('Owner', OWNER_WHY),
  owner_contact: () => lost('Owner', OWNER_WHY),
  support_contact: () =>
    lost('Contact for questions', 'An iHub app has no contact. Add it to the description by hand.'),
  avatar: () => lost('Picture', PICTURE_WHY),
  category: unless(['general'], 'Category', 'Choose a category for the app in iHub.'),
  is_promoted: whenOn('Shown at the top of the marketplace', 'Arrange the apps in iHub by hand.'),
  recursion_limit: () =>
    lost('Limit of steps', 'iHub has its own limit for the steps of an answer.'),
  hide_sequential_outputs: whenOn(
    'Hidden answers of earlier assistants',
    'An iHub app has no chain of assistants.'
  ),
  end_after_tools: whenOn('Stops after its tools', 'In iHub the model always writes an answer.'),
  text_only: whenOn(
    'Images are kept from the model',
    'iHub sends images if the model can read them.'
  ),
  allow_parameter_overrides: whenOn('Other programs may change its settings', NO_SAMPLING),
  allow_caller_instructions: whenOn(
    'Other programs may add instructions',
    'It concerns use of the assistant through the LibreChat API.'
  ),
  memory_scope: () =>
    lost('Memory of its own', 'What the assistant remembered about people is not in an export.'),
  memory_access: whenOn(
    'Use of memories',
    'What LibreChat remembered about people is not in an export.'
  ),
  stateful_code_sessions: whenOn('Lasting code sessions', CODING_WHY),
  stateful_code_environment: () => lost('Shared code environment', CODING_WHY),
  code_environment_id: () => lost('Code environment', CODING_WHY),
  code_environment_ids: () => lost('Code environment', CODING_WHY),
  code_workspace_id: () => lost('Code environment', CODING_WHY),
  code_additional_workspace_ids: () => lost('Code environment', CODING_WHY),
  repositoryInstructions: whenOn('Instructions of a code repository', CODING_WHY),
  git_identity: () => lost('Git name', CODING_WHY),
  skills: () => lost('Skills', SKILLS_WHY),
  skills_scope: () => lost('Skills', SKILLS_WHY),
  skills_enabled: whenOn('Skills', SKILLS_WHY),
  skill_authoring_enabled: whenOn(
    'Writing of skills',
    'An iHub app does not write skills for others.'
  ),
  secret_tools: () =>
    manual(
      'Tools with a stored key',
      'The keys stay in LibreChat. An admin has to enter them in iHub.'
    ),
  sdk_runtime: () =>
    lost(
      'Runs on another system',
      'This assistant only passes questions to a remote system. The app cannot do that and answers with a model of its own.'
    ),
  imageEdit: whenOn('Editing of images', 'Pick a model in iHub that creates images.')
};

/** Settle every known field that has a value. Fields without a rule stay open. */
function settleByRules(context, record, rules, assistant, { only, at = '' } = {}) {
  const object = context.ledger.valueAt(record.path, record.at + at);
  if (!isObject(object)) return;
  for (const [key, value] of Object.entries(object)) {
    if (!Object.hasOwn(rules, key) || isEmpty(value) || (only && !only(key))) continue;
    context.ledger.settle(record.path, record.at + at + pointer(key), {
      assistant: assistant?.key ?? null,
      ...rules[key](value)
    });
  }
}

function newAssistant(context, key, value) {
  const assistant = {
    key,
    product: PRODUCT,
    starters: [],
    capabilities: {},
    files: [],
    links: [],
    actions: [],
    mcpServers: [],
    helpers: [],
    ...value
  };
  context.assistants.push(assistant);
  return assistant;
}

/** Claim a value that is there. An empty one is reported as empty by the ledger. */
function claim(context, assistant, record, at, slot, what, more) {
  if (isEmpty(context.ledger.valueAt(record.path, record.at + at))) return null;
  return context.ledger.claim(record.path, record.at + at, {
    assistant: assistant.key,
    slot,
    what,
    ...more
  });
}

function settle(context, assistant, record, at, fate) {
  if (isEmpty(context.ledger.valueAt(record.path, record.at + at))) return null;
  return context.ledger.settle(record.path, record.at + at, {
    assistant: assistant?.key ?? null,
    ...fate
  });
}

// ---------------------------------------------------------------------------
// Agents

function readAgent(context, id, { main, copies, histories }) {
  const { ledger } = context;
  const agent = main.value;
  const assistant = newAssistant(context, id, {
    name: isText(agent.name) ? agent.name : undefined,
    description: isText(agent.description) ? agent.description : undefined,
    instructions: agent.instructions,
    starters: listOf(agent.conversation_starters).map(text => ({
      text: typeof text === 'string' ? text : ''
    })),
    model: agent.model || undefined
  });
  claim(context, assistant, main, '/name', 'name', 'Name');
  claim(context, assistant, main, '/description', 'description', 'Description');
  readInstructions(context, assistant, main);
  assistant.starters.forEach((_starter, index) =>
    claim(
      context,
      assistant,
      main,
      `/conversation_starters/${index}`,
      `starter:${index}`,
      'Conversation starter'
    )
  );
  readModel(context, assistant, main, 'provider');
  readParameters(context, assistant, main, '/model_parameters');
  if (!isEmpty(agent.artifacts)) {
    assistant.capabilities.canvas = true;
    claim(context, assistant, main, '/artifacts', 'capability:canvas', 'Artifacts', {
      reference: true
    });
  }
  readResources(context, assistant, main);
  noteMixedFiles(assistant);
  readActions(context, assistant, main);
  readTools(context, assistant, main);
  readTeam(context, assistant, main);
  readAccess(context, assistant, main, copies);
  settleByRules(context, main, AGENT_RULES, assistant);

  settleHistory(context, assistant, main, main, '/versions');
  for (const history of histories) settleHistory(context, assistant, main, history, '');
  for (const copy of copies) settleCopy(context, assistant, main, copy);
  noteUploads(ledger, assistant);
}

function readInstructions(context, assistant, main) {
  const { ledger } = context;
  const agent = main.value;
  const linked = agent.instructionsPrompt;
  const prompt = isObject(linked) ? findPrompt(context, linked) : null;
  if (prompt) {
    assistant.instructions = prompt.text;
    prompt.used = true;
    const entry = ledger.claim(prompt.path, prompt.at, {
      assistant: assistant.key,
      slot: 'instructions',
      what: 'Instructions (from a linked prompt)'
    });
    if (!entry) {
      ledger.note({
        assistant: assistant.key,
        what: 'Instructions (from a linked prompt)',
        outcome: 'moved',
        why: 'The same prompt is used by more than one assistant.'
      });
    }
    settle(context, assistant, main, '/instructions', {
      ...info('Instructions typed in the agent', 'LibreChat used the linked prompt instead.')
    });
    settle(context, assistant, main, '/instructionsPrompt', {
      what: 'Link to a prompt',
      outcome: 'changed',
      why: 'The app has a copy of the text. Later changes of the prompt do not reach it.'
    });
  } else {
    claim(context, assistant, main, '/instructions', 'instructions', 'Instructions');
    if (!isEmpty(linked)) {
      settle(
        context,
        assistant,
        main,
        '/instructionsPrompt',
        lost(
          'Instructions from a linked prompt',
          `LibreChat used this prompt as the instructions${linked.source === 'langfuse' ? ' (kept in Langfuse)' : ''}, but it is not in the export. ${
            isText(agent.instructions)
              ? 'The app got the text typed in the agent, which LibreChat did not use.'
              : 'The app has no instructions.'
          } Copy the text of the prompt into the app.`
        )
      );
    }
  }
  // With rights to view only, LibreChat leaves the field out and says nothing about it.
  if (!('instructions' in agent) && !linked && !('__v' in agent)) {
    assistant.partial = true;
    ledger.note({
      assistant: assistant.key,
      file: main.path,
      what: 'Instructions, files and all else that only editors see',
      why: 'This file is a list or was made by someone who may only view the assistant, and LibreChat leaves the instructions and the files out then. Do not use this app yet. Export the agent again (/api/agents/{id}/expanded) as someone who may edit it.'
    });
  }
  notePlaceholders(ledger, assistant);
}

/** LibreChat's placeholders and what to write in iHub. The values look a little different there. */
const PLACEHOLDER =
  /{{\s*(current_date|current_datetime|iso_datetime|current_user|librechat_user_[a-z]+)\s*}}/gi;
const PLACEHOLDER_IN_IHUB = {
  current_date: '{{date_iso}} ({{day_of_week}})',
  current_datetime: '{{date_iso}} {{time}} ({{day_of_week}})',
  iso_datetime: '{{date_iso}} {{time}}',
  current_user: '{{user_name}}',
  librechat_user_name: '{{user_name}}',
  librechat_user_email: '{{user_email}}'
};

function notePlaceholders(ledger, assistant) {
  const found = new Map();
  for (const [text, name] of plainText(assistant.instructions).matchAll(PLACEHOLDER)) {
    found.set(text, PLACEHOLDER_IN_IHUB[name.toLowerCase()]);
  }
  for (const [text, replacement] of found) {
    ledger.note({
      assistant: assistant.key,
      what: `Placeholder ${text}`,
      outcome: 'manual',
      why: replacement
        ? `iHub does not fill it in under this name. Change it to ${replacement} in the instructions.`
        : 'iHub has no such value. Remove it from the instructions.'
    });
  }
}

function readModel(context, assistant, record, providerKey) {
  if (!assistant.model) return;
  claim(context, assistant, record, '/model', 'model', 'Model');
  for (const key of [providerKey, 'endpointType']) {
    claim(context, assistant, record, pointer(key), 'model', 'Provider of the model', {
      reference: true
    });
  }
}

function readParameters(context, assistant, record, at) {
  const parameters = context.ledger.valueAt(record.path, record.at + at);
  if (!isObject(parameters)) return;
  if (!isEmpty(parameters.temperature)) assistant.temperature = parameters.temperature;
  claim(context, assistant, record, `${at}/temperature`, 'temperature', 'Temperature');
  if (parameters.web_search === true) assistant.capabilities.webSearch = true;
  if (typeof parameters.web_search === 'boolean') {
    assistant.capabilities.webSearch ??= false;
    claim(context, assistant, record, `${at}/web_search`, 'capability:webSearch', 'Web search', {
      reference: true
    });
  }
  if (at && parameters.model === assistant.model) {
    settle(context, assistant, record, `${at}/model`, info('Second copy of the model'));
  }
  for (const key of THINKING_KEYS) {
    const level = parameters[key];
    if (level === 'none')
      settle(context, assistant, record, `${at}/${key}`, info('Thinking level', OFF));
    else if (isText(level) && (!assistant.thinkingLevel || assistant.thinkingLevel === level)) {
      assistant.thinkingLevel = level;
      claim(context, assistant, record, `${at}/${key}`, 'thinkingLevel', 'Thinking level');
    } else {
      settle(
        context,
        assistant,
        record,
        `${at}/${key}`,
        lost('Second thinking level', `The app has one level, "${assistant.thinkingLevel}".`)
      );
    }
  }
  settleByRules(context, record, PARAMETER_RULES, assistant, { at });
}

/** Whether people may attach files is a setting of the LibreChat server, not of an agent. */
function noteUploads(ledger, assistant) {
  const { fileUpload, codeInterpreter } = assistant.capabilities;
  if (fileUpload || codeInterpreter) return;
  ledger.note({
    assistant: assistant.key,
    what: 'Attaching files in the chat',
    outcome: 'manual',
    why: 'LibreChat allows it for every assistant unless the server is set up otherwise, and the export does not say. It is off in the app: switch on the upload if people need it.'
  });
}

// ---------------------------------------------------------------------------
// Files

const RESOURCES = {
  file_search: {
    what: 'searched',
    changed: ''
  },
  context: {
    what: 'read in full',
    inPrompt: true,
    changed: '',
    mixed:
      'LibreChat gave the model the whole text of this file with every question. iHub does that while the files of the app are small enough together, and searches them otherwise.'
  },
  execute_code: {
    what: 'for calculations',
    changed:
      'LibreChat calculated with this file in Python. iHub gives its text to the model, which can read it but not calculate with it.'
  },
  image_edit: {
    what: 'image to edit',
    changed: 'LibreChat edited this image. In iHub it is knowledge only.'
  }
};
RESOURCES.ocr = RESOURCES.context;

/** iHub gives all files of an app in full or decides for all of them, never one by one. */
function noteMixedFiles(assistant) {
  if (assistant.files.every(({ inPrompt }) => inPrompt)) return;
  for (const file of assistant.files) {
    if (file.inPrompt && file.bytes) {
      file.why = [file.why, RESOURCES.context.mixed].filter(Boolean).join(' ');
    }
  }
}

function readResources(context, assistant, main) {
  const resources = main.value.tool_resources;
  if (!isObject(resources)) return;
  for (const [kind, resource] of Object.entries(resources)) {
    const use = RESOURCES[kind];
    if (!use || !isObject(resource)) continue;
    listOf(resource.file_ids).forEach((id, index) => {
      if (isText(id)) {
        takeFile(context, assistant, main, id, `/tool_resources/${kind}/file_ids/${index}`, use);
      }
    });
    settle(
      context,
      assistant,
      main,
      `/tool_resources/${kind}/vector_store_ids`,
      info('ID of the search index', 'iHub builds its own from the files.')
    );
  }
}

/** The content of a file: by ID in its name or folder, then by name and size. */
function findContent(context, id, record) {
  const { files, contents, takenContents } = context;
  const byId =
    contents.find(path => baseName(path).startsWith(id)) ||
    contents.find(path => path.split('/').includes(id));
  if (byId || !record) return byId;
  const sameName = contents.filter(path => baseName(path) === record.filename);
  return (
    sameName.find(path => files.bytes(path).length === record.bytes) ||
    sameName.find(path => !takenContents.has(path))
  );
}

function takeFile(context, assistant, owner, id, at, use) {
  const { files, ledger, of } = context;
  assistant.fileIds ??= new Map();
  const known = assistant.fileIds.get(id);
  const index = known ?? assistant.files.length;
  const slot = `file:${index}`;
  if (known !== undefined) {
    claim(context, assistant, owner, at, slot, assistant.files[known].label, { reference: true });
    return;
  }
  assistant.fileIds.set(id, index);
  const records = of.file.filter(({ value }) => value.file_id === id);
  const record = records[0];
  const path = findContent(context, id, record?.value);
  const name =
    record?.value.filename || (path && baseName(path).slice(id.length).replace(/^_+/, '')) || id;
  const label = `File ${name} (${use.what})`;
  const entry = { name, label, ...(use.inPrompt && { inPrompt: true }) };
  assistant.files.push(entry);
  claim(context, assistant, owner, at, slot, label, { reference: true });
  for (const entryRecord of records) {
    entryRecord.used = true;
    ledger.claim(entryRecord.path, `${entryRecord.at}/filename`, {
      assistant: assistant.key,
      slot,
      what: label,
      reference: true
    });
  }
  if (path) {
    context.takenContents.add(path);
    if (!ledger.has(path)) ledger.addFile(path, files.bytes(path));
    entry.bytes = files.bytes(path);
    ledger.claim(path, '', { assistant: assistant.key, slot, what: label });
    const size = record?.value.bytes;
    const differs = typeof size === 'number' && size !== entry.bytes.length;
    entry.why = [
      use.changed,
      differs &&
        `The file has ${entry.bytes.length} bytes, but LibreChat recorded ${size}. Check that it is the right one.`
    ]
      .filter(Boolean)
      .join(' ');
    return;
  }
  const withText = records.find(({ value }) => isText(value.text));
  if (withText) {
    // The database keeps the text it read from a file, which is all the model ever saw of it.
    entry.bytes = new TextEncoder().encode(withText.value.text);
    const extension = withText.value.textFormat === 'html' ? '.html' : '.txt';
    if (!/\.(txt|md|csv|html?)$/i.test(name)) entry.name = name + extension;
    entry.why =
      `The original file is not in the export. The app got the text LibreChat had read from it, as ${entry.name}. ${use.changed}`.trim();
    ledger.claim(withText.path, `${withText.at}/text`, {
      assistant: assistant.key,
      slot,
      what: label,
      reference: true
    });
    return;
  }
  entry.why = record
    ? 'The export names this file but does not contain it. Download it from LibreChat (or take it from the "uploads" folder) and import again, or add it to the project of the app by hand.'
    : 'The export holds only the ID of this file, not its name or content. Add the file list of the agent (/api/files/agent/{id}) and the files, and import again.';
}

const FILE_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'file_id',
    'temp_file_id',
    'user',
    'tenantId',
    'object',
    'bytes',
    'type',
    'originalName',
    'filepath',
    'source',
    'storageKey',
    'storageRegion',
    'context',
    'usage',
    'model',
    'width',
    'height',
    'embedded',
    'embeddingOwnersComplete',
    'embeddingOwnersTrackedAt',
    'llmDeliveryPath',
    'textFormat',
    'status',
    'previewError',
    'previewRevision',
    'conversationId',
    'messageId',
    'createdAt',
    'updatedAt',
    'expiresAt',
    'expiredAt'
  ].map(key => [key, () => info('Bookkeeping of the file')])
);
const FILE_METADATA_RULES = Object.fromEntries(
  [
    'codeEnvRef',
    'codeEnvRefs',
    'codeEnvSource',
    'codeDestination',
    'searchDestination',
    'destinationChosen',
    'embeddedEntities',
    'routingMimeType',
    'sourceDispatchedAt'
  ].map(key => [key, () => info('Bookkeeping of the file')])
);

// ---------------------------------------------------------------------------
// Tools

const withoutScheme = domain => asText(domain || '').replace(/^https?:\/\//i, '');

/** The start of a host, from the ten base64 characters LibreChat keeps of it. */
function decodeDomain(encoded) {
  if (encoded.includes('---') || encoded.includes('.')) return encoded.replace(/---/g, '.');
  try {
    const text = globalThis.atob(encoded.slice(0, encoded.length - (encoded.length % 4 === 1)));
    return /^[\w.-]+$/.test(text) ? `${text}…` : encoded;
  } catch {
    return encoded;
  }
}

/** The names LibreChat gives the operations of an API description. */
function operationNames(files, spec) {
  const names = new Set();
  try {
    const document = typeof spec === 'string' ? files.parseYaml(spec) : spec;
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (!/^(get|put|post|delete|options|head|patch|trace)$/.test(method)) continue;
        names.add(operation.operationId || `${method}_${path}`.replace(/[^a-zA-Z0-9_-]/g, ''));
      }
    }
  } catch {
    return null;
  }
  return names;
}

function readActions(context, assistant, main) {
  const { files, of } = context;
  const agent = main.value;
  const names = listOf(agent.actions);
  const byId = new Map(names.map(name => [name.slice(name.lastIndexOf('_action_') + 8), name]));
  assistant.actionLinks = [];

  const add = (records, domainKey) => {
    const { value } = records[0];
    const { metadata } = value;
    const index = assistant.actions.length;
    const slot = `action:${index}`;
    const name = withoutScheme(metadata.domain) || `Action ${index + 1}`;
    const what = `Action ${name}`;
    assistant.actions.push({
      name,
      openapi: isEmpty(metadata.raw_spec) ? null : metadata.raw_spec,
      auth: actionAuth(metadata.auth),
      // LibreChat runs every call at once, whatever the description says.
      asksFirst: false
    });
    assistant.actionLinks.push({
      slot,
      what,
      domainKey,
      operations: operationNames(files, metadata.raw_spec),
      seen: new Set()
    });
    for (const record of records) {
      record.used = true;
      claimAction(context, assistant, record, slot, what, name);
    }
    if (isEmpty(metadata.auth)) {
      context.ledger.note({
        assistant: assistant.key,
        what: `Sign-in of ${name}`,
        outcome: 'manual',
        why: 'The export does not say how to sign in. An admin has to look it up and enter it.'
      });
    }
    return slot;
  };

  names.forEach((name, index) => {
    const id = name.slice(name.lastIndexOf('_action_') + 8);
    const domainKey = name.slice(0, name.lastIndexOf('_action_'));
    const records = of.action.filter(({ value }) => value.action_id === id);
    if (records.length > 0) {
      const slot = add(records, domainKey);
      claim(
        context,
        assistant,
        main,
        `/actions/${index}`,
        slot,
        assistant.actionLinks.at(-1).what,
        { reference: true }
      );
      return;
    }
    settle(
      context,
      assistant,
      main,
      `/actions/${index}`,
      lost(
        `Action ${decodeDomain(domainKey)}`,
        'The export names this tool but does not hold its API description. Add the list of actions (/api/agents/actions, or the "actions" collection) and import again.'
      )
    );
  });
  // A list or a view-only record does not name its actions; the actions name the agent.
  if (!('actions' in agent)) {
    const own = of.action.filter(
      ({ value }) => value.agent_id === assistant.key && !byId.has(value.action_id)
    );
    for (const id of new Set(own.map(({ value }) => value.action_id))) {
      add(
        own.filter(({ value }) => value.action_id === id),
        null
      );
    }
  }
}

function actionAuth(auth) {
  if (!isObject(auth)) return { type: 'unknown' };
  if (auth.type === 'none') return { type: 'none' };
  if (auth.type === 'oauth') {
    return { type: 'oauth-user', detail: auth.authorization_url || auth.client_url || '' };
  }
  if (auth.type === 'service_http') {
    if (auth.authorization_type === 'custom') {
      return { type: 'header', header: auth.custom_auth_header || 'X-API-Key' };
    }
    if (auth.authorization_type === 'basic' || auth.authorization_type === 'bearer') {
      return { type: auth.authorization_type };
    }
  }
  return { type: 'unknown' };
}

function claimAction(context, assistant, record, slot, what, name) {
  const at = '/metadata';
  settleSecrets(context, assistant, record, name);
  claim(context, assistant, record, `${at}/raw_spec`, slot, what);
  claim(context, assistant, record, `${at}/domain`, slot, what, { reference: true });
  for (const key of [
    'type',
    'authorization_type',
    'custom_auth_header',
    'authorization_content_type',
    'authorization_url',
    'client_url',
    'scope',
    'token_exchange_method'
  ]) {
    claim(context, assistant, record, `${at}/auth/${key}`, `${slot}:auth`, `Sign-in of ${name}`, {
      reference: true
    });
  }
  settle(
    context,
    assistant,
    record,
    `${at}/privacy_policy_url`,
    lost(
      `Privacy policy of ${name}`,
      'An iHub integration has no field for it. Keep the address in your own records.'
    )
  );
  settleByRules(context, record, ACTION_RULES, assistant);
}

const ACTION_RULES = Object.fromEntries(
  ['_id', '__v', 'action_id', 'agent_id', 'type', 'user', 'tenantId', 'createdAt', 'updatedAt'].map(
    key => [key, () => info('Bookkeeping of the action')]
  )
);

function settleSecrets(context, assistant, record, name) {
  for (const key of ['api_key', 'oauth_client_id', 'oauth_client_secret']) {
    settle(context, assistant, record, `/metadata/${key}`, {
      ...manual(
        `Key of ${name}`,
        'LibreChat stores it encrypted for its own server, so nobody else can read it. An admin has to enter it once in iHub.'
      ),
      secret: true
    });
  }
}

const IMAGE_TOOL = /^(dalle|image_gen_oai|image_edit_oai|gemini_image_gen|stable-diffusion|flux)$/;
const SEARCH_TOOL =
  /^(web_search|google|tavily_search_results_json|tavily_search|traversaal_search)$/;
const OTHER_TOOL = {
  calculator:
    'iHub has no calculator for an app. The model calculates by itself and can make mistakes with large numbers.',
  memory:
    'What the assistant remembered about people is not in an export, and an app starts without it.',
  ask_user_question: 'It asked people with buttons. In iHub the model asks in its answer.'
};

function readTools(context, assistant, record) {
  const { tools } = record.value;
  listOf(tools).forEach((tool, index) => {
    if (!isText(tool)) return;
    readTool(context, assistant, record, `/tools/${index}`, tool);
  });
  for (const { what, operations, seen } of assistant.actionLinks || []) {
    const off = [...(operations || [])].filter(name => !seen.has(name));
    // Without the list of tools nobody can tell which operations were on.
    if (seen.size > 0 && off.length > 0) {
      context.ledger.note({
        assistant: assistant.key,
        what: `${what}: ${off.join(', ')}`,
        outcome: 'manual',
        why: 'The API offers this too, but the assistant could not use it. The app can: switch it off in the app editor.'
      });
    }
  }
  const options = record.value.tool_options;
  if (!isObject(options)) return;
  for (const [tool, settings] of Object.entries(options)) {
    if (!isObject(settings)) continue;
    const at = `/tool_options${pointer(tool)}`;
    settle(
      context,
      assistant,
      record,
      `${at}/defer_loading`,
      info(`Late loading of ${tool}`, 'Decides when the model reads the description of the tool.')
    );
    settle(
      context,
      assistant,
      record,
      `${at}/describe_intent`,
      info(`Display of ${tool}`, 'Decides what people see while the tool runs.')
    );
    for (const key of ['allowed_callers', 'run_in_background']) {
      const value = settings[key];
      settle(
        context,
        assistant,
        record,
        `${at}/${key}`,
        value === false
          ? info(`How ${tool} may run`, OFF)
          : lost(`How ${tool} may run`, 'iHub decides itself how a tool runs.')
      );
    }
  }
}

function readTool(context, assistant, record, at, tool) {
  const capability = (name, what) => {
    assistant.capabilities[name] = true;
    claim(context, assistant, record, at, `capability:${name}`, what, { reference: true });
  };
  const fate = value => settle(context, assistant, record, at, value);
  const filesFor = use => assistant.files.filter(({ label }) => label.endsWith(`(${use.what})`));

  if (tool === 'file_search') {
    const searched = filesFor(RESOURCES.file_search);
    if (assistant.partial || (searched.length > 0 && !searched.some(({ bytes }) => bytes))) {
      return fate(
        lost(
          'Search in files',
          'The files it searched are not in the export. iHub searches the project of the app as soon as they are there.'
        )
      );
    }
    if (searched.length === 0) return capability('fileUpload', 'Search in attached files');
    return fate({
      what: 'Search in files',
      outcome: 'changed',
      to: 'app › projects',
      why: 'iHub searches the files too, with its own search. It can find other passages.'
    });
  }
  if (tool === 'context' || tool === 'ocr') {
    if (filesFor(RESOURCES.context).length === 0) {
      return capability('fileUpload', 'Reading of attached files');
    }
    return fate(info('Reading of whole files', 'Goes with the files that are listed one by one.'));
  }
  if (tool === 'execute_code') return capability('codeInterpreter', 'Code interpreter');
  if (SEARCH_TOOL.test(tool)) return capability('webSearch', `Web search (${tool})`);
  if (IMAGE_TOOL.test(tool)) return capability('imageGeneration', `Image generation (${tool})`);

  const cut = tool.lastIndexOf('_action_');
  const links = assistant.actionLinks || [];
  const domainKey = tool.slice(cut + 8);
  const operation = tool.slice(0, cut);
  if (cut > 0 && (!tool.includes('_mcp_') || links.some(link => link.domainKey === domainKey))) {
    // Two hosts can share the cut-off name, so the operation decides.
    const candidates = links.filter(
      link => link.domainKey === domainKey || link.domainKey === null
    );
    const link =
      candidates.find(({ operations }) => operations?.has(operation)) ||
      candidates.find(({ operations }) => !operations);
    if (link) {
      link.seen.add(operation);
      claim(context, assistant, record, at, link.slot, link.what, { reference: true });
      return undefined;
    }
    return fate(
      lost(
        `Tool ${operation} of ${candidates[0]?.what.replace(/^Action /, '') || decodeDomain(domainKey)}`,
        candidates.length > 0
          ? 'The API description in the export has no operation with this name.'
          : 'The export names this tool but does not hold its API description. Add the list of actions (/api/agents/actions, or the "actions" collection) and import again.'
      )
    );
  }
  if (tool.includes('_mcp_')) return readMcpTool(context, assistant, record, at, tool);
  return fate(
    lost(
      `Tool ${tool}`,
      OTHER_TOOL[tool] || 'It is built into LibreChat, and iHub has no tool of that name.'
    )
  );
}

// ---------------------------------------------------------------------------
// MCP servers

const unescapeKey = text => text.replace(/~1/g, '/').replace(/~0/g, '~');
const mcpName = ({ value, at }) =>
  value.serverName || unescapeKey(at.slice(at.lastIndexOf('/') + 1));

function readMcpTool(context, assistant, record, at, tool) {
  const cut = tool.lastIndexOf('_mcp_');
  const server = tool.slice(cut + 5);
  const part = tool.slice(0, cut);
  const what = /^sys__/.test(part)
    ? `MCP server ${server} (all tools)`
    : `MCP server ${server}, tool ${part}`;
  assistant.mcpSlots ??= new Map();
  if (!assistant.mcpSlots.has(server)) {
    assistant.mcpSlots.set(server, addMcpServer(context, assistant, server));
  }
  const slot = assistant.mcpSlots.get(server);
  if (slot.startsWith('mcp:')) {
    claim(context, assistant, record, at, slot, what, { reference: true });
  } else settle(context, assistant, record, at, lost(what, slot));
}

const SECRET_MCP_FIELDS = [
  'headers',
  'requestHeaders',
  'oauth_headers',
  'oauth',
  'obo',
  'apiKey',
  'env',
  'args',
  'proxy'
];

/** An address without a key: some servers take it as `?key=…` or `user:password@`. */
function addressOf(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.search && !parsed.username && !parsed.password) return { url, hidden: false };
    return { url: `${parsed.origin}${parsed.pathname}`, hidden: true };
  } catch {
    return { url, hidden: false };
  }
}

/** The slot of the server, or the reason why it cannot move. */
function addMcpServer(context, assistant, server) {
  const { of, ledger } = context;
  const records = of.mcp.filter(
    entry => mcpName(entry) === server || entry.value.normalizedServerName === server
  );
  if (records.length === 0) {
    return 'The export names this server but does not hold its address. Add librechat.yaml or the "mcpservers" collection and import again, or connect the server in iHub by hand.';
  }
  const [{ value }] = records;
  const config = value.config || value;
  const base = value.config ? '/config' : '';
  const remote = isText(config.url) && !/^wss?:/.test(config.url) && config.type !== 'websocket';
  const index = assistant.mcpServers.length;
  const address = remote ? addressOf(config.url) : null;
  const reason =
    'This MCP server runs inside LibreChat or uses a kind of connection that iHub does not take over. An admin has to set it up in iHub.';
  if (remote) {
    assistant.mcpServers.push({
      name: config.title || server,
      url: address.url,
      // Without a type, LibreChat takes a web address for the older SSE.
      transport: !config.type || config.type === 'sse' ? 'sse' : 'streamableHttp',
      auth: {
        type:
          config.oauth || config.requiresOAuth ? 'oauth-user' : config.apiKey ? 'header' : 'unknown'
      }
    });
  }
  for (const record of records) {
    record.used = true;
    const what = `MCP server ${server}`;
    if (record === records[0] && address?.hidden) {
      ledger.note({
        assistant: assistant.key,
        what: `Key in the address of ${what}`,
        outcome: 'manual',
        why: 'The address held more than the server and path, which may be a key. The app got it without that part. An admin has to add it in iHub.'
      });
    }
    if (remote) {
      claim(context, assistant, record, `${base}/url`, `mcp:${index}`, what, {
        reference: true,
        secret: addressOf(ledger.valueAt(record.path, `${record.at}${base}/url`) || '').hidden
      });
      claim(context, assistant, record, `${base}/title`, `mcp:${index}`, what, { reference: true });
      settle(
        context,
        assistant,
        record,
        `${base}/type`,
        info('Kind of connection', 'Set in iHub too.')
      );
    } else {
      for (const key of ['type', 'title', 'command', 'cwd', 'url']) {
        settle(context, assistant, record, `${base}/${key}`, lost(what, reason));
      }
    }
    for (const key of SECRET_MCP_FIELDS) {
      settle(context, assistant, record, `${base}/${key}`, {
        ...manual(
          `Sign-in and settings of ${what}`,
          'May hold keys. An admin has to enter them in iHub.'
        ),
        secret: true
      });
    }
    settle(
      context,
      assistant,
      record,
      `${base}/customUserVars`,
      lost(
        `Personal values of ${what}`,
        'Each person entered a value of their own in LibreChat, for example a key.'
      )
    );
    const text = config.serverInstructions;
    settle(
      context,
      assistant,
      record,
      `${base}/serverInstructions`,
      text === false
        ? info(`Instructions of ${what}`, OFF)
        : lost(
            `Instructions of ${what}`,
            'LibreChat added them to the instructions of the assistant. Add them to the app by hand if you need them.'
          )
    );
    settle(
      context,
      assistant,
      record,
      `${base}/requiresOAuth`,
      config.requiresOAuth
        ? manual(
            `Sign-in of ${what}`,
            'Each person signs in. Set it up when you connect the server.'
          )
        : info(`Sign-in of ${what}`, OFF)
    );
    settle(
      context,
      assistant,
      record,
      `${base}/description`,
      lost(`Description of ${what}`, 'Add it in iHub by hand if people need it.')
    );
    for (const key of [
      'timeout',
      'initTimeout',
      'sseReadTimeout',
      'startup',
      'chatMenu',
      'iconPath',
      'maxTimeout',
      'resend',
      'protocol',
      'stderr',
      'fileTransfer',
      'omitEmptyOptionalArgs',
      'oauthRefreshWaitTimeout',
      'oauthRefreshCoordination',
      'oauthPersistenceWaitTimeout',
      'oauthPrompt'
    ]) {
      settle(
        context,
        assistant,
        record,
        `${base}/${key}`,
        info(`Technical settings of ${what}`, 'iHub has its own.')
      );
    }
    settle(
      context,
      assistant,
      record,
      `${base}/tools`,
      manual(
        `Choice of tools of ${what}`,
        'LibreChat offered only some of them. Pick the same ones in iHub.'
      )
    );
    settleByRules(context, record, MCP_RULES, assistant);
  }
  return remote ? `mcp:${index}` : reason;
}

const MCP_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'serverName',
    'normalizedServerName',
    'author',
    'dbId',
    'source',
    'tenantId',
    'createdAt',
    'updatedAt'
  ].map(key => [key, () => info('Bookkeeping of the MCP server')])
);

// ---------------------------------------------------------------------------
// Assistants that work together

function readTeam(context, assistant, main) {
  const agent = main.value;
  const slots = new Map();
  const nameOf = id => context.names.get(id) || id;
  const helper = id => {
    if (!slots.has(id)) {
      slots.set(id, `helper:${assistant.helpers.length}`);
      assistant.helpers.push({ name: nameOf(id), ...(context.names.has(id) && { key: id }) });
    }
    return slots.get(id);
  };
  const own = assistant.key;

  listOf(agent.edges).forEach((edge, index) => {
    if (!isObject(edge)) return;
    const at = `/edges/${index}`;
    const to = [edge.to].flat().filter(isText);
    const from = [edge.from].flat().filter(isText);
    const others = to.filter(id => id !== own);
    const targets = others.length > 0 ? others : from.filter(id => id !== own);
    if (targets.length === 0) return;
    const verb =
      edge.edgeType === 'direct' ? 'Always passes its answer on to' : 'Hands questions over to';
    const what = `${verb} ${targets.map(nameOf).join(', ')}`;
    if (Array.isArray(edge.to)) {
      edge.to.forEach((id, i) => {
        if (id !== own && isText(id)) {
          claim(context, assistant, main, `${at}/to/${i}`, helper(id), what, { reference: true });
        }
      });
    }
    for (const key of [
      'to',
      'from',
      'edgeType',
      'description',
      'prompt',
      'promptKey',
      'excludeResults',
      'condition'
    ]) {
      claim(context, assistant, main, at + pointer(key), helper(targets[0]), what, {
        reference: true
      });
    }
  });
  listOf(agent.agent_ids).forEach((id, index) => {
    if (!isText(id)) return;
    claim(
      context,
      assistant,
      main,
      `/agent_ids/${index}`,
      helper(id),
      `Next in its chain (older setting): ${nameOf(id)}`,
      { reference: true }
    );
  });

  const team = agent.subagents;
  if (!isObject(team)) return;
  if (team.enabled !== true && team.graphsEnabled !== true) {
    settle(context, assistant, main, '/subagents', info('Helpers', OFF));
    return;
  }
  listOf(team.agent_ids).forEach((id, index) => {
    if (!isText(id)) return;
    claim(
      context,
      assistant,
      main,
      `/subagents/agent_ids/${index}`,
      helper(id),
      `Uses ${nameOf(id)} as a helper`,
      { reference: true }
    );
  });
  listOf(team.graphs).forEach((graph, index) => {
    settle(
      context,
      assistant,
      main,
      `/subagents/graphs/${index}`,
      lost(
        `Team ${graph?.name || index + 1}`,
        'An iHub app does not hand work to a team of assistants. The members are imported one by one if they are in the export.'
      )
    );
  });
  for (const key of ['enabled', 'graphsEnabled', 'allowSelf', 'shareFiles']) {
    settle(
      context,
      assistant,
      main,
      `/subagents/${key}`,
      team[key] === false
        ? info('Helpers', OFF)
        : lost(
            'Helpers',
            'It could give parts of its work to helpers. An iHub app does all of it itself.'
          )
    );
  }
}

// ---------------------------------------------------------------------------
// Who may use it

function readAccess(context, assistant, main, copies) {
  const { of } = context;
  const agent = main.value;
  const own = of.acl.filter(({ value }) => agent._id && value.resourceId === agent._id);
  const counts = {};
  for (const record of own) {
    const { value } = record;
    record.used = true;
    if (value.resourceType === 'agent') {
      counts[value.principalType] = (counts[value.principalType] || 0) + 1;
      for (const key of ['principalType', 'principalId', 'permBits', 'roleId']) {
        claim(context, assistant, record, pointer(key), 'access', 'Sharing', { reference: true });
      }
    } else {
      const byOwner = value.principalType === 'user' && value.principalId === agent.author;
      for (const key of ['principalType', 'principalId', 'permBits', 'roleId']) {
        settle(
          context,
          assistant,
          record,
          pointer(key),
          byOwner
            ? info('Use by other programs (owner only)', 'LibreChat sets it for every agent.')
            : lost(
                'Use by other programs',
                'Someone could use this assistant through the LibreChat API. Set up API access in iHub if a program needs it.'
              )
        );
      }
    }
    settleByRules(context, record, ACL_RULES, assistant);
  }
  const claimAccess = key =>
    claim(context, assistant, main, key, 'access', 'Sharing', { reference: true });
  const people = (n, one, many) => n && `${n} ${n === 1 ? one : many}`;
  const parts = [
    (counts.public || [main, ...copies].some(({ value }) => value.isPublic === true)) &&
      'everyone on the LibreChat server',
    people(counts.user, 'person (with the owner)', 'people (with the owner)'),
    people(counts.group, 'group', 'groups'),
    people(counts.role, 'role', 'roles'),
    listOf(agent.projectIds).length > 0 && 'everyone the server shared it with (older setting)',
    agent.isCollaborative === true && 'others could change it'
  ].filter(Boolean);
  assistant.access =
    parts.join(', ') ||
    (agent.isPublic === false ? 'not public; the export does not say who else could use it' : '');
  for (const key of ['/isPublic', '/projectIds', '/isCollaborative']) claimAccess(key);
}

const ACL_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'resourceType',
    'resourceId',
    'principalModel',
    'grantedBy',
    'grantedAt',
    'createdAt',
    'updatedAt',
    'inheritedFrom',
    'tenantId'
  ].map(key => [key, () => info('Bookkeeping of the sharing')])
);

// ---------------------------------------------------------------------------
// The same assistant more than once

/** Dates and IDs differ between versions; the public switch is not part of a version. */
const NOT_CONTENT = new Set([
  'id',
  '_id',
  '__v',
  'createdAt',
  'updatedAt',
  'updatedBy',
  'version',
  'actionsHash',
  'isPublic'
]);

const sameContent = (snapshot, agent) =>
  [...new Set([...Object.keys(snapshot), ...READ_FIELDS])].every(
    key =>
      NOT_CONTENT.has(key) ||
      (isEmpty(snapshot[key]) && isEmpty(agent[key])) ||
      canonical(snapshot[key]) === canonical(agent[key])
  );

function settleHistory(context, assistant, main, record, at) {
  const list = context.ledger.valueAt(record.path, record.at + at);
  listOf(list).forEach((snapshot, index) => {
    if (!isObject(snapshot) || snapshot === main.value) return;
    settle(
      context,
      assistant,
      record,
      `${at}/${index}`,
      sameContent(snapshot, main.value)
        ? info('Version history: the current version', 'The same as the imported one.')
        : lost(
            'Version history: older versions',
            'Only the current version is imported. Keep the export if you may need an older text.'
          )
    );
  });
}

/** Fields read by hand above. Known, so a difference in them is a difference, not a riddle. */
const READ_FIELDS = new Set([
  'name',
  'description',
  'instructions',
  'instructionsPrompt',
  'conversation_starters',
  'provider',
  'model',
  'model_parameters',
  'artifacts',
  'tools',
  'tool_options',
  'tool_resources',
  'actions',
  'agent_ids',
  'edges',
  'subagents',
  'isPublic',
  'projectIds',
  'isCollaborative',
  'title',
  'promptPrefix',
  'endpoint',
  'endpointType',
  'greeting',
  'modelLabel',
  'chatGptLabel',
  'temperature',
  ...THINKING_KEYS
]);

function settleCopy(context, assistant, main, copy) {
  const { ledger } = context;
  const rules = copy.kind === 'preset' ? PRESET_RULES : AGENT_RULES;
  if (copy.kind === 'agent') settleHistory(context, assistant, main, copy, '/versions');
  for (const [key, value] of Object.entries(copy.value)) {
    if (key === 'versions' || isEmpty(value)) continue;
    if (key === 'isPublic') {
      claim(context, assistant, copy, '/isPublic', 'access', 'Sharing', { reference: true });
      continue;
    }
    const rule = Object.hasOwn(rules, key) ? rules[key](value) : null;
    for (const [leaf, own] of leavesOf(value)) {
      const at = pointer(key) + leaf;
      const mine = ledger.valueAt(main.path, main.at + at);
      const parent = ledger.valueAt(main.path, main.at + at.slice(0, at.lastIndexOf('/')));
      const same =
        canonical(mine) === canonical(own) || (Array.isArray(parent) && parent.includes(own));
      let fate = null;
      if (same) fate = info('Second copy of the same assistant');
      else if (rule && (rule.outcome === 'info' || !(key in main.value))) fate = rule;
      else if (rule || READ_FIELDS.has(key)) {
        fate = lost(
          `Differs in another file (${key})`,
          'Two files describe this assistant differently. The more complete one was used. Check this value.'
        );
      }
      if (fate) settle(context, assistant, copy, at, fate);
    }
  }
}

// ---------------------------------------------------------------------------
// Presets

const PRESET_RULES = {
  ...PARAMETER_RULES,
  _id: () => info('Bookkeeping of LibreChat'),
  __v: () => info('Bookkeeping of LibreChat'),
  presetId: () => info('ID in LibreChat'),
  user: () => info('ID of the owner'),
  tenantId: () => info('Bookkeeping of LibreChat'),
  createdAt: () => info('Dates'),
  updatedAt: () => info('Dates'),
  order: () => info('Place in the list of presets'),
  defaultPreset: whenOn('Opened by default', 'People choose their app in iHub.'),
  isArchived: whenOn(
    'Archived',
    'It was archived in LibreChat. The app is active: delete it if nobody needs it.'
  ),
  tags: () => lost('Tags', 'An iHub app has no tags of this kind.'),
  spec: () =>
    lost(
      'Model specification of the server',
      'An admin had tied this preset to settings in librechat.yaml. They are not in the export.'
    ),
  iconURL: () => lost('Picture', PICTURE_WHY),
  examples: () =>
    lost(
      'Example answers',
      'The model saw these examples with every question. Add them to the instructions by hand.'
    )
};

function readPreset(context, id, { main, copies }) {
  const { ledger } = context;
  const preset = main.value;
  if (isText(preset.agent_id) && !isText(preset.promptPrefix)) {
    settleShortcut(context, [main, ...copies], preset);
    return;
  }
  // `promptPrefix` is the field of the editor; two older ones can hold the same text.
  const texts = ['promptPrefix', 'instructions', 'system'].filter(key => isText(preset[key]));
  const nameKey = ['title', 'modelLabel', 'chatGptLabel'].find(key => isText(preset[key]));
  const assistant = newAssistant(context, id, {
    name: preset[nameKey],
    instructions: preset[texts[0]],
    greeting: isText(preset.greeting) ? preset.greeting : undefined,
    model: preset.model || undefined
  });
  if (nameKey) claim(context, assistant, main, pointer(nameKey), 'name', 'Name');
  for (const key of ['modelLabel', 'chatGptLabel']) {
    if (key === nameKey) continue;
    settle(
      context,
      assistant,
      main,
      pointer(key),
      preset[key] === assistant.name
        ? info('Name above the answers', 'The same as the name.')
        : lost('Name above the answers', 'iHub shows the name of the app.')
    );
  }
  texts.forEach((key, index) => {
    if (index === 0) claim(context, assistant, main, pointer(key), 'instructions', 'Instructions');
    else {
      settle(
        context,
        assistant,
        main,
        pointer(key),
        preset[key] === assistant.instructions
          ? info('Second copy of the instructions')
          : manual(
              `Second text of instructions (${key})`,
              'The preset holds two different texts. The first was used; add this one if it belongs to it.'
            )
      );
    }
  });
  notePlaceholders(ledger, assistant);
  claim(context, assistant, main, '/greeting', 'greeting', 'Greeting');
  readModel(context, assistant, main, 'endpoint');
  readParameters(context, assistant, main, '');
  listOf(preset.file_ids).forEach((file, index) => {
    if (isText(file)) {
      takeFile(context, assistant, main, file, `/file_ids/${index}`, RESOURCES.context);
    }
  });
  readTools(context, assistant, main);
  settleByRules(context, main, PRESET_RULES, assistant);
  for (const copy of copies) settleCopy(context, assistant, main, copy);
  noteUploads(ledger, assistant);
}

/** A preset that only opens an agent is no assistant of its own. */
function settleShortcut(context, records, preset) {
  const name = context.names.get(preset.agent_id);
  for (const record of records) {
    for (const key of [
      'agent_id',
      'title',
      'endpoint',
      'endpointType',
      'model',
      'greeting',
      'modelLabel'
    ]) {
      settle(
        context,
        null,
        record,
        pointer(key),
        lost(
          `Preset ${preset.title || ''}`.trim(),
          name
            ? `It only opens the agent "${name}", which is imported itself.`
            : 'It only opens an agent that is not in the export. Export that agent.'
        )
      );
    }
    settleByRules(context, record, PRESET_RULES, null);
  }
}

// ---------------------------------------------------------------------------
// Prompts

/** Every prompt text of the export: `{ path, at, text, id, groupId, record }`. */
function promptsOf(context) {
  context.prompts ??= [
    ...context.of.promptGroup
      .filter(({ value }) => isText(value.productionPrompt?.prompt))
      .map(record => ({
        path: record.path,
        at: `${record.at}/productionPrompt/prompt`,
        text: record.value.productionPrompt.prompt,
        id: record.value.productionId || record.value.productionPrompt._id,
        groupId: record.value._id,
        record
      })),
    ...context.of.prompt.map(record => ({
      path: record.path,
      at: `${record.at}/prompt`,
      text: record.value.prompt,
      id: record.value._id,
      groupId: record.value.groupId,
      record
    }))
  ];
  return context.prompts;
}

const groupOf = (context, id) =>
  context.of.promptGroup.find(({ value }) => value._id === id)?.value;

function findPrompt(context, { source, groupId, selection }) {
  if (source === 'langfuse' || !groupId) return null;
  const wanted =
    selection?.type === 'exact' ? selection.promptId : groupOf(context, groupId)?.productionId;
  return (
    promptsOf(context).find(prompt => prompt.groupId === groupId && prompt.id === wanted) || null
  );
}

const PROMPT_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'author',
    'authorName',
    'productionId',
    'groupId',
    'type',
    'source',
    'numberOfGenerations',
    'projectIds',
    'isPublic',
    'tenantId',
    'version',
    'createdAt',
    'updatedAt'
  ].map(key => [key, () => info('Bookkeeping of the prompt')])
);

function settlePrompts(context) {
  const { ledger, of } = context;
  const usedIds = new Set(
    promptsOf(context)
      .filter(({ used }) => used)
      .map(({ id }) => id)
  );
  for (const { path, at, text, id, groupId } of promptsOf(context)) {
    const group = groupOf(context, groupId);
    const name = group?.name || 'without a name';
    const choices = /{{[^{}:]+:[^{}]*\|/.test(text)
      ? ' Its placeholders with choices ({{name:one|two}}) become variables with choices there.'
      : '';
    ledger.settle(path, at, {
      ...(usedIds.has(id)
        ? info(`Prompt ${name}, second copy`)
        : group?.productionId && group.productionId !== id
          ? lost(`Prompt ${name}, older versions`, 'Only assistants are imported.')
          : manual(
              `Prompt ${name}`,
              `A prompt of the library, not an assistant. iHub has a prompt library too: add it there by hand.${choices}`
            ))
    });
  }
  for (const record of of.promptGroup) {
    const { value } = record;
    const inUse = usedIds.has(value.productionId);
    for (const key of ['name', 'oneliner', 'command', 'category']) {
      settle(
        context,
        null,
        record,
        pointer(key),
        inUse
          ? info(`Prompt ${value.name}, used as instructions`)
          : manual(
              `Prompt ${value.name}: name, short text and command`,
              'Goes with the prompt. Add it in the prompt library of iHub by hand.'
            )
      );
    }
    settleByRules(context, record, PROMPT_RULES, null);
    settleByRules(context, record, PROMPT_RULES, null, { at: '/productionPrompt' });
  }
  for (const record of of.prompt) settleByRules(context, record, PROMPT_RULES, null);
}

// ---------------------------------------------------------------------------
// Questions people asked

const messageText = message =>
  (isText(message.text)
    ? message.text
    : listOf(message.content)
        .filter(part => part?.type === 'text')
        .map(({ text }) => (typeof text === 'string' ? text : text?.value) || '')
        .join('\n')
  ).trim();

const newestLast = (a, b) => asText(a.createdAt || '').localeCompare(asText(b.createdAt || ''));

/** Conversation → its messages and its agent, from exported chats and the two collections. */
function chatsOf(context) {
  const chats = new Map();
  const seen = new Set();
  const chatOf = id => {
    if (!chats.has(id)) chats.set(id, { messages: [], agent: '' });
    return chats.get(id);
  };
  const add = (chat, message) => {
    if (!isObject(message)) return;
    if (!seen.has(message.messageId)) {
      if (message.messageId) seen.add(message.messageId);
      chat.messages.push(message);
    }
    listOf(message.children).forEach(child => add(chat, child));
  };
  for (const { value } of context.of.chat) {
    const chat = chatOf(value.conversationId);
    if ('messageId' in value) add(chat, value);
    else {
      chat.agent ||= value.agent_id || value.options?.agent_id || '';
      [...listOf(value.messages), ...listOf(value.messagesTree)].forEach(one => add(chat, one));
    }
  }
  return chats;
}

function readChats(context) {
  if (context.of.chat.length === 0) return;
  const byAgent = new Map(context.assistants.map(assistant => [assistant.key, assistant]));
  let taken = 0;
  for (const { messages, agent } of chatsOf(context).values()) {
    const ids = new Set(messages.map(({ messageId }) => messageId));
    // Only the first question: a later one needs the chat before it.
    const question = messages
      .filter(
        ({ isCreatedByUser, parentMessageId }) => isCreatedByUser && !ids.has(parentMessageId)
      )
      .sort(newestLast)[0];
    // A question about an attached file cannot be asked again without the file.
    if (!question || !messageText(question) || listOf(question.files).length > 0) continue;
    const answer = messages
      .filter(
        message =>
          !message.isCreatedByUser &&
          !message.error &&
          !message.unfinished &&
          messageText(message) &&
          (message.parentMessageId
            ? message.parentMessageId === question.messageId
            : message === messages[messages.indexOf(question) + 1])
      )
      .sort(newestLast)
      .at(-1);
    if (!answer) continue;
    // People can change the agent within a chat; the answer names the one that wrote it.
    const id = asText(answer.model || '').startsWith('agent_') ? answer.model : agent;
    const assistant = byAgent.get(id);
    if (!assistant) continue;
    assistant.pastAnswers ??= [];
    assistant.pastAnswers.push({
      question: messageText(question),
      answer: messageText(answer),
      ...(question.createdAt && { at: question.createdAt })
    });
    taken += 1;
  }
  context.ledger.note({
    what: `${taken} questions with their old answers`,
    outcome: 'info',
    why: 'The first question of each chat with an imported agent, for the comparison. Questions with attached files are left out.'
  });
}

// ---------------------------------------------------------------------------
// What no assistant took

function readLeftovers(context) {
  const { files, ledger, of } = context;
  settlePrompts(context);

  const whole = (records, fate) => {
    for (const { path, at, value } of records) ledger.settle(path, at, fate(value));
  };
  for (const record of of.file) {
    if (!record.used) {
      ledger.settle(
        record.path,
        record.at,
        lost(
          `File ${record.value.filename}`,
          'No assistant in this export uses this file. People attached it to a chat, or it is left over.'
        )
      );
      continue;
    }
    settle(
      context,
      null,
      record,
      '/text',
      info(
        'Text of a file as LibreChat read it',
        'The original file or a copy of this text was used.'
      )
    );
    settleByRules(context, record, FILE_RULES, null);
    settleByRules(context, record, FILE_METADATA_RULES, null, { at: '/metadata' });
  }
  for (const record of of.action.filter(({ used }) => !used)) {
    const name = withoutScheme(record.value.metadata.domain) || record.value.action_id;
    settleSecrets(context, null, record, name);
    ledger.settle(
      record.path,
      record.at,
      lost(`Action ${name}`, 'No assistant in this export uses this tool, so it was not moved.')
    );
  }
  for (const { path, at, value } of of.mcp.filter(({ used }) => !used)) {
    ledger.settle(path, at, {
      ...lost(
        `MCP server ${value.serverName || mcpName({ value, at })}`,
        'No assistant in this export uses this server. Connect it in iHub by hand if you need it.'
      ),
      secret: true
    });
  }
  whole(
    of.acl.filter(({ used }) => !used),
    ({ resourceType }) =>
      lost(
        `Sharing of other things (${resourceType})`,
        'It does not belong to an assistant in this export. Set the access in iHub per group.'
      )
  );
  whole(of.accessRole, () =>
    info('Roles of LibreChat', 'Names of its access levels. iHub has groups of its own.')
  );
  whole(of.chat, () => ({
    ...lost('Old chats', 'iHub does not take over old chats.'),
    secret: true
  }));

  for (const path of context.contents) {
    if (ledger.has(path)) continue;
    ledger.addFile(path, files.bytes(path));
    if (/\.bson(\.gz)?$/i.test(path)) {
      ledger.settle(
        path,
        '',
        lost(
          `Database file ${baseName(path)}`,
          'This importer cannot read the BSON files of mongodump. Export the collection with mongoexport as JSON.'
        )
      );
    } else if (of.file.some(({ value }) => baseName(path).startsWith(value.file_id))) {
      ledger.settle(
        path,
        '',
        lost(`File ${baseName(path)}`, 'No assistant in this export uses this file.')
      );
    }
  }
}
