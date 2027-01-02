// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { inLanguage, joined, say } from '../messages.js';
import { splitFrontMatter } from '../exportFiles.js';
import { asText, canonical, fingerprint, leavesOf, plainText, pointer } from '../ledger.js';
import { addressWithoutKey } from '../secrets.js';
import { settleBrokenApi } from './customGpt/apiFiles.js';
import { capabilityIn, entriesOf, fieldOf, saysNone } from './customGpt/fields.js';
import {
  HEADINGS,
  isFlatRecord,
  NAMES_INSTRUCTIONS,
  NOT_READ,
  aboutTheSetup,
  dirOf,
  howToUploadLooseFiles,
  inParts,
  isSkill,
  knowledgeName,
  manifestPaths,
  nameOfLooseFiles,
  nearest,
  readFieldFile,
  readFields,
  rootOf,
  sortLooseFiles
} from './customGpt/looseFiles.js';
import {
  hasOpening,
  isAboutElse,
  listsAsKnowledge,
  settingsIn,
  settingsInHeadings,
  startsWithPasteNote,
  tellsSignIn
} from './customGpt/places.js';
import { keysInDescription, sayKeys, signInField, signInInText } from './customGpt/signIn.js';
import {
  attemptRecord,
  foldersOf,
  holdsId,
  listed,
  mayBeSecret,
  nameLeftovers,
  nameSpareFile,
  savedName,
  spoken
} from './support.js';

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
 * 4. **Loose files** somebody keeps: a text with the instructions, an API
 *    description, documents. Read only when nothing else is in the upload.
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
  webSearch: say`Web search`,
  codeInterpreter: say`Code interpreter`,
  imageGeneration: say`Image generation`,
  canvas: say`Canvas`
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
/** Some exporters save the record without the `gizmo` around it. */
const isBareGizmo = value =>
  isObject(value) && plainText(value.id).startsWith('g-') && isObject(value.display);
/** Others keep the name and the instructions in the `gizmo` itself, without a `display`. */
const isFlatGizmo = gizmo =>
  isObject(gizmo) &&
  !isObject(gizmo.display) &&
  typeof gizmo.name === 'string' &&
  ['instructions', 'description', 'prompt_starters'].some(key => gizmo[key]);
const isGizmo = value =>
  (isObject(value) &&
    isObject(value.gizmo) &&
    (isObject(value.gizmo.display) || isFlatGizmo(value.gizmo))) ||
  isBareGizmo(value) ||
  // Its ID alone says so: `g-` stands in front of those of GPTs only.
  (isObject(value) && /^g-(?!p-)/.test(plainText(value.id)) && isFlatGizmo(value));
const gizmoOf = value => value.gizmo ?? (isGizmo(value) ? value : undefined);
const gizmoAt = (value, at) => (value.gizmo ? `${at}/gizmo` : at);
/** What people see of a GPT, and where it stands. */
const displayOf = gizmo => (isObject(gizmo.display) ? gizmo.display : gizmo);
const displayAt = (value, at) =>
  gizmoAt(value, at) + (isObject(gizmoOf(value).display) ? '/display' : '');
/** The tools or files of a record, beside the `gizmo` or in it. */
const listsOf = (value, at, key) => [
  ...itemsOf(value[key], `${at}/${key}`),
  ...(value.gizmo ? itemsOf(value.gizmo[key], `${at}/gizmo/${key}`) : [])
];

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

/**
 * What an upload with a skill or a plugin is. OpenAI's plugin is a GPT itself;
 * the instructions of a GPT beside it are another one, and the one that is meant.
 *
 * @returns {'gpt'|'plugin'|'unclear'|''} `unclear`: instructions are there, but
 *   nobody can tell which file of them counts.
 */
function kindOfPackage(files) {
  const hasPlugin = manifestPaths(files).length > 0;
  if (!hasPlugin && !files.paths.some(isSkill)) return '';
  const { instructions, isSure, isOfGpt, isInstructionsLike } = sortLooseFiles(files);
  if (instructions && isSure && (!hasPlugin || isOfGpt)) return 'gpt';
  return !hasPlugin && !instructions && isInstructionsLike ? 'unclear' : 'plugin';
}

/** Texts that may be the instructions of a GPT, beside a plugin or a skill that was imported. */
function noteTextsBeside({ files, ledger, assistants }) {
  const { instructions, isSure, texts = [] } = sortLooseFiles(files);
  const named = instructions && isSure ? [instructions] : texts;
  if (assistants.length === 0 || named.length === 0) return;
  ledger.note({
    assistant: assistants[0].key,
    what: say`Plugin or skill read as the GPT, which is an assumption`,
    outcome: 'manual',
    why: say`The upload also holds what may be the instructions of a GPT: ${listed(named, 5)}. They did not become an app of their own. If they are the GPT, upload them without the plugin or the skill.`
  });
}

function hasRecords(files, path) {
  if (!/\.json$/i.test(path)) return false;
  const root = files.json(path);
  return root !== undefined && (isConversations(root) || findRecords(root).length > 0);
}

export const customGpt = {
  id: PRODUCT,
  label: 'Custom GPT',

  detect(files) {
    if (manifestPaths(files).length > 0) return true;
    if (files.paths.some(path => hasRecords(files, path))) return true;
    if (files.paths.some(isSkill)) return kindOfPackage(files) !== 'unclear';
    return Boolean(sortLooseFiles(files).instructions);
  },

  /** What to do when an upload is no export of any product. */
  help: howToUploadLooseFiles,

  /**
   * Among files another product left over, a skill is no sign of a custom GPT:
   * the others export skills too.
   */
  detectSpare(files) {
    return manifestPaths(files).length > 0 || files.paths.some(path => hasRecords(files, path));
  },

  read(files, ledger, assistants = []) {
    const context = {
      files,
      ledger,
      assistants,
      used: new Set(),
      knowledge: new Map(),
      fromApi: new Map(),
      fromWeb: new Map(),
      /** Where the record of each assistant stands: `[path, pointer, assistant]`. */
      owned: [],
      /** What the files of the upload can be named after. */
      gpts: [],
      entries: [],
      webIds: new Set()
    };
    const documents = files.paths
      .filter(path => /\.json$/i.test(path))
      .map(path => ({ path, root: files.json(path) }))
      .filter(({ root }) => root !== undefined);

    const chats = documents.filter(({ root }) => isConversations(root));
    const found = documents
      .filter(({ root }) => !isConversations(root))
      .map(({ path, root }) => ({ path, root, records: findRecords(root) }))
      .filter(({ records: list }) => list.length > 0);
    // One flat record is what people write by hand too. The way for loose files reads what
    // lies beside it, and says what nobody knows.
    const isLoose = found.length === 1 && chats.length === 0 && isFlatRecord(found[0].root);
    const records = isLoose ? [] : found;

    for (const { path, root } of records) {
      ledger.addDocument(path, root);
      context.used.add(path);
    }
    const all = records.flatMap(({ path, records: list }) =>
      list.map(record => ({ ...record, path }))
    );
    const step = read => attemptRecord(context, null, read);
    step(() => noteNames(context, all));
    // The Compliance API first: the other sources add to what it says.
    for (const [kind, read] of [
      ['compliance', readCompliance],
      ['gizmo', readGizmo]
    ]) {
      for (const record of all.filter(one => one.kind === kind)) {
        attemptRecord(context, record, () => read(context, record));
      }
    }
    for (const { path, records: list } of records) {
      const configs = list.filter(({ kind }) => kind === 'config');
      if (configs.length > 0) {
        attemptRecord(context, { path }, () => readLooseConfigs(context, path, configs));
      }
    }
    for (const assistant of context.assistants) {
      if (context.fromApi.has(assistant) && !context.fromWeb.has(assistant)) {
        noteApiGaps(ledger, assistant);
      } else if (!context.fromApi.has(assistant) && context.fromWeb.has(assistant)) {
        noteWebGaps(ledger, assistant, context.fromWeb.get(assistant));
      }
    }
    for (const { path, root } of documents) step(() => readSharedUsers(context, path, root));
    for (const assistant of context.assistants) step(() => noteUnknownSharing(context, assistant));
    for (const { path, root } of records) step(() => claimListFields(ledger, path, root));

    const isGpt = context.used.size === 0 && chats.length === 0 && kindOfPackage(files) === 'gpt';
    if (!isGpt) {
      const isAlone = context.used.size === 0 && chats.length === 0;
      step(() => readPlugins(context));
      if (isAlone && context.used.size > 0) step(() => noteTextsBeside(context));
    }
    if (context.used.size === 0 && chats.length === 0) step(() => readLooseFiles(context));
    for (const { path, root } of chats) step(() => readChats(context, path, root));

    for (const [path, at, assistant, part] of context.owned) {
      nameLeftovers(ledger, path, at, assistant, part);
    }
    for (const path of files.paths) {
      if (!context.used.has(path) && !ledger.has(path))
        nameSpareFile(files, ledger, path, context.isOnlySkill ? BESIDE_SKILL : SPARE_FILE);
    }
    return context.assistants;
  }
};

const SPARE_FILE = say`No GPT in this upload names this file, so no app got it. If it belongs to one, add it to the project of that app by hand.`;

const BESIDE_SKILL = say`It lies outside the folder of the skill that was imported, so no app got it. If it belongs to a GPT, put the instructions of that GPT into a file called "instructions.txt" and upload the files again.`;

/** The GPTs and knowledge files the records name, before anything is matched to them. */
function noteNames(context, records) {
  for (const { kind, value, at, path } of records) {
    const gizmo = gizmoOf(value);
    const configs =
      kind === 'config'
        ? [value]
        : kind === 'compliance'
          ? [
              ...itemsOf(value.latest_config, '').map(([config]) => config),
              ...(isObject(value.latest_config) ? [value.latest_config] : [])
            ]
          : [];
    const id = plainText(gizmo ? gizmo.id : value.id) || `${path}${at}`;
    if (gizmo) context.webIds.add(id);
    const names = [gizmo && displayOf(gizmo).name, ...configs.map(({ name }) => name)];
    context.gpts.push({
      ids: [id, ...configs.map(config => plainText(config.id))].filter(Boolean),
      names: names.map(spoken).filter(Boolean)
    });
    const files = [value.files, ...configs.map(config => config.files)];
    for (const [file] of files.flatMap(list => itemsOf(list, ''))) {
      context.entries.push({
        id: plainText(file.file_id) || plainText(file.id),
        name: plainText(file.name)
      });
    }
  }
}

/** Paging fields around the records. */
function claimListFields(ledger, path, root) {
  if (!isObject(root)) return;
  for (const key of ['object', 'first_id', 'last_id', 'has_more', 'cursor']) {
    if (key in root && !isObject(root[key]) && !Array.isArray(root[key])) {
      ledger.settle(path, pointer(key), { what: say`Paging of the list`, outcome: 'info' });
    }
  }
  if (root.has_more === true) {
    ledger.note({
      what: say`More GPTs`,
      file: path,
      why: say`The list says that more GPTs follow. This file does not hold all of them; export the next pages too.`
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
    what: say`Files people attach in the chat`,
    outcome: 'changed',
    to: say`app › upload`,
    why: say`In ChatGPT people can attach files to any GPT, so uploads are on in the app. iHub takes documents up to 20 MB and pictures up to 10 MB, and no audio. Pictures need a model that can see.`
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
  say`Paging of the list`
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
      what: same ? say`${what}, second copy` : say`${what}, second copy: ${below.slice(1)}`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : say`Differs from the copy that was imported.`
    });
  }
}

function claimTexts(ledger, path, at, assistant, starterKey) {
  const claim = (key, slot, what) =>
    ledger.claim(path, at + pointer(key), { assistant: assistant.key, slot, what });
  claim('name', 'name', say`Name`);
  claim('description', 'description', say`Description`);
  assistant.starters.forEach((starter, index) =>
    ledger.claim(path, at + pointer(starterKey, index), {
      assistant: assistant.key,
      slot: `starter:${index}`,
      what: say`Conversation starter`
    })
  );
}

const textsOf = list => (Array.isArray(list) ? list : []).map(text => ({ text: plainText(text) }));

/** Whether a file lies in a folder named after one of these GPTs, by ID or by name. */
const liesWith = (path, { ids, names }) =>
  foldersOf(path).some(
    folder =>
      ids.some(id => holdsId(folder, id)) || names.includes(spoken(folder).replace(/\.zip$/, ''))
  );

/**
 * The knowledge file an export entry means: by ID in the path, then by its
 * own name, then by the name a browser or a person gave the copy. Files of
 * one name but different content are told apart by the folder of the GPT, or
 * not at all: a wrong file is worse than none.
 *
 * @returns {{path?: string, byName?: boolean, why?: string}} `why` with a
 *   path: what to check.
 */
function findFile(context, { id, name }, owner) {
  const { files, used, knowledge, entries, gpts } = context;
  const free = files.paths.filter(path => !used.has(path) || knowledge.has(path));
  const path =
    free.find(candidate => holdsId(files.nameOf(candidate), id)) ||
    free.find(candidate =>
      foldersOf(candidate).some(folder => holdsId(folder, id) && !/\.zip$/i.test(folder))
    );
  if (path) return { path };
  if (!name) return {};
  // A path with the ID of another entry holds that file, whatever its name.
  const open = free.filter(
    candidate => !entries.some(other => other.id !== id && holdsId(candidate, other.id))
  );
  const exact = open.filter(candidate => spoken(files.nameOf(candidate)) === spoken(name));
  const similar = open.filter(
    candidate =>
      savedName(files.nameOf(candidate)) === savedName(name) &&
      !entries.some(other => other.name === files.nameOf(candidate))
  );
  const named = exact.length > 0 ? exact : similar;
  const own = named.filter(candidate => liesWith(candidate, owner));
  // In the folder of another GPT it is the file of that one.
  const nobodys = named.filter(candidate => !gpts.some(gpt => liesWith(candidate, gpt)));
  const candidates = own.length > 0 ? own : nobodys;
  const [first, ...others] = candidates;
  if (!first) {
    return named.length === 0
      ? {}
      : {
          why: say`The upload holds a file with this name only in the folder of another GPT (${named[0]}). If it is the same file, add it by hand.`
        };
  }
  const print = candidate => fingerprint(files.bytes(candidate));
  if (others.some(candidate => print(candidate) !== print(first))) {
    return {
      why: say`The export holds ${candidates.length} different files called ${name} and does not say which one is meant: ${listed(candidates)}. Add the right one by hand.`
    };
  }
  return {
    path: first,
    byName: true,
    ...(exact.length === 0 && {
      why: say`The upload holds it as ${files.nameOf(first)}. Check that it is the right file.`
    })
  };
}

