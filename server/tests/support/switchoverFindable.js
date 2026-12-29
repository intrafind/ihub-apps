// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The check an admin would do by hand: take any value of the export and look
 * for it. It is in iHub, or a line of the report names it together with the
 * thing it belongs to. The importer's own account ("entered equals accounted")
 * proves only that each value got a fate, not that anyone can find it.
 *
 * It reads the export and the finished report and nothing of the importer.
 */
import assert from 'node:assert/strict';
import { parseXml } from '../../../shared/switchover/xml.js';

const isContainer = value => value !== null && typeof value === 'object';
const flat = text => String(text).replace(/\s+/g, ' ').trim();

/** Fields that hold an ID, a date, a checksum or the type of a record: nobody looks for these. */
const BOOKKEEPING =
  /^(_?id|__v|.*_ids?|.*[a-z]Ids?|\$oid|\$date|\$kind|hash|.*_hash|.*(created|updated|_active)_?at|.*(created|updated)At|timestamp)$/i;

const NAME_FIELDS = [
  'name',
  'title',
  'filename',
  'label',
  'command',
  'display_name',
  'displayName',
  'displayname'
];

/** What people call a thing. One without a name goes by its ID, or by its place in the file. */
function namesOf(value, at) {
  if (Array.isArray(value) || !isContainer(value)) return [];
  const texts = NAME_FIELDS.map(key => value[key]).filter(
    text => typeof text === 'string' && text.trim()
  );
  if (texts.length > 0) return texts.map(flat);
  return typeof value.id === 'string' && value.id ? [value.id, at].filter(Boolean) : [];
}

/** Every value that is not empty, with its fields and the names of what it stands in. */
function* valuesOf(value, fields = [], owners = [], key = [], at = '') {
  if (!isContainer(value)) {
    if (value !== null && value !== undefined && flat(value) !== '')
      yield { value, fields, owners, at };
    return;
  }
  const own = namesOf(value, at);
  // In a list of properties the key is a name as well.
  const next = own.length > 0 ? [...owners, [...own, ...key]] : owners;
  const isList = Array.isArray(value);
  for (const [name, child] of Object.entries(value)) {
    const below = `${at}/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
    yield* valuesOf(child, isList ? fields : [...fields, name], next, isList ? [] : [name], below);
  }
}

/** Every text in iHub's parts, and those inside a text that is JSON. */
function textsIn(assistants) {
  const texts = new Set();
  const visit = value => {
    if (value instanceof Uint8Array) return;
    if (isContainer(value)) Object.values(value).forEach(visit);
    else if (typeof value === 'string') texts.add(flat(value));
  };
  visit(assistants);
  return texts;
}

/** Whether a line is about a file and not about a value in it. A secret one shows no content. */
const isWholeFile = (line, file) =>
  [{ path: line.path, value: line.preview }, ...line.parts].some(
    part =>
      part.path === '' &&
      (part.file ?? line.file) === file &&
      /(^|, )\d+ bytes, checksum|^••••$/.test(part.value)
  );

/** Every field name in a place and in a value that is shown as JSON. */
const fieldsIn = ({ path, value }) => [
  ...path
    .split('/')
    .slice(1)
    .map(key => key.replace(/~1/g, '/').replace(/~0/g, '~')),
  ...[...String(value).matchAll(/"((?:[^"\\]|\\.)*)":/g)].map(([, key]) => key)
];

/** What a line, or one of the values behind it, says: about what, which fields, which text. */
function wordsOf(line) {
  const about = [
    line.assistantName,
    line.assistant,
    line.record,
    line.what,
    line.why,
    line.preview
  ];
  const shown = [{ path: line.path, value: line.preview }, ...line.parts];
  // What stands in one line about one thing is read together.
  const together = part =>
    line.parts.filter(({ record, file }) => record === part.record && file === part.file);
  return shown.map(part => ({
    file: part.file ?? line.file,
    path: part.path,
    about: flat(
      [...about, part.record, part.path, part.value, ...together(part).map(({ value }) => value)]
        .filter(Boolean)
        .join(' ')
    ),
    values: [line.what, line.why, line.preview, part.value].map(flat),
    fields: new Set(fieldsIn(part))
  }));
}

/**
 * @param {Record<string, unknown>} documents - File name → its parsed JSON.
 * @param {{ report: object[], assistants: object[] }} result - Of `convertExport`.
 * @param {object} [options]
 * @param {(field: string, fields: string[], file: string) => boolean} [options.skip] - Further fields nobody
 *   looks for.
 * @returns {string[]} What cannot be found, as `file: field path = value`.
 */
export function notFindable(documents, { report, assistants }, { skip = () => false } = {}) {
  const made = textsIn(assistants);
  const lines = report.flatMap(wordsOf);
  const missing = [];
  for (const [file, root] of Object.entries(documents)) {
    // A file that is named as a whole: nobody has to look for what is in it.
    if (report.some(line => isWholeFile(line, file))) continue;
    for (const { value, fields, owners, at } of valuesOf(root)) {
      const field = fields.at(-1);
      if (field === undefined || BOOKKEEPING.test(field) || skip(field, fields, file)) continue;
      const text = flat(value);
      if (typeof value === 'string' && made.has(text)) continue;
      const start = text.slice(0, 100);
      // The lines on this very place have to say it, or on places in it when the text is
      // JSON. A line that is somewhere else says nothing.
      const here = lines.filter(
        line =>
          line.file === file &&
          (`${at}/`.startsWith(`${line.path}/`) || line.path.startsWith(`${at}/`))
      );
      const found = here.some(
        ({ about, values, fields: named }) =>
          (named.has(field) ||
            (typeof value === 'string' && values.some(shown => shown.includes(start)))) &&
          // The thing itself or anything it is part of. A value in none needs its field only.
          (owners.length === 0 || owners.some(names => names.some(name => about.includes(name))))
      );
      if (!found) missing.push(`${file}: ${fields.join(' › ')} = ${start}`);
    }
  }
  return missing;
}

export function assertFindable(documents, result, options) {
  assert.deepEqual(notFindable(documents, result, options), []);
  for (const line of result.report) {
    assert.ok(line.what.trim(), `A line without a subject: ${JSON.stringify(line)}`);
    assert.ok(line.outcome === 'info' || line.why || line.outcome === 'moved', line.what);
  }
}

/** What stands in a file of an upload, or `undefined` for one that holds no fields. */
function contentOf(files, path) {
  if (/\.json$/i.test(path)) return files.json(path);
  if (/\.ya?ml$|(^|\/)data$/i.test(path)) return files.yaml(path);
  try {
    if (/\.xml$/i.test(path)) return parseXml(files.text(path));
    if (/\.(jsonl|ndjson)$/i.test(path)) {
      const lines = files.text(path).split('\n');
      return lines.filter(line => line.trim()).map(line => JSON.parse(line));
    }
  } catch {
    // Damaged. The report says so of the file.
  }
  return undefined;
}

/** The parsed files of an upload, for `notFindable`. */
export const contentsOf = files =>
  Object.fromEntries(
    files.paths.map(path => [path, contentOf(files, path)]).filter(([, root]) => isContainer(root))
  );

/** The same for a reader on its own, as most tests run it. */
export function assertFindableIn(files, { ledger, read, assistants }, options) {
  const nameOf = new Map(read.map(({ key, name }) => [key, name]));
  const report = ledger
    .lines()
    .map(line => ({ ...line, assistantName: String(nameOf.get(line.assistant) ?? '') }));
  assertFindable(contentsOf(files), { report, assistants }, options);
}
