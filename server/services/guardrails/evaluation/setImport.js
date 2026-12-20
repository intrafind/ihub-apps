// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads an admin's own evaluation set (#4433, slice 4): a JSONL or CSV file,
 * or the entries of the editor, checked and normalised into the entries the
 * runner measures.
 *
 * A problem is reported as `{ line, path, code }`: where it is and what kind
 * of problem, never a text, a value or a label of the file, so an answer, a
 * log line or an audit entry never carries what the set says.
 *
 * Findings sets only: a verdict set needs the model check (#4435).
 *
 * @module services/guardrails/evaluation/setImport
 */
import { EVAL_KINDS } from '../../../../shared/guardrails/kinds.js';

/** Bytes of an uploaded file. */
export const MAX_SET_BYTES = 5 * 1024 * 1024;
/** Texts in one set. */
export const MAX_SET_ENTRIES = 2000;
/** Characters of one text. */
export const MAX_TEXT_CHARS = 20000;
/** Problems reported at most: the rest are counted. */
export const MAX_REPORTED_ERRORS = 50;

const MAX_SPANS = 200;
const MAX_TAGS = 20;
const ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TAG = /^[\p{L}\p{N}._:-]{1,40}$/u;
const CUSTOM_KIND = /^custom:[a-z0-9][a-z0-9_-]{0,39}$/;
const KNOWN_KINDS = new Set(EVAL_KINDS);

/** Whether a kind may annotate a set: the closed list, or `custom:<label>`. */
export function isEvalKind(kind) {
  return typeof kind === 'string' && (KNOWN_KINDS.has(kind) || CUSTOM_KIND.test(kind));
}

/**
 * Collects problems, at most {@link MAX_REPORTED_ERRORS}.
 */
class Problems {
  constructor() {
    this.items = [];
    this.count = 0;
  }

  add(line, path, code) {
    this.count += 1;
    if (this.items.length < MAX_REPORTED_ERRORS) this.items.push({ line, path, code });
  }
}

/**
 * The stored form of a text: line breaks as `\n`, composed characters (NFC).
 * Offsets always count UTF-16 code units of this form.
 *
 * @param {string} value
 * @returns {string}
 */
export function canonicalText(value) {
  return String(value).replace(/\r\n?/g, '\n').normalize('NFC');
}

/**
 * Where a span given on the text as written lies in its stored form. A tool
 * (or a browser textarea) counts on the text it has; the stored text may be
 * shorter after NFC or CRLF folding.
 */
function canonicalSpan(rawText, start, end) {
  if (end > rawText.length) return null;
  return {
    start: canonicalText(rawText.slice(0, start)).length,
    end: canonicalText(rawText.slice(0, end)).length
  };
}

/**
 * Check one entry and bring it into the stored shape.
 *
 * @param {Object} raw - `{ id?, text, expect?, tags? }`
 * @param {number} line - Line (file) or position (editor), from 1
 * @param {Problems} problems
 * @returns {Object|null} The entry, or `null` when it has a problem
 */
function normaliseEntry(raw, line, problems) {
  const before = problems.count;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    problems.add(line, '', 'notAnObject');
    return null;
  }
  const id = raw.id === undefined || raw.id === null || raw.id === '' ? null : raw.id;
  if (id !== null && (typeof id !== 'string' || !ENTRY_ID.test(id))) {
    problems.add(line, 'id', 'invalidId');
  }
  if (typeof raw.text !== 'string' || !raw.text.trim()) {
    problems.add(line, 'text', 'missingText');
    return null;
  }
  const text = canonicalText(raw.text);
  const folded = text !== raw.text;
  if (text.length > MAX_TEXT_CHARS) {
    problems.add(line, 'text', 'textTooLong');
    return null;
  }
  const expectRaw = raw.expect === undefined ? [] : raw.expect;
  if (!Array.isArray(expectRaw)) {
    problems.add(line, 'expect', 'notAList');
    return null;
  }
  if (expectRaw.length > MAX_SPANS) problems.add(line, 'expect', 'tooManySpans');
  const expect = [];
  expectRaw.slice(0, MAX_SPANS).forEach((span, index) => {
    const at = `expect[${index}]`;
    if (!span || typeof span !== 'object') {
      problems.add(line, at, 'notAnObject');
      return;
    }
    if (!isEvalKind(span.kind)) {
      problems.add(line, `${at}.kind`, 'unknownKind');
      return;
    }
    const { start, end } = span;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
      problems.add(line, at, 'invalidOffsets');
      return;
    }
    // Offsets may count the text as written or its stored form; when the two
    // differ, the passage (`value`) decides, else the text as written.
    const candidates = [];
    if (folded) {
      const mapped = canonicalSpan(raw.text, start, end);
      if (mapped && mapped.end > mapped.start) candidates.push(mapped);
    }
    if (end <= text.length) candidates.push({ start, end });
    if (candidates.length === 0) {
      problems.add(line, at, 'outsideText');
      return;
    }
    const wanted = span.value === undefined ? null : canonicalText(span.value);
    const chosen =
      wanted === null
        ? candidates[0]
        : candidates.find(candidate => text.slice(candidate.start, candidate.end) === wanted);
    if (!chosen) {
      problems.add(line, `${at}.value`, 'valueMismatch');
      return;
    }
    expect.push({
      start: chosen.start,
      end: chosen.end,
      kind: span.kind,
      value: text.slice(chosen.start, chosen.end)
    });
  });
  let tags;
  if (raw.tags !== undefined) {
    if (
      !Array.isArray(raw.tags) ||
      raw.tags.length > MAX_TAGS ||
      raw.tags.some(tag => typeof tag !== 'string' || !TAG.test(tag))
    ) {
      problems.add(line, 'tags', 'invalidTags');
    } else if (raw.tags.length > 0) tags = [...raw.tags];
  }
  if (problems.count > before) return null;
  expect.sort((a, b) => a.start - b.start || a.end - b.end);
  // The same passage marked twice as the same kind would always count once as missed.
  const unique = expect.filter(
    (span, index) =>
      index === 0 ||
      !expect
        .slice(0, index)
        .some(
          other => other.start === span.start && other.end === span.end && other.kind === span.kind
        )
  );
  return { id, text, expect: unique, ...(tags ? { tags } : {}) };
}

