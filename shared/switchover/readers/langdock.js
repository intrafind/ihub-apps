// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../messages.js';
import { BUILTIN_AUTO_VARIABLES, extractVariableNames } from '../../promptVariables.js';
import { asText, canonical, fingerprint, leavesOf, plainText, pointer } from '../ledger.js';
import {
  attemptRecord,
  holdsId,
  listed as inWords,
  nameLeftovers,
  nameSpareFile,
  savedName
} from './support.js';

/**
 * Langdock agents, from the answers of Langdock's API saved as JSON files.
 *
 * **Not checked against a real export.** No public sample exists, so this
 * reader follows Langdock's published API description (`openapi.yaml`) field
 * by field. The ZIP file that Langdock's own "Export" makes is not documented
 * at all: a JSON or YAML file in it that uses the API's field names is read,
 * everything else is reported as not recognised.
 *
 * What it reads, in any number of files and under any file name:
 *
 * - `GET /agent/v1/get`: the agents. `GET /agent/v1/list` and
 *   `GET /governance/v1/agents` show which ones are missing.
 * - `GET /knowledge` and `GET /knowledge/{id}/list`: names of the knowledge
 *   files. The list does not say which folder it is of, so the folder's ID or
 *   name should be in the file name.
 * - `GET /integrations/v1/get` and `/{id}`, `/skills/v1`, `/workflows/v1/get`:
 *   what the numbers in an agent stand for.
 * - `GET /agent/v1/evals` and their runs: questions with old answers.
 * - The files themselves. Langdock's API gives out no file contents, and not
 *   even the names of files attached to an agent, so a person downloads them.
 *   Knowledge files are found by name; attached files by a folder named like
 *   the agent, or because there is only one agent.
 *
 * @module shared/switchover/readers/langdock
 */

const PRODUCT = 'langdock';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';
const listOf = value => (Array.isArray(value) ? value : []);
const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  (typeof value === 'object' && Object.keys(value).length === 0);

/** Field names only Langdock's agents have; two of them make an agent. */
const AGENT_FIELDS = [
  'inputType',
  'inputFields',
  'conversationStarters',
  'webSearchEnabled',
  'imageGenerationEnabled',
  'canvasEnabled',
  'extendedThinking',
  'knowledgeFolderIds',
  'skillIds',
  'subAgents',
  'workflowIds',
  'emojiIcon'
];

/** The records of the API, by the fields their descriptions require. The first match counts. */
const RECORD_KINDS = [
  ['governance', v => 'reviewStatus' in v && 'complianceStatus' in v],
  ['listed', v => 'inputType' in v && 'sharedInWorkspace' in v && !('instruction' in v)],
  [
    'agent',
    v =>
      isText(v.name) &&
      AGENT_FIELDS.filter(key => key in v).length >=
        ('instruction' in v || 'instructions' in v ? 2 : 4)
  ],
  ['integration', v => 'authType' in v && 'integrationType' in v],
  ['skill', v => 'slug' in v && 'instructions' in v && Array.isArray(v.integrationIds)],
  ['skillFile', v => isText(v.path) && 'sha256' in v && 'hasScript' in v],
  ['folder', v => isText(v.name) && 'fileCount' in v && 'role' in v],
  ['file', v => isText(v.name) && 'mimeType' in v && 'syncStatus' in v],
  [
    'workflow',
    v => isText(v.name) && ('hasPublishedVersion' in v || ('accessRole' in v && 'createdBy' in v))
  ],
  ['eval', v => 'agentId' in v && 'testCaseCount' in v],
  ['run', v => 'evalId' in v && 'runMode' in v]
];

/** What the report calls them. An agent goes by its own name. */
const RECORD_NAME = {
  governance: say`Agent`,
  listed: say`Agent`,
  agent: say`Agent`,
  integration: say`Integration`,
  skill: say`Skill`,
  skillFile: say`File of a skill`,
  folder: say`Knowledge folder`,
  file: say`File`,
  workflow: say`Workflow`,
  eval: say`Test`,
  run: say`Test run`
};

/** Every record of a parsed file, wherever it stands, with the pointer of what holds it. */
function findRecords(root) {
  const found = [];
  const visit = (value, at, parent, depth) => {
    if (depth > 5 || value === null || typeof value !== 'object') return;
    const kind = isObject(value) && RECORD_KINDS.find(([, matches]) => matches(value))?.[0];
    if (kind) {
      found.push({ kind, value, at, parent });
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      visit(child, at + pointer(key), at, depth + 1);
    }
  };
  visit(root, '', '', 0);
  return found;
}

const STRUCTURED = /\.(json|ya?ml)$/i;

function parseFile(files, path) {
  if (!STRUCTURED.test(path)) return undefined;
  const root = /\.json$/i.test(path) ? files.json(path) : files.yaml(path);
  return root !== null && typeof root === 'object' ? root : undefined;
}

export const langdock = {
  id: PRODUCT,
  label: 'Langdock',

  detect(files) {
    return files.paths.some(path => {
      const root = parseFile(files, path);
      return (
        root !== undefined &&
        findRecords(root).some(({ kind }) => ['agent', 'listed', 'governance'].includes(kind))
      );
    });
  },

  read(files, ledger, assistants = []) {
    const context = {
      files,
      ledger,
      assistants,
      records: Object.fromEntries(RECORD_KINDS.map(([kind]) => [kind, []])),
      /** Files a person downloaded: path → what took it. */
      loose: new Map()
    };
    for (const path of files.paths) {
      const root = parseFile(files, path);
      const records = root === undefined ? [] : findRecords(root);
      if (records.length === 0) {
        context.loose.set(path, null);
        continue;
      }
      ledger.addDocument(path, root);
      for (const record of records) {
        const { kind, value, at } = record;
        context.records[kind].push({ ...record, path });
        const name = [value.name, value.path].find(isText);
        if (name)
          ledger.record(path, at, { name: say`${RECORD_NAME[kind] || say`Record`} ${name}` });
      }
      attemptRecord(context, null, () => settleEnvelopes(ledger, path, records));
    }

    context.names = namesOf(context);
    context.people = peopleOf(context);
    for (const step of [
      readAgents,
      readKnowledge,
      readAttachments,
      readIntegrations,
      readSkills,
      settleWorkflows,
      readTests,
      settleLists,
      noteUnseen
    ]) {
      attemptRecord(context, null, () => step(context));
    }
    for (const assistant of context.assistants) {
      const { path, at } = assistant.record;
      nameLeftovers(ledger, path, at, assistant);
    }
    attemptRecord(context, null, () => settleLooseFiles(context));
    return context.assistants.map(({ record: _record, ...assistant }) => assistant);
  }
};

// ---------------------------------------------------------------------------
// Helpers

const BOOKKEEPING = say`Bookkeeping of Langdock`;

/** Settle a field, unless it is empty: an empty one accounts for itself. */
function settle(ledger, { path, at }, key, fields) {
  if (!isEmpty(ledger.valueAt(path, at + pointer(key)))) {
    ledger.settle(path, at + pointer(key), fields);
  }
}

