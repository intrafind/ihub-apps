// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads the export of a review platform: a ZIP with a load file (`.dat` in the Concordance form, or
 * `.csv`), one row per document, and the texts or files the rows name. The columns and the layout
 * follow the legal export of Nuix: DOCID, ITEMPATH (the original), TEXTPATH, PDFPATH. Load files for
 * images (`.opt`, `.lfp`, `.dii`) are not read.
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
    'beginbates',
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
  pdf: ['pdfpath'],
  native: ['nativepath', 'nativefilepath', 'nativelink', 'nativefile', 'filepath', 'itempath'],
  title: ['title', 'filename', 'documentname', 'docname', 'emailsubject', 'subject', 'name']
};

/** What the load files of one request may unpack, and how much text may come out. */
const MAX_READ_BYTES = ZIP_LIMITS.totalBytes;
const MAX_TEXT_CHARS = 100 * MB;
/** What reading one entry costs at least: rows can also name empty files again and again. */
const ENTRY_BYTES = 100;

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

/** One line with a folder and a file name: a path the ZIP does not hold, not a text. */
const LONG_PATH = /^[^®\n]*[\\/][^\\/®\n]*\.\w{2,5}$/;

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

const headerOf = text => text.slice(0, text.search(/[\r\n]|$/));

/**
 * The rows of a delimited text. Quotes are doubled inside a quoted field. A þ can also stand there
 * alone, as a letter: it only ends the field in front of a delimiter or a line break.
 */
export function parseRows(raw) {
  const text = raw.replace(/\r\n?/g, '\n');
  const header = headerOf(text);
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
      } else if (quote === 'þ' && text[i + 1] && !`${delimiter}\n`.includes(text[i + 1])) {
        field += char;
      } else quoted = false;
    } else if (char === quote && !field.trim()) {
      quoted = true;
      field = '';
    } else if (char === delimiter) endField();
    else if (char === '\n') endRow();
    else field += char;
  }
  endRow();
  return rows;
}

