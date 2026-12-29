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

/** Fits an entry whose value turned out to be blank. */
const EMPTY = 'Empty in the export.';

const UNREADABLE =
  'Some characters could not be read and show as \uFFFD. The export is damaged or not saved as UTF-8.';

const PREVIEW_LENGTH = 160;

/** Names of fields whose text never belongs in a report. */
const SECRET_NAME =
  /(secret|passw(or)?d|passphrase|token|credential|authorization|(api|private|access)[-_]?key)s?$/i;

const escapeKey = key => String(key).replace(/~/g, '~0').replace(/\//g, '~1');

/** A JSON pointer from path segments: `pointer('a', 0)` → `/a/0`. */
export const pointer = (...segments) => segments.map(s => `/${escapeKey(s)}`).join('');

const isContainer = value => value !== null && typeof value === 'object';

const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  (isContainer(value) && Object.keys(value).length === 0);

/** Nothing but white space counts as empty too when a text was wanted. */
const isBlank = value => isEmpty(value) || (typeof value === 'string' && value.trim() === '');

/** Half an emoji or a replacement character: what a wrong encoding leaves behind. */
const isUnreadable = value => typeof value === 'string' && /[\uFFFD\p{Surrogate}]/u.test(value);

/**
 * A value as text: numbers and switches in words, anything else that is no
 * text as `''`. Exports of other products do not always hold the type their
 * format promises.
 */
export function plainText(value) {
  if (typeof value === 'string') return value;
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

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

/** Any value as one text; a list or an object as JSON, whatever keys it has. */
export const asText = value => (isContainer(value) ? JSON.stringify(value) : String(value));

/** Size and FNV-1a checksum of a file, as one text: enough to see that a copy is the same. */
export function fingerprint(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash = Math.imul(hash ^ bytes[i], 0x01000193);
  }
  return `${bytes.length} bytes, checksum ${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

const hideSecret = (key, value) =>
  SECRET_NAME.test(key) && typeof value === 'string' && value !== '' ? '••••' : value;

function preview(value, path = '') {
  const shown = hideSecret(path.slice(path.lastIndexOf('/') + 1), value);
  const text = typeof shown === 'string' ? shown : JSON.stringify(shown, hideSecret);
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= PREVIEW_LENGTH) return flat;
  return `${flat.slice(0, PREVIEW_LENGTH - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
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
      const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      if (!isContainer(current) || !Object.hasOwn(current, key)) return undefined;
      current = current[key];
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
    const value = this.valueAt(file, path);
    const taken = leavesOf(value)
      .map(([below]) => document.leaves.get(path + below))
      .filter(leaf => leaf && !leaf.entry);
    if (taken.length === 0) return null;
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
   * @param {boolean} [secret] - Keeps the value out of the report.
   */
  claim(file, path, { assistant, slot, what, reference = false, expect, secret = false }) {
    const entry = this.#take(file, path, { assistant, slot, what, reference, expect, secret });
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
   * when it is not what the export held, the entry says `changed`. A text the
   * export left blank is `info`: nothing moved and nothing was lost.
   */
  resolve(assistant, slot, { outcome, to = '', why = '', proof }) {
    if (!OUTCOMES.includes(outcome)) throw new Error(`Unknown outcome: ${outcome}`);
    for (const entry of this.#slots.get(`${assistant}\n${slot}`) || []) {
      const wanted = entry.expect === undefined ? entry.value : entry.expect;
      // A blank reference may still matter ("no sign-in stated"), but it never moved.
      const settled = entry.reference ? ['moved'] : ['moved', 'changed', 'lost'];
      if (settled.includes(outcome) && isBlank(wanted)) {
        Object.assign(entry, { outcome: 'info', to: '', why: EMPTY });
        continue;
      }
      const same = outcome !== 'moved' || entry.reference || canonical(proof) === canonical(wanted);
      const readable = outcome !== 'moved' || entry.reference || !isUnreadable(wanted);
      entry.outcome = same && readable ? outcome : 'changed';
      entry.to = to;
      if (!readable) entry.why = UNREADABLE;
      else entry.why = same ? why : why || 'The text in iHub is not identical to the original.';
    }
  }

  /**
   * A loss the export itself cannot show: something the other product is
   * known to leave out, or a file the export names but does not contain.
   * With a `slot`, the line follows what becomes of that part of the import.
   */
  note({ assistant = null, what, outcome = 'lost', why, file = '', to = '', slot }) {
    const row = { assistant, what, outcome, why, file, path: '', to, leaves: 0 };
    this.#notes.push(slot ? { ...row, slot } : row);
  }

  /** Every line of the report. Nothing entered is missing from it. */
  rows() {
    const rows = this.#entries.map(({ value, reference: _r, expect: _e, ...entry }) => ({
      ...entry,
      outcome: entry.outcome || (isEmpty(value) ? 'info' : 'lost'),
      why: entry.outcome ? entry.why : isEmpty(value) ? EMPTY : NOT_WRITTEN,
      to: entry.to || '',
      preview: entry.secret ? '••••' : preview(value, entry.path)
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
          why: empty ? EMPTY : NOT_RECOGNISED,
          to: '',
          preview: preview(value, path),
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
        slot || `${row.file} ${row.path.replace(/\/[^/]*$/, '')}`,
        row.what,
        row.outcome,
        row.why,
        row.unknown ? row.path : ''
      ]);
      const line = lines.get(key);
      if (line) line.leaves += row.leaves;
      else lines.set(key, { slot: slot || null, ...row });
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