function settleFacts(ledger, record, keys, assistant = null, what = BOOKKEEPING) {
  for (const key of keys) settle(ledger, record, key, { assistant, what, outcome: 'info' });
}

/** What stands around the records: `status`, and the pointer to the next page. */
function settleEnvelopes(ledger, path, records) {
  const holders = new Set();
  for (const { at } of records) {
    let holder = at;
    while (holder) {
      holder = holder.slice(0, holder.lastIndexOf('/'));
      holders.add(holder);
    }
  }
  for (const at of holders) {
    const value = ledger.valueAt(path, at);
    if (!isObject(value)) continue;
    if (value.status === 'success' || value.status === 'error') {
      settleFacts(ledger, { path, at }, ['status', 'message'], null, say`Status of the API answer`);
    }
    for (const key of ['nextCursor', 'nextPageToken']) {
      if (!isText(value[key])) continue;
      settleFacts(ledger, { path, at }, [key], null, say`Paging of the list`);
      ledger.note({
        file: path,
        what: say`More pages of this list`,
        outcome: 'manual',
        why: say`The list says that another page follows. If you have not added that page too, entries are missing here.`
      });
    }
  }
}

/** ID → name, from every record that has both. The fuller records come last and win. */
function namesOf({ records }) {
  const names = new Map();
  for (const kind of ['governance', 'listed', 'agent', 'folder', 'skill', 'workflow']) {
    for (const { value } of records[kind]) if (isText(value.name)) names.set(value.id, value.name);
  }
  return names;
}

/** `one` and `many` are messages: `3 files`. */
const plural = (count, one, many) => say`${count} ${count === 1 ? one : many}`;
const countOf = count => plural(count, say`file`, say`files`);

// ---------------------------------------------------------------------------
// Agents

function readAgents(context) {
  const { ledger, records, assistants } = context;
  // Next to a published version, a file called "draft" is the second one.
  const isDraft = ({ path }) => /draft/i.test(path);
  const ordered = [...records.agent].sort((a, b) => isDraft(a) - isDraft(b));
  const byId = new Map();
  for (const record of ordered) {
    const { id } = record.value;
    const first = isText(id) ? byId.get(id) : undefined;
    if (first) {
      settleOtherVersion(ledger, first, record, isDraft(record));
      continue;
    }
    const assistant = {
      key: isText(id) ? id : `${record.path}${record.at}`,
      product: PRODUCT,
      name: record.value.name,
      starters: [],
      capabilities: {},
      files: [],
      links: [],
      actions: [],
      mcpServers: [],
      variables: [],
      helpers: [],
      record
    };
    byId.set(assistant.key, assistant);
    assistants.push(assistant);
  }
  for (const assistant of assistants) {
    const record = { ...assistant.record, owner: assistant };
    attemptRecord(context, record, () => readAgent(context, assistant));
  }
}

/** A second answer for one agent: what is the same is one value, what differs is reported. */
function settleOtherVersion(ledger, assistant, record, draft) {
  const used = assistant.record.value;
  let differs = false;
  for (const key of Object.keys(record.value)) {
    if (['createdAt', 'updatedAt'].includes(key)) {
      settleFacts(ledger, record, [key], assistant.key);
      continue;
    }
    const same = canonical(record.value[key]) === canonical(used[key]);
    differs ||= !same;
    settle(ledger, record, key, {
      assistant: assistant.key,
      what: say`${draft ? say`Draft` : say`Second copy`}: ${key}`,
      outcome: same ? 'info' : 'lost',
      why: same
        ? say`The same as in the version that was imported.`
        : say`Differs from the version that was imported (${assistant.record.path}).`
    });
  }
  if (differs && !draft) {
    ledger.note({
      assistant: assistant.key,
      file: record.path,
      what: say`Two different versions`,
      outcome: 'manual',
      why: say`Nothing in the files says which one is published. ${assistant.record.path} was imported; check that it is the right one.`
    });
  }
}

const CAPABILITY_FIELDS = [
  ['webSearchEnabled', 'webSearch', say`Web access`],
  ['imageGenerationEnabled', 'imageGeneration', say`Image generation`],
  ['canvasEnabled', 'canvas', say`Canvas`],
  // Documented for creating an agent only, so a bundle may have it.
  ['dataAnalyst', 'codeInterpreter', say`Data analysis`]
];

function readAgent(context, assistant) {
  const { ledger } = context;
  const { record } = assistant;
  const { value, path, at } = record;
  const claim = (key, slot, what, more) =>
    ledger.claim(path, at + pointer(...key.split('/')), {
      assistant: assistant.key,
      slot,
      what,
      ...more
    });
  const tell = (key, what, outcome, why, more) =>
    settle(ledger, record, key, { assistant: assistant.key, what, outcome, why, ...more });

  claim('name', 'name', say`Name`);
  if (isText(value.description)) {
    assistant.description = value.description;
    claim('description', 'description', say`Description`);
  }
  const instructionsKey = isText(value.instruction) ? 'instruction' : 'instructions';
  if (isText(value[instructionsKey])) {
    assistant.instructions = value[instructionsKey];
    claim(instructionsKey, 'instructions', say`Instructions`);
    notePlaceholders(ledger, assistant);
  }

  if (value.model === 'auto') {
    tell(
      'model',
      say`Model`,
      'changed',
      say`Langdock picked a model for each question. In iHub the app uses the default model until someone picks one.`
    );
  } else if (isText(value.model)) {
    assistant.model = value.model;
    claim('model', 'model', say`Model`);
  }
  for (const key of ['temperature', 'creativity']) {
    if (typeof value[key] !== 'number') continue;
    assistant.temperature ??= value[key];
    claim(key, 'temperature', say`Creativity`);
  }
  if (typeof value.extendedThinking === 'boolean') {
    tell(
      'extendedThinking',
      say`Extended thinking`,
      value.extendedThinking ? 'manual' : 'info',
      value.extendedThinking
        ? say`The agent took time to think before it wrote. Pick a model that can do this and switch on thinking for the app.`
        : say`Switched off`
    );
  }
  for (const [key, capability, what] of CAPABILITY_FIELDS) {
    if (typeof value[key] !== 'boolean') continue;
    assistant.capabilities[capability] = value[key];
    claim(key, `capability:${capability}`, what, { reference: true });
  }
  assistant.capabilities.fileUpload = true;
  ledger.note({
    assistant: assistant.key,
    what: say`Attaching files in a chat`,
    outcome: 'info',
    why: say`People can attach files in Langdock chats without a setting of the agent, so the upload is switched on for the app.`
  });

  readStart(context, assistant);
  readHelpers(context, assistant);

  listOf(value.workflowIds).forEach((id, index) => {
    if (typeof id !== 'string') return;
    ledger.settle(path, `${at}/workflowIds/${index}`, {
      assistant: assistant.key,
      what: say`Workflow ${context.names.get(id) || id}`,
      outcome: 'lost',
      why: say`A Langdock workflow cannot be moved. If it is still needed, build it again as an iHub workflow and add it to the app.`
    });
  });

  for (const key of ['emojiIcon', 'icon']) {
    tell(
      key,
      say`Picture`,
      'lost',
      say`iHub apps use an icon and a colour. Choose them in the app editor.`
    );
  }
  tell(
    'owner',
    say`Owner`,
    'lost',
    say`An iHub app has no owner. The administrators look after it.`
  );
  if (isObject(value.access)) {
    assistant.access = describeAccess(context, value.access);
    for (const key of ['users', 'groups', 'workspace', 'sharingManagedByAdmin']) {
      claim(`access/${key}`, 'access', say`Sharing`);
    }
  }
  settleFacts(ledger, record, ['id', 'createdAt', 'updatedAt'], assistant.key);
}