/** The files of a knowledge archive: opening the upload unpacked it. */
function unpackedArchive(context, { id, name }) {
  return context.files.paths.filter(
    path =>
      !context.used.has(path) &&
      path
        .split('/')
        .slice(0, -1)
        .some(folder => /\.zip$/i.test(folder) && (folder === name || holdsId(folder, id)))
  );
}

const SAME_NAME = say`Found by its name only, and the export names more than one file with this name. Check that it is the right one.`;

function takeFile(context, assistant, entry, path, at) {
  const { files, ledger, knowledge } = context;
  const index = assistant.files.length;
  const id = plainText(entry.id);
  const name = plainText(entry.name) || id || 'file';
  const claim = { assistant: assistant.key, slot: `file:${index}`, what: say`File ${name}` };
  const found = findFile(
    context,
    { id, name: plainText(entry.name) },
    { ids: [assistant.key, assistant.configId].filter(Boolean), names: [spoken(assistant.name)] }
  );
  const file = { name };
  assistant.files.push(file);
  if (found.path) {
    file.bytes = files.bytes(found.path);
    if (found.why) file.why = found.why;
    context.used.add(found.path);
    if (!ledger.has(found.path)) ledger.addFile(found.path, file.bytes);
    ledger.claim(found.path, '', claim);
    const before = knowledge.get(found.path) || [];
    knowledge.set(found.path, [...before, { file, id, byName: found.byName, assistant, name }]);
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
        what: say`File in the archive ${name}`,
        outcome: 'lost',
        why: say`iHub reads no archives as knowledge. Add this file to the project by hand.`
      });
    }
    if (inside.length > 0) {
      file.why = say`An archive. iHub reads no archives as knowledge; add the files in it by hand.`;
    } else if (found.why) file.why = found.why;
    else if (entry.expired) {
      file.why = say`ChatGPT no longer has this file (it expired). Add your own copy by hand.`;
    }
  }
  const named =
    ledger.claim(path, `${at}/name`, { ...claim, reference: true }) ||
    ledger.claim(path, at + pointer(entry.idKey), { ...claim, reference: true });
  if (!named && !file.bytes) {
    ledger.note({
      assistant: assistant.key,
      what: say`A file without a name`,
      file: path,
      why: say`The export lists a file but says neither its name nor its ID.`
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
      what: say`GPT ${id}`,
      outcome: 'lost',
      why: say`The export holds no configuration for this GPT, so it did not become an app.`
    });
    return;
  }
  const assistant = readConfig(context, path, current, id);
  context.fromApi.set(assistant, value);
  context.owned.push([path, at, assistant]);
  assistant.access = describeSharing(value.sharing);
  for (const key of ['visibility', 'recipients', 'permissions', 'object']) {
    ledger.claim(path, `${at}/sharing/${key}`, {
      assistant: assistant.key,
      slot: 'access',
      what: say`Sharing`
    });
  }
  for (const [config, configAt] of older) settleOlder(ledger, path, configAt, assistant, config);
  settleFacts(ledger, path, at, assistant, [
    ['object', say`Kind of record`],
    ['id', say`ID in ChatGPT`],
    ['created_at', say`Created`]
  ]);
  ledger.settle(path, `${at}/builder_name`, {
    assistant: assistant.key,
    what: say`Builder name`,
    outcome: 'lost',
    why: say`An iHub app does not show who built it.`
  });
  for (const key of ['owner_email', 'owner_id']) {
    // The number tells nobody anything when the address is there.
    const isSpare = key === 'owner_id' && Boolean(value.owner_email);
    ledger.settle(path, at + pointer(key), {
      assistant: assistant.key,
      what: isSpare ? say`ID of the owner in ChatGPT` : say`Owner`,
      outcome: isSpare ? 'info' : 'lost',
      why: isSpare ? '' : say`An iHub app has no owner. The administrators look after it.`
    });
  }
  if (Array.isArray(value.latest_config?.data)) {
    settleFacts(ledger, path, `${at}/latest_config`, assistant, PAGING);
  }
}

/** What the documented Compliance API does not return, whatever the GPT had. */
function noteApiGaps(ledger, assistant) {
  const gaps = [
    !assistant.model && say`recommended model`,
    say`picture`,
    !assistant.capabilities.canvas && say`canvas`,
    say`connected apps`
  ].filter(Boolean);
  ledger.note({
    assistant: assistant.key,
    what: say`Left out by the Compliance API: ${joined(gaps, ', ')} and changes nobody published`,
    outcome: 'manual',
    why: say`The Compliance API does not return them, so nobody can tell from the export whether this GPT had them. Check in ChatGPT.`
  });
}

/** What the record of the web app does not hold, whatever the GPT had. */
function noteWebGaps(ledger, assistant, value) {
  const manual = (what, why) =>
    ledger.note({ assistant: assistant.key, what, outcome: 'manual', why });
  if (!assistant.instructions.trim() && !plainText(gizmoOf(value).instructions)) {
    manual(
      say`Instructions are not in the record`,
      say`ChatGPT leaves them out for people who may not edit the GPT. If this GPT has instructions, let its owner save the record again, or copy them from the editor of the GPT.`
    );
  }
  const gaps = [!assistant.model && say`recommended model`, say`connected apps`].filter(Boolean);
  manual(
    say`Not in this record of the web app: ${joined(gaps, ', ')}, older versions and changes nobody published`,
    say`The record does not say whether this GPT had them. Check in ChatGPT.`
  );
}

/**
 * An answer of `/gpts/{id}/shared_users`: the people a GPT was shared with.
 * The list does not say which GPT it is of; the name of the file may.
 */
function readSharedUsers(context, path, root) {
  const { ledger, used, assistants } = context;
  if (used.has(path)) return;
  const people = itemsOf(root, '');
  const isPerson = ([value]) =>
    typeof value.email === 'string' && ('permissions' in value || /user/.test(value.object));
  if (people.length === 0 || !people.every(isPerson)) return;
  ledger.addDocument(path, root);
  used.add(path);
  settleFacts(ledger, path, '', { key: null }, PAGING);
  const fits = assistants.filter(
    ({ key, name }) =>
      holdsId(path, key) || liesWith(path, { ids: [], names: [spoken(name)].filter(Boolean) })
  );
  const only = assistants.length === 1 ? assistants : [];
  const [assistant, ...others] = fits.length > 0 ? fits : only;
  const names = listed(people.map(([person]) => describePerson(person)));
  if (!assistant || others.length > 0) {
    ledger.settle(path, '', {
      what: say`People a GPT was shared with: ${names}`,
      outcome: 'manual',
      why: say`Nothing says which GPT this list is of. Put the ID of the GPT into the name of the file, or compare with ChatGPT.`
    });
    return;
  }
  addAccess(assistant, say`shared with ${names}`);
  for (const [, at] of people) {
    for (const key of ['email', 'name', 'permissions']) {
      ledger.claim(path, at + pointer(key), {
        assistant: assistant.key,
        slot: 'access',
        what: say`Sharing`
      });
    }
    settleFacts(ledger, path, at, assistant, [
      ['id', say`ID of a person in ChatGPT`],
      ['object', say`Kind of record`]
    ]);
  }
  context.owned.push([path, '', assistant]);
}

/** Say so when nothing in the upload tells who could use a GPT. */
function noteUnknownSharing({ ledger }, assistant, texts = []) {
  if (assistant.access) return;
  ledger.note({
    assistant: assistant.key,
    what: say`Sharing`,
    outcome: 'manual',
    why:
      texts.length > 0
        ? say`Words about sharing or publishing stand in ${listed(texts)}. Look there, and in ChatGPT, who could use this GPT before you switch the app on.`
        : say`The export does not say who could use this GPT. Look it up in ChatGPT before you switch the app on.`
  });
}

const isNewer = (config, used) =>
  typeof config.created_at === 'number' &&
  typeof used?.created_at === 'number' &&
  config.created_at > used.created_at;

function settleOlder(ledger, path, at, assistant, config) {
  const name = plainText(config.name);
  ledger.settle(path, at, {
    assistant: assistant.key,
    what: say`${isNewer(config, assistant.config) ? say`Newer` : say`Older`} version ${plainText(config.id)}`,
    outcome: 'lost',
    why: isNewer(config, assistant.config)
      ? say`This version is newer than the one that was imported. Export the list of GPTs again to get it.`
      : name && name !== assistant.name
        ? say`Only the newest version is imported. This one is called "${name}": if it is another GPT, upload its file separately.`
        : say`Only the newest version is imported.`
  });
}

/** One answer of `/gpts/{id}/configs`: all versions of one GPT. */
function readLooseConfigs(context, path, records) {
  const { ledger, assistants } = context;
  const entries = newestFirst(records.map(({ value, at }) => [value, at]));
  // The answer does not name its GPT; whoever saved it may have, in the name of the file.
  const id = /(?:^|[^\p{L}\p{N}])(g-(?!p-)[A-Za-z0-9]+)/u.exec(path)?.[1] ?? '';
  const known =
    assistants.find(
      ({ configId }) => configId && entries.some(([value]) => plainText(value.id) === configId)
    ) || assistants.find(({ key }) => key === id);
  let assistant = known;
  if (!assistant) {
    const [first] = entries.splice(0, 1);
    assistant = readConfig(context, path, first, id || plainText(first[0].id));
    context.fromApi.set(assistant, first[0]);
    context.owned.push([path, first[1], assistant]);
  }
  for (const [value, at] of entries) {
    if (known && plainText(value.id) === known.configId) {
      settleCopy(ledger, path, at, known, say`Newest version`, known.config, ['download_url']);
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
    what: say`Instructions`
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
      ['object', say`Kind of record`],
      ['id', say`File ID in ChatGPT`],
      ['created_at', say`File added`]
    ]);
    // Whoever has the address can fetch the file with it.
    ledger.settle(path, `${fileAt}/download_url`, {
      ...fact(assistant, say`Download address (valid for one hour)`),
      secret: Boolean(file.download_url)
    });
  }

  for (const [tool, toolAt] of itemsOf(config.tools, `${at}/tools`)) {
    readTool(context, assistant, path, toolAt, tool);
  }

  for (const list of ['files', 'tools']) {
    settleFacts(ledger, path, `${at}/${list}`, assistant, PAGING);
    if (config[list]?.has_more === true) {
      ledger.note({
        assistant: assistant.key,
        what: say`More ${list}`,
        why: say`The list says that more follow. The export does not hold them.`
      });
    }
  }
  settleFacts(ledger, path, at, assistant, [
    ['object', say`Kind of record`],
    ['id', say`Version ID in ChatGPT`],
    ['created_at', say`Version date`],
    ['version_author', say`Author of the version`, PERSON]
  ]);
  settleCategories(ledger, path, at + pointer('categories'), assistant);
  return assistant;
}

function settleCategories(ledger, path, at, assistant) {
  ledger.settle(path, at, {
    assistant: assistant.key,
    what: say`Categories`,
    outcome: 'lost',
    why: say`The categories of the GPT store have no counterpart. Choose a category for the app in iHub.`
  });
}

const VISIBILITY = {
  'invite-only': say`only people it was shared with`,
  private: say`only its owner`,
  'workspace-with-link': say`everyone in the workspace who has the link`,
  workspace: say`everyone in the workspace`,
  'anyone-with-link': say`anyone with the link, also outside`,
  link: say`anyone with the link`,
  'gpt-store': say`everyone, in the GPT store`,
  marketplace: say`everyone, in the GPT store`
};

const visibilityOf = value => {
  const text = plainText(value);
  return Object.hasOwn(VISIBILITY, text) ? say`${VISIBILITY[text]} ("${text}")` : text;
};

/** The highest right somebody had, in words. */
function rightOf(permissions) {
  if (!isObject(permissions)) return '';
  if (permissions.can_write) return say`may edit`;
  if (permissions.can_view_config) return say`may use it and see its settings`;
  return permissions.can_read ? say`may use it` : say`no rights`;
}

/** One person or group a GPT was shared with, by the best name there is. */
function describePerson(person) {
  if (!isObject(person)) return plainText(person);
  const name = ['email', 'display_name', 'name', 'id', 'user_id']
    .map(key => plainText(person[key]))
    .find(Boolean);
  const right = rightOf(person.permissions);
  return say`${name || say`someone without a name`}${right ? say` (${right})` : ''}`;
}

function describeSharing(sharing) {
  if (!isObject(sharing)) return '';
  const people = (Array.isArray(sharing.recipients) ? sharing.recipients : []).map(describePerson);
  const right = rightOf(sharing.permissions);
  return joined(
    [
      visibilityOf(sharing.visibility) || say`not stated`,
      sharing.visibility !== 'invite-only' && right && say`people there: ${right}`,
      people.length > 0 && say`shared with ${listed(people)}`
    ],
    '; '
  );
}

