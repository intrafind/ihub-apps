// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The process that answers one table query (`queryTables.js` starts and ends
 * it). It loads the tables into an SQLite database in memory and runs one
 * SELECT the model wrote.
 *
 * What keeps that safe: the database only reads (an authorizer refuses
 * everything but SELECT, so no ATTACH, no PRAGMA and no write), its memory has
 * a limit, and the process has no environment, no network, no write access and
 * a time limit after which it is killed. A query that never ends cannot be
 * interrupted from JavaScript, which is why this is a process and no thread.
 */
import { DatabaseSync, constants } from 'node:sqlite';
import { readTables } from './readTables.js';

const MEMORY_BYTES = 256 * 1024 * 1024;
const ALLOWED = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE
]);
/** Functions that make one huge value, or reach outside the database. */
const REFUSED_FUNCTIONS = new Set(['load_extension', 'zeroblob', 'randomblob', 'readfile']);

const quoted = name => `"${name.replaceAll('"', '""')}"`;
const shown = value => (typeof value === 'bigint' ? Number(value) : value);

function load(database, tables) {
  database.exec('BEGIN');
  for (const { name, columns, rows } of tables) {
    const fields = columns.map(
      column => `${quoted(column.name)} ${column.type === 'number' ? 'REAL' : 'TEXT'}`
    );
    database.exec(`CREATE TABLE ${quoted(name)} (${fields.join(', ')})`);
    const insert = database.prepare(
      `INSERT INTO ${quoted(name)} VALUES (${columns.map(() => '?').join(', ')})`
    );
    for (const row of rows) insert.run(...row);
  }
  database.exec('COMMIT');
}

/**
 * A model often names the file instead of the table: `FROM "orders.csv"`. A file
 * that holds one table is found by its name too. The views are temporary, so the
 * list of tables in `sqlite_master` stays as described.
 */
function nameByFile(database, tables) {
  const taken = new Set(tables.map(table => table.name.toLowerCase()));
  for (const { name, file } of tables) {
    const key = file.toLowerCase();
    // SQLite keeps names that start with `sqlite_` for itself.
    if (
      key.startsWith('sqlite_') ||
      taken.has(key) ||
      tables.filter(t => t.file.toLowerCase() === key).length > 1
    )
      continue;
    database.exec(`CREATE TEMP VIEW ${quoted(file)} AS SELECT * FROM main.${quoted(name)}`);
  }
}

