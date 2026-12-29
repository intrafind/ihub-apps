// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The account of an import: every value of an export is entered first, and
 * leaves only with a stated fate. What nobody claims is a loss, so a field a
 * reader does not know (a new version of the other product, a typo here) can
 * not disappear without a line in the report.
 *
 * Two steps decide a fate. A reader `claim`s a value for a *slot* of the
 * assistant ("instructions", "file:3"), then the writer `resolve`s the slot
 * with what became of it. A claimed slot nobody resolved is a loss too.
 *
 * Pure: runs in the browser and on the server.
 *
 * @module shared/switchover/ledger
 */

/**
 * - `moved`: the same value is in iHub.
 * - `changed`: it is in iHub in another form; `why` says how it differs.
 * - `manual`: a person has to finish it (a password, a sign-in).
 * - `lost`: iHub does not have it.
 * - `info`: not part of what the assistant does (an ID, a date, an empty field).
 */
export const OUTCOMES = ['moved', 'changed', 'manual', 'lost', 'info'];

export const NOT_RECOGNISED = 'This importer does not know this part of the export.';
export const NOT_WRITTEN = 'This part was read, but nothing in iHub took it.';

const PREVIEW_LENGTH = 160;

const escapeKey = key => String(key).replace(/~/g, '~0').replace(/\//g, '~1');

/** A JSON pointer from path segments: `pointer('a', 0)` → `/a/0`. */
export const pointer = (...segments) => segments.map(s => `/${escapeKey(s)}`).join('');

const isContainer = value => value !== null && typeof value === 'object';

const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  (isContainer(value) && Object.keys(value).length === 0);

/** Every leaf of a JSON value as `[pointer, value]`; an empty object or list is a leaf. */
export function leavesOf(value) {
  const leaves = [];
  const stack = [['', value]];
  while (stack.length > 0) {
    const [path, current] = stack.pop();
    if (isContainer(current) && Object.keys(current).length > 0) {
      const entries = Object.entries(current);
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        stack.push([`${path}/${escapeKey(entries[i][0])}`, entries[i][1]]);
      }
    } else {
      leaves.push([path, current]);
    }
  }
  return leaves;
}

/** JSON with sorted keys, to compare two values whatever the order of their keys. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isContainer(value)) {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Size and FNV-1a checksum of a file, as one text: enough to see that a copy is the same. */
export function fingerprint(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash = Math.imul(hash ^ bytes[i], 0x01000193);
  }
  return `${bytes.length} bytes, checksum ${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function preview(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH - 1)}…` : flat;
}

export class Ledger {
  /** file → { root, leaves: Map<pointer, { value, entry }> } */
  #documents = new Map();
  #entries = [];
  #slots = new Map();
  #notes = [];