/**
 * Give entries without an id one, and report ids used twice.
 */
function finish(entries, lines, problems) {
  if (entries.length > MAX_SET_ENTRIES) {
    problems.add(0, '', 'tooManyEntries');
    return [];
  }
  if (entries.length === 0 && problems.count === 0) problems.add(0, '', 'noEntries');
  const explicit = new Set(entries.map(entry => entry.id).filter(Boolean));
  const used = new Set();
  let next = 1;
  return entries.map((entry, index) => {
    let { id } = entry;
    if (id) {
      if (used.has(id)) problems.add(lines[index], 'id', 'duplicateId');
    } else {
      do id = `t-${String(next++).padStart(4, '0')}`;
      while (explicit.has(id) || used.has(id));
    }
    used.add(id);
    return { ...entry, id };
  });
}

function result(entries, problems) {
  return {
    entries: problems.count ? [] : entries,
    errors: problems.items,
    errorCount: problems.count
  };
}

/**
 * Entries as the editor sends them.
 *
 * @param {Array<Object>} list
 * @returns {{entries: Array<Object>, errors: Array<{line: number, path: string, code: string}>, errorCount: number}}
 */
export function parseEntries(list) {
  const problems = new Problems();
  if (!Array.isArray(list)) {
    problems.add(0, 'entries', 'notAList');
    return result([], problems);
  }
  if (list.length > MAX_SET_ENTRIES) {
    problems.add(0, 'entries', 'tooManyEntries');
    return result([], problems);
  }
  const entries = [];
  const lines = [];
  list.forEach((raw, index) => {
    const entry = normaliseEntry(raw, index + 1, problems);
    if (entry) {
      entries.push(entry);
      lines.push(index + 1);
    }
  });
  return result(finish(entries, lines, problems), problems);
}

