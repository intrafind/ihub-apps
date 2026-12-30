// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText, plainText, pointer } from '../../ledger.js';
import { attemptRecord } from '../support.js';
import { baseName, count, firstText, isObject, settleKeys } from './values.js';

/**
 * What a record is. No export says which format it is in, so records are known by their keys.
 *
 * @module shared/switchover/readers/openWebUi/records
 */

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

/** A note comes with its text in `data`; `name` belongs to a note that is an entry of an assistant. */
const isNote = value =>
  isObject(value) &&
  typeof value.id === 'string' &&
  typeof value.title === 'string' &&
  'data' in value &&
  'updated_at' in value &&
  !['name', 'content', 'command', 'chat'].some(key => key in value);

/** An entry of the history of a prompt: the whole prompt of that day in `snapshot`. */
const isPromptVersion = value =>
  isObject(value) && typeof value.prompt_id === 'string' && isObject(value.snapshot);

/** The connections to tool servers: in the configuration, or alone as the admin page loads them. */
const isConfig = value =>
  isObject(value) &&
  (Array.isArray(value.TOOL_SERVER_CONNECTIONS) ||
    Array.isArray(value['tool_server.connections']) ||
    Array.isArray(value.tool_server?.connections) ||
    (isObject(value.ui) && isObject(value.openai) && isObject(value.ollama)));

/** In the order they are asked; the first two hold every assistant. */
export const KINDS = [
  ['config', isConfig],
  ['model', isModel],
  ['function', isFunction],
  ['tool', isTool],
  ['prompt', isPrompt],
  ['promptVersion', isPromptVersion],
  ['skill', isSkill],
  ['knowledge', isKnowledge],
  ['file', isFileRecord],
  ['group', isGroup],
  ['folder', isFolder],
  ['person', isPerson],
  ['note', isNote]
];

/** Kinds no other product writes: one of them is enough to know the export. */
export const TELLING = new Set([
  'config',
  'model',
  'function',
  'tool',
  'prompt',
  'promptVersion',
  'skill'
]);

/** The records of a JSON file, whether it is a list, a page of one or a single record. */
export function findRecords(root) {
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

export function enterDocuments(context) {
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
          what: say`More entries`,
          why: say`Entries in the list: ${root.total}, in this file: ${listed}. Export the other pages too.`
        });
      }
      attemptRecord(context, null, () =>
        settleKeys(ledger, path, '', null, say`Paging of the list`, ['total', 'page', 'limit'])
      );
    }
  }
}

const recordName = kind => value => {
  const name = firstText(value.name, value.title, value.filename) || asText(value.id ?? '');
  return say`${KIND_NAME[kind]} ${name}`;
};

/** Tell the ledger what stands where, so that every line can name it. */
export function nameRecords({ ledger, records }) {
  for (const { kind, value, at, path } of records) {
    if (kind === 'config' || kind === 'valves') continue;
    let name = recordName(kind)(value);
    if (kind === 'prompt') name = promptName(value);
    if (kind === 'promptVersion') name = promptName(value.snapshot);
    if (kind === 'model') {
      const model = value.info || value;
      name = say`Base model ${firstText(value.name, model.name, value.id)}`;
      if (model.base_model_id) name = firstText(model.name, value.name, value.id);
    }
    ledger.record(path, at, { name });
  }
}

const isEmptyList = root =>
  (Array.isArray(root) && root.length === 0) ||
  (isObject(root) && Array.isArray(root.items) && root.items.length === 0);

export const KIND_NAME = {
  model: say`Model`,
  tool: say`Tool`,
  function: say`Function`,
  prompt: say`Prompt`,
  promptVersion: say`Prompt`,
  note: say`Note`,
  skill: say`Skill`,
  knowledge: say`Knowledge base`,
  group: say`Group`,
  file: say`File`,
  folder: say`Folder`,
  person: say`Person`
};

export function promptName(value) {
  const title = firstText(value.name, value.title);
  return say`Prompt ${plainText(value.command).replace(/^\/?/, '/')}${title ? ` (${title})` : ''}`;
}