/** Add what a second source says about who could use a GPT. */
function addAccess(assistant, text) {
  const known = inLanguage(assistant.access || '', 'en');
  if (!text || known.includes(inLanguage(text, 'en'))) return;
  assistant.access = joined([assistant.access, text], '; ');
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
      what: say`Tool ${type || say`(no type)`}`,
      outcome: 'lost',
      why:
        type === 'memory'
          ? say`What the GPT remembered about people is not in an export, and an app starts without it.`
          : say`This importer does not know this kind of tool.`
    });
  }
  settleFacts(
    ledger,
    path,
    at,
    assistant,
    ['id', 'created_at', 'object'].map(key => [key, say`Bookkeeping of the tool`])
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
    auth: statedAuth(
      context,
      metadata ? gizmoAuth(from.auth) : { type: complianceAuth(from.auth_type) },
      key && from[key]
    )
  });
  const what = say`Action ${domain}`;
  const claim = (name, more) =>
    ledger.claim(path, base + pointer(name), { assistant: assistant.key, slot, what, ...more });
  if (key) claim(key);
  for (const spare of ['raw_spec', 'json_schema']) {
    if (spare !== key && from[spare]) {
      const same = key && sameDescription(context, from[key], from[spare]);
      ledger.settle(path, base + pointer(spare), {
        assistant: assistant.key,
        what: say`${what}, second copy of its description`,
        outcome: same ? 'info' : 'lost',
        why: same ? '' : say`Differs from the copy that was imported.`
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
  claimAuth(context, path, base, assistant, slot, domain);
  for (const name of ['privacy_policy_url', 'action_privacy_policy_url']) {
    ledger.settle(path, base + pointer(name), {
      assistant: assistant.key,
      what: say`Privacy policy of ${domain}`,
      outcome: 'lost',
      why: say`An iHub integration has no field for it. Keep the address in your own records.`
    });
  }
  settleFacts(ledger, path, base, assistant, [['action_id', say`Action ID in ChatGPT`]]);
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

/** Settings of a sign-in with OAuth. ChatGPT stores two of them under names that mislead. */
const OAUTH_SETTINGS = [
  ['client_url', say`authorization URL, where people sign in`],
  ['authorization_url', say`token URL, where ChatGPT got its key`],
  ['scope', 'scope'],
  ['token_exchange_method', say`token exchange method`],
  ['authorization_content_type', say`content type of the token request`],
  ['pkce_required', 'PKCE']
];

/** Each known part of a sign-in; a part nobody knows is named as such. */
function claimAuth(context, path, at, assistant, slot, domain) {
  const { ledger } = context;
  const what = say`Sign-in of ${domain}`;
  const isSet = where => {
    const value = ledger.valueAt(path, `${at}/${where}`);
    return value !== undefined && value !== null && value !== '';
  };
  const tell = (where, more) =>
    isSet(where) && ledger.settle(path, `${at}/${where}`, { assistant: assistant.key, ...more });
  for (const [key, name] of OAUTH_SETTINGS) {
    const value = ledger.valueAt(path, `${at}/auth/${key}`);
    tell(`auth/${key}`, {
      what: say`${what}: ${key} (${name})`,
      outcome: value === false ? 'info' : 'manual',
      why:
        value === false
          ? say`Switched off.`
          : say`It was ${plainText(value) || say`not a text`}. Whoever connects this service needs it again.`
    });
  }
  tell('auth/instructions', {
    what: say`${what}: note for people who sign in`,
    outcome: 'lost',
    why: say`iHub has no place for it.`
  });
  tell('auth/verification_tokens', {
    what: say`${what}: verification token of ChatGPT`,
    outcome: 'info',
    why: say`It proved to the service that a request came from ChatGPT. iHub does not need it.`,
    secret: true
  });
  const auth = ledger.valueAt(path, `${at}/auth`);
  if (auth?.type === 'oauth' && !Object.keys(auth).some(key => /client_(id|secret)/.test(key))) {
    ledger.note({
      assistant: assistant.key,
      what: say`${what}: client ID and client secret`,
      outcome: 'manual',
      file: path,
      why: say`The record of the web app does not hold them. Whoever connects this service gets them from its operator.`
    });
  }
  // Without the record of the web app, nothing says more than "an API key".
  const type = plainText(ledger.valueAt(path, `${at}/auth_type`)).toLowerCase();
  const more = !context.webIds.has(assistant.key) && API_SIGN_IN[type];
  const raw = ['action_openapi_raw', 'raw_spec', 'json_schema']
    .map(key => ledger.valueAt(path, `${at}/${key}`))
    .find(value => !isBlankText(value));
  const inDescription = keysInDescription(descriptionOf(context, raw));
  if (more?.outcome) {
    const entry = tell('auth_type', {
      what,
      ...more,
      ...(inDescription && { why: sayKeys(inDescription) })
    });
    if (entry) entry.slot = `${slot}:auth`;
  } else if (more) {
    ledger.note({
      assistant: assistant.key,
      what: say`${what}: its settings`,
      outcome: 'manual',
      file: path,
      why: oauthInDescription(context, raw) || more.why
    });
  }
  if (!isSet('auth_type') && !isSet('auth/type')) {
    ledger.note({
      assistant: assistant.key,
      what,
      outcome: 'manual',
      file: path,
      why: inDescription
        ? sayKeys(inDescription)
        : oauthInDescription(context, raw) ||
          say`The export does not say how this action signed in. Look it up in the editor of the GPT.`
    });
  }
  for (const where of [
    'auth_type',
    'auth/type',
    'auth/authorization_type',
    'auth/custom_auth_header'
  ]) {
    if (!isSet(where)) continue;
    ledger.claim(path, `${at}/${where}`, {
      assistant: assistant.key,
      slot: `${slot}:auth`,
      what,
      reference: true
    });
  }
}

const isBlankText = value => value === undefined || value === null || value === '';

/** An API description as an object, or `undefined`. */
function descriptionOf({ files }, raw) {
  try {
    return typeof raw === 'string' ? files.parseYaml(raw) : raw;
  } catch {
    return undefined;
  }
}

/**
 * What the description of an API says about signing in with OAuth, and what is
 * still missing then. `''` when it says nothing.
 */
function oauthInDescription(context, raw) {
  const root = descriptionOf(context, raw);
  if (!isObject(root)) return '';
  // Swagger 2.0 has the addresses in the scheme itself.
  const schemes = [root.components?.securitySchemes, root.securityDefinitions]
    .filter(isObject)
    .flatMap(Object.values)
    .filter(isObject);
  const flows = schemes.flatMap(scheme => [
    scheme,
    ...(isObject(scheme.flows) ? Object.values(scheme.flows).filter(isObject) : [])
  ]);
  const all = key => [
    ...new Set(flows.map(flow => addressWithoutKey(plainText(flow[key]).trim())).filter(Boolean))
  ];
  const [signIn, token, discovery] = ['authorizationUrl', 'tokenUrl', 'openIdConnectUrl'].map(all);
  const scopes = [
    ...new Set(flows.flatMap(({ scopes: own }) => (isObject(own) ? Object.keys(own) : [])))
  ];
  const found = [
    signIn.length > 0 && say`authorization URL ${listed(signIn)}`,
    token.length > 0 && say`token URL ${listed(token)}`,
    discovery.length > 0 && say`OpenID Connect address ${listed(discovery)}`,
    scopes.length > 0 && say`scope ${listed(scopes)}`
  ].filter(Boolean);
  if (found.length === 0) return '';
  const missing = [
    say`client ID`,
    say`client secret`,
    signIn.length + discovery.length === 0 && say`authorization URL`,
    token.length + discovery.length === 0 && say`token URL`,
    scopes.length === 0 && 'scope'
  ].filter(Boolean);
  return say`The API description of the action names: ${joined(found, '; ')}. ChatGPT may have used other values, so compare them with the editor of the GPT. Missing in the export: ${joined(missing, ', ')}. Copy them from there if you want to connect this service.`;
}

/** What the Compliance API leaves out about a sign-in, by the type it states. */
const API_SIGN_IN = {
  service_http: {
    outcome: 'manual',
    why: say`It signs in with an API key. The Compliance API does not say how the key is sent (Basic, Bearer or a header of its own), and no export holds the key. Look it up in the editor of the GPT and enter it in iHub.`
  },
  oauth: {
    why: say`The Compliance API does not return the client ID, the addresses for signing in, the scope or the client secret. Copy them from the editor of the GPT if you want to connect this service.`
  }
};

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

/** A sign-in the record does not explain can stand in the description of the API. */
function statedAuth(context, auth, raw) {
  if (auth.type !== 'unknown') return auth;
  return keysInDescription(descriptionOf(context, raw))?.auth ?? auth;
}

function gizmoAuth(auth) {
  if (!isObject(auth)) return { type: 'unknown' };
  if (auth.type === 'none') return { type: 'none' };
  if (auth.type === 'oauth') {
    return { type: 'oauth-user' };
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
  const gizmo = gizmoOf(value);
  const display = displayOf(gizmo);
  const id = plainText(gizmo.id) || plainText(value.id);
  const starterKey =
    ['prompt_starters', 'conversation_starters', 'starters'].find(key =>
      Array.isArray(display[key])
    ) ?? 'prompt_starters';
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
    starters: textsOf(display[starterKey]),
    model: plainText(gizmo.model) || plainText(gizmo.default_model) || undefined
  });
  context.fromWeb.set(assistant, value);
  context.owned.push([path, at, assistant]);
  const inGizmo = gizmoAt(value, at);
  const inDisplay = displayAt(value, at);
  claimTexts(ledger, path, inDisplay, assistant, starterKey);
  ledger.claim(path, `${inGizmo}/instructions`, {
    assistant: assistant.key,
    slot: 'instructions',
    what: say`Instructions`
  });
  claimGreeting(ledger, path, inDisplay, assistant);
  for (const [tool, toolAt] of listsOf(value, at, 'tools')) {
    readTool(context, assistant, path, toolAt, tool);
  }
  for (const [file, fileAt] of listsOf(value, at, 'files')) {
    readGizmoFile(context, assistant, path, fileAt, file);
  }
  settleGizmo(ledger, path, at, assistant, value);
}

function claimGreeting(ledger, path, inDisplay, assistant) {
  ledger.claim(path, `${inDisplay}/welcome_message`, {
    assistant: assistant.key,
    slot: 'greeting',
    what: say`Welcome message`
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
      plainText(file.name)
        ? say`Bookkeeping of the file ${plainText(file.name)}`
        : say`Bookkeeping of a file`
    ])
  );
}

function settleGizmo(ledger, path, at, assistant, value) {
  const gizmo = gizmoOf(value);
  const inGizmo = gizmoAt(value, at);
  for (const key of ['model', 'default_model']) {
    ledger.claim(path, `${inGizmo}/${key}`, {
      assistant: assistant.key,
      slot: 'model',
      what: say`Recommended model`
    });
  }
  for (const key of ['profile_picture_url', 'profile_pic_id', 'emoji', 'theme']) {
    ledger.settle(path, `${displayAt(value, at)}/${key}`, {
      assistant: assistant.key,
      what: say`Picture`,
      outcome: 'lost',
      why: say`iHub apps use an icon and a colour. Choose them in the app editor.`
    });
  }
  settleCategories(ledger, path, `${displayAt(value, at)}/categories`, assistant);
  addAccess(assistant, describeRecipients(gizmo, assistant.access));
  for (const key of ['share_recipient', 'sharing', 'sharing_targets']) {
    ledger.claim(path, `${inGizmo}/${key}`, {
      assistant: assistant.key,
      slot: 'access',
      what: say`Sharing`
    });
  }
  for (const place of [`${inGizmo}/author`, `${inGizmo}/owner`, `${at}/owner`]) {
    ledger.settle(path, place, { assistant: assistant.key, ...AUTHOR });
  }
  if (value.gizmo)
    settleFacts(ledger, path, at, assistant, [['id', say`Bookkeeping of ChatGPT: ${'id'}`]]);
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
  ledger.settle(path, `${inGizmo}/training_disabled`, {
    assistant: assistant.key,
    what: say`Use of its chats for training (training_disabled)`,
    outcome: gizmo.training_disabled ? 'manual' : 'info',
    why: gizmo.training_disabled
      ? say`Its chats were kept out of the training of OpenAI. An iHub app has no such switch; what a provider may do with chats is part of your contract with it.`
      : say`iHub trains no models.`
  });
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
    'tags',
    'is_unified_connector'
  ];
  settleFacts(
    ledger,
    path,
    inGizmo,
    assistant,
    bookkeeping.map(key => [key, say`Bookkeeping of ChatGPT: ${key}`, parts[key]])
  );
  settleFacts(ledger, path, `${at}/product_features`, assistant, [
    [
      'attachments',
      say`Limits of ChatGPT uploads`,
      ['type', 'accepted_mime_types', 'image_mime_types', 'can_accept_all_mime_types']
    ]
  ]);
}

const AUTHOR = {
  what: say`Author`,
  outcome: 'lost',
  why: say`An iHub app has no author. The administrators look after it.`
};

/** Who the web app shared a GPT with: a word for everyone, and people or groups one by one. */
function describeRecipients({ share_recipient: recipient, sharing_targets: targets }, known) {
  const people = (Array.isArray(targets) ? targets : []).map(describePerson);
  return joined(
    [
      // The Compliance API uses other words for the same thing.
      !known && visibilityOf(recipient),
      people.length > 0 && say`shared with ${listed(people)}`
    ],
    '; '
  );
}

/** The web record of a GPT that is imported already: what only it knows. */
function enrichFromGizmo(context, assistant, { path, value, at }) {
  const { ledger, fromWeb } = context;
  if (fromWeb.has(assistant)) {
    settleCopy(ledger, path, at, assistant, 'GPT', fromWeb.get(assistant), ['profile_picture_url']);
    return;
  }
  fromWeb.set(assistant, value);
  context.owned.push([path, at, assistant]);
  const gizmo = gizmoOf(value);
  const inGizmo = gizmoAt(value, at);
  assistant.model ||= plainText(gizmo.model) || plainText(gizmo.default_model) || undefined;
  if (!assistant.greeting) {
    assistant.greeting = plainText(displayOf(gizmo).welcome_message);
    claimGreeting(ledger, path, displayAt(value, at), assistant);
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
    const auth = gizmoAuth(metadata.auth);
    // The web app tells more than the bare type of the Compliance API.
    if (auth.type !== 'unknown') action.auth = auth;
    claimAuth(context, path, `${toolAt}/metadata`, assistant, `action:${index}`, domain);
    for (const key of ['raw_spec', 'json_schema']) {
      if (!metadata[key]) continue;
      const same = sameDescription(context, action.openapi, metadata[key]);
      ledger.settle(path, `${toolAt}/metadata/${key}`, {
        assistant: assistant.key,
        what: say`Action ${domain}, second copy of its description`,
        outcome: same ? 'info' : 'lost',
        why: same ? '' : say`Differs from the copy that was imported.`
      });
    }
    settleFacts(ledger, path, toolAt, assistant, [
      ['id', say`Bookkeeping of the tool`],
      ['type', say`Action ${domain}, second copy`]
    ]);
    settleFacts(ledger, path, `${toolAt}/metadata`, assistant, [
      ['domain', say`Action ${domain}, second copy`],
      ['action_id', say`Action ID in ChatGPT`]
    ]);
    ledger.settle(path, `${toolAt}/metadata/privacy_policy_url`, {
      assistant: assistant.key,
      what: say`Privacy policy of ${domain}`,
      outcome: 'lost',
      why: say`An iHub integration has no field for it. Keep the address in your own records.`
    });
  }
  settleGizmo(ledger, path, at, assistant, value);
  // Texts and files that are the same in both records are one value; others are reported.
  const settleSecond = (where, what, same) =>
    ledger.settle(path, where, {
      assistant: assistant.key,
      what: say`Second copy (${what})`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : say`Differs from the Compliance API, which was used.`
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
  textsOf(displayOf(gizmo).prompt_starters).forEach(({ text }, index) =>
    settleSecond(
      `${displayAt(value, at)}/prompt_starters/${index}`,
      say`conversation starter ${index + 1}`,
      starters.includes(text)
    )
  );
  for (const [file, fileAt] of itemsOf(value.files, `${at}/files`)) {
    if (file.name && assistant.files.some(({ name }) => name === file.name)) {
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
        ].map(key => [key, say`Second copy (file ${file.name})`])
      );
    } else readGizmoFile(context, assistant, path, fileAt, file);
  }
}

// ---------------------------------------------------------------------------
// 4. Loose files

/** Fields of a file as claims: what the ledger calls each. */
const LOOSE_FIELDS = {
  instructions: say`Instructions`,
  name: say`Name`,
  description: say`Description`,
  model: say`Recommended model`
};

/** The names of the fields for a sentence. */
const SETUP_FIELD = {
  name: say`name`,
  description: say`description`,
  instructions: say`instructions`,
  starters: say`conversation starters`,
  capabilities: say`capabilities`,
  model: say`recommended model`,
  knowledge: say`knowledge files`,
  actions: say`actions`,
  privacy: say`privacy policy of the action`,
  category: say`category in the store`
};
/** The same with what a line on one file says beside them. */
const TOLD_FIELD = { ...SETUP_FIELD, signIn: say`sign-in of the action`, sharing: say`sharing` };

/** The fields of the files that stand for no field of a GPT, by their names. */
function unknownFields(sources) {
  return sources.flatMap(({ root, found }) => {
    const known = Object.values(found).map(({ at }) => at);
    return Object.keys(root)
      .filter(key => {
        const at = pointer(key);
        const isTaken = known.some(place => place === at || place.startsWith(`${at}/`));
        // `(start)` and the like are names this importer gave.
        const isKnown =
          /^(gpt[-_ ]?)?store([-_ ]?(listing|settings))?$/i.test(key) ||
          (fieldOf(key) === 'actions' && typeof root[key] === 'object');
        const isPerson = SHARED_WITH.test(key) || OWNER.test(key);
        return (
          !isTaken &&
          !isKnown &&
          !isPerson &&
          !/\)$/.test(key) &&
          !(isFlatRecord(root) && ['id', 'gizmo'].includes(key)) &&
          !NAMES_INSTRUCTIONS.test(key) &&
          !signInField({ [key]: root[key] })
        );
      })
      .map(key => (key.length > 60 ? `${key.slice(0, 59)}…` : key));
  });
}

