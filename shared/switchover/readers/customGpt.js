// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { splitFrontMatter } from '../exportFiles.js';
import { pointer } from '../ledger.js';

/**
 * Custom GPTs, from the three places their configuration can come from:
 *
 * 1. **Compliance API** (ChatGPT Enterprise and Edu): `GET /gpts` and
 *    `/gpts/{id}/configs` as JSON, knowledge files beside it, named by file ID
 *    or by name. The most complete one.
 * 2. **Plugin ZIP** of OpenAI's own migration: a skill with its reference
 *    files. OpenAI drops actions and the model on the way.
 * 3. **GPT record** of the ChatGPT web app (`gizmo`), as an owner's exporter
 *    saves it: sign-in details of actions, canvas, icon; files by name only.
 *
 * A chat export (`conversations.json`) adds questions people asked a GPT and
 * the answers they got. It never holds a configuration.
 *
 * @module shared/switchover/readers/customGpt
 */

const PRODUCT = 'custom-gpt';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const TOOL_CAPABILITY = {
  browser: 'webSearch',
  web_search: 'webSearch',
  code_interpreter: 'codeInterpreter',
  python: 'codeInterpreter',
  'dall-e': 'imageGeneration',
  dalle: 'imageGeneration',
  image_gen: 'imageGeneration',
  canvas: 'canvas'
};
const CAPABILITY_NAME = {
  webSearch: 'Web search',
  codeInterpreter: 'Code interpreter',
  imageGeneration: 'Image generation',
  canvas: 'Canvas'
};
const ACTION_TYPES = new Set(['custom_action', 'custom-action', 'action', 'plugins_prototype']);

const isComplianceGpt = value =>
  isObject(value) &&
  (value.object === 'compliance.workspace.gpt' ||
    (typeof value.id === 'string' && 'latest_config' in value));
const isComplianceConfig = value =>
  isObject(value) &&
  (value.object === 'compliance.workspace.gpt.configuration' ||
    String(value.id || '').startsWith('gzm_cnf_'));
const isGizmo = value => isObject(value) && isObject(value.gizmo) && isObject(value.gizmo.display);

/** The items of a list, whether it is `{ data: [...] }` or a bare array, with their pointers. */
function itemsOf(value, at) {
  if (Array.isArray(value)) return value.map((item, i) => [item, at + pointer(i)]);
  if (isObject(value) && Array.isArray(value.data)) {
    return value.data.map((item, i) => [item, at + pointer('data', i)]);
  }
  return [];
}

/** GPT records anywhere in the usual wrappers of a JSON file. */
function findRecords(root) {
  const found = [];
  const visit = (value, at, depth) => {
    if (depth > 5 || value === null || typeof value !== 'object') return;
    if (isComplianceGpt(value)) found.push({ kind: 'compliance', value, at });
    else if (isGizmo(value)) found.push({ kind: 'gizmo', value, at });
    else if (isComplianceConfig(value)) found.push({ kind: 'config', value, at });
    else {
      for (const [key, child] of Object.entries(value)) visit(child, at + pointer(key), depth + 1);
    }
  };
  visit(root, '', 0);
  return found;
}

const isConversations = root =>
  Array.isArray(root) && root.length > 0 && isObject(root[0]) && isObject(root[0].mapping);

const manifestPaths = files =>
  files.paths.filter(path => /(^|\/)(\.codex-plugin\/|\.claude-plugin\/)?plugin\.json$/.test(path));

