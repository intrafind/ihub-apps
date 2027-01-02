// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files of an upload, archives unpacked, as one flat list. The two
 * parsers come from the caller (`jszip`, `js-yaml`), so this runs in the
 * browser and on the server.
 *
 * @module shared/switchover/exportFiles
 */

export const LIMITS = { files: 5000, bytes: 500 * 1024 * 1024, depth: 3 };

/** Deeper than any export, and shallow enough for every function that walks a value. */
const MAX_DEPTH = 300;

/** Values a YAML text may unfold to; a few lines of references can stand for billions. */
const MAX_YAML_VALUES = 2_000_000;

/**
 * Values the data of one upload may hold together; each takes many times its
 * size in memory. Chats are apart: years of them are the bulk of an honest
 * export. `texts` are the texts in the data that are parsed once more.
 */
export const VALUE_LIMITS = { all: 10_000_000, withoutChats: 1_000_000, texts: 10_000_000 };

/** Text of a file. Windows tools save JSON as UTF-16 as well; the first bytes say so. */
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

const isContainer = value => value !== null && typeof value === 'object';

/**
 * Refuse a value nobody can walk: nested too deep, holding itself, or (YAML
 * references) unfolding to more values than memory has room for.
 *
 * @returns {number} How many values it unfolds to.
 */
function assertWalkable(root) {
  const known = new Map();
  const visit = (value, depth) => {
    if (value === null || typeof value !== 'object') return { size: 1, height: 0 };
    let result = known.get(value);
    if (result === null) throw new Error('A value holds itself.');
    if (!result) {
      if (depth > MAX_DEPTH) throw new Error('Nested too deep.');
      known.set(value, null);
      result = { size: 1, height: 0 };
      for (const child of Object.values(value)) {
        const { size, height } = visit(child, depth + 1);
        result.size += size;
        result.height = Math.max(result.height, height + 1);
      }
      known.set(value, result);
    }
    if (depth + result.height > MAX_DEPTH) throw new Error('Nested too deep.');
    if (result.size > MAX_YAML_VALUES) throw tooManyValues(MAX_YAML_VALUES);
    return result;
  };
  return visit(root, 0).size;
}

const [QUOTE, BACKSLASH, COLON, COMMA] = [0x22, 0x5c, 0x3a, 0x2c];
const [LIST, OBJECT] = [0x5b, 0x7b];

/**
 * How many `"key":` a JSON text has, and how many values at most. Counted
 * before the text is parsed: afterwards the memory is gone.
 */
function measureJson(text) {
  let keys = 0;
  let values = 1;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === COMMA || code === LIST || code === OBJECT) values += 1;
    else if (code === COLON) keys += 1;
    else if (code === QUOTE) {
      for (at += 1; at < text.length && text.charCodeAt(at) !== QUOTE; at += 1) {
        if (text.charCodeAt(at) === BACKSLASH) at += 1;
      }
    }
  }
  return { keys, values };
}

/** A conversation or a message of one, as ChatGPT, LibreChat, Langdock and Open WebUI write them. */
const isChat = value =>
  isContainer(value.mapping) ||
  isContainer(value.messages) ||
  isContainer(value.messagesTree) ||
  isContainer(value.history?.messages) ||
  (typeof value.messageId === 'string' && typeof value.conversationId === 'string');

/**
 * `JSON.parse`, except that it throws where that would drop something without
 * a word: of a field that stands twice in one object it keeps the last.
 *
 * @param {string} text
 * @param {(values: number) => void} assertRoom - Throws when there are too many.
 * @returns {{ root: unknown, all: number, withoutChats: number }} And how many values it holds.
 */
function parseJson(text, assertRoom) {
  const measured = measureJson(text);
  assertRoom(measured.values);
  const root = JSON.parse(text);
  let keys = 0;
  let all = 0;
  let withoutChats = 0;
  const visit = (value, depth, inChat) => {
    all += 1;
    if (!inChat) withoutChats += 1;
    if (!isContainer(value)) return;
    if (depth > MAX_DEPTH) throw new Error('Nested too deep.');
    if (Array.isArray(value)) {
      for (const child of value) visit(child, depth + 1, inChat);
      return;
    }
    const isInChat = inChat || isChat(value);
    for (const key of Object.keys(value)) {
      keys += 1;
      visit(value[key], depth + 1, isInChat);
    }
  };
  visit(root, 0, false);
  if (keys !== measured.keys) throw new Error('A field stands twice.');
  return { root, all, withoutChats };
}