/** Whether a chat starts with a text field or a form, and what is offered there. */
function readStart(context, assistant) {
  const { ledger } = context;
  const { record } = assistant;
  const { value, path, at } = record;
  const form = value.inputType === 'STRUCTURED';
  const tell = (key, what, outcome, why, more) =>
    settle(ledger, record, key, { assistant: assistant.key, what, outcome, why, ...more });

  listOf(value.conversationStarters).forEach((text, index) => {
    if (!isText(text)) return;
    const where = `${at}/conversationStarters/${index}`;
    if (form) {
      ledger.settle(path, where, {
        assistant: assistant.key,
        what: say`Conversation starter`,
        outcome: 'info',
        why: say`Not in use: Langdock does not show conversation starters when an agent starts with a form.`
      });
      return;
    }
    ledger.claim(path, where, {
      assistant: assistant.key,
      slot: `starter:${assistant.starters.length}`,
      what: say`Conversation starter`
    });
    assistant.starters.push({ text });
  });

  if (form) readForm(context, assistant);
  else {
    tell(
      'inputFields',
      say`Form fields`,
      'info',
      say`Not in use: this agent does not start with a form, so nobody saw these fields.`
    );
  }

  switch (value.inputType) {
    case 'STRUCTURED':
      tell(
        'inputType',
        say`Starts with a form`,
        'changed',
        assistant.startsWithForm
          ? say`The app starts with a form too. iHub sends the answers as the first message, one line for each field.`
          : say`The form has no field that iHub can show, so the app starts as a normal chat.`,
        assistant.startsWithForm ? { to: say`app › startForm` } : {}
      );
      break;
    case 'PROMPT':
      tell('inputType', say`Starts with a text field`, 'info', say`The same in iHub.`);
      break;
    case 'SCHEDULED':
      tell(
        'inputType',
        say`Runs on a schedule`,
        'manual',
        say`The app only answers when someone writes. Set up a scheduled task in iHub; the times are not in the export.`
      );
      break;
    case 'INTEGRATION':
    case 'WEBHOOK':
      tell(
        'inputType',
        value.inputType === 'WEBHOOK'
          ? say`Started by a web address`
          : say`Started by another system`,
        'lost',
        say`An iHub app only answers when someone writes. If something else has to start it, build it as an iHub workflow.`
      );
      break;
    default:
  }
}

const FIELD_TYPE = {
  TEXT: 'string',
  MULTI_LINE_TEXT: 'text',
  NUMBER: 'number',
  CHECKBOX: 'boolean',
  SELECT: 'string',
  MULTI_SELECT: 'text',
  DATE: 'date',
  EMAIL: 'string'
};

function readForm(context, assistant) {
  const { ledger } = context;
  const { value, path, at } = assistant.record;
  const fields = listOf(value.inputFields)
    .map((field, index) => ({ field, fieldAt: `${at}/inputFields/${index}`, index }))
    .filter(({ field }) => isObject(field))
    .sort((a, b) => (a.field.order ?? a.index) - (b.field.order ?? b.index));

  for (const { field, fieldAt } of fields) {
    const label = asText(field.label || field.slug || 'field');
    const what = say`Form field "${label}"`;
    const place = { path, at: fieldAt };
    if (field.type === 'FILE') {
      for (const key of ['type', 'label', 'description', 'required', 'slug']) {
        settle(ledger, place, key, {
          assistant: assistant.key,
          what,
          outcome: 'changed',
          to: say`app › upload`,
          why: say`Now the general upload area of the app. Its name and help text are not shown there${field.required ? say`, and people can go on without a file` : ''}.`
        });
      }
      settle(ledger, place, 'fileTypes', {
        assistant: assistant.key,
        what: say`${what}, allowed file types`,
        outcome: 'lost',
        why: say`The app takes every file type that is allowed for uploads in iHub.`
      });
    } else if (typeof field.type === 'string' && Object.hasOwn(FIELD_TYPE, field.type)) {
      addVariable(ledger, assistant, place, field, label, what);
    } else {
      // Not documented: the field stays unclaimed and shows as not recognised.
      continue;
    }
    ledger.settle(path, `${fieldAt}/order`, {
      assistant: assistant.key,
      what: say`Order of the form fields`,
      outcome: 'info'
    });
  }
  if (assistant.variables.length > 0) assistant.startsWithForm = true;
}

function addVariable(ledger, assistant, place, field, label, what) {
  const several = field.type === 'MULTI_SELECT';
  const options = listOf(field.options).filter(isText);
  const help = [
    field.description,
    several && options.length > 0 && `Choices: ${options.join(', ')}`
  ]
    .filter(isText)
    .join(' – ');
  const why = {
    MULTI_SELECT: say`iHub has no field for several choices. It is a text field now, and its help text lists the choices.`,
    EMAIL: say`Now a text field of the app. iHub does not check that it holds an email address.`
  }[field.type];
  const index = assistant.variables.length;
  assistant.variables.push({
    name: field.slug || label,
    label,
    type: FIELD_TYPE[field.type],
    required: field.required === true,
    ...(help && { description: help }),
    ...(!several && options.length > 0 && { options }),
    ...(why && { why })
  });
  for (const key of ['type', 'label', 'description', 'required', 'slug', 'options']) {
    ledger.claim(place.path, place.at + pointer(key), {
      assistant: assistant.key,
      slot: `variable:${index}`,
      what
    });
  }
  settle(ledger, place, 'emailDomain', {
    assistant: assistant.key,
    what: say`${what}, allowed email domains`,
    outcome: 'lost',
    why: say`iHub does not check which email addresses are entered.`
  });
}

function readHelpers(context, assistant) {
  const { ledger, assistants, names } = context;
  const { value, path, at } = assistant.record;
  listOf(value.subAgents).forEach((entry, index) => {
    if (!isObject(entry) || !isText(entry.agentId)) return;
    const known = assistants.find(({ key }) => key === entry.agentId);
    const slot = `helper:${assistant.helpers.length}`;
    const name = names.get(entry.agentId) || entry.agentId;
    assistant.helpers.push({ name, ...(known && { key: known.key }) });
    for (const key of ['agentId', 'requiresConfirmation']) {
      ledger.claim(path, `${at}/subAgents/${index}/${key}`, {
        assistant: assistant.key,
        slot,
        what: say`Subagent ${name}`,
        reference: true
      });
    }
  });
}