export const customGpt = {
  id: PRODUCT,
  label: 'Custom GPT',

  detect(files) {
    if (manifestPaths(files).length > 0) return true;
    if (files.paths.some(path => /(^|\/)SKILL\.md$/i.test(path))) return true;
    return files.paths.some(path => {
      if (!/\.json$/i.test(path)) return false;
      const root = files.json(path);
      return root !== undefined && (isConversations(root) || findRecords(root).length > 0);
    });
  },

  read(files, ledger) {
    const context = { files, ledger, assistants: [], used: new Set() };
    const documents = files.paths
      .filter(path => /\.json$/i.test(path))
      .map(path => ({ path, root: files.json(path) }))
      .filter(({ root }) => root !== undefined);

    const chats = documents.filter(({ root }) => isConversations(root));
    const records = documents
      .filter(({ root }) => !isConversations(root))
      .map(({ path, root }) => ({ path, root, records: findRecords(root) }))
      .filter(({ records: list }) => list.length > 0);

    for (const { path, root } of records) {
      ledger.addDocument(path, root);
      context.used.add(path);
    }
    const all = records.flatMap(({ path, records: list }) =>
      list.map(record => ({ ...record, path }))
    );
    for (const record of all) {
      if (record.kind === 'compliance') readCompliance(context, record);
      else if (record.kind === 'gizmo') readGizmo(context, record);
    }
    for (const record of all) if (record.kind === 'config') readLooseConfig(context, record);
    for (const { path, root } of records) claimListFields(ledger, path, root);

    readPlugins(context);
    for (const { path, root } of chats) readChats(context, path, root);

    for (const path of files.paths) {
      if (context.used.has(path)) continue;
      ledger.addFile(path, files.bytes(path));
    }
    return context.assistants;
  }
};

/** Paging fields around the records. */
function claimListFields(ledger, path, root) {
  if (!isObject(root)) return;
  for (const key of ['object', 'first_id', 'last_id', 'has_more', 'cursor']) {
    if (key in root && !isObject(root[key]) && !Array.isArray(root[key])) {
      ledger.settle(path, pointer(key), { what: 'Paging of the list', outcome: 'info' });
    }
  }
  if (root.has_more === true) {
    ledger.note({
      what: 'More GPTs',
      file: path,
      why: 'The list says that more GPTs follow. This file does not hold all of them; export the next pages too.'
    });
  }
}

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
    ...value
  };
  context.assistants.push(assistant);
  return assistant;
}

const fact = (assistant, what) => ({ assistant: assistant.key, what, outcome: 'info' });

function claimTexts(ledger, path, at, assistant, starterKey) {
  const claim = (key, slot, what) =>
    ledger.claim(path, at + pointer(key), { assistant: assistant.key, slot, what });
  claim('name', 'name', 'Name');
  claim('description', 'description', 'Description');
  claim('instructions', 'instructions', 'Instructions');
  assistant.starters.forEach((starter, index) =>
    ledger.claim(path, at + pointer(starterKey, index), {
      assistant: assistant.key,
      slot: `starter:${index}`,
      what: 'Conversation starter'
    })
  );
}

const textsOf = list =>
  (Array.isArray(list) ? list : []).map(text => ({ text: typeof text === 'string' ? text : '' }));

/** The knowledge file an export entry means: by ID in the file name, then by its own name. */
function findFile(context, { id, name }) {
  const base = path => path.slice(path.lastIndexOf('/') + 1);
  const free = context.files.paths.filter(
    path => !context.used.has(path) || context.knowledge?.has(path)
  );
  return (
    (id && free.find(path => base(path).startsWith(id))) ||
    (id && free.find(path => path.split('/').includes(id))) ||
    (name && free.find(path => base(path) === name))
  );
}

function takeFile(context, assistant, entry, path, at) {
  const { files, ledger } = context;
  const index = assistant.files.length;
  const claim = { assistant: assistant.key, slot: `file:${index}`, what: `File ${entry.name}` };
  const found = findFile(context, entry);
  if (found) {
    context.knowledge ??= new Set();
    context.knowledge.add(found);
    context.used.add(found);
    if (!ledger.has(found)) ledger.addFile(found, files.bytes(found));
    ledger.claim(found, '', claim);
  }
  assistant.files.push({
    name: entry.name,
    ...(found && { bytes: files.bytes(found) }),
    ...(!found &&
      entry.expired && {
        why: 'ChatGPT no longer has this file (it expired), so the export cannot hold it. Add your own copy by hand.'
      })
  });
  ledger.claim(path, at + pointer('name'), { ...claim, reference: true });
}

// ---------------------------------------------------------------------------
// 1. Compliance API

