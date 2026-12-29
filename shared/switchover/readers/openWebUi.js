// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { BUILTIN_AUTO_VARIABLES } from '../../promptVariables.js';
import { asText, canonical, pointer } from '../ledger.js';
import { ihubPlaceholder } from '../placeholders.js';
import { authResult, knowledgeProblem, OPEN_ONCE_ON } from '../toIhub.js';

/**
 * Open WebUI. Its export buttons write one JSON file per kind of thing, and
 * none of them says which format it is in, so records are known by their keys:
 *
 * - **Models** (`/models/export`): the assistants, by ID only what they use.
 * - **Tools**, **functions**, **prompts**, **skills**: one file each.
 * - **Knowledge** (`/knowledge/{id}/export`): a ZIP named after the knowledge
 *   base, holding the text Open WebUI read from each file.
 * - From the API only: knowledge bases and their file lists, original files
 *   (`<id>_<name>`), groups, people, settings of tools, base models, the
 *   connections to tool servers, the server configuration.
 *
 * Any number of them can be read together; they are joined by ID. A knowledge
 * ZIP and a file list do not say which knowledge base they belong to: see
 * `indexKnowledge` for what tells, and the report names those nothing tells.
 *
 * @module shared/switchover/readers/openWebUi
 */

const PRODUCT = 'open-webui';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';
/** The first of some values that is a text with something in it, else `''`. */
const firstText = (...values) => values.find(isText) ?? '';
/** A value as a number; 0 when it is none. */
const count = value => (typeof value === 'number' ? value : 0);
const listOf = value => (Array.isArray(value) ? value : []);
const baseName = path => path.slice(path.lastIndexOf('/') + 1);

// ---------------------------------------------------------------------------
// What a record is

const FUNCTION_TYPES = new Set(['filter', 'action', 'pipe', 'event']);

const isModel = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  ((isObject(value.info) && ('base_model_id' in value.info || isObject(value.info.meta))) ||
    ('base_model_id' in value && (isObject(value.meta) || isObject(value.params))));
const isFunction = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  FUNCTION_TYPES.has(value.type) &&
  isObject(value.meta) &&
  ('is_global' in value || 'content' in value);
const isTool = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.content === 'string' &&
  !('type' in value) &&
  (Array.isArray(value.specs) || isObject(value.meta?.manifest));
const isPrompt = value =>
  isObject(value) && typeof value.command === 'string' && typeof value.content === 'string';
const isSkill = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.name === 'string' &&
  'description' in value &&
  'is_active' in value &&
  ((Array.isArray(value.files) && value.files.some(file => typeof file?.path === 'string')) ||
    typeof value.content === 'string');
const isKnowledge = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.name === 'string' &&
  'description' in value &&
  ('access_grants' in value || 'access_control' in value) &&
  ('files' in value || 'file_count' in value || 'write_access' in value) &&
  !('content' in value);
const isFileRecord = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.filename === 'string' &&
  'meta' in value;
const isGroup = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.name === 'string' &&
  'permissions' in value &&
  ('member_count' in value || 'user_ids' in value);
const isPerson = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.name === 'string' &&
  typeof value.email === 'string' &&
  !('content' in value);
const isFolder = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.name === 'string' &&
  typeof value.knowledge_id === 'string' &&
  'parent_id' in value;
/** The connections to tool servers: in the configuration, or alone as the admin page loads them. */
const isConfig = value =>
  isObject(value) &&
  (Array.isArray(value.TOOL_SERVER_CONNECTIONS) ||
    Array.isArray(value['tool_server.connections']) ||
    Array.isArray(value.tool_server?.connections) ||
    (isObject(value.ui) && isObject(value.openai) && isObject(value.ollama)));

/** In the order they are asked; the first two hold every assistant. */
const KINDS = [
  ['config', isConfig],
  ['model', isModel],
  ['function', isFunction],
  ['tool', isTool],
  ['prompt', isPrompt],
  ['skill', isSkill],
  ['knowledge', isKnowledge],
  ['file', isFileRecord],
  ['group', isGroup],
  ['folder', isFolder],
  ['person', isPerson]
];
/** Kinds no other product writes: one of them is enough to know the export. */
const TELLING = new Set(['config', 'model', 'function', 'tool', 'prompt', 'skill']);

