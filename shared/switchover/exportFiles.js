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

const decoder = new TextDecoder('utf-8');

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
      .on('error', reject)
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

export class ExportFiles {
  #files = new Map();
  #yaml;

  constructor(yaml) {
    this.#yaml = yaml;
  }

  add(path, bytes) {
    let free = path;
    for (let n = 2; this.#files.has(free); n += 1) free = `${path} (${n})`;
    this.#files.set(free, bytes);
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
    return bytes ? decoder.decode(bytes).replace(/^\uFEFF/, '') : undefined;
  }

  /** The parsed file, or `undefined` when it is not valid JSON. */
  json(path) {
    try {
      return JSON.parse(this.text(path));
    } catch {
      return undefined;
    }
  }

  /** Parse YAML (JSON is YAML too); throws on a syntax error. Dates stay text. */
  parseYaml(text) {
    return this.#yaml.load(text, { schema: this.#yaml.CORE_SCHEMA || this.#yaml.JSON_SCHEMA });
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
    // One archive needs no prefix; several keep their files apart by name.
    const inside = uploads.length === 1 && depth === 0 ? '' : `${prefix}${name}/`;
    for (const entry of Object.values(zip.files)) {
      if (entry.dir || JUNK.test(entry.name)) continue;
      const content = await inflate(entry, limits.bytes - total);
      const slash = entry.name.lastIndexOf('/') + 1;
      await unpack(
        entry.name.slice(slash),
        content,
        inside + entry.name.slice(0, slash),
        depth + 1
      );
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
    // Not front matter: the text starts with a rule.
  }
  return { data: {}, body: text };
}
