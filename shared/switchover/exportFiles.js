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

/** Text of a file. Windows tools save JSON as UTF-16 as well; the first bytes say so. */
function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Refuse a value nobody can walk: nested too deep, holding itself, or (YAML
 * references) unfolding to more values than memory has room for.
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
    if (result.size > MAX_YAML_VALUES) throw new Error('Too many values.');
    return result;
  };
  visit(root, 0);
}

/** How many `"key":` a JSON text has. */
function keysInText(text) {
  let keys = 0;
  for (let at = text.indexOf('"'); at >= 0; at = text.indexOf('"', at + 1)) {
    for (at += 1; text[at] !== '"'; at += 1) if (text[at] === '\\') at += 1;
    let next = at + 1;
    while (/\s/.test(text[next] ?? '')) next += 1;
    if (text[next] === ':') keys += 1;
  }
  return keys;
}

/**
 * `JSON.parse`, except that it throws where that would drop something without
 * a word: of a field that stands twice in one object it keeps the last.
 */
function parseJson(text) {
  const root = JSON.parse(text);
  let keys = 0;
  const visit = (value, depth) => {
    if (value === null || typeof value !== 'object') return;
    if (depth > MAX_DEPTH) throw new Error('Nested too deep.');
    const children = Object.values(value);
    if (!Array.isArray(value)) keys += children.length;
    for (const child of children) visit(child, depth + 1);
  };
  visit(root, 0);
  if (keys !== keysInText(text)) throw new Error('A field stands twice.');
  return root;
}

export class ExportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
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

/**
 * How many files (folders aside) a ZIP lists in its directory. Two with one
 * name reach us as one, so the caller compares. 0 when it cannot be told.
 */
function filesListed(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) return 0;
  let at = view.getUint32(end + 16, true);
  let count = 0;
  while (at + 46 <= end && view.getUint32(at, true) === 0x02014b50) {
    const name = view.getUint16(at + 28, true);
    if (bytes[at + 45 + name] !== 0x2f) count += 1;
    at += 46 + name + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return count;
}

export class ExportFiles {
  #files = new Map();
  #names = new Map();
  #json = new Map();
  #yaml;

  constructor(yaml) {
    this.#yaml = yaml;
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
        root = parseJson(this.text(path));
      } catch {
        root = undefined;
      }
      this.#json.set(path, root);
    }
    return this.#json.get(path);
  }

  /**
   * Parse YAML or JSON; throws on a syntax error. Dates stay text, and `<<`
   * merges what it points to.
   */
  parseYaml(text) {
    if (/^\s*[{[]/.test(text)) {
      try {
        return parseJson(text);
      } catch {
        // YAML may start with a bracket too.
      }
    }
    const { CORE_SCHEMA, JSON_SCHEMA, mergeTag } = this.#yaml;
    const schema = CORE_SCHEMA || JSON_SCHEMA;
    const root = this.#yaml.load(text, {
      schema: mergeTag && schema.withTags ? schema.withTags(mergeTag) : schema
    });
    assertWalkable(root);
    return root;
  }

  yaml(path) {
    try {
      return this.parseYaml(this.text(path));
    } catch {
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
  const files = new ExportFiles(yaml);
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
    let zip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      throw new ExportError('unreadable', `${name} is not a readable ZIP file.`);
    }
    if (filesListed(bytes) > Object.values(zip.files).filter(entry => !entry.dir).length) {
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