/** `read_csv('orders.csv')`, as other databases read a file, means the table of that file. */
const FILE_READ_RE =
  /--[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|'(?:[^']|'')*'|\bread_(?:csv|csv_auto|xlsx)\s*\(\s*'((?:[^']|'')+)'[^()]*\)/gi;
const withoutFileReads = sql =>
  // Quoted text and comments match first, and stay as they are.
  sql.replace(FILE_READ_RE, (match, file) =>
    file ? quoted(file.replaceAll("''", "'").split(/[\\/]/).at(-1)) : match
  );

/** The rows that fit the limits. They are counted here, so nothing huge reaches the server. */
function select(database, sql, { maxRows, maxChars }) {
  const statement = database.prepare(sql);
  statement.setReturnArrays(true);
  const columns = statement.columns().map(column => column.name);
  const rows = [];
  let chars = 0;
  for (const values of statement.iterate()) {
    const row = values.map(shown);
    chars += JSON.stringify(row).length;
    if (chars > maxChars && rows.length === 0) {
      return {
        error: `One row is longer than ${maxChars} characters. Select fewer columns, or a part of a long text with substr().`
      };
    }
    if (rows.length === maxRows || chars > maxChars) return { columns, rows, more: true };
    rows.push(row);
  }
  return { columns, rows, more: false };
}

/** Sample cells are cut, and the description stays below what the chat cuts off itself. */
const MAX_SAMPLE_CHARS = 100;
const MAX_DESCRIPTION_BYTES = 40_000;
const sample = row =>
  row?.map(value =>
    typeof value === 'string' && value.length > MAX_SAMPLE_CHARS
      ? `${value.slice(0, MAX_SAMPLE_CHARS)}…`
      : value
  );
const sizeOf = value => Buffer.byteLength(JSON.stringify(value));

/** How many rows repeat an earlier row in every column, as after a double export. */
function repeatedRows(rows) {
  return rows.length - new Set(rows.map(row => JSON.stringify(row))).size;
}

/** `SELECT DISTINCT …` with no sum, count or the like among its columns. */
const DISTINCT_ROWS_RE =
  /\bselect\s+distinct\b(?:(?!\bfrom\b|\b(?:sum|count|avg|total|min|max|group_concat)\s*\()[\s\S])*\bfrom\b/i;

/** Whether a query names this table: `orders_2` does not name `orders`. */
const names = (sql, name) =>
  new RegExp(
    String.raw`(?<![\p{L}\p{N}_])${name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}(?![\p{L}\p{N}_])`,
    'iu'
  ).test(sql);

/**
 * A model that was asked to count double lines once can forget it, and then says it
 * did. So a result that may contain them says that they are there.
 */
function repeatNotes(tables, sql) {
  // Only a list of rows: what is added up or counted beside a DISTINCT still has every row in it.
  if (DISTINCT_ROWS_RE.test(sql)) return [];
  return tables
    .filter(({ name, file }) => names(sql, name) || names(sql, file))
    .map(({ name, rows }) => ({ name, count: repeatedRows(rows) }))
    .filter(({ count }) => count > 0)
    .map(
      ({ name, count }) =>
        `${quoted(name)} has ${count} row(s) that repeat another row in every column, and this result counts them each time. If each must count once, query again FROM (SELECT DISTINCT * FROM ${quoted(name)}).`
    );
}

/** What the model has to know about the tables to write a query. */
function described(tables) {
  const list = tables.map(({ name, file, sheet, columns, rows }) => ({
    table: name,
    file,
    ...(sheet ? { sheet } : {}),
    rows: rows.length,
    ...(repeatedRows(rows) ? { repeatedRows: repeatedRows(rows) } : {}),
    columns,
    firstRows: rows.slice(0, 3).map(sample),
    // A total at the end would be counted twice.
    lastRow: sample(rows.at(-1))
  }));
  let size = sizeOf(list);
  // The later tables lose their sample rows first, then columns beyond the first ones.
  for (let i = list.length - 1; i >= 0 && size > MAX_DESCRIPTION_BYTES; i -= 1) {
    const { firstRows: _first, lastRow: _last, ...rest } = list[i];
    size -= sizeOf(list[i]) - sizeOf(rest);
    list[i] = rest;
  }
  for (let i = list.length - 1; i >= 0 && size > MAX_DESCRIPTION_BYTES; i -= 1) {
    const before = sizeOf(list[i]);
    const names = list[i].columns;
    list[i] = { ...list[i], columns: names.slice(0, 20), columnsNotShown: names.length - 20 };
    if (names.length <= 20) delete list[i].columnsNotShown;
    size -= before - sizeOf(list[i]);
  }
  // Then whole column lists, and at last the tables that fit not even by name.
  for (let i = list.length - 1; i >= 0 && size > MAX_DESCRIPTION_BYTES; i -= 1) {
    const before = sizeOf(list[i]);
    list[i] = {
      table: list[i].table,
      rows: list[i].rows,
      columnsNotShown: tables[i].columns.length
    };
    size -= before - sizeOf(list[i]);
  }
  let notShown = 0;
  while (size > MAX_DESCRIPTION_BYTES && list.length > 1) {
    size -= sizeOf(list.pop()) + 1;
    notShown += 1;
  }
  const shortened = notShown > 0 || list.some(table => table.columnsNotShown);
  return {
    tables: list,
    ...(notShown > 0 ? { tablesNotShown: notShown } : {}),
    ...(shortened
      ? {
          more: "Not everything fits. SELECT name FROM sqlite_master lists every table, SELECT sql FROM sqlite_master WHERE name = '<table>' all columns of one."
        }
      : {})
  };
}

process.once('message', async ({ files, sql, maxRows, maxChars, xlsxUrl }) => {
  let answer;
  let tables = [];
  try {
    tables = await readTables(files, async () => {
      const module = await import(xlsxUrl);
      return module.default || module;
    });
    if (!sql) answer = described(tables);
    else {
      const database = new DatabaseSync(':memory:');
      database.exec(`PRAGMA hard_heap_limit = ${MEMORY_BYTES}`);
      load(database, tables);
      nameByFile(database, tables);
      database.setAuthorizer((action, _first, second) =>
        ALLOWED.has(action) &&
        !(
          action === constants.SQLITE_FUNCTION &&
          REFUSED_FUNCTIONS.has(String(second).toLowerCase())
        )
          ? constants.SQLITE_OK
          : constants.SQLITE_DENY
      );
      answer = select(database, withoutFileReads(sql), { maxRows, maxChars });
      const notes = answer.error ? [] : repeatNotes(tables, sql);
      if (notes.length) answer.notes = notes;
    }
  } catch (error) {
    answer = { error: error.message, ...described(tables) };
  }
  process.send(answer, () => process.exit(0));
});
