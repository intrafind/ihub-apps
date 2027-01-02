// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `chat_files_query`: SQL over the tables uploaded to a chat — how cells become
 * numbers and dates, what a query may do, and when the tool is offered.
 *
 * Run: node --test server/tests/chat-files-query.test.js
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';

import configCache from '../configCache.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import {
  chatContextInventory,
  chatContextToolsFor,
  runChatContextTool
} from '../services/chat/chatContextTools.js';
import { queryTables } from '../services/tables/queryTables.js';
import { excerptTables, hasTableFiles, isQueryable } from '../services/tables/tableFiles.js';
import { renderUserMessage } from '../../shared/promptContext.js';
import {
  decodeText,
  delimiterOf,
  parseDelimited,
  readTables,
  tableOf
} from '../services/tables/readTables.js';

const typesOf = table => Object.fromEntries(table.columns.map(c => [c.name, c.type]));
const csv = (name, text) => ({ name, bytes: Buffer.from(text) });

describe('reading tables', () => {
  it('reads quoted cells, line breaks in them and any usual separator', () => {
    assert.deepEqual(parseDelimited('a;b\r\n"x; ""y""\nz";2\r\n', ';'), [
      ['a', 'b'],
      ['x; "y"\nz', '2']
    ]);
    assert.equal(delimiterOf('a;b;c\n1,5;2,5;3\n'), ';');
    assert.equal(delimiterOf('a\tb\n1\t2\n'), '\t');
  });

  it('reads the Windows code page of old exports', () => {
    assert.equal(decodeText(Buffer.from([0x4d, 0xfc, 0x6e])), 'Mün');
  });

  it('tells German from English numbers by the column', () => {
    const german = tableOf('t', [['a'], ['1.234,50 €'], ['-7']]);
    assert.deepEqual(german.rows, [[1234.5], [-7]]);
    const english = tableOf('t', [['a'], ['$1,234.50'], ['12%']]);
    assert.deepEqual(english.rows, [[1234.5], [0.12]]);
    assert.match(english.columns[0].note, /0\.12 is 12 %/);
  });

  it('keeps a column text that can be read both ways, unless another column decides it', () => {
    const open = tableOf('t', [['a'], ['1.234'], ['5.678']]);
    assert.equal(open.columns[0].type, 'text');
    assert.match(open.columns[0].note, /kept as text/);
    const decided = tableOf('t', [
      ['a', 'b'],
      ['1.234', '1,5'],
      ['5.678', '2,5']
    ]);
    assert.deepEqual(decided.rows, [
      [1234, 1.5],
      [5678, 2.5]
    ]);
  });

  it('keeps codes as text, makes dates sortable and leaves empty cells empty', () => {
    const table = tableOf('t', [
      ['Zip', 'Day', 'Mixed'],
      ['01067', '1.3.2026', 'n/a'],
      ['80331', '', '5']
    ]);
    assert.deepEqual(typesOf(table), { Zip: 'text', Day: 'date', Mixed: 'text' });
    assert.deepEqual(table.rows, [
      ['01067', '2026-03-01', 'n/a'],
      ['80331', null, '5']
    ]);
  });

  it('finds the header below title lines and gives every column a name of its own', () => {
    const table = tableOf('t', [['Report 2026'], [], ['A', 'a', ''], ['1', '2', '3']]);
    assert.deepEqual(
      table.columns.map(c => c.name),
      ['A', 'a_2', 'column_3']
    );
  });

  it('loses no row below names that leave columns open', () => {
    const open = tableOf('t', parseDelimited('id;;\n1;first;10\n2;next;20\n', ';'));
    assert.deepEqual(
      open.columns.map(c => c.name),
      ['id', 'column_2', 'column_3']
    );
    assert.equal(open.rows.length, 2);
    for (const names of [
      ['Region', '2025', '2026'],
      ['Region', 1, 2, 3]
    ]) {
      const table = tableOf('t', [['Sales in EUR'], names, ['North', 10, 20, 30]]);
      assert.deepEqual(
        table.columns.slice(0, 3).map(c => c.name),
        names.slice(0, 3).map(String)
      );
    }
  });

  it('keeps every digit of a long identifier', () => {
    const table = tableOf('t', [['id'], ['9007199254740992'], ['9007199254740993']]);
    assert.deepEqual(table.rows, [['9007199254740992'], ['9007199254740993']]);
  });

  it('makes one table of each sheet', async () => {
    const workbook = XLSX.utils.book_new();
    for (const name of ['Nord', 'Süd']) {
      XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.aoa_to_sheet(
          [
            ['Value', 'Day'],
            [1.5, new Date(Date.UTC(2026, 2, 1))]
          ],
          { UTC: true }
        ),
        name
      );
    }
    const bytes = XLSX.write(workbook, { type: 'buffer' });
    const tables = await readTables([{ name: 'Umsätze 26.xlsx', bytes }], async () => XLSX);
    assert.deepEqual(
      tables.map(t => t.name),
      ['umsaetze_26_nord', 'umsaetze_26_sued']
    );
    assert.deepEqual(tables[0].rows, [[1.5, '2026-03-01']]);
  });
});

