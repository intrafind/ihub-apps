// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables a person exports from another system, read without asking how they
 * were exported: German or English, `;`, `,` or tab, UTF-8 or Windows-1252.
 *
 * What cannot be read for sure is an error with a sentence for the person, in
 * both languages. A sentence names a line or a column, never what stands there.
 *
 * @module shared/moneyFinder/table
 */

/** A file a person has to correct. `messages` holds the sentence in English and German. */
export class TableError extends Error {
  constructor(code, en, de) {
    super(en);
    this.name = 'TableError';
    this.code = code;
    this.messages = { en, de };
  }
}

/** The text of a file: UTF-8 (with or without its mark), UTF-16 with a mark, else Windows-1252. */
export function decodeTable(content) {
  if (typeof content === 'string') return content.replace(/^\uFEFF/, '');
  const bytes = new Uint8Array(content);
  const utf16 = { '255,254': 'utf-16le', '254,255': 'utf-16be' }[`${bytes[0]},${bytes[1]}`];
  if (utf16) return new TextDecoder(utf16).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * The rows of a delimited text, each with the line it starts on. A quote that is
 * never closed, or that ends in the middle of a cell some lines later, has
 * swallowed rows: `broken` is the line it starts on.
 */
function rowsOf(text, delimiter) {
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  let opened = 0;
  let broken = null;
  const endRow = () => {
    cells.push(cell.trim());
    if (cells.some(Boolean)) rows.push({ line: start, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '\n') line += 1;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        quoted = false;
        const rest = /^[^\S\n\t]*(.|\n|$)/.exec(text.slice(i + 1, i + 50))?.[1] ?? '';
        if (line > opened && rest && rest !== '\n' && rest !== delimiter) broken ??= opened;
      }
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      opened = line;
      cell = '';
    } else if (char === delimiter) {
      cells.push(cell.trim());
      cell = '';
    } else if (char === '\n') {
      endRow();
      start = line;
    } else if (char !== '\r') cell += char;
  }
  endRow();
  if (quoted && text.slice(0, text.trimEnd().length).split('\n').length > opened) broken ??= opened;
  return { rows, broken };
}

/** A column title without case, umlauts and punctuation. */
export const titleKey = title =>
  String(title ?? '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '');

/** Banks and ledgers write lines above the table. */
const MAX_LINES_ABOVE = 30;

/**
 * Find the table in a text: the delimiter and the header line that name most
 * of the wanted columns.
 *
 * @param {string} text
 * @param {Object<string, string[]>} columns - The keys of the titles each column can have.
 * @throws {TableError} when a quotation mark has swallowed rows
 * @returns {{ at: Object<string, number[]>, rows: Array<{line: number, cells: string[]}> }}
 *   `at` holds the positions of each column, the best title first.
 */
export function findTable(text, columns) {
  let best = { at: {}, rows: [], found: 0, broken: null };
  for (const delimiter of [';', '\t', ',', '|']) {
    const { rows, broken } = rowsOf(text, delimiter);
    for (const [index, row] of rows.slice(0, MAX_LINES_ABOVE).entries()) {
      const keys = row.cells.map(titleKey);
      const at = {};
      for (const [name, titles] of Object.entries(columns)) {
        const places = titles.flatMap(title =>
          keys.flatMap((key, place) => (key === title ? [place] : []))
        );
        if (places.length) at[name] = places;
      }
      const found = Object.keys(at).length;
      if (found > best.found) best = { at, rows: rows.slice(index + 1), found, broken };
    }
  }
  if (best.broken)
    throw new TableError(
      'quote_not_closed',
      `Line ${best.broken} of the file has a quotation mark (") that is not closed, so the lines after it cannot be read. Remove or close it.`,
      `Zeile ${best.broken} der Datei enthält ein Anführungszeichen ("), das nicht geschlossen wird. Die Zeilen danach sind deshalb nicht lesbar. Entfernen oder schließen Sie es.`
    );
  return best;
}

/** An amount as written: digits and separators, with its sign and no currency. */
function bare(written) {
  let text = String(written)
    .replace(/[\s\u00a0\u202f'’]/g, '')
    .replace(/^(?:EUR|€)|(?:EUR|€)$/gi, '')
    .replace(/[−–]/g, '-');
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  // Ledgers write the minus behind the number.
  if (/^-|-$/.test(text)) {
    negative = true;
    text = text.replace(/^-|-$/, '');
  }
  return { text: text.replace(/^\+/, ''), negative };
}

const COMMA = /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
const POINT = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/**
 * A reader for the numbers of one column. `1.234` is one thing in German and
 * another in English: the column as a whole says which.
 *
 * @param {string[]} values - Every filled cell of the column.
 * @returns {((written: string) => string | null) | null} Gives a plain decimal such as
 *   `-1234.50`, or null for a cell that is no number. Null when the column can be read both ways.
 */
export function numberReader(values) {
  let onlyComma = 0;
  let onlyPoint = 0;
  let either = 0;
  for (const value of values) {
    const { text } = bare(value);
    const comma = COMMA.test(text);
    const point = POINT.test(text);
    if (comma && !point) onlyComma += 1;
    else if (point && !comma) onlyPoint += 1;
    else if (comma && /[.,]/.test(text)) either += 1;
  }
  if ((onlyComma && onlyPoint) || (either && !onlyComma && !onlyPoint)) return null;
  const comma = onlyComma > 0;
  return written => {
    const { text, negative } = bare(written);
    if (!(comma ? COMMA : POINT).test(text)) return null;
    const plain = comma ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
    return negative && /[1-9]/.test(plain) ? `-${plain}` : plain;
  };
}

const two = value => String(value).padStart(2, '0');

function realDate(year, month, day) {
  const full = String(year).length === 2 ? 2000 + Number(year) : Number(year);
  const date = new Date(Date.UTC(full, Number(month) - 1, Number(day)));
  const same = date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day);
  return same && full >= 1990 && full < 2100 ? `${full}-${two(month)}-${two(day)}` : null;
}

const SLASHED = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/;

/**
 * A reader for the dates of one column, as `YYYY-MM-DD`. `03/04/2025` is March
 * or April: a day above 12 somewhere in the column says which.
 *
 * @param {string[]} values
 * @returns {((written: string) => string | null) | null} Null when the column can be read both ways.
 */
export function dateReader(values) {
  let dayFirst = 0;
  let monthFirst = 0;
  let either = 0;
  for (const value of values) {
    const match = SLASHED.exec(String(value).trim());
    if (!match) continue;
    if (Number(match[1]) > 12) dayFirst += 1;
    else if (Number(match[2]) > 12) monthFirst += 1;
    else if (match[1] !== match[2]) either += 1;
  }
  if ((dayFirst && monthFirst) || (either && !dayFirst && !monthFirst)) return null;
  return written => {
    const text = String(written).trim();
    let match = /^(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(text);
    if (match) return realDate(match[1], match[2], match[3]);
    match = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})\b/.exec(text);
    if (match) return realDate(match[3], match[2], match[1]);
    match = SLASHED.exec(text);
    if (!match) return null;
    return monthFirst
      ? realDate(match[3], match[1], match[2])
      : realDate(match[3], match[2], match[1]);
  };
}
