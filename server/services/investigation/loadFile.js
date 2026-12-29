// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads the export of a review platform: a ZIP with a load file (`.dat` in the Concordance form, or
 * `.csv`), one row per document, and the texts or files the rows name.
 *
 * Nothing is unpacked to disk. Every entry is measured before it is read, a ZIP with a path that
 * leaves it is refused, and a row can only name a file inside the ZIP.
 *
 * @module services/investigation/loadFile
 */
import path from 'node:path';
import { ServiceError } from '../../utils/ServiceError.js';
import { assertSafePackage } from '../documentExtraction.js';
import { decodeText, pagesOfText, readCaseFile } from './caseDocuments.js';

const MB = 1024 * 1024;
export const ZIP_LIMITS = Object.freeze({
  entries: 20_000,
  partBytes: 100 * MB,
  totalBytes: 500 * MB
});

/** Column names of the common export tools, without spaces and in lower case. */
const COLUMNS = {
  id: [
    'docid',
    'documentid',
    'begdoc',
    'begbates',
    'begdocno',
    'begdocument',
    'productionbegbates',
    'controlnumber',
    'docno',
    'itemid',
    'guid',
    'id'
  ],
  text: [
    'textpath',
    'extractedtextpath',
    'textfilepath',
    'fulltextpath',
    'textlink',
    'textfile',
    'ocrpath',
    'extractedtext',
    'fulltext',
    'text'
  ],
  native: ['nativepath', 'nativefilepath', 'nativelink', 'nativefile', 'filepath', 'itempath'],
  title: ['title', 'filename', 'documentname', 'docname', 'emailsubject', 'subject', 'name']
};

/** What the load files of one request may unpack, and how much text may come out. */
const MAX_READ_BYTES = ZIP_LIMITS.totalBytes;
const MAX_TEXT_CHARS = 100 * MB;

/** Counts what rows read. Rows can name the same file again and again, so the ZIP limits are not enough. */
export function newLoadBudget({ bytes = MAX_READ_BYTES, chars = MAX_TEXT_CHARS } = {}) {
  const left = { bytes, chars };
  return {
    isSpent: () => left.bytes < 0 || left.chars < 0,
    take(kind, count) {
      left[kind] -= count;
      if (left[kind] < 0) {
        throw new ServiceError(
          'INVESTIGATION_FILE_TOO_LARGE',
          'The documents of the load file hold too much text for one upload'
        );
      }
    }
  };
}

const invalid = (message, cause) =>
  new ServiceError('INVESTIGATION_LOAD_FILE_INVALID', message, { cause });

/**
 * A path inside the ZIP in one spelling, or null when it leaves the ZIP. It is only compared with
 * the names of the entries and never reaches the file system.
 */
function inside(name) {
  const given = String(name).trim().replaceAll('\\', '/');
  if (/^[a-z]:/i.test(given) || given.includes('\0')) return null;
  const parts = [];
  for (const part of given.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/').toLowerCase() || null;
}

/** The rows of a delimited text. Quotes are doubled inside a quoted field. */
export function parseRows(text) {
  const header = text.slice(0, text.search(/\r?\n|$/));
  const quote = header.includes('þ') ? 'þ' : '"';
  const count = char => header.split(char).length;
  const delimiter = header.includes('\u0014')
    ? '\u0014'
    : [',', ';', '\t', '|'].reduce((best, char) => (count(char) > count(best) ? char : best));
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const endField = () => {
    row.push(field.trim());
    field = '';
  };
  const endRow = () => {
    endField();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== quote) field += char;
      else if (text[i + 1] === quote) {
        field += quote;
        i += 1;
      } else quoted = false;
    } else if (char === quote && !field.trim()) {
      quoted = true;
      field = '';
    } else if (char === delimiter) endField();
    else if (char === '\n') endRow();
    else if (char !== '\r') field += char;
  }
  endRow();
  return rows;
}

