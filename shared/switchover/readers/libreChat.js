// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText, canonical, leavesOf, NOT_RECOGNISED, plainText, pointer } from '../ledger.js';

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
 * Skills, groups and the answers of `/permissions/…` add what an agent only
 * points at. iHub has no import for them here, so the report says where each
 * text is and what a person has to do with it.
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
/** A text, or `''` for anything a damaged export holds in its place. */
const textOf = value => (isText(value) ? value : '');
const baseName = path => path.slice(path.lastIndexOf('/') + 1);
const unescapeKey = text => text.replace(/~1/g, '/').replace(/~0/g, '~');
const listNames = names => names.filter(isText).join(', ');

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
/** A skill: a list entry comes without `body`, the text. */
const isSkill = value =>
  isObject(value) &&
  typeof value.name === 'string' &&
  typeof value.description === 'string' &&
  !('productionId' in value) &&
  (typeof value.body === 'string' ||
    [
      'fileCount',
      'alwaysApply',
      'userInvocable',
      'disableModelInvocation',
      'allowedTools',
      'displayTitle',
      'frontmatter'
    ].some(key => key in value));
const isSkillFile = value =>
  isObject(value) && typeof value.relativePath === 'string' && typeof value.filename === 'string';
const isSkillVersion = value =>
  isObject(value) && typeof value.skillId === 'string' && 'fromVersion' in value;
/** The answer of `/api/permissions/{type}/{id}`: who may use one thing. */
const isPermissions = value =>
  isObject(value) &&
  Array.isArray(value.principals) &&
  ('resourceId' in value || 'resourceType' in value || 'public' in value);
const isGroup = value =>
  isObject(value) && typeof value.name === 'string' && Array.isArray(value.memberIds);
const isRole = value =>
  isObject(value) &&
  typeof value.name === 'string' &&
  isObject(value.permissions) &&
  Object.values(value.permissions).every(isObject);
const isAcl = value =>
  isObject(value) && 'resourceType' in value && 'principalType' in value && 'permBits' in value;
const isAccessRole = value => isObject(value) && 'accessRoleId' in value && 'permBits' in value;
/** What LibreChat adds to a server it has looked at. Without edit rights the address is left out. */
const MCP_ANSWER_FIELDS = ['toolFunctions', 'initDuration', 'requiresOAuth', 'inspectionFailed'];
const isMcpServer = value =>
  isObject(value) &&
  ((typeof value.serverName === 'string' && isObject(value.config)) ||
    (typeof value.type === 'string' &&
      /^(stdio|sse|websocket|streamable-http|http)$/.test(value.type) &&
      ['url', 'command', ...MCP_ANSWER_FIELDS].some(key => key in value)) ||
    (typeof value.url === 'string' && MCP_ANSWER_FIELDS.some(key => key in value)));

const KINDS = [
  ['agent', isAgent],
  ['history', isHistory],
  ['permissions', isPermissions],
  ['skillVersion', isSkillVersion],
  ['skillFile', isSkillFile],
  ['file', isFileRecord],
  ['chat', isChat],
  ['preset', isPreset],
  ['action', isAction],
  ['promptGroup', isPromptGroup],
  ['prompt', isPrompt],
  ['group', isGroup],
  ['skill', isSkill],
  ['role', isRole],
  ['acl', isAcl],
  ['accessRole', isAccessRole],
  ['mcp', isMcpServer]
];
/** Kinds that only LibreChat writes. The others are read when one of these is there too. */
const PROOF = new Set(['agent', 'preset', 'action', 'promptGroup', 'acl']);
/** Said of every ID, date and counter, so that no line comes without a reason. */
const BOOKKEEPING = 'LibreChat needs it for itself. The app does not.';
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
      specs: new Map(),
      takenContents: new Set()
    };
    openDocuments(context);
    const agents = groupAgents(context);
    const presets = groupById(
      context.of.preset,
      ({ value, path, at }) => textOf(value.presetId) || path + at
    );
    context.names = new Map(
      [...agents, ...presets].map(([id, { main }]) => [
        id,
        textOf(main.value.name) || textOf(main.value.title)
      ])
    );
    collectPeople(context);
    collectUsers(context, [...agents, ...presets]);
    for (const [id, group] of agents) readAgent(context, id, group);
    for (const [id, group] of presets) readPreset(context, id, group);
    readChats(context);
    readLeftovers(context);
    ownUnknown(context);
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
    if (isObject(spec)) readModelSpec(context, path, spec, index);
  });
  if (isObject(root.modelSpecs)) {
    settleMany(
      context,
      null,
      { path, at: '/modelSpecs' },
      Object.keys(root.modelSpecs)
        .filter(key => key !== 'list')
        .map(key => pointer(key)),
      lost('Settings of the model menu', 'They decide what the model menu of LibreChat shows.')
    );
  }
  for (const key of SERVER_SETTINGS) {
    if (isEmpty(root[key])) continue;
    const names =
      key === 'endpoints' && isObject(root[key])
        ? [
            ...Object.keys(root[key]).filter(name => name !== 'custom'),
            ...listOf(root[key].custom).map(entry => entry?.name)
          ].filter(isText)
        : [];
    ledger.settle(path, pointer(key), {
      ...manual(
        `Setting "${key}" of the LibreChat server`,
        `It holds for the whole server, not for one assistant.${
          names.length > 0 ? ` Providers of models: ${names.join(', ')}.` : ''
        } An admin sets it up in iHub if people need it.`
      ),
      secret: true
    });
  }
}

