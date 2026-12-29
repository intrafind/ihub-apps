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

const isContainer = value => value !== null && typeof value === 'object';
const flat = text => String(text).replace(/\s+/g, ' ').trim();

/** Fields that hold an ID, a date or a checksum: nobody looks for these. */
const BOOKKEEPING =
  /^(_?id|__v|.*_ids?|.*[a-z]Ids?|\$oid|\$date|hash|.*_hash|.*(created|updated|_active)_?at|.*(created|updated)At|timestamp)$/i;

const NAME_FIELDS = ['name', 'title', 'filename', 'label', 'command', 'display_name'];

/** What people call a thing. A thing without a name goes by its ID. */
function namesOf(value) {
  if (Array.isArray(value) || !isContainer(value)) return [];
  const texts = NAME_FIELDS.map(key => value[key]).filter(
    text => typeof text === 'string' && text.trim()
  );
  if (texts.length > 0) return texts.map(flat);
  return typeof value.id === 'string' && value.id ? [value.id] : [];
}

/** Every value that is not empty, with its fields and the names of what it stands in. */
function* valuesOf(value, fields = [], owners = []) {
  if (!isContainer(value)) {
    if (value !== null && value !== undefined && flat(value) !== '')
      yield { value, fields, owners };
    return;
  }
  const own = namesOf(value);
  const next = own.length > 0 ? [...owners, own] : owners;
  for (const [key, child] of Object.entries(value)) {
    yield* valuesOf(child, Array.isArray(value) ? fields : [...fields, key], next);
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

/** All a reader of the report sees of a line. */
const wordsOf = line => ({
  about: flat(
    [line.assistantName, line.record, line.what, line.why, line.preview].filter(Boolean).join(' ')
  ),
  values: [line.what, line.why, line.preview, ...line.parts.map(part => part.value)].map(flat),
  fields: new Set(
    [line.path, ...line.parts.map(part => part.path)].flatMap(path =>
      path
        .split('/')
        .slice(1)
        .map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'))
    )
  )
});

/**
 * @param {Record<string, unknown>} documents - File name → its parsed JSON.
 * @param {{ report: object[], assistants: object[] }} result - Of `convertExport`.
 * @param {object} [options]
 * @param {(field: string, fields: string[]) => boolean} [options.skip] - Further fields nobody
 *   looks for.
 * @returns {string[]} What cannot be found, as `file: field path = value`.
 */
export function notFindable(documents, { report, assistants }, { skip = () => false } = {}) {
  const made = textsIn(assistants);
  const lines = report.map(wordsOf);
  const missing = [];
  for (const [file, root] of Object.entries(documents)) {
    for (const { value, fields, owners } of valuesOf(root)) {
      const field = fields.at(-1);
      if (field === undefined || BOOKKEEPING.test(field) || skip(field, fields)) continue;
      const text = flat(value);
      if (typeof value === 'string' && made.has(text)) continue;
      const start = text.slice(0, 100);
      const found = lines.some(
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
