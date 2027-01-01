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

function select(database, sql, maxRows) {
  const statement = database.prepare(sql);
  statement.setReturnArrays(true);
  const columns = statement.columns().map(column => column.name);
  const rows = [];
  let more = false;
  for (const row of statement.iterate()) {
    if (rows.length === maxRows) {
      more = true;
      break;
    }
    rows.push(row.map(shown));
  }
  return { columns, rows, more };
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

/** What the model has to know about the tables to write a query. */
function described(tables) {
  const list = tables.map(({ name, file, sheet, columns, rows }) => ({
    table: name,
    file,
    ...(sheet ? { sheet } : {}),
    rows: rows.length,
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
  return list;
}

process.once('message', async ({ files, sql, maxRows, xlsxUrl }) => {
  let answer;
  let tables = [];
  try {
    tables = await readTables(files, async () => {
      const module = await import(xlsxUrl);
      return module.default || module;
    });
    if (!sql) answer = { tables: described(tables) };
    else {
      const database = new DatabaseSync(':memory:');
      database.exec(`PRAGMA hard_heap_limit = ${MEMORY_BYTES}`);
      load(database, tables);
      database.setAuthorizer((action, _first, second) =>
        ALLOWED.has(action) &&
        !(
          action === constants.SQLITE_FUNCTION &&
          REFUSED_FUNCTIONS.has(String(second).toLowerCase())
        )
          ? constants.SQLITE_OK
          : constants.SQLITE_DENY
      );
      answer = select(database, sql, maxRows);
    }
  } catch (error) {
    answer = { error: error.message, tables: described(tables) };
  }
  process.send(answer, () => process.exit(0));
});
