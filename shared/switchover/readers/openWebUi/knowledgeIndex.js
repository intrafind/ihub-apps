// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText } from '../../ledger.js';
import { baseName, firstText, isObject, isText, listOf } from './values.js';

/**
 * Which file list and which ZIP file belong to which knowledge base.
 *
 * @module shared/switchover/readers/openWebUi/knowledgeIndex
 */

/** A name as Open WebUI may have changed it for a file name: letters and digits only. */
const norm = text =>
  asText(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

const normAscii = text => norm(asText(text).replace(/[^\x20-\x7e]/g, ''));

/** What a file or folder name can mean: `knowledge-export-hr (1).zip` → `hr`. */
function namesIn(segment) {
  const plain = segment.replace(/\.(zip|json)$/i, '').replace(/(?<!\s)\s*\(\d+\)$/, '');
  const short = plain
    .replace(/^knowledge[-_ ]+(export[-_ ]+)?/i, '')
    .replace(/(?<![-_ ])[-_ ]+files$/i, '');
  return [norm(plain), norm(short)].filter(Boolean);
}

/** The ID Open WebUI puts before the name of an uploaded file. */
export const STORED = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_/i;

/** The names a file can have in Open WebUI: a ZIP adds `.txt` to all but text files. */
export const namesOfExtract = path => {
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
export function indexKnowledge(context) {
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

export const isCollection = entry =>
  entry.type === 'collection' || (!['file', 'note'].includes(entry.type) && !isObject(entry.file));

export const fileName = file =>
  firstText(file.filename, file.meta?.name, file.name) || asText(file.id ?? '');
