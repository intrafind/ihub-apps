// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Uploaded files → tables with typed columns. Pure functions, run in the query
 * process (`queryProcess.js`).
 *
 * A number column is stored as a real number, so a division never drops its
 * decimals. Numbers are read in the English (1,234.56) and the German form
 * (1.234,56); a column whose form cannot be told stays text and says so,
 * because a wrong guess is wrong by a factor of 1,000. A percentage becomes a
 * fraction (12% is 0.12), as a workbook stores it.
 *
 * @module services/tables/readTables
 */

/** Rows looked at to find the header below title lines. */
const HEADER_SEARCH_ROWS = 20;
const DELIMITERS = [';', ',', '\t', '|'];

/** The text of a file: UTF-8, UTF-16 with a mark, or the Windows code page old exports use. */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The rows of delimited text (RFC 4180: quoted cells may hold delimiters and line breaks). */
export function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows;
}

/** The delimiter that splits the first lines into the most equally wide rows. */
export function delimiterOf(text) {
  const head = text.slice(0, 20_000);
  let best = { delimiter: ',', score: 0 };
  for (const delimiter of DELIMITERS) {
    const widths = parseDelimited(head, delimiter)
      .slice(0, 30)
      .map(row => row.length);
    const widest = Math.max(0, ...widths);
    const same = widths.filter(width => width === widest).length;
    const score = widest > 1 ? same * 100 + widest : 0;
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

const isEmpty = value => value === null || value === undefined || String(value).trim() === '';
/** A number without its currency, percent sign and spaces. */
const bare = value =>
  String(value)
    .replace(/[\s\u00a0\u202f']/g, '')
    .replace(/^([+-]?)(?:€|\$|£|EUR|USD|GBP|CHF)/i, '$1')
    .replace(/(?:€|\$|£|EUR|USD|GBP|CHF|%)$/i, '');

const PLAIN = /^[+-]?\d+$/;
const ENGLISH = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
const GERMAN = /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/;
/** Reads as a thousand in one form and as a fraction in the other. */
const EITHER = /^[+-]?\d{1,3}[.,]\d{3}$/;
/** An article number, a postcode or a phone number is no number to calculate with. */
const CODE = /^(?:\+|0\d)/;
/** A number this long is an identifier; as a number it would lose its last digits. */
const isTooLong = value => !Number.isSafeInteger(Number(value));
const PERCENT = /%\s*$/;
const GERMAN_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;

/** What the filled cells of a text column are. */
function kindOf(values) {
  if (values.length === 0) return { kind: 'text' };
  if (values.every(value => GERMAN_DATE.test(value.trim()))) return { kind: 'date' };
  const numbers = values.map(bare);
  if (numbers.some(value => PLAIN.test(value) && (CODE.test(value) || isTooLong(value)))) {
    return { kind: 'text' };
  }
  if (numbers.every(value => PLAIN.test(value))) return { kind: 'number', form: null };
  const english = numbers.every(value => ENGLISH.test(value));
  const german = numbers.every(value => GERMAN.test(value));
  if (!english && !german) return { kind: 'text' };
  if (english !== german) return { kind: 'number', form: english ? 'en' : 'de' };
  return { kind: numbers.some(value => EITHER.test(value)) ? 'unclear' : 'text' };
}

function numberOf(value, form) {
  const text = bare(value);
  const number =
    form === 'de'
      ? Number(text.replaceAll('.', '').replace(',', '.'))
      : Number(text.replaceAll(',', ''));
  return PERCENT.test(value) ? number / 100 : number;
}

const isoDate = value => {
  const [, day, month, year] = GERMAN_DATE.exec(value.trim());
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
};

/**
 * Whether a row holds values, not names: it has numbers, and they are neither years
 * nor counted on (1, 2, 3), as the names of month or year columns are.
 */
function isDataRow(row) {
  const numbers = row
    .filter(value => !isEmpty(value))
    .map(bare)
    .filter(value => ENGLISH.test(value) || GERMAN.test(value));
  if (numbers.length === 0 || numbers.every(value => /^(?:19|20)\d{2}$/.test(value))) return false;
  return (
    numbers.length === 1 ||
    numbers.some((value, i) => i > 0 && Number(value) !== Number(numbers[i - 1]) + 1)
  );
}

/**
 * The row that names the columns: the first one that fills more than half the width. When
 * that row holds values, the names are in the row above, which leaves columns unnamed.
 */
function headerIndex(rows) {
  const filled = rows.slice(0, HEADER_SEARCH_ROWS).map(row => row.filter(v => !isEmpty(v)).length);
  const widest = Math.max(0, ...filled);
  const at = Math.max(
    0,
    filled.findIndex(count => count > widest / 2)
  );
  return at > 0 && isDataRow(rows[at]) ? at - 1 : at;
}

/** Names no two of which are equal to SQLite, which ignores the case. */
function uniqueNames(names) {
  const taken = new Set();
  return names.map(name => {
    let unique = name;
    for (let n = 2; taken.has(unique.toLowerCase()); n += 1) unique = `${name}_${n}`;
    taken.add(unique.toLowerCase());
    return unique;
  });
}

/**
 * A table from rows of cells. Text cells become numbers and dates where the
 * whole column is one; cells a workbook stores as numbers stay as they are.
 *
 * @param {string} name
 * @param {Array<Array<unknown>>} rows
 * @returns {{name: string, columns: Array<{name: string, type: 'number'|'text'|'date', note?: string}>, rows: Array<Array<number|string|null>>}|null}
 */
export function tableOf(name, rows) {
  const filled = rows.filter(row => row.some(value => !isEmpty(value)));
  if (filled.length < 2) return null;
  const at = headerIndex(filled);
  const body = filled.slice(at + 1);
  const width = filled.slice(at).reduce((most, row) => Math.max(most, row.length), 0);
  const names = uniqueNames(
    Array.from({ length: width }, (_, i) =>
      isEmpty(filled[at][i])
        ? `column_${i + 1}`
        : String(filled[at][i]).trim().replace(/\s+/g, ' ').slice(0, 100)
    )
  );
  const kinds = names.map((_, i) => {
    const values = body.map(row => row[i]).filter(value => !isEmpty(value));
    const texts = values.filter(value => typeof value !== 'number');
    if (texts.length === 0 && values.length > 0) return { kind: 'number', form: null };
    return texts.length === values.length ? kindOf(texts.map(String)) : { kind: 'text' };
  });
  // A column that can be read both ways follows the other columns of the table.
  const forms = new Set(kinds.map(({ form }) => form).filter(Boolean));
  const columns = names.map((column, i) => {
    let { kind } = kinds[i];
    if (kind === 'unclear') {
      if (forms.size === 1) {
        kind = 'number';
        kinds[i].form = [...forms][0];
      } else {
        return {
          name: column,
          type: 'text',
          note: 'kept as text: 1.234 can be a thousand or a fraction here. Convert it in the query once you know which.'
        };
      }
    }
    const percent = kind === 'number' && body.some(row => PERCENT.test(String(row[i] ?? '')));
    return {
      name: column,
      type: kind,
      ...(percent ? { note: 'percentages as fractions: 0.12 is 12 %' } : {})
    };
  });
  return {
    name,
    columns,
    rows: body.map(row =>
      columns.map(({ type }, i) => {
        const value = row[i];
        if (isEmpty(value)) return null;
        if (type === 'number') {
          return typeof value === 'number' ? value : numberOf(value, kinds[i].form);
        }
        if (type === 'date') return isoDate(String(value));
        return String(value).trim();
      })
    )
  };
}

/** A table name that needs no quotes in SQL. */
function sqlName(name) {
  const plain = String(name)
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return !plain || /^\d/.test(plain) || /^sqlite/.test(plain) ? `t_${plain}` : plain;
}

/** A cell of a workbook: numbers stay numbers, dates become ISO text. */
function cellValue(value) {
  if (value instanceof Date) {
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
  }
  return typeof value === 'boolean' ? String(value) : value;
}

/**
 * The tables of the files: one per text file, one per sheet of a workbook.
 *
 * @param {Array<{name: string, bytes: Uint8Array}>} files
 * @param {() => Promise<Object>} loadXlsx - SheetJS, loaded for a workbook only
 * @returns {Promise<Array<Object>>} as {@link tableOf}, with `file` and, for a workbook, `sheet`
 */
export async function readTables(files, loadXlsx) {
  const tables = [];
  for (const file of files) {
    const stem = sqlName(file.name.replace(/\.[^.]+$/, ''));
    if (/\.(csv|tsv)$/i.test(file.name)) {
      const text = decodeText(file.bytes).replace(/^\ufeff/, '');
      // Excel writes the delimiter in a first line of its own.
      const named = /^sep=(.)\r?\n/i.exec(text);
      const body = named ? text.slice(named[0].length) : text;
      const table = tableOf(stem, parseDelimited(body, named?.[1] ?? delimiterOf(body)));
      if (table) tables.push({ ...table, file: file.name });
      continue;
    }
    const XLSX = await loadXlsx();
    const workbook = XLSX.read(file.bytes, { type: 'buffer', cellDates: true, UTC: true });
    for (const sheet of workbook.SheetNames) {
      const rows = XLSX.utils
        .sheet_to_json(workbook.Sheets[sheet], { header: 1, raw: true, defval: null, UTC: true })
        .map(row => row.map(cellValue));
      const name = workbook.SheetNames.length > 1 ? `${stem}_${sqlName(sheet)}` : stem;
      const table = tableOf(name, rows);
      if (table) tables.push({ ...table, file: file.name, sheet });
    }
  }
  const names = uniqueNames(tables.map(table => table.name));
  return tables.map((table, i) => ({ ...table, name: names[i] }));
}