describe('running a query', () => {
  const files = [csv('sales.csv', 'region;amount\nNorth;10,5\nSouth;4\nNorth;1\n')];
  const run = (sql, options = {}) =>
    queryTables({ loadFiles: async () => files, sql, maxRows: 2, ...options });

  it('describes the tables without a query', async () => {
    const { tables } = await run('');
    assert.equal(tables[0].table, 'sales');
    assert.equal(tables[0].rows, 3);
    assert.deepEqual(tables[0].lastRow, ['North', 1]);
  });

  it('calculates', async () => {
    assert.deepEqual(
      await run('SELECT region, sum(amount) AS total FROM sales GROUP BY region ORDER BY 2 DESC'),
      {
        columns: ['region', 'total'],
        rows: [
          ['North', 11.5],
          ['South', 4]
        ],
        more: false
      }
    );
    assert.equal((await run('SELECT * FROM sales')).more, true);
  });

  it('says that rows are in the table twice, unless the query counts them once', async () => {
    const twice = [csv('orders.csv', 'id;amount\nA1;10\nA2;4\nA1;10\nA3;4\n')];
    const ask = sql => run(sql, { loadFiles: async () => twice });
    const { rows, notes } = await ask('SELECT sum(amount) FROM orders');
    assert.deepEqual(rows, [[28]]);
    assert.equal(notes.length, 1);
    assert.match(
      notes[0],
      /^"orders" has 1 row\(s\) that repeat .*SELECT DISTINCT \* FROM "orders"/
    );
    const once = await ask('SELECT sum(amount) FROM (SELECT DISTINCT * FROM orders)');
    assert.deepEqual(once, { columns: ['sum(amount)'], rows: [[18]], more: false });
    // These count a repeated row as often as it is there.
    for (const sql of [
      'SELECT count(DISTINCT id), sum(amount)',
      'SELECT DISTINCT sum(amount)',
      'SELECT DISTINCT id, sum(amount)'
    ]) {
      assert.equal((await ask(`${sql} FROM orders GROUP BY id`)).notes.length, 1, sql);
    }
    assert.equal((await ask('')).tables[0].repeatedRows, 1);
    // `orders_2024` is another table than `orders`.
    const two = [...twice, csv('orders_2024.csv', 'id;amount\nA1;10\n')];
    const other = await run('SELECT sum(amount) FROM orders_2024', { loadFiles: async () => two });
    assert.equal(other.notes, undefined, other.error);
  });

  it('finds a file with one table by its file name, also in the words of other databases', async () => {
    for (const from of [
      '"sales.csv"',
      "'sales.csv'",
      "read_csv_auto('/data/sales.csv', header=true)"
    ]) {
      const { rows, error } = await run(`SELECT sum(amount) FROM ${from}`);
      assert.deepEqual(rows, [[15.5]], `${from}: ${error}`);
    }
    // The list of tables stays as it was described.
    assert.deepEqual((await run('SELECT name FROM sqlite_master')).rows, [['sales']]);
  });

  it('leaves quoted text alone, and takes file names with an apostrophe or a reserved start', async () => {
    const text = "read_csv('sales.csv')";
    const asText = `'${text.replaceAll("'", "''")}'`;
    assert.deepEqual((await run(`SELECT ${asText} /* ${text} */`)).rows, [[text]]);
    const loadFiles = async () => [
      csv("Anna's list.csv", 'id;amount\nA1;10\n'),
      csv('sqlite_export.csv', 'id;amount\nA1;7\n')
    ];
    const { rows, error } = await run("SELECT amount FROM read_csv('Anna''s list.csv')", {
      loadFiles
    });
    assert.deepEqual(rows, [[10]], error);
  });

  it('refuses everything but reading', async () => {
    for (const sql of [
      "ATTACH '/tmp/other.db' AS other",
      'DROP TABLE sales',
      "INSERT INTO sales VALUES ('x', 1)",
      'PRAGMA hard_heap_limit = 0',
      "SELECT load_extension('x')"
    ]) {
      const { error, tables } = await run(sql);
      assert.match(error, /not authorized/, sql);
      assert.equal(tables[0].table, 'sales');
    }
  });

  it('stops a query that does not end, and the next one runs', async () => {
    const endless =
      'WITH RECURSIVE r AS (SELECT 1 i UNION ALL SELECT i + 1 FROM r) SELECT count(*) FROM r';
    const results = await Promise.all([
      run(endless, { timeoutMs: 1500 }),
      run(endless, { timeoutMs: 1500 }),
      run('SELECT count(*) FROM sales')
    ]);
    assert.match(results[0].error, /took longer/);
    assert.match(results[1].error, /took longer/);
    assert.deepEqual(results[2].rows, [[3]]);
  });

  it('reads a workbook in the closed process', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['n'], [2], [3]]), 'S');
    const bytes = XLSX.write(workbook, { type: 'buffer' });
    const loadFiles = async () => [{ name: 'book.xlsx', bytes }];
    assert.deepEqual((await run('SELECT sum(n) FROM book', { loadFiles })).rows, [[5]]);
  });

  it('describes many wide tables within its budget, every table by name', async () => {
    const head = Array.from({ length: 60 }, (_, i) => `a_rather_long_column_name_${i}`).join(';');
    const row = Array.from({ length: 60 }, () => 'x'.repeat(300)).join(';');
    const wide = Array.from({ length: 6 }, (_, i) => csv(`wide${i}.csv`, `${head}\n${row}\n`));
    const { tables } = await run('', { loadFiles: async () => wide });
    assert.equal(tables.length, 6);
    assert.ok(Buffer.byteLength(JSON.stringify(tables)) <= 40_000);
    assert.equal(tables[0].columns.length, 60);
    assert.equal(tables[0].firstRows[0][0].length, 101);
  });

  it('stays within the budget with many sheets, and says how to see the rest', async () => {
    const head = Array.from({ length: 20 }, (_, i) => `${'long_column_name_'.repeat(5)}${i}`);
    const table = `${head.join(';')}\n${head.map(() => 1).join(';')}\n`;
    const many = count => async () =>
      Array.from({ length: count }, (_, i) => csv(`${'sheet_'.repeat(9)}${i}.csv`, table));
    const some = await run('', { loadFiles: many(40) });
    assert.equal(some.tables.length, 40);
    assert.ok(Buffer.byteLength(JSON.stringify(some.tables)) <= 40_000);
    assert.match(some.more, /sqlite_master/);
    const rest = some.tables.at(-1);
    assert.equal(rest.columnsNotShown, 20);
    const { rows } = await run(`SELECT sql FROM sqlite_master WHERE name = '${rest.table}'`, {
      loadFiles: many(40)
    });
    assert.ok(rows[0][0].includes(head[19]));
    const crowd = await run('', { loadFiles: many(600) });
    assert.ok(Buffer.byteLength(JSON.stringify(crowd.tables)) <= 40_000);
    assert.equal(crowd.tables.length + crowd.tablesNotShown, 600);
  });

  it('counts the size of the rows before they leave the process', async () => {
    const wide = await run("SELECT printf('%.*c', 2000000, 'x')", { maxChars: 1000 });
    assert.match(wide.error, /One row is longer than 1000/);
    const some = await run("SELECT printf('%.*c', 600, 'x') FROM sales", { maxChars: 1000 });
    assert.equal(some.rows.length, 1);
    assert.equal(some.more, true);
  });

  it('counts the reading of the files into its time, and keeps the place until it ends', async () => {
    let release;
    const slow = new Promise(resolve => (release = () => resolve(files)));
    const late = { loadFiles: () => slow, timeoutMs: 50 };
    const [one, two] = await Promise.all([run('SELECT 1', late), run('SELECT 1', late)]);
    assert.match(one.error, /longer than/);
    assert.match(two.error, /longer than/);
    let started = false;
    const next = run('SELECT 1', {
      loadFiles: async () => {
        started = true;
        return files;
      }
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(started, false);
    release();
    assert.deepEqual((await next).rows, [[1]]);

    const controller = new AbortController();
    let mayGoOn;
    const stopped = run('SELECT 1', {
      signal: controller.signal,
      loadFiles: async ask => {
        mayGoOn = ask;
        await new Promise(resolve => setTimeout(resolve, 30));
        return files;
      }
    });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(mayGoOn(), true);
    controller.abort();
    await assert.rejects(stopped, { name: 'AbortError' });
    assert.equal(mayGoOn(), false);
  });

  it('a stopped turn leaves the queue and never reads its files', async () => {
    const endless =
      'WITH RECURSIVE r AS (SELECT 1 i UNION ALL SELECT i + 1 FROM r) SELECT count(*) FROM r';
    const busy = [run(endless, { timeoutMs: 800 }), run(endless, { timeoutMs: 800 })];
    const controller = new AbortController();
    let read = false;
    const loadFiles = async () => {
      read = true;
      return files;
    };
    const stopped = run('SELECT 1', { signal: controller.signal, loadFiles });
    controller.abort();
    await assert.rejects(stopped, { name: 'AbortError' });
    await Promise.all(busy);
    assert.deepEqual((await run('SELECT 1')).rows, [[1]]);
    assert.equal(read, false);
  });

  it('ends with its turn', async () => {
    const controller = new AbortController();
    const stopped = run('SELECT 1', { signal: controller.signal });
    controller.abort();
    await assert.rejects(stopped, { name: 'AbortError' });
  });
});