/** An entry of the model menu: a preset of the admin, with instructions of its own at times. */
function readModelSpec(context, path, spec, index) {
  const { ledger } = context;
  const label = isObject(spec.label) ? Object.values(spec.label)[0] : spec.label;
  const what = `Model specification ${textOf(label) || textOf(spec.name) || index + 1}`;
  const record = { path, at: pointer('modelSpecs', 'list', index) };
  const preset = isObject(spec.preset) ? spec.preset : {};
  if (isText(spec.name)) context.specs.set(spec.name, what);
  for (const key of ['promptPrefix', 'instructions', 'system', 'greeting']) {
    settle(
      context,
      null,
      record,
      pointer('preset', key),
      manual(
        `${what}: ${key === 'greeting' ? 'greeting' : 'instructions'} (${key})`,
        'It has a text of its own. Create an app with it if people need it.'
      )
    );
  }
  settle(
    context,
    null,
    record,
    '/conversation_starters',
    manual(`${what}: conversation starters`, 'Add them to the app you create for it.')
  );
  const rest = Object.keys(spec).flatMap(key =>
    key === 'preset' ? Object.keys(preset).map(name => pointer(key, name)) : [pointer(key)]
  );
  settleMany(
    context,
    null,
    record,
    rest.filter(at => leavesOf(ledger.valueAt(path, record.at + at)).length > 0),
    lost(
      what,
      isText(preset.agent_id)
        ? 'An entry of the model menu that opens an agent. Agents are imported by themselves.'
        : 'An entry of the model menu, set up by an admin. It is not imported.'
    )
  );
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
      ledger.settle(path, pointer(key), info('Paging of the list'));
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

const info = (what, why = BOOKKEEPING) => ({ what, outcome: 'info', why });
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
  stream: value =>
    value === false
      ? lost('Answers appear in one piece', 'iHub shows an answer while it is written.')
      : info('Answers appear while they are written', 'The same in iHub.'),
  thinkingDisplay: () =>
    lost('Display of the thinking', 'iHub decides what people see of the thinking.'),
  additionalModelRequestFields: () => lost('Extra fields sent to the model', NO_SAMPLING),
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
const PICTURE_WHY = 'iHub apps use an icon and a colour. Choose them in the app editor.';

/** Fields of an agent whose fate depends on nothing else in the export. */
const AGENT_RULES = {
  _id: () => info('Bookkeeping of LibreChat'),
  __v: () => info('Bookkeeping of LibreChat'),
  id: () => info('ID in LibreChat'),
  author: () => info('ID of the owner', OWNER_WHY),
  created_at: () => info('Dates'),
  object: () => info('Bookkeeping of LibreChat'),
  updatedBy: () => info('Bookkeeping of LibreChat'),
  tenantId: () => info('Bookkeeping of LibreChat'),
  createdAt: () => info('Dates'),
  updatedAt: () => info('Dates'),
  version: () => info('Number of versions'),
  actionsHash: () => info('Bookkeeping of LibreChat'),
  isEditable: () =>
    info('Rights of the person who made the export', 'It says nothing about the assistant.'),
  access_level: () => info('Bookkeeping of LibreChat'),
  favoriteCount: () => info('Popularity', 'iHub counts for itself.'),
  favoriteRaisedAt: () => info('Popularity', 'iHub counts for itself.'),
  mcpServerGrants: () =>
    info('Origin of the MCP servers', 'The servers are listed one by one with their tools.'),
  marketplace: value =>
    value?.disabled === true
      ? lost(
          'Blocked in the marketplace of LibreChat',
          'LibreChat had blocked this assistant. Check it before you switch on the app.'
        )
      : info('Origin in the marketplace', 'The app has no link to the marketplace of LibreChat.'),
  additional_instructions: () =>
    manual('Additional instructions', 'Add them to the instructions of the app by hand.'),
  runtime: () => info('Kind of assistant', 'Taken from its other settings.'),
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

/** Parts of a name that say the value is a key. */
const SECRET_PART =
  /(^key|secret|passw(or)?d|passphrase|token|credential|authorization|cookie|(api|private|access)[-_]?key)s?$/i;
const isSecret = (at, value) =>
  typeof value === 'string' && at.split('/').some(part => SECRET_PART.test(part));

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

/** Whether a value stays out of the report: a key, or an address that can hold one. */
const hidesKey = (at, value) =>
  isSecret(at, value) || (typeof value === 'string' && addressOf(value).hidden);

const VALUE_LENGTH = 80;
/** A value for the text of a line. */
function inWords(at, value) {
  if (isSecret(at, value)) return '••••';
  const text = asText(typeof value === 'string' ? addressOf(value).url : value)
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > VALUE_LENGTH
    ? `${text.slice(0, VALUE_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…`
    : text;
}

/**
 * Settle several values with one fate. The report shows them as one line with
 * the first value, so the line names all of them.
 */
function settleMany(context, assistant, record, pointers, fate) {
  const { ledger } = context;
  const taken = pointers
    .map(at => ({ at, entry: settle(context, assistant, record, at, fate) }))
    .filter(({ entry }) => entry);
  if (taken.length < 2) return;
  const names = taken.map(({ at }) => {
    const name = unescapeKey(at.slice(1)).replace(/\//g, ' › ');
    return fate.outcome === 'info'
      ? name
      : `${name} = ${inWords(at, ledger.valueAt(record.path, record.at + at))}`;
  });
  for (const { entry } of taken) entry.why = `${fate.why} Fields: ${names.join('; ')}.`.trim();
}

/** The values another record holds too. The rest stays open. */
function settleSame(context, assistant, record, first, what) {
  const { ledger } = context;
  for (const [at, value] of leavesOf(record.value)) {
    if (isEmpty(value)) continue;
    if (canonical(ledger.valueAt(first.path, first.at + at)) !== canonical(value)) continue;
    settle(context, assistant, record, at, {
      ...info(what, `The same is in ${first.path}.`),
      secret: hidesKey(at, value)
    });
  }
}

/** Settle every known field that has a value. Fields without a rule stay open. */
function settleByRules(context, record, rules, assistant, { at = '' } = {}) {
  const object = context.ledger.valueAt(record.path, record.at + at);
  if (!isObject(object)) return;
  const groups = new Map();
  for (const [key, value] of Object.entries(object)) {
    if (!Object.hasOwn(rules, key) || isEmpty(value)) continue;
    const fate = rules[key](value);
    const id = JSON.stringify(fate);
    if (!groups.has(id)) groups.set(id, { fate, pointers: [] });
    groups.get(id).pointers.push(at + pointer(key));
  }
  for (const { fate, pointers } of groups.values()) {
    settleMany(context, assistant, record, pointers, fate);
  }
}

/**
 * What nothing above knew, in a record of an assistant: the line says whose it
 * is, and never shows a key.
 */
function ownUnknown(context) {
  const { of } = context;
  for (const record of Object.values(of).flat()) {
    if (!record.owner) continue;
    for (const [at, value] of leavesOf(record.value)) {
      if (isEmpty(value)) continue;
      const entry = settle(context, record.owner, record, at, {
        ...lost(unescapeKey(at.slice(1)).replace(/\//g, ' › '), NOT_RECOGNISED),
        secret: hidesKey(at, value)
      });
      if (entry) entry.unknown = true;
    }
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
  for (const record of [main, ...copies]) record.owner = assistant;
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
  noteServerNames(context, assistant, main);
  readSkills(context, assistant, main);
  readTeam(context, assistant, main);
  readAccess(context, assistant, main, copies);
  settleByRules(context, main, AGENT_RULES, assistant);

  settleHistories(context, assistant, main, [
    ...[main, ...copies].map(record => ({ record, at: '/versions' })),
    ...histories.map(record => ({ record, at: '' }))
  ]);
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
        file: prompt.path,
        to: 'app › system',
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
          `LibreChat used this prompt as the instructions${linked.source === 'langfuse' ? ' (kept in Langfuse)' : ''}, but ${
            linked.restricted
              ? 'the person who made the export may not see it'
              : 'its text is not in the export'
          }. ${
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
  if (assistant.model) claim(context, assistant, record, '/model', 'model', 'Model');
  const provider = record.value[providerKey];
  const kind = record.value.endpointType;
  settle(
    context,
    assistant,
    record,
    pointer(providerKey),
    manual(
      `Provider of the model: ${inWords('', provider ?? '')}`,
      'The name of the provider in LibreChat. In iHub, the provider belongs to the model. An admin connects it if no model of it is there yet.'
    )
  );
  settle(
    context,
    assistant,
    record,
    '/endpointType',
    info(
      `Kind of provider: ${inWords('', kind ?? '')}`,
      kind === 'custom'
        ? 'An OpenAI-compatible service with an address of its own, set in librechat.yaml.'
        : 'How LibreChat talks to the provider. In iHub this belongs to the model.'
    )
  );
}

function readParameters(context, assistant, record, at) {
  const parameters = context.ledger.valueAt(record.path, record.at + at);
  if (!isObject(parameters)) return;
  if (!isEmpty(parameters.temperature)) assistant.temperature = parameters.temperature;
  claim(context, assistant, record, `${at}/temperature`, 'temperature', 'Temperature');
  if (parameters.web_search === true) assistant.capabilities.webSearch = true;
  if (parameters.web_search === false) {
    settle(context, assistant, record, `${at}/web_search`, info('Web search of the model', OFF));
  } else if (parameters.web_search === true) {
    claim(context, assistant, record, `${at}/web_search`, 'capability:webSearch', 'Web search', {
      reference: true
    });
  }
  if (at && parameters.model === assistant.model) {
    settle(
      context,
      assistant,
      record,
      `${at}/model`,
      info('Second copy of the model', 'The same as the model of the assistant.')
    );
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
    why: 'LibreChat allows it for every assistant unless "fileConfig" in librechat.yaml says otherwise. It is off in the app: switch on the upload if people need it.'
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

/**
 * A PDF of scanned pages: pictures, and no font to write a text with. Objects
 * in compressed streams can hide a font, so then nobody can tell from outside.
 */
function isPicturePdf(bytes) {
  if (bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46)
    return false;
  const text = new TextDecoder('latin1').decode(bytes);
  return /\/Subtype\s*\/Image\b/.test(text) && !/\/Font|\/ObjStm/.test(text);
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
  const withText = records.find(({ value }) => isText(value.text));
  const pictures = path && isPicturePdf(files.bytes(path));
  if (path && !(pictures && withText)) {
    context.takenContents.add(path);
    if (!ledger.has(path)) ledger.addFile(path, files.bytes(path));
    entry.bytes = files.bytes(path);
    ledger.claim(path, '', { assistant: assistant.key, slot, what: label });
    const size = record?.value.bytes;
    const differs = typeof size === 'number' && size !== entry.bytes.length;
    entry.why = [
      use.changed,
      pictures &&
        'Its pages are pictures without text, so iHub finds nothing in it. An admin has to switch on text recognition, or replace the file by one with text.',
      differs &&
        `The file has ${entry.bytes.length} bytes, but LibreChat recorded ${size}. Check that it is the right one.`
    ]
      .filter(Boolean)
      .join(' ');
    return;
  }
  if (withText) {
    if (path) {
      context.takenContents.add(path);
      if (!ledger.has(path)) ledger.addFile(path, files.bytes(path));
      ledger.claim(path, '', { assistant: assistant.key, slot, what: label, reference: true });
    }
    // The database keeps the text it read from a file, which is all the model ever saw of it.
    entry.bytes = new TextEncoder().encode(withText.value.text);
    const extension = withText.value.textFormat === 'html' ? '.html' : '.txt';
    if (!/\.(txt|md|csv|html?)$/i.test(name)) entry.name = name + extension;
    entry.why =
      `${path ? 'The pages of the original are pictures without text.' : 'The original file is not in the export.'} The app got the text LibreChat had read from it, as ${entry.name}. ${use.changed}`.trim();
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
    'importDigest',
    'importShared',
    'trashUploadExpiry',
    'purgeAfter',
    'purgeStartedAt',
    'purgeRetryable',
    'storageOperations',
    'deletionAttempts',
    'deletionRetryAt',
    'retentionHold',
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
FILE_RULES.trashedAt = () =>
  manual(
    'File from the trash of LibreChat',
    'Someone had deleted this file in LibreChat. Remove it from the project of the app if it is no longer wanted.'
  );
const FILE_METADATA_RULES = Object.fromEntries(
  [
    'codeOutput',
    'mcpFileTransfer',
    'editedFrom',
    'runFile',
    'workspaceImports',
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

/** Whether a person had to agree before one of its tools ran. */
const asksApproval = ({ tool_options: options }) =>
  isObject(options) &&
  Object.values(options).some(one => ['ask', 'chat', 'always'].includes(one?.approval_mode));

function readActions(context, assistant, main) {
  const { files, of } = context;
  const agent = main.value;
  const names = listOf(agent.actions);
  const byId = new Map(
    names.filter(isText).map(name => [name.slice(name.lastIndexOf('_action_') + 8), name])
  );
  assistant.actionLinks = [];

  const add = (found, domainKey) => {
    // The list of the server and the collection can both hold it.
    const best = found.find(({ value }) => !isEmpty(value.metadata.raw_spec)) || found[0];
    const records = [best, ...found.filter(record => record !== best)];
    const { value } = best;
    const { metadata } = value;
    const index = assistant.actions.length;
    const slot = `action:${index}`;
    const name = withoutScheme(metadata.domain) || `Action ${index + 1}`;
    const what = `Action ${name}`;
    assistant.actions.push({
      name,
      openapi: isEmpty(metadata.raw_spec) ? null : metadata.raw_spec,
      auth: actionAuth(metadata.auth),
      // Unless a tool is set to ask, LibreChat runs every call at once.
      ...(!asksApproval(agent) && { asksFirst: false })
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
      record.owner ??= assistant;
      if (record !== best) settleSame(context, assistant, record, best, `Second copy of ${what}`);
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
    if (!isText(name)) return;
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
  for (const key of ['type', 'authorization_type', 'custom_auth_header']) {
    claim(context, assistant, record, `${at}/auth/${key}`, `${slot}:auth`, `Sign-in of ${name}`, {
      reference: true
    });
  }
  for (const key of [
    'authorization_url',
    'client_url',
    'scope',
    'token_exchange_method',
    'authorization_content_type'
  ]) {
    settleSignIn(context, assistant, record, `${at}/auth/${key}`, name);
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

const SIGN_IN_FIELD = {
  authorization_url: 'address where people sign in',
  client_url: 'address for tokens',
  token_url: 'address for tokens',
  revocation_endpoint: 'address to end a sign-in',
  redirect_uri: 'address after the sign-in',
  scope: 'rights it asks for',
  scopes: 'rights it asks for',
  token_exchange_method: 'how it asks for a token',
  authorization_content_type: 'format of the request',
  client_id: 'client ID',
  source: 'who enters the key',
  authorization_type: 'kind of key',
  custom_header: 'name of the header'
};

/** One setting of a sign-in: an admin has to type it again, so the line holds its value. */
function settleSignIn(context, assistant, record, at, name, more = '') {
  const value = context.ledger.valueAt(record.path, record.at + at);
  if (isEmpty(value)) return;
  const key = at.slice(at.lastIndexOf('/') + 1);
  const secret = isSecret(at.slice(at.lastIndexOf('/')), value) || /Preview$/.test(key);
  const about = SIGN_IN_FIELD[key] ? `${SIGN_IN_FIELD[key]} (${key})` : key;
  const url = typeof value === 'string' ? addressOf(value) : { hidden: false };
  settle(context, assistant, record, at, {
    ...manual(
      `Sign-in of ${name}: ${about}`,
      secret
        ? `LibreChat keeps this key for its own server. An admin has to enter it in iHub.${more}`
        : `It was ${inWords('', url.hidden ? url.url : value)}.${
            url.hidden ? ' The rest of the address may hold a key and is left out here.' : ''
          } An admin needs it to set up the sign-in again.${more}`
    ),
    secret: secret || url.hidden
  });
}

const ACTION_RULES = Object.fromEntries(
  ['_id', '__v', 'action_id', 'agent_id', 'type', 'user', 'tenantId', 'createdAt', 'updatedAt'].map(
    key => [key, () => info('Bookkeeping of the action')]
  )
);
ACTION_RULES.version = () => info('Bookkeeping of the action');

function settleSecrets(context, assistant, record, name) {
  for (const key of ['api_key', 'oauth_client_id', 'oauth_client_secret']) {
    settle(context, assistant, record, `/metadata/${key}`, {
      ...manual(
        `Key of ${name} (${key})`,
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
          ? info(`How ${tool} may run (${key})`, OFF)
          : lost(
              `How ${tool} may run (${key})`,
              `It was ${inWords('', value ?? '')}. iHub decides itself how a tool runs.`
            )
      );
    }
    settle(
      context,
      assistant,
      record,
      `${at}/approval_mode`,
      settings.approval_mode === 'allow'
        ? info(
            `Approval of ${tool}: allow`,
            'It ran without asking. iHub asks before a tool changes data.'
          )
        : manual(
            `Approval of ${tool}: ${inWords('', settings.approval_mode ?? '')}`,
            'A person had to agree before the tool ran. iHub asks before a tool changes data. Check the setting of each action if it must ask at other times too.'
          )
    );
    settle(
      context,
      assistant,
      record,
      `${at}/approval_revision`,
      info(`Approval of ${tool}: version of the setting`)
    );
    settle(
      context,
      assistant,
      record,
      `${at}/limits`,
      lost(`Limits of ${tool}`, 'iHub has limits of its own for scheduled tasks.')
    );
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
// Skills

const SKILL_IN_IHUB =
  'iHub has skills too. Create it in the library (New → New skill) or import it as .zip under Admin → Skills, and choose it in the app.';

/** Skill files of an unpacked skill: folder → its paths, and the name in the header. */
function skillFolders(context) {
  context.skillFolders ??= context.contents
    .filter(path => baseName(path) === 'SKILL.md')
    .map(path => {
      const folder = path.slice(0, -'SKILL.md'.length);
      const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(context.files.text(path) || '')?.[1] || '';
      const name = /^name:\s*["']?([^"'\r\n]+)/m.exec(header)?.[1].trim();
      return {
        path,
        folder,
        name: name || folder.split('/').filter(Boolean).at(-1) || 'without a name'
      };
    });
  return context.skillFolders;
}

/** ID → `{ name, records, text }`; `text` says where the text of the skill is. */
function skillsOf(context) {
  if (context.skills) return context.skills;
  context.skills = new Map();
  for (const record of context.of.skill) {
    const id = isText(record.value._id) ? record.value._id : record.value.name;
    const skill = context.skills.get(id) || { name: record.value.name, records: [], users: [] };
    skill.records.push(record);
    context.skills.set(id, skill);
  }
  for (const skill of context.skills.values()) {
    // The record with the text first: the others only repeat it.
    skill.records.sort((a, b) => isText(b.value.body) - isText(a.value.body));
    const [{ path, value }] = skill.records;
    skill.text = isText(value.body)
      ? path
      : skillFolders(context).find(({ name }) => name === skill.name)?.path;
  }
  return context.skills;
}

/** The name of the skill a file belongs to, or `''`. */
function skillOfFile(context, id) {
  const file = context.of.skillFile.find(({ value }) => [value.file_id, value.fileId].includes(id));
  return file ? skillName(context, file.value.skillId) : '';
}
const skillName = (context, id) =>
  skillsOf(context).get(id)?.name || (isText(id) ? `with the ID ${id}` : 'without a name');

function readSkills(context, assistant, main) {
  const agent = main.value;
  const skills = skillsOf(context);
  const ids = listOf(agent.skills);
  // Without the switch LibreChat uses none, and without a choice it uses all of them.
  const scope =
    agent.skills_enabled !== true
      ? 'none'
      : agent.skills_scope || (ids.some(isText) ? 'selected' : 'all');
  const on = { all: true, selected: true }[scope] === true;
  ids.forEach((id, index) => {
    if (!isText(id)) return;
    const skill = skills.get(id);
    const what = `Skill ${skillName(context, id)}`;
    let fate;
    if (!on && !assistant.partial) {
      fate = info(what, 'It is on the list of the assistant, but skills were switched off for it.');
    } else {
      skill?.users.push(assistant);
      if (!skill) {
        fate = lost(
          what,
          'The export names this skill only by its ID. Add the skill (/api/skills/{id}, or the "skills" collection) and import again to see its text.'
        );
      } else if (!skill.text) {
        fate = lost(
          what,
          `The export holds the name of this skill but not its text. Save /api/skills/${id} too to see it. ${SKILL_IN_IHUB}`
        );
      } else {
        fate = manual(
          what,
          `The assistant used this skill. Its text is in ${skill.text}. ${SKILL_IN_IHUB}`
        );
      }
    }
    settle(context, assistant, main, `/skills/${index}`, fate);
  });
  if (scope === 'all') {
    for (const skill of skills.values()) skill.users.push(assistant);
  }
  const names = listNames([...skills.values()].map(({ name }) => name));
  settleMany(
    context,
    assistant,
    main,
    ['/skills_enabled', '/skills_scope'],
    on
      ? manual(
          `Skills switched on (${scope})`,
          `${
            scope === 'all'
              ? `It could use every skill that the person in the chat could use. ${names ? `In this export: ${names}.` : 'This export holds no skills: add the answers of /api/skills/{id}.'}`
              : 'It could use the chosen skills.'
          } Switch on Agent Skills under Admin → Features, then skills in the app editor.`
        )
      : info('Skills', OFF)
  );
}

const SKILL_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'author',
    'version',
    'fileCount',
    'tenantId',
    'createdAt',
    'updatedAt',
    'revisionAttempt',
    'deletionNeedsJournal',
    'deletionJournalAttemptAt',
    'invocationMode',
    'warnings'
  ].map(key => [key, () => info('Bookkeeping of the skill')])
);

function settleSkill(context, skill) {
  const { ledger } = context;
  const users = [...new Set(skill.users)];
  const owner = users.length === 1 ? users[0] : null;
  const names = listNames(users.map(({ name }) => name || 'an assistant without a name'));
  const used = users.length > 0 ? `Used by ${names}.` : nobody(context, 'uses this skill');
  const what = `Skill ${skill.name}`;
  const [first, ...copies] = skill.records;
  const goesWith = `${used} It goes with the skill: add it there.`;
  const rules = {
    ...SKILL_RULES,
    name: () => manual(`${what}: name`, goesWith),
    displayTitle: () => manual(`${what}: title`, goesWith),
    description: () =>
      manual(
        `${what}: description`,
        `${goesWith} The model reads it to decide when to use the skill.`
      ),
    body: () =>
      manual(
        `${what}: instructions`,
        `${used} The full text is in the field "body" of this file. ${SKILL_IN_IHUB}`
      ),
    frontmatter: () =>
      manual(`${what}: header`, `${used} Write these settings at the top of SKILL.md.`),
    disableModelInvocation: value =>
      value === true
        ? manual(
            `${what}: only people start it`,
            `${used} Write "disable-model-invocation: true" at the top of SKILL.md.`
          )
        : info(`${what}: the model may start it`, 'The same in iHub.'),
    userInvocable: value =>
      value === false
        ? lost(
            `${what}: people cannot start it`,
            `${used} In iHub people can start every skill of the app by name.`
          )
        : info(`${what}: people may start it`, 'The same in iHub.'),
    allowedTools: value =>
      manual(
        `${what}: its tools`,
        `${used} The skill brought these tools with it: ${listNames(listOf(value))}. In iHub, give them to the app.`
      ),
    alwaysApply: value =>
      value === true
        ? manual(
            `${what}: used in every chat`,
            `${used} In the app editor, let the app start its skills by itself, or add the text to the instructions.`
          )
        : info(`${what}: used in every chat`, OFF),
    learning: whenOn(`${what}: agents may change it`, 'iHub skills are changed by people only.'),
    category: () => lost(`${what}: category`, `${used} It is not imported.`),
    authorName: () => lost(`${what}: author`, `${used} It is not imported.`),
    isPublic: value =>
      value === true
        ? manual(`${what}: shared with everyone`, `${used} Set in iHub which groups may use it.`)
        : info(`${what}: not shared with everyone`, 'A new skill in iHub is private at first too.'),
    source: () => info(`${what}: origin`, 'Where LibreChat got it from. iHub does not follow it.'),
    sourceMetadata: () =>
      info(`${what}: origin`, 'Where LibreChat got it from. iHub does not follow it.'),
    marketplace: () =>
      info(`${what}: origin`, 'Where LibreChat got it from. iHub does not follow it.'),
    deletingAt: () => lost(`${what}: being deleted`, 'Someone was deleting it in LibreChat.')
  };
  for (const record of skill.records) if (owner) record.owner = owner;
  settleByRules(context, first, rules, owner);
  for (const copy of copies) {
    settleSame(context, owner, copy, first, `${what}: second copy`);
    settleByRules(context, copy, rules, owner);
  }
  if (!skill.text) {
    ledger.note({
      assistant: owner?.key ?? null,
      what: `${what}: instructions`,
      file: first.path,
      why: `${used} LibreChat leaves the text out of its list of skills. Save /api/skills/${textOf(first.value._id) || '{id}'} too, or copy the text from LibreChat.`
    });
  }
}

const SKILL_FILE_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'skillId',
    'file_id',
    'fileId',
    'filename',
    'filepath',
    'storageKey',
    'storageRegion',
    'source',
    'sourceMetadata',
    'mimeType',
    'bytes',
    'category',
    'author',
    'tenantId',
    'isBinary',
    'codeEnvRef',
    'codeEnvRefs',
    'createdAt',
    'updatedAt'
  ].map(key => [key, () => info('Bookkeeping of the file of a skill')])
);

function settleSkillFile(context, record) {
  const { files, ledger, contents } = context;
  const { value } = record;
  const id = value.file_id || value.fileId;
  const known = skillsOf(context).get(value.skillId);
  const path =
    (isText(id) && contents.find(entry => baseName(entry).startsWith(id))) ||
    contents.find(entry => known && entry.endsWith(`${known.name}/${value.relativePath}`));
  const elsewhere = context.of.skillFile.find(
    other =>
      other !== record &&
      isText(other.value.content) &&
      other.value.relativePath === value.relativePath &&
      [other.value.file_id, other.value.fileId].includes(id)
  );
  const skill =
    known || !isText(id)
      ? skillName(context, value.skillId)
      : skillOfFile(context, id) || skillName(context, value.skillId);
  const what = `File ${value.relativePath} of the skill ${skill}`;
  const add = 'Add it to the skill in iHub by hand. iHub takes text files and never runs scripts.';
  const place =
    (isText(value.content) && 'the field "content" of this file') || elsewhere?.path || path;
  const fate = place
    ? manual(what, `Its content is in ${place}. ${add}`)
    : lost(
        what,
        `The export names this file but does not contain it. Download it from the skill in LibreChat. ${add}`
      );
  settle(context, null, record, '/content', fate);
  settle(context, null, record, '/relativePath', fate);
  settle(
    context,
    null,
    record,
    '/isExecutable',
    value.isExecutable === true
      ? lost(`${what}: may run`, 'iHub never runs the scripts of a skill.')
      : info(`${what}: does not run`, 'The same in iHub.')
  );
  settleByRules(context, record, SKILL_FILE_RULES, null);
  if (path && !ledger.has(path)) {
    ledger.addFile(path, files.bytes(path));
    ledger.settle(path, '', manual(what, `This file belongs to the skill. ${add}`));
  }
}

function settleSkills(context) {
  const { files, ledger, of, contents } = context;
  const skills = [...skillsOf(context).values()];
  for (const skill of skills) settleSkill(context, skill);
  for (const record of of.skillFile) settleSkillFile(context, record);
  for (const { path, at, value } of of.skillVersion) {
    ledger.settle(
      path,
      at,
      lost(
        `Skill ${skillName(context, value.skillId)}: older versions`,
        'Only the current version is of interest for iHub. Keep the export if you may need an older text.'
      )
    );
  }
  for (const { path, folder, name } of skillFolders(context)) {
    for (const entry of contents) {
      if (ledger.has(entry) || (entry !== path && !(folder && entry.startsWith(folder)))) continue;
      ledger.addFile(entry, files.bytes(entry));
      ledger.settle(
        entry,
        '',
        manual(
          `Skill ${name}: ${entry.slice(folder.length)}`,
          `A file of a skill. ${SKILL_IN_IHUB}`
        )
      );
    }
  }
}

// ---------------------------------------------------------------------------
// MCP servers

const mcpName = ({ value, at }) =>
  textOf(value.serverName) || unescapeKey(at.slice(at.lastIndexOf('/') + 1));

/** The form of a server's name in the name of a tool. */
const normalizedName = name => name.replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/^_+|_+$/g, '');
const isServerNamed = server => record =>
  [mcpName(record), record.value.normalizedServerName, normalizedName(mcpName(record))].includes(
    server
  );

/** `tool_mcp_server` in two: both halves can hold the divider, so a known server name decides. */
function splitMcpTool(context, tool) {
  const known = context.of.mcp
    .flatMap(record => [mcpName(record), normalizedName(mcpName(record))])
    .filter(name => name && tool.endsWith(`_mcp_${name}`))
    .sort((a, b) => b.length - a.length)[0];
  const cut = known ? tool.length - known.length - 5 : tool.lastIndexOf('_mcp_');
  return { part: tool.slice(0, cut), server: tool.slice(cut + 5) };
}

const mcpToolsOf = (context, value) =>
  listOf(value.tools)
    .filter(tool => isText(tool) && tool.includes('_mcp_'))
    .map(tool => splitMcpTool(context, tool));

/** Who uses a server, and which tools of it: its settings stand in the export only once. */
function collectUsers(context, groups) {
  context.mcpUsers = new Map();
  for (const [id, { main }] of groups) {
    for (const { server, part } of mcpToolsOf(context, main.value)) {
      const users = context.mcpUsers.get(server) || new Map();
      context.mcpUsers.set(server, users);
      const user = users.get(id) || { name: context.names.get(id) || id, tools: [] };
      user.tools.push(part);
      users.set(id, user);
    }
  }
}

function readMcpTool(context, assistant, record, at, tool) {
  const { part, server } = splitMcpTool(context, tool);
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

/** Without edit rights the tools are left out, and only this list names the servers. */
function noteServerNames(context, assistant, main) {
  const known = new Set(
    mcpToolsOf(context, main.value).map(({ server }) => normalizedName(server))
  );
  listOf(main.value.mcpServerNames).forEach((name, index) => {
    if (!isText(name)) return;
    settle(
      context,
      assistant,
      main,
      `/mcpServerNames/${index}`,
      known.has(normalizedName(name))
        ? info(`Name of the MCP server ${name}`, 'Listed with the tools of the assistant.')
        : lost(
            `MCP server ${name}`,
            'The assistant used this server, but its list of tools does not say which tools. Export the agent again as someone who may edit it, or connect the server in iHub by hand.'
          )
    );
  });
}

/** Fields of an MCP server with a line for each part, since an admin has to type them again. */
const SIGN_IN_GROUPS = ['oauth', 'apiKey', 'obo'];
/** Fields whose values can be keys. The line names what they are called. */
const HIDDEN_MCP_FIELDS = {
  headers: 'HTTP headers',
  requestHeaders: 'HTTP headers of a single request',
  oauth_headers: 'HTTP headers of the sign-in',
  env: 'environment variables',
  args: 'start arguments',
  proxy: 'proxy'
};
const TECHNICAL_MCP_FIELDS = [
  'timeout',
  'initTimeout',
  'sseReadTimeout',
  'maxTimeout',
  'startup',
  'chatMenu',
  'iconPath',
  'resend',
  'protocol',
  'stderr',
  'fileTransfer',
  'omitEmptyOptionalArgs',
  'oauthRefreshWaitTimeout',
  'oauthRefreshCoordination',
  'oauthPersistenceWaitTimeout',
  'oauthPrompt'
];
/** What LibreChat found out by itself about a server. */
const FOUND_MCP_FIELDS = [
  'capabilities',
  'toolFunctions',
  'oauthToolCatalog',
  'oauthMetadata',
  'initDuration',
  'inspectionFailed',
  'requestScoped',
  'updatedAt',
  'createdAt',
  'dbId',
  'source',
  'author',
  'tenantId',
  'secretMarks',
  'storedProxy',
  'consumeOnly',
  'conveyedBy',
  'agentKey'
];

function mcpAuth(config) {
  if (config.oauth || config.requiresOAuth) return { type: 'oauth-user' };
  if (!config.apiKey) return { type: 'unknown' };
  const { authorization_type: type, custom_header: header } = config.apiKey;
  return type === 'basic' || type === 'bearer'
    ? { type }
    : { type: 'header', ...(isText(header) && { header }) };
}

/** An entry of a map holds the settings itself, a record of the database under `config`. */
function mcpConfig({ value }) {
  return isObject(value.config)
    ? { config: value.config, base: '/config' }
    : { config: value, base: '' };
}
const isRemote = ({ url, type }) => isText(url) && !/^wss?:/i.test(url) && type !== 'websocket';

/** The slot of the server, or the reason why it cannot move. */
function addMcpServer(context, assistant, server) {
  const { of, ledger } = context;
  const records = of.mcp.filter(isServerNamed(server));
  if (records.length === 0) {
    return 'The export names this server but does not hold its address. Add librechat.yaml or the "mcpservers" collection and import again, or connect the server in iHub by hand.';
  }
  const best =
    records.find(record => isRemote(mcpConfig(record).config)) ||
    records.find(record => ['url', 'command'].some(key => isText(mcpConfig(record).config[key]))) ||
    records[0];
  const { config } = mcpConfig(best);
  const remote = isRemote(config);
  const index = assistant.mcpServers.length;
  const address = remote ? addressOf(config.url) : null;
  const reason =
    isText(config.url) || isText(config.command)
      ? 'This MCP server runs inside LibreChat or uses a kind of connection that iHub does not take over. An admin has to set it up in iHub.'
      : 'The export describes this server without its address, which LibreChat shows only to people who may edit the server. Export it again as an admin, or connect the server in iHub by hand.';
  if (remote) {
    assistant.mcpServers.push({
      name: config.title || server,
      url: address.url,
      // Without a type, LibreChat takes a web address for the older SSE.
      transport: !config.type || config.type === 'sse' ? 'sse' : 'streamableHttp',
      auth: mcpAuth(config)
    });
  }
  const what = `MCP server ${server}`;
  if (address?.hidden) {
    ledger.note({
      assistant: assistant.key,
      what: `Key in the address of ${what}`,
      outcome: 'manual',
      why: 'The address held more than the server and path, which may be a key. The app got it without that part. An admin has to add it in iHub.'
    });
  }
  const users = [...context.mcpUsers.get(server).values()];
  const about = {
    what,
    users,
    more: users.length > 1 ? ` It concerns ${listNames(users.map(({ name }) => name))}.` : ''
  };
  // The best record first, so that the others only add what it does not say.
  for (const record of [best, ...records.filter(other => other !== best)]) {
    record.used = true;
    record.owner ??= assistant;
    if (record !== best) settleSecondMcp(context, assistant, record, best, about);
    const { base } = mcpConfig(record);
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
      settleMany(
        context,
        assistant,
        record,
        ['type', 'title', 'command', 'cwd', 'url'].map(key => base + pointer(key)),
        lost(what, reason)
      );
    }
    settleMcpSettings(context, users.length > 1 ? null : assistant, record, base, about);
  }
  return remote ? `mcp:${index}` : reason;
}

/** The same server in another file: what is the same is no news, another address is. */
function settleSecondMcp(context, assistant, record, best, { what }) {
  const { ledger } = context;
  const [first, second] = [mcpConfig(best), mcpConfig(record)];
  for (const [at, value] of leavesOf(second.config)) {
    if (isEmpty(value)) continue;
    const used = ledger.valueAt(best.path, best.at + first.base + at);
    if (canonical(used) === canonical(value)) {
      settle(context, assistant, record, second.base + at, {
        ...info(`Second copy of ${what}`, `The same is in ${best.path}.`),
        secret: hidesKey(at, value) || HIDDEN_MCP_FIELDS[at.split('/')[1]] !== undefined
      });
    } else if (at === '/url' && isText(first.config.url)) {
      settle(context, assistant, record, `${second.base}/url`, {
        ...lost(
          `Another address of ${what}`,
          'Two files give this server different addresses. The other one was used. Check which one is right.'
        ),
        secret: addressOf(value).hidden
      });
    }
  }
}

function settleMcpSettings(context, assistant, record, base, about) {
  const { ledger } = context;
  const { config } = mcpConfig(record);
  const { what, more, users } = about;
  const one = (key, fate) => settle(context, assistant, record, base + pointer(key), fate);
  for (const key of SIGN_IN_GROUPS) {
    if (!isObject(config[key])) continue;
    for (const [at] of leavesOf(config[key])) {
      settleSignIn(context, assistant, record, `${base}/${key}${at}`, what, more);
    }
  }
  for (const [key, label] of Object.entries(HIDDEN_MCP_FIELDS)) {
    const value = ledger.valueAt(record.path, record.at + base + pointer(key));
    const names = isObject(value) ? ` Names: ${listNames(Object.keys(value))}.` : '';
    one(key, {
      ...manual(
        `Settings of ${what}: ${label} (${key})`,
        `They may hold keys, so the values are not shown.${names} An admin has to enter them in iHub.${more}`
      ),
      secret: true
    });
  }
  const personal = isObject(config.customUserVars)
    ? Object.entries(config.customUserVars).map(([key, entry]) => entry?.title || key)
    : [];
  one(
    'customUserVars',
    lost(
      `Personal values of ${what}`,
      `Each person entered a value of their own in LibreChat, for example a key: ${listNames(personal)}.${more}`
    )
  );
  one(
    'serverInstructions',
    config.serverInstructions === false
      ? info(`Instructions of ${what}`, OFF)
      : manual(
          `Instructions of ${what}`,
          config.serverInstructions === true
            ? `LibreChat added the instructions the server sends to those of the assistant. Add them to the app by hand if you need them.${more}`
            : `LibreChat added this text to the instructions of the assistant. Add it to the app by hand if you need it.${more}`
        )
  );
  one(
    'resolvedInstructions',
    manual(
      `Text of the instructions of ${what}`,
      `The text the server had sent. Add it to the app by hand if you need it.${more}`
    )
  );
  one(
    'requiresOAuth',
    config.requiresOAuth
      ? manual(
          `Sign-in of ${what}`,
          `Each person signs in. Set it up when you connect the server.${more}`
        )
      : info(`Sign-in of ${what}`, 'The server asks for no sign-in of each person.')
  );
  one(
    'description',
    lost(`Description of ${what}`, `Add it in iHub by hand if people need it.${more}`)
  );
  one('support_contact', lost(`Contact for ${what}`, `iHub has no field for it.${more}`));
  one('owner_contact', lost(`Owner of ${what}`, `iHub has no field for it.${more}`));
  one(
    'toolFilter',
    manual(
      `Allowed tools of ${what}`,
      `An admin had allowed or blocked some tools for everyone. Allow the same ones in iHub.${more}`
    )
  );
  // The whole list of the server, which is more than the assistant may have used.
  const offered = Array.isArray(config.tools)
    ? config.tools.map(plainText)
    : plainText(config.tools).split(/,\s*/);
  const limited = users.filter(
    ({ tools }) =>
      !tools.some(tool => /^sys__/.test(tool)) &&
      offered.some(name => name && !tools.includes(name))
  );
  one(
    'tools',
    limited.length === 0
      ? info(`Tools of ${what}`, `The assistant could use all of them.${more}`)
      : manual(
          `Tools of ${what}`,
          `The server offers all of these. ${limited
            .map(({ name, tools }) => `${name} could use only ${listNames(tools)}.`)
            .join(' ')} Switch on the same ones in iHub.`
        )
  );
  settleMany(
    context,
    assistant,
    record,
    TECHNICAL_MCP_FIELDS.map(key => base + pointer(key)),
    info(`Technical settings of ${what}`, 'iHub has its own.')
  );
  settleMany(
    context,
    assistant,
    record,
    FOUND_MCP_FIELDS.map(key => base + pointer(key)),
    info(
      `What LibreChat noted about ${what}`,
      'iHub asks the server itself when an admin connects it.'
    )
  );
  settleByRules(context, record, MCP_RULES, assistant);
}

const MCP_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'serverName',
    'normalizedServerName',
    'listingId',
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
    if (targets.length === 0) {
      settleMany(
        context,
        assistant,
        main,
        Object.keys(edge).map(key => at + pointer(key)),
        lost('Passes work on to itself', 'An iHub app does not start itself again.')
      );
      return;
    }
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
    for (const key of ['to', 'from', 'edgeType']) {
      claim(context, assistant, main, at + pointer(key), helper(targets[0]), what, {
        reference: true
      });
    }
    const direct = edge.edgeType === 'direct';
    const extras = {
      description: ['when to do it', 'The model read this text to decide when to hand over.'],
      prompt: direct
        ? [
            'text for the next assistant',
            'LibreChat put this text before the work of the next assistant.'
          ]
        : [
            'text about what to hand over',
            'The model read this text to know what to tell the other assistant.'
          ],
      promptKey: ['name of the handed over text', 'A technical name for the handed over text.'],
      excludeResults: [
        'earlier answers',
        edge.excludeResults === true
          ? 'The next assistant did not see the earlier answers.'
          : 'The next assistant saw the earlier answers.'
      ],
      condition: ['condition', 'It decided when the hand-over happened.']
    };
    for (const [key, [label, why]] of Object.entries(extras)) {
      settle(
        context,
        assistant,
        main,
        at + pointer(key),
        lost(
          `${what}: ${label} (${key})`,
          `${why} This tool does not connect the two in iHub.${key === 'prompt' ? ' Keep the text if you want to rebuild it.' : ''}`
        )
      );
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
    if (!isObject(graph)) return;
    const at = `/subagents/graphs/${index}`;
    const members = listOf(graph.agent_ids).map(id => (id === own ? 'itself' : nameOf(id)));
    const what = `Team ${textOf(graph.name) || index + 1}`;
    const why = `An iHub app does not hand work to a team of assistants. Members: ${listNames(members)}. They are imported one by one if they are in the export.`;
    listOf(graph.edges).forEach((edge, i) => {
      settle(
        context,
        assistant,
        main,
        `${at}/edges/${i}/prompt`,
        lost(
          `${what}: prompt of step ${i + 1}`,
          'LibreChat put this text before the next step. Keep it if you want to rebuild the team.'
        )
      );
    });
    settle(context, assistant, main, `${at}/description`, lost(`${what}: description`, why));
    settle(context, assistant, main, at, lost(what, why));
  });
  const switches = {
    enabled: 'It could give parts of its work to helpers.',
    graphsEnabled: 'It could give work to teams of assistants.',
    allowSelf: 'It could start itself again for a part of its work.',
    shareFiles: 'Its helpers got the files of the chat.'
  };
  for (const [key, why] of Object.entries(switches)) {
    settle(
      context,
      assistant,
      main,
      `/subagents/${key}`,
      team[key] === false
        ? info(`Helpers (${key})`, OFF)
        : lost(`Helpers (${key})`, `${why} An iHub app does all of its work itself.`)
    );
  }
}

// ---------------------------------------------------------------------------
// Who may use it

/**
 * After an import nobody has set a group yet, and a new iHub gives every group
 * all apps. A private assistant would be open to everybody.
 */
const OPEN_TO_ALL =
  'After the import, every group that may use all apps can open the app once it is switched on. By default that is everyone who is signed in';

/** LibreChat adds up what somebody may do in one number. */
function levelOf(bits) {
  if (typeof bits !== 'number') return 'the export does not say what they may do';
  const level =
    (bits & 12 && 'may use, change and share it') ||
    (bits & 2 && 'may use and change it') ||
    (bits & 1 && 'may use it') ||
    'may do nothing with it';
  return bits & 16 ? `${level}, and see how it is used` : level;
}
const LEVEL_OF_ROLE = { viewer: 1, commenter: 1, editor: 3, manager: 7, owner: 15 };
const roleLevel = role =>
  levelOf(
    LEVEL_OF_ROLE[
      asText(role ?? '')
        .split('_')
        .at(-1)
    ]
  );

/** Names of people and groups. Of the people only the name is read, never the rest. */
function collectPeople(context) {
  const { files, of } = context;
  const people = new Map();
  const add = (id, name) => {
    if (isText(id) && isText(name) && !people.has(id)) people.set(id, name);
  };
  for (const path of files.paths) {
    if (!/^(?:.*\.)?users\.(json|jsonl|ndjson)$/i.test(baseName(path))) continue;
    const root = parseFile(files, path);
    for (const user of listOf(Array.isArray(root) ? root : root?.users)) {
      add(user?._id, isText(user?.name) ? user.name : user?.username);
    }
  }
  for (const { value } of of.group) add(value._id, value.name);
  for (const { value } of of.permissions) {
    for (const one of listOf(value.principals)) add(one?.id, one?.name);
  }
  for (const { value } of [...of.agent, ...of.skill, ...of.promptGroup]) {
    add(value.author, value.authorName || value.owner_contact?.name);
  }
  context.people = people;
}

/** One right as `{ who, level }`, from the database or from an answer of the server. */
function grantOf(context, { type, id, name, level }) {
  if (type === 'public') return { who: 'everyone on the LibreChat server', level };
  const known = textOf(name) || context.people.get(id) || (type === 'role' && textOf(id));
  const kind =
    { user: 'person', group: 'group', role: 'role' }[textOf(type)] || asText(type ?? 'someone');
  return { who: `${kind} ${known || `with the ID ${asText(id ?? '')}`}`, level };
}

/** Every right in the export: `{ resourceType, resourceId, grants, record }`. */
function grantsOf(context) {
  context.grants ??= [
    ...context.of.acl.map(record => ({
      record,
      type: record.value.resourceType,
      id: record.value.resourceId,
      grants: [
        {
          at: '',
          principal: record.value.principalType,
          principalId: record.value.principalId,
          ...grantOf(context, {
            type: record.value.principalType,
            id: record.value.principalId,
            level: levelOf(record.value.permBits)
          }),
          until: record.value.expiredAt
        }
      ]
    })),
    ...context.of.permissions.map(record => ({
      record,
      type: record.value.resourceType,
      id: record.value.resourceId,
      grants: [
        ...(record.value.public === true
          ? [
              {
                at: '/public',
                principal: 'public',
                ...grantOf(context, {
                  type: 'public',
                  level: roleLevel(record.value.publicAccessRoleId)
                })
              }
            ]
          : []),
        ...listOf(record.value.principals).flatMap((one, index) =>
          isObject(one)
            ? [
                {
                  at: `/principals/${index}`,
                  principal: one.type,
                  principalId: one.id,
                  ...grantOf(context, {
                    ...one,
                    level: `${roleLevel(one.accessRoleId)}${one.viewInsights === true ? ', and see how it is used' : ''}`
                  })
                }
              ]
            : []
        )
      ]
    }))
  ];
  return context.grants;
}

/** The name first: it is what the report shows of the line. */
const PRINCIPAL_FIELDS = [
  'name',
  'id',
  'type',
  'email',
  'source',
  'avatar',
  'description',
  'idOnTheSource',
  'accessRoleId',
  'viewInsights',
  'isAdmin',
  'memberCount'
];

/** Give the values of one right their line. */
function settleGrant(context, assistant, { path, at: base }, { at }, fate) {
  const record = { path, at: base };
  if (at === '/public') {
    settleMany(context, assistant, record, ['/public', '/publicAccessRoleId'], fate);
  } else if (at) {
    for (const key of PRINCIPAL_FIELDS) {
      settle(context, assistant, record, at + pointer(key), fate);
    }
  } else {
    // The line already says all four in words.
    for (const key of ['principalId', 'principalType', 'permBits', 'roleId', 'expiredAt']) {
      settle(context, assistant, record, pointer(key), fate);
    }
  }
}

function readAccess(context, assistant, main, copies) {
  const agent = main.value;
  const all = [main, ...copies];
  const ids = new Set(all.flatMap(({ value }) => [value._id, value.id]).filter(isText));
  const isOwn = ({ id, record }) =>
    ids.has(id) || (!isText(id) && [...ids].some(own => record.path.includes(own)));
  const said = new Map();
  for (const entry of grantsOf(context).filter(isOwn)) {
    const { record, type, grants } = entry;
    if (type !== 'agent' && type !== 'remoteAgent' && type !== undefined) continue;
    record.used = true;
    record.owner = assistant;
    for (const grant of grants) {
      const { who, level, until } = grant;
      const ends = isText(until) ? ` It ends on ${until}.` : '';
      if (type === 'remoteAgent') {
        const byOwner = grant.principal === 'user' && grant.principalId === agent.author;
        settleGrant(
          context,
          assistant,
          record,
          grant,
          byOwner
            ? info('Use by other programs (owner only)', 'LibreChat sets it for every agent.')
            : lost(
                `Use by other programs: ${who}`,
                `Their programs could use this assistant through the LibreChat API (${level}). Set up API access in iHub if a program needs it.${ends}`
              )
        );
        continue;
      }
      const owner = grant.principal === 'user' && grant.principalId === agent.author;
      said.set(who, `${who} (${owner ? 'owner, ' : ''}${level})`);
      settleGrant(
        context,
        assistant,
        record,
        grant,
        manual(
          `Sharing with ${who}`,
          `${owner ? 'The owner: ' : 'In LibreChat: '}${level}.${ends} The app does not take this over. Set it per group in iHub.`
        )
      );
    }
    settleByRules(context, record, ACL_RULES, assistant);
  }
  const has = key => all.some(({ value }) => !isEmpty(value[key]));
  const isPublic = all.some(({ value }) => value.isPublic === true);
  const known = said.size > 0;
  const parts = [
    isPublic && !said.has('everyone on the LibreChat server') && 'everyone on the LibreChat server',
    ...said.values(),
    listOf(agent.projectIds).length > 0 && 'everyone the server shared it with (older setting)',
    agent.isCollaborative === true && 'others could change it'
  ].filter(Boolean);
  const missing =
    'Save the answer of /api/permissions/agent/{_id} to see the names, or look at the sharing window of the agent in LibreChat';
  assistant.access = [
    parts.join('; ') || (agent.isPublic === false ? 'not public' : 'the export does not say'),
    ...(known ? [] : [missing]),
    OPEN_TO_ALL
  ].join('. ');
  if (['isPublic', 'projectIds', 'isCollaborative'].some(has)) {
    for (const key of ['/isPublic', '/projectIds', '/isCollaborative']) {
      claim(context, assistant, main, key, 'access', 'Sharing', { reference: true });
    }
  } else noteSharing(context, assistant);
}

function noteSharing({ ledger }, assistant) {
  ledger.note({
    assistant: assistant.key,
    what: 'Sharing',
    outcome: 'manual',
    why: `Who may use it is set per group in iHub. Before: ${assistant.access}.`
  });
}

/** Rights on prompts, servers, skills and assistants that are not in the export. */
function settleOtherSharing(context) {
  const { of } = context;
  const nameOf = (type, id) => {
    const find = (kind, key) => of[kind].find(({ value }) => value._id === id)?.value[key];
    if (type === 'promptGroup') return ['Prompt', find('promptGroup', 'name')];
    if (type === 'mcpServer') return ['MCP server', find('mcp', 'serverName')];
    if (type === 'skill') return ['Skill', find('skill', 'name')];
    if (type === 'agent' || type === 'remoteAgent') return ['Assistant', null];
    return [`LibreChat ${asText(type ?? 'item')}`, null];
  };
  for (const { record, type, id, grants } of grantsOf(context)) {
    if (record.used) continue;
    const [kind, name] = nameOf(type, id);
    const thing = `${kind} ${name || `with the ID ${asText(id ?? '')}`}`;
    const why = name
      ? 'Set the access in iHub per group once it is there.'
      : 'Nothing in this export has this ID. Set the access in iHub per group if you move it.';
    for (const grant of grants) {
      settleGrant(
        context,
        null,
        record,
        grant,
        lost(`Sharing of ${thing} with ${grant.who}`, `In LibreChat: ${grant.level}. ${why}`)
      );
    }
    settleByRules(context, record, ACL_RULES, null);
  }
  for (const record of of.group) {
    const { value } = record;
    const count = value.memberIds.length;
    const things = grantsOf(context)
      .filter(({ grants }) => grants.some(({ principalId }) => principalId === value._id))
      .map(({ id }) => of.agent.find(entry => entry.value._id === id)?.value.name);
    const opens = listNames([...new Set(things)]);
    const fate = manual(
      `Group ${value.name}`,
      `It had ${count} ${count === 1 ? 'member' : 'members'}. ${
        opens ? `It could use ${opens}. ` : ''
      }Groups are not imported. Create it under Admin → Groups and give it the apps.`
    );
    for (const key of ['name', 'description', 'email', 'memberIds']) {
      settle(context, null, record, pointer(key), fate);
    }
    settleByRules(context, record, GROUP_RULES, null);
  }
  for (const { path, at, value } of of.role) {
    context.ledger.settle(
      path,
      at,
      lost(
        `Rights of the role ${value.name}`,
        'What people with this role could do on the LibreChat server. Set the rights per group under Admin → Groups.'
      )
    );
  }
}

const GROUP_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'avatar',
    'source',
    'idOnTheSource',
    'tenantId',
    'createdAt',
    'updatedAt',
    'searchTokens'
  ].map(key => [key, () => info('Bookkeeping of the group')])
);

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
    'tenantId',
    'revision',
    'public'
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

/** The agent keeps its versions, and the server sends them as a file too: each counts once. */
function settleHistories(context, assistant, main, sources) {
  const entries = [];
  const seen = new Map();
  for (const { record, at } of sources) {
    listOf(context.ledger.valueAt(record.path, record.at + at)).forEach((snapshot, index) => {
      if (!isObject(snapshot) || snapshot === main.value) return;
      const content = canonical(
        Object.fromEntries(
          Object.entries(snapshot).filter(
            ([key, value]) => !NOT_CONTENT.has(key) && !isEmpty(value)
          )
        )
      );
      // A text that came back later is a version of its own in one file, a copy in another.
      const first = seen.get(content);
      if (!first) seen.set(content, record.path + at);
      const copy = first !== undefined && first !== record.path + at;
      entries.push({ record, at: `${at}/${index}`, snapshot, copy });
    });
  }
  const older = entries.filter(({ snapshot, copy }) => !copy && !sameContent(snapshot, main.value));
  const changed = new Set(
    older.flatMap(({ snapshot }) =>
      Object.keys({ ...main.value, ...snapshot }).filter(
        key =>
          (READ_FIELDS.has(key) || Object.hasOwn(AGENT_RULES, key)) &&
          !NOT_CONTENT.has(key) &&
          key in snapshot &&
          canonical(snapshot[key]) !== canonical(main.value[key])
      )
    )
  );
  for (const { record, at, snapshot, copy } of entries) {
    let fate;
    if (sameContent(snapshot, main.value)) {
      fate = info('Version history: the current version', 'The same as the imported one.');
    } else if (copy) {
      fate = info('Version history: second copy', 'The same versions are in another file.');
    } else {
      fate = lost(
        `Version history: ${older.length} older ${older.length === 1 ? 'version' : 'versions'}`,
        `Only the current version is imported.${
          changed.size > 0 ? ` The older ones differ in: ${[...changed].join(', ')}.` : ''
        } Keep the export if you may need an older text.`
      );
    }
    settle(context, assistant, record, at, fate);
  }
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
  ...THINKING_KEYS,
  'mcpServerNames',
  'skills',
  'skills_enabled',
  'skills_scope',
  'web_search'
]);

function settleCopy(context, assistant, main, copy) {
  const { ledger } = context;
  const rules = copy.kind === 'preset' ? PRESET_RULES : AGENT_RULES;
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
      if (same) fate = info('Second copy of the same assistant', `The same is in ${main.path}.`);
      else if (rule && (rule.outcome === 'info' || !(key in main.value))) fate = rule;
      else if (rule || READ_FIELDS.has(key)) {
        fate = lost(
          `Differs in another file (${key})`,
          `Two files describe this assistant differently, and the more complete one was used. Here: ${inWords(at, own)}. Used: ${
            isEmpty(mine) ? 'nothing' : inWords(at, mine)
          }.`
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
  user: () => info('ID of the owner', OWNER_WHY),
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
  codeApprovalMode: () => lost('Approval of commands', CODING_WHY),
  codeEnvironmentMode: () => lost('Code environment', CODING_WHY),
  codeWorkspaces: () => lost('Code environment', CODING_WHY),
  agentOptions: () => lost('Options of the old plugins mode', 'iHub has no plugins mode.'),
  userLabel: () => lost('Name of the person in the chat', 'iHub shows the name of the person.'),
  additional_instructions: () =>
    manual('Additional instructions', 'Add them to the instructions of the app by hand.'),
  context: () =>
    manual(
      'Context',
      'A text the model got with every question. Add it to the instructions by hand.'
    ),
  artifacts: () =>
    manual(
      'Artifacts',
      'Every app has a canvas page people can switch to. Document skills can be added to the app.'
    ),
  assistant_id: () =>
    lost(
      'Assistant kept at OpenAI',
      'The preset opens an assistant of the OpenAI account. LibreChat does not hold its instructions. Copy them from there.'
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
  for (const record of [main, ...copies]) record.owner = assistant;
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
          ? info('Second copy of the instructions', 'The same text as the one that was used.')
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
  const specification = context.specs.get(preset.spec);
  settle(
    context,
    assistant,
    main,
    '/spec',
    lost(
      `Model specification ${inWords('', preset.spec ?? '')}`,
      specification
        ? `An admin had tied this preset to settings in librechat.yaml. See the lines "${specification}".`
        : 'An admin had tied this preset to settings in librechat.yaml. They are not in the export.'
    )
  );
  settleByRules(context, main, PRESET_RULES, assistant);
  assistant.access = `only the person who made it. ${OPEN_TO_ALL}`;
  noteSharing(context, assistant);
  for (const copy of copies) settleCopy(context, assistant, main, copy);
  noteUploads(ledger, assistant);
}

/** A preset that only opens an agent is no assistant of its own. */
function settleShortcut(context, records, preset) {
  const name = context.names.get(preset.agent_id);
  for (const record of records) {
    settleMany(
      context,
      null,
      record,
      [
        '/title',
        '/agent_id',
        '/endpoint',
        '/endpointType',
        '/model',
        '/greeting',
        '/modelLabel',
        '/chatGptLabel',
        '/spec'
      ],
      lost(
        `Preset ${textOf(preset.title)}`.trim(),
        name
          ? `It only opens the agent "${name}", which is imported itself.`
          : 'It only opens an agent that is not in the export. Export that agent.'
      )
    );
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
    'sourcePromptName',
    'sourceProjectId',
    'sourceDestination',
    'contentFilterBlocked',
    'marketplace',
    'productionId',
    'groupId',
    'type',
    'source',
    'numberOfGenerations',
    'tenantId',
    'version',
    'createdAt',
    'updatedAt'
  ].map(key => [key, () => info('Bookkeeping of the prompt')])
);

PROMPT_RULES.isPublic = value =>
  value === true
    ? manual('Prompt shared with everyone', 'Share it in the prompt library of iHub too.')
    : info('Prompt not shared with everyone', 'A new prompt in iHub is private at first too.');
PROMPT_RULES.projectIds = () =>
  manual('Prompt shared with everyone', 'Share it in the prompt library of iHub too.');

function settlePrompts(context) {
  const { ledger, of } = context;
  const used = new Set(
    promptsOf(context)
      .filter(prompt => prompt.used)
      .map(({ id }) => id)
  );
  /** Prompts with a line of their own: the list and the collection hold the same ones. */
  const said = new Map();
  for (const { path, at, text, id, groupId, record } of promptsOf(context)) {
    const group = groupOf(context, groupId);
    const name = group?.name || `with the ID ${id}`;
    if (used.has(id) || said.get(id) === text) {
      ledger.settle(
        path,
        at,
        info(
          `Prompt ${name}, second copy`,
          used.has(id)
            ? 'The app has this text as its instructions.'
            : 'Another file holds the same text.'
        )
      );
      continue;
    }
    said.set(id, text);
    const choices = /{{[^{}:]+:[^{}]*\|/.test(text)
      ? ' Its placeholders with choices ({{name:one|two}}) become variables with choices there.'
      : '';
    const chat = record.value.type === 'chat' ? ' It holds several messages, not one text.' : '';
    ledger.settle(
      path,
      at,
      group?.productionId && group.productionId !== id
        ? lost(`Prompt ${name}, older versions`, 'Only the version in use is of interest for iHub.')
        : manual(
            `Prompt ${name}`,
            `A prompt of the library, not an assistant. iHub has a prompt library too: add it there by hand.${choices}${chat}`
          )
    );
  }
  const groups = new Map();
  for (const record of of.promptGroup) {
    const { value } = record;
    const first = groups.get(value._id);
    groups.set(value._id, first || value);
    const same = key => first !== undefined && first[key] === value[key];
    const keys = ['name', 'oneliner', 'category', 'command'];
    settleMany(
      context,
      null,
      record,
      keys.filter(same).map(key => pointer(key)),
      info(`Prompt ${value.name}, second copy`, 'Another file holds the same prompt.')
    );
    settleMany(
      context,
      null,
      record,
      keys.filter(key => !same(key)).map(key => pointer(key)),
      manual(
        `Prompt ${value.name}: name, short text, category and command`,
        'They belong to the prompt library, and people started the prompt with the command. They are not imported. Add the prompt in the prompt library of iHub by hand if people used it there.'
      )
    );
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
  if (taken === 0) return;
  context.ledger.note({
    what: `${taken} questions with their old answers`,
    outcome: 'info',
    why: 'The first question of each chat with an imported agent, for the comparison. Questions with attached files are left out.'
  });
}

// ---------------------------------------------------------------------------
// What no assistant took

/** Somebody without edit rights gets an agent without its tools and files. */
function nobody(context, does) {
  const partial = context.assistants.filter(one => one.partial).map(({ name }) => name || 'one');
  return partial.length > 0
    ? `No assistant in this export ${does}, as far as it shows: ${listNames(partial)} came without tools and files.`
    : `No assistant in this export ${does}.`;
}

function readLeftovers(context) {
  const { files, ledger, of } = context;
  settlePrompts(context);
  settleSkills(context);
  settleOtherSharing(context);

  const whole = (records, fate) => {
    for (const { path, at, value } of records) ledger.settle(path, at, fate(value));
  };
  for (const record of of.file) {
    if (!record.used) {
      const skill = skillOfFile(context, record.value.file_id);
      if (skill) {
        settle(
          context,
          null,
          record,
          '/filename',
          info(`File ${record.value.filename}`, `It belongs to the skill ${skill}. See its lines.`)
        );
        settle(
          context,
          null,
          record,
          '/text',
          info('Text of a file as LibreChat read it', 'The skill has the file itself.')
        );
        settleByRules(context, record, FILE_RULES, null);
        settleByRules(context, record, FILE_METADATA_RULES, null, { at: '/metadata' });
      } else {
        ledger.settle(
          record.path,
          record.at,
          lost(
            `File ${record.value.filename}`,
            `${nobody(context, 'uses this file')} People attached it to a chat, or it is left over.`
          )
        );
      }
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
      lost(
        `Action ${name}`,
        context.names.has(record.value.agent_id)
          ? `It was made for "${context.names.get(record.value.agent_id)}", which does not use it any more. It was not moved.`
          : `${nobody(context, 'uses this tool')} It was not moved.`
      )
    );
  }
  for (const { path, at, value } of of.mcp.filter(({ used }) => !used)) {
    ledger.settle(path, at, {
      ...lost(
        `MCP server ${mcpName({ value, at })}`,
        `${nobody(context, 'uses this server')} Connect it in iHub by hand if you need it.`
      ),
      secret: true
    });
  }
  whole(of.accessRole, () =>
    info('Roles of LibreChat', 'Names of its access levels. iHub has groups of its own.')
  );
  whole(of.chat, () => ({
    ...lost(
      'Old chats',
      `The export holds ${of.chat.length} chats or messages. iHub does not take over old chats.`
    ),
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
      ledger.settle(path, '', lost(`File ${baseName(path)}`, nobody(context, 'uses this file')));
    }
  }
}