/**
 * A JSONL file: one entry per line, empty lines skipped.
 *
 * @param {string} body
 */
export function parseJsonl(body) {
  const problems = new Problems();
  const entries = [];
  const lines = [];
  const rows = String(body)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  if (rows.filter(row => row.trim()).length > MAX_SET_ENTRIES) {
    problems.add(0, '', 'tooManyEntries');
    return result([], problems);
  }
  rows.forEach((row, index) => {
    if (!row.trim()) return;
    let raw;
    try {
      raw = JSON.parse(row);
    } catch {
      problems.add(index + 1, '', 'invalidJson');
      return;
    }
    const entry = normaliseEntry(raw, index + 1, problems);
    if (entry) {
      entries.push(entry);
      lines.push(index + 1);
    }
  });
  return result(finish(entries, lines, problems), problems);
}

/**
 * Split CSV (RFC 4180: quoted fields, doubled quotes, line breaks inside
 * quotes) into rows, each with the line it starts on.
 *
 * @param {string} body
 * @returns {{rows: Array<{line: number, cells: string[]}>, unclosedAt: number|null, tooLarge?: boolean}}
 */
export function splitCsv(body) {
  const text = String(body).replace(/^\uFEFF/, '');
  // Uploads are capped at MAX_SET_BYTES already; bound the loop here as well.
  if (text.length > MAX_SET_BYTES) return { rows: [], unclosedAt: null, tooLarge: true };
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  let quoteLine = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      quoteLine = line;
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      cells.push(cell);
      if (cells.some(value => value !== '')) rows.push({ line: rowLine, cells });
      cells = [];
      cell = '';
      line++;
      rowLine = line;
    } else cell += ch;
  }
  if (quoted) return { rows, unclosedAt: quoteLine };
  cells.push(cell);
  if (cells.some(value => value !== '')) rows.push({ line: rowLine, cells });
  return { rows, unclosedAt: null };
}

/**
 * A cell our export protected from being read as a formula (a leading `'`
 * before `=`, `+`, `-`, `@`) is read back as it was.
 */
function unescapeCell(cell) {
  return /^'[=+\-@\t\r']/.test(cell) ? cell.slice(1) : cell;
}

/**
 * A CSV file with the columns `id,text,kind,value` (a header row first) and
 * the optional columns `start`, `end` and `tags`. Rows with the same `id`
 * share the text: the first non-empty `text` wins. A row with `start` and
 * `end` marks that passage; without them every occurrence of `value` in the
 * text is an expected span of `kind`. A row with empty `kind` and `value` is
 * a text with nothing to find. `tags` are separated by spaces.
 *
 * @param {string} body
 */
