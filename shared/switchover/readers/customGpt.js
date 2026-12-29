// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { splitFrontMatter } from '../exportFiles.js';
import { canonical, fingerprint, leavesOf, plainText, pointer } from '../ledger.js';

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

const TOOL_CAPABILITY = new Map(
  Object.entries({
    browser: 'webSearch',
    web_search: 'webSearch',
    code_interpreter: 'codeInterpreter',
    python: 'codeInterpreter',
    'dall-e': 'imageGeneration',
    dalle: 'imageGeneration',
    image_gen: 'imageGeneration',
    canvas: 'canvas'
  })
);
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
    plainText(value.id).startsWith('gzm_cnf_'));
const isGizmo = value => isObject(value) && isObject(value.gizmo) && isObject(value.gizmo.display);

/**
 * The objects of a list, whether it is `{ data: [...] }` or a bare array, with
 * their pointers. Anything else in it stays unclaimed, so the report names it.
 */
function itemsOf(value, at) {
  const bare = Array.isArray(value);
  const list = bare ? value : isObject(value) && Array.isArray(value.data) ? value.data : [];
  return list
    .map((item, i) => [item, at + (bare ? pointer(i) : pointer('data', i))])
    .filter(([item]) => isObject(item));
}

/** Newest first. The API says so; dates decide where all entries have one. */
function newestFirst(entries) {
  if (!entries.every(([config]) => typeof config.created_at === 'number')) return entries;
  return [...entries].sort(([a], [b]) => b.created_at - a.created_at);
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
  Array.isArray(root) && root.some(entry => isObject(entry) && isObject(entry.mapping));

const dirOf = path => path.slice(0, path.lastIndexOf('/') + 1);
const isSkill = path => /(^|\/)SKILL\.md$/i.test(path);

/** The deepest of the folders a path lies in. */
const nearest = (folders, path) =>
  folders.filter(folder => path.startsWith(folder)).sort((a, b) => b.length - a.length)[0];

/** The folder of the plugin a manifest describes. */
const rootOf = path => dirOf(path).replace(/\.(codex|claude)-plugin\/$/, '');

/** The manifests of plugins; a `plugin.json` among the files of a skill is a file like any other. */
function manifestPaths(files) {
  const skills = files.paths.filter(isSkill).map(dirOf).filter(Boolean);
  return files.paths.filter(path => {
    if (!/(^|\/)plugin\.json$/.test(path)) return false;
    const skill = nearest(skills, path);
    return skill === undefined || skill === rootOf(path);
  });
}

export const customGpt = {
  id: PRODUCT,
  label: 'Custom GPT',

  detect(files) {
    if (manifestPaths(files).length > 0) return true;
    if (files.paths.some(isSkill)) return true;
    return files.paths.some(path => {
      if (!/\.json$/i.test(path)) return false;
      const root = files.json(path);
      return root !== undefined && (isConversations(root) || findRecords(root).length > 0);
    });
  },

  read(files, ledger) {
    const context = {
      files,
      ledger,
      assistants: [],
      used: new Set(),
      knowledge: new Map(),
      fromApi: new Map(),
      fromWeb: new Map()
    };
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
    // The Compliance API first: the other sources add to what it says.
    for (const record of all) if (record.kind === 'compliance') readCompliance(context, record);
    for (const record of all) if (record.kind === 'gizmo') readGizmo(context, record);
    for (const { path, records: list } of records) {
      const configs = list.filter(({ kind }) => kind === 'config');
      if (configs.length > 0) readLooseConfigs(context, path, configs);
    }
    for (const assistant of context.assistants) {
      if (context.fromApi.has(assistant) && !context.fromWeb.has(assistant)) {
        noteApiGaps(ledger, assistant);
      }
    }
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
    // OpenAI, "Uploading files and audio to ChatGPT": people attach files "directly
    // in a chat with a GPT", whatever its capabilities.
    // https://help.openai.com/en/articles/8555545-file-uploads-faq
    capabilities: { fileUpload: true },
    files: [],
    links: [],
    actions: [],
    mcpServers: [],
    ...value
  };
  context.assistants.push(assistant);
  context.ledger.note({
    assistant: assistant.key,
    what: 'Files people attach in the chat',
    outcome: 'changed',
    to: 'app › upload',
    why: 'In ChatGPT people can attach files to any GPT, so uploads are on in the app. iHub takes documents up to 20 MB and pictures up to 10 MB, and no audio. Pictures need a model that can see.'
  });
  return assistant;
}

const fact = (assistant, what) => ({ assistant: assistant.key, what, outcome: 'info' });

/**
 * Fields that do not change what a GPT does. A field that holds an object is
 * settled only for the parts named here (`['sharing', ['id']]`), so a part
 * nobody has seen before still shows up in the report.
 */
function settleFacts(ledger, path, at, assistant, fields) {
  for (const [key, what, parts] of fields) {
    const where = at + pointer(key);
    const value = ledger.valueAt(path, where);
    if (value !== null && typeof value === 'object') {
      for (const part of parts || []) {
        ledger.settle(path, where + pointer(part), fact(assistant, what));
      }
    } else ledger.settle(path, where, fact(assistant, what));
  }
}

const PAGING = ['object', 'has_more', 'last_id', 'first_id'].map(key => [
  key,
  'Paging of the list'
]);
const PERSON = ['id', 'user_id', 'email', 'name', 'display_name', 'link_to', 'is_verified'];
const PERMISSIONS = [
  'can_read',
  'can_view_config',
  'can_write',
  'can_delete',
  'can_export',
  'can_share'
];

/**
 * A second record of something that is imported already: equal values are
 * nothing new, values that differ are reported. `ignore` names fields that
 * differ from one download to the next.
 */
function settleCopy(ledger, path, at, assistant, what, original, ignore = []) {
  const known = new Map(leavesOf(original));
  for (const [below, value] of leavesOf(ledger.valueAt(path, at))) {
    const same =
      ignore.some(name => below.endsWith(`/${name}`)) ||
      (known.has(below) && canonical(known.get(below)) === canonical(value));
    ledger.settle(path, at + below, {
      assistant: assistant.key,
      what: same ? `${what}, second copy` : `${what}, second copy: ${below.slice(1)}`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : 'Differs from the copy that was imported.'
    });
  }
}

function claimTexts(ledger, path, at, assistant, starterKey) {
  const claim = (key, slot, what) =>
    ledger.claim(path, at + pointer(key), { assistant: assistant.key, slot, what });
  claim('name', 'name', 'Name');
  claim('description', 'description', 'Description');
  assistant.starters.forEach((starter, index) =>
    ledger.claim(path, at + pointer(starterKey, index), {
      assistant: assistant.key,
      slot: `starter:${index}`,
      what: 'Conversation starter'
    })
  );
}

const textsOf = list => (Array.isArray(list) ? list : []).map(text => ({ text: plainText(text) }));

/** Whether a file name begins with an ID: `file-1_a.pdf` has `file-1`, `file-12.pdf` has not. */
const startsWithId = (name, id) =>
  name.startsWith(id) && !/[\p{L}\p{N}]/u.test(name.slice(id.length, id.length + 1));

/**
 * The knowledge file an export entry means: by ID in the path, then by its
 * own name. Files of one name but different content are told apart by the
 * folder of the GPT, or not at all: a wrong file is worse than none.
 *
 * @returns {{path?: string, byName?: boolean, why?: string}}
 */
function findFile(context, { id, name }, owners) {
  const { files, used, knowledge } = context;
  const free = files.paths.filter(path => !used.has(path) || knowledge.has(path));
  if (id) {
    const path =
      free.find(candidate => startsWithId(files.nameOf(candidate), id)) ||
      free.find(candidate => candidate.split('/').slice(0, -1).includes(id));
    if (path) return { path };
  }
  if (!name) return {};
  const named = free.filter(path => files.nameOf(path) === name);
  const own = named.filter(path =>
    path
      .split('/')
      .slice(0, -1)
      .some(folder => owners.some(owner => folder === owner || startsWithId(folder, owner)))
  );
  const candidates = own.length > 0 ? own : named;
  const [first, ...others] = candidates;
  if (!first) return {};
  const print = path => fingerprint(files.bytes(path));
  if (others.some(path => print(path) !== print(first))) {
    return {
      why: `The export holds ${candidates.length} different files called ${name} and does not say which one is meant. Add the right one by hand.`
    };
  }
  return { path: first, byName: own.length === 0 };
}

/** The files of a knowledge archive: opening the upload unpacked it. */
function unpackedArchive(context, { id, name }) {
  return context.files.paths.filter(
    path =>
      !context.used.has(path) &&
      path
        .split('/')
        .slice(0, -1)
        .some(
          folder => /\.zip$/i.test(folder) && (folder === name || (id && startsWithId(folder, id)))
        )
  );
}

const SAME_NAME =
  'Found by its name only, and another GPT names a file with the same name. Check that it is the right one.';

function takeFile(context, assistant, entry, path, at) {
  const { files, ledger, knowledge } = context;
  const index = assistant.files.length;
  const id = plainText(entry.id);
  const name = plainText(entry.name) || id || 'file';
  const claim = { assistant: assistant.key, slot: `file:${index}`, what: `File ${name}` };
  const found = findFile(
    context,
    { id, name },
    [assistant.key, assistant.configId].filter(Boolean)
  );
  const file = { name };
  assistant.files.push(file);
  if (found.path) {
    file.bytes = files.bytes(found.path);
    context.used.add(found.path);
    if (!ledger.has(found.path)) ledger.addFile(found.path, file.bytes);
    ledger.claim(found.path, '', claim);
    const before = knowledge.get(found.path) || [];
    knowledge.set(found.path, [...before, { file, id, byName: found.byName }]);
    // One file for two different entries: at most one of them can be right.
    if (found.byName && before.some(other => other.byName && other.id !== id)) {
      for (const user of knowledge.get(found.path)) if (user.byName) user.file.why = SAME_NAME;
    }
  } else {
    const inside = unpackedArchive(context, { id, name });
    for (const part of inside) {
      context.used.add(part);
      ledger.addFile(part, files.bytes(part));
      ledger.settle(part, '', {
        assistant: assistant.key,
        what: `File in the archive ${name}`,
        outcome: 'lost',
        why: 'iHub reads no archives as knowledge. Add this file to the project by hand.'
      });
    }
    if (inside.length > 0) {
      file.why = 'An archive. iHub reads no archives as knowledge; add the files in it by hand.';
    } else if (found.why) file.why = found.why;
    else if (entry.expired) {
      file.why =
        'ChatGPT no longer has this file (it expired), so the export cannot hold it. Add your own copy by hand.';
    }
  }
  const named =
    ledger.claim(path, `${at}/name`, { ...claim, reference: true }) ||
    ledger.claim(path, at + pointer(entry.idKey), { ...claim, reference: true });
  if (!named && !file.bytes) {
    ledger.note({
      assistant: assistant.key,
      what: 'A file without a name',
      file: path,
      why: 'The export lists a file but says neither its name nor its ID.'
    });
  }
}

// ---------------------------------------------------------------------------
// 1. Compliance API

function readCompliance(context, { path, value, at }) {
  const { ledger } = context;
  const id = plainText(value.id);
  const twin = id && context.assistants.find(({ key }) => key === id);
  if (twin) {
    settleCopy(ledger, path, at, twin, 'GPT', context.fromApi.get(twin), ['download_url']);
    return;
  }
  const configs = newestFirst(itemsOf(value.latest_config, `${at}/latest_config`));
  // A single configuration may stand there without a list around it.
  if (isObject(value.latest_config) && !('data' in value.latest_config)) {
    configs.push([value.latest_config, `${at}/latest_config`]);
  }
  const [current, ...older] = configs;
  if (!current) {
    ledger.settle(path, at, {
      what: `GPT ${id}`,
      outcome: 'lost',
      why: 'The export holds no configuration for this GPT.'
    });
    return;
  }
  const assistant = readConfig(context, path, current, id);
  context.fromApi.set(assistant, value);
  assistant.access = describeSharing(value.sharing);
  for (const key of ['visibility', 'recipients', 'permissions', 'object']) {
    ledger.claim(path, `${at}/sharing/${key}`, {
      assistant: assistant.key,
      slot: 'access',
      what: 'Sharing'
    });
  }
  for (const [config, configAt] of older) settleOlder(ledger, path, configAt, assistant, config);
  settleFacts(ledger, path, at, assistant, [
    ['object', 'Kind of record'],
    ['id', 'ID in ChatGPT'],
    ['created_at', 'Created'],
    ['builder_name', 'Builder name']
  ]);
  for (const key of ['owner_id', 'owner_email']) {
    ledger.settle(path, at + pointer(key), {
      assistant: assistant.key,
      what: 'Owner',
      outcome: 'lost',
      why: 'An iHub app has no owner. The administrators look after it.'
    });
  }
  if (Array.isArray(value.latest_config?.data)) {
    settleFacts(ledger, path, `${at}/latest_config`, assistant, PAGING);
  }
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
  const name = plainText(config.name);
  ledger.settle(path, at, {
    assistant: assistant.key,
    what: `Older version ${plainText(config.id)}`.trim(),
    outcome: 'lost',
    why:
      name && name !== assistant.name
        ? `Only the newest version is imported. This one is called "${name}": if it is another GPT, upload its file separately.`
        : 'Only the newest version is imported.'
  });
}

/** One answer of `/gpts/{id}/configs`: all versions of one GPT. */
function readLooseConfigs(context, path, records) {
  const { ledger, assistants } = context;
  const entries = newestFirst(records.map(({ value, at }) => [value, at]));
  const known = assistants.find(
    ({ configId }) => configId && entries.some(([value]) => plainText(value.id) === configId)
  );
  let assistant = known;
  if (!assistant) {
    const [first] = entries.splice(0, 1);
    assistant = readConfig(context, path, first, plainText(first[0].id));
    context.fromApi.set(assistant, first[0]);
  }
  for (const [value, at] of entries) {
    if (known && plainText(value.id) === known.configId) {
      settleCopy(ledger, path, at, known, 'Newest version', known.config, ['download_url']);
    } else settleOlder(ledger, path, at, assistant, value);
  }
}

function readConfig(context, path, [config, at], id) {
  const { ledger } = context;
  const assistant = newAssistant(context, id || plainText(config.id) || `${path}${at}`, {
    name: plainText(config.name),
    description: plainText(config.description),
    instructions: plainText(config.instructions),
    starters: textsOf(config.conversation_starters),
    configId: plainText(config.id),
    config
  });
  claimTexts(ledger, path, at, assistant, 'conversation_starters');
  ledger.claim(path, `${at}/instructions`, {
    assistant: assistant.key,
    slot: 'instructions',
    what: 'Instructions'
  });

  for (const [file, fileAt] of itemsOf(config.files, `${at}/files`)) {
    takeFile(
      context,
      assistant,
      { id: file.id, name: file.name, idKey: 'id', expired: file.download_url === null },
      path,
      fileAt
    );
    settleFacts(ledger, path, fileAt, assistant, [
      ['object', 'Kind of record'],
      ['id', 'File ID in ChatGPT'],
      ['created_at', 'File added'],
      ['download_url', 'Download address (valid for one hour)']
    ]);
  }

  for (const [tool, toolAt] of itemsOf(config.tools, `${at}/tools`)) {
    readTool(context, assistant, path, toolAt, tool);
  }

  for (const list of ['files', 'tools']) {
    settleFacts(ledger, path, `${at}/${list}`, assistant, PAGING);
    if (config[list]?.has_more === true) {
      ledger.note({
        assistant: assistant.key,
        what: `More ${list}`,
        why: 'The list says that more follow. The export does not hold them.'
      });
    }
  }
  settleFacts(ledger, path, at, assistant, [
    ['object', 'Kind of record'],
    ['id', 'Version ID in ChatGPT'],
    ['created_at', 'Version date'],
    ['version_author', 'Author of the version', PERSON]
  ]);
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
  return `${plainText(sharing.visibility) || 'not stated'}${people ? `, shared with ${people} people` : ''}`;
}

/** One tool of either JSON format. */
function readTool(context, assistant, path, at, tool) {
  const { ledger } = context;
  const type = plainText(tool.type);
  const capability = TOOL_CAPABILITY.get(type);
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
  settleFacts(
    ledger,
    path,
    at,
    assistant,
    ['id', 'created_at', 'object'].map(key => [key, 'Bookkeeping of the tool'])
  );
}

function readAction(context, assistant, path, at, tool) {
  const { ledger } = context;
  const index = assistant.actions.length;
  const slot = `action:${index}`;
  const metadata = isObject(tool.metadata) ? tool.metadata : null;
  const base = metadata ? `${at}/metadata` : at;
  const from = metadata || tool;
  const domain = plainText(from.domain) || plainText(from.action_domain) || `action ${index + 1}`;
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
      const same = key && sameDescription(context, from[key], from[spare]);
      ledger.settle(path, base + pointer(spare), {
        assistant: assistant.key,
        what: `${what}, second copy of its description`,
        outcome: same ? 'info' : 'lost',
        why: same ? '' : 'Differs from the copy that was imported.'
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
  claimAuth(ledger, path, base, assistant, slot, domain);
  for (const name of ['privacy_policy_url', 'action_privacy_policy_url']) {
    ledger.settle(path, base + pointer(name), {
      assistant: assistant.key,
      what: `Privacy policy of ${domain}`,
      outcome: 'lost',
      why: 'An iHub integration has no field for it. Keep the address in your own records.'
    });
  }
  settleFacts(ledger, path, base, assistant, [['action_id', 'Action ID in ChatGPT']]);
}

/** Whether two descriptions of an API say the same, whatever their notation. */
function sameDescription(context, a, b) {
  const read = value => (typeof value === 'string' ? context.files.parseYaml(value) : value);
  try {
    return canonical(read(a)) === canonical(read(b));
  } catch {
    return a === b;
  }
}

/** Each known part of a sign-in; a part nobody knows stays unclaimed. */
function claimAuth(ledger, path, at, assistant, slot, domain) {
  for (const where of [
    'auth_type',
    'auth/type',
    'auth/authorization_type',
    'auth/custom_auth_header',
    'auth/client_url',
    'auth/authorization_url',
    'auth/scope',
    'auth/authorization_content_type',
    'auth/pkce_required',
    'auth/token_exchange_method'
  ]) {
    if (ledger.valueAt(path, `${at}/${where}`) === '') continue;
    ledger.claim(path, `${at}/${where}`, {
      assistant: assistant.key,
      slot: `${slot}:auth`,
      what: `Sign-in of ${domain}`,
      reference: true
    });
  }
}

function complianceAuth(type) {
  switch (plainText(type).toLowerCase()) {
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
    return {
      type: 'oauth-user',
      detail: plainText(auth.authorization_url) || plainText(auth.client_url)
    };
  }
  if (auth.type === 'service_http') {
    if (auth.authorization_type === 'custom') {
      return { type: 'header', header: plainText(auth.custom_auth_header) };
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
  const id = plainText(gizmo.id);
  const known = id && context.assistants.find(assistant => assistant.key === id);
  if (known) {
    enrichFromGizmo(context, known, { path, value, at });
    return;
  }
  const assistant = newAssistant(context, id || `${path}${at}`, {
    name: plainText(display.name),
    description: plainText(display.description),
    instructions: plainText(gizmo.instructions),
    greeting: plainText(display.welcome_message),
    starters: textsOf(display.prompt_starters),
    model: plainText(gizmo.model) || plainText(gizmo.default_model) || undefined
  });
  context.fromWeb.set(assistant, value);
  const inGizmo = `${at}/gizmo`;
  const inDisplay = `${inGizmo}/display`;
  claimTexts(ledger, path, inDisplay, assistant, 'prompt_starters');
  ledger.claim(path, `${inGizmo}/instructions`, {
    assistant: assistant.key,
    slot: 'instructions',
    what: 'Instructions'
  });
  claimGreeting(ledger, path, inDisplay, assistant);
  for (const [tool, toolAt] of itemsOf(value.tools, `${at}/tools`)) {
    readTool(context, assistant, path, toolAt, tool);
  }
  for (const [file, fileAt] of itemsOf(value.files, `${at}/files`)) {
    readGizmoFile(context, assistant, path, fileAt, file);
  }
  settleGizmo(ledger, path, at, assistant, gizmo);
}

function claimGreeting(ledger, path, inDisplay, assistant) {
  ledger.claim(path, `${inDisplay}/welcome_message`, {
    assistant: assistant.key,
    slot: 'greeting',
    what: 'Welcome message'
  });
}

function readGizmoFile(context, assistant, path, at, file) {
  const idKey = file.file_id ? 'file_id' : 'id';
  takeFile(context, assistant, { id: file[idKey], name: file.name, idKey }, path, at);
  settleFacts(
    context.ledger,
    path,
    at,
    assistant,
    ['id', 'file_id', 'type', 'size', 'location', 'file_size_tokens', 'last_modified'].map(key => [
      key,
      'Bookkeeping of the file'
    ])
  );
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
  assistant.access ||= plainText(gizmo.share_recipient);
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
  const parts = {
    version_author: PERSON,
    current_user_permission: PERMISSIONS,
    vanity_metrics: [
      'num_conversations',
      'num_conversations_str',
      'num_pins',
      'num_users_interacted_with',
      'created_ago_str',
      'review_stats'
    ],
    tags: Array.isArray(gizmo.tags)
      ? [...gizmo.tags.keys()].filter(index => typeof gizmo.tags[index] === 'string')
      : []
  };
  const bookkeeping = [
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
  ];
  settleFacts(
    ledger,
    path,
    inGizmo,
    assistant,
    bookkeeping.map(key => [key, 'Bookkeeping of ChatGPT', parts[key]])
  );
  settleFacts(ledger, path, `${at}/product_features`, assistant, [
    [
      'attachments',
      'Limits of ChatGPT uploads',
      ['type', 'accepted_mime_types', 'image_mime_types', 'can_accept_all_mime_types']
    ]
  ]);
}

/** The web record of a GPT that is imported already: what only it knows. */
function enrichFromGizmo(context, assistant, { path, value, at }) {
  const { ledger, fromWeb } = context;
  if (fromWeb.has(assistant)) {
    settleCopy(ledger, path, at, assistant, 'GPT', fromWeb.get(assistant), ['profile_picture_url']);
    return;
  }
  fromWeb.set(assistant, value);
  const { gizmo } = value;
  const inGizmo = `${at}/gizmo`;
  assistant.model ||= plainText(gizmo.model) || plainText(gizmo.default_model) || undefined;
  if (!assistant.greeting) {
    assistant.greeting = plainText(gizmo.display.welcome_message);
    claimGreeting(ledger, path, `${inGizmo}/display`, assistant);
  }
  const matched = new Set();
  for (const [tool, toolAt] of itemsOf(value.tools, `${at}/tools`)) {
    const metadata = isObject(tool.metadata) ? tool.metadata : {};
    const domain = plainText(metadata.domain);
    const index = assistant.actions.findIndex(
      (action, i) => domain !== '' && action.name === domain && !matched.has(i)
    );
    if (!ACTION_TYPES.has(plainText(tool.type)) || index < 0) {
      readTool(context, assistant, path, toolAt, tool);
      if (ACTION_TYPES.has(plainText(tool.type))) matched.add(assistant.actions.length - 1);
      continue;
    }
    matched.add(index);
    const action = assistant.actions[index];
    if (action.auth.type === 'unknown') action.auth = gizmoAuth(metadata.auth);
    claimAuth(ledger, path, `${toolAt}/metadata`, assistant, `action:${index}`, domain);
    for (const key of ['raw_spec', 'json_schema']) {
      if (!metadata[key]) continue;
      const same = sameDescription(context, action.openapi, metadata[key]);
      ledger.settle(path, `${toolAt}/metadata/${key}`, {
        assistant: assistant.key,
        what: `Action ${domain}, second copy of its description`,
        outcome: same ? 'info' : 'lost',
        why: same ? '' : 'Differs from the copy that was imported.'
      });
    }
    settleFacts(ledger, path, toolAt, assistant, [
      ['id', 'Bookkeeping of the tool'],
      ['type', `Action ${domain}, second copy`]
    ]);
    settleFacts(ledger, path, `${toolAt}/metadata`, assistant, [
      ['domain', `Action ${domain}, second copy`],
      ['action_id', 'Action ID in ChatGPT']
    ]);
    ledger.settle(path, `${toolAt}/metadata/privacy_policy_url`, {
      assistant: assistant.key,
      what: `Privacy policy of ${domain}`,
      outcome: 'lost',
      why: 'An iHub integration has no field for it. Keep the address in your own records.'
    });
  }
  settleGizmo(ledger, path, at, assistant, gizmo);
  // Texts and files that are the same in both records are one value; others are reported.
  const settleSecond = (where, what, same) =>
    ledger.settle(path, where, {
      assistant: assistant.key,
      what: `Second copy (${what})`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : 'Differs from the Compliance API, which was used.'
    });
  for (const [key, mine] of [
    ['display/name', assistant.name],
    ['display/description', assistant.description],
    ['instructions', assistant.instructions]
  ]) {
    const where = `${inGizmo}/${key}`;
    const theirs = ledger.valueAt(path, where);
    // The web app leaves the instructions empty for people who are not the owner.
    settleSecond(where, key.replace('display/', ''), theirs === mine || theirs === null);
  }
  const starters = assistant.starters.map(starter => starter.text);
  textsOf(gizmo.display.prompt_starters).forEach(({ text }, index) =>
    settleSecond(
      `${inGizmo}/display/prompt_starters/${index}`,
      'conversation starter',
      starters.includes(text)
    )
  );
  for (const [file, fileAt] of itemsOf(value.files, `${at}/files`)) {
    if (assistant.files.some(({ name }) => name === file.name)) {
      settleFacts(
        ledger,
        path,
        fileAt,
        assistant,
        [
          'id',
          'file_id',
          'name',
          'type',
          'size',
          'location',
          'file_size_tokens',
          'last_modified'
        ].map(key => [key, `Second copy (file ${file.name})`])
      );
    } else readGizmoFile(context, assistant, path, fileAt, file);
  }
}

// ---------------------------------------------------------------------------
// 2. Plugin ZIP

/** The part of a manifest that people see, and where it stands. */
function faceOf(manifest) {
  const extension = manifest?.extensions?.['com.openai'];
  if (isObject(extension?.interface)) {
    return { face: extension.interface, faceAt: '/extensions/com.openai/interface' };
  }
  if (isObject(manifest?.interface)) return { face: manifest.interface, faceAt: '/interface' };
  return { face: {}, faceAt: '/interface' };
}

function readPlugins(context) {
  const { files, ledger, used } = context;
  const plugins = new Map();
  for (const path of manifestPaths(files)) {
    if (used.has(path) || !isObject(files.json(path))) continue;
    const root = rootOf(path);
    plugins.set(root, [...(plugins.get(root) || []), path]);
    ledger.addDocument(path, files.json(path));
    used.add(path);
  }
  // The portable manifest wins over the older ones, unless only an older one
  // says what people see.
  const isOlder = path => /\.(codex|claude)-plugin\//.test(path);
  const hasFace = path => Object.keys(faceOf(files.json(path)).face).length > 0;
  for (const paths of plugins.values()) {
    paths.sort((a, b) => hasFace(b) - hasFace(a) || isOlder(a) - isOlder(b));
  }

  const skills = files.paths.filter(path => isSkill(path) && !used.has(path));
  const folders = skills.map(dirOf);
  const roots = [...plugins.keys()];
  const skillsOf = root => skills.filter(skill => nearest(roots, skill) === root);
  const made = new Map(roots.map(root => [root, []]));
  for (const skill of skills) {
    const root = nearest(roots, skill);
    const plugin = root === undefined ? null : { paths: plugins.get(root) };
    const onlySkill = plugin !== null && skillsOf(root).length === 1;
    const assistant = readSkill(context, skill, plugin, onlySkill, folders);
    made.get(root)?.push(assistant);
  }
  for (const [root, assistants] of made)
    readPluginParts(context, root, plugins.get(root), assistants);
  for (const [root, [path]] of plugins) {
    const count = skillsOf(root).length;
    if (count > 1) settleSharedManifest(ledger, path, files.json(path), count);
    if (count === 0) {
      ledger.note({
        file: path,
        what: 'Instructions',
        why: 'The plugin holds no skill, so there is nothing to make an assistant from.'
      });
    }
  }
}

function readSkill(context, skillPath, plugin, onlySkill, folders) {
  const { files, ledger, used } = context;
  const { data, body } = splitFrontMatter(files, files.text(skillPath));
  const manifest = onlySkill ? files.json(plugin.paths[0]) : null;
  const { face, faceAt } = faceOf(manifest);
  const look = lookOf(context, dirOf(skillPath));
  const displayName = plainText(face.displayName) || plainText(look.face.display_name);
  const ownDescription = plainText(data.description);
  const prompts = textsOf([face.defaultPrompt ?? []].flat());
  const ownPrompt = plainText(look.face.default_prompt);

  const assistant = newAssistant(context, skillPath, {
    name: displayName || plainText(data.name) || 'Imported GPT',
    description:
      ownDescription || plainText(manifest?.description) || plainText(look.face.short_description),
    instructions: body.trim() ? body : '',
    starters:
      ownPrompt.trim() && !prompts.some(({ text }) => text === ownPrompt)
        ? [...prompts, { text: ownPrompt }]
        : prompts
  });
  // The text gets a key no field of the front matter has.
  let textKey = '(text)';
  while (Object.hasOwn(data, textKey)) textKey = `(${textKey})`;
  ledger.addDocument(skillPath, { ...data, [textKey]: body });
  used.add(skillPath);
  ledger.claim(skillPath, pointer(textKey), {
    assistant: assistant.key,
    slot: 'instructions',
    what: 'Instructions'
  });
  if (displayName) {
    settleFacts(ledger, skillPath, '', assistant, [['name', 'Technical name of the skill']]);
  } else {
    ledger.claim(skillPath, '/name', { assistant: assistant.key, slot: 'name', what: 'Name' });
  }
  const description = { assistant: assistant.key, slot: 'description', what: 'Description' };
  ledger.claim(skillPath, '/description', description);

  const folder = dirOf(skillPath);
  for (const path of files.paths) {
    // A skill inside the folder of another one keeps its own files.
    if (used.has(path) || isSkill(path) || nearest(folders, path) !== folder) continue;
    const inside = path.slice(folder.length);
    if (/^(agents|\.codex-plugin|\.claude-plugin)\//.test(inside)) continue;
    // A plugin's own folder can hold a skill and the parts of the plugin.
    if (
      plugin &&
      plugin.paths.some(other => dirOf(other).startsWith(folder)) &&
      isPluginPart(inside)
    )
      continue;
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
    assistant.files.push({ name: files.nameOf(path), bytes: files.bytes(path) });
    ledger.claim(path, '', {
      assistant: assistant.key,
      slot: `file:${index}`,
      what: `File ${inside}`
    });
  }

  if (look.path) claimLook(context, assistant, look, { prompts, displayName });
  if (onlySkill) {
    if (!ownDescription) ledger.claim(plugin.paths[0], '/description', description);
    settleManifest(context, assistant, plugin.paths[0], manifest, faceAt);
    for (const other of plugin.paths.slice(1)) {
      settleSecondManifest(ledger, assistant, other, files.json(other), manifest);
    }
  }
  ledger.note({
    assistant: assistant.key,
    what: 'Actions, recommended model, capabilities and sharing',
    outcome: 'lost',
    why: "OpenAI's migration does not put them into the plugin. If this GPT had them, look them up in ChatGPT before 28 February 2027 and add them by hand."
  });
  return assistant;
}

const isPluginPart = path => /^(\.?mcp\.json|\.app\.json|hooks\/|assets\/)/.test(path);

const PLUGIN_FACTS = ['$schema', 'name', 'version', 'skills'].map(key => [
  key,
  'Bookkeeping of the plugin'
]);

function settleAuthorAndPictures(ledger, path, faceAt, assistant) {
  ledger.settle(path, '/author', {
    assistant: assistant?.key,
    what: 'Author',
    outcome: 'lost',
    why: 'An iHub app has no author. The administrators look after it.'
  });
  for (const key of ['composerIcon', 'logo', 'brandColor']) {
    ledger.settle(path, `${faceAt}/${key}`, pictureFate(assistant));
  }
}

/** `agents/openai.yaml` of a skill: how it looks and which tools it needs. */
function lookOf({ files, used }, folder) {
  const path = ['agents/openai.yaml', 'agents/openai.yml']
    .map(name => folder + name)
    .find(candidate => files.has(candidate) && !used.has(candidate));
  const root = path && files.yaml(path);
  if (!isObject(root)) return { face: {} };
  return { path, root, face: isObject(root.interface) ? root.interface : {} };
}

function claimLook(context, assistant, { path, root, face }, { prompts, displayName }) {
  const { ledger, used } = context;
  ledger.addDocument(path, root);
  used.add(path);
  const second = (key, what, same) =>
    ledger.settle(path, `/interface/${key}`, {
      assistant: assistant.key,
      what: `${what} of the skill`,
      outcome: same ? 'info' : 'lost',
      why: same ? 'The same text is already there.' : 'The app has another one, from the plugin.'
    });
  if (plainText(face.display_name) === displayName) {
    ledger.claim(path, '/interface/display_name', {
      assistant: assistant.key,
      slot: 'name',
      what: 'Name'
    });
  } else second('display_name', 'Name', false);
  if (plainText(face.short_description) === assistant.description) {
    ledger.claim(path, '/interface/short_description', {
      assistant: assistant.key,
      slot: 'description',
      what: 'Description'
    });
  } else second('short_description', 'Short description', false);
  const prompt = plainText(face.default_prompt);
  if (prompt !== '') {
    ledger.claim(path, '/interface/default_prompt', {
      assistant: assistant.key,
      slot: `starter:${prompts.length < assistant.starters.length ? prompts.length : prompts.findIndex(({ text }) => text === prompt)}`,
      what: 'Conversation starter'
    });
  }
  for (const key of ['icon_small', 'icon_large', 'brand_color']) {
    ledger.settle(path, `/interface/${key}`, pictureFate(assistant));
  }
  const byItself = ledger.valueAt(path, '/policy/allow_implicit_invocation');
  ledger.settle(path, '/policy/allow_implicit_invocation', {
    assistant: assistant.key,
    what: 'When ChatGPT uses the skill by itself',
    outcome: 'info',
    why: `${byItself === false ? 'Only when a person chose it' : 'Whenever it fitted'}. People open an app themselves.`
  });
  const tools = ledger.valueAt(path, '/dependencies/tools');
  (Array.isArray(tools) ? tools : []).forEach((tool, index) => {
    if (!isObject(tool) || tool.type !== 'mcp') return;
    const at = `/dependencies/tools/${index}`;
    const name = plainText(tool.value) || `tools ${index + 1}`;
    readMcpServer(context, [assistant], path, at, name, { ...tool, type: tool.transport });
    settleFacts(ledger, path, at, assistant, [
      ['type', 'Kind of connection'],
      ['value', 'Name of the MCP server'],
      ['description', 'Description of the MCP server'],
      ['transport', 'Kind of connection']
    ]);
  });
}

/** Fields of an MCP server that hold keys, or say where to get one. */
const MCP_SECRETS = [
  'headers',
  'http_headers',
  'env_http_headers',
  'http_headers_helper',
  'bearer_token_env_var',
  'oauth',
  'env',
  'env_vars'
];

function mcpAuth(config, stated) {
  if (stated === 'none') return { type: 'none' };
  if (stated === 'oauth' || stated === 'mixed' || config.oauth) return { type: 'oauth-user' };
  if (config.bearer_token_env_var) return { type: 'bearer' };
  const headers = [config.headers, config.http_headers, config.env_http_headers].filter(isObject);
  const header = headers.flatMap(Object.keys)[0];
  return header ? { type: 'header', header } : { type: 'unknown' };
}

/** The address of a server without what may be a key in it. */
function cleanAddress(text) {
  try {
    const url = new URL(text);
    if (!/^https?:$/.test(url.protocol)) return null;
    if (!url.search && !url.username && !url.password && !url.hash) return { url: text };
    return { url: `${url.origin}${url.pathname}`, hidden: true };
  } catch {
    return null;
  }
}

/** One MCP server, for every app that comes out of its plugin. */
function readMcpServer(context, assistants, path, at, name, config) {
  const { ledger } = context;
  const [first, ...others] = assistants;
  const what = `MCP server ${name}`;
  const address = cleanAddress(plainText(config.url));
  if (address) {
    const known = first.mcpServers.findIndex(({ url }) => url === address.url);
    const index = known < 0 ? first.mcpServers.length : known;
    const auth = mcpAuth(config, config.extensions?.['com.openai']?.auth?.type);
    if (known < 0) {
      const transport = config.type === 'sse' ? 'sse' : 'streamableHttp';
      for (const assistant of assistants) {
        assistant.mcpServers.push({ name, url: address.url, transport, auth });
      }
    }
    ledger.claim(path, `${at}/url`, {
      assistant: first.key,
      slot: `mcp:${index}`,
      what,
      reference: true,
      secret: Boolean(address.hidden)
    });
    for (const assistant of others) {
      ledger.note({
        assistant: assistant.key,
        slot: `mcp:${assistant.mcpServers.length - 1}`,
        what,
        outcome: 'manual',
        why: 'The server belongs to the whole plugin, so this app has it too. An admin has to connect it once.'
      });
    }
    if (address.hidden) {
      ledger.note({
        assistant: first.key,
        what: `Key in the address of ${what}`,
        outcome: 'manual',
        why: 'The address held more than the server and path, which may be a key. The connection has it without that part. An admin has to add it.'
      });
    }
    settleFacts(ledger, path, at, first, [['type', 'Kind of connection']]);
  } else {
    for (const key of ['type', 'url', 'command', 'args', 'cwd']) {
      ledger.settle(path, `${at}/${key}`, {
        assistant: first.key,
        what,
        outcome: 'lost',
        why: config.command
          ? 'It is a program on the computer of the person. An app in iHub connects to servers on the network only, unless an admin sets the program up on the iHub server.'
          : 'It has no complete web address, so an admin has to connect it by hand.',
        // A program often gets its key as an argument.
        secret: key === 'args' || key === 'url'
      });
    }
  }
  for (const key of MCP_SECRETS) {
    ledger.settle(path, `${at}/${key}`, {
      assistant: first.key,
      what: `Sign-in and settings of ${what}`,
      outcome: 'manual',
      why: 'May hold keys, so the report hides it. An admin has to enter them in iHub.',
      secret: true
    });
  }
  ledger.settle(path, `${at}/extensions/com.openai/auth`, {
    assistant: first.key,
    what: `Sign-in of ${what}`,
    outcome: 'manual',
    why: 'An admin sets the sign-in up again when connecting the server.'
  });
  for (const key of ['enabled_tools', 'disabled_tools']) {
    ledger.settle(path, `${at}/${key}`, {
      assistant: first.key,
      what: `Choice of tools of ${what}`,
      outcome: 'manual',
      why: 'An admin picks the actions when connecting the server.'
    });
  }
}

/** The MCP servers and connected apps of a plugin, in files of their own or in the manifest. */
function readPluginParts(context, root, manifests, assistants) {
  const { files, ledger, used } = context;
  if (assistants.length === 0) return;
  const [first] = assistants;
  const fileOf = target => root + target.replace(/^\.\//, '');
  const servers = new Set([`${root}mcp.json`, `${root}.mcp.json`]);
  const apps = new Set([`${root}.app.json`]);
  const readServers = (path, at, list) => {
    for (const [name, config] of Object.entries(list)) {
      if (isObject(config)) {
        readMcpServer(context, assistants, path, at + pointer(name), name, config);
      }
    }
  };
  const readApps = (path, at, list) => {
    for (const [key, app] of Object.entries(list)) {
      const name = [app?.name, app?.displayName, Array.isArray(list) ? app?.id : key]
        .map(plainText)
        .find(Boolean);
      ledger.settle(path, at + pointer(key), {
        assistant: assistants.length === 1 ? first.key : null,
        what: `Connected app ${name || key}`,
        outcome: 'manual',
        why: 'ChatGPT connected it with an ID that works in ChatGPT only. An admin has to connect the same service in iHub, and people sign in again.'
      });
    }
  };
  for (const path of manifests) {
    const manifest = files.json(path);
    for (const [at, value, targets, read] of [
      ['/mcpServers', manifest.mcpServers, servers, readServers],
      ['/apps', manifest.apps, apps, readApps],
      ['/extensions/com.openai/apps', manifest.extensions?.['com.openai']?.apps, apps, readApps]
    ]) {
      if (typeof value === 'string' && files.has(fileOf(value))) {
        targets.add(fileOf(value));
        ledger.settle(path, at, fact(first, 'Name of a file of the plugin'));
      } else if (value !== null && typeof value === 'object') read(path, at, value);
    }
  }
  const enter = (path, key, read) => {
    const content = files.json(path);
    if (used.has(path) || !isObject(content)) return;
    ledger.addDocument(path, content);
    used.add(path);
    settleFacts(ledger, path, '', first, [['$schema', 'Bookkeeping of the plugin']]);
    // Older files hold the entries without a list around them.
    if (content[key] !== null && typeof content[key] === 'object') {
      read(path, pointer(key), content[key]);
    } else if (!(key in content)) read(path, '', content);
  };
  for (const path of servers) enter(path, 'mcpServers', readServers);
  for (const path of apps) enter(path, 'apps', readApps);
}

const pictureFate = assistant => ({
  assistant: assistant?.key,
  what: 'Picture',
  outcome: 'lost',
  why: 'iHub apps use an icon and a colour. Choose them in the app editor.'
});

function settleManifest(context, assistant, path, manifest, faceAt) {
  const { ledger } = context;
  ledger.claim(path, `${faceAt}/displayName`, {
    assistant: assistant.key,
    slot: 'name',
    what: 'Name'
  });
  const many = Array.isArray(ledger.valueAt(path, `${faceAt}/defaultPrompt`));
  textsOf([ledger.valueAt(path, `${faceAt}/defaultPrompt`) ?? []].flat()).forEach(
    (_starter, index) =>
      ledger.claim(path, `${faceAt}/defaultPrompt${many ? `/${index}` : ''}`, {
        assistant: assistant.key,
        slot: `starter:${index}`,
        what: 'Conversation starter'
      })
  );
  if (manifest.description === assistant.description) {
    ledger.settle(path, '/description', fact(assistant, 'Second copy of the description'));
  }
  settleFacts(ledger, path, '', assistant, PLUGIN_FACTS);
  settleAuthorAndPictures(ledger, path, faceAt, assistant);
}

/** The manifest of a plugin whose skills become one app each: its texts belong to none of them. */
function settleSharedManifest(ledger, path, manifest, count) {
  const { faceAt } = faceOf(manifest);
  const nobody = { key: null };
  settleFacts(ledger, path, '', nobody, PLUGIN_FACTS);
  for (const [where, what] of [
    ['/description', 'Description of the plugin'],
    [`${faceAt}/displayName`, 'Name of the plugin'],
    [`${faceAt}/defaultPrompt`, 'Conversation starters of the plugin']
  ]) {
    ledger.settle(path, where, {
      what,
      outcome: 'lost',
      why: `The plugin holds ${count} skills and each became an app of its own. This text does not say which one it belongs to.`
    });
  }
  settleAuthorAndPictures(ledger, path, faceAt, null);
}

/** The other manifest of a plugin that has two: only what differs matters. */
function settleSecondManifest(ledger, assistant, path, manifest, used) {
  const normal = value => {
    const { face } = faceOf(value);
    return { ...value, interface: face };
  };
  const known = normal(used);
  const { faceAt } = faceOf(manifest);
  settleFacts(ledger, path, '', assistant, PLUGIN_FACTS);
  for (const [below, value] of leavesOf(manifest)) {
    const at = below.startsWith(`${faceAt}/`) ? `/interface${below.slice(faceAt.length)}` : below;
    const same = leavesOf(known).some(
      ([other, theirs]) => other === at && canonical(theirs) === canonical(value)
    );
    ledger.settle(path, below, {
      assistant: assistant.key,
      what: same
        ? 'Second manifest of the plugin'
        : `Second manifest of the plugin: ${at.slice(1)}`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : 'The plugin has two manifests. The other one was used, and it differs.'
    });
  }
}

// ---------------------------------------------------------------------------
// Questions people asked, from a chat export

const partsOf = message => (Array.isArray(message?.content?.parts) ? message.content.parts : []);

const textOf = message =>
  partsOf(message)
    .filter(part => typeof part === 'string')
    .join('\n')
    .trim();

/** Whether a message came with a picture or a file, which a new run would not have. */
const hasAttachment = message =>
  partsOf(message).some(part => part !== null && typeof part === 'object') ||
  (Array.isArray(message?.metadata?.attachments) && message.metadata.attachments.length > 0);

/** The messages from the first to the shown last one; other branches were discarded by the person. */
function shownPath(conversation) {
  const mapping = isObject(conversation.mapping) ? conversation.mapping : {};
  const path = [];
  const seen = new Set();
  let id = plainText(conversation.current_node);
  while (id && Object.hasOwn(mapping, id) && isObject(mapping[id]) && !seen.has(id)) {
    seen.add(id);
    path.push(mapping[id].message);
    id = plainText(mapping[id].parent);
  }
  return path.reverse().filter(isObject);
}

function readChats(context, path, conversations) {
  const { ledger, used } = context;
  used.add(path);
  const byGpt = new Map(context.assistants.map(assistant => [assistant.key, assistant]));
  let taken = 0;
  let other = 0;
  let attached = 0;
  let unanswered = 0;
  const missing = new Map();
  for (const conversation of conversations) {
    const gpt =
      plainText(conversation?.gizmo_id) || plainText(conversation?.conversation_template_id);
    if (!gpt.startsWith('g-') || gpt.startsWith('g-p-')) {
      other += 1;
      continue;
    }
    const assistant = byGpt.get(gpt);
    if (!assistant) {
      missing.set(gpt, (missing.get(gpt) || 0) + 1);
      continue;
    }
    const messages = shownPath(conversation).filter(
      message => textOf(message) || hasAttachment(message)
    );
    // Only the first question: a later one needs the chat before it.
    const at = messages.findIndex(message => message.author?.role === 'user');
    const next = messages.findIndex((message, i) => i > at && message.author?.role === 'user');
    const turn = messages.slice(at + 1, next < 0 ? undefined : next);
    const answer = turn.filter(
      message => message.author?.role === 'assistant' && (message.recipient ?? 'all') === 'all'
    );
    if (at < 0 || !answer.some(textOf)) {
      unanswered += 1;
      continue;
    }
    if (hasAttachment(messages[at])) {
      attached += 1;
      continue;
    }
    assistant.pastAnswers ??= [];
    assistant.pastAnswers.push({
      question: textOf(messages[at]),
      answer: answer.map(textOf).filter(Boolean).join('\n\n'),
      at: conversation.create_time
    });
    taken += 1;
  }
  ledger.note({
    file: path,
    what: `${taken} questions with their old answers`,
    outcome: 'info',
    why: 'The first question of each chat is used for the comparison. iHub does not take over old chats.'
  });
  for (const [count, what, why] of [
    [attached, 'began with a picture or a file', 'The export does not hold what was attached.'],
    [unanswered, 'have no question with an answer', 'There is nothing to compare.']
  ]) {
    if (count === 0) continue;
    ledger.note({
      file: path,
      what: `${count} chats ${what}`,
      outcome: 'info',
      why: `Not used for the comparison. ${why}`
    });
  }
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