export class ExportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
  }
}

const tooManyValues = limit =>
  new ExportError(
    'tooLarge',
    `The export holds more than ${limit.toLocaleString('en')} values, which is more than this importer can read at once. Leave out what you do not need, or upload the export in parts.`
  );

/** How many values an upload held so far, whoever reads them. */
class Budget {
  #used = { all: 0, withoutChats: 0, texts: 0 };
  #limits;
  /** Stays: a reader that takes the error for a damaged file must not hide it. */
  #error = null;

  constructor(limits) {
    this.#limits = limits;
  }

  /** Throws when the values, or any before them, were too many. */
  assertRoom(values = {}) {
    for (const [kind, count] of Object.entries(values)) {
      if (this.#used[kind] + count > this.#limits[kind]) {
        this.#error ??= tooManyValues(this.#limits[kind]);
      }
    }
    if (this.#error) throw this.#error;
  }

  spend(values) {
    this.assertRoom(values);
    for (const [kind, count] of Object.entries(values)) this.#used[kind] += count;
  }

  /** Runs a parser; that one value alone is too large counts for the whole upload. */
  watch(parse) {
    try {
      return parse();
    } catch (error) {
      if (error instanceof ExportError) this.#error ??= error;
      throw error;
    }
  }
}

const isZip = bytes =>
  bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** Office documents and similar are ZIP files too, but one value each. */
const PACKAGE_EXTENSION = /\.(docx|xlsx|pptx|docm|xlsm|pptm|odt|ods|odp|epub|jar|msapp|pbix)$/i;

/** What an operating system adds to an archive; never part of an export. */
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/;

/** Bytes of an entry, stopped as soon as they pass the budget (a ZIP bomb states a false size). */
function inflate(entry, budget) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const stream = entry.internalStream('uint8array');
    stream
      .on('data', chunk => {
        size += chunk.length;
        if (size > budget) {
          stream.pause();
          reject(new ExportError('tooLarge', 'The export is larger than this importer accepts.'));
          return;
        }
        chunks.push(chunk);
      })
      .on('error', () =>
        reject(new ExportError('unreadable', `${entry.name} in the ZIP file is damaged.`))
      )
      .on('end', () => {
        const bytes = new Uint8Array(size);
        let at = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, at);
          at += chunk.length;
        }
        resolve(bytes);
      })
      .resume();
  });
}

/** Where a ZIP signature `PK…` stands for the last time, or -1. */
function lastSignature(bytes, third, fourth) {
  for (let at = bytes.length - 4; at >= 0; at -= 1) {
    if (
      bytes[at] === 0x50 &&
      bytes[at + 1] === 0x4b &&
      bytes[at + 2] === third &&
      bytes[at + 3] === fourth
    ) {
      return at;
    }
  }
  return -1;
}

/**
 * Where the directory of a ZIP starts, or -1. The places are searched the way
 * JSZip does it, so that both read the same directory.
 */
function directoryStart(bytes, view) {
  // As JSZip reads numbers: 32 bits with a sign, also of those with 64.
  const int = at => (at >= 0 && at + 4 <= bytes.length ? view.getInt32(at, true) : -1);
  const end = lastSignature(bytes, 5, 6);
  if (end < 0 || end + 22 > bytes.length) return -1;
  let size = int(end + 12);
  let offset = int(end + 16);
  let after = 0;
  const isZip64 =
    [4, 6, 8, 10].some(at => view.getUint16(end + at, true) === 0xffff) ||
    size === -1 ||
    offset === -1;
  if (isZip64) {
    const locator = lastSignature(bytes, 6, 7);
    if (locator < 0) return -1;
    let record = int(locator + 8);
    if (int(record) !== 0x06064b50) record = lastSignature(bytes, 6, 6);
    if (record < 0) return -1;
    size = int(record + 40);
    offset = int(record + 48);
    after = 20 + 12 + int(record + 4);
  }
  // Something can stand in front of an archive: all places are then that much further.
  return offset + Math.max(0, end - (offset + size + after));
}