export function parseCsv(body) {
  const problems = new Problems();
  const { rows, unclosedAt, tooLarge } = splitCsv(body);
  if (tooLarge) {
    problems.add(0, '', 'fileTooLarge');
    return result([], problems);
  }
  if (unclosedAt !== null) {
    problems.add(unclosedAt, '', 'unclosedQuote');
    return result([], problems);
  }
  const [header, ...data] = rows;
  const columns = (header?.cells || []).map(name => name.trim().toLowerCase());
  const col = name => columns.indexOf(name);
  for (const name of ['id', 'text', 'kind', 'value']) {
    if (col(name) < 0) problems.add(header?.line || 1, name, 'missingColumn');
  }
  if (problems.count) return result([], problems);
  /** @type {Map<string, {line: number, text: string|null, marks: Array<Object>}>} */
  const byId = new Map();
  for (const { line, cells } of data) {
    const cellOf = name => unescapeCell(cells[col(name)] ?? '').trim();
    const id = cellOf('id');
    if (!id) {
      problems.add(line, 'id', 'missingId');
      continue;
    }
    const group = byId.get(id) || { line, text: null, marks: [], tags: null };
    byId.set(id, group);
    const text = unescapeCell(cells[col('text')] ?? '');
    if (group.text === null && text.trim()) group.text = text;
    const tags = col('tags') >= 0 ? cellOf('tags') : '';
    if (group.tags === null && tags) group.tags = tags.split(/\s+/);
    const kind = cellOf('kind');
    const value = unescapeCell(cells[col('value')] ?? '');
    if (!kind && !value) continue;
    if (!isEvalKind(kind)) {
      problems.add(line, 'kind', 'unknownKind');
      continue;
    }
    if (!value.trim()) {
      problems.add(line, 'value', 'missingValue');
      continue;
    }
    const startCell = col('start') >= 0 ? cellOf('start') : '';
    const endCell = col('end') >= 0 ? cellOf('end') : '';
    const at =
      /^\d+$/.test(startCell) && /^\d+$/.test(endCell)
        ? { start: Number(startCell), end: Number(endCell) }
        : null;
    group.marks.push({ line, kind, value: canonicalText(value), at });
  }
  if (byId.size > MAX_SET_ENTRIES) {
    problems.add(0, '', 'tooManyEntries');
    return result([], problems);
  }
  const entries = [];
  const lines = [];
  for (const [id, group] of byId) {
    if (group.text === null) {
      problems.add(group.line, 'text', 'missingText');
      continue;
    }
    const text = canonicalText(group.text);
    const expect = [];
    const taken = new Set();
    for (const mark of group.marks) {
      if (mark.at) {
        expect.push({ ...mark.at, kind: mark.kind, value: mark.value });
        continue;
      }
      let from = 0;
      let found = false;
      for (;;) {
        const at = text.indexOf(mark.value, from);
        if (at < 0) break;
        found = true;
        const key = `${at}:${at + mark.value.length}:${mark.kind}`;
        if (!taken.has(key)) {
          taken.add(key);
          expect.push({ start: at, end: at + mark.value.length, kind: mark.kind });
        }
        from = at + mark.value.length;
      }
      if (!found) problems.add(mark.line, 'value', 'valueNotInText');
    }
    const entry = normaliseEntry(
      { id, text, expect, ...(group.tags ? { tags: group.tags } : {}) },
      group.line,
      problems
    );
    if (entry) {
      entries.push(entry);
      lines.push(group.line);
    }
  }
  return result(finish(entries, lines, problems), problems);
}

/** Counts of expected findings per kind. */
export function kindsOf(entries) {
  const kinds = {};
  for (const entry of entries) {
    for (const span of entry.expect || []) kinds[span.kind] = (kinds[span.kind] || 0) + 1;
  }
  return kinds;
}

/**
 * A set as JSONL, one entry per line.
 *
 * @param {Array<Object>} entries
 * @returns {string}
 */
export function toJsonl(entries) {
  return `${entries.map(entry => JSON.stringify(entry)).join('\n')}\n`;
}

/**
 * A cell a spreadsheet would read as a formula is written with a leading
 * quote, so opening an export never runs one.
 */
function csvCell(value) {
  let cell = String(value ?? '');
  // A leading quote is doubled too, so the import strips exactly one.
  if (/^[=+\-@\t\r']/.test(cell)) cell = `'${cell}`;
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/**
 * A set as CSV (`id,text,kind,value,start,end,tags`): one row per expected
 * span, one row with empty `kind` and `value` for a text with nothing to
 * find. The text and tags are written on the first row of each entry only.
 * `start` and `end` make the import mark exactly the exported passages.
 *
 * @param {Array<Object>} entries
 * @returns {string}
 */
export function toCsv(entries) {
  const rows = [['id', 'text', 'kind', 'value', 'start', 'end', 'tags']];
  for (const entry of entries) {
    const spans = entry.expect || [];
    const tags = (entry.tags || []).join(' ');
    if (spans.length === 0) rows.push([entry.id, entry.text, '', '', '', '', tags]);
    spans.forEach((span, index) => {
      rows.push([
        entry.id,
        index === 0 ? entry.text : '',
        span.kind,
        entry.text.slice(span.start, span.end),
        span.start,
        span.end,
        index === 0 ? tags : ''
      ]);
    });
  }
  return `${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