/** Who could use an agent. Langdock gives numbers; names are used where the upload has them. */
function describeAccess({ people }, { users, groups, workspace, sharingManagedByAdmin }) {
  const nameOf = entry => {
    if (!isObject(entry)) return asText(entry);
    const name = [entry.email, entry.name, people.get(entry.id), entry.id].find(isText);
    return say`${name || say`without a name`}${isText(entry.role) ? say` as ${entry.role}` : ''}`;
  };
  const line = (list, one, many) =>
    listOf(list).length > 0 &&
    say`${plural(list.length, one, many)} (${inWords(list.map(nameOf))})`;
  const parts = [
    workspace && say`everyone in the workspace (${asText(workspace)})`,
    line(users, say`person`, say`people`),
    line(groups, say`group`, say`groups`)
  ].filter(Boolean);
  const numbers = [...listOf(users), ...listOf(groups)].some(
    entry => isObject(entry) && ![entry.email, entry.name, people.get(entry.id)].some(isText)
  );
  return joined(
    [
      joined(parts, ', ') || say`only the owner`,
      numbers && say`Langdock gives out numbers only here; its sharing page shows the names`,
      sharingManagedByAdmin === true && say`an administrator managed the sharing`
    ],
    '. '
  );
}

/** ID → email or name of people, from every owner the upload names. */
function peopleOf({ records }) {
  const people = new Map();
  for (const { value } of Object.values(records).flat()) {
    const { owner } = value;
    if (isObject(owner) && isText(owner.id)) people.set(owner.id, owner.email || owner.name);
  }
  return people;
}

/** Placeholders iHub does not fill in. For those it does, the line of the instructions says so. */
function notePlaceholders(ledger, assistant) {
  const filled = new Set([...BUILTIN_AUTO_VARIABLES, 'tone', 'projects']);
  for (const name of extractVariableNames(assistant.instructions)) {
    if (filled.has(name)) continue;
    ledger.note({
      assistant: assistant.key,
      what: say`Placeholder {{${name}}} in the instructions`,
      outcome: 'manual',
      why:
        name === 'sources'
          ? say`iHub puts the knowledge sources of the app here. Check that the sentence still reads as intended.`
          : say`Langdock documents no placeholders in instructions, and iHub leaves this one as it is. Replace it if it was meant to be filled in.`
    });
  }
}

// ---------------------------------------------------------------------------
// Files

const normal = text => asText(text).normalize('NFC').trim().toLowerCase();
const baseOf = path => path.slice(path.lastIndexOf('/') + 1);
const foldersOf = path => path.split('/').slice(0, -1).map(normal);

/**
 * A downloaded file for an entry of a list: by ID, by folder and name, by
 * name. `why` is what to check, or why none was taken.
 *
 * @returns {{path?: string, why?: string}}
 */
function findLoose(context, { id, name }, folder) {
  const free = [...context.loose]
    .filter(([, by]) => by === null || by === id)
    .map(([path]) => path);
  const byId = free.find(path => isText(id) && path.includes(id));
  if (byId) return { path: byId };
  const exact = free.filter(path => normal(baseOf(path)) === normal(name));
  const isOther = path => context.records.file.some(({ value }) => value.name === baseOf(path));
  const named =
    exact.length > 0
      ? exact
      : free.filter(path => savedName(baseOf(path)) === savedName(name) && !isOther(path));
  const inFolder = path => foldersOf(path).some(part => part === folder.id || part === folder.name);
  const own = named.filter(inFolder);
  // In the folder of another knowledge base it is a file of that one.
  const nobodys = named.filter(
    path => !foldersOf(path).some(part => context.folderNames.has(part))
  );
  const candidates = own.length > 0 ? own : nobodys;
  const print = path => fingerprint(context.files.bytes(path));
  if (candidates.some(path => print(path) !== print(candidates[0]))) {
    return {
      why: say`The upload holds different files with this name (${inWords(candidates)}), and nothing says which one is meant. Put each into a folder named like its knowledge base, or add the right one by hand.`
    };
  }
  const [path] = candidates;
  if (!path) {
    return named.length === 0
      ? {}
      : {
          why: say`The upload holds a file with this name only in the folder of another knowledge base (${named[0]}). If it is the same file, add it by hand.`
        };
  }
  const sameName = context.records.file.filter(({ value }) => value.name === name).length > 1;
  const check = [
    exact.length === 0 && say`The upload holds it as ${baseOf(path)}`,
    own.length === 0 && sameName && say`Several knowledge bases list a file with this name`
  ].filter(Boolean);
  return {
    path,
    ...(check.length > 0 && { why: say`${joined(check, '. ')}. Check that it is the right file.` })
  };
}

/** Put a downloaded file into an assistant. */
function giveFile(context, assistant, path, { name = baseOf(path), by = path, why } = {}) {
  const { files, ledger, loose } = context;
  if (!ledger.has(path)) ledger.addFile(path, files.bytes(path));
  loose.set(path, by);
  ledger.claim(path, '', {
    assistant: assistant.key,
    slot: `file:${assistant.files.length}`,
    what: say`File ${name}`
  });
  assistant.files.push({ name, bytes: files.bytes(path), ...(why && { why }) });
}

const NOT_DOWNLOADED = say`Langdock gives out the name of this file, not its content. Download it in Langdock and import again with it, or add it by hand to a project of the app.`;

/** Which knowledge base each list of files is of; the list itself does not say. */
function groupFiles({ records, assistants, names }) {
  const inUse = new Set(
    assistants.flatMap(({ record }) => listOf(record.value.knowledgeFolderIds).filter(isText))
  );
  const known = new Set([...inUse, ...records.folder.map(({ value }) => value.id)]);
  const byFolder = new Map();
  const words = text => savedName(text).replace(/[^\p{L}\p{N}]+/gu, ' ');
  for (const file of records.file) {
    const path = words(file.path);
    let folder = [...known].find(id => holdsId(path, words(id)));
    // "HR" is in "HR policies.json" too: only the longest name counts, and only if one has it.
    const named = [...known]
      .filter(id => names.has(id) && holdsId(path, words(names.get(id)).trim()))
      .sort((a, b) => names.get(b).length - names.get(a).length);
    const isClear = named[0] && names.get(named[0]).length !== names.get(named[1])?.length;
    if (isClear) folder ??= named[0];
    const hasOtherId = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(file.path);
    if (!folder && known.size === 1 && !hasOtherId) [folder] = known;
    byFolder.set(folder, [...(byFolder.get(folder) || []), file]);
  }
  return byFolder;
}