/** Titles that say what a document is, not what the GPT is called. */
const TITLE_OF_DOCUMENT =
  /^(?:(?:my|our|the|custom|chat|gpts?|chatgpt|openai|set ?up|configuration|config|settings?|instructions?|documentation|docs?|guide|fields?|overview|template|builder|details|for|of|and|konfiguration|einrichtung|einstellungen|anleitung|vorlage|dokumentation|configuração|configuración|configurazione)(?:[\s:&/–-]+|$))+$/i;
const isName = title => !TITLE_OF_DOCUMENT.test(title.trim().slice(0, 200));

/** One GPT from files that do not say what they are; the report tells what was assumed. */
function readLooseFiles(context) {
  const { files, ledger, used } = context;
  const sorted = sortLooseFiles(files);
  const { instructions: path, api, fields: fieldPaths, skipped, empty } = sorted;
  if (!path) return;
  const textIn = file => (/\.(txt|md|markdown)$/i.test(file) ? files.text(file) : '');
  const main = readFields(files, path);
  const isNamedIn = isNamedBy(files, plainText(main.found.instructions.value));
  const lists = files.paths.filter(file => /(?:^|\/)readme[^/]*$/i.test(file)).map(textIn);
  const isListed = file => {
    const name = files.nameOf(file).toLowerCase();
    return lists.some(list => listsAsKnowledge(list, line => line.toLowerCase().includes(name)));
  };
  const about = new Map(
    sorted.knowledge.map(file => [
      file,
      aboutTheSetup(files, file, path, isNamedIn(file) || isListed(file))
    ])
  );
  /** Notes about the GPT itself: headings such as "Conversation starters". */
  const notes = sorted.knowledge.filter(file => about.get(file).fields.length > 0);
  /** Files with the content of another one: an export beside the originals. */
  const twins = twinsIn(
    files,
    sorted.knowledge.filter(file => !notes.includes(file))
  );
  const knowledge = sorted.knowledge.filter(file => !notes.includes(file) && !twins.has(file));
  let hasActions = false;
  /** Without an action, a privacy policy is a document like any other. */
  const isPolicy = file =>
    Boolean(api || sorted.brokenApis.length > 0 || hasActions) && about.get(file).isPrivacy;
  /** Whether nothing says that a file is something else than knowledge. */
  const isPlain = file => {
    const { isAdvice, isAddition, isStarters } = about.get(file);
    if (isNamedIn(file)) return true;
    return ![isAdvice, isAddition, isStarters, isPolicy(file)].some(Boolean);
  };
  const sources = [
    { path, ...main },
    ...fieldPaths.map(own => ({ path: own, ...readFieldFile(files, own) }))
  ];
  /** The first file that states a field, and where. */
  const placeOf = field => {
    const source = sources.find(({ found }) => found[field]);
    return source && { path: source.path, ...source.found[field] };
  };
  const textOf = field => plainText(placeOf(field)?.value).trim();
  const guess =
    main.title && isName(main.title)
      ? { name: main.title.trim(), from: 'heading' }
      : nameOfLooseFiles(files, path);
  const stated = textOf('name');
  const assistant = newAssistant(context, path, {
    name: stated || guess.name,
    description: plainText(placeOf('description')?.value),
    instructions: main.found.instructions.value,
    model: textOf('model') || undefined
  });
  const note = (what, why, more) =>
    ledger.note({ assistant: assistant.key, what, outcome: 'manual', why, ...more });
  for (const source of sources) {
    // A field another file has given stays out of the app, so the report shows all of it.
    for (const [field, { at, value }] of Object.entries(source.found)) {
      const key = at.slice(1);
      if (source.root[key] === value && typeof value === 'string' && value.length > 1900) {
        if (placeOf(field).path !== source.path) {
          source.root = { ...source.root, [key]: inParts(value.split(/\r?\n/)) };
        }
      }
    }
    ledger.addDocument(source.path, source.root);
    used.add(source.path);
    context.owned.push([source.path, '', assistant]);
  }
  for (const [field, what] of Object.entries(LOOSE_FIELDS)) {
    const place = placeOf(field);
    if (place) {
      ledger.claim(place.path, place.at, { assistant: assistant.key, slot: field, what });
    }
  }
  for (const { path: file, found } of sources.slice(1)) {
    if (!found.instructions) continue;
    const isSame = found.instructions.value.trim() === main.found.instructions.value.trim();
    ledger.settle(file, found.instructions.at, {
      assistant: assistant.key,
      what: say`Instructions, second copy`,
      outcome: isSame ? 'info' : 'lost',
      why: isSame
        ? say`The same as in ${path}.`
        : say`Differs from ${path}, which was used. Check which text is right.`
    });
  }
  readLooseSharing(context, assistant, sources);
  readLooseStarters(context, assistant, placeOf('starters'));
  settleSecondFields(context, assistant, sources);
  /** The only document called like the starters, when nothing else has them and its list is clear. */
  const starterFiles = knowledge.filter(file => about.get(file).isStarters);
  const starterFile =
    assistant.starters.length === 0 &&
    starterFiles.length === 1 &&
    starterFiles.find(file => about.get(file).starters.length > 0);
  if (starterFile) {
    const { starters } = about.get(starterFile);
    assistant.starters.push(...starters);
    ledger.note({
      assistant: assistant.key,
      what: say`Conversation starters from ${starterFile}`,
      outcome: 'changed',
      to: say`app › starterPrompts`,
      why: say`By its name, this file holds the conversation starters. Entries of its list that are now starters of the app: ${starters.length}. Compare them with ChatGPT.`,
      file: starterFile
    });
  }
  for (const { path: file, root, rest } of sources) {
    if (Object.hasOwn(root, NOT_READ)) {
      ledger.settle(file, pointer(NOT_READ), {
        assistant: assistant.key,
        what: say`Lines of ${file} outside the fields`,
        outcome: 'lost',
        why: say`They belong to no setting this importer knows, so the app did not get them. If one of them matters, add it by hand.`
      });
    }
    if (!rest || rest.left < 200) continue;
    const why = say`Only a part of ${file} is in the app: ${rest.all - rest.left} of ${rest.all} characters. The other ${rest.left} are not. They start with "${rest.first}". The lines of the report show them. If they belong to the instructions, add them by hand.`;
    if (file === path) assistant.whyInstructions = why;
    note(say`Rest of ${file}`, why, { file });
  }
  for (const { path: file, root } of sources) {
    for (const [key, value] of Object.entries(root)) {
      if (!NAMES_INSTRUCTIONS.test(key) || typeof value !== 'string' || file === path) continue;
      if (value.trim().split('/').at(-1).toLowerCase() !== files.nameOf(path).toLowerCase())
        continue;
      ledger.settle(file, pointer(key), {
        assistant: assistant.key,
        what: say`Name of the file with the instructions`,
        outcome: 'info'
      });
    }
    if (isFlatRecord(root)) {
      const at = isObject(root.gizmo) ? '/gizmo' : '';
      for (const place of ['/id', `${at}/id`]) {
        if (ledger.valueAt(file, place) === undefined) continue;
        ledger.settle(file, place, {
          assistant: assistant.key,
          what: say`ID in ChatGPT`,
          outcome: 'info'
        });
      }
    }
    if (!Object.hasOwn(root, HEADINGS)) continue;
    ledger.settle(file, pointer(HEADINGS), {
      assistant: assistant.key,
      what: Object.hasOwn(root, 'description')
        ? say`Title of the file with the description`
        : say`Text around the entries of a list`,
      outcome: 'lost',
      why: Object.hasOwn(root, 'description')
        ? say`It is no part of the description, so the app did not get it.`
        : say`Only the entries of the list moved. If a sentence belongs to one of them, add it by hand.`
    });
  }
  const known = readLooseCapabilities(context, assistant, placeOf('capabilities'));
  settleLooseLists(context, assistant, placeOf);

  const beside = [
    ...sorted.plugins.map(({ name }) => say`the plugin ${name}`),
    ...sorted.skills.filter(isSkill).map(file => say`the skill ${file}`)
  ];
  const others = [
    fieldPaths.length > 0 && say`more about the GPT: ${listed(fieldPaths)}`,
    api && say`API description: ${api}`,
    knowledge.length > 0 && say`knowledge: ${listed(knowledge)}`
  ].filter(Boolean);
  note(
    say`Read as one custom GPT, which is an assumption`,
    joined([
      say`The upload is no export of ChatGPT, only loose files. Read as instructions: ${path}.`,
      main.hasHeadings &&
        say`This file has headings like the fields of a GPT, so the text below each heading was taken as that field.`,
      others.length > 0 && say`Read as ${joined(others, '; ')}.`,
      sorted.isGuess &&
        say`These files may hold the instructions too: ${listed(sorted.versions)}. See their lines.`,
      beside.length > 0 &&
        say`The upload also holds ${listed(beside)}. That is no part of the GPT, so the app did not get it. To import a plugin or a skill as an app, upload it on its own.`,
      say`Check that they belong together.`
    ]),
    { file: path }
  );
  if (main.isWhole) {
    note(
      say`The whole file became the instructions`,
      say`No field with instructions was found in this TOML file. Remove from the instructions of the app what does not belong there.`,
      { file: path }
    );
  }
  if (!stated) {
    const why = {
      heading: say`This importer found no field with the name of the GPT. The name comes from the first heading. Change it in the app if it is wrong.`,
      file: say`This importer found no field with the name of the GPT. The name comes from the file name. Change it in the app if it is wrong.`,
      folder: say`This importer found no field with the name of the GPT. The name comes from the folder. Change it in the app if it is wrong.`,
      readme: say`This importer found no field with the name of the GPT. The name comes from the title of the README file. Change it in the app if it is wrong.`
    }[guess.from];
    const what = say`Name "${assistant.name}" is an assumption`;
    if (guess.from === 'heading') {
      ledger.settle(path, pointer('(title)'), {
        assistant: assistant.key,
        what,
        outcome: 'manual',
        to: say`app › name`,
        why
      });
    } else {
      note(
        what,
        why ||
          say`This importer found no field with the name of the GPT, and neither the file name nor a folder tells it. Give the app its name.`,
        { file: path }
      );
    }
  }
  if (main.title && guess.from !== 'heading') {
    ledger.settle(path, pointer('(title)'), {
      assistant: assistant.key,
      what: say`First heading of ${path}`,
      outcome: 'info',
      why: say`It is the title of the document, not a setting of the GPT.`
    });
  }
  const spare = unknownFields(sources);
  const actions = readLooseActions(context, assistant, sources);
  hasActions = actions.hasActions;
  const policies = knowledge.filter(isPolicy);
  const missing = [
    !stated && 'name',
    !assistant.description.trim() && 'description',
    assistant.starters.length === 0 && 'starters',
    !assistant.model && 'model',
    !known && 'capabilities',
    !knowledge.some(isPlain) && !placeOf('knowledge') && 'knowledge',
    api
      ? !placeOf('privacy') && !actions.hasPrivacy && !policies.length && 'privacy'
      : !actions.hasActions && 'actions'
  ].filter(Boolean);
  // Without an action the report does not ask for its privacy policy, but a file can have it.
  const wanted = [...missing, ...(api ? [] : ['privacy']), 'category'];
  /**
   * The texts about the GPT that tell of a setting, and of which. What it should
   * know is no source: a document about models says nothing of the GPT.
   */
  const readmes = skipped.filter(file => /^readme/i.test(files.nameOf(file)));
  const setups = sorted.knowledge.filter(file => notes.includes(file) || about.get(file).isAdvice);
  const tellers = [
    ...readmes.map(file => {
      // A server or a collection has a name and a description of its own.
      const isElse = isAboutElse(textIn(file));
      const fields = settingsIn(textIn(file));
      return {
        file,
        fields: isElse ? fields.filter(field => !['name', 'description'].includes(field)) : fields
      };
    }),
    ...setups.map(file => ({ file, fields: settingsIn(textIn(file), true) })),
    ...sorted.knowledge
      .filter(file => !setups.includes(file) && tellsSignIn(textIn(file)))
      .map(file => ({ file, fields: ['signIn'] })),
    // The instructions can have a heading for the sign-in or for publishing. What they say
    // to the model is about something else.
    {
      file: path,
      fields: settingsInHeadings(textIn(path)).filter(field =>
        ['signIn', 'sharing'].includes(field)
      )
    }
  ].filter(({ fields }) => fields.length > 0);
  const tell = field =>
    tellers.filter(({ fields }) => fields.includes(field)).map(({ file }) => file);
  const unknown = [
    ...missing.filter(field => field !== 'name').map(field => SETUP_FIELD[field]),
    say`picture`,
    tell('category').length > 0 && SETUP_FIELD.category
  ].filter(Boolean);
  /** What a file tells of, for its own line. */
  const toldBy = (file, names = TOLD_FIELD) =>
    (tellers.find(teller => teller.file === file)?.fields ?? [])
      .map(field => names[field])
      .filter(Boolean);
  /** `README.md (conversation starters, capabilities)` */
  const hints = tellers.flatMap(({ file, fields }) => {
    const found = wanted.filter(field => fields.includes(field));
    if (notes.includes(file) || found.length === 0) return [];
    return [
      say`${file} (${joined(
        found.map(field => SETUP_FIELD[field]),
        ', '
      )})`
    ];
  });
  const openings = missing.includes('description')
    ? readmes.filter(
        file =>
          hasOpening(textIn(file), assistant.name) &&
          !hints.some(hint => String(hint).startsWith(`${file} `) && /description/.test(hint))
      )
    : [];
  note(
    say`Settings not known: ${joined(unknown, ', ')}`,
    joined([
      say`This importer did not find them in the files. That does not mean that the GPT had none. Look them up in ChatGPT, or in the product the files come from, and in your files, and add them by hand.`,
      notes.length > 0 && say`Look first in ${listed(notes)}, which seems to describe the setup.`,
      hints.length > 0 &&
        say`Words for some of them stand in ${joined(hints, ', ')}. Look there too.`,
      openings.length > 0 && say`The first sentence in ${listed(openings)} may be the description.`,
      spare.length > 0 &&
        say`The files also have fields this importer does not know: ${listed(spare, 10)}. One of them may be what is missing.`
    ])
  );
  const signIns = sources.flatMap(({ path: file, root }) => {
    const field = signInField(root);
    return field ? [{ ...field, path: file }] : [];
  });
  signIns.push(...actions.signIns);
  const texts = sorted.knowledge.filter(
    file => /\.(txt|md|markdown)$/i.test(file) && signInInText(files.text(file)).length > 0
  );
  if (api) {
    const words = tell('signIn').filter(file => !texts.includes(file));
    readLooseApi(context, assistant, api, { signIns, texts, words });
  }
  actions.settleRest();
  for (const file of knowledge) {
    ledger.addFile(file, files.bytes(file));
    used.add(file);
    ledger.claim(file, '', {
      assistant: assistant.key,
      slot: `file:${assistant.files.length}`,
      what: say`File ${file}`
    });
    const name = knowledgeName(files, file);
    assistant.files.push({
      name,
      bytes: files.bytes(file),
      ...(/^(?:instructions?|anweisung(?:en)?|instruktionen)$/i.test(
        foldersOf(file).at(-1) ?? ''
      ) && {
        why: say`It lies in the folder of the instructions, so it may be a part of them. The app has it as knowledge. If it is a part, add its text to the instructions.`
      }),
      ...(about.get(file).isStarters && {
        why:
          file === starterFile
            ? say`Its list also became the conversation starters of the app. The file is knowledge of the app too.`
            : say`By its name, this file holds conversation starters. It moved as knowledge only. If the GPT had these starters, add them to the app by hand.`
      }),
      ...(about.get(file).isAddition && {
        why: say`This file holds a text for the start or the end of the instructions. Add it there. The app has it only as a file of its project.`
      }),
      ...(sorted.listedAsKnowledge.has(file) && {
        why: say`This is another version of the instructions. ${sorted.listedAsKnowledge.get(file)} names it among the knowledge files, so it is one of them here too. The instructions of the app are those of ${path}.`
      }),
      ...(isPolicy(file) && {
        why: say`By its name, this seems to be the privacy policy of the action. An iHub integration has no field for it. It moved as knowledge.`
      }),
      ...(about.get(file).isAdvice && {
        why:
          toldBy(file).length > 0
            ? say`By its name and its text, this file seems to tell how to set up or publish a GPT. It moved as knowledge. It has words for these settings: ${joined(toldBy(file), ', ')}. Copy from it what is missing in the app.`
            : say`By its name and its text, this file seems to tell how to set up or publish a GPT. It moved as knowledge.`
      }),
      ...(name !== files.nameOf(file) && {
        why: say`The file had no ending, so iHub could not tell how to read it. It holds text and is now called ${name}.`
      })
    });
  }
  for (const [file, first] of twins) {
    ledger.addFile(file, files.bytes(file));
    used.add(file);
    ledger.settle(file, '', {
      assistant: assistant.key,
      what: say`File ${file}`,
      outcome: 'info',
      why: say`The same file as ${first}. The project of the app has it once.`
    });
  }
  if (startsWithPasteNote(assistant.instructions)) {
    note(
      say`Note at the start of the instructions`,
      say`The first lines of the instructions seem to tell people where to paste the text. They moved with it. If they are no part of the instructions, remove them in the app.`,
      { slot: 'instructions' }
    );
  }
  const hasAction = sorted.brokenApis.length > 0 || hasActions;
  if (!api && (hasAction || (tell('actions').length > 0 && tell('signIn').length > 0))) {
    note(
      say`Sign-in of the action`,
      joined([
        !hasAction && say`This matters only if the GPT had an action.`,
        say`No API description could be used, so there is no integration for the action. Look up in the editor of the GPT how it signed in and which privacy policy it had. No export holds its key.`,
        tell('signIn').length > 0 &&
          say`Words about signing in stand in ${listed(tell('signIn'))}. Look there how the action signed in, and compare it with the editor of the GPT.`
      ])
    );
  }
  for (const file of sorted.knowledge.filter(one => about.get(one).isAddition)) {
    note(
      say`Addition to the instructions: ${file}`,
      say`This file holds a text for the start or the end of the instructions. Add it there: the app has it only as a file of its project.`,
      { file }
    );
  }
  for (const file of notes) {
    ledger.addFile(file, files.bytes(file));
    used.add(file);
    const names = about.get(file).fields.map(field => SETUP_FIELD[field]);
    ledger.settle(file, '', {
      assistant: assistant.key,
      what: say`File ${file}`,
      outcome: 'manual',
      why: say`This file seems to describe how the GPT was set up. It has headings for: ${joined(names, ', ')}. Copy from there what is missing in the app. It was left out of the knowledge. If the GPT used it as knowledge, add it to the project of the app by hand.`
    });
  }
  for (const file of sorted.brokenApis) settleBrokenApi(context, assistant, file);
  for (const file of sorted.versions) {
    ledger.addDocument(file, readFields(files, file).root);
    used.add(file);
    ledger.settle(file, '', {
      assistant: assistant.key,
      what: say`Instructions, another version: ${file}`,
      outcome: 'manual',
      why: sorted.isGuess
        ? say`More than one file may hold the instructions. ${path} was used, because its name and its text fit best. That is an assumption. If this file is the right one, put its text into the app. If these are two GPTs, upload them one at a time.`
        : sorted.isMarked
          ? say`The upload holds more than one version of the instructions. ${path} was used, because its name or a note in the files says that this one goes into ChatGPT. That is an assumption. Put this version into the app if it is the better one.`
          : say`The upload holds longer and shorter versions of the instructions. ${path} was used: it is the longest one that fits the 8,000 characters a GPT takes, or the shortest if none fits. iHub takes longer texts too, so put this version into the app if it is the better one.`
    });
  }
  for (const file of sorted.copies) {
    ledger.addFile(file, files.bytes(file));
    used.add(file);
    ledger.settle(file, '', {
      assistant: assistant.key,
      what: say`Instructions, second copy`,
      outcome: 'info',
      why: say`The same as in ${path}.`
    });
  }
  settleSkills(context, assistant, sorted.skills);
  settlePlugins(context, assistant, sorted.plugins);
  noteOpenPlaces(context, assistant, [...readmes, ...setups].map(textIn));
  for (const [list, outcome, why] of [
    [
      sorted.apiParts,
      'info',
      sorted.isNamedApi
        ? say`Another API description. The configuration of the GPT names ${api}, so only that one was used.`
        : say`A part of ${api}, which holds all of its operations, so only that one was used.`
    ],
    [
      sorted.unknown,
      'lost',
      say`ChatGPT and iHub do not read this kind of file as knowledge, so it was left out. The import works without it.`
    ],
    [
      skipped,
      'lost',
      say`A file with this name is mostly about the folder, not about the GPT, so it was left out. If the GPT used it, add it to the project of the app by hand.`
    ],
    [empty, 'info', say`Empty in the export.`]
  ]) {
    for (const file of list) {
      ledger.addFile(file, files.bytes(file));
      used.add(file);
      const names = toldBy(file, SETUP_FIELD);
      ledger.settle(file, '', {
        assistant: assistant.key,
        what: say`File ${file}`,
        outcome,
        why:
          list === skipped && names.length > 0
            ? joined([why, say`It has words for these settings: ${joined(names, ', ')}.`])
            : why
      });
    }
  }
  noteUnknownSharing(context, assistant, tell('sharing'));
}