/**
 * What a ZIP lists in its directory, counted before anything is unpacked.
 * `files` leaves out the folders: two files with one name reach us as one, so
 * the caller compares.
 */
function listedIn(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = directoryStart(bytes, view);
  let entries = 0;
  let files = 0;
  while (at >= 0 && at + 46 <= bytes.length && view.getUint32(at, true) === 0x02014b50) {
    const name = view.getUint16(at + 28, true);
    entries += 1;
    if (bytes[at + 45 + name] !== 0x2f) files += 1;
    at += 46 + name + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return { entries, files };
}

export class ExportFiles {
  #files = new Map();
  #names = new Map();
  #json = new Map();
  #lines = new Map();
  /** YAML files whose values were counted: they are parsed each time. */
  #counted = new Set();
  #yaml;
  #budget;

  constructor(yaml, valueLimits = VALUE_LIMITS) {
    this.#yaml = yaml;
    this.#budget = new Budget(valueLimits);
  }

  /** Throws when the upload held too many values, whoever noticed it. */
  assertRoom() {
    this.#budget.assertRoom();
  }

  /** Count values that were read from a file without the parsers here. */
  spend(values) {
    this.#budget.spend({ all: values, withoutChats: values });
  }

  /** A second file of the same path becomes `name (2).json`: its ending still tells its type. */
  add(path, bytes) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    const cut = dot > 0 ? path.length - name.length + dot : path.length;
    let free = path;
    for (let n = 2; this.#files.has(free); n += 1) {
      free = `${path.slice(0, cut)} (${n})${path.slice(cut)}`;
    }
    this.#files.set(free, bytes);
    this.#names.set(free, name);
  }

  /** The name a file had in the export, without its folder. */
  nameOf(path) {
    return this.#names.get(path);
  }

  /** The same files, but only some of them. */
  only(paths) {
    const files = new ExportFiles(this.#yaml);
    files.#json = this.#json;
    files.#lines = this.#lines;
    files.#counted = this.#counted;
    files.#budget = this.#budget;
    for (const path of paths) {
      files.#files.set(path, this.#files.get(path));
      files.#names.set(path, this.#names.get(path));
    }
    return files;
  }

  get paths() {
    return [...this.#files.keys()];
  }

  has(path) {
    return this.#files.has(path);
  }

  bytes(path) {
    return this.#files.get(path);
  }

  text(path) {
    const bytes = this.#files.get(path);
    return bytes ? decode(bytes).replace(/^\uFEFF/, '') : undefined;
  }

  /** The parsed file, or `undefined` when it is not valid JSON. Do not change it. */
  json(path) {
    if (!this.#json.has(path)) {
      let root;
      try {
        root = this.#fileJson(this.text(path));
      } catch (error) {
        if (error instanceof ExportError) throw error;
        root = undefined;
      }
      this.#json.set(path, root);
    }
    return this.#json.get(path);
  }

  /** One JSON document per line, or `undefined` when a line is none. Do not change them. */
  jsonLines(path) {
    if (!this.#lines.has(path)) {
      let roots;
      try {
        const lines = (this.text(path) || '').split(/\r?\n/).filter(line => line.trim());
        roots = lines.length > 0 ? lines.map(line => this.#fileJson(line)) : undefined;
      } catch (error) {
        if (error instanceof ExportError) throw error;
      }
      this.#lines.set(path, roots);
    }
    return this.#lines.get(path);
  }

  #fileJson(text) {
    const budget = this.#budget;
    const { root, all, withoutChats } = parseJson(text, values =>
      budget.assertRoom({ all: values })
    );
    budget.spend({ all, withoutChats });
    return root;
  }

  /**
   * Parse YAML or JSON; throws on a syntax error. Dates stay text, and `<<`
   * merges what it points to.
   */
  parseYaml(text) {
    const { root, size } = this.#read(text);
    this.#budget.spend({ texts: size });
    return root;
  }

  #read(text) {
    const budget = this.#budget;
    budget.assertRoom();
    if (/^\s*[{[]/.test(text)) {
      try {
        const { root, all } = parseJson(text, values => budget.assertRoom({ texts: values }));
        return { root, size: all };
      } catch (error) {
        if (error instanceof ExportError) throw error;
        // YAML may start with a bracket too.
      }
    }
    const { CORE_SCHEMA, JSON_SCHEMA, mergeTag } = this.#yaml;
    const schema = CORE_SCHEMA || JSON_SCHEMA;
    const root = this.#yaml.load(text, {
      schema: mergeTag && schema.withTags ? schema.withTags(mergeTag) : schema
    });
    return { root, size: budget.watch(() => assertWalkable(root)) };
  }

  yaml(path) {
    try {
      const { root, size } = this.#read(this.text(path));
      if (!this.#counted.has(path)) this.spend(size);
      this.#counted.add(path);
      return root;
    } catch (error) {
      if (error instanceof ExportError) throw error;
      return undefined;
    }
  }
}

/**
 * @param {{name: string, bytes: Uint8Array}[]} uploads
 * @param {{JSZip: object, yaml: object, limits?: object}} deps
 * @returns {Promise<ExportFiles>}
 */
export async function openExport(uploads, { JSZip, yaml, limits = LIMITS }) {
  const files = new ExportFiles(yaml, limits.values);
  let listed = 0;
  let count = 0;
  let total = 0;

  const add = (path, bytes) => {
    count += 1;
    total += bytes.length;
    if (count > limits.files || total > limits.bytes) {
      throw new ExportError('tooLarge', 'The export is larger than this importer accepts.');
    }
    files.add(path, bytes);
  };

  const unpack = async (name, bytes, prefix, depth) => {
    if (!isZip(bytes) || PACKAGE_EXTENSION.test(name) || depth >= limits.depth) {
      add(prefix + name, bytes);
      return;
    }
    const inZip = listedIn(bytes);
    listed += inZip.entries;
    if (listed > limits.files) {
      throw new ExportError(
        'tooLarge',
        `The ZIP file holds more than ${limits.files.toLocaleString('en')} files and folders, which is more than this importer reads at once. Leave out what you do not need, or upload the export in parts.`
      );
    }
    let zip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      throw new ExportError('unreadable', `${name} is not a readable ZIP file.`);
    }
    if (inZip.files > Object.values(zip.files).filter(entry => !entry.dir).length) {
      throw new ExportError(
        'unreadable',
        `${name} holds two files with the same name. Unpack it and upload the files.`
      );
    }
    // One archive needs no prefix; several keep their files apart by name.
    const inside = uploads.length === 1 && depth === 0 ? '' : `${prefix}${name}/`;
    for (const entry of Object.values(zip.files)) {
      if (entry.dir || JUNK.test(entry.name)) continue;
      const content = await inflate(entry, limits.bytes - total);
      // Some Windows tools write folders with a backslash.
      const path = entry.name.replace(/\\/g, '/');
      const slash = path.lastIndexOf('/') + 1;
      await unpack(path.slice(slash), content, inside + path.slice(0, slash), depth + 1);
    }
  };

  for (const { name, bytes } of uploads) await unpack(name, bytes, '', 0);
  if (count === 0) throw new ExportError('empty', 'The export holds no files.');
  return files;
}

/** `{ data, body, bodyOffset }` of a Markdown file with YAML front matter. */
export function splitFrontMatter(files, text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { data: {}, body: text };
  try {
    const data = files.parseYaml(match[1]);
    if (data && typeof data === 'object') return { data, body: text.slice(match[0].length) };
  } catch {
    // Not YAML. Plain `key: value` lines are still meant as such: a colon in
    // a description is the usual mistake.
    const lines = match[1].split(/\r?\n/).filter(line => line.trim());
    const pairs = lines.map(line => /^([\w-]+):[ \t]*(.*)$/.exec(line));
    if (pairs.every(Boolean) && new Set(pairs.map(pair => pair[1])).size === pairs.length) {
      return {
        data: Object.fromEntries(pairs.map(([, key, value]) => [key, value.trim()])),
        body: text.slice(match[0].length)
      };
    }
  }
  return { data: {}, body: text };
}
