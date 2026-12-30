// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { CATALOGUES, inLanguage, joined, Message, say } from './messages.js';
import {
  HIDDEN,
  isAboutField,
  isInSignIn,
  isPresetSecret,
  isSecretName,
  isSecretUnknown,
  maskText,
  maskAt,
  withoutContacts,
  withoutKeysInPaths
} from './secrets.js';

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

export const NOT_RECOGNISED = say`This importer does not know this part of the export.`;
export const NOT_WRITTEN = say`This part was read, but nothing in iHub took it.`;

/** Fits an entry whose value turned out to be blank. */
const EMPTY = say`Empty in the export.`;

const UNREADABLE = say`Some characters could not be read and show as \uFFFD. The export is damaged or not saved as UTF-8.`;

const PREVIEW_LENGTH = 160;

/** The longest text of one value in `parts` of a line. */
const PART_LENGTH = 2000;

/**
 * The most values a line keeps in `parts`; `moreParts` counts the rest. The
 * settings of an assistant stay far below it. A database export of a whole
 * product has millions of values nobody will read one by one.
 */
export const PARTS_KEPT = 5000;

const escapeKey = key => String(key).replace(/~/g, '~0').replace(/\//g, '~1');

/** A JSON pointer from path segments: `pointer('a', 0)` → `/a/0`. */
export const pointer = (...segments) => segments.map(s => `/${escapeKey(s)}`).join('');

/** Whether a value at this place is a secret: any part of the way to it can say so. */
export function isSecretPath(path) {
  const keys = segmentsOf(path);
  return !isAboutField(keys) && (isInSignIn(keys) || keys.some(isSecretName));
}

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
  if (value instanceof Message) return String(value);
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

/**
 * Every leaf of a JSON value as `[pointer, value]`; an empty object or list is a leaf.
 *
 * @param {unknown} value
 * @param {Set<string>} [whole] - Pointers whose value is one leaf, whatever is in it
 */
export function leavesOf(value, whole, from = '') {
  const leaves = [];
  const stack = [['', value]];
  while (stack.length > 0) {
    const [path, current] = stack.pop();
    if (isContainer(current) && Object.keys(current).length > 0 && !whole?.has(from + path)) {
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

export const segmentsOf = path =>
  path
    .split('/')
    .slice(1)
    .map(raw => raw.replace(/~1/g, '/').replace(/~0/g, '~'));

function cutText(text, length) {
  if (text.length <= length) return text;
  return `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/** A value on one line; a list or object with a single value in it as that value. */
function preview(value, { hidden, keys = [], contact, length = PREVIEW_LENGTH }) {
  const name = keys.findLast(key => !/^\d+$/.test(key)) ?? '';
  let shown = maskAt(keys, contact ? value : withoutContacts(value, name), hidden);
  if (isContainer(shown)) {
    const filled = leavesOf(shown).filter(([, leaf]) => !isEmpty(leaf));
    shown = filled.length === 1 ? filled[0][1] : shown;
  }
  const text = typeof shown === 'string' ? shown : JSON.stringify(shown);
  return cutText(
    withoutKeysInPaths(String(text ?? ''))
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

/** What an empty list, object or text shows as. */
const NOTHING = new Set(['', '[]', '{}', 'null']);

/** A value that is empty says nothing beside one that is not. */
const withoutEmpty = (all, textOf) => {
  const filled = all.filter(one => !NOTHING.has(textOf(one)));
  return filled.length > 0 ? filled : all;
};

const withoutKey = text => withoutKeysInPaths(maskText(text));

/**
 * A text of the report without a key in it. Only values of the export can hold
 * one: with the words around it, `Flow "Authorization": …` would look like one.
 */
const spokenIn = (text, language) =>
  withoutKeysInPaths(inLanguage(text, language, value => withoutKey(value)));

/** The texts of a line in a language, without a key in them. */
const inWordsOf = (texts, language) =>
  Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, spokenIn(text, language)]));

/** A value whose parts are shown or hidden one by one. */
function hiddenIn(value, path, isHidden) {
  if (!isContainer(value)) return isHidden(path, value) ? HIDDEN : value;
  if (Array.isArray(value)) {
    return value.map((child, index) => hiddenIn(child, `${path}/${index}`, isHidden));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      hiddenIn(child, path + pointer(key), isHidden)
    ])
  );
}

export class Ledger {
  /** file → { root, whole, leaves: Map<pointer, { value, entry }> } */
  #documents = new Map();
  /** The documents that are files, known by size and checksum. */
  #files = new Set();
  #entries = [];
  /** file → what its root is called elsewhere: names tell what is a secret. */
  #rootNames = new Map();
  #slots = new Map();
  #notes = [];
  #failures = [];
  /** `file` + newline + pointer → { assistant, name } */
  #records = new Map();

  /**
   * Enter a parsed document (JSON, YAML, XML as an object).
   *
   * @param {Iterable<string>} [whole] - Pointers of records that count as one value each, such
   *   as the messages of a chat: nobody has to decide about their single fields.
   */
  addDocument(file, root, whole = []) {
    if (this.#documents.has(file)) throw new Error(`Entered twice: ${file}`);
    const kept = new Set(whole);
    const leaves = new Map(
      leavesOf(root, kept).map(([path, value]) => [path, { value, entry: null }])
    );
    this.#documents.set(file, { root, whole: kept, leaves });
  }

  /** Say what the whole of a document is called where it stands in a larger one. */
  nameRoot(file, name) {
    this.#rootNames.set(file, name);
  }

  /** Enter a file as one value, known by its size and a checksum of its bytes. */
  addFile(file, bytes) {
    this.addDocument(file, fingerprint(bytes));
    this.#files.add(file);
  }

  /** What the report shows of a whole file in a language; any other value is shown as it is. */
  #sizeOf(file, path, shown, language) {
    if (path !== '' || !this.#files.has(file)) return shown;
    const [, size, sum] = /^(\d+) bytes, checksum (\w+)$/.exec(shown) ?? [];
    return sum ? say`${size} bytes, checksum ${sum}`.in(language) : shown;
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
      words.push(isEntry ? nameIn(current) || say`no. ${Number(key) + 1}` : key);
    }
    return words;
  }

  /** The names on the way to a value, that of the document in front. */
  #keysTo(file, path) {
    const root = this.#rootNames.get(file);
    return root ? [root, ...segmentsOf(path)] : segmentsOf(path);
  }

  /** Whether a value stands below a name that says it is a secret. */
  #isSecret(file, path) {
    return (
      isSecretPath(pointer(...this.#keysTo(file, path))) ||
      isPresetSecret(this.valueAt(file), segmentsOf(path))
    );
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
    const taken = leavesOf(value, document.whole, path)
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
    // Who could use an assistant: an admin needs the addresses to give access again.
    const contact = slot === 'access';
    const fields = { assistant, slot, what, reference, expect, secret, contact };
    const entry = this.#take(file, path, fields);
    if (!entry) return null;
    const key = `${assistant}\n${slot}`;
    this.#slots.set(key, [...(this.#slots.get(key) || []), entry]);
    return entry;
  }

  /**
   * A value whose fate the reader knows already. `secret` keeps the value out
   * of the report. An empty secret is none: there was nothing to take over.
   *
   * @param {boolean|((path: string, value: unknown) => boolean)} [fate.secret] - A
   *   function decides for each value below `path`.
   * @param {Map<string, string>} [fate.shown] - Pointer → what the report shows
   *   in place of the value there, when a reader has hidden the keys in it.
   * @param {string} [fate.group] - Values with the same `what`, fate and group
   *   are one line of the report, also when they stand far apart.
   * @param {boolean} [fate.contact] - The value is an e-mail address an admin
   *   needs. Addresses of people are left out of the report otherwise.
   */
  settle(
    file,
    path,
    { assistant = null, what, outcome, why = '', to = '', secret = false, shown, group, contact }
  ) {
    if (!OUTCOMES.includes(outcome)) throw new Error(`Unknown outcome: ${outcome}`);
    const fate =
      secret && isBlank(this.valueAt(file, path))
        ? { outcome: 'info', why: EMPTY, to: '', secret: false }
        : { outcome, why, to, secret };
    return this.#take(file, path, { assistant, what, group, contact, shown, ...fate });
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
      if (!readable) entry.why = joined([outcome === 'changed' && why, UNREADABLE]);
      else entry.why = same ? why : why || say`The text in iHub is not identical to the original.`;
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
   * The values behind an entry, one by one: the first of them, and how many
   * there are. What the writer took over as a whole (an API description, a
   * file) stays one value.
   */
  #partsOf({ file, path, value, taken, slot, secret, shown, contact, outcome }, most = PARTS_KEPT) {
    const whole = slot && ['moved', 'changed'].includes(outcome);
    const filled = whole ? [] : taken.filter(([, leaf]) => !isEmpty(leaf));
    const all = filled.length > 0 ? filled : [[path, value]];
    const isHidden = (at, leaf) => (typeof secret === 'function' ? secret(at, leaf) : secret);
    const first = all.slice(0, most).map(([at, leaf]) => ({
      path: at,
      value:
        // A password can be a number. The mask of a name keeps numbers: `max_tokens`.
        isHidden(at, leaf) && typeof leaf === 'number'
          ? HIDDEN
          : preview(shown ? (shown.get(at) ?? HIDDEN) : leaf, {
              hidden: isHidden(at, leaf) || this.#isSecret(file, at),
              keys: this.#keysTo(file, at),
              contact,
              length: PART_LENGTH
            })
    }));
    return { first, count: all.length };
  }

  /**
   * An error of the importer itself, for the log of the server: its kind and
   * where it happened. Its message can hold a value of the export.
   */
  failed(error) {
    const where = String(error?.stack ?? '')
      .split('\n')
      .filter(line => /^\s*at /.test(line))
      .slice(0, 3)
      .map(line => line.trim());
    this.#failures.push({ name: String(error?.name ?? 'Error'), where });
  }

  get failures() {
    return [...this.#failures];
  }

  /** Every line of the report. Nothing entered is missing from it. */
  rows() {
    return this.#rows().map(({ parts: _parts, group: _group, texts: _texts, ...row }) => row);
  }

  /**
   * The rows with their texts in English, and in `texts` as the reader wrote
   * them. No key is in a text either: a reader can quote a value.
   */
  #rows() {
    return this.#allRows().map(row => {
      const { what, why, to, record } = row;
      const texts = { what, why, to, record };
      return { ...row, ...inWordsOf(texts, 'en'), texts };
    });
  }

  #preview({ file, path, value, contact, secret, shown }) {
    if (secret === true) return HIDDEN;
    let own = value;
    if (shown) own = [...shown.values()].join('\n');
    else if (secret) own = hiddenIn(value, path, secret);
    return preview(own, {
      hidden: this.#isSecret(file, path),
      keys: this.#keysTo(file, path),
      contact
    });
  }

  #allRows() {
    const rows = this.#entries.map(
      ({ value, reference: _r, expect: _e, taken, contact, shown, ...entry }) => {
        const outcome = entry.outcome || (isEmpty(value) ? 'info' : 'lost');
        return {
          ...entry,
          outcome,
          why: entry.outcome ? entry.why : isEmpty(value) ? EMPTY : NOT_WRITTEN,
          to: entry.to || '',
          preview: this.#preview({ ...entry, value, contact, shown }),
          record: this.#recordAt(entry.file, entry.path)?.name ?? '',
          parts: most => this.#partsOf({ ...entry, value, taken, contact, shown, outcome }, most)
        };
      }
    );
    for (const [file, { leaves }] of this.#documents) {
      for (const [path, { value, entry }] of leaves) {
        if (entry) continue;
        const empty = isEmpty(value);
        const record = this.#recordAt(file, path);
        const place = this.#placeOf(file, path, record?.path);
        const secret = isSecretUnknown(segmentsOf(path), value);
        rows.push({
          assistant: record?.assistant ?? null,
          file,
          path,
          leaves: 1,
          what:
            // The name of an assistant stands on its lines already.
            joined(
              [record && (record.part || !record.assistant) ? record.name : '', ...place],
              ' › '
            ) || file,
          outcome: empty ? 'info' : 'lost',
          why: empty ? EMPTY : NOT_RECOGNISED,
          to: '',
          preview: this.#preview({ file, path, value, secret }),
          record: record?.name ?? '',
          parts: most => this.#partsOf({ file, path, value, secret, taken: [[path, value]] }, most),
          unknown: !empty
        });
      }
    }
    const none = () => ({ first: [], count: 0 });
    return [...rows, ...this.#notes.map(row => ({ ...row, preview: '', parts: none }))];
  }

  /**
   * The rows as people read them: values of one thing (the name and the bytes
   * of a file, the parts of a tool) with the same fate are one line. `count`
   * says how many rows it stands for, and `parts` holds the values behind it
   * (empty when `preview` shows all there is), at most {@link PARTS_KEPT} of
   * them; `moreParts` says how many more there are. When they come from several
   * records or files, each value says from which, and the line names no record.
   */
  lines() {
    const lines = new Map();
    const from = ({ file, texts }, parts) =>
      parts.map(part => ({ ...part, record: texts.record, file }));
    for (const { slot, parts, group, ...row } of this.#rows()) {
      const key = JSON.stringify([
        row.assistant,
        slot || group || `${row.file} ${row.path.replace(/\/[^/]*$/, '')}`,
        row.what,
        row.outcome,
        row.why,
        row.unknown ? row.path : ''
      ]);
      const line = lines.get(key);
      const shown = { preview: row.preview, file: row.file, path: row.path };
      const { first, count } = parts(PARTS_KEPT - (line?.parts.length ?? 0));
      if (line) {
        line.leaves += row.leaves;
        line.count += 1;
        // Thousands of records show the same dots.
        if (row.preview !== line.previews.at(-1).preview || !row.path) line.previews.push(shown);
        for (const part of from(row, first)) line.parts.push(part);
        line.moreParts += count - first.length;
      } else {
        lines.set(key, {
          slot: slot || null,
          ...row,
          count: 1,
          previews: [shown],
          parts: from(row, first),
          moreParts: count - first.length
        });
      }
    }
    return [...lines.values()].map(line => {
      const english = this.#lineIn(line, 'en');
      return { ...english, translations: this.#translationsOf(line, english) };
    });
  }

  /** A line with everything the importer says in it in one language. */
  #lineIn({ previews, texts, ...line }, language) {
    const words = inWordsOf(texts, language);
    const shown = (file, path, text) => this.#sizeOf(file, path, text, language);
    const preview = cutText(
      [
        ...new Set(
          withoutEmpty(previews, one => one.preview).map(one =>
            shown(one.file, one.path, one.preview)
          )
        )
      ]
        .filter(Boolean)
        .join(', '),
      PREVIEW_LENGTH
    );
    const parts = withoutEmpty(line.parts, one => one.value).map(
      ({ path, value, record, file }) => ({
        path,
        value: shown(file, path, value),
        record: spokenIn(record, language),
        file
      })
    );
    const [first] = parts;
    const saysAll =
      parts.length === 0 ||
      (line.moreParts === 0 &&
        parts.length === 1 &&
        first.path === line.path &&
        first.value === preview);
    const mixed = {
      record: parts.some(part => part.record !== words.record),
      file: parts.some(part => part.file !== line.file)
    };
    return {
      ...line,
      ...words,
      record: mixed.record ? '' : words.record,
      preview,
      parts: saysAll
        ? []
        : parts.map(({ path, value, record, file }) => ({
            path,
            value,
            ...(mixed.record && record && { record }),
            ...(mixed.file && { file })
          }))
    };
  }

  /** What `lineIn` of `messages.js` needs: the texts that differ from the English ones. */
  #translationsOf(line, english) {
    const differing = (one, other, keys) =>
      Object.fromEntries(keys.filter(key => one[key] !== other[key]).map(key => [key, one[key]]));
    return Object.fromEntries(
      Object.keys(CATALOGUES).map(language => {
        const other = this.#lineIn(line, language);
        const parts = Object.fromEntries(
          other.parts
            .map((part, index) => [
              index,
              differing(part, english.parts[index], ['value', 'record'])
            ])
            .filter(([, texts]) => Object.keys(texts).length > 0)
        );
        return [
          language,
          {
            ...differing(other, english, ['what', 'why', 'to', 'record', 'preview']),
            ...(Object.keys(parts).length > 0 && { parts })
          }
        ];
      })
    );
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