/** A file name as people write it in a text: `Price list.pdf`, `price_list`. */
const asWritten = name =>
  savedName(name)
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();

/** Tells of a file whether the instructions name it, with its ending or, for a name of several words, without. */
function isNamedBy(files, instructions) {
  const text = ` ${asWritten(instructions)} `;
  return file => {
    const name = asWritten(files.nameOf(file));
    const stem = name.replace(/\.[a-z\d]{1,8}$/, '');
    return text.includes(name) || (stem.includes(' ') && stem.length > 9 && text.includes(stem));
  };
}

/** Files with the same content as one before them: `Map` of the second one to the first. */
function twinsIn(files, paths) {
  const first = new Map();
  const twins = new Map();
  for (const path of paths) {
    const print = fingerprint(files.bytes(path));
    if (first.has(print)) twins.set(path, first.get(print));
    else first.set(print, path);
  }
  return twins;
}

/** Two files can hold the same starters, and only the second one their short titles. */
function takeTitles(ledger, assistant, { path, at, value }) {
  if (!Array.isArray(value) || value.length !== assistant.starters.length) return;
  value.forEach((entry, index) => {
    const starter = assistant.starters[index];
    const title = isObject(entry) ? plainText(entry.title) : '';
    if (!title.trim() || starter.title || title === starter.text) return;
    starter.title = title;
    ledger.claim(path, `${at}/${index}/title`, {
      assistant: assistant.key,
      slot: `starter:${index}`,
      what: say`Conversation starter`,
      reference: true
    });
  });
}

/** A field that a second file states too: the first one was used. */
function settleSecondFields({ ledger }, assistant, sources) {
  const plain = value =>
    canonical(typeof value === 'string' ? value.trim() : [value].flat().map(textOfEntry));
  for (const [field, what] of [
    ['name', LOOSE_FIELDS.name],
    ['description', LOOSE_FIELDS.description],
    ['model', LOOSE_FIELDS.model],
    ['starters', say`Conversation starter`],
    ['capabilities', say`Capabilities`]
  ]) {
    const [first, ...others] = sources.filter(({ found }) => found[field]);
    for (const { path, found } of others) {
      const isSame = plain(found[field].value) === plain(first.found[field].value);
      if (isSame && field === 'starters') {
        takeTitles(ledger, assistant, { path, ...found[field] });
      }
      ledger.settle(path, found[field].at, {
        assistant: assistant.key,
        what: say`${what}, second copy`,
        outcome: isSame ? 'info' : 'lost',
        why: isSame
          ? say`The same as in ${first.path}.`
          : say`Differs from ${first.path}, which was used. Check which text is right.`
      });
    }
  }
}

