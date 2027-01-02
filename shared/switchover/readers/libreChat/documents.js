// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText, pointer } from '../../ledger.js';
import { nameLeftovers } from '../support.js';
import { info } from './fates.js';
import { KINDS, findRecords, parseFile } from './records.js';
import { readServerFile, serverFileOf } from './server.js';
import { attemptRecord } from '../support.js';
import { baseName, isEmpty, isObject, isText, textOf } from './values.js';

/**
 * The files of an upload: read, sorted by kind of record, and grouped by assistant.
 *
 * @module shared/switchover/readers/libreChat/documents
 */

/** Collections of a full database copy that hold people and passwords. Never shown. */
const PRIVATE_COLLECTION =
  /^(?:.*\.)?(users|sessions|tokens|keys|pluginauths|agentsecrets|agentapikeys)\.(json|jsonl|ndjson)$/i;

/** Enter every structured file and sort its records by kind; the rest are file contents. */
export function openDocuments(context) {
  const { files, ledger, of } = context;
  for (const [kind] of KINDS) of[kind] = [];
  const documents = [];
  for (const path of files.paths) {
    if (PRIVATE_COLLECTION.test(baseName(path))) {
      ledger.addFile(path, files.bytes(path));
      ledger.settle(path, '', {
        what: say`Collection ${baseName(path)}`,
        outcome: 'lost',
        secret: true,
        why: say`People, sign-ins and stored keys are not imported. Sign-in is set up in iHub, and an admin enters the keys of tools again. Delete this file when you no longer need it.`
      });
      continue;
    }
    const server = serverFileOf(files, path);
    if (server) {
      attemptRecord(context, null, () => readServerFile(context, path, server));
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
    // A message is one value: its fields do not matter to anyone, and there can be millions.
    ledger.addDocument(
      path,
      root,
      records.filter(({ kind }) => kind === 'chat').map(({ at }) => at)
    );
    attemptRecord(context, null, () => settleListFields(ledger, path, root));
    for (const record of records) {
      of[record.kind].push({ ...record, path });
      const name = nameOfRecord(record);
      if (name) ledger.record(path, record.at, { name });
    }
  }
}

const NAMED_BY = 'name title displayTitle filename serverName command domain'.split(' ');
const RECORD_NAME = {
  agent: say`Assistant`,
  preset: say`Preset`,
  action: say`Action`,
  mcp: say`MCP server`,
  skill: say`Skill`,
  skillFile: say`File of a skill`,
  file: say`File`,
  chat: say`Conversation`,
  promptGroup: say`Prompt`,
  prompt: say`Prompt`,
  group: say`Group`,
  role: say`Role`,
  accessRole: say`Right`
};

/** `Skill ladder-check`, or `''` for a record without a name. */
function nameOfRecord({ kind, value }) {
  const name = NAMED_BY.map(key => textOf(value[key])).find(isText);
  return name ? say`${RECORD_NAME[kind] || say`Record`} ${name}` : '';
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
      ledger.settle(path, pointer(key), info(say`Paging of the list`));
    }
  }
  if (root.has_more === true) {
    ledger.note({
      what: say`More entries`,
      file: path,
      why: say`The list says that more entries follow. This file does not hold all of them; export the next pages too.`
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
export function groupById(records, idOf) {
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

export function groupAgents(context) {
  const groups = groupById(
    context.of.agent,
    ({ value, path, at }) => textOf(value.id) || path + at
  );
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

/** Every line about a record of an assistant names it, also those on fields nobody knows. */
export function ownRecords({ of, ledger }) {
  for (const record of Object.values(of).flat()) {
    const { owner, path, at, kind } = record;
    if (!owner) continue;
    const isAssistant = ['agent', 'preset'].includes(kind);
    nameLeftovers(ledger, path, at, owner, isAssistant ? '' : nameOfRecord(record));
  }
}