function readKnowledge(context) {
  const { ledger, records, assistants, names, loose } = context;
  const byFolder = groupFiles(context);
  const used = new Set();
  const unclear = [...new Set((byFolder.get(undefined) || []).map(file => file.path))];
  context.folderNames = new Set(
    [
      ...assistants.flatMap(({ record }) => listOf(record.value.knowledgeFolderIds)),
      ...records.folder.map(({ value }) => value.id)
    ]
      .filter(isText)
      .flatMap(id => [normal(id), ...(names.has(id) ? [normal(names.get(id))] : [])])
  );

  for (const assistant of assistants) {
    const { value, path, at } = assistant.record;
    listOf(value.knowledgeFolderIds).forEach((id, index) => {
      if (typeof id !== 'string') return;
      used.add(id);
      const folder = { id: normal(id), name: names.has(id) ? normal(names.get(id)) : undefined };
      const listed = byFolder.get(id) || [];
      const missing = [];
      for (const file of listed) {
        const { path: found, why } = findLoose(context, file.value, folder);
        const slot = `file:${assistant.files.length}`;
        if (found) {
          giveFile(context, assistant, found, { name: file.value.name, by: file.value.id, why });
        } else {
          missing.push(file.value.name);
          assistant.files.push({ name: file.value.name, why: why || NOT_DOWNLOADED });
        }
        ledger.claim(file.path, `${file.at}/name`, {
          assistant: assistant.key,
          slot,
          what: say`File ${file.value.name}`,
          reference: true
        });
      }
      // Files in a folder named like the knowledge base belong to it, listed or not.
      let more = 0;
      for (const [candidate, by] of [...loose]) {
        const here = foldersOf(candidate).some(part => part === folder.id || part === folder.name);
        if (!here || (by !== null && by !== id)) continue;
        giveFile(context, assistant, candidate, { by: id });
        more += 1;
      }
      const what = say`Knowledge base ${names.get(id) || id}`;
      const moved = listed.length - missing.length + more;
      const tell = (outcome, why, to = '') =>
        ledger.settle(path, `${at}/knowledgeFolderIds/${index}`, {
          assistant: assistant.key,
          what,
          outcome,
          why,
          to
        });
      if (missing.length > 0) {
        tell(
          'lost',
          say`Missing in the upload: ${missing.join(', ')}. Files in this knowledge base: ${listed.length}.`
        );
      } else if (moved > 0) {
        tell(
          'changed',
          say`Its files go into a project of this app. Files that came with the export: ${moved}. A file iHub cannot read has a line of its own. Agents that shared this knowledge base each get their own copy.${listed.length === 0 ? say` The list of files is not in the export, so check that none is missing.` : ''}`,
          'project'
        );
      } else {
        tell(
          'lost',
          unclear.length > 0
            ? say`Nothing says which files are in it. A list of files is in the upload (${inWords(unclear)}), but not which knowledge base it is of. Put the number or name of the knowledge base into the name of that file.`
            : say`The export only has the number of this knowledge base. Save its list of files too and download the files.`
        );
      }
    });
  }

  for (const [folder, files] of byFolder) {
    for (const file of files) settleFileRecord(ledger, file, folder, used);
  }
  for (const record of records.folder) {
    const { id, name, fileCount } = record.value;
    const listed = byFolder.get(id)?.length || 0;
    settleFacts(ledger, record, ['id', 'createdAt', 'updatedAt', 'role', 'fileCount']);
    for (const key of ['name', 'description']) {
      settle(ledger, record, key, {
        what: say`Knowledge base ${name}`,
        outcome: 'lost',
        why: used.has(id)
          ? say`Only its files move. The project in iHub is named after the app.`
          : say`No agent in this export uses it, so its files were not imported.`
      });
    }
    if (used.has(id) && listed > 0 && fileCount > listed) {
      ledger.note({
        file: record.path,
        what: say`Knowledge base ${name}`,
        why: say`Langdock counts ${countOf(fileCount)} in it, but the list in this export has ${listed}.`
      });
    }
  }
}

const FAILED_SYNC = /FAILED|TIMEOUT/;

function settleFileRecord(ledger, file, folder, used) {
  const { value } = file;
  settle(ledger, file, 'name', {
    what: say`File ${value.name}`,
    outcome: 'lost',
    why: folder
      ? used.has(folder)
        ? say`It is in the list, but nothing took it.`
        : say`It is in a knowledge base that no agent in this export uses.`
      : say`Nothing says which knowledge base this list is of. Put the number or name of the knowledge base into the file name of the list.`
  });
  settle(ledger, file, 'url', {
    what: say`Original address of ${value.name}`,
    outcome: 'lost',
    why: say`iHub keeps the file without the address it came from.`
  });
  settle(ledger, file, 'syncParams', {
    what: say`Automatic update of ${value.name}`,
    outcome: 'lost',
    why: say`Langdock fetched this file from another system. The copy in iHub does not change by itself.`
  });
  settle(ledger, file, 'syncStatus', {
    what: say`State of ${value.name}`,
    outcome: 'info',
    why: FAILED_SYNC.test(value.syncStatus) ? say`Langdock itself could not read this file.` : ''
  });
  settleFacts(
    ledger,
    file,
    [
      'id',
      'mimeType',
      'createdAt',
      'updatedAt',
      'path',
      'pageCount',
      'summary',
      'externalId',
      'syncMessage'
    ],
    null,
    say`Bookkeeping of the knowledge files`
  );
}

/** Files attached to an agent: the API has no names for them, only numbers. */
function readAttachments(context) {
  const { ledger, assistants, loose } = context;
  const needs = ({ record }) => listOf(record.value.attachments).length > 0;
  const free = () => [...loose].filter(([, by]) => by === null).map(([path]) => path);
  const before = new Map(assistants.map(assistant => [assistant, assistant.files.length]));

  for (const path of free()) {
    const byNumber = assistants.find(({ record }) =>
      listOf(record.value.attachments).some(id => isText(id) && path.includes(id))
    );
    const byFolder = assistants.filter(
      assistant =>
        needs(assistant) &&
        foldersOf(path).some(
          part => part === normal(assistant.key) || part === normal(assistant.name)
        )
    );
    if (byNumber) giveFile(context, byNumber, path);
    else if (byFolder.length === 1) giveFile(context, byFolder[0], path);
    else if (assistants.length === 1 && needs(assistants[0])) {
      giveFile(context, assistants[0], path, {
        why: say`Taken as a file of this agent because it is the only agent here. Check that it belongs to it.`
      });
    }
  }

  for (const assistant of assistants) {
    const { value, path, at } = assistant.record;
    const ids = listOf(value.attachments);
    const got = assistant.files.length - before.get(assistant);
    ids.forEach((id, index) => {
      if (typeof id !== 'string') return;
      ledger.settle(path, `${at}/attachments/${index}`, {
        assistant: assistant.key,
        what: say`Attached files (${ids.length})`,
        outcome: got >= ids.length ? 'manual' : 'lost',
        why: say`Langdock gives out only their numbers, no names and no contents. ${
          got === 0
            ? say`Download them in Langdock and import again with them, in a folder named like the agent.`
            : say`${plural(got, say`downloaded file`, say`downloaded files`)} came with the export; compare with the list in Langdock.`
        }`
      });
    });
  }
}