describe('in a chat', () => {
  const ADA = { id: 'user-ada', name: 'Ada' };
  const BOB = { id: 'user-bob', name: 'Bob' };
  let baseDir;

  before(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-files-query-'));
    await bootstrapStorage({
      storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
    });
    configCache.setCacheEntry('config/features.json', { chatPersistence: true });
    configCache.setCacheEntry('config/platform.json', { chats: { enabled: true } });
  });

  after(async () => {
    await shutdownStorageBootstrap();
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  async function chatWith(chatId, file) {
    const repository = getChatRepository();
    await repository.ensureChat({ chatId, ownerId: ADA.id, appId: 'chat', title: 'Tables' });
    return repository.fileStore().put(repository.fileScope(chatId), {
      ownerId: ADA.id,
      mimeType: 'text/csv',
      ...file
    });
  }
  const call = (chatId, args, user = ADA) =>
    runChatContextTool('chat_files_query', { ...args, chatId, user, language: 'en' });

  it('is offered and answers for the owner only', async () => {
    const text = 'region,amount\nNorth,3\nNorth,4\n';
    const file = await chatWith('chat-tables-1', {
      name: 'sales.csv',
      text,
      original: Buffer.from(text),
      storageMode: 'original_and_text'
    });
    const inventory = await chatContextInventory({ chatId: 'chat-tables-1', user: ADA });
    assert.equal(inventory.tables, true);
    assert.ok(chatContextToolsFor({ inventory }).some(tool => tool.id === 'chat_files_query'));

    const sql = 'SELECT sum(amount) FROM sales';
    assert.deepEqual((await call('chat-tables-1', { sql })).rows, [[7]]);
    assert.deepEqual((await call('chat-tables-1', { sql, fileIds: [file.id] })).rows, [[7]]);
    assert.equal((await call('chat-tables-1', { sql, fileIds: ['x'] })).code, 'FILE_NOT_FOUND');
    assert.equal((await call('chat-tables-1', { sql }, BOB)).code, 'CHAT_NOT_FOUND');
    const wrong = await call('chat-tables-1', { sql: 'SELECT nothing FROM sales' });
    assert.equal(wrong.code, 'QUERY_FAILED');
    assert.equal(wrong.tables[0].columns[1].name, 'amount');
  });

  it('reads the stored text when the original is gone, and says when that is cut', async () => {
    await chatWith('chat-tables-2', {
      name: 'cut.csv',
      text: 'a\n1\n2\n',
      truncated: true,
      storageMode: 'server_text_only'
    });
    const result = await call('chat-tables-2', { sql: 'SELECT sum(a) FROM cut' });
    assert.deepEqual(result.rows, [[3]]);
    assert.match(result.note, /Only the beginning/);
  });

  it('is not offered for a workbook without its original, and says what helps', async () => {
    assert.equal(isQueryable({ name: 'a.xlsx', hasOriginal: false }), false);
    assert.equal(isQueryable({ name: 'a.csv', hasOriginal: false }), true);
    await chatWith('chat-tables-3', {
      name: 'book.xlsx',
      text: 'a 1',
      storageMode: 'server_text_only'
    });
    const inventory = await chatContextInventory({ chatId: 'chat-tables-3', user: ADA });
    assert.equal(inventory.tables, false);
    const result = await call('chat-tables-3', { sql: 'SELECT 1' });
    assert.equal(result.code, 'FILE_NOT_FOUND');
    assert.match(result.note, /does not help; a CSV file works/);
  });

  it('goes to the model as its first rows when it is large, with the way to the rest', () => {
    const row = 'north;12,50;2026-01-02\n';
    const text = `region;amount;date\n${row.repeat(1500)}`;
    const large = { fileId: 'file_1', fileName: 'a.csv', content: text };
    const messages = [{ role: 'user', content: 'Sum?', fileData: [large] }];
    const [message] = excerptTables(messages);
    const prompt = renderUserMessage({ content: 'Sum?', files: message.fileData });
    assert.ok(prompt.length < 4000);
    assert.match(prompt, /region;amount;date/);
    assert.match(prompt, new RegExp(`of ${text.length} characters\\. Use chat_files_query`));
    // Tools that take the file itself still get all of it.
    assert.equal(message.fileData[0].content, text);

    for (const whole of [
      { ...large, content: text.slice(0, 5000) },
      { ...large, fileId: undefined },
      { ...large, fileName: 'a.txt' },
      { ...large, omitted: true }
    ]) {
      const same = [{ role: 'user', content: 'Sum?', fileData: whole }];
      assert.equal(excerptTables(same), same);
    }
  });

  it('is offered for a table that comes with this turn, if it is stored', () => {
    const turn = file => [{ role: 'user', content: 'Total?', fileData: [file] }];
    assert.equal(hasTableFiles(turn({ fileId: 'file_1', fileName: 'a.XLSX' })), true);
    assert.equal(hasTableFiles(turn({ fileName: 'a.csv' })), false);
    assert.equal(hasTableFiles(turn({ fileId: 'file_1', fileName: 'a.pdf' })), false);
  });
});