/** The text of an entry of a list, also of `{ title, text }`. */
const textOfEntry = entry => {
  const key = ['text', 'prompt', 'message', 'title'].find(
    one => isObject(entry) && plainText(entry[one]).trim()
  );
  return key ? plainText(entry[key]) : plainText(entry);
};

const SHARED_WITH =
  /^(?:shared?[-_ ]?with|sharing|visibility|access|audience|freigabe|sichtbarkeit)$/i;
const OWNER = /^(?:owner|author|creator|created[-_ ]?by|maintainer|eigentümer|autor)$/i;

/** Who could use the GPT and who made it, in a file of settings. */
function readLooseSharing({ ledger }, assistant, sources) {
  for (const { path, root } of sources) {
    for (const [key, value] of Object.entries(root)) {
      if (SHARED_WITH.test(key)) {
        const people = Array.isArray(value) ? value.map(describePerson) : [];
        const text = isObject(value)
          ? describeSharing(value)
          : people.length > 0
            ? say`shared with ${listed(people)}`
            : visibilityOf(value);
        if (!plainText(text)) continue;
        addAccess(assistant, text);
        ledger.claim(path, pointer(key), {
          assistant: assistant.key,
          slot: 'access',
          what: say`Sharing`
        });
      } else if (OWNER.test(key)) {
        ledger.settle(path, pointer(key), { assistant: assistant.key, ...AUTHOR });
      }
    }
  }
}

/** The files of skills beside a GPT: iHub takes skills in another place. */
function settleSkills({ files, ledger, used }, assistant, paths) {
  for (const path of paths) {
    const isText = isSkill(path);
    if (isText) {
      const { data, body } = splitFrontMatter(files, files.text(path));
      ledger.addDocument(path, { ...data, '(text)': body });
    } else ledger.addFile(path, files.bytes(path));
    used.add(path);
    ledger.settle(path, '', {
      assistant: assistant.key,
      what: isText ? say`Skill ${path}` : say`File of a skill: ${path}`,
      outcome: 'manual',
      why: say`It is a skill beside the GPT, not a part of its instructions, so the app did not get it. If you need it, add it under Admin → Skills.`
    });
  }
}

/** The files of plugins beside a GPT, all but their skills. */
function settlePlugins({ files, ledger, used }, assistant, plugins) {
  for (const { name, manifests, files: paths } of plugins) {
    for (const path of paths) {
      const root = manifests.includes(path) ? files.json(path) : undefined;
      if (isObject(root)) ledger.addDocument(path, root);
      else ledger.addFile(path, files.bytes(path));
      used.add(path);
      ledger.settle(path, '', {
        assistant: assistant.key,
        what: say`Plugin ${name}: ${path}`,
        outcome: 'manual',
        why: say`It is a plugin beside the GPT, not a part of it, so the app did not get it. If you need it, upload the plugin on its own.`,
        secret: mayBeSecret
      });
    }
  }
}

/** `[COMPANY_NAME]`, `[insert your company]`, `{{company}}`: something the maker of a GPT fills in. */
const OPEN_PLACE =
  /\[(?:[A-ZÄÖÜ][A-ZÄÖÜ\d]{0,30}(?:_[A-ZÄÖÜ\d]{1,30}){1,5}|(?:[Ii]nsert|INSERT|[Yy]our|YOUR|[Ee]nter|ENTER|[Ii]hr|IHR|[Hh]ier) [^\]\n[]{1,60})\](?![(:])|\{\{[ \t]?[\w -]{1,40}\}\}/g;
/** `[COMPANY]` without a sign of its own: only a step such as "Replace [COMPANY] with …" tells. */
const PLAIN_PLACE = /\[[A-ZÄÖÜ][A-ZÄÖÜ\d /-]{1,40}\](?![(:])/g;
const REPLACE =
  /(?<![\p{L}\d])(replace|fill in|fill out|customi[sz]e|change|ersetz\p{L}*|ausfüll\p{L}*|anpass\p{L}*|remplac\p{L}*|reemplaz\p{L}*|sostitui\p{L}*|substitu\p{L}*)(?![\p{L}\d])/iu;

/** The name of a document in a text, with its folder. */
const FILE_IN_TEXT =
  /(?<![\p{L}\d_./<>{}\]*%-])[\p{L}\d][\p{L}\d_./-]{0,100}\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|json|html?|rtf|odt|ya?ml)(?![\p{L}\d_-]|\.[\p{L}\d])/giu;
/** The model is told to read it. */
const READS =
  /(?<![\p{L}\d])(see|read|use|consult|open|check|search|refer to|look (?:in|at|up)|according to|based on|siehe|lies|lesen|nutze|verwende|laut|öffne|durchsuche|voir|lis|consulte[rz]?|leggi|leia)(?![\p{L}\d])/iu;