/** The records of a JSON file, whether it is a list, a page of one or a single record. */
function findRecords(root) {
  const found = [];
  const visit = (value, at, depth) => {
    if (depth > 3 || value === null || typeof value !== 'object') return;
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

export const openWebUi = {
  id: PRODUCT,
  label: 'Open WebUI',

  detect(files) {
    return files.paths.some(path => {
      if (!/\.json$/i.test(path)) return false;
      return findRecords(files.json(path) ?? null).some(({ kind }) => TELLING.has(kind));
    });
  },

  read(files, ledger) {
    const context = {
      files,
      ledger,
      assistants: [],
      of: kind => context.records.filter(record => record.kind === kind),
      records: [],
      used: new Set()
    };
    enterDocuments(context);
    nameRecords(context);
    for (const [kind] of KINDS) settleCopies(context, kind);
    context.groups = new Map(context.of('group').map(({ value }) => [value.id, value.name]));
    context.people = peopleIn(context);
    indexServers(context);
    indexKnowledge(context);

    const models = context.of('model').map(record => unwrapModel(context, record));
    context.modelNames = new Map(
      models.map(({ model }) => [model.id, firstText(model.name, model.id)])
    );
    context.assistantIds = new Set(models.filter(isAssistant).map(({ model }) => model.id));
    for (const entry of models) {
      if (isAssistant(entry)) readAssistant(context, entry);
      else readBaseModel(context, entry);
    }

    for (const record of context.of('tool')) readTool(context, record);
    for (const record of context.of('function')) readFunction(context, record);
    for (const record of context.of('prompt')) readPrompt(context, record);
    for (const record of context.of('skill')) readSkill(context, record);
    for (const record of context.of('group')) readGroup(context, record);
    for (const record of context.of('person')) readPerson(context, record);
    readConfigs(context);
    readKnowledgeRecords(context);
    readOtherFiles(context);
    noteGaps(context, models);
    return context.assistants;
  }
};

function enterDocuments(context) {
  const { files, ledger, used } = context;
  for (const path of files.paths) {
    if (!/\.json$/i.test(path)) continue;
    const root = files.json(path);
    const records = root === undefined ? [] : findRecords(root);
    const valves = records.length === 0 && isObject(root) && /valves/i.test(baseName(path));
    if (records.length === 0 && !valves && !isEmptyList(root)) continue;
    ledger.addDocument(path, root);
    used.add(path);
    context.records.push(...records.map(record => ({ ...record, path })));
    if (valves) context.records.push({ kind: 'valves', value: root, at: '', path });
    const page = isObject(root) && [root.items, root.data, root.users].find(Array.isArray);
    if (page) {
      const listed = page.length;
      if (count(root.total) > listed) {
        ledger.note({
          file: path,
          what: 'More entries',
          why: `The list has ${root.total} entries, this file holds ${listed}. Export the other pages too.`
        });
      }
      settleKeys(ledger, path, '', null, 'Paging of the list', ['total', 'page', 'limit']);
    }
  }
}

const recordName = kind => value => {
  const name = firstText(value.name, value.title, value.filename) || asText(value.id ?? '');
  return `${KIND_NAME[kind]} ${name}`;
};

/** Tell the ledger what stands where, so that every line can name it. */
function nameRecords({ ledger, records }) {
  for (const { kind, value, at, path } of records) {
    if (kind === 'config' || kind === 'valves') continue;
    let name = recordName(kind)(value);
    if (kind === 'prompt') name = promptName(value);
    if (kind === 'model') {
      const model = value.info || value;
      name = `Base model ${firstText(value.name, model.name, value.id)}`;
      if (model.base_model_id) name = firstText(model.name, value.name, value.id);
    }
    ledger.record(path, at, { name });
  }
}

const isEmptyList = root =>
  (Array.isArray(root) && root.length === 0) ||
  (isObject(root) && Array.isArray(root.items) && root.items.length === 0);

/** Fields that are not part of what an assistant does. Missing ones are skipped. */
function settleKeys(ledger, path, at, assistant, what, keys, why = '') {
  for (const key of keys) {
    ledger.settle(path, at + pointer(key), { assistant, what, outcome: 'info', why });
  }
}

const KIND_NAME = {
  model: 'Model',
  tool: 'Tool',
  function: 'Function',
  prompt: 'Prompt',
  skill: 'Skill',
  knowledge: 'Knowledge base',
  group: 'Group',
  file: 'File',
  folder: 'Folder',
  person: 'Person'
};
/** Kinds that can stand in several files of one upload. A file can be in several lists. */
const COPIED = new Set([
  'model',
  'tool',
  'function',
  'prompt',
  'skill',
  'knowledge',
  'group',
  'person'
]);

/**
 * The same record in two files (all models and one model, a list and the
 * record itself). The newest one is read, of two alike the fuller one; what
 * the others say differently is a loss.
 */
function settleCopies(context, kind) {
  if (!COPIED.has(kind)) return;
  const { ledger } = context;
  const groups = new Map();
  for (const record of context.of(kind)) {
    const id = record.value.id ?? record.value.command;
    groups.set(id, [...(groups.get(id) || []), record]);
  }
  const age = record => count(record.value.updated_at ?? record.value.info?.updated_at);
  const spare = new Set();
  for (const [id, records] of groups) {
    if (records.length < 2) continue;
    const [main, ...others] = [...records].sort(
      (a, b) =>
        age(b) - age(a) ||
        JSON.stringify(b.value).length - JSON.stringify(a.value).length ||
        records.indexOf(a) - records.indexOf(b)
    );
    for (const other of others) {
      spare.add(other);
      const name = `${KIND_NAME[kind]} ${firstText(other.value.name) || asText(id)}`;
      // Code and its settings can hold a password somebody typed into them.
      const secret = kind === 'tool' || kind === 'function';
      const compare = (mine, theirs, where, words) => {
        for (const [key, value] of Object.entries(mine)) {
          const at = where + pointer(key);
          const same = canonical(value) === canonical(theirs[key]);
          if (!same && isObject(value) && isObject(theirs[key])) {
            compare(value, theirs[key], at, [...words, key]);
            continue;
          }
          const isDate = SAFE_IN_COPY.has(key);
          // A field only the copy has: nobody knows it, so it is left to the ledger.
          if (!same && !(key in theirs) && !isDate) continue;
          ledger.settle(other.path, at, {
            ...(same || isDate
              ? {
                  what: `${name}, second copy`,
                  outcome: 'info',
                  why: `The same as in ${main.path}.`
                }
              : {
                  what: `${name}, second copy: ${[...words, key].join(' › ')}`,
                  outcome: 'lost',
                  why: `Differs from ${main.path}, which is newer or more complete and was used.`
                }),
            secret
          });
        }
      };
      compare(other.value, main.value, other.at, []);
    }
  }
  context.records = context.records.filter(record => !spare.has(record));
}

const SAFE_IN_COPY = new Set(['user', 'write_access', 'updated_at', 'created_at', 'version_id']);

// ---------------------------------------------------------------------------
// Who may use it

/** ID → name of every person the upload names, in the list of people or as the owner of a thing. */
function peopleIn(context) {
  const found = new Map();
  const add = person => {
    if (isObject(person) && isText(person.id) && isText(person.name)) found.set(person.id, person);
  };
  for (const { value } of context.records) add(value?.user);
  for (const { value } of context.of('person')) add(value);
  const namesakes = new Map();
  for (const { name } of found.values()) namesakes.set(name, (namesakes.get(name) || 0) + 1);
  return new Map(
    [...found].map(([id, { name, email }]) => [
      id,
      namesakes.get(name) > 1 && isText(email) ? `${name} (${email})` : name
    ])
  );
}

const plural = (list, one, many) => (list.length === 1 ? one : many);

/** Groups and people as a list of names, or `''`. An ID the upload has no name for is given as it is. */
function whoIs(context, groupIds, personIds) {
  const parts = [];
  const add = (ids, names, one, many, page) => {
    const all = [...new Set(ids.map(asText))];
    const known = all.filter(id => names.has(id)).map(id => names.get(id));
    const unknown = all.filter(id => !names.has(id));
    if (known.length > 0) parts.push(`the ${plural(known, one, many)} ${known.join(', ')}`);
    if (unknown.length > 0) {
      parts.push(
        `${unknown.length} ${plural(unknown, one, many)} known here only by ID (${unknown.join(', ')}; ${page} in Open WebUI shows the names)`
      );
    }
  };
  add(groupIds, context.groups, 'group', 'groups', 'Admin Panel → Users → Groups');
  add(personIds, context.people, 'person', 'people', 'Admin Panel → Users');
  return parts.join(' and ');
}

/**
 * Up to 0.7 `access_control: null` means everyone and `{}` nobody else; from
 * 0.8 an empty `access_grants` list means nobody else. Mixing them up would
 * open private assistants, so the key decides.
 */
function describeAccess(context, value) {
  const everyone = 'everyone who can sign in';
  const nobody = 'private: only its owner and the administrators';
  const say = (read, write, others = []) =>
    [read || nobody, write && `it could be edited by ${write}`, ...others]
      .filter(Boolean)
      .join('; ');
  if (Array.isArray(value.access_grants)) {
    const all = value.access_grants.filter(isObject);
    const of = permission => {
      const grants = all.filter(grant => grant.permission === permission);
      if (grants.some(g => g.principal_id === '*' || g.principal_type === 'anyone')) {
        return everyone;
      }
      const ids = type => grants.filter(g => g.principal_type === type).map(g => g.principal_id);
      const more = grants
        .filter(g => !['group', 'user'].includes(g.principal_type))
        .map(g => `${asText(g.principal_type)} ${asText(g.principal_id)}`);
      return [whoIs(context, ids('group'), ids('user')), ...more].filter(Boolean).join(' and ');
    };
    const rights = new Set(all.map(grant => grant.permission));
    const others = [...rights]
      .filter(right => right !== 'read' && right !== 'write')
      .map(right => `the right "${asText(right)}" had ${of(right)}`);
    return say(of('read'), of('write'), others);
  }
  if (!('access_control' in value)) return '';
  if (value.access_control === null) return everyone;
  const of = rule => whoIs(context, listOf(rule?.group_ids), listOf(rule?.user_ids));
  return say(of(value.access_control?.read), of(value.access_control?.write));
}

const ACCESS_KEYS = ['access_grants', 'access_control'];

// ---------------------------------------------------------------------------
// Connections to tool servers

/** An address without what can be a password in it: its parameters and a user name. */
const bareAddress = url =>
  asText(url ?? '')
    .replace(/[?#].*$/, '')
    .replace(/^(\w+:\/\/)[^/@]*@/, '$1');

/** The connections of every configuration in the upload; `at` is where each stands. */
function indexServers(context) {
  context.servers = [];
  const known = new Map();
  for (const { path, value, at } of context.of('config')) {
    const [listAt, list] = [
      ['/TOOL_SERVER_CONNECTIONS', value.TOOL_SERVER_CONNECTIONS],
      [pointer('tool_server.connections'), value['tool_server.connections']],
      ['/tool_server/connections', value.tool_server?.connections]
    ].find(([, found]) => Array.isArray(found)) || ['', []];
    list.forEach((server, index) => {
      if (!isObject(server)) return;
      const id = asText(server.info?.id || server.id || index);
      const name = firstText(server.info?.name, server.name) || id;
      const type = server.type === 'mcp' ? 'mcp' : 'openapi';
      const entry = {
        ...{ id, index, name, type, server, path, at: at + listAt + pointer(index) },
        noun: type === 'mcp' ? 'MCP server' : 'Tool server',
        off: server.config?.enable === false,
        users: 0
      };
      const same = known.get(`${id}\n${canonical(server)}`);
      if (same) entry.copyOf = same;
      else known.set(`${id}\n${canonical(server)}`, entry);
      context.servers.push(entry);
      context.ledger.record(path, entry.at, { name: `${entry.noun} ${name}` });
    });
  }
}

/** After the assistants: what each connection held, setting by setting. */
function readConfigs(context) {
  const { ledger } = context;
  for (const entry of context.servers) readConnection(context, entry);
  for (const { path, value, at } of context.of('config')) {
    for (const key of Object.keys(value)) {
      ledger.settle(path, at + pointer(key), {
        what: `Server setting ${key}`,
        outcome: 'lost',
        why: 'A setting of the whole Open WebUI server, not of one assistant. This tool moves assistants only.',
        secret: true
      });
    }
  }
}

const HEADER_WHY =
  'It was sent with every call. Its value can be a password, so it is not shown. If the server needs it, an admin has to set it up again in iHub.';

/** The names of the headers a connection sends, whether they are stored as an object or as JSON. */
function headersOf(context, { headers }) {
  let found = headers;
  if (isText(found)) {
    try {
      found = context.files.parseYaml(found);
    } catch {
      return [];
    }
  }
  return isObject(found) ? Object.keys(found) : [];
}

/** Which functions a connection offers: names, or `!name` for one it holds back. */
function allowListOf({ config }) {
  const list = config?.function_name_filter_list;
  return (isText(list) ? list.split(',') : listOf(list))
    .map(name => asText(name).trim())
    .filter(Boolean);
}

/** As Open WebUI compares them: by the end of the name. */
function isAllowed(name, list) {
  const allowed = list.filter(entry => !entry.startsWith('!'));
  const blocked = list.filter(entry => entry.startsWith('!')).map(entry => entry.slice(1).trim());
  if (allowed.length > 0 && !allowed.some(end => name.endsWith(end))) return false;
  return !blocked.some(end => end && name.endsWith(end));
}

function readConnection(context, entry) {
  const { ledger } = context;
  const { server, path, at, name, noun, users, off, copyOf } = entry;
  const about = `${noun} ${name}`;
  if (copyOf) {
    ledger.settle(path, at, {
      what: `${about}, second copy`,
      outcome: 'info',
      why: `The same as in ${copyOf.path}.`,
      secret: true
    });
    return;
  }
  const used = users > 0;
  const settle = (where, what, fate, more) =>
    ledger.settle(path, at + where, { what: `${about}: ${what}`, ...fate, ...more });
  const manual = why => ({ outcome: 'manual', why });
  const unused = lost(
    off
      ? 'The connection was switched off, so no assistant could use it. It is not moved.'
      : 'No assistant in this export uses this connection, so it is not moved. An admin can set it up in iHub as an integration.'
  );
  const moved = { outcome: 'info', why: 'See the assistants that use it.' };
  const again = used && !off;

  const cleanUrl = bareAddress(server.url);
  settle(
    '/url',
    'address',
    again
      ? cleanUrl === asText(server.url ?? '')
        ? moved
        : manual(
            `Moved as ${cleanUrl}. It held parameters or a user name, which can be a password. Enter them in iHub if the server needs them.`
          )
      : unused,
    { secret: cleanUrl !== asText(server.url ?? '') }
  );
  const cleanPath = bareAddress(server.path);
  settle('/path', 'place of the API description', again ? moved : unused, {
    secret: cleanPath !== asText(server.path ?? '')
  });
  settle('/spec', 'API description', again ? moved : unused);
  settle('/spec_type', 'where the API description comes from', { outcome: 'info', why: '' });
  settle('/type', 'kind of server', { outcome: 'info', why: 'See the address.' });
  settle(
    '/auth_type',
    `kind of sign-in (${asText(server.auth_type ?? '')})`,
    again
      ? { outcome: 'info', why: 'See the assistants that use it.' }
      : manual('Choose the same kind if you set up this server in iHub.')
  );
  settle('/key', 'key', manual('Keys are not taken over. An admin enters it once in iHub.'), {
    secret: true
  });
  if (isObject(server.headers)) {
    for (const header of Object.keys(server.headers)) {
      settle(`/headers${pointer(header)}`, `header ${header}`, manual(HEADER_WHY), {
        secret: true
      });
    }
  }
  settle(
    '/headers',
    `headers ${headersOf(context, server).join(', ')}`.trim(),
    manual(HEADER_WHY),
    { secret: true }
  );
  settle(
    '/forward_cookies',
    'cookies of the person are passed on',
    server.forward_cookies ? lost('iHub sends no cookies of a person to a server.') : SWITCHED_OFF
  );
  settle(
    '/config/enable',
    off ? 'switched off' : 'switched on',
    off
      ? { outcome: 'changed', why: 'No assistant could use it, so it was not added to any app.' }
      : { outcome: 'info', why: 'It was on.' }
  );
  const allowed = allowListOf(server);
  settle(
    '/config/function_name_filter_list',
    'allowed functions',
    entry.filtered
      ? { outcome: 'changed', why: `Only these were taken over: ${allowed.join(', ')}.` }
      : manual(
          `Only some functions were offered: ${allowed.join(', ')} ("!" means: not this one). Choose the same actions in iHub.`
        )
  );
  for (const key of ACCESS_KEYS) {
    for (const [where, holder] of [
      ['/config', server.config],
      ['', server]
    ]) {
      if (!isObject(holder) || !(key in holder)) continue;
      settle(
        where + pointer(key),
        'who could use it',
        manual(
          `Before: ${describeAccess(context, { [key]: holder[key] })}. In iHub, set per group who may use the integration.`
        )
      );
    }
  }
  settle('/info/id', 'ID', { outcome: 'info', why: '' });
  settle('/id', 'ID', { outcome: 'info', why: '' });
  settle('/info/name', 'name', again ? moved : unused);
  settle('/name', 'name', again ? moved : unused);
  settle(
    '/info/description',
    'description',
    lost('The integration in iHub gets no description. Add it there if it helps people.')
  );
  if (isObject(server.info)) {
    for (const key of Object.keys(server.info).filter(field => /oauth|client|scope/i.test(field))) {
      settle(
        `/info${pointer(key)}`,
        `OAuth setting ${key}`,
        manual('Not taken over. An admin has to enter it again when connecting the server.'),
        { secret: true }
      );
    }
  }
  for (const key of Object.keys(server)) {
    const inside = isObject(server[key]) ? Object.keys(server[key]) : [];
    for (const child of ['config', 'info'].includes(key) ? inside : []) {
      settle(`/${key}${pointer(child)}`, `setting ${key} › ${child}`, UNKNOWN_SETTING, {
        secret: true
      });
    }
    settle(pointer(key), `setting ${key}`, UNKNOWN_SETTING, { secret: true });
  }
}

const UNKNOWN_SETTING = {
  outcome: 'lost',
  why: 'This importer does not know this setting. Its value is not shown, because it can be a password.'
};

// ---------------------------------------------------------------------------
// Knowledge: names, lists of files, and the files themselves

/** A name as Open WebUI may have changed it for a file name: letters and digits only. */
const norm = text =>
  asText(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
const normAscii = text => norm(asText(text).replace(/[^\x20-\x7e]/g, ''));

/** What a file or folder name can mean: `knowledge-export-hr (1).zip` → `hr`. */
function namesIn(segment) {
  const plain = segment.replace(/\.(zip|json)$/i, '').replace(/\s*\(\d+\)$/, '');
  const short = plain.replace(/^knowledge[-_ ]+(export[-_ ]+)?/i, '').replace(/[-_ ]+files$/i, '');
  return [norm(plain), norm(short)].filter(Boolean);
}

/** The ID Open WebUI puts before the name of an uploaded file. */
const STORED = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_/i;

/** The names a file can have in Open WebUI: a ZIP adds `.txt` to all but text files. */
const namesOfExtract = path => {
  const name = baseName(path);
  return /\.txt$/i.test(name) ? [name, name.slice(0, -4)] : [name];
};

/**
 * Which knowledge base each file list and each ZIP belongs to. Neither says
 * so. What tells, from the surest on: a folder of the list or a file in it
 * names the knowledge base, a knowledge base names the files, the file or ZIP
 * is called like the knowledge base, a ZIP holds the files of one list. What
 * fits none or several is kept in `context.unplaced` and reported as such.
 */
function indexKnowledge(context) {
  const bases = new Map();
  const add = (id, name) => {
    if (typeof id !== 'string') return;
    if (!bases.has(id)) {
      const known = { files: new Set(), users: 0 };
      bases.set(id, { id, name: isText(name) ? name : id, listed: null, ...known });
    }
    return bases.get(id);
  };
  const addFiles = (base, holder) => {
    if (!base || !isObject(holder)) return;
    for (const file of listOf(holder.files)) if (isText(file?.id)) base.files.add(file.id);
    for (const id of listOf(holder.data?.file_ids)) if (isText(id)) base.files.add(id);
  };
  for (const { value } of context.of('knowledge')) addFiles(add(value.id, value.name), value);
  for (const { value } of context.of('model')) {
    for (const entry of listOf((value.info || value).meta?.knowledge)) {
      if (isObject(entry) && isCollection(entry)) addFiles(add(entry.id, entry.name), entry);
    }
  }
  context.bases = bases;

  const named = new Map();
  for (const { name } of bases.values()) named.set(norm(name), (named.get(norm(name)) || 0) + 1);
  /** The one knowledge base a name stands for; two of the same name stand for none. */
  const baseNamed = segment => {
    const names = namesIn(segment);
    const hits = [...bases.values()].filter(
      ({ name }) =>
        named.get(norm(name)) === 1 &&
        (names.includes(norm(name)) || (normAscii(name) && names.includes(normAscii(name))))
    );
    return hits.length === 1 ? hits[0] : undefined;
  };

  const lists = fileLists(context);
  const archives = archivesIn(context, baseNamed);
  for (const list of lists) list.base = baseOfList(context, list) || baseNamed(baseName(list.path));
  joinByContent(lists, archives);

  for (const list of lists) {
    if (!list.base || list.foreign) continue;
    list.base.listed = [
      ...(list.base.listed || []),
      ...list.records.map(record => ({ ...record, file: record.value }))
    ];
  }
  for (const { path, value, at } of context.of('knowledge')) {
    const base = bases.get(value.id);
    listOf(value.files).forEach((file, index) => {
      if (!isObject(file) || typeof file.id !== 'string') return;
      if (base.listed?.some(entry => entry.file.id === file.id)) return;
      base.listed = [
        ...(base.listed || []),
        { path, at: `${at}/files/${index}`, file, value: file }
      ];
    });
  }
  // A single file record that names its knowledge base, or that a knowledge base names.
  for (const list of lists.filter(({ base, foreign }) => !base && !foreign)) {
    for (const record of list.records) {
      const base = baseOfFile(bases, record.value);
      if (!base || base.listed?.some(({ file }) => file.id === record.value.id)) continue;
      base.listed = [...(base.listed || []), { ...record, file: record.value }];
      record.placed = true;
    }
  }
  context.folders = new Map();
  for (const { base, paths } of archives) {
    if (base) context.folders.set(base.id, [...(context.folders.get(base.id) || []), ...paths]);
  }
  context.unplaced = {
    lists: lists.filter(
      list => !list.base && !list.foreign && list.isList && list.records.some(r => !r.placed)
    ),
    archives: archives.filter(archive => !archive.base && archive.isZip)
  };
  context.joinedByContent = [...lists, ...archives].filter(({ guess }) => guess);
  context.foreignLists = lists.filter(({ foreign }) => foreign);
  /** File ID → the knowledge bases it is in. */
  context.basesOfFile = id =>
    [...bases.values()].filter(
      base => base.files.has(id) || base.listed?.some(({ file }) => file.id === id)
    );
}

/** The file records by the list they stand in. */
function fileLists(context) {
  const lists = new Map();
  for (const record of context.of('file')) {
    const parent = record.at.replace(/\/\d+$/, '');
    const key = `${record.path}\n${parent}`;
    if (!lists.has(key)) {
      const isList = parent !== record.at;
      const holder = context.ledger.valueAt(record.path, parent.replace(/\/[^/]*$/, ''));
      lists.set(key, { path: record.path, at: parent, isList, holder, records: [] });
    }
    lists.get(key).records.push(record);
  }
  return [...lists.values()].map(list => ({
    ...list,
    names: new Set(list.records.map(({ value }) => fileName(value)))
  }));
}

function baseOfFile(bases, file) {
  for (const id of [file.knowledge_id, file.meta?.collection_name, file.collection_name]) {
    if (bases.has(id)) return bases.get(id);
  }
  const holders = [...bases.values()].filter(({ files }) => files.has(file.id));
  return holders.length === 1 ? holders[0] : undefined;
}

function baseOfList({ bases }, list) {
  const folders = listOf(list.holder?.directories);
  const owner = folders.map(folder => folder?.knowledge_id).find(isText);
  if (owner) {
    // Its knowledge base is known by ID, but nothing else in the upload names it.
    if (!bases.has(owner)) list.foreign = owner;
    return bases.get(owner);
  }
  const found = list.records.map(({ value }) => baseOfFile(bases, value));
  const [first] = found.filter(Boolean);
  // The list of one knowledge base has a place for folders. Any other can be of all files.
  const isWhole = Array.isArray(list.holder?.directories) || found.every(Boolean);
  return first && isWhole && found.every(base => !base || base === first) ? first : undefined;
}

/** Folders and ZIP files that can hold the texts of a knowledge base, joined when named like it. */
function archivesIn(context, baseNamed) {
  const archives = new Map();
  const isTaken = path => context.used.has(path) || STORED.test(baseName(path));
  const isSkill = path => /(^|\/)SKILL\.md$/i.test(path);
  for (const path of context.files.paths) {
    if (isTaken(path)) continue;
    const segments = path.split('/').slice(0, -1);
    const named = segments.findIndex(segment => baseNamed(segment));
    const zip = segments.findLastIndex(segment => /\.zip$/i.test(segment));
    const depth = [named, zip, segments.length - 1].find(index => index >= 0);
    if (depth === undefined) continue;
    const folder = segments.slice(0, depth + 1).join('/');
    if (!archives.has(folder)) {
      archives.set(folder, {
        path: folder,
        isZip: /\.zip$/i.test(folder),
        base: named >= 0 ? baseNamed(segments[named]) : undefined,
        paths: []
      });
    }
    archives.get(folder).paths.push(path);
  }
  return [...archives.values()].filter(({ base, paths }) => base || !paths.some(isSkill));
}

/** Whether all files of an archive are in a list, and at least half of the list in the archive. */
function fits(archive, list) {
  return (
    archive.paths.length * 2 >= list.names.size &&
    archive.paths.every(path => namesOfExtract(path).some(name => list.names.has(name)))
  );
}

/** A ZIP and a list with the same files belong together, unless there are two such pairs. */
function joinByContent(lists, archives) {
  const whole = lists.filter(({ isList }) => isList);
  for (const archive of archives) {
    const mates = whole.filter(list => fits(archive, list));
    if (mates.length !== 1) continue;
    const [list] = mates;
    if (archives.filter(other => fits(other, list)).length !== 1) continue;
    if (archive.base && !list.base && !list.foreign) {
      list.base = archive.base;
      list.guess = archive.path;
    } else if (!archive.base && list.base) {
      archive.base = list.base;
      archive.guess = list.path;
    }
  }
}

const isCollection = entry =>
  entry.type === 'collection' || (entry.type !== 'file' && !isObject(entry.file));

const fileName = file =>
  firstText(file.filename, file.meta?.name, file.name) || asText(file.id ?? '');

const isSameText = (files, one, other) =>
  files.text(one).replace(/\r\n/g, '\n').trim() === files.text(other).replace(/\r\n/g, '\n').trim();

/** The original of a file: `<id>_<name>` as Open WebUI stores it, or a file of that name. */
function findOriginal(context, id, name, baseId) {
  const { files, used } = context;
  const free = files.paths.filter(path => !used.has(path) || context.knowledgeFiles?.has(path));
  const byId = isText(id) && id.length >= 8 && free.find(path => baseName(path).startsWith(id));
  if (byId) return byId;
  const elsewhere = new Set([...context.folders.values()].flat());
  const own = context.folders.get(baseId) || [];
  const named = free.filter(path => baseName(path) === name);
  const loose = named.filter(path => !elsewhere.has(path) && !inUnplacedZip(context, path));
  const mine = named.filter(path => own.includes(path));
  // `notes.txt` in a ZIP is the text Open WebUI read; the same name outside is the file itself.
  if (mine.length > 0 && !(loose.length === 1 && /\.zip\//i.test(mine[0]))) return mine[0];
  return loose.length === 1 ? loose[0] : undefined;
}

const inUnplacedZip = (context, path) =>
  context.unplaced.archives.some(({ paths }) => paths.includes(path));

/**
 * The original of a text from a ZIP when no list gives its ID: the one stored
 * file of that name. Of several, the one with the same text.
 */
function originalOfExtract(context, extract, baseId) {
  const { files } = context;
  const names = namesOfExtract(extract);
  const found = files.paths.filter(path => {
    const id = STORED.exec(baseName(path))?.[1];
    if (!id || !names.includes(baseName(path).slice(id.length + 1))) return false;
    const holders = context.basesOfFile(id);
    return holders.length === 0 || holders.some(base => base.id === baseId);
  });
  if (found.length < 2) return found[0];
  const same = found.filter(path => isSameText(files, path, extract));
  return same.length === 1 ? same[0] : undefined;
}

const TEXT_ONLY =
  'Open WebUI exports the text it read from a file, not the file. Tables, layout and pictures can be missing. Replace it with the original where that matters.';

/** A `.txt` that Open WebUI made: `guide.docx.txt`. */
const isExtract = path => /\.[a-z0-9]{2,5}\.txt$/i.test(path);

const asFile = path => ({
  name: baseName(path),
  path,
  ...(isExtract(path) && { why: TEXT_ONLY })
});

/** The original, or the text Open WebUI read from it when iHub cannot read the original. */
function best(context, original, name, text) {
  const problem =
    text && original !== text.path && knowledgeProblem(name, context.files.bytes(original));
  if (!problem) return { ...asFile(original), name };
  context.replaced ??= new Map();
  context.replaced.set(original, problem);
  return {
    ...text,
    why: `This is the text Open WebUI read from the file, because iHub cannot use the original: ${problem}`
  };
}

/** One known file, from the best copy there is: original, text in a record, text in a ZIP. */
function locate(context, { id, name, content, contentAt, baseId }) {
  const inZip = (context.folders.get(baseId) || []).find(path =>
    [`${name}.txt`, ...(/\.txt$/i.test(name) ? [name] : [])].includes(baseName(path))
  );
  let text;
  if (isText(content)) {
    text = {
      name: /\.txt$/i.test(name) ? name : `${name}.txt`,
      text: content,
      textAt: contentAt,
      why: TEXT_ONLY
    };
  } else if (inZip) text = asFile(inZip);
  const original =
    findOriginal(context, id, name, baseId) ||
    (inZip && !isText(id) && originalOfExtract(context, inZip, baseId));
  if (original) return best(context, original, name, text);
  if (text) return text;
  const elsewhere = context.unplaced.archives.filter(({ paths }) =>
    paths.some(path => namesOfExtract(path).includes(name))
  );
  if (elsewhere.length === 0) return { name, missing: true };
  return {
    name,
    missing: true,
    why: `A file of this name is in ${elsewhere.map(({ path }) => path).join(', ')}, but nothing tells which knowledge base that ZIP file belongs to. ${NAME_IT}`
  };
}

const NAME_IT = 'Give it the name of the knowledge base and import again.';

/** The files of a knowledge base, or `null` when nothing says what is in it. */
function filesOf(context, base) {
  if (!base) return null;
  const folder = context.folders.get(base.id) || [];
  const listed = (base.listed || []).map(entry =>
    locate(context, {
      id: entry.file.id,
      name: fileName(entry.file),
      content: entry.file.data?.content,
      contentAt: { path: entry.path, at: `${entry.at}/data/content` },
      baseId: base.id
    })
  );
  const names = new Set((base.listed || []).map(entry => fileName(entry.file)));
  const more = folder
    .filter(path => !namesOfExtract(path).some(name => names.has(name)))
    .map(path => {
      const original = originalOfExtract(context, path, base.id);
      if (!original) return asFile(path);
      const name = baseName(original).replace(STORED, '');
      return best(context, original, name, { ...asFile(path), why: TEXT_ONLY });
    });
  const all = [...listed, ...more];
  return all.length > 0 ? all : null;
}

/**
 * Hand a file to the assistant. Several assistants can use one file, and each
 * gets its own copy in iHub, so every copy after the first is entered under
 * the name of its assistant: its fate can differ.
 */
function attach(context, assistant, found, what, reference, inPrompt) {
  const { files, ledger } = context;
  const index = assistant.files.length;
  const claim = { assistant: assistant.key, slot: `file:${index}`, what };
  const named = reference
    ? ledger.claim(reference.path, reference.at, { ...claim, reference: true })
    : null;
  if (found.missing) {
    const why = found.why || MISSING_FILE;
    assistant.files.push({ name: found.name, why, inPrompt });
    if (!named) ledger.note({ assistant: assistant.key, what, why });
    return;
  }
  const bytes = found.path ? files.bytes(found.path) : new TextEncoder().encode(found.text);
  assistant.files.push({ name: found.name, bytes, inPrompt, ...(found.why && { why: found.why }) });
  let entered = found.path || `${found.textAt.path}${found.textAt.at}`;
  if (found.path && !ledger.has(found.path)) {
    ledger.addFile(found.path, bytes);
    context.used.add(found.path);
    context.knowledgeFiles ??= new Set();
    context.knowledgeFiles.add(found.path);
    ledger.claim(found.path, '', claim);
    return;
  }
  if (!found.path && ledger.claim(found.textAt.path, found.textAt.at, claim)) return;
  entered = `${entered} (copy for ${assistant.key})`;
  for (let n = 2; ledger.has(entered); n += 1) entered = `${entered} ${n}`;
  ledger.addFile(entered, bytes);
  ledger.claim(entered, '', claim);
}

const MISSING_FILE =
  'The export names this file but does not contain it. Download it in Open WebUI (Workspace → Knowledge) and add it to the project of this app.';

const NO_DESCRIPTION =
  'The project in iHub gets no description. Add it there if it helps people to find the right one.';

const FILE_FACTS = [
  'id',
  'user_id',
  'hash',
  'created_at',
  'updated_at',
  'has_original',
  'directory_id',
  'path',
  'user',
  'url',
  'itemId',
  'status',
  'size',
  'error',
  'type',
  'collection_name',
  'legacy',
  'access_control',
  'access_grants'
];

/** Bookkeeping of one uploaded file, wherever its record stands. */
function settleFileRecord(ledger, path, at, assistant) {
  settleKeys(ledger, path, at, assistant, 'Bookkeeping of a knowledge file', FILE_FACTS);
  settleKeys(ledger, path, `${at}/data`, assistant, 'Bookkeeping of a knowledge file', ['status']);
  settleKeys(ledger, path, `${at}/meta`, assistant, 'Bookkeeping of a knowledge file', [
    'name',
    'content_type',
    'size',
    'file_hash',
    'collection_name'
  ]);
}

// ---------------------------------------------------------------------------
// Assistants and base models

/** The model itself: 2024 exports put it into `info`, with the model list around it. */
function unwrapModel(context, { path, value, at }) {
  if (!isObject(value.info)) return { path, model: value, at };
  const { ledger } = context;
  const model = { ...value.info, id: firstText(value.info.id, value.id) };
  const what = 'Entry of the model list';
  settleKeys(ledger, path, at, null, what, ['id', 'preset']);
  if (value.name === model.name) settleKeys(ledger, path, at, null, what, ['name']);
  for (const key of ['actions', 'filters']) {
    listOf(value[key]).forEach((entry, index) =>
      ledger.settle(path, at + pointer(key, index), {
        assistant: model.base_model_id ? model.id : null,
        what: `${key === 'filters' ? 'Filter' : 'Button'} ${firstText(entry?.name, entry?.id)}`.trim(),
        outcome: 'lost',
        why: 'Python code that runs only inside Open WebUI.'
      })
    );
  }
  return { path, model, at: `${at}/info`, outer: at };
}

/**
 * A preset is an assistant. Settings an admin put on a base model are one
 * only when they make it behave like one; else they stay settings of a model.
 */
function isAssistant({ model }) {
  if (model.base_model_id) return true;
  return (
    isText(model.params?.system) ||
    listOf(model.meta?.knowledge).length > 0 ||
    listOf(model.meta?.suggestion_prompts).length > 0
  );
}

/** What makes the settings of a base model worth an app, in words. */
const ownContent = ({ params, meta }) =>
  [
    isText(params?.system) && 'instructions',
    listOf(meta?.knowledge).length > 0 && 'knowledge',
    listOf(meta?.suggestion_prompts).length > 0 && 'suggested questions'
  ]
    .filter(Boolean)
    .join(' and ');

const lost = why => ({ outcome: 'lost', why });
const SAMPLING = lost(
  'In iHub this is a setting of the model, for all apps that use it. An app cannot change it.'
);
const RUNTIME = lost(
  'A setting for running the model itself. Whoever runs the model for iHub has to set it there.'
);
const LENGTH = lost(
  'In iHub the length of answers and of the conversation is a setting of the model, for all apps that use it.'
);
const zero = value => Number(asText(value)) === 0;
const minusOne = value => Number(asText(value)) === -1;
const one = value => Number(asText(value)) === 1;

/** `[what, fate, is it at its default?]` */
const PARAMS = {
  top_p: ['Top P', SAMPLING, one],
  top_k: ['Top K', SAMPLING],
  min_p: ['Min P', SAMPLING, zero],
  tfs_z: ['Tail-free sampling', SAMPLING, one],
  frequency_penalty: ['Frequency penalty', SAMPLING, zero],
  presence_penalty: ['Presence penalty', SAMPLING, zero],
  repeat_penalty: ['Repeat penalty', SAMPLING, one],
  repeat_last_n: ['Repeat penalty window', SAMPLING],
  mirostat: ['Mirostat', SAMPLING, zero],
  mirostat_eta: ['Mirostat learning rate', SAMPLING],
  mirostat_tau: ['Mirostat target', SAMPLING],
  logit_bias: ['Preferred and banned words', SAMPLING],
  seed: ['Seed', lost('iHub does not fix the seed. The same question can get another wording.')],
  stop: [
    'Stop words',
    lost('iHub has no stop words. An answer goes on where Open WebUI cut it off.')
  ],
  max_tokens: ['Longest answer', LENGTH, minusOne],
  num_predict: ['Longest answer', LENGTH, minusOne],
  num_ctx: ['Context length', LENGTH],
  num_keep: ['Tokens kept', RUNTIME],
  num_batch: ['Batch size', RUNTIME],
  num_thread: ['Threads', RUNTIME],
  num_gpu: ['GPU layers', RUNTIME],
  use_mmap: ['Memory mapping', RUNTIME],
  use_mlock: ['Memory locking', RUNTIME],
  keep_alive: ['Time the model stays loaded', RUNTIME],
  format: [
    'Answer format',
    lost('A fixed answer format is not taken over. Set the output schema of the app in iHub.')
  ],
  response_format: [
    'Answer format',
    lost('A fixed answer format is not taken over. Set the output schema of the app in iHub.')
  ],
  reasoning_effort: [
    'Reasoning effort',
    {
      outcome: 'manual',
      why: 'iHub has this per app, but it is not set by this import. Choose the thinking level in the app.'
    }
  ],
  think: [
    'Thinking',
    {
      outcome: 'manual',
      why: 'iHub has this per app, but it is not set by this import. Choose the thinking level in the app.'
    }
  ],
  function_calling: [
    'How the model calls tools',
    {
      outcome: 'changed',
      why: 'Open WebUI described the tools in the prompt. iHub always uses the tool calls of the model, so pick a model that supports them.'
    },
    value => value === 'native'
  ],
  stream_response: [
    'Answer shown while it is written',
    {
      outcome: 'changed',
      why: 'It was switched off. iHub shows an answer while it is written.'
    },
    value => value === true
  ],
  stream_delta_chunk_size: [
    'Size of the pieces of an answer',
    { outcome: 'info', why: 'How often the screen is updated. iHub decides that itself.' }
  ],
  reasoning_tags: [
    'Marks around the reasoning',
    lost('iHub finds the reasoning of a model by the settings of that model.')
  ],
  compact_token_threshold: [
    'When long chats are shortened',
    lost('iHub decides by the context length of the model when a long chat is shortened.')
  ],
  tool_approval_mode: [
    'Approval before tools run',
    lost('In iHub each action of an integration says whether it asks first. Set it there.'),
    value => value === 'full'
  ],
  note_id: [
    'Linked note',
    lost('Open WebUI notes are in no export. Copy the text into the instructions if it matters.')
  ]
};

const CAPABILITY = {
  web_search: ['webSearch', 'Web search'],
  image_generation: ['imageGeneration', 'Image generation'],
  code_interpreter: ['codeInterpreter', 'Code interpreter']
};
const OPTIONAL_CAPABILITY = {
  web_search: {
    outcome: 'manual',
    why: 'People could switch it on in a chat if the server offered it. It is off in iHub; switch it on in the app if you want it.'
  },
  image_generation: {
    outcome: 'manual',
    why: 'People could switch it on in a chat if the server offered it. In iHub, pictures come from the model: pick one that creates images.'
  },
  code_interpreter: lost(
    'People could switch it on in a chat if the server offered it. iHub runs no Python for an app.'
  )
};

const SWITCHED_OFF = { outcome: 'info', why: 'Switched off.' };

/** Capabilities that decide nothing iHub leaves open: `[what, fate when on, fate when off]`. */
const DISPLAY = {
  citations: [
    'Sources under an answer',
    { outcome: 'changed', why: 'iHub shows the sources of an answer in its own way.' },
    { outcome: 'changed', why: 'They were hidden. iHub shows them when an answer uses files.' }
  ],
  status_updates: [
    'Progress messages',
    { outcome: 'info', why: 'Display only. iHub shows progress in its own way.' },
    { outcome: 'changed', why: 'They were hidden. iHub shows what an app is doing.' }
  ],
  usage: [
    'Token counts under an answer',
    lost('An app cannot show token counts to people.'),
    SWITCHED_OFF
  ],
  file_context: [
    'Attached files are put into the prompt',
    { outcome: 'info', why: 'iHub reads attached files too.' },
    { outcome: 'changed', why: 'It was switched off. iHub gives attached files to the model.' }
  ],
  builtin_tools: [
    'Built-in tools',
    lost(
      'The model could look up the time, earlier chats, notes and similar things by itself. The app starts without these tools.'
    ),
    SWITCHED_OFF
  ],
  memory: [
    'Memory',
    lost('What Open WebUI remembered about people is in no export, and the app starts without it.'),
    SWITCHED_OFF
  ],
  terminal: ['Terminal', lost('An app has no terminal to run commands in.'), SWITCHED_OFF]
};

const DEFAULT_PICTURE =
  /^\/?(static\/)?(favicon|user|logo)[^/]*\.(png|svg|ico)$|^\/static\/favicon/;

/**
 * Settle the fields assistants and base models have in common. For a base
 * model (`base` is its name) every loss gets the same reason: none of it was
 * part of an assistant.
 */
function settler(context, { path, at }, assistant, base) {
  return (where, what, fate, more = {}) => {
    if (!base || fate.outcome === 'info') {
      return context.ledger.settle(path, at + where, {
        assistant,
        what: base ? `Base model ${base}: ${what}` : what,
        ...fate,
        ...more
      });
    }
    return context.ledger.settle(path, at + where, {
      what: `Base model ${base}: ${what}`,
      outcome: 'lost',
      why: 'Set on the base model itself, for people who chose it without an assistant. This tool moves assistants only. An admin sets up models in iHub.',
      ...more
    });
  };
}

function readBaseModel(context, entry) {
  const { model } = entry;
  const settle = settler(context, entry, null, firstText(model.name, model.id));
  settle('/params/temperature', 'Temperature', SAMPLING);
  settle('/name', 'Name', { outcome: 'info', why: 'An admin names models in iHub.' });
  settle('/meta/description', 'Description', lost(''));
  readParams(model, settle);
  readCapabilities(model, settle, null);
  for (const [key, what] of [
    ['toolIds', 'Tool'],
    ['filterIds', 'Filter'],
    ['defaultFilterIds', 'Filter that is on from the start'],
    ['actionIds', 'Button'],
    ['skillIds', 'Skill'],
    ['defaultFeatureIds', 'Feature that is on from the start']
  ]) {
    listOf(model.meta?.[key]).forEach((id, index) =>
      settle(`/meta/${key}/${index}`, `${what} ${asText(id)}`, lost(''))
    );
  }
  for (const key of ACCESS_KEYS) {
    settle(`/${key}`, 'Who may use it', lost(''), {
      why: `Set on the base model itself: ${describeAccess(context, model)}. In iHub, an admin sets per group which models it may use.`
    });
  }
  readRest(context, entry, null, settle);
}

function readParams(model, settle) {
  const params = isObject(model.params) ? model.params : {};
  for (const [key, [what, fate, isDefault]] of Object.entries(PARAMS)) {
    if (!(key in params) || params[key] === null || params[key] === '') continue;
    settle(
      `/params/${key}`,
      what,
      isDefault?.(params[key]) ? { outcome: 'info', why: 'Same as in iHub without it.' } : fate
    );
  }
  for (const [key, value] of Object.entries(params.custom_params || {})) {
    settle(
      `/params/custom_params${pointer(key)}`,
      `Own parameter ${key}`,
      lost('Sent to the model as it is. iHub sends no parameters of an app to a model.'),
      { secret: /key|token|secret|password|auth/i.test(key) || isObject(value) }
    );
  }
}

/** Capabilities of the model form. `assistant` is `null` for a base model. */
function readCapabilities(model, settle, claim) {
  const capabilities = isObject(model.meta?.capabilities) ? model.meta.capabilities : {};
  const atStart = listOf(model.meta?.defaultFeatureIds);
  for (const [key, [, what]] of Object.entries(CAPABILITY)) {
    if (!(key in capabilities)) continue;
    if (claim && (!capabilities[key] || atStart.includes(key))) claim(key);
    else {
      settle(
        `/meta/capabilities/${key}`,
        what,
        capabilities[key] ? OPTIONAL_CAPABILITY[key] : SWITCHED_OFF
      );
    }
  }
  if (!claim) settle('/meta/capabilities/file_upload', 'File upload', SWITCHED_OFF);
  if (!claim) {
    // On a base model these describe the model and change no assistant.
    for (const [key, what] of [
      ['vision', 'Pictures in a question'],
      ['citations', DISPLAY.citations[0]],
      ['file_context', DISPLAY.file_context[0]],
      ['status_updates', DISPLAY.status_updates[0]]
    ]) {
      if (typeof capabilities[key] !== 'boolean') continue;
      settle(`/meta/capabilities/${key}`, what, {
        outcome: 'info',
        why: 'Describes the model. An admin sets up models in iHub.'
      });
    }
  }
  for (const [key, [what, on, off]] of Object.entries(DISPLAY)) {
    if (typeof capabilities[key] !== 'boolean') continue;
    settle(`/meta/capabilities/${key}`, what, capabilities[key] ? on : off);
  }
  const builtin = isObject(model.meta?.builtinTools) ? model.meta.builtinTools : {};
  for (const [key, on] of Object.entries(builtin)) {
    if (typeof on !== 'boolean') continue;
    const what = `Built-in tool ${key.replace(/_/g, ' ')}`;
    let fate = lost('The model could use this by itself. The app starts without it.');
    if (!on || capabilities.builtin_tools === false) fate = SWITCHED_OFF;
    else if (Object.hasOwn(CAPABILITY, key) && key in capabilities) {
      fate = { outcome: 'info', why: `See "${CAPABILITY[key][1]}".` };
    } else if (key === 'knowledge') {
      fate = {
        outcome: 'changed',
        why: 'The app searches the files of its own project. It cannot search other knowledge bases a person has access to.'
      };
    }
    settle(`/meta/builtinTools${pointer(key)}`, what, fate);
  }
}

/** What is left of a model: pictures, voices, dates. */
function readRest(context, entry, assistant, settle) {
  const { ledger } = context;
  const { path, model, at, outer } = entry;
  const meta = isObject(model.meta) ? model.meta : {};
  const picture = lost('iHub apps use an icon and a colour. Choose them in the app editor.');
  if (isText(meta.profile_image_url)) {
    settle(
      '/meta/profile_image_url',
      'Picture',
      DEFAULT_PICTURE.test(meta.profile_image_url)
        ? { outcome: 'info', why: 'The standard picture of Open WebUI.' }
        : picture
    );
  }
  for (const where of ['/meta/background_image_url', '/background_image_data']) {
    const value = where.startsWith('/meta')
      ? meta.background_image_url
      : model.background_image_data;
    if (value) settle(where, 'Background picture', lost('An iHub app has no background picture.'));
  }
  const tags = { outcome: 'manual', why: 'iHub sorts apps by category. Choose one for the app.' };
  listOf(meta.tags).forEach((_tag, index) => settle(`/meta/tags/${index}`, 'Tags', tags));
  for (const [key, what] of [
    ['voice', 'Voice'],
    ['tts', 'Voice'],
    ['voice_avatar', 'Speaking figure']
  ]) {
    if (!meta[key] || canonical(meta[key]) === '{}') continue;
    settle(
      `/meta/${key}`,
      what,
      key === 'voice_avatar'
        ? lost('iHub has no speaking figure.')
        : {
            outcome: 'manual',
            why: 'iHub has other voices. Choose one in the voice settings of the app.'
          }
    );
  }
  for (const [key, what] of [
    ['imageModelId', 'Model for pictures'],
    ['videoModelId', 'Model for videos'],
    ['machineId', 'Computer the code runs on']
  ]) {
    if (meta[key]) settle(`/meta/${key}`, what, lost('An iHub app has no field for it.'));
  }
  if (isObject(meta.i18n)) {
    for (const [language, texts] of Object.entries(meta.i18n)) {
      for (const key of Object.keys(isObject(texts) ? texts : {})) {
        settle(`/meta/i18n${pointer(language, key)}`, `Translation into ${language} (${key})`, {
          outcome: 'manual',
          why: 'iHub can hold it, but this import writes one language. Add it in the app editor.'
        });
      }
    }
  }
  if (meta.hidden === true) {
    settle('/meta/hidden', 'Hidden in the list', {
      outcome: 'manual',
      why: 'It was hidden from people. The imported app is visible to everyone who may use it.'
    });
  } else if (meta.hidden === false) settle('/meta/hidden', 'Hidden in the list', SWITCHED_OFF);
  if (assistant === null) {
    settle('/is_active', model.is_active ? 'Switched on' : 'Switched off', {
      outcome: 'info',
      why: 'An admin switches models on in iHub.'
    });
  } else if (model.is_active === false) {
    settle('/is_active', 'Switched off', {
      outcome: 'moved',
      why: 'It was switched off in Open WebUI, and the app is switched off too.'
    });
  } else if ('is_active' in model) {
    settle('/is_active', 'Switched on', {
      outcome: 'info',
      why: 'Every imported app starts switched off. Switch it on when you have checked it.'
    });
  }
  const facts = [
    'id',
    'user_id',
    'version_id',
    'updated_at',
    'created_at',
    'write_access',
    'object',
    'created',
    'owned_by',
    'connection_type',
    'urlIdx'
  ];
  for (const where of outer === undefined ? [at] : [at, outer]) {
    settleKeys(ledger, path, where, assistant, 'Bookkeeping of Open WebUI', facts);
    settleKeys(ledger, path, where, assistant, 'Details of the base model', ['ollama', 'openai']);
    if (listOf(ledger.valueAt(path, `${where}/tags`)).length > 0) {
      ledger.settle(path, `${where}/tags`, { assistant, what: 'Tags', ...tags });
    }
    if (Object.values(ledger.valueAt(path, `${where}/user`) || {}).some(isText)) {
      ledger.settle(path, `${where}/user`, {
        assistant,
        what: 'Owner',
        outcome: 'lost',
        why: 'An iHub app has no owner. The administrators look after it.'
      });
    }
  }
  settle('/base_model_id', 'Base model', { outcome: 'info', why: '' });
}

function readAssistant(context, entry) {
  const { ledger } = context;
  const { path, model, at } = entry;
  const meta = isObject(model.meta) ? model.meta : {};
  const params = isObject(model.params) ? model.params : {};
  const capabilities = isObject(meta.capabilities) ? meta.capabilities : {};
  const taken = new Set(context.assistants.map(({ key }) => key));
  let key = model.id;
  for (let n = 2; taken.has(key); n += 1) key = `${model.id}#${n}`;

  const starters = listOf(meta.suggestion_prompts).map(prompt => ({
    title: [prompt?.title].flat().filter(isText).join(' '),
    text: typeof prompt?.content === 'string' ? prompt.content : ''
  }));
  const assistant = {
    key,
    product: PRODUCT,
    name: isText(model.name) ? model.name : model.id,
    description: meta.description || undefined,
    instructions: typeof params.system === 'string' ? params.system : '',
    starters,
    model: model.base_model_id || model.id,
    temperature: params.temperature ?? undefined,
    capabilities: {},
    files: [],
    links: [],
    actions: [],
    mcpServers: [],
    helpers: [],
    access: describeAccess(context, model),
    enabled: model.is_active !== false,
    placeholders: PLACEHOLDERS,
    ...(isText(params.reasoning_effort) && {
      thinkingLevel: params.reasoning_effort.trim().toLowerCase()
    })
  };
  context.assistants.push(assistant);
  ledger.record(path, entry.outer ?? at, { assistant: key, name: assistant.name });
  const claim = (where, slot, what, more) =>
    ledger.claim(path, at + where, { assistant: key, slot, what, ...more });
  const settle = settler(context, entry, key, null);
  if (!model.base_model_id) {
    ledger.note({
      assistant: key,
      what: 'Not an assistant in Open WebUI',
      outcome: 'changed',
      why: `These are the settings an admin put on the base model ${assistant.name} itself. They applied to everyone who picked that model. Because they hold ${ownContent(model)}, they became an app too. Do not switch it on if you do not need it.`
    });
  }

  // iHub stores both without spaces around them; that is no other text.
  if (isText(model.name)) claim('/name', 'name', 'Name', { expect: model.name.trim() });
  if (isText(meta.description)) {
    claim('/meta/description', 'description', 'Description', { expect: meta.description.trim() });
  }
  if (isText(params.system)) claim('/params/system', 'instructions', 'Instructions');
  claim(model.base_model_id ? '/base_model_id' : '/id', 'model', 'Base model');
  if (typeof params.temperature === 'number' || isText(params.temperature)) {
    claim('/params/temperature', 'temperature', 'Temperature');
  }
  if (assistant.thinkingLevel) {
    claim('/params/reasoning_effort', 'thinkingLevel', 'Reasoning effort');
  }
  starters.forEach((_starter, index) => {
    const slot = `starter:${index}`;
    claim(`/meta/suggestion_prompts/${index}/content`, slot, 'Suggested question');
    // A title is a list of short texts. Anything else stays unclaimed and is reported.
    const title = ledger.valueAt(path, `${at}/meta/suggestion_prompts/${index}/title`);
    if (firstText(...[title].flat()) && [title].flat().every(part => isText(part) || part === '')) {
      claim(`/meta/suggestion_prompts/${index}/title`, slot, 'Suggested question', {
        reference: true
      });
    }
  });
  if (isText(params.system)) {
    notePlaceholders(ledger, params.system, { assistant: key, where: 'the instructions' });
    if (/^@\S+\.\w{1,5}$/.test(params.system.trim())) {
      ledger.note({
        assistant: key,
        what: 'Instructions in another file',
        outcome: 'manual',
        why: `The instructions are only "${params.system.trim()}", which looks like the name of a file. Copy the text of that file into the app.`
      });
    }
  }
  starters.forEach(({ text }) =>
    notePlaceholders(ledger, text, { assistant: key, where: 'a suggested question' })
  );

  let access = false;
  for (const field of ACCESS_KEYS) {
    if (field in model) access = Boolean(claim(`/${field}`, 'access', 'Sharing')) || access;
  }
  if (!access) {
    ledger.note({
      assistant: key,
      what: 'Sharing',
      outcome: 'manual',
      why: `The export does not say who could use this assistant. ${OPEN_ONCE_ON}`
    });
  }

  readParams(model, settle);
  readCapabilities(model, settle, name => {
    const [capability, what] = CAPABILITY[name];
    assistant.capabilities[capability] = Boolean(capabilities[name]);
    claim(`/meta/capabilities/${name}`, `capability:${capability}`, what, { reference: true });
  });
  readUpload(ledger, assistant, capabilities, claim);
  listOf(meta.defaultFeatureIds).forEach((id, index) => {
    if (typeof id !== 'string' || !Object.hasOwn(CAPABILITY, id)) return;
    const [capability, what] = CAPABILITY[id];
    const known = id in capabilities;
    if (!known) assistant.capabilities[capability] = true;
    if (known && !capabilities[id]) {
      settle(`/meta/defaultFeatureIds/${index}`, `${what} on from the start`, SWITCHED_OFF);
    } else {
      claim(`/meta/defaultFeatureIds/${index}`, `capability:${capability}`, what, {
        reference: true
      });
    }
  });

  readModelKnowledge(context, assistant, entry);
  readModelTools(context, assistant, entry, settle, claim);
  readModelFunctions(context, assistant, entry, settle);
  readModelSkills(context, entry, settle);
  listOf(meta.subagents?.model_ids).forEach((id, index) => {
    const name = context.modelNames.get(id) || asText(id);
    const helper = assistant.helpers.length;
    assistant.helpers.push({ name, ...(context.assistantIds.has(id) && { key: id }) });
    claim(`/meta/subagents/model_ids/${index}`, `helper:${helper}`, `Helper ${name}`, {
      reference: true
    });
  });
  readRest(context, entry, key, settle);
}

/** Uploads are allowed unless the form says no; older versions had no switch for it. */
function readUpload(ledger, assistant, capabilities, claim) {
  if (typeof capabilities.vision === 'boolean') {
    assistant.capabilities.imageUpload = capabilities.vision;
    claim('/meta/capabilities/vision', 'capability:imageUpload', 'Pictures in a question', {
      reference: true
    });
  }
  assistant.capabilities.fileUpload = capabilities.file_upload !== false;
  if (typeof capabilities.file_upload === 'boolean') {
    claim('/meta/capabilities/file_upload', 'capability:fileUpload', 'File upload', {
      reference: true
    });
    return;
  }
  ledger.note({
    assistant: assistant.key,
    what: 'File upload',
    outcome: 'moved',
    why: 'The export does not mention it. Open WebUI allows it then, and so does the app.'
  });
}

// ---------------------------------------------------------------------------
// Knowledge of an assistant

function readModelKnowledge(context, assistant, { path, model, at }) {
  const { ledger, bases } = context;
  const allInFull = listOf(model.meta?.knowledge).every(entry => entry?.context === 'full');
  listOf(model.meta?.knowledge).forEach((entry, index) => {
    if (!isObject(entry)) return;
    const here = `${at}/meta/knowledge/${index}`;
    const say = fate => ({ assistant: assistant.key, ...fate });
    const nested = isObject(entry.file) ? entry.file : entry;
    const inPrompt = entry.context === 'full';
    const name = firstText(entry.name, entry.title, fileName(nested)) || 'without a name';
    const nameAt =
      here + pointer(isText(entry.name) ? 'name' : isText(entry.title) ? 'title' : 'filename');

    if (isCollection(entry)) {
      const what = `Knowledge base ${name}`;
      const base = bases.get(entry.id);
      if (base) {
        base.users += 1;
        base.described ||= isText(entry.description);
        base.told ||= ACCESS_KEYS.some(field => field in entry);
      }
      const found = filesOf(context, base) || filesOf(context, listedInEntry(entry, path, here));
      if (found) {
        for (const file of found) {
          attach(context, assistant, file, `File ${file.name} of ${what}`, null, inPrompt);
        }
        ledger.settle(
          path,
          nameAt,
          say({
            what,
            outcome: 'changed',
            why: 'The app gets its own copy of the files. A file that is changed later has to be changed for every app that uses it.'
          })
        );
        if (!base?.listed) {
          ledger.note({
            assistant: assistant.key,
            what: `${what}, number of files`,
            outcome: 'manual',
            why: `${found.length} ${found.length === 1 ? 'file' : 'files'} came with the export. Open WebUI leaves out files it could not read and does not say so. Compare the number.${
              context.unplaced.lists.length > 0
                ? ` These file lists do not say which knowledge base they belong to: ${unplacedNames(context, 'lists')}.`
                : ''
            }`
          });
        }
      } else {
        const missing = {
          name,
          missing: true,
          why: whyNoFiles(context)
        };
        attach(context, assistant, missing, what, { path, at: nameAt }, inPrompt);
      }
      settleAccess(context, assistant.key, path, here, entry, what);
      for (const file of ['files', 'data'])
        settleListed(ledger, path, `${here}/${file}`, assistant);
    } else {
      const fileId = entry.id || nested.id;
      const known = context.of('file').find(({ value }) => value.id === fileId);
      const content = nested.data?.content ? nested : known?.value;
      const found = locate(context, {
        id: fileId,
        name,
        // Its text can be in the ZIP of a knowledge base that has the same file.
        baseId: context.basesOfFile(fileId).find(({ id }) => context.folders.has(id))?.id,
        content: content?.data?.content,
        contentAt:
          content === nested
            ? { path, at: `${here}${entry.file ? '/file' : ''}/data/content` }
            : known && { path: known.path, at: `${known.at}/data/content` }
      });
      attach(context, assistant, found, `File ${name}`, { path, at: nameAt }, inPrompt);
      if (entry.file) {
        settleFileRecord(ledger, path, `${here}/file`, assistant.key);
        settleKeys(ledger, path, `${here}/file`, assistant.key, 'Bookkeeping of a knowledge file', [
          'filename'
        ]);
      }
      settleFileRecord(ledger, path, here, assistant.key);
    }
    if (inPrompt) {
      ledger.settle(
        path,
        `${here}/context`,
        say({
          what: `Whole text of ${name} in every question`,
          ...(allInFull
            ? { outcome: 'moved', why: 'The app puts the whole files into the prompt too.' }
            : {
                outcome: 'changed',
                why: 'Open WebUI gave the model the whole text of this one and searched the others. iHub treats all files of the app alike: the whole text when it is short enough, else the parts that fit the question.'
              })
        })
      );
    } else {
      settleKeys(ledger, path, here, assistant.key, 'Bookkeeping of the knowledge', ['context']);
    }
    ledger.settle(
      path,
      `${here}/description`,
      say({
        what: `Description of ${name}`,
        ...lost(NO_DESCRIPTION)
      })
    );
    settleKeys(ledger, path, here, assistant.key, 'Bookkeeping of the knowledge', [
      'id',
      'type',
      'user_id',
      'created_at',
      'updated_at',
      'write_access',
      'file_count',
      'collection_name',
      'collection_names',
      'legacy',
      'status',
      'user',
      'filename',
      'title',
      'name'
    ]);
  });
}

const unplacedNames = (context, kind) =>
  [...new Set(context.unplaced[kind].map(({ path }) => path))].join(', ');

/** Why an assistant gets no files of a knowledge base it uses. */
function whyNoFiles(context) {
  const unplaced = [unplacedNames(context, 'lists'), unplacedNames(context, 'archives')]
    .filter(Boolean)
    .join(', ');
  if (unplaced) {
    return `No file in this upload says that it belongs to this knowledge base. It can be one of these, which name none: ${unplaced}. If so, give that file the name of the knowledge base and import again.`;
  }
  return 'The upload only names this knowledge base. An admin can export it in Open WebUI (Workspace → Knowledge). Add that ZIP file here, with its name unchanged, and import again.';
}

/** Older versions keep the list of files inside the entry of the assistant. */
function listedInEntry(entry, path, at) {
  const listed = listOf(entry.files)
    .map((file, index) => ({ path, at: `${at}/files/${index}`, file }))
    .filter(({ file }) => isObject(file) && typeof file.id === 'string');
  return listed.length > 0 ? { id: entry.id, listed } : null;
}

function settleListed(ledger, path, at, assistant) {
  const list = ledger.valueAt(path, at);
  if (Array.isArray(list)) {
    list.forEach((file, index) => {
      if (!isObject(file)) return;
      settleFileRecord(ledger, path, `${at}/${index}`, assistant.key);
      settleKeys(ledger, path, `${at}/${index}`, assistant.key, 'Name of a knowledge file', [
        'filename',
        'name'
      ]);
    });
  } else if (isObject(list)) {
    settleKeys(ledger, path, at, assistant.key, 'IDs of the knowledge files', ['file_ids']);
  }
}

function settleAccess(context, assistant, path, at, value, what) {
  const before = describeAccess(context, value);
  for (const key of ACCESS_KEYS) {
    context.ledger.settle(path, at + pointer(key), {
      assistant,
      what: `Who could read ${what}`,
      outcome: 'manual',
      why: `In iHub, everyone who may use the app can ask about its files. Before: ${before}.`
    });
  }
}

/** Knowledge bases and file lists of their own files (API only). */
function readKnowledgeRecords(context) {
  const { ledger, bases } = context;
  for (const { path, value, at } of context.of('knowledge')) {
    const what = `Knowledge base ${value.name}`;
    const { users, described } = bases.get(value.id);
    const unused = lost('No assistant in this export uses it, so its files are not moved.');
    ledger.settle(path, `${at}/name`, {
      what,
      ...(users > 0 ? { outcome: 'info', why: 'See the assistants that use it.' } : unused)
    });
    ledger.settle(path, `${at}/description`, {
      what: `${what}, description`,
      ...(described
        ? { outcome: 'info', why: 'See the assistants that use it.' }
        : users > 0
          ? lost(NO_DESCRIPTION)
          : unused)
    });
    settleAccess(context, null, path, at, value, what);
    settleListed(ledger, path, `${at}/files`, { key: null });
    settleListed(ledger, path, `${at}/data`, { key: null });
    settleKeys(ledger, path, at, null, 'Bookkeeping of the knowledge', [
      'id',
      'user_id',
      'created_at',
      'updated_at',
      'write_access',
      'file_count',
      'user'
    ]);
    if (users > 0 && !bases.get(value.id).listed && count(value.file_count) > 0) {
      const held = filesOf(context, bases.get(value.id))?.length || 0;
      if (held > 0 && held < value.file_count) {
        ledger.note({
          what: `${what}, missing files`,
          why: `It has ${value.file_count} files, the export holds ${held}. Open WebUI leaves out files it could not read.`
        });
      }
    }
  }
  const folderNames = readFolders(context);
  for (const { path, value, at } of context.of('file')) {
    const why = whyNoFile(context, path, value);
    const fate =
      why === '' ? { outcome: 'info', why: 'See the assistants that use it.' } : lost(why);
    ledger.settle(path, `${at}/filename`, { what: `File ${value.filename}`, ...fate });
    ledger.settle(path, `${at}/data/content`, {
      what: `Text of ${value.filename}`,
      ...(why === '' ? { outcome: 'info', why: 'The original file was used instead.' } : fate)
    });
    const folder = firstText(value.directory_path, folderNames.get(value.directory_id));
    for (const key of ['directory_path', 'directory_id']) {
      if (!value[key]) continue;
      ledger.settle(path, at + pointer(key), {
        what: `Folder of ${value.filename}`,
        ...lost(
          folder
            ? `It was in the folder ${folder}. ${NO_FOLDERS}`
            : `It was in a folder that the upload names only by this ID. ${NO_FOLDERS}`
        )
      });
    }
    settleFileRecord(ledger, path, at, null);
  }
}

const NO_FOLDERS = 'The files of an iHub project are in one list, without folders.';

/** The folders of knowledge bases. Returns folder ID → its name with the folders above it. */
function readFolders(context) {
  const { ledger, bases } = context;
  const folders = new Map(context.of('folder').map(({ value }) => [value.id, value]));
  const names = new Map();
  for (const [id] of folders) {
    const parts = [];
    const seen = new Set();
    for (let folder = folders.get(id); folder && !seen.has(folder);) {
      seen.add(folder);
      parts.unshift(folder.name);
      folder = folders.get(folder.parent_id);
    }
    names.set(id, parts.join('/'));
  }
  for (const { path, value, at } of context.of('folder')) {
    const base = bases.get(value.knowledge_id)?.name;
    ledger.settle(path, `${at}/name`, {
      what: `Folder ${names.get(value.id)} of ${base ? `the knowledge base ${base}` : 'a knowledge base this upload does not name'}`,
      ...lost(NO_FOLDERS)
    });
    settleKeys(ledger, path, at, null, `Bookkeeping of the folder ${names.get(value.id)}`, [
      'id',
      'knowledge_id',
      'parent_id',
      'user_id',
      'created_at',
      'updated_at'
    ]);
  }
  return names;
}

/** Why no assistant got the file of a record, or `''` when one did. */
function whyNoFile(context, path, value) {
  const { assistants, bases, foreignLists, unplaced } = context;
  const holders = [...bases.values()].filter(({ listed }) =>
    listed?.some(({ file }) => file.id === value.id)
  );
  const direct = context
    .of('model')
    .some(({ value: model }) =>
      listOf((model.info || model).meta?.knowledge).some(
        entry => entry?.id === value.id || entry?.file?.id === value.id
      )
    );
  if (direct || holders.some(({ users }) => users > 0)) return '';
  if (holders.length > 0) {
    return `No assistant in this export uses its knowledge base ${holders.map(({ name }) => name).join(', ')}, so it is not moved.`;
  }
  if (foreignLists.some(list => list.path === path)) {
    return 'No assistant in this export uses its knowledge base, which the upload names only by ID. So it is not moved.';
  }
  if (assistants.some(({ files }) => files.some(file => file.name === value.filename))) return '';
  if (unplaced.lists.some(list => list.path === path)) {
    return `Nothing in the upload tells which knowledge base this file list belongs to, so its files went to no assistant. ${NAME_IT}`;
  }
  return 'No assistant in this export uses it, as far as the export tells, so it is not moved.';
}

/** Files that belong to nothing. A file that is no known part of an export stays unrecognised. */
function readOtherFiles(context) {
  const { files, ledger, used } = context;
  const skillFolders = files.paths
    .filter(path => /(^|\/)SKILL\.md$/i.test(path) && !used.has(path))
    .map(path => path.slice(0, path.lastIndexOf('/') + 1))
    .filter(Boolean);
  for (const path of files.paths) {
    if (used.has(path)) continue;
    const name = baseName(path);
    const skill = skillFolders.find(folder => path.startsWith(folder));
    if (skill !== undefined) {
      const folder = skill.split('/').slice(-2, -1)[0] || name;
      ledger.addFile(path, files.bytes(path));
      ledger.settle(path, '', { what: `Skill ${folder}`, outcome: 'manual', why: SKILL_WHY });
      continue;
    }
    ledger.addFile(path, files.bytes(path));
    const fate = fateOfFile(context, path);
    if (fate) ledger.settle(path, '', { what: `File ${name}`, ...fate });
  }
}

/** Why a file of the upload went to no assistant, or `undefined` when it is no part of an export. */
function fateOfFile(context, path) {
  const problem = context.replaced?.get(path);
  if (problem) {
    return {
      outcome: 'changed',
      why: `The text Open WebUI read from it was used instead, because iHub cannot use the file itself: ${problem}`
    };
  }
  const known = [...context.folders].find(([, list]) => list.includes(path));
  if (known) {
    const base = context.bases.get(known[0]);
    return base.users > 0
      ? {
          what: `File ${baseName(path)}, second copy`,
          outcome: 'info',
          why: 'A better copy of the same file was used.'
        }
      : lost(`No assistant in this export uses its knowledge base ${base.name}.`);
  }
  const archive = context.unplaced.archives.find(({ paths }) => paths.includes(path));
  if (archive) {
    return lost(
      `Nothing in the upload tells which knowledge base ${archive.path} belongs to. ${NAME_IT}`
    );
  }
  const id = STORED.exec(baseName(path))?.[1];
  if (!id) return undefined;
  const [base] = context.basesOfFile(id);
  if (base) {
    return lost(
      base.users > 0
        ? `It belongs to the knowledge base ${base.name}, but another file was used in its place.`
        : `No assistant in this export uses its knowledge base ${base.name}.`
    );
  }
  const lists = context.unplaced.lists.filter(({ records }) =>
    records.some(({ value }) => value.id === id)
  );
  if (lists.length > 0) {
    return lost(
      `It is in the file list ${lists.map(list => list.path).join(', ')}, and nothing tells which knowledge base that list belongs to. ${NAME_IT}`
    );
  }
  const open = [...context.bases.values()].filter(({ users, listed }) => users > 0 && !listed);
  return lost(
    open.length > 0
      ? `Nothing in the upload tells which knowledge base it belongs to. It can be ${open.map(({ name: title }) => title).join(' or ')}. Add the file list of that knowledge base (/api/v1/knowledge/{id}/files), named like the knowledge base, and import again.`
      : 'No assistant in this export uses this file, as far as the export tells.'
  );
}

// ---------------------------------------------------------------------------
// Tools, functions, skills

const cut = (text, length) =>
  text.length > length ? `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text;
const sentence = text => {
  const line = asText(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return line && !/[.!?]$/.test(line) ? `${line}.` : line;
};

/** What a tool did, in the words of its author: never more than its texts say. */
function describeCode(value) {
  const about = sentence(value.meta?.description || value.meta?.manifest?.description);
  const specs = listOf(value.specs)
    .filter(isObject)
    .map(({ name, description }) => {
      const text = sentence(description).replace(/\.$/, '');
      return text ? `${asText(name)} (${cut(text, 120)})` : asText(name);
    });
  return [
    about && about !== sentence(value.name) ? `It says about itself: ${cut(about, 300)}` : '',
    specs.length > 0 ? `Functions: ${specs.join('; ')}.` : ''
  ]
    .filter(Boolean)
    .join(' ');
}

/** The names of the settings a Python tool declares; their values are not in its code. */
function settingsOf(source) {
  const names = [];
  let inside = null;
  for (const line of asText(source || '').split('\n')) {
    if (!line.trim()) continue;
    const depth = line.length - line.trimStart().length;
    if (inside !== null && depth <= inside) inside = null;
    if (/^\s*class (User)?Valves\b/.test(line)) inside = depth;
    else if (inside !== null) {
      const field = /^\s+([A-Za-z]\w*)\s*:\s*[A-Za-z]/.exec(line);
      if (field) names.push(field[1]);
    }
  }
  return [...new Set(names)];
}

const REBUILD =
  'Rebuild it as an integration in iHub, or run it as an MCP server and connect that.';

function readModelTools(context, assistant, { model }, settle, claim) {
  const tools = new Map(context.of('tool').map(({ value }) => [value.id, value]));
  listOf(model.meta?.toolIds).forEach((id, index) => {
    const where = `/meta/toolIds/${index}`;
    const server = /^(?:direct_)?server:(?:(mcp|openapi):)?(.+)$/.exec(asText(id));
    if (server) {
      readServer(context, assistant, where, server, settle, claim);
      return;
    }
    const tool = tools.get(id);
    settle(
      where,
      `Tool ${firstText(tool?.name) || asText(id)}`,
      lost(
        [
          'Python code that runs only inside Open WebUI.',
          tool ? describeCode(tool) : 'Its code is not in this export.',
          REBUILD
        ]
          .filter(Boolean)
          .join(' ')
      )
    );
  });
}

function readServer(context, assistant, where, [, kind, id], settle, claim) {
  const found = context.servers.find(
    ({ id: own, copyOf, type }) => own === id && !copyOf && (!kind || kind === type)
  );
  const name = found?.name || id;
  const noun = kind === 'mcp' || found?.type === 'mcp' ? 'MCP server' : 'Tool server';
  const isMcp = noun === 'MCP server';
  if (!found) {
    settle(where, `${noun} ${name}`, {
      outcome: 'manual',
      why: isMcp
        ? `The upload holds only its name. ${WHERE_SERVERS} Connect it in iHub as an integration and add it to the app.`
        : `The upload does not hold its address and API description. ${WHERE_SERVERS} Load it in iHub as an integration and add it to the app.`
    });
    return;
  }
  found.users += 1;
  const { server } = found;
  const address = bareAddress(server.url);
  if (found.off) {
    settle(where, `${noun} ${name}`, {
      outcome: 'changed',
      why: `The connection was switched off in Open WebUI, so the assistant could not use it. The app does not have it either.${address ? ` Its address was ${address}.` : ''}`
    });
    return;
  }
  if (address !== asText(server.url ?? '')) {
    context.ledger.note({
      assistant: assistant.key,
      what: `Address of ${name}`,
      outcome: 'manual',
      why: 'It held parameters or a user name, which can be a password. They were left out: enter them in iHub if the server needs them.'
    });
  }
  const headers = headersOf(context, server);
  const auth = serverAuth(server, headers);
  const allowed = allowListOf(server);
  const extra = headers.filter(header => header !== auth.header);
  const tell = [
    extra.length > 0 &&
      `Open WebUI also sent ${extra.length === 1 ? 'the header' : 'the headers'} ${extra.join(', ')}. Check whether the server needs ${extra.length === 1 ? 'it' : 'them'}.`
  ];
  if (isMcp && address) {
    if (allowed.length > 0) {
      tell.unshift(
        `Open WebUI offered only some of its actions: ${allowed.join(', ')}. Pick the same.`
      );
    }
    if (auth.type !== 'none') tell.unshift(`${signInName(server.auth_type)} was its sign-in.`);
    const index = assistant.mcpServers.length;
    const why = tell.filter(Boolean).join(' ');
    assistant.mcpServers.push({ name, url: address, auth, ...(why && { why }) });
    claim(where, `mcp:${index}`, `MCP server ${name}`, { reference: true });
    return;
  }
  const spec = specOf(context, server);
  if (!isMcp && spec) {
    const { document, left } = narrow(spec, address, allowed);
    found.filtered = allowed.length > 0;
    if (left.length > 0) {
      tell.unshift(
        `Open WebUI held back these functions, and they were left out: ${left.join(', ')}.`
      );
    }
    if (canonical(document.servers) !== canonical(spec.servers)) {
      tell.unshift(`Calls go to ${address}, the address set in Open WebUI.`);
    }
    const index = assistant.actions.length;
    const why = tell.filter(Boolean).join(' ');
    assistant.actions.push({
      name,
      openapi: document,
      auth,
      // Open WebUI runs the tools of a server without asking, unless the assistant says so.
      asksFirst: false,
      ...(why && { why })
    });
    claim(where, `action:${index}`, `Tool server ${name}`, { reference: true });
    context.ledger.note({
      assistant: assistant.key,
      slot: `action:${index}:auth`,
      what: `Sign-in of ${name}${auth.type === 'none' ? '' : ` (${signInName(server.auth_type)})`}`,
      ...authResult(auth)
    });
    return;
  }
  const place = /^https?:/i.test(asText(server.path ?? ''))
    ? bareAddress(server.path)
    : [address.replace(/\/+$/, ''), bareAddress(server.path).replace(/^\/+/, '')]
        .filter(Boolean)
        .join('/');
  settle(where, `${noun} ${name}`, {
    outcome: 'manual',
    why: [
      address
        ? `Open WebUI loaded its API description from ${place}, so it is not in the upload. Load it in iHub from there as an integration and add it to the app.`
        : `The upload names no address for it. ${WHERE_SERVERS}`,
      allowed.length > 0 && `Only some of its functions were offered: ${allowed.join(', ')}.`,
      auth.type !== 'none' && `${signInName(server.auth_type)} was its sign-in.`,
      ...tell
    ]
      .filter(Boolean)
      .join(' ')
  });
}

const WHERE_SERVERS =
  'An admin finds its settings in Open WebUI under Admin Panel → Settings → External Tools.';

const SIGN_IN_NAMES = {
  bearer: 'A key (Bearer)',
  session: 'The Open WebUI session of the person',
  system_oauth: 'The company sign-in of the person',
  'oauth_2.1': 'OAuth 2.1',
  'oauth_2.1_static': 'OAuth 2.1 with a fixed client'
};
const signInName = (type = 'bearer') =>
  Object.hasOwn(SIGN_IN_NAMES, asText(type)) ? SIGN_IN_NAMES[type] : `"${asText(type)}"`;

/** How a connection signed in. Without a type Open WebUI sends the key. */
function serverAuth({ auth_type: type, key }, headers) {
  if (type === undefined) return { type: isText(key) ? 'bearer' : 'unknown' };
  if (type === 'bearer') return { type: 'bearer' };
  if (type === 'none' || type === null || type === '') {
    if (headers.length === 0) return { type: 'none' };
    return headers.length === 1 ? { type: 'header', header: headers[0] } : { type: 'unknown' };
  }
  if (typeof type === 'string' && /^(session|system_oauth|oauth)/.test(type)) {
    return { type: 'oauth-user' };
  }
  return { type: 'unknown' };
}

/** The API description that stands in the connection itself, or `null`. */
function specOf(context, { spec }) {
  let found = spec;
  if (isText(spec)) {
    try {
      found = context.files.parseYaml(spec);
    } catch {
      return null;
    }
  }
  return isObject(found) && isObject(found.paths) ? found : null;
}

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/**
 * An API description as Open WebUI used it: every call goes to the address of
 * the connection, and functions it held back are not there.
 */
function narrow(spec, address, allowed) {
  const document = JSON.parse(JSON.stringify(spec));
  const left = [];
  if (address) {
    const [first, ...others] = listOf(document.servers);
    if (others.length > 0 || first?.url !== address) document.servers = [{ url: address }];
  }
  for (const [path, item] of Object.entries(document.paths)) {
    if (!isObject(item)) continue;
    if (address) delete item.servers;
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!isObject(operation)) continue;
      if (address) delete operation.servers;
      const name = asText(operation.operationId ?? '');
      if (allowed.length === 0 || isAllowed(name, allowed)) continue;
      left.push(name || `${method.toUpperCase()} ${path}`);
      delete item[method];
    }
  }
  return { document, left };
}

/** A function in the words of the report. */
function describeFunction(value) {
  const source = asText(value.content || '');
  const about = describeCode(value);
  if (value.type === 'filter') {
    const parts = [
      /\bdef inlet\b/.test(source) && 'every question before the model saw it',
      /\bdef (outlet|stream)\b/.test(source) && 'every answer before people saw it'
    ].filter(Boolean);
    return {
      noun: 'Filter',
      why: [
        `Python code that could change ${parts.join(' and ') || 'questions and answers'}. Answers can differ without it.`,
        about,
        'iHub does not run it. Check what it protected or added before people switch.'
      ]
        .filter(Boolean)
        .join(' ')
    };
  }
  if (value.type === 'pipe') {
    return {
      noun: 'Pipe',
      why: [
        'Python code that answers in place of a model. iHub does not run it.',
        about,
        'An assistant built on it needs another model.'
      ]
        .filter(Boolean)
        .join(' ')
    };
  }
  return {
    noun: value.type === 'action' ? 'Button' : 'Function',
    why: [
      value.type === 'action'
        ? 'A button under each answer that ran Python code. iHub has no such buttons.'
        : 'Python code that runs only inside Open WebUI.',
      about
    ]
      .filter(Boolean)
      .join(' ')
  };
}

function readModelFunctions(context, assistant, { model }, settle) {
  const functions = new Map(context.of('function').map(({ value }) => [value.id, value]));
  const fate = (id, noun, missing) => {
    const value = functions.get(id);
    if (!value)
      return [`${noun} ${asText(id)}`, lost(`${missing} Its code is not in this export.`)];
    const told = describeFunction(value);
    return [
      `${told.noun} ${firstText(value.name, value.id)}`,
      value.is_active === false ? SWITCHED_OFF : lost(told.why)
    ];
  };
  const filters = [
    ...new Set([...listOf(model.meta?.filterIds), ...listOf(model.meta?.defaultFilterIds)])
  ];
  for (const key of ['filterIds', 'defaultFilterIds']) {
    listOf(model.meta?.[key]).forEach((id, index) =>
      settle(
        `/meta/${key}/${index}`,
        ...fate(
          id,
          'Filter',
          'Python code that could change every question and answer. Answers can differ without it.'
        )
      )
    );
  }
  listOf(model.meta?.actionIds).forEach((id, index) =>
    settle(
      `/meta/actionIds/${index}`,
      ...fate(id, 'Button', 'A button under each answer. iHub has no such buttons.')
    )
  );
  for (const { value } of context.of('function')) {
    if (value.type === 'filter' && value.is_global && value.is_active !== false) {
      if (filters.includes(value.id)) continue;
      const { why } = describeFunction(value);
      context.ledger.note({
        assistant: assistant.key,
        what: `Filter ${firstText(value.name, value.id)} (for all assistants)`,
        why
      });
    }
    const base = asText(model.base_model_id || '');
    if (value.type === 'pipe' && (base === value.id || base.startsWith(`${value.id}.`))) {
      context.ledger.note({
        assistant: assistant.key,
        what: `Built on the pipe ${firstText(value.name, value.id)}`,
        why: 'This assistant did not talk to a model but to Python code inside Open WebUI, which iHub does not run. Its answers will differ.'
      });
    }
  }
}

const SKILL_WHY =
  'iHub reads skills in the same format. Import it under Admin → Skills and add it to the apps that need it.';

function readModelSkills(context, { model }, settle) {
  const skills = new Map(context.of('skill').map(({ value }) => [value.id, value]));
  listOf(model.meta?.skillIds).forEach((id, index) => {
    const skill = skills.get(id);
    settle(`/meta/skillIds/${index}`, `Skill ${firstText(skill?.name) || asText(id)}`, {
      outcome: 'manual',
      why: skill
        ? `The app starts without this skill. ${SKILL_WHY}`
        : 'Its text is not in this export. Export it in Open WebUI (Workspace → Skills), import it in iHub under Admin → Skills and add it to the app.'
    });
  });
}

/** Whose assistants use a tool or function, as a sentence. */
function usersOf(context, key, id) {
  const names = context
    .of('model')
    .map(({ value }) => value.info || value)
    .filter(model => listOf(model.meta?.[key]).includes(id))
    .map(model => firstText(model.name, model.id));
  return names.length > 0
    ? `Used by ${names.join(', ')}.`
    : 'No assistant in this export has it switched on.';
}

/** A record of code: one line in the report, however many fields it has. */
function settleCode(context, { path, value, at }, what, fate) {
  const { ledger } = context;
  const meta = isObject(value.meta) ? value.meta : {};
  const noCode = !isText(value.content) && fate.outcome === 'lost';
  const why = noCode ? `${fate.why} The export names it but does not hold its code.` : fate.why;
  const settle = (where, more) => ledger.settle(path, at + where, { what, ...fate, why, ...more });
  settle('/name');
  settle('/type');
  settle('/meta');
  settle('/specs');
  for (const key of ACCESS_KEYS) {
    ledger.settle(path, at + pointer(key), {
      what: `${what}, who could use it`,
      outcome: fate.outcome === 'info' ? 'info' : 'manual',
      why: `Before: ${describeAccess(context, value)}. Keep it in mind if you rebuild it.`
    });
  }
  // The code can hold a password somebody typed into it.
  settle('/content', { secret: true });
  settle('/valves', { secret: true });
  settle('/is_active');
  settle('/is_global');
  settleKeys(ledger, path, at, null, 'Bookkeeping of Open WebUI', [
    'id',
    'user_id',
    'version_id',
    'updated_at',
    'created_at',
    'user',
    'write_access',
    'has_user_valves'
  ]);
  const settings = settingsOf(value.content);
  const given = Object.keys(isObject(value.valves) ? value.valves : {});
  const files = context
    .of('valves')
    .filter(record => baseName(record.path).includes(value.id))
    .flatMap(record => Object.keys(record.value));
  if (fate.outcome !== 'info' && (settings.length > 0 || given.length > 0)) {
    const held = given.length > 0 || files.length > 0;
    ledger.note({
      what: `${what}, settings`,
      outcome: 'manual',
      why: `It had these settings: ${[...new Set([...settings, ...given])].join(', ')}. ${
        held
          ? 'Their values are in the export but not shown here, because they can hold passwords.'
          : 'Exports do not hold their values. Write them down in Open WebUI before you switch it off.'
      }${meta.has_user_valves ? ' People could also have settings of their own.' : ''}`
    });
  }
}

function readTool(context, record) {
  const { value } = record;
  settleCode(
    context,
    record,
    `Tool ${firstText(value.name, value.id)} (code)`,
    value.is_active === false
      ? SWITCHED_OFF
      : lost(
          [
            'Python code that runs only inside Open WebUI. It was not run or converted.',
            describeCode(value),
            usersOf(context, 'toolIds', value.id),
            REBUILD
          ]
            .filter(Boolean)
            .join(' ')
        )
  );
}

function readFunction(context, record) {
  const { value } = record;
  const { noun, why } = describeFunction(value);
  let reach = '';
  if (value.type === 'filter' && value.is_global) reach = 'It worked for all assistants.';
  else if (value.type === 'filter') reach = usersOf(context, 'filterIds', value.id);
  else if (value.type === 'action') {
    reach = value.is_global
      ? 'It was there for all assistants.'
      : usersOf(context, 'actionIds', value.id);
  }
  settleCode(
    context,
    record,
    `${noun} ${firstText(value.name, value.id)} (code)`,
    value.is_active === false ? SWITCHED_OFF : lost([why, reach].filter(Boolean).join(' '))
  );
}

function readSkill(context, { path, value, at }) {
  const { ledger } = context;
  const fate =
    value.is_active === false
      ? SWITCHED_OFF
      : {
          outcome: 'manual',
          why: 'iHub reads skills in the same format. Export this one from Open WebUI as a ZIP file, import it under Admin → Skills and add it to the apps that need it.'
        };
  const what = `Skill ${value.name}`;
  for (const key of ['name', 'description', 'content', 'files', 'meta', 'is_active']) {
    ledger.settle(path, at + pointer(key), { what, ...fate });
  }
  for (const key of ACCESS_KEYS) {
    ledger.settle(path, at + pointer(key), {
      what: `${what}, who could use it`,
      outcome: fate.outcome === 'info' ? 'info' : 'manual',
      why: `Before: ${describeAccess(context, value)}. In iHub, set per group which skills it may use.`
    });
  }
  settleKeys(ledger, path, at, null, 'Bookkeeping of Open WebUI', [
    'id',
    'user_id',
    'updated_at',
    'created_at',
    'user',
    'write_access'
  ]);
}

function readGroup(context, { path, value, at }) {
  const { ledger } = context;
  const what = `Group ${value.name}`;
  const fate = {
    outcome: 'manual',
    why: 'iHub takes groups from your sign-in system. Set up this group there or in iHub, and choose its apps.'
  };
  for (const key of ['name', 'description', 'member_count', 'permissions', 'data']) {
    ledger.settle(path, at + pointer(key), { what, ...fate });
  }
  const members = [
    ...listOf(value.user_ids),
    ...context
      .of('person')
      .filter(person => listOf(person.value.group_ids).includes(value.id))
      .map(person => person.value.id)
  ];
  ledger.settle(path, `${at}/user_ids`, {
    what: `${what}, members`,
    ...fate,
    why: `Members: ${whoIs(context, [], members) || 'none'}. ${fate.why}`
  });
  settleKeys(ledger, path, at, null, 'Bookkeeping of Open WebUI', [
    'id',
    'parent_group_id',
    'user_id',
    'created_at',
    'updated_at'
  ]);
}

/** An account. iHub takes people from the sign-in system; only what they typed in themselves is lost. */
function readPerson(context, { path, value, at }) {
  const { ledger } = context;
  const what = `Person ${value.name}`;
  settleKeys(
    ledger,
    path,
    at,
    null,
    what,
    ['name', 'email', 'username', 'role', 'group_ids', 'groups', 'is_active'],
    'iHub takes people and their groups from your sign-in system.'
  );
  settleKeys(ledger, path, at, null, `${what}, bookkeeping of Open WebUI`, [
    'id',
    'profile_image_url',
    'presence_state',
    'status_emoji',
    'status_message',
    'status_expires_at',
    'last_active_at',
    'updated_at',
    'created_at'
  ]);
  for (const key of Object.keys(value)) {
    ledger.settle(path, at + pointer(key), {
      what: `${what}, ${key}`,
      ...lost('Personal settings of Open WebUI are not moved. Values are not shown here.'),
      secret: true
    });
  }
}

// ---------------------------------------------------------------------------
// Prompts and placeholders

function promptName(value) {
  const title = firstText(value.name, value.title);
  return `Prompt ${value.command.replace(/^\/?/, '/')}${title ? ` (${title})` : ''}`;
}

function readPrompt(context, { path, value, at }) {
  const { ledger } = context;
  const what = promptName(value);
  const fate =
    value.is_active === false
      ? SWITCHED_OFF
      : {
          outcome: 'manual',
          why: `A saved prompt for everyone, not part of an assistant. iHub has a prompt library, but this import does not fill it. Copy it to Admin → Prompts. Before, it was open to: ${describeAccess(context, value) || 'not stated'}.`
        };
  for (const key of [
    'content',
    'command',
    'name',
    'title',
    'meta',
    'data',
    'tags',
    'is_active',
    ...ACCESS_KEYS
  ]) {
    if (key in value) ledger.settle(path, at + pointer(key), { what, ...fate });
  }
  settleKeys(ledger, path, at, null, 'Bookkeeping of Open WebUI', [
    'id',
    'user_id',
    'timestamp',
    'version_id',
    'created_at',
    'updated_at',
    'user',
    'write_access'
  ]);
  if (value.is_active !== false) {
    notePlaceholders(ledger, value.content, { assistant: null, where: what, isPrompt: true });
  }
}

/** Placeholders Open WebUI fills in, and what iHub calls them. The dates look the same in both. */
const PLACEHOLDERS = {
  CURRENT_DATE: '{{date_iso}}',
  CURRENT_TIME: '{{time}}',
  CURRENT_DATETIME: '{{date_iso}} {{time}}',
  CURRENT_WEEKDAY: '{{day_of_week}}',
  CURRENT_TIMEZONE: '{{timezone}}',
  USER_NAME: '{{user_name}}',
  USER_EMAIL: '{{user_email}}',
  USER_LOCATION: '{{location}}',
  USER_LANGUAGE: '{{locale}}'
};

/** A line for every placeholder iHub does not fill, with what to write instead. */
function notePlaceholders(ledger, text, { assistant, where, isPrompt = false }) {
  const seen = new Set();
  for (const [placeholder, inner] of text.matchAll(/\{\{([^\n]*?)\}\}/g)) {
    if (seen.has(placeholder)) continue;
    seen.add(placeholder);
    const name = inner.split('|')[0].trim();
    if (!name) continue;
    if (BUILTIN_AUTO_VARIABLES.includes(inner)) {
      // In an assistant's texts, `toIhub` says so.
      if (!isPrompt) continue;
      ledger.note({
        assistant,
        what: `Placeholder ${placeholder}`,
        outcome: 'changed',
        why: `It is in ${where}. Open WebUI left this text as it is; iHub fills in a value.`
      });
      continue;
    }
    const mine =
      ihubPlaceholder(name, PLACEHOLDERS) || (isPrompt && name === 'CLIPBOARD' && '{{content}}');
    // `toIhub` replaces it in the texts it moves. A saved prompt is not moved.
    if (mine && !isPrompt && !inner.includes('|')) continue;
    let advice;
    if (mine) advice = `Change it to ${mine}.`;
    else if (isPrompt) {
      advice = `Change it to {{${name.replace(/[^\w-]+/g, '_')}}} and describe the field in the prompt.`;
    } else if (/^[A-Z_]+$/.test(name)) advice = 'iHub has no such value. Remove it or reword it.';
    else advice = 'Remove it, or make it an input field of the app.';
    ledger.note({
      assistant,
      what: `Placeholder ${cut(placeholder, 80)}`,
      outcome: 'manual',
      why: `It is in ${where}, and iHub does not fill it in. ${advice}`
    });
  }
}

// ---------------------------------------------------------------------------
// What no export shows

function noteGaps(context, models) {
  const { ledger } = context;
  for (const { path, value } of context.of('valves')) {
    const owner = [...context.of('tool'), ...context.of('function')].find(record =>
      baseName(path).includes(record.value.id)
    );
    for (const key of Object.keys(value)) {
      ledger.settle(path, pointer(key), {
        what: `Setting ${key} of ${owner ? firstText(owner.value.name, owner.value.id) : 'a tool'}`,
        outcome: 'lost',
        why: 'It belongs to Python code that is not moved. Enter it again if you rebuild the tool.',
        secret: true
      });
    }
  }
  noteUnplaced(context);
  noteLeftOut(context);
  if (context.assistants.length === 0) {
    ledger.note({
      what: 'Assistants',
      why:
        models.length > 0
          ? 'These files hold settings of base models, but no assistant. In Open WebUI, assistants are exported under Workspace → Models.'
          : 'These files hold no assistant. In Open WebUI, export the models too (Workspace → Models).'
    });
    return;
  }
  if (context.of('function').length === 0) {
    ledger.note({
      what: 'Filters for all assistants',
      outcome: 'manual',
      why: 'An admin can set up filters that change every question and answer of all assistants. The models export does not mention them. Look under Admin Panel → Functions, or add the functions export here.'
    });
  }
  if (models.every(({ model }) => model.base_model_id)) {
    ledger.note({
      what: 'Settings of base models',
      outcome: 'manual',
      why: 'The models export leaves out what admins set on the base models themselves, such as instructions for people who use no assistant. Look under Admin Panel → Settings → Models.'
    });
  }
}

/** File lists and ZIPs that belong to a knowledge base nobody can name, or that were joined by content. */
function noteUnplaced(context) {
  const { ledger, unplaced } = context;
  for (const { path, records, names } of unplaced.lists) {
    const open = records.filter(record => !record.placed);
    ledger.note({
      file: path,
      record: path,
      what: `File list ${path}`,
      why: `Cannot tell which knowledge base it belongs to: a file list does not say so. It names ${open.length} ${open.length === 1 ? 'file' : 'files'}: ${[...names].join(', ')}. ${NAME_IT}`
    });
  }
  for (const { path, paths } of unplaced.archives) {
    ledger.note({
      file: path,
      record: path,
      what: `ZIP file ${path}`,
      why: `Cannot tell which knowledge base it belongs to: neither its name nor its files say so. It holds ${paths.length} ${paths.length === 1 ? 'file' : 'files'}: ${paths.map(baseName).join(', ')}. ${NAME_IT}`
    });
  }
  for (const { path, base, guess } of context.joinedByContent) {
    ledger.note({
      file: path,
      record: `Knowledge base ${base.name}`,
      what: `${path} belongs to the knowledge base ${base.name}`,
      outcome: 'manual',
      why: `It does not say so. It was taken for this one because it has the same files as ${guess}. Check it.`
    });
  }
}

/** Settings no export button writes, for the servers and knowledge bases the assistants use. */
function noteLeftOut(context) {
  const { ledger } = context;
  const usersOf = new Map();
  const models = context.of('model').map(({ value }) => value.info || value);
  for (const model of models) {
    for (const id of listOf(model.meta?.toolIds)) {
      const server = /^(?:direct_)?server:(?:(?:mcp|openapi):)?(.+)$/.exec(asText(id))?.[1];
      if (!server || context.servers.some(entry => entry.id === server)) continue;
      const names = usersOf.get(server) || new Set();
      usersOf.set(server, names.add(firstText(model.name, model.id)));
    }
  }
  for (const [server, names] of usersOf) {
    ledger.note({
      record: `Tool server ${server}`,
      what: `Tool server ${server}, settings`,
      outcome: 'manual',
      why: `Used by ${[...names].join(', ')}. The export button leaves out its address, kind of sign-in, headers, keys, OAuth client and scope, which functions are allowed, whether it is on, and who may use it. ${WHERE_SERVERS} Write them down before you switch Open WebUI off.`
    });
  }
  const recorded = new Set(context.of('knowledge').map(({ value }) => value.id));
  for (const base of context.bases.values()) {
    if (base.users === 0) continue;
    const listed = Boolean(base.listed);
    if (recorded.has(base.id) && listed) continue;
    const missing = [
      !recorded.has(base.id) && !base.told && 'who may use it',
      !listed && 'its folders'
    ].filter(Boolean);
    if (missing.length === 0) continue;
    ledger.note({
      record: `Knowledge base ${base.name}`,
      what: `Knowledge base ${base.name}, settings`,
      outcome: 'manual',
      why: `The upload does not show ${missing.join(' and ')}. Look under Workspace → Knowledge in Open WebUI before you switch it off.`
    });
  }
}