function settleLooseFiles({ files, ledger, loose, assistants }) {
  const waiting = assistants.some(({ record }) => listOf(record.value.attachments).length > 0);
  for (const [path, by] of loose) {
    if (by !== null || ledger.has(path)) continue;
    const root = parseFile(files, path);
    if (root !== undefined) ledger.addDocument(path, root);
    else if (waiting && assistants.length > 1 && !STRUCTURED.test(path)) {
      ledger.addFile(path, files.bytes(path));
      ledger.settle(path, '', {
        what: say`File ${baseOf(path)}`,
        outcome: 'lost',
        why: say`Nothing says which agent this file belongs to. Put it into a folder named like the agent and import again.`
      });
    } else {
      nameSpareFile(
        files,
        ledger,
        path,
        say`No agent and no list of files in this upload names this file, so no app got it. If it belongs to an agent, add it to the project of that app by hand.`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Integrations

const MCP_SIGN_IN = {
  NONE: 'none',
  OAUTH: 'oauth-user',
  OAUTH_DCR: 'oauth-user',
  OAUTH_CIMD: 'oauth-user'
};

const isMcp = ({ integrationType, serverUrl }) => integrationType === 'MCP' && isText(serverUrl);

/** What becomes of an integration that is not an MCP server with an address. */
function fateOf({ integrationType }) {
  if (integrationType === 'A2A') {
    return {
      outcome: 'manual',
      why: say`This is an agent on another server (A2A). This importer does not connect it, but iHub can: an admin adds it by its address.`
    };
  }
  if (integrationType === 'MCP') {
    return { outcome: 'lost', why: say`The export does not hold the address of this MCP server.` };
  }
  return {
    outcome: 'lost',
    why: say`It is program code that only runs in Langdock. If the system has an API description (OpenAPI), an admin can connect it in iHub with that.`
  };
}

function readIntegrations({ ledger, records, assistants }) {
  const actions = new Map();
  for (const { value } of records.integration) {
    for (const action of listOf(value.actions)) {
      if (isObject(action) && !actions.has(action.id)) {
        actions.set(action.id, { action, integration: value });
      }
    }
  }
  /** Integration ID → the first assistant and server that took it. */
  const taken = new Map();

  for (const assistant of assistants) {
    const servers = new Map();
    const { value, path, at } = assistant.record;
    listOf(value.actions).forEach((entry, index) => {
      if (!isObject(entry) || !isText(entry.actionId)) return;
      const here = `${at}/actions/${index}`;
      const found = actions.get(entry.actionId);
      const what = found
        ? say`Action ${found.action.name} (${found.integration.name})`
        : say`Action ${entry.actionId}`;
      const known = ['actionId', 'requiresConfirmation'];
      if (!found || !isMcp(found.integration)) {
        for (const key of known) {
          ledger.settle(path, `${here}/${key}`, {
            assistant: assistant.key,
            what,
            ...(found
              ? fateOf(found.integration)
              : {
                  outcome: 'lost',
                  why: say`The export only has the number of this action. Either the list of integrations is missing, or it belongs to an integration made by Langdock, which that list leaves out. Look it up in the editor.`
                })
          });
        }
        return;
      }
      const { integration } = found;
      if (!servers.has(integration.id)) {
        servers.set(integration.id, assistant.mcpServers.length);
        if (!taken.has(integration.id)) {
          taken.set(integration.id, {
            assistant: assistant.key,
            slot: `mcp:${assistant.mcpServers.length}`
          });
        }
        assistant.mcpServers.push({
          name: integration.name,
          url: integration.serverUrl,
          auth: { type: MCP_SIGN_IN[integration.authType] || 'unknown' }
        });
      }
      ledger.claim(path, `${here}/actionId`, {
        assistant: assistant.key,
        slot: `mcp:${servers.get(integration.id)}`,
        what,
        reference: true
      });
      ledger.settle(path, `${here}/requiresConfirmation`, {
        assistant: assistant.key,
        what: say`${what}: ask before it runs`,
        outcome: 'manual',
        why: entry.requiresConfirmation
          ? say`It asked first in Langdock. Set the same when you pick the actions of this server.`
          : say`It ran without asking in Langdock. Choose what you want when you pick the actions of this server.`
      });
    });
    if (listOf(value.actions).length > 0) {
      ledger.note({
        assistant: assistant.key,
        what: say`Connections and deleted actions`,
        outcome: 'manual',
        why: say`Langdock leaves out which account an action used when one was preselected, and actions that were deleted. An action can also be marked "ask first" only because the whole workspace demands it.`
      });
    }
  }
  for (const record of records.integration) settleIntegration(ledger, record, taken);
}

const ACTION_FIELDS = [
  'id',
  'name',
  'slug',
  'description',
  'kind',
  'requiresConfirmation',
  'order',
  'activeLabel',
  'doneLabel',
  'failedLabel',
  'inputFields'
];

/** Addresses, scopes and other settings of an OAuth client that are no secret. */
function describeOauth(client) {
  const shown = leavesOf(client)
    .map(([below, value]) => [below.split('/').slice(1), plainText(value)])
    .filter(
      ([keys, value]) =>
        value !== '' &&
        keys.some(key => /scope|url|endpoint|method|pkce/i.test(key)) &&
        !keys.some(key => /value|secret|token$|password|clientid/i.test(key))
    )
    .map(([keys, value]) => `${keys.join(' › ')}: ${value}`);
  return shown.length > 0 ? say`${inWords(shown)}. ` : '';
}

/** What a person has to enter for a sign-in, by the names of the fields. */
const fieldNames = fields =>
  inWords(
    listOf(fields)
      .map(field => [field?.name, field?.label, field?.slug].find(isText))
      .filter(Boolean)
  );

function settleIntegration(ledger, record, taken) {
  const { value, path, at } = record;
  const what = say`Integration ${value.name}`;
  const server = taken.get(value.id);
  const fate = isMcp(value)
    ? { outcome: 'lost', why: say`No agent in this export uses it, so it was not imported.` }
    : fateOf(value);
  const secret = (key, name) =>
    settle(ledger, record, key, {
      what: say`${what}: ${name}`,
      outcome: 'manual',
      why: say`Sign-in details do not move. An admin enters them once for each connection in iHub.`,
      secret: true
    });
  settleFacts(ledger, record, ['id', 'iconUrl', 'buildByLangdock', 'createdAt', 'updatedAt']);
  settle(ledger, record, 'oauthClient', {
    what: say`${what}: OAuth settings`,
    outcome: 'manual',
    why: say`${describeOauth(value.oauthClient)}Client ID and secret stay out of this report. Whoever connects this service enters them again.`,
    secret: true
  });
  secret('authTestCode', say`code that tests the sign-in`);
  settle(ledger, record, 'access', {
    what: say`${what}: sharing`,
    outcome: 'manual',
    why: say`Who may use a connection is set per app and group in iHub.`
  });
  settle(ledger, record, 'triggers', {
    what: say`${what}: triggers`,
    outcome: 'lost',
    why: say`They started agents and workflows from outside. An iHub app cannot be started that way.`,
    secret: true
  });
  listOf(value.actions).forEach((action, index) => {
    if (!isObject(action)) return;
    const place = { path, at: `${at}/actions/${index}` };
    settle(ledger, place, 'code', {
      what,
      outcome: 'lost',
      why: say`Program code of an action, which only runs in Langdock.`,
      secret: true
    });
    // Field by field: a line for the whole list would show the code in its preview.
    for (const key of ACTION_FIELDS) {
      settle(
        ledger,
        place,
        key,
        server
          ? {
              what: say`${what}: its actions`,
              outcome: 'info',
              why: say`iHub reads the actions from the server itself.`
            }
          : { what, ...fate }
      );
    }
  });
  if (server) {
    for (const key of ['name', 'serverUrl', 'authType', 'integrationType']) {
      ledger.claim(path, at + pointer(key), {
        ...server,
        what: say`MCP server ${value.name}`,
        reference: true
      });
    }
    settle(ledger, record, 'description', {
      what: say`${what}: description`,
      outcome: 'lost',
      why: say`Write one when you connect the server in iHub.`
    });
    const fields = fieldNames(value.authFields);
    secret('authFields', say`sign-in fields${fields ? ` (${fields})` : ''}`);
    return;
  }
  for (const key of [
    'name',
    'description',
    'authType',
    'integrationType',
    'serverUrl',
    'agentCardUrl',
    'authFields'
  ]) {
    settle(ledger, record, key, { what, ...fate });
  }
}

// ---------------------------------------------------------------------------
// Skills and workflows

function readSkills(context) {
  const { files, ledger, records, assistants, loose } = context;
  const skills = new Map(records.skill.map(record => [record.value.id, record.value]));
  for (const assistant of assistants) {
    const { value, path, at } = assistant.record;
    listOf(value.skillIds).forEach((id, index) => {
      if (typeof id !== 'string') return;
      const skill = skills.get(id);
      ledger.settle(path, `${at}/skillIds/${index}`, {
        assistant: assistant.key,
        what: say`Skill ${skill?.name || id}`,
        outcome: skill ? 'manual' : 'lost',
        why: skill
          ? say`This importer does not create skills. Make one in iHub from the text in the export and add it to the app.`
          : say`The export only has the number of this skill. Save the skill too, or look it up in Langdock.`
      });
    });
  }
  for (const record of records.skill) {
    const what = say`Skill ${record.value.name}`;
    settleFacts(ledger, record, ['id', 'slug', 'createdAt', 'updatedAt']);
    for (const key of ['name', 'description', 'instructions']) {
      settle(ledger, record, key, {
        what,
        outcome: 'manual',
        why: say`This importer does not create skills. Make one in iHub from this text.`
      });
    }
    settle(ledger, record, 'integrationIds', {
      what: say`${what}: its integrations`,
      outcome: 'lost',
      why: say`The skill brought its own tools. In iHub, add the tools to the app.`
    });
    settle(ledger, record, 'icon', {
      what: say`${what}: picture`,
      outcome: 'lost',
      why: say`It does not move.`
    });
    for (const key of ['access', 'sharedInWorkspace']) {
      settle(ledger, record, key, {
        what: say`${what}: sharing`,
        outcome: 'manual',
        why: say`Who may use a skill is set in iHub.`
      });
    }
  }

  const contents = new Set(
    records.skillFile.filter(({ value }) => 'content' in value).map(({ value }) => value.sha256)
  );
  for (const record of records.skillFile) {
    const { value } = record;
    const what = say`Skill file ${value.path}`;
    const downloaded = [...loose].find(
      ([path, by]) => by === null && (path === value.path || path.endsWith(`/${value.path}`))
    )?.[0];
    if (downloaded) {
      loose.set(downloaded, value.sha256);
      ledger.addFile(downloaded, files.bytes(downloaded));
      ledger.settle(downloaded, '', {
        what,
        outcome: 'manual',
        why: say`Add it to the skill you make in iHub.`
      });
    }
    const here = downloaded || contents.has(value.sha256);
    for (const key of ['path', 'content']) {
      settle(ledger, record, key, {
        what,
        outcome: here ? 'manual' : 'lost',
        why: here
          ? say`Add it to the skill you make in iHub.`
          : say`The export only names this file. Download it in Langdock.`
      });
    }
    settleFacts(ledger, record, ['sizeBytes', 'extension', 'hasScript', 'sha256']);
  }
}

function settleWorkflows({ ledger, records }) {
  for (const { value, path, at } of records.workflow) {
    ledger.settle(path, at, {
      what: say`Workflow ${value.name}`,
      outcome: 'lost',
      why: say`A Langdock workflow cannot be moved. If it is still needed, build it again in iHub.`,
      secret: true
    });
  }
}

// ---------------------------------------------------------------------------
// Tests and their old answers

function readTests({ ledger, records, assistants }) {
  const agentOf = new Map();
  for (const record of records.eval) {
    const { value } = record;
    agentOf.set(value.id, value.agentId);
    settleFacts(ledger, record, ['id', 'agentId', 'createdAt', 'updatedAt']);
    for (const key of [
      'name',
      'description',
      'graders',
      'defaultRunMode',
      'gradingModelId',
      'testCaseCount'
    ]) {
      settle(ledger, record, key, {
        what: say`Test set ${value.name}`,
        outcome: 'lost',
        why: say`Test sets do not move. The answers of a saved test run are used for the comparison.`
      });
    }
  }
  const only = assistants.length === 1 ? assistants[0].key : undefined;
  for (const record of records.run) {
    const { value, path, at } = record;
    const key = agentOf.get(value.evalId) || only;
    const assistant = assistants.find(candidate => candidate.key === key);
    settleFacts(
      ledger,
      record,
      [
        'id',
        'evalId',
        'status',
        'target',
        'runMode',
        'gradingModelId',
        'summary',
        'totalCostUsd',
        'startedAt',
        'completedAt',
        'cancelRequestedAt',
        'createdAt',
        'updatedAt',
        'resolvedJudgeModel'
      ],
      assistant?.key ?? null,
      say`Bookkeeping of the test run`
    );
    let taken = 0;
    const results = listOf(value.results);
    results.forEach((result, index) => {
      if (!isObject(result)) return;
      const place = { path, at: `${at}/results/${index}` };
      const question = assistant && questionOf(result.input, assistant);
      const usable = isText(question) && isText(result.output) && result.status === 'COMPLETED';
      if (usable) {
        assistant.pastAnswers ??= [];
        const variables = isText(result.input.promptText) ? null : formAnswers(result.input);
        assistant.pastAnswers.push({
          question,
          ...(variables && { variables }),
          answer: result.output,
          at: result.completedAt || result.createdAt
        });
        taken += 1;
      }
      for (const field of ['input', 'output']) {
        settle(ledger, place, field, {
          assistant: assistant?.key ?? null,
          what: say`Questions and answers of a test run`,
          outcome: usable ? 'info' : 'lost',
          why: usable
            ? say`Used for the comparison.`
            : assistant
              ? say`This test has no question with a finished answer, so it cannot be compared.`
              : say`The export does not say which agent was tested.`
        });
      }
      for (const field of ['grades', 'passed', 'trajectory', 'errorMessage']) {
        settle(ledger, place, field, {
          assistant: assistant?.key ?? null,
          what: say`Ratings and steps of a test run`,
          outcome: 'lost',
          why: say`Only the questions and answers are used.`
        });
      }
      settleFacts(
        ledger,
        place,
        [
          'id',
          'testCaseId',
          'status',
          'usage',
          'durationMs',
          'startedAt',
          'completedAt',
          'createdAt',
          'updatedAt'
        ],
        assistant?.key ?? null,
        say`Bookkeeping of the test run`
      );
    });
    if (assistant && results.length > 0) {
      ledger.note({
        assistant: assistant.key,
        file: path,
        what: say`Test questions with their old answers: ${taken} of ${results.length}`,
        outcome: 'info',
        why: say`Used for the comparison.`
      });
    }
  }
}

/** The question of a test. Form answers are written as iHub's start form sends them. */
function questionOf(input, assistant) {
  if (!isObject(input)) return '';
  if (isText(input.promptText)) return input.promptText;
  if (!isObject(input.fieldInputs)) return '';
  const labels = new Map(assistant.variables.map(({ name, label }) => [name, label]));
  return Object.entries(formAnswers(input))
    .map(([slug, text]) => `${labels.get(slug) || slug}: ${text}`)
    .join('\n');
}

/** What was filled into the form of a test, by the name of the field. */
const formAnswers = ({ fieldInputs }) =>
  Object.fromEntries(
    Object.entries(fieldInputs)
      .filter(([, value]) => !isEmpty(value))
      .map(([slug, value]) => {
        const text = Array.isArray(value) ? value.join(', ') : value;
        return [slug, isObject(text) ? JSON.stringify(text) : String(text)];
      })
  );

// ---------------------------------------------------------------------------
// Lists of agents

function settleLists({ ledger, records, assistants }) {
  for (const kind of ['listed', 'governance']) {
    for (const record of records[kind]) {
      const { value, path, at } = record;
      const assistant = assistants.find(({ key }) => key === value.id);
      if (!assistant) {
        ledger.settle(path, at, {
          what: say`Agent ${value.name || value.id}`,
          outcome: 'lost',
          why: say`It is in the list of agents, but its settings are not in the export. Save the answer of "get agent" for it too.`
        });
        continue;
      }
      const used = assistant.record.value;
      for (const key of ['name', 'description', 'emojiIcon', 'model', 'inputType', 'owner']) {
        if (!(key in value)) continue;
        const same = canonical(value[key]) === canonical(used[key]);
        // The owner does not move from either place; a different one is no second loss.
        settle(ledger, record, key, {
          assistant: assistant.key,
          what: say`List of agents: ${key}`,
          outcome: same || key === 'owner' ? 'info' : 'lost',
          why: same
            ? say`The same as in the agent itself.`
            : say`Differs from the agent itself, which was used.`
        });
      }
      settleFacts(ledger, record, ['id', 'createdAt', 'updatedAt'], assistant.key);
      if (typeof value.sharedInWorkspace === 'boolean') {
        assistant.access ||= value.sharedInWorkspace
          ? say`everyone in the workspace`
          : say`only some people or groups. The export does not name them; look them up in Langdock`;
        ledger.claim(path, `${at}/sharedInWorkspace`, {
          assistant: assistant.key,
          slot: 'access',
          what: say`Sharing`,
          reference: true
        });
      }
      if (value.disabled === true) assistant.enabled = false;
      for (const key of ['disabled', 'disabledAt', 'disabledReason']) {
        settle(ledger, record, key, {
          assistant: assistant.key,
          what: key === 'disabledReason' ? say`Reason why it was disabled` : say`Disabled`,
          outcome: value.disabled ? 'manual' : 'info',
          why: value.disabled
            ? say`This agent was disabled in Langdock, so nobody could use it. An imported app starts switched off. Leave it off if that should stay.`
            : say`Switched off`
        });
      }
      for (const key of ['verified', 'reviewStatus', 'complianceStatus', 'complianceRules']) {
        const idle = value[key] === false || value[key] === 'not_checked';
        settle(ledger, record, key, {
          assistant: assistant.key,
          what: say`Review and compliance checks`,
          outcome: idle ? 'info' : 'lost',
          why: idle
            ? say`Not in use.`
            : say`iHub does not take over checks that were made in Langdock.`
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// What Langdock keeps to itself

/**
 * Settings of Langdock's editor that its API does not return. Nobody can tell
 * from the export whether an agent had them, so they are always named: what
 * changes the answers for each agent, what only concerns running it once.
 */
function noteUnseen({ ledger, records, assistants }) {
  for (const assistant of assistants) {
    const note = (what, why) =>
      ledger.note({ assistant: assistant.key, what, outcome: 'manual', why });
    note(
      say`Not visible to us: more knowledge`,
      say`Langdock does not say whether the agent had synced folders, Library Folders (also as a working folder) or file templates. Check in the editor and add them by hand.`
    );
    note(
      say`Not visible to us: more abilities`,
      say`Langdock does not say whether the agent could search meetings${typeof assistant.record.value.dataAnalyst === 'boolean' ? say` or edit documents` : say`, edit documents or analyse data`}, or which image model it used. Check in the editor.`
    );
    note(
      say`Not visible to us: how the model was set`,
      say`Langdock does not say which reasoning level and context size were chosen. Check in the editor.`
    );
    note(
      say`Not visible to us: restricted use`,
      say`Langdock does not say whether people were kept from opening the source files, or whether the agent was "Only as a subagent". Check before you share the app.`
    );
    if (!assistant.access) {
      note(
        say`Not visible to us: sharing`,
        say`The export does not say who could use the agent. Langdock tells that only to a key with editor access. Choose the groups in iHub.`
      );
    }
  }
  if (assistants.length === 0) return;
  ledger.note({
    what: say`Not visible to us: agents that were not shared`,
    outcome: 'manual',
    why: say`Langdock's list holds only agents that are shared with the API key. Compare the number with the workspace settings.`
  });
  ledger.note({
    what: say`Not visible to us: running the agents`,
    outcome: 'manual',
    why: say`Langdock does not hand over schedules, budgets, what happens when a limit is reached, labels, ${records.governance.length > 0 ? '' : say`verification, `}tracing and older versions. Check in the editor and the workspace settings.`
  });
  ledger.note({
    what: say`Chats of the past`,
    outcome: 'lost',
    why: say`Old chats stay in Langdock. Its agent data does not contain them.`
  });
}