function readCompliance(context, { path, value, at }) {
  const { ledger } = context;
  const configs = itemsOf(value.latest_config, `${at}/latest_config`);
  // A single configuration may stand there without a list around it.
  if (configs.length === 0 && isObject(value.latest_config)) {
    configs.push([value.latest_config, `${at}/latest_config`]);
  }
  const [current, ...older] = configs;
  if (!current) {
    ledger.settle(path, at, {
      what: `GPT ${value.id}`,
      outcome: 'lost',
      why: 'The export holds no configuration for this GPT.'
    });
    return;
  }
  const assistant = readConfig(context, path, current, value.id);
  assistant.access = describeSharing(value.sharing);
  ledger.claim(path, `${at}/sharing`, {
    assistant: assistant.key,
    slot: 'access',
    what: 'Sharing'
  });
  for (const [config, configAt] of older) settleOlder(ledger, path, configAt, assistant, config);
  for (const [key, what] of [
    ['object', 'Kind of record'],
    ['id', 'ID in ChatGPT'],
    ['created_at', 'Created'],
    ['builder_name', 'Builder name']
  ]) {
    ledger.settle(path, at + pointer(key), fact(assistant, what));
  }
  for (const key of ['owner_id', 'owner_email']) {
    ledger.settle(path, at + pointer(key), {
      assistant: assistant.key,
      what: 'Owner',
      outcome: 'lost',
      why: 'An iHub app has no owner. The administrators look after it.'
    });
  }
  for (const key of ['object', 'has_more', 'last_id', 'first_id']) {
    if (Array.isArray(value.latest_config?.data)) {
      ledger.settle(path, `${at}/latest_config/${key}`, fact(assistant, 'Paging of the list'));
    }
  }
  noteApiGaps(ledger, assistant);
}

/** What the documented Compliance API does not return, whatever the GPT had. */
function noteApiGaps(ledger, assistant) {
  ledger.note({
    assistant: assistant.key,
    what: 'Recommended model, picture, canvas and connected apps',
    outcome: 'manual',
    why: 'The Compliance API does not return them, so nobody can tell from the export whether this GPT had them. Check in ChatGPT.'
  });
}

function settleOlder(ledger, path, at, assistant, config) {
  ledger.settle(path, at, {
    assistant: assistant.key,
    what: `Older version ${config?.id || ''}`.trim(),
    outcome: 'lost',
    why: 'Only the newest version is imported.'
  });
}

/** A configuration from `/gpts/{id}/configs`: the first of a file is the newest. */
function readLooseConfig(context, { path, value, at }) {
  const same = context.assistants.find(
    assistant => assistant.configId === value.id || (assistant.loose && assistant.loose === path)
  );
  if (same) {
    if (same.configId === value.id) {
      context.ledger.settle(path, at, {
        assistant: same.key,
        what: `Version ${value.id}`,
        outcome: 'info',
        why: 'The same version is already in the list of GPTs.'
      });
    } else settleOlder(context.ledger, path, at, same, value);
    return;
  }
  const assistant = readConfig(context, path, [value, at], value.id);
  assistant.loose = path;
  noteApiGaps(context.ledger, assistant);
}