/** For each kind of value the columns that can hold it, the best one first. */
function columnsOf(header) {
  const names = header.map(name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  return Object.fromEntries(
    Object.entries(COLUMNS).map(([key, wanted]) => [
      key,
      wanted.map(name => names.indexOf(name)).filter(index => index >= 0)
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

/**
 * The load files: the `.dat`, else the `.csv`, nearest to the root that has a column with document
 * ids. An original can have the same extension. A large export comes in parts, which stand at the
 * same depth and have the same header.
 */
async function loadFilesOf(files) {
  const depth = name => name.split('/').length;
  const names = [...files.keys()].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const candidates = ['.dat', '.csv'].map(end => names.filter(name => name.endsWith(end)));
  for (const group of candidates) {
    const parts = [];
    for (const name of group) {
      if (parts.length && depth(name) > depth(parts[0].name)) break;
      let text;
      try {
        text = decodeText(await files.get(name).async('nodebuffer'));
      } catch (error) {
        if (error instanceof ServiceError) continue;
        throw error;
      }
      const header = headerOf(text);
      // An empty first line has no row at all.
      const [columns = []] = parseRows(header);
      if (parts.length ? header !== parts[0].header : !columnsOf(columns).id.length) continue;
      parts.push({ name, header, rows: parseRows(text).slice(1) });
    }
    if (parts.length) return parts;
  }
  throw invalid(
    candidates.some(group => group.length)
      ? 'The load file has no column with document ids'
      : 'The ZIP file holds no load file (.dat or .csv)'
  );
}

/** The folder of a file and all folders around it, each with a slash at the end. */
function foldersOf(name) {
  const parts = name.split('/').slice(0, -1);
  return [...parts.keys(), parts.length].reverse().map(count =>
    parts
      .slice(0, count)
      .map(part => `${part}/`)
      .join('')
  );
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
  const loadFiles = await loadFilesOf(files);
  const columns = columnsOf(parseRows(loadFiles[0].header)[0]);
  const idOf = row => row[columns.id[0]] || '';
  // The parts of a load file can repeat a document.
  const known = new Set();
  const rows = loadFiles.flatMap(({ name, rows: own }) => {
    const folders = foldersOf(name);
    const added = own.filter(row => !known.has(idOf(row)));
    for (const row of added) if (idOf(row)) known.add(idOf(row));
    return added.map(row => ({ id: idOf(row), row, folders }));
  });
  if (rows.length > maxDocuments) {
    throw new ServiceError(
      'INVESTIGATION_LIMIT_REACHED',
      `The load file names ${rows.length} documents; ${maxDocuments} more fit into this case`,
      { details: { max: maxDocuments } }
    );
  }
  const byBase = new Map();
  for (const name of files.keys()) byBase.set(path.posix.basename(name), name);
  // Paths start at the folder of the load file or at one around it. The first folder can be a volume
  // that the ZIP leaves out.
  const find = (value, folders) => {
    const name = value && inside(value);
    if (!name) return null;
    const shorter = name.slice(name.indexOf('/') + 1);
    return (
      [name, ...(shorter.includes('/') ? [shorter] : [])]
        .flatMap(given => folders.map(folder => files.get(folder + given)))
        .find(Boolean) || null
    );
  };
  const byName = name => files.get(byBase.get(name.toLowerCase()));
  // Nuix can write one text per page: DOC-000000001_0001.txt, DOC-000000001_0002.txt, …
  const pageTextsOf = id => {
    const entries = [];
    for (;;) {
      const entry = byName(`${id}_${String(entries.length + 1).padStart(4, '0')}.txt`);
      if (!entry) return entries;
      entries.push(entry);
    }
  };
  const unpack = async entry => {
    const bytes = await entry.async('nodebuffer');
    budget.take('bytes', bytes.length + ENTRY_BYTES);
    return bytes;
  };
  // A source is cited by its page. Where the text has no page breaks, the PDF of the same document
  // gives the pages, unless much of its text is missing there, as in a scan. No text recognition: the
  // text is there already.
  const lettersOf = ({ pages }) =>
    pages.reduce((sum, { text }) => sum + text.replace(/\s/g, '').length, 0);
  const pagedPdfOf = async (document, entry) => {
    const file = { name: entry.name, data: await unpack(entry), title: document.title };
    try {
      const paged = await readCaseFile(file, { ...context, recognize: async () => null });
      return paged.pagesKnown && lettersOf(paged) >= 0.8 * lettersOf(document) ? paged : null;
    } catch (error) {
      if (error instanceof ServiceError) return null;
      throw error;
    }
  };
  const textIn = async entries => {
    const texts = [];
    for (const entry of entries) texts.push(decodeText(await unpack(entry)));
    return texts.length > 1 ? texts.map(part => part.replace(/\f/g, '')).join('\f') : texts[0];
  };
  const read = async ({ id, row, folders }) => {
    const values = key => columns[key].map(index => row[index]).filter(Boolean);
    const entries = key =>
      values(key)
        .map(value => find(value, folders))
        .filter(Boolean);
    const title = values('title')[0] || id;
    const firstPage = byName(`${id}_0001.txt`);
    const textEntry = entries('text')[0] || byName(`${id}.txt`) || firstPage;
    let textFailure;
    if (textEntry) {
      let text = '';
      try {
        text = await textIn(textEntry === firstPage ? pageTextsOf(id) : [textEntry]);
      } catch (error) {
        if (budget.isSpent() || !(error instanceof ServiceError)) throw error;
        textFailure = error;
      }
      // The text of a scan is an empty file, and a file can hold bytes that are no text; the PDF or
      // the original can still be read.
      if (text.trim()) {
        const document = { title, ...pagesOfText(text) };
        const [pdf] = document.pagesKnown ? [] : entries('pdf');
        return (pdf && (await pagedPdfOf(document, pdf))) || document;
      }
    }
    // The PDF first: it has pages, and the original can be of a type that nothing here reads.
    let failure;
    for (const original of [...entries('pdf'), ...entries('native')]) {
      const file = { name: original.name, data: await unpack(original), title };
      try {
        return await readCaseFile(file, context);
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error;
        failure ??= error;
      }
    }
    // Some exports write the text itself into the row, with ® for a line break.
    const written = values('text').find(
      value => value.length > 200 && /\s/.test(value) && !LONG_PATH.test(value)
    );
    if (written) return { title, ...pagesOfText(written.replaceAll('®', '\n')) };
    if (failure || textFailure) throw failure || textFailure;
    throw new ServiceError('INVESTIGATION_NO_TEXT', 'The row names no text inside the ZIP file');
  };
  const documents = [];
  const skipped = [];
  for (const entry of rows) {
    const { id } = entry;
    try {
      if (!id) throw invalid('A row has no document id');
      const document = await read(entry);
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