function columnsOf(header) {
  const names = header.map(name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  return Object.fromEntries(
    Object.entries(COLUMNS).map(([key, wanted]) => [
      key,
      wanted.map(name => names.indexOf(name)).find(index => index >= 0) ?? -1
    ])
  );
}

async function openZip(data) {
  try {
    await assertSafePackage(data, ZIP_LIMITS);
  } catch (error) {
    throw invalid('The ZIP file is damaged, encrypted, or too large when unpacked', error);
  }
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(data);
  const files = new Map();
  for (const entry of Object.values(zip.files)) {
    const given = entry.unsafeOriginalName ?? entry.name;
    const name = inside(given);
    if (!name && entry.dir && !given.includes('..')) continue;
    if (!name) throw invalid('The ZIP file holds a path that leads out of it');
    if (!entry.dir) files.set(name, entry);
  }
  return files;
}

/** The load file: the only `.dat`, else the only `.csv`, the one nearest to the root. */
function loadFileOf(files) {
  const depth = name => name.split('/').length;
  for (const extension of ['.dat', '.csv']) {
    const [found] = [...files.keys()]
      .filter(name => name.endsWith(extension))
      .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
    if (found) return found;
  }
  throw invalid('The ZIP file holds no load file (.dat or .csv)');
}

/**
 * Read a ZIP with a load file.
 *
 * @param {Buffer} data
 * @param {Object} context - As for `readCaseFile`.
 * @param {{ maxDocuments: number, budget?: Object }} limits - `budget`: shared by the files of a
 *   request, see {@link newLoadBudget}.
 * @returns {Promise<{ documents: Object[], skipped: Array<{ name: string, code: string }> }>}
 * @throws {ServiceError} `INVESTIGATION_LOAD_FILE_INVALID`, `INVESTIGATION_LIMIT_REACHED`,
 *   `INVESTIGATION_FILE_TOO_LARGE`
 */
export async function readLoadFile(data, context, { maxDocuments, budget = newLoadBudget() }) {
  const files = await openZip(data);
  const loadName = loadFileOf(files);
  const folder = loadName.includes('/') ? loadName.slice(0, loadName.lastIndexOf('/') + 1) : '';
  const [header, ...rows] = parseRows(decodeText(await files.get(loadName).async('nodebuffer')));
  const columns = columnsOf(header || []);
  if (columns.id < 0) throw invalid('The load file has no column with document ids');
  if (rows.length > maxDocuments) {
    throw new ServiceError(
      'INVESTIGATION_LIMIT_REACHED',
      `The load file names ${rows.length} documents; ${maxDocuments} more fit into this case`,
      { details: { max: maxDocuments } }
    );
  }
  const byBase = new Map();
  for (const name of files.keys()) byBase.set(path.posix.basename(name), name);
  const find = value => {
    const name = value && inside(value);
    if (!name) return null;
    return files.get(folder + name) || files.get(name) || null;
  };
  const unpack = async entry => {
    const bytes = await entry.async('nodebuffer');
    budget.take('bytes', bytes.length);
    return bytes;
  };
  const read = async (id, row) => {
    const value = key => (columns[key] < 0 ? '' : row[columns[key]] || '');
    const title = value('title') || id;
    const named = value('text');
    const textEntry = find(named) || find(byBase.get(`${id.toLowerCase()}.txt`));
    if (textEntry) {
      return { title, ...pagesOfText(decodeText(await unpack(textEntry))) };
    }
    const nativeEntry = find(value('native'));
    if (nativeEntry) {
      const bytes = await unpack(nativeEntry);
      return readCaseFile({ name: nativeEntry.name, data: bytes, title }, context);
    }
    // Some exports write the text itself into the row, with ® for a line break.
    if (named.length > 200 && /\s/.test(named)) {
      return { title, ...pagesOfText(named.replaceAll('®', '\n')) };
    }
    throw new ServiceError('INVESTIGATION_NO_TEXT', 'The row names no text inside the ZIP file');
  };
  const documents = [];
  const skipped = [];
  for (const row of rows) {
    const id = row[columns.id] || '';
    try {
      if (!id) throw invalid('A row has no document id');
      const document = await read(id, row);
      budget.take(
        'chars',
        document.pages.reduce((sum, { text }) => sum + text.length, 0)
      );
      documents.push({ truncated: false, ...document, fileName: id.slice(0, 300) });
    } catch (error) {
      if (budget.isSpent() || !(error instanceof ServiceError)) throw error;
      skipped.push({ name: id || '–', code: error.code });
    }
  }
  for (const document of documents) document.title = document.title.slice(0, 300);
  return { documents, skipped };
}