/** The model writes it, or a person brings it. */
const WRITES =
  /(?<![\p{L}\d])(writes?|creates?|saves?|generates?|exports?|outputs?|produces?|names?|call(?:ed)?|quotes?|cites?|follows?|attach|includes?|shares?|updates?|appends?|return|download|user(?:'?s)?|their|uploads?|uploaded|runs?|commands?|results?|schreib\p{L}*|erstell\p{L}*|speicher\p{L}*|erzeug\p{L}*|nutzer\p{L}*)(?![\p{L}\d])/iu;

const MAY_MAKE_FILES =
  /(?:\.(?:md|markdown|txt|rst|py|js|mjs|cjs|ts|sh|bash|ps1|bat|toml|ya?ml)|(?:^|\/)(?:package\.json|Makefile))$/i;
const IS_TEXT = /\.(?:md|markdown|txt|rst|ya?ml)$/i;
/** The first words of `Price list 2024.pdf`: behind a quotation mark, at the start of an entry, or in capitals. */
function wholeName(before) {
  const [, quoted] = /["“„«`']([\p{L}\d][^"“”„«»`'\n]{0,80}[ ])$/u.exec(before) ?? [];
  // `report --out plan.json` in quotation marks is a command.
  if (quoted && /^[\p{Lu}\d]/u.test(quoted) && !COMMAND.test(quoted) && !/(?:^| )-/.test(quoted)) {
    return quoted;
  }
  const [, entry] =
    /^[ \t]*(?:[-*+•]|\d{1,3}[.)])[ \t]+((?:[\p{L}\d][\p{L}\d&_-]*[ ]){1,8})$/u.exec(before) ?? [];
  const [, capitals = ''] = /(?:^|[ (])((?:[\p{Lu}\d][\p{L}\d&_-]*[ ]){1,6})$/u.exec(before) ?? [];
  const found = entry ?? capitals;
  // `See Hotels.pdf` and `Read the hotels.pdf` name only the last word.
  const words = found.split(' ');
  const verb = words.findLastIndex(
    word =>
      READS.test(word) ||
      WRITES.test(word) ||
      // `A Documentation.pdf` is a name, `a documentation.pdf` is not.
      /^(?:[Tt]he|a|[Aa]n|[Ii]n|[Aa]nd|[Oo]r|[Dd]er|[Dd]ie|[Dd]as|[Uu]nd|[Oo]der)$/.test(word)
  );
  return words.slice(verb + 1).join(' ');
}

/** `budget.xlsx the user uploads` */
const BROUGHT =
  /^[`"'“”„*]{0,3} (?:(?:that|which) )?(?:(?:the |your )?(?:users?|customers?|clients?)|they|der nutzer|die nutzer)(?![\p{L}\d])/iu;

/** `rows.csv is created by the script`, `rows.csv (generated)` */
const IS_MADE =
  /^[^\p{L}\d.!?]{0,4}(?:(?:is|are|was|will|be|gets?|file|that|which|then|later|automatically|wird|wurde|ist|später)[ \t]+){0,4}(?:generated|created|written|built|produced|made|exported|saved|updated|erstellt|erzeugt|geschrieben|gespeichert)(?![\p{L}\d])/iu;
/** A command a person runs: `/export`, `python make.py`, "run the script". */
const COMMAND =
  /(?<![\p{L}\d/._-])(?:\/[a-z][\w-]*(?![\w/.])|(?:run|running|execute|command|script|terminal|befehl|skript|ausführen|python3?|node|npm|npx|yarn|pnpm|bash|curl|uv|pip)(?![\p{L}\d_-]))/iu;
/** `npm run report > plan.json`, `export --out plan.json` */
const MADE_BY_COMMAND = /(?:>|(?<![\w-])(?:-o|--out(?:put)?(?:-file)?))[ \t=]{0,3}["']?$/;

/** "Run the script", in a line above the name of its result. */
const RUNS_COMMAND =
  /(?<![\p{L}\d])(?:runs?|executes?|starts?)[ \t]+(?:the|a|this|your)[ \t]+(?:[\w-]+[ \t]+)?(?:command|script|program)(?![\p{L}\d])/iu;
/** A program that writes: `open('a.csv', 'w')`, `df.to_csv('a.csv')`. A line that only names a file reads it. */
const PROGRAM_WRITES = /(?:["']w[bt+]?["']|write|dump|save|to_(?:csv|excel|json)|creat|export|>)/i;

/** Where the last match in a text starts, or -1. */
const lastOf = (pattern, text) =>
  [...text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))].at(-1)?.index ?? -1;

/**
 * The names of documents in the instructions: `read` are those the model is
 * told to read. `other` are those that the model, a person or a command may
 * make, by any line of the texts, or of which the instructions say nothing.
 */
function filesNamed(text, others) {
  const names = [];
  const read = new Set();
  const made = new Set();
  const isIn = [text, ...others].flatMap((one, at) => {
    let isCode = false;
    const lines = one.split('\n').map(line => line.slice(0, 2000).replaceAll('**', ''));
    return lines.map((line, index) => {
      if (/^[ \t]*(?:```|~~~)/.test(line)) isCode = !isCode;
      return {
        line,
        isOwn: at === 0,
        isCode,
        above: lines
          .slice(Math.max(0, index - 6), index)
          .filter(one => one.trim())
          .slice(-3)
      };
    });
  });
  for (const { line, isOwn, isCode, above } of isIn) {
    for (const { 0: last, index: end } of line.matchAll(FILE_IN_TEXT)) {
      const name = wholeName(line.slice(Math.max(0, end - 100), end)) + last;
      const index = end + last.length - name.length;
      const before = line.slice(Math.max(0, index - 100), index);
      const sentence = before.split(/[.!?;]\s/).pop();
      const after = line.slice(index + name.length, index + name.length + 40);
      const isRun = isOwn
        ? COMMAND.test(line) && !(READS.test(sentence) && !COMMAND.test(sentence))
        : [line, ...above].some(one => COMMAND.test(one));
      if (isOwn) names.push(name);
      if (
        (WRITES.test(sentence) && lastOf(WRITES, sentence) > lastOf(READS, sentence)) ||
        BROUGHT.test(after) ||
        IS_MADE.test(after) ||
        MADE_BY_COMMAND.test(before) ||
        isRun ||
        (isOwn && above.some(one => RUNS_COMMAND.test(one))) ||
        (isCode && !isOwn && PROGRAM_WRITES.test(line))
      ) {
        made.add(name.toLowerCase());
      } else if (isOwn && READS.test(sentence)) read.add(name.toLowerCase());
    }
  }
  const isRead = name => read.has(name.toLowerCase()) && !made.has(name.toLowerCase());
  const all = [...new Set(names)];
  return { read: all.filter(isRead), other: all.filter(name => !isRead(name)) };
}

/**
 * The entries of a list below a heading or a sentence for the knowledge files,
 * without an ending: `- Price list 2024 – all hotels`. Only those the upload does not hold.
 */
function documentsIn(text, files) {
  const known = files.paths.map(path =>
    asWritten(files.nameOf(path).replace(/\.[a-z\d]{1,8}$/i, ''))
  );
  const found = [];
  let isList = false;
  for (const line of text.split(/\r?\n/).map(one => one.slice(0, 300))) {
    const [, entry] = /^[ \t]*(?:[-*+•]|\d{1,3}[.)])[ \t]+(\S.*)$/.exec(line) ?? [];
    if (!entry) {
      if (line.trim())
        isList = LISTS_DOCUMENTS.test(line) && /^[ \t]*(?:#|\*\*)|[:：][ \t*]*$/.test(line);
      continue;
    }
    if (!isList) continue;
    const name = entry
      .replace(/\*\*|__|["“”„`]/g, '')
      .split(/[ \t][–—-][ \t]|[:：(]/)[0]
      .trim();
    const words = name.split(/[ \t]+/);
    // A sentence says what to do with the files. A name is short and starts with a capital letter.
    const isName =
      words.length <= 7 &&
      name.length > 3 &&
      /^[\p{Lu}\d]/u.test(name) &&
      !/[.?!]/.test(name) &&
      !READS.test(words[0]) &&
      !WRITES.test(words[0]);
    if (isName && !known.some(one => one.includes(asWritten(name)))) found.push(name);
  }
  return [...new Set(found)];
}
const LISTS_DOCUMENTS =
  /(?<![\p{L}\d])(?:knowledge (?:files?|base|documents?|sources?)|(?:attached|uploaded|reference|source) (?:files?|documents?)|wissensdateien|wissensdatenbank|hochgeladenen? (?:dateien|dokumente)|arquivos de conhecimento|archivos de conocimiento|fichiers de connaissances?)(?![\p{L}\d])/iu;

/** What in the instructions points to something that is not there. `notes` tell how to set up the GPT. */
function noteOpenPlaces({ files, ledger }, assistant, notes) {
  const text = assistant.instructions;
  const steps = [text, ...notes].flatMap(one => one.split('\n')).filter(line => REPLACE.test(line));
  const plain = (text.match(PLAIN_PLACE) ?? []).filter(place =>
    steps.some(step => step.includes(place))
  );
  const open = [...new Set([...(text.match(OPEN_PLACE) ?? []), ...plain])];
  if (open.length > 0) {
    ledger.note({
      assistant: assistant.key,
      slot: 'instructions',
      what: say`Open placeholders in the instructions`,
      outcome: 'manual',
      why: say`The instructions seem to hold placeholders that somebody has to fill in: ${listed(open, 10)}. The text moved as it is. Fill them in in the app, unless the model is meant to write them.`
    });
  }
  const nameOf = path => savedName(path.slice(path.lastIndexOf('/') + 1)).toLowerCase();
  const known = new Set(files.paths.map(path => savedName(files.nameOf(path)).toLowerCase()));
  // What a command makes stands in any text beside the instructions, or in the program itself.
  const programs = files.paths
    .filter(path => MAY_MAKE_FILES.test(path) && files.bytes(path).length < 300_000)
    // All of a program is code, so it stands here as a block of it.
    .map(path => (IS_TEXT.test(path) ? '' : '```\n') + files.text(path))
    .filter(one => one.trim() !== text.trim());
  const isMissing = name =>
    !known.has(nameOf(name)) &&
    // `Read Hotels.pdf` can stand for `Hotels.pdf`, whatever word is in front of it.
    !known.has(nameOf(name.slice(name.lastIndexOf(' ') + 1)));
  const named = filesNamed(text, programs);
  const names = [...named.read.filter(isMissing), ...documentsIn(text, files)];
  const doubtful = named.other.filter(isMissing);
  if (names.length > 0) {
    ledger.note({
      assistant: assistant.key,
      slot: 'instructions',
      what: say`Files the instructions name`,
      outcome: 'manual',
      why: say`The instructions name files that the upload does not hold under this name: ${listed(names, 10)}. Compare them with the files of the project, and correct the name or add the file.`
    });
  }
  if (doubtful.length > 0) {
    ledger.note({
      assistant: assistant.key,
      slot: 'instructions',
      what: say`Files that may be made later`,
      outcome: 'info',
      why: say`The instructions also name files that the upload does not hold: ${listed(doubtful, 10)}. The GPT, a person or a program may make them. If one of them is a document the GPT read, add it to the project.`
    });
  }
}

/**
 * Fields of a configuration file that belong to the store or to an action. An
 * action itself moves with its API description.
 */
function readLooseActions({ ledger }, assistant, sources) {
  const signIns = [];
  let hasPrivacy = false;
  for (const { path, root } of sources) {
    for (const key of Object.keys(root)) {
      const at = pointer(key);
      if (/^(gpt[-_ ]?)?store([-_ ]?(listing|settings))?$/i.test(key)) {
        ledger.settle(path, at, {
          assistant: assistant.key,
          what: say`Entry in the GPT store`,
          outcome: 'lost',
          why: say`iHub has no store. An app has a name, a description and categories.`,
          secret: mayBeSecret
        });
      }
      if (fieldOf(key) !== 'actions' || typeof root[key] !== 'object') continue;
      const actions = Array.isArray(root[key])
        ? root[key].map((action, index) => [action, at + pointer(index)])
        : [[root[key], at]];
      for (const [action, actionAt] of actions) {
        if (!isObject(action)) continue;
        const field = signInField(action);
        if (field) signIns.push({ ...field, at: actionAt + field.at, path });
        const privacy = Object.keys(action).find(name => fieldOf(name) === 'privacy');
        if (privacy) {
          hasPrivacy = true;
          ledger.settle(path, actionAt + pointer(privacy), {
            assistant: assistant.key,
            what: say`Privacy policy of the action`,
            outcome: 'manual',
            why: say`An iHub integration has no field for it. Keep the address in your own records.`
          });
        }
      }
    }
  }
  /** What is left of the actions once the sign-in has its line. */
  const settleRest = () => {
    for (const { path, root } of sources) {
      for (const key of Object.keys(root).filter(name => fieldOf(name) === 'actions')) {
        if (root[key] === null || typeof root[key] !== 'object') continue;
        ledger.settle(path, pointer(key), {
          assistant: assistant.key,
          what: say`Actions as ${path} has them`,
          outcome: 'manual',
          why: say`Compare them with the integrations of the app. An action moves only with its API description.`,
          secret: mayBeSecret
        });
      }
    }
  };
  const hasActions = sources.some(({ root }) =>
    Object.keys(root).some(
      name =>
        fieldOf(name) === 'actions' &&
        root[name] !== false &&
        // An object among the leaves is an empty one.
        !leavesOf(root[name]).every(
          ([, leaf]) => typeof leaf === 'object' || saysNone(asText(leaf))
        )
    )
  );
  return { signIns, hasActions, hasPrivacy, settleRest };
}

/** Starters as a list, or as one text with a line for each. */
function readLooseStarters({ ledger }, assistant, place) {
  if (!place) return;
  const claim = (at, text) => {
    ledger.claim(place.path, at, {
      assistant: assistant.key,
      slot: `starter:${assistant.starters.length}`,
      what: say`Conversation starter`,
      // One value can hold several lines, and only one of them is this starter.
      ...(typeof place.value === 'string' && { reference: true })
    });
    assistant.starters.push({ text });
  };
  if (typeof place.value === 'string') {
    for (const text of entriesOf(place.value)) claim(place.at, text);
    return;
  }
  place.value.forEach((entry, index) => {
    const at = place.at + pointer(index);
    const key = ['text', 'prompt', 'message', 'title'].find(
      one => isObject(entry) && plainText(entry[one]).trim()
    );
    const text = key ? entry[key] : plainText(entry);
    if (!text.trim()) return;
    const starter = assistant.starters.length;
    claim(`${at}${key ? pointer(key) : ''}`, text);
    if (!key) return;
    const title = ['title', 'label', 'name'].find(
      one => one !== key && plainText(entry[one]).trim()
    );
    if (title) {
      assistant.starters[starter].title = plainText(entry[title]);
      ledger.claim(place.path, at + pointer(title), {
        assistant: assistant.key,
        slot: `starter:${starter}`,
        what: say`Conversation starter`,
        reference: true
      });
    }
    settleFacts(
      ledger,
      place.path,
      at,
      assistant,
      ['id', 'order', 'index', 'position'].map(name => [name, say`Order of the starters`])
    );
  });
}

const SWITCH = { true: 'on', false: 'off' };

/** `{ type: 'browser' }` as `browser`; what is no text stays one that nobody knows. */
function capabilityText(entry) {
  if (!isObject(entry)) return plainText(entry);
  const name = ['type', 'name', 'id', 'capability', 'tool']
    .map(key => plainText(entry[key]).trim())
    .find(Boolean);
  const isOff = [entry.enabled, entry.active, entry.on].includes(false);
  return name ? `${name}${isOff ? ': off' : ''}` : asText(entry);
}

/** @returns {boolean} Whether the file says which capabilities the GPT had. */
function readLooseCapabilities({ ledger }, assistant, place) {
  if (!place) return false;
  const { value, at, path } = place;
  const entries =
    typeof value === 'string'
      ? entriesOf(value).map(text => [text, at])
      : Array.isArray(value)
        ? value.map((entry, index) => [capabilityText(entry), at + pointer(index)])
        : Object.entries(value).map(([key, entry]) => [
            [key, typeof entry === 'boolean' ? SWITCH[entry] : plainText(entry)].join(': '),
            at + pointer(key)
          ]);
  const settle = (place, outcome, why) =>
    ledger.settle(path, place, {
      assistant: assistant.key,
      what: say`Capabilities`,
      outcome,
      why
    });
  let isKnown = false;
  for (const [text, entryAt] of entries) {
    const tool = TOOL_CAPABILITY.get(text);
    const found = tool ? { capability: tool, isOn: true } : capabilityIn(text);
    if (found) {
      isKnown = true;
      const { capability, isOn } = found;
      assistant.capabilities[capability] = assistant.capabilities[capability] || isOn;
      ledger.claim(path, entryAt, {
        assistant: assistant.key,
        slot: `capability:${capability}`,
        what: CAPABILITY_NAME[capability],
        reference: true
      });
    } else if (saysNone(text)) {
      isKnown = true;
      settle(entryAt, 'info', say`The file says that there are none.`);
    } else {
      settle(
        entryAt,
        'manual',
        say`This importer cannot tell which capability this means. Set it in the app editor.`
      );
    }
  }
  return isKnown;
}

/** Fields that only name something: the files, the actions and the privacy policy. */
function settleLooseLists({ ledger }, assistant, placeOf) {
  for (const [field, what, why] of [
    [
      'knowledge',
      say`Knowledge files the text names`,
      say`Compare them with the files of the project, and add what is missing.`
    ],
    [
      'actions',
      say`Actions the text names`,
      say`Compare them with the integrations of the app. An action moves only with its API description.`
    ],
    [
      'privacy',
      say`Privacy policy of the action`,
      say`An iHub integration has no field for it. Keep the address in your own records.`
    ]
  ]) {
    const place = placeOf(field);
    if (!place) continue;
    const isNone =
      typeof place.value === 'string'
        ? saysNone(place.value)
        : Object.keys(place.value).length === 0;
    ledger.settle(place.path, place.at, {
      assistant: assistant.key,
      what,
      outcome: isNone ? 'info' : 'manual',
      why: isNone ? say`The file says that there are none.` : why
    });
  }
}

/**
 * The sign-in of the only action of loose files: by its API description, by a
 * field of the files, or by a document that names its settings.
 */
function looseSignIn(context, assistant, root, { signIns, texts, words }) {
  const keys = keysInDescription(root);
  const oauth = oauthInDescription(context, root);
  const stated = signIns.find(({ auth }) => auth.type !== 'unknown');
  const others = words.filter(file => !signIns.some(({ path }) => path === file));
  const why = joined([
    keys && sayKeys(keys),
    oauth,
    signIns.length > 0 &&
      say`${listed([...new Set(signIns.map(({ path }) => path))])} says how the action signed in. See the line on it.`,
    texts.length > 0 &&
      say`The settings of the sign-in seem to stand in ${listed(texts)}. Look there for its addresses, the scope and the client ID.`,
    others.length > 0 &&
      say`Words about signing in stand in ${listed(others)}. Look there how the action signed in, and compare it with the editor of the GPT.`
  ]);
  const inDescription = keys && !oauth ? keys.auth : { type: 'unknown' };
  return {
    auth: inDescription.type === 'unknown' && !oauth && stated ? stated.auth : inDescription,
    why:
      why ||
      say`This importer found nothing in the files that says how this action signed in. Look it up in the editor of the GPT.`
  };
}

function readLooseApi(context, assistant, path, places) {
  const { files, ledger, used } = context;
  const root = /\.json$/i.test(path) ? files.json(path) : files.yaml(path);
  const name = plainText(root.info?.title) || files.nameOf(path);
  const { auth, why } = looseSignIn(context, assistant, root, places);
  // As its text: a description that only is written differently is still the same.
  ledger.addDocument(path, files.text(path));
  used.add(path);
  assistant.actions.push({ name, openapi: files.text(path), auth });
  ledger.claim(path, '', {
    assistant: assistant.key,
    slot: 'action:0',
    what: say`Action ${name}`
  });
  for (const { path: file, at } of places.signIns) {
    ledger.settle(file, at, {
      assistant: assistant.key,
      what: say`Sign-in of ${name}, as ${file} has it`,
      outcome: 'manual',
      why: say`An admin compares it with the sign-in of the integration. Keys are never taken over.`
    });
  }
  ledger.note({
    assistant: assistant.key,
    what: say`Sign-in of ${name}`,
    outcome: 'manual',
    file: path,
    why
  });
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
  context.isOnlySkill = skills.length > 0 && plugins.size === 0 && used.size === 0;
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
        what: say`Instructions`,
        why: say`The plugin holds no skill, so there is nothing to make an assistant from.`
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
  context.owned.push([skillPath, '', assistant]);
  ledger.claim(skillPath, pointer(textKey), {
    assistant: assistant.key,
    slot: 'instructions',
    what: say`Instructions`
  });
  if (displayName) {
    settleFacts(ledger, skillPath, '', assistant, [['name', say`Technical name of the skill`]]);
  } else {
    ledger.claim(skillPath, '/name', { assistant: assistant.key, slot: 'name', what: say`Name` });
  }
  const description = { assistant: assistant.key, slot: 'description', what: say`Description` };
  ledger.claim(skillPath, '/description', description);

  const folder = dirOf(skillPath);
  for (const path of files.paths) {
    // A skill inside the folder of another one keeps its own files.
    const taken = context.knowledge.get(path);
    if ((used.has(path) && !taken) || isSkill(path) || nearest(folders, path) !== folder) continue;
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
    if (taken) {
      assistant.files.push({ name: files.nameOf(path), bytes: files.bytes(path) });
      ledger.note({
        assistant: assistant.key,
        what: say`File ${inside}`,
        outcome: 'info',
        file: path,
        why: say`The GPT "${taken[0].assistant.name}" has the same file. Its line there says what became of it.`
      });
      continue;
    }
    ledger.addFile(path, files.bytes(path));
    used.add(path);
    if (/^scripts\//.test(inside)) {
      ledger.settle(path, '', {
        assistant: assistant.key,
        what: say`Script ${inside}`,
        outcome: 'lost',
        why: say`iHub runs no scripts for an app.`
      });
      continue;
    }
    assistant.files.push({ name: files.nameOf(path), bytes: files.bytes(path) });
    ledger.claim(path, '', {
      assistant: assistant.key,
      slot: `file:${index}`,
      what: say`File ${inside}`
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
  const twin = context.assistants.find(
    other =>
      other !== assistant && !isSkill(other.key) && spoken(other.name) === spoken(assistant.name)
  );
  if (twin) {
    ledger.note({
      assistant: assistant.key,
      what: say`Second app for the same GPT`,
      outcome: 'manual',
      file: skillPath,
      why: say`The upload holds "${twin.name}" twice: as a plugin and as a record of the GPT with more settings. Each became an app. If both are the same GPT, keep the one from the record.`
    });
  } else {
    if (!plugin) {
      ledger.note({
        assistant: assistant.key,
        what: say`Skill read as a custom GPT, which is an assumption`,
        outcome: 'manual',
        file: skillPath,
        why: say`The upload has no "plugin.json", which every plugin of OpenAI's migration has. Its skill became an app. If it is only a skill, delete the app and add the skill under Admin → Skills.`
      });
    }
    ledger.note({
      assistant: assistant.key,
      what: say`Actions, recommended model, capabilities${assistant.starters.length > 0 ? '' : say`, conversation starters`} and sharing`,
      outcome: 'lost',
      why: say`${plugin ? say`OpenAI's migration does not put them into the plugin.` : say`A skill does not hold them.`} If this GPT had them, look them up in ChatGPT before 28 February 2027 and add them by hand.`
    });
  }
  return assistant;
}

const isPluginPart = path => /^(\.?mcp\.json|\.app\.json|hooks\/|assets\/)/.test(path);

const PLUGIN_FACTS = ['$schema', 'name', 'version', 'skills'].map(key => [
  key,
  say`Bookkeeping of the plugin`
]);

/** Texts for the list of plugins in ChatGPT, and where they stand in a manifest. */
const LISTING = [
  ['shortDescription', say`short description`],
  ['longDescription', say`long description`],
  ['category', 'category'],
  ['capabilities', say`list of what it can do`],
  ['developerName', 'developer'],
  ['websiteURL', 'website'],
  ['privacyPolicyURL', say`privacy policy`],
  ['termsOfServiceURL', say`terms of service`]
];

function settleListing(ledger, path, faceAt, assistant) {
  const places = [
    ...LISTING.map(([key, what]) => [`${faceAt}/${key}`, what]),
    ['/homepage', 'website'],
    ['/repository', say`source code`],
    ['/license', 'licence'],
    ['/keywords', 'keywords']
  ];
  for (const [where, what] of places) {
    ledger.settle(path, where, {
      assistant: assistant?.key,
      what: say`Listing of the plugin: ${what}`,
      outcome: 'lost',
      why: say`ChatGPT showed it in the list of plugins. An iHub app shows its name and description only.`
    });
  }
  ledger.settle(path, '/extensions/com.openai/onboardingSkill', {
    assistant: assistant?.key,
    what: say`Skill that ChatGPT showed first`,
    outcome: 'lost',
    why: say`Every skill is an app of its own in iHub. None of them opens first.`
  });
}

function settleAuthorAndPictures(ledger, path, faceAt, assistant) {
  settleListing(ledger, path, faceAt, assistant);
  ledger.settle(path, '/author', {
    assistant: assistant?.key,
    what: say`Author`,
    outcome: 'lost',
    why: say`An iHub app has no author. The administrators look after it.`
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
  context.owned.push([path, '', assistant]);
  const second = (key, what, same) =>
    ledger.settle(path, `/interface/${key}`, {
      assistant: assistant.key,
      what: say`${what} of the skill`,
      outcome: same ? 'info' : 'lost',
      why: same
        ? say`The same text is already there.`
        : say`The app has another one, from the plugin.`
    });
  if (plainText(face.display_name) === displayName) {
    ledger.claim(path, '/interface/display_name', {
      assistant: assistant.key,
      slot: 'name',
      what: say`Name`
    });
  } else second('display_name', say`Name`, false);
  if (plainText(face.short_description) === assistant.description) {
    ledger.claim(path, '/interface/short_description', {
      assistant: assistant.key,
      slot: 'description',
      what: say`Description`
    });
  } else second('short_description', say`Short description`, false);
  const prompt = plainText(face.default_prompt);
  if (prompt !== '') {
    ledger.claim(path, '/interface/default_prompt', {
      assistant: assistant.key,
      slot: `starter:${prompts.length < assistant.starters.length ? prompts.length : prompts.findIndex(({ text }) => text === prompt)}`,
      what: say`Conversation starter`
    });
  }
  for (const key of ['icon_small', 'icon_large', 'brand_color']) {
    ledger.settle(path, `/interface/${key}`, pictureFate(assistant));
  }
  const byItself = ledger.valueAt(path, '/policy/allow_implicit_invocation');
  ledger.settle(path, '/policy/allow_implicit_invocation', {
    assistant: assistant.key,
    what: say`When ChatGPT uses the skill by itself`,
    outcome: 'info',
    why: say`${byItself === false ? say`Only when a person chose it` : say`Whenever it fitted`}. People open an app themselves.`
  });
  const tools = ledger.valueAt(path, '/dependencies/tools');
  (Array.isArray(tools) ? tools : []).forEach((tool, index) => {
    if (!isObject(tool) || tool.type !== 'mcp') return;
    const at = `/dependencies/tools/${index}`;
    const name = plainText(tool.value) || say`tools ${index + 1}`;
    readMcpServer(context, [assistant], path, at, name, { ...tool, type: tool.transport });
    settleFacts(ledger, path, at, assistant, [
      ['type', say`Kind of connection`],
      ['value', say`Name of the MCP server`],
      ['description', say`Description of the MCP server`],
      ['transport', say`Kind of connection`]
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

/** Documents of the upload that name a server and tell how to sign in. */
function textsOnSignIn({ files }, name, address) {
  const host = new URL(address).host;
  return files.paths.filter(path => {
    if (!/\.(?:md|markdown|txt)$/i.test(path) || files.bytes(path).length > 300_000) return false;
    const text = files.text(path);
    const isAbout =
      text.includes(host) ||
      asWritten(path).includes(asWritten(name)) ||
      asWritten(text).includes(asWritten(name));
    return isAbout && settingsIn(text).includes('signIn');
  });
}

/** One MCP server, for every app that comes out of its plugin. */
function readMcpServer(context, assistants, path, at, name, config) {
  const { ledger } = context;
  const [first, ...others] = assistants;
  const what = say`MCP server ${name}`;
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
        why: say`The server belongs to the whole plugin, so this app has it too. An admin has to connect it once.`
      });
    }
    if (address.hidden) {
      ledger.note({
        assistant: first.key,
        what: say`Key in the address of ${what}`,
        outcome: 'manual',
        why: say`The address held a part that may be a key. The connection has it without that part. An admin has to add it.`
      });
    }
    settleFacts(ledger, path, at, first, [['type', say`Kind of connection`]]);
  } else {
    for (const key of ['type', 'url', 'command', 'args', 'cwd']) {
      ledger.settle(path, `${at}/${key}`, {
        assistant: first.key,
        what,
        outcome: 'lost',
        why: config.command
          ? say`It is a program on the computer of the person. An app in iHub connects to servers on the network only, unless an admin sets the program up on the iHub server.`
          : say`It has no complete web address, so an admin has to connect it by hand.`,
        // A program often gets its key as an argument.
        secret: key === 'args' || key === 'url'
      });
    }
  }
  for (const key of MCP_SECRETS) {
    // The names of headers and variables are no secret, and an admin needs them.
    const names = isObject(config[key]) ? Object.keys(config[key]) : [];
    ledger.settle(path, `${at}/${key}`, {
      assistant: first.key,
      what: say`Sign-in and settings of ${what}: ${key}`,
      outcome: 'manual',
      why: say`${names.length > 0 ? say`It sets ${listed(names)}. ` : ''}The values may be keys, so the report hides them. An admin has to enter them in iHub.`,
      secret: true
    });
  }
  ledger.settle(path, `${at}/extensions/com.openai/auth`, {
    assistant: first.key,
    what: say`Sign-in of ${what}`,
    outcome: 'manual',
    why: say`An admin sets the sign-in up again when connecting the server.`
  });
  const texts = address ? textsOnSignIn(context, name, address.url) : [];
  if (texts.length > 0) {
    ledger.note({
      assistant: first.key,
      what: say`Sign-in of ${what} in a document`,
      outcome: 'manual',
      why: say`Words about signing in stand in ${listed(texts)}. Look there before an admin connects the server.`
    });
  }
  for (const key of ['enabled_tools', 'disabled_tools']) {
    ledger.settle(path, `${at}/${key}`, {
      assistant: first.key,
      what: say`${key === 'enabled_tools' ? say`Tools it could use` : say`Tools it could not use`} of ${what}: ${listed([ledger.valueAt(path, `${at}/${key}`)].flat().map(plainText).filter(Boolean))}`,
      outcome: 'manual',
      why: say`An admin picks the actions when connecting the server.`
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
        what: say`Connected app ${name || key}`,
        outcome: 'manual',
        why: say`ChatGPT connected it with an ID that works in ChatGPT only. An admin has to connect the same service in iHub, and people sign in again.`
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
        ledger.settle(path, at, fact(first, say`Name of a file of the plugin`));
      } else if (value !== null && typeof value === 'object') read(path, at, value);
    }
  }
  const enter = (path, key, read) => {
    const content = files.json(path);
    if (used.has(path) || !isObject(content)) return;
    ledger.addDocument(path, content);
    used.add(path);
    settleFacts(ledger, path, '', first, [['$schema', say`Bookkeeping of the plugin`]]);
    // Older files hold the entries without a list around them.
    if (content[key] !== null && typeof content[key] === 'object') {
      read(path, pointer(key), content[key]);
    } else if (!(key in content)) read(path, '', content);
  };
  for (const path of servers) enter(path, 'mcpServers', readServers);
  for (const path of apps) enter(path, 'apps', readApps);
  if (assistants.length === 1) {
    for (const path of [...servers, ...apps, ...manifests]) {
      if (!ledger.has(path)) continue;
      const name = manifests.includes(path) && plainText(ledger.valueAt(path, '/name'));
      context.owned.push([path, '', first, name ? say`Plugin ${name}` : '']);
    }
  }
  settlePluginFiles(context, root, assistants.length === 1 ? first : null);
}

/** Pictures and hooks of a plugin; its other files stay without an owner. */
function settlePluginFiles({ files, ledger, used }, root, assistant) {
  for (const path of files.paths) {
    if (used.has(path) || !path.startsWith(root)) continue;
    const inside = path.slice(root.length);
    const isPicture = /^assets\/.*\.(png|jpe?g|svg|webp|gif|ico)$/i.test(inside);
    if (!isPicture && !/^hooks\//.test(inside)) continue;
    ledger.addFile(path, files.bytes(path));
    used.add(path);
    ledger.settle(
      path,
      '',
      isPicture
        ? pictureFate(assistant)
        : {
            assistant: assistant?.key,
            what: say`Program ${inside} that ran by itself (hook)`,
            outcome: 'lost',
            why: say`iHub runs no programs for an app.`
          }
    );
  }
}

const pictureFate = assistant => ({
  assistant: assistant?.key,
  what: say`Picture`,
  outcome: 'lost',
  why: say`iHub apps use an icon and a colour. Choose them in the app editor.`
});

function settleManifest(context, assistant, path, manifest, faceAt) {
  const { ledger } = context;
  ledger.claim(path, `${faceAt}/displayName`, {
    assistant: assistant.key,
    slot: 'name',
    what: say`Name`
  });
  const many = Array.isArray(ledger.valueAt(path, `${faceAt}/defaultPrompt`));
  textsOf([ledger.valueAt(path, `${faceAt}/defaultPrompt`) ?? []].flat()).forEach(
    (_starter, index) =>
      ledger.claim(path, `${faceAt}/defaultPrompt${many ? `/${index}` : ''}`, {
        assistant: assistant.key,
        slot: `starter:${index}`,
        what: say`Conversation starter`
      })
  );
  if (manifest.description === assistant.description) {
    ledger.settle(path, '/description', fact(assistant, say`Second copy of the description`));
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
    ['/description', say`Description of the plugin`],
    [`${faceAt}/displayName`, say`Name of the plugin`],
    [`${faceAt}/defaultPrompt`, say`Conversation starters of the plugin`]
  ]) {
    ledger.settle(path, where, {
      what,
      outcome: 'lost',
      why: say`The plugin holds ${count} skills and each became an app of its own. This text does not say which one it belongs to.`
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
        ? say`Second manifest of the plugin`
        : say`Second manifest of the plugin: ${at.slice(1)}`,
      outcome: same ? 'info' : 'lost',
      why: same ? '' : say`The plugin has two manifests. The other one was used, and it differs.`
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
    what:
      taken === 1
        ? say`1 question with its old answer`
        : say`${taken} questions with their old answers`,
    outcome: 'info',
    why: say`The first question of each chat is used for the comparison. iHub does not take over old chats.`
  });
  for (const [count, what, why] of [
    [
      attached,
      attached === 1
        ? say`1 chat began with a picture or a file`
        : say`${attached} chats began with a picture or a file`,
      say`The export does not hold what was attached.`
    ],
    [
      unanswered,
      unanswered === 1
        ? say`1 chat has no question with an answer`
        : say`${unanswered} chats have no question with an answer`,
      say`There is nothing to compare.`
    ]
  ]) {
    if (count === 0) continue;
    ledger.note({
      file: path,
      what,
      outcome: 'info',
      why: say`Not used for the comparison. ${why}`
    });
  }
  if (other > 0) {
    ledger.note({
      file: path,
      what: other === 1 ? say`1 chat without a GPT` : say`${other} chats without a GPT`,
      outcome: 'lost',
      why: say`iHub does not take over old chats.`
    });
  }
  for (const [gpt, count] of missing) {
    ledger.note({
      file: path,
      what: count === 1 ? say`GPT ${gpt} (1 chat)` : say`GPT ${gpt} (${count} chats)`,
      outcome: 'lost',
      why: context.assistants.some(({ key }) => isSkill(key))
        ? say`People used this GPT. No configuration in this upload has its ID; a plugin does not say which GPT it was made from.`
        : say`People used this GPT, but no configuration in this upload has its ID.`
    });
  }
}