function readConfig(context, path, [config, at], id) {
  const { ledger } = context;
  const assistant = newAssistant(context, id || config.id || `${path}${at}`, {
    name: config.name,
    description: config.description,
    instructions: config.instructions,
    starters: textsOf(config.conversation_starters),
    configId: config.id
  });
  claimTexts(ledger, path, at, assistant, 'conversation_starters');

  for (const [file, fileAt] of itemsOf(config.files, `${at}/files`)) {
    if (!isObject(file)) continue;
    takeFile(
      context,
      assistant,
      {
        id: file.id,
        name: file.name || file.id || 'file',
        expired: 'download_url' in file && file.download_url === null
      },
      path,
      fileAt
    );
    for (const [key, what] of [
      ['object', 'Kind of record'],
      ['id', 'File ID in ChatGPT'],
      ['created_at', 'File added'],
      ['download_url', 'Download address (valid for one hour)']
    ]) {
      ledger.settle(path, fileAt + pointer(key), fact(assistant, what));
    }
  }

  for (const [tool, toolAt] of itemsOf(config.tools, `${at}/tools`)) {
    if (isObject(tool)) readTool(context, assistant, path, toolAt, tool);
  }

  for (const list of ['files', 'tools']) {
    for (const key of ['object', 'has_more', 'last_id', 'first_id']) {
      ledger.settle(path, `${at}/${list}/${key}`, fact(assistant, 'Paging of the list'));
    }
    if (config[list]?.has_more === true) {
      ledger.note({
        assistant: assistant.key,
        what: `More ${list}`,
        why: 'The list says that more follow. The export does not hold them.'
      });
    }
  }
  for (const [key, what] of [
    ['object', 'Kind of record'],
    ['id', 'Version ID in ChatGPT'],
    ['created_at', 'Version date'],
    ['version_author', 'Author of the version']
  ]) {
    ledger.settle(path, at + pointer(key), fact(assistant, what));
  }
  settleCategories(ledger, path, at + pointer('categories'), assistant);
  return assistant;
}

function settleCategories(ledger, path, at, assistant) {
  ledger.settle(path, at, {
    assistant: assistant.key,
    what: 'Categories',
    outcome: 'lost',
    why: 'The categories of the GPT store have no counterpart. Choose a category for the app in iHub.'
  });
}

function describeSharing(sharing) {
  if (!isObject(sharing)) return '';
  const people = Array.isArray(sharing.recipients) ? sharing.recipients.length : 0;
  return `${sharing.visibility || 'not stated'}${people ? `, shared with ${people} people` : ''}`;
}

/** One tool of either JSON format. */
function readTool(context, assistant, path, at, tool) {
  const { ledger } = context;
  const type = String(tool.type || '');
  const capability = TOOL_CAPABILITY[type];
  if (capability) {
    assistant.capabilities[capability] = true;
    ledger.claim(path, at + pointer('type'), {
      assistant: assistant.key,
      slot: `capability:${capability}`,
      what: CAPABILITY_NAME[capability],
      reference: true
    });
  } else if (ACTION_TYPES.has(type)) {
    readAction(context, assistant, path, at, tool);
  } else {
    ledger.settle(path, at, {
      assistant: assistant.key,
      what: `Tool ${type || '(no type)'}`,
      outcome: 'lost',
      why:
        type === 'memory'
          ? 'What the GPT remembered about people is not in an export, and an app starts without it.'
          : 'This importer does not know this kind of tool.'
    });
  }
  for (const key of ['id', 'created_at', 'object']) {
    ledger.settle(path, at + pointer(key), fact(assistant, 'Bookkeeping of the tool'));
  }
}

function readAction(context, assistant, path, at, tool) {
  const { ledger } = context;
  const index = assistant.actions.length;
  const slot = `action:${index}`;
  const metadata = isObject(tool.metadata) ? tool.metadata : null;
  const base = metadata ? `${at}/metadata` : at;
  const from = metadata || tool;
  const domain = from.domain || from.action_domain || `action ${index + 1}`;
  // The two JSON formats store the description under three names.
  const key = ['action_openapi_raw', 'raw_spec', 'json_schema'].find(
    name => from[name] !== null && from[name] !== undefined && from[name] !== ''
  );
  assistant.actions.push({
    name: domain,
    openapi: key ? from[key] : null,
    auth: metadata ? gizmoAuth(from.auth) : { type: complianceAuth(from.auth_type) }
  });
  const what = `Action ${domain}`;
  const claim = (name, more) =>
    ledger.claim(path, base + pointer(name), { assistant: assistant.key, slot, what, ...more });
  if (key) claim(key);
  for (const spare of ['raw_spec', 'json_schema']) {
    if (spare !== key && from[spare]) {
      ledger.settle(path, base + pointer(spare), {
        assistant: assistant.key,
        what: `${what}, second copy of its description`,
        outcome: 'info'
      });
    }
  }
  for (const name of ['type', ...(metadata ? [] : ['action_domain'])]) {
    ledger.claim(path, at + pointer(name), {
      assistant: assistant.key,
      slot,
      what,
      reference: true
    });
  }
  if (metadata) claim('domain', { reference: true });
  for (const name of metadata ? ['auth'] : ['auth_type']) {
    ledger.claim(path, base + pointer(name), {
      assistant: assistant.key,
      slot: `${slot}:auth`,
      what: `Sign-in of ${domain}`,
      reference: true
    });
  }
  for (const name of ['privacy_policy_url', 'action_privacy_policy_url']) {
    ledger.settle(path, base + pointer(name), {
      assistant: assistant.key,
      what: `Privacy policy of ${domain}`,
      outcome: 'lost',
      why: 'An iHub integration has no field for it. Keep the address in your own records.'
    });
  }
  ledger.settle(path, `${base}/action_id`, fact(assistant, 'Action ID in ChatGPT'));
}

