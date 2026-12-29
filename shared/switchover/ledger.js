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

/** One value in `parts` of a line. A list is never cut, a single long text is. */
const PART_LENGTH = 2000;

/** Names of fields whose text never belongs in a report. */
const SECRET_NAME =
  /(^key|secret|passw(or)?d|passphrase|token|credential|authorization|cookie|(api|private|access)[-_]?key)s?$/i;

const escapeKey = key => String(key).replace(/~/g, '~0').replace(/\//g, '~1');

/** A JSON pointer from path segments: `pointer('a', 0)` → `/a/0`. */
export const pointer = (...segments) => segments.map(s => `/${escapeKey(s)}`).join('');

/** Whether a value at this place is a secret: any part of the way to it can say so. */
export const isSecretPath = path => segmentsOf(path).some(name => SECRET_NAME.test(name));

/** An address without the password in it: `user:password@`, `?key=…`. */
const maskedAddress = text =>
  text
    .replace(/^(\w+:\/\/)[^/@\s]*@/, `$1${HIDDEN}@`)
    .replace(/([?&]([^=&#\s]+)=)[^&#\s]+/g, (all, start, name) =>
      SECRET_NAME.test(name) || /^(sig|signature|auth|code)$/i.test(name) ? start + HIDDEN : all
    );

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

const HIDDEN = '••••';

const segmentsOf = path =>
  path
    .split('/')
    .slice(1)
    .map(raw => raw.replace(/~1/g, '/').replace(/~0/g, '~'));

/** `{ name: 'api_key', value: 'x' }`: a secret under the name of its neighbour. */
const isNamedSecret = (owner, key) =>
  key === 'value' && [owner?.name, owner?.key].some(name => SECRET_NAME.test(plainText(name)));

/** A value with every text below a secret name hidden, however deep it stands. */
function masked(value, hidden) {
  if (!isContainer(value)) {
    if (typeof value !== 'string' || value === '') return value;
    if (hidden) return HIDDEN;
    return /^\w+:\/\//.test(value) ? maskedAddress(value) : value;
  }
  if (Array.isArray(value)) return value.map(child => masked(child, hidden));
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      masked(child, hidden || SECRET_NAME.test(key) || isNamedSecret(value, key))
    ])
  );
}

function cutText(text, length) {
  if (text.length <= length) return text;
  return `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/** A value on one line; a list or object with a single value in it as that value. */
function preview(value, hidden, length = PREVIEW_LENGTH) {
  let shown = masked(value, hidden);
  if (isContainer(shown)) {
    const filled = leavesOf(shown).filter(([, leaf]) => !isEmpty(leaf));
    shown = filled.length === 1 ? filled[0][1] : shown;
  }
  const text = typeof shown === 'string' ? shown : JSON.stringify(shown);
  return cutText(
    String(text ?? '')
      .replace(/\s+/g, ' ')
      .trim(),
    length
  );
}

const ENTRY_NAMES =
  'name title filename label command domain action_domain slug type kind id'.split(' ');

/** What people call an entry of a list, or `''`. */
function nameIn(value) {
  if (!isContainer(value) || Array.isArray(value)) return '';
  const name = ENTRY_NAMES.map(key => value[key]).find(
    text => typeof text === 'string' && text.trim()
  );
  return name ? cutText(name.replace(/\s+/g, ' ').trim(), 80) : '';
}

export class Ledger {
  /** file → { root, leaves: Map<pointer, { value, entry }> } */
  #documents = new Map();
  #entries = [];
  #slots = new Map();
  #notes = [];
  /** `file` + newline + pointer → { assistant, name } */
  #records = new Map();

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
   * Say what stands at a place: an assistant, a tool, a prompt. Every line about
   * a value at or below it then names it (`record`), and a value nobody claimed
   * there is a loss of this assistant. The innermost record counts.
   *
   * @param {string|null} [about.assistant] - Key of the assistant it belongs to.
   * @param {string} about.name - What people call it, e.g. `Tool Calculator`.
   * @param {boolean} [about.part] - The name is that of a part of the assistant.
   */
  record(file, path, { assistant = null, name, part = false }) {
    this.#records.set(`${file}\n${path}`, { assistant, name, part, path });
  }

  #recordAt(file, path) {
    if (this.#records.size === 0) return undefined;
    for (let at = path; ; at = at.slice(0, at.lastIndexOf('/'))) {
      const record = this.#records.get(`${file}\n${at}`);
      if (record || at === '') return record;
    }
  }

  /** A pointer in words: the entries of a list by their name, else counted from 1. */
  #placeOf(file, path, from = '') {
    const words = [];
    let current = this.valueAt(file, from);
    for (const key of segmentsOf(path.slice(from.length))) {
      const isEntry = Array.isArray(current);
      current = current?.[key];
      words.push(isEntry ? nameIn(current) || `no. ${Number(key) + 1}` : key);
    }
    return words;
  }

  /** Whether a value stands below a name that says it is a secret. */
  #isSecret(file, path) {
    const segments = segmentsOf(path);
    if (isSecretPath(path)) return true;
    if (segments.at(-1) !== 'value') return false;
    return isNamedSecret(this.valueAt(file, path.slice(0, path.lastIndexOf('/'))), 'value');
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
      .map(([below]) => [path + below, document.leaves.get(path + below)])
      .filter(([, leaf]) => leaf && !leaf.entry);
    if (taken.length === 0) return null;
    const entry = {
      file,
      path,
      value,
      leaves: taken.length,
      taken: taken.map(([at, leaf]) => [at, leaf.value]),
      ...fields
    };
    for (const [, leaf] of taken) leaf.entry = entry;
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
      const isText = ['moved', 'changed'].includes(outcome) && !entry.reference;
      const readable = !isText || !isUnreadable(wanted);
      entry.outcome = same && readable ? outcome : 'changed';
      entry.to = to;
      if (!readable)
        entry.why = [outcome === 'changed' && why, UNREADABLE].filter(Boolean).join(' ');
      else entry.why = same ? why : why || 'The text in iHub is not identical to the original.';
    }
  }

  /**
   * A loss the export itself cannot show: something the other product is
   * known to leave out, or a file the export names but does not contain.
   * With a `slot`, the line follows what becomes of that part of the import.
   * `record` names what the line is about when that is no assistant.
   */
  note({ assistant = null, what, outcome = 'lost', why, file = '', to = '', slot, record = '' }) {
    const row = { assistant, what, outcome, why, file, path: '', to, leaves: 0, record };
    this.#notes.push(slot ? { ...row, slot } : row);
  }

  /**
   * The values behind an entry, one by one. What the writer took over as a
   * whole (an API description, a file) stays one value.
   */
  #partsOf({ file, path, value, taken, slot, secret, outcome }) {
    const whole = slot && ['moved', 'changed'].includes(outcome);
    const filled = whole ? [] : taken.filter(([, leaf]) => !isEmpty(leaf));
    return (filled.length > 0 ? filled : [[path, value]]).map(([at, leaf]) => ({
      path: at,
      value: preview(leaf, secret || this.#isSecret(file, at), PART_LENGTH)
    }));
  }

  /** Every line of the report. Nothing entered is missing from it. */
  rows() {
    return this.#rows().map(({ parts: _parts, ...row }) => row);
  }

  #rows() {
    const rows = this.#entries.map(({ value, reference: _r, expect: _e, taken, ...entry }) => {
      const outcome = entry.outcome || (isEmpty(value) ? 'info' : 'lost');
      return {
        ...entry,
        outcome,
        why: entry.outcome ? entry.why : isEmpty(value) ? EMPTY : NOT_WRITTEN,
        to: entry.to || '',
        preview: entry.secret ? HIDDEN : preview(value, this.#isSecret(entry.file, entry.path)),
        record: this.#recordAt(entry.file, entry.path)?.name ?? '',
        parts: () => this.#partsOf({ ...entry, value, taken, outcome })
      };
    });
    for (const [file, { leaves }] of this.#documents) {
      for (const [path, { value, entry }] of leaves) {
        if (entry) continue;
        const empty = isEmpty(value);
        const record = this.#recordAt(file, path);
        const place = this.#placeOf(file, path, record?.path);
        rows.push({
          assistant: record?.assistant ?? null,
          file,
          path,
          leaves: 1,
          what:
            // The name of an assistant stands on its lines already.
            [record && (record.part || !record.assistant) ? record.name : '', ...place]
              .filter(Boolean)
              .join(' › ') || file,
          outcome: empty ? 'info' : 'lost',
          why: empty ? EMPTY : NOT_RECOGNISED,
          to: '',
          preview: preview(value, this.#isSecret(file, path)),
          record: record?.name ?? '',
          parts: () => this.#partsOf({ file, path, value, taken: [[path, value]] }),
          unknown: !empty
        });
      }
    }
    return [...rows, ...this.#notes.map(row => ({ ...row, preview: '', parts: () => [] }))];
  }

  /**
   * The rows as people read them: values of one thing (the name and the bytes
   * of a file, the parts of a tool) with the same fate are one line. `count`
   * says how many rows it stands for, and `parts` holds every value behind it
   * (empty when `preview` shows all there is). When they come from several
   * records or files, each value says from which, and the line names no record.
   */
  lines() {
    const lines = new Map();
    const from = ({ file, record }, parts) => parts.map(part => ({ ...part, record, file }));
    for (const { slot, parts, ...row } of this.#rows()) {
      const key = JSON.stringify([
        row.assistant,
        slot || `${row.file} ${row.path.replace(/\/[^/]*$/, '')}`,
        row.what,
        row.outcome,
        row.why,
        row.unknown ? row.path : ''
      ]);
      const line = lines.get(key);
      if (line) {
        line.leaves += row.leaves;
        line.count += 1;
        line.previews.push(row.preview);
        line.parts.push(...from(row, parts()));
      } else {
        lines.set(key, {
          slot: slot || null,
          ...row,
          count: 1,
          previews: [row.preview],
          parts: from(row, parts())
        });
      }
    }
    return [...lines.values()].map(({ previews, ...line }) => {
      const shown = cutText([...new Set(previews)].filter(Boolean).join(', '), PREVIEW_LENGTH);
      const [first] = line.parts;
      const saysAll =
        line.parts.length === 0 ||
        (line.parts.length === 1 && first.path === line.path && first.value === shown);
      const mixed = {
        record: line.parts.some(part => part.record !== line.record),
        file: line.parts.some(part => part.file !== line.file)
      };
      const parts = line.parts.map(({ path, value, record, file }) => ({
        path,
        value,
        ...(mixed.record && record && { record }),
        ...(mixed.file && { file })
      }));
      return {
        ...line,
        record: mixed.record ? '' : line.record,
        preview: shown,
        parts: saysAll ? [] : parts
      };
    });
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