  /** Enter a parsed document (JSON, YAML, XML as an object). */
  addDocument(file, root) {
    if (this.#documents.has(file)) throw new Error(`Entered twice: ${file}`);
    const leaves = new Map(leavesOf(root).map(([path, value]) => [path, { value, entry: null }]));
    this.#documents.set(file, { root, leaves });
  }

  /** Enter a file as one value, known by its size and a checksum of its bytes. */
  addFile(file, bytes) {
    this.addDocument(file, fingerprint(bytes));
  }

  has(file) {
    return this.#documents.has(file);
  }

  /** The value at a pointer, or `undefined`. */
  valueAt(file, path = '') {
    let current = this.#documents.get(file)?.root;
    if (path === '') return current;
    for (const raw of path.slice(1).split('/')) {
      if (!isContainer(current)) return undefined;
      current = current[raw.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return current;
  }

  /**
   * Take the leaves at and below `path` that no one took yet. Claim the
   * special parts of an object first and the rest of it last.
   *
   * @returns {object|null} The entry, or `null` when nothing was left to take.
   */
  #take(file, path, fields) {
    const document = this.#documents.get(file);
    if (!document) throw new Error(`Not entered: ${file}`);
    const taken = [];
    const single = document.leaves.get(path);
    if (single) {
      if (!single.entry) taken.push(single);
    } else {
      const prefix = `${path}/`;
      for (const [at, leaf] of document.leaves) {
        if (!leaf.entry && at.startsWith(prefix)) taken.push(leaf);
      }
    }
    if (taken.length === 0) return null;
    const value = this.valueAt(file, path);
    const entry = { file, path, value, leaves: taken.length, ...fields };
    for (const leaf of taken) leaf.entry = entry;
    this.#entries.push(entry);
    return entry;
  }

  /**
   * A value the reader understood and hands to the writer.
   *
   * @param {string} assistant - Key of the assistant it belongs to.
   * @param {string} slot - What the writer resolves, e.g. `instructions`.
   * @param {string} what - The value in the words of the report.
   * @param {boolean} [reference] - The value only points at the thing (the name
   *   of a file, a switch), so `resolve` has nothing to compare it with.
   * @param {unknown} [expect] - The part of the value iHub has to hold, when
   *   that is not the whole of it.
   */
  claim(file, path, { assistant, slot, what, reference = false, expect }) {
    const entry = this.#take(file, path, { assistant, slot, what, reference, expect });
    if (!entry) return null;
    const key = `${assistant}\n${slot}`;
    this.#slots.set(key, [...(this.#slots.get(key) || []), entry]);
    return entry;
  }

  /** A value whose fate the reader knows already. `secret` keeps the value out of the report. */
  settle(file, path, { assistant = null, what, outcome, why = '', to = '', secret = false }) {
    if (!OUTCOMES.includes(outcome)) throw new Error(`Unknown outcome: ${outcome}`);
    return this.#take(file, path, { assistant, what, outcome, why, to, secret });
  }

  /**
   * What became of a slot. `moved` needs `proof`, the value as iHub has it:
   * when it is not what the export held, the entry says `changed`.
   */
  resolve(assistant, slot, { outcome, to = '', why = '', proof }) {
    if (!OUTCOMES.includes(outcome)) throw new Error(`Unknown outcome: ${outcome}`);
    for (const entry of this.#slots.get(`${assistant}\n${slot}`) || []) {
      const wanted = entry.expect === undefined ? entry.value : entry.expect;
      const same = outcome !== 'moved' || entry.reference || canonical(proof) === canonical(wanted);
      entry.outcome = same ? outcome : 'changed';
      entry.to = to;
      entry.why = same ? why : why || 'The text in iHub is not identical to the original.';
    }
  }

  /**
   * A loss the export itself cannot show: something the other product is
   * known to leave out, or a file the export names but does not contain.
   */
  note({ assistant = null, what, outcome = 'lost', why, file = '' }) {
    this.#notes.push({ assistant, what, outcome, why, file, path: '', to: '', leaves: 0 });
  }

  /** Every line of the report. Nothing entered is missing from it. */
  rows() {
    const rows = this.#entries.map(({ value, reference: _r, expect: _e, ...entry }) => ({
      ...entry,
      outcome: entry.outcome || (isEmpty(value) ? 'info' : 'lost'),
      why: entry.outcome ? entry.why : isEmpty(value) ? 'Empty in the export.' : NOT_WRITTEN,
      to: entry.to || '',
      preview: entry.secret ? '••••' : preview(value)
    }));
    for (const [file, { leaves }] of this.#documents) {
      for (const [path, { value, entry }] of leaves) {
        if (entry) continue;
        const empty = isEmpty(value);
        rows.push({
          assistant: null,
          file,
          path,
          leaves: 1,
          what: path ? path.slice(1).replace(/\//g, ' › ') : file,
          outcome: empty ? 'info' : 'lost',
          why: empty ? 'Empty in the export.' : NOT_RECOGNISED,
          to: '',
          preview: preview(value),
          unknown: !empty
        });
      }
    }
    return [...rows, ...this.#notes.map(row => ({ ...row, preview: '' }))];
  }

  /**
   * The rows as people read them: values of one thing (the name and the bytes
   * of a file, the parts of a tool) with the same fate are one line.
   */
  lines() {
    const lines = new Map();
    for (const { slot, ...row } of this.rows()) {
      const key = JSON.stringify([
        row.assistant,
        slot || row.path.replace(/\/[^/]*$/, ''),
        row.what,
        row.outcome,
        row.why,
        row.unknown ? row.path : ''
      ]);
      const line = lines.get(key);
      if (line) line.leaves += row.leaves;
      else lines.set(key, { ...row });
    }
    return [...lines.values()];
  }

  /** How many values were entered, and how many the rows account for. The two are equal. */
  totals() {
    let entered = 0;
    for (const { leaves } of this.#documents.values()) entered += leaves.size;
    const rows = this.rows();
    const byOutcome = Object.fromEntries(OUTCOMES.map(outcome => [outcome, 0]));
    for (const row of rows) byOutcome[row.outcome] += 1;
    return {
      entered,
      accounted: rows.reduce((sum, row) => sum + row.leaves, 0),
      byOutcome,
      unknown: rows.filter(row => row.unknown).length
    };
  }
}