function complianceAuth(type) {
  switch (String(type || '').toLowerCase()) {
    case 'none':
      return 'none';
    case 'oauth':
      return 'oauth-user';
    default:
      // `service_http` is an API key; the API does not say where it is sent.
      return 'unknown';
  }
}

function gizmoAuth(auth) {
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

// ---------------------------------------------------------------------------
// 3. GPT record of the web app

function readGizmo(context, { path, value, at }) {
  const { ledger } = context;
  const { gizmo } = value;
  const display = gizmo.display;
  const known = context.assistants.find(assistant => assistant.key === gizmo.id);
  if (known) {
    enrichFromGizmo(context, known, { path, value, at });
    return;
  }
  const assistant = newAssistant(context, gizmo.id || `${path}${at}`, {
    name: display.name,
    description: display.description,
    instructions: gizmo.instructions,
    greeting: display.welcome_message,
    starters: textsOf(display.prompt_starters),
    model: gizmo.model || gizmo.default_model || undefined
  });
  const inGizmo = `${at}/gizmo`;
  const inDisplay = `${inGizmo}/display`;
  claimTexts(ledger, path, inDisplay, assistant, 'prompt_starters');
  ledger.claim(path, `${inGizmo}/instructions`, {
    assistant: assistant.key,
    slot: 'instructions',
    what: 'Instructions'
  });
  ledger.claim(path, `${inDisplay}/welcome_message`, {
    assistant: assistant.key,
    slot: 'greeting',
    what: 'Welcome message'
  });
  (Array.isArray(value.tools) ? value.tools : []).forEach((tool, index) => {
    if (isObject(tool)) readTool(context, assistant, path, `${at}/tools/${index}`, tool);
  });
  (Array.isArray(value.files) ? value.files : []).forEach((file, index) => {
    if (!isObject(file)) return;
    const fileAt = `${at}/files/${index}`;
    takeFile(
      context,
      assistant,
      { id: file.file_id || file.id, name: file.name || 'file' },
      path,
      fileAt
    );
    ledger.settle(path, fileAt, fact(assistant, 'Bookkeeping of the file'));
  });
  settleGizmo(ledger, path, at, assistant, gizmo);
}

function settleGizmo(ledger, path, at, assistant, gizmo) {
  const inGizmo = `${at}/gizmo`;
  for (const key of ['model', 'default_model']) {
    ledger.claim(path, `${inGizmo}/${key}`, {
      assistant: assistant.key,
      slot: 'model',
      what: 'Recommended model'
    });
  }
  for (const key of ['profile_picture_url', 'profile_pic_id', 'emoji', 'theme']) {
    ledger.settle(path, `${inGizmo}/display/${key}`, {
      assistant: assistant.key,
      what: 'Picture',
      outcome: 'lost',
      why: 'iHub apps use an icon and a colour. Choose them in the app editor.'
    });
  }
  settleCategories(ledger, path, `${inGizmo}/display/categories`, assistant);
  assistant.access ||= gizmo.share_recipient || '';
  for (const key of ['share_recipient', 'sharing', 'sharing_targets']) {
    ledger.claim(path, `${inGizmo}/${key}`, {
      assistant: assistant.key,
      slot: 'access',
      what: 'Sharing'
    });
  }
  ledger.settle(path, `${inGizmo}/author`, {
    assistant: assistant.key,
    what: 'Author',
    outcome: 'lost',
    why: 'An iHub app has no author. The administrators look after it.'
  });
  for (const key of [
    'id',
    'short_url',
    'gizmo_type',
    'organization_id',
    'workspace_id',
    'version',
    'live_version',
    'version_author',
    'created_at',
    'updated_at',
    'version_created_at',
    'version_updated_at',
    'last_interacted_at',
    'num_interactions',
    'vanity_metrics',
    'current_user_permission',
    'context_stuffing_budget',
    'training_disabled',
    'tags',
    'is_unified_connector'
  ]) {
    ledger.settle(path, `${inGizmo}/${key}`, fact(assistant, 'Bookkeeping of ChatGPT'));
  }
  ledger.settle(path, `${at}/product_features`, fact(assistant, 'Limits of ChatGPT uploads'));
}

/** The web record of a GPT the Compliance API gave already: what only it knows. */
function enrichFromGizmo(context, assistant, { path, value, at }) {
  const { ledger } = context;
  const { gizmo } = value;
  if (!assistant.model && (gizmo.model || gizmo.default_model)) {
    assistant.model = gizmo.model || gizmo.default_model;
  }
  (Array.isArray(value.tools) ? value.tools : []).forEach((tool, index) => {
    if (!isObject(tool)) return;
    const toolAt = `${at}/tools/${index}`;
    const domain = tool.metadata?.domain;
    const action = assistant.actions.findIndex(entry => entry.name === domain);
    if (ACTION_TYPES.has(tool.type) && action >= 0) {
      if (assistant.actions[action].auth.type === 'unknown') {
        assistant.actions[action].auth = gizmoAuth(tool.metadata.auth);
      }
      ledger.claim(path, `${toolAt}/metadata/auth`, {
        assistant: assistant.key,
        slot: `action:${action}:auth`,
        what: `Sign-in of ${domain}`,
        reference: true
      });
      ledger.settle(path, toolAt, fact(assistant, `Action ${domain}, second copy`));
    } else {
      readTool(context, assistant, path, toolAt, tool);
    }
  });
  settleGizmo(ledger, path, at, assistant, gizmo);
  // Texts and file names that are the same in both records are one value; others are reported.
  for (const [key, mine] of [
    ['display/name', assistant.name],
    ['display/description', assistant.description],
    ['instructions', assistant.instructions]
  ]) {
    const where = `${at}/gizmo/${key}`;
    const same = ledger.valueAt(path, where) === mine;
    ledger.settle(path, where, {
      assistant: assistant.key,
      what: `Second copy (${key.replace('display/', '')})`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : 'Differs from the Compliance API, which was used.'
    });
  }
  const starters = assistant.starters.map(starter => starter.text);
  (gizmo.display.prompt_starters || []).forEach((text, index) => {
    const same = starters.includes(text);
    ledger.settle(path, `${at}/gizmo/display/prompt_starters/${index}`, {
      assistant: assistant.key,
      what: 'Second copy (conversation starter)',
      outcome: same ? 'info' : 'lost',
      why: same ? '' : 'Not in the Compliance API, which was used.'
    });
  });
  (Array.isArray(value.files) ? value.files : []).forEach((file, index) => {
    const same = assistant.files.some(entry => entry.name === file?.name);
    ledger.settle(path, `${at}/files/${index}`, {
      assistant: assistant.key,
      what: `Second copy (file ${file?.name})`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : 'Not in the Compliance API, which was used.'
    });
  });
}

// ---------------------------------------------------------------------------
// 2. Plugin ZIP

const dirOf = path => path.slice(0, path.lastIndexOf('/') + 1);

function readPlugins(context) {
  const { files, ledger, used } = context;
  const manifests = manifestPaths(files).filter(
    path => !used.has(path) && isObject(files.json(path))
  );
  const roots = new Map();
  for (const path of manifests) {
    const root = dirOf(path).replace(/\.(codex|claude)-plugin\/$/, '');
    // The portable manifest wins over the older one; both are entered.
    const before = roots.get(root);
    roots.set(root, /\.(codex|claude)-plugin\//.test(path) && before ? before : path);
    ledger.addDocument(path, files.json(path));
    used.add(path);
  }
  const skills = files.paths.filter(path => /(^|\/)SKILL\.md$/i.test(path) && !used.has(path));
  const single = [...roots.keys()].every(
    root => skills.filter(path => path.startsWith(root)).length === 1
  );
  for (const skill of skills) {
    const root = [...roots.keys()]
      .filter(candidate => skill.startsWith(candidate))
      .sort((a, b) => b.length - a.length)[0];
    readSkill(context, skill, root === undefined ? null : { root, path: roots.get(root) }, single);
  }
  for (const [root, path] of roots) {
    if (!skills.some(skill => skill.startsWith(root))) {
      ledger.note({
        file: path,
        what: 'Instructions',
        why: 'The plugin holds no skill, so there is nothing to make an assistant from.'
      });
    }
  }
}

function readSkill(context, skillPath, plugin, onlySkill) {
  const { files, ledger, used } = context;
  const { data, body } = splitFrontMatter(files, files.text(skillPath));
  const manifest = plugin ? files.json(plugin.path) : null;
  const extension = manifest?.extensions?.['com.openai'];
  const face = extension?.interface || manifest?.interface || {};
  const faceAt = extension?.interface ? '/extensions/com.openai/interface' : '/interface';
  const displayName = onlySkill && face.displayName;

  const assistant = newAssistant(context, skillPath, {
    name: displayName || data.name || 'Imported GPT',
    description: data.description || manifest?.description,
    instructions: body.trim() ? body : '',
    starters: onlySkill ? textsOf([face.defaultPrompt ?? []].flat()) : []
  });
  ledger.addDocument(skillPath, { ...data, '(text)': body });
  used.add(skillPath);
  ledger.claim(skillPath, pointer('(text)'), {
    assistant: assistant.key,
    slot: 'instructions',
    what: 'Instructions'
  });
  if (displayName) {
    ledger.settle(skillPath, '/name', fact(assistant, 'Technical name of the skill'));
  } else {
    ledger.claim(skillPath, '/name', { assistant: assistant.key, slot: 'name', what: 'Name' });
  }
  ledger.claim(skillPath, '/description', {
    assistant: assistant.key,
    slot: 'description',
    what: 'Description'
  });

  const folder = dirOf(skillPath);
  for (const path of files.paths) {
    if (used.has(path) || !path.startsWith(folder)) continue;
    const inside = path.slice(folder.length);
    if (/^agents\//.test(inside)) continue;
    const index = assistant.files.length;
    ledger.addFile(path, files.bytes(path));
    used.add(path);
    if (/^scripts\//.test(inside)) {
      ledger.settle(path, '', {
        assistant: assistant.key,
        what: `Script ${inside}`,
        outcome: 'lost',
        why: 'iHub runs no scripts for an app.'
      });
      continue;
    }
    assistant.files.push({
      name: inside.slice(inside.lastIndexOf('/') + 1),
      bytes: files.bytes(path)
    });
    ledger.claim(path, '', {
      assistant: assistant.key,
      slot: `file:${index}`,
      what: `File ${inside}`
    });
  }

  if (plugin && onlySkill) settleManifest(context, assistant, plugin.path, manifest, faceAt);
  ledger.note({
    assistant: assistant.key,
    what: 'Actions, recommended model, capabilities and sharing',
    outcome: 'lost',
    why: "OpenAI's migration does not put them into the plugin. If this GPT had them, look them up in ChatGPT before 28 February 2027 and add them by hand."
  });
}

function settleManifest(context, assistant, path, manifest, faceAt) {
  const { ledger } = context;
  ledger.claim(path, `${faceAt}/displayName`, {
    assistant: assistant.key,
    slot: 'name',
    what: 'Name'
  });
  const prompts = ledger.valueAt(path, `${faceAt}/defaultPrompt`);
  if (Array.isArray(prompts)) {
    prompts.forEach((_text, index) =>
      ledger.claim(path, `${faceAt}/defaultPrompt/${index}`, {
        assistant: assistant.key,
        slot: `starter:${index}`,
        what: 'Conversation starter'
      })
    );
  } else {
    ledger.claim(path, `${faceAt}/defaultPrompt`, {
      assistant: assistant.key,
      slot: 'starter:0',
      what: 'Conversation starter'
    });
  }
  if (manifest.description === assistant.description) {
    ledger.settle(path, '/description', fact(assistant, 'Second copy of the description'));
  }
  for (const key of ['$schema', 'name', 'version', 'skills']) {
    ledger.settle(path, `/${key}`, fact(assistant, 'Bookkeeping of the plugin'));
  }
  ledger.settle(path, '/author', {
    assistant: assistant.key,
    what: 'Author',
    outcome: 'lost',
    why: 'An iHub app has no author. The administrators look after it.'
  });
  for (const key of ['composerIcon', 'logo', 'brandColor']) {
    ledger.settle(path, `${faceAt}/${key}`, {
      assistant: assistant.key,
      what: 'Picture',
      outcome: 'lost',
      why: 'iHub apps use an icon and a colour. Choose them in the app editor.'
    });
  }
}

// ---------------------------------------------------------------------------
// Questions people asked, from a chat export

const textOf = message =>
  (message?.content?.parts || [])
    .filter(part => typeof part === 'string')
    .join('\n')
    .trim();

/** The messages from the first to the shown last one; other branches were discarded by the person. */
function shownPath(conversation) {
  const path = [];
  const seen = new Set();
  let id = conversation.current_node;
  while (id && conversation.mapping[id] && !seen.has(id)) {
    seen.add(id);
    path.unshift(conversation.mapping[id].message);
    id = conversation.mapping[id].parent;
  }
  return path.filter(Boolean);
}

function readChats(context, path, conversations) {
  const { ledger, used } = context;
  used.add(path);
  const byGpt = new Map(context.assistants.map(assistant => [assistant.key, assistant]));
  let taken = 0;
  let other = 0;
  const missing = new Map();
  for (const conversation of conversations) {
    const gpt = conversation.gizmo_id || conversation.conversation_template_id;
    if (!gpt || !String(gpt).startsWith('g-') || String(gpt).startsWith('g-p-')) {
      other += 1;
      continue;
    }
    const assistant = byGpt.get(gpt);
    if (!assistant) {
      missing.set(gpt, (missing.get(gpt) || 0) + 1);
      continue;
    }
    const messages = shownPath(conversation).filter(message => textOf(message));
    // Only the first question: a later one needs the chat before it.
    const at = messages.findIndex(message => message.author?.role === 'user');
    const next = messages.findIndex((message, i) => i > at && message.author?.role === 'user');
    const turn = messages.slice(at + 1, next < 0 ? undefined : next);
    const answer = turn.filter(
      message => message.author?.role === 'assistant' && (message.recipient ?? 'all') === 'all'
    );
    if (at < 0 || answer.length === 0) continue;
    assistant.pastAnswers ??= [];
    assistant.pastAnswers.push({
      question: textOf(messages[at]),
      answer: answer.map(textOf).join('\n\n'),
      at: conversation.create_time
    });
    taken += 1;
  }
  ledger.note({
    file: path,
    what: `${taken} questions with their old answers`,
    outcome: 'info',
    why: 'Used for the comparison. iHub does not take over old chats.'
  });
  if (other > 0) {
    ledger.note({
      file: path,
      what: `${other} chats without a GPT`,
      outcome: 'lost',
      why: 'iHub does not take over old chats.'
    });
  }
  for (const [gpt, count] of missing) {
    ledger.note({
      file: path,
      what: `GPT ${gpt} (${count} chats)`,
      outcome: 'lost',
      why: 'People used this GPT, but its configuration is not in the export.'
    });
  }
}
