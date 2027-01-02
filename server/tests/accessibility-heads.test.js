// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Steps for heads that name the wrong thing, rows that fall out of their table, and coloured dots. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { wordsOfMark } from '../services/documents/accessibility/engine/structure/cellMarks.js';
import { rowsBeyond } from '../services/documents/accessibility/engine/structure/chartRows.js';
import { cutFramed } from '../services/documents/accessibility/engine/structure/framedRows.js';
import { lineOf, plain } from '../services/documents/accessibility/engine/structure/glyphs.js';
import { headOf } from '../services/documents/accessibility/engine/structure/nodes.js';
import { joinNames } from '../services/documents/accessibility/engine/structure/wrappedNames.js';

const STREETS = ['Mill Lane', 'Station Road', 'Market Street', 'Castle Hill', 'Park Avenue'];
const TOWNS = ['Ahlen', 'Beckum', 'Coesfeld', 'Detmold', 'Emsdetten'];

describe('heads of tables', () => {
  it('does not make the first address the head of the others', () => {
    const rowsOf = (first, second) =>
      headOf({
        rows: 5,
        columns: 2,
        cells: [
          [first, second],
          ...TOWNS.slice(1).map((town, at) => [town, `${STREETS[at]} 2${at}`])
        ]
          .map(texts => texts.map(text => ({ text, drawn: [], size: 10, u0: 0, u1: 40, base: 0 })))
          .flatMap((lines, row) =>
            lines.map((own, column) => {
              const blocks = [{ kind: 'text', lines: [own] }];
              return { row, column, rowSpan: 1, colSpan: 1, blocks };
            })
          )
      }).rows;
    assert.equal(rowsOf('Ahlen', 'Park Avenue 6'), 0);
    assert.equal(rowsOf('Town', 'Where the notices hang'), 1);
  });

  it('leaves the box with the day and the number out of the contents below it', () => {
    const texts = [
      ['Volume 2021, 3 August', 'No. 48'],
      ['Notices of the district'],
      ...TOWNS.map((town, at) => [`Rules for the forest of ${town}`, String(1057 + at)])
    ];
    const baseOf = row => (row ? 590 - row * 30 : 692);
    const table = {
      kind: 'table',
      isDrawn: false,
      rows: texts.length,
      columns: 2,
      box: [180, 400, 552, 701],
      cells: texts.flatMap((row, at) =>
        row.map((text, column) => {
          const [u0, base] = [180 + column * 330, baseOf(at)];
          const own = { text, size: 12, turn: 0, u0, u1: u0 + 30, base, v1: base + 9 };
          return { row: at, column, rowSpan: 1, colSpan: 1, lines: [own] };
        })
      )
    };
    const [day, title, rest] = cutFramed(table, [[173, 680, 557, 706]]);
    assert.deepEqual(
      day.lines.map(({ text }) => text),
      texts[0]
    );
    assert.equal(title.lines[0].text, 'Notices of the district');
    assert.equal(rest.rows, 5);
    assert.equal(rest.cells[0].row, 0);
    // A frame around all of the table is its own.
    assert.deepEqual(cutFramed(table, [[173, 390, 557, 706]]), [table]);
  });
});

describe('a column of coloured dots', () => {
  it('calls a colour by its name', () => {
    const of = (color, isFull = true) => wordsOfMark({ name: null, color, isFull }, 'de');
    assert.equal(of([200, 20, 20]), 'Punkt, rot');
    assert.equal(of([250, 220, 0]), 'Punkt, gelb');
    assert.equal(of([0, 150, 60], false), 'Kreis, grün');
    assert.equal(of([30, 30, 30], false), 'Kreis, schwarz');
  });
});

describe('rows of tables', () => {
  it('say the whole name of an entry with the price of each of its two lines', () => {
    const lineAt = (parts, base) => {
      const drawn = parts.flatMap(([text, from], no) =>
        [...text].flatMap((char, at) =>
          char === ' '
            ? []
            : [
                {
                  char,
                  isWord: at > 0 ? text[at - 1] === ' ' : no > 0,
                  u0: from + at * 5,
                  u1: from + at * 5 + 5,
                  base,
                  size: 10,
                  turn: 0,
                  order: at
                }
              ]
        )
      );
      return lineOf(drawn);
    };
    const rows = [1, 2, 3, 4].flatMap(no => [
      [
        lineAt(
          [
            [`1.2.${no}`, 60],
            ['Vans and stalls on', 100],
            ['yearly', 260]
          ],
          -no * 40
        ),
        19
      ],
      [
        lineAt(
          [
            [`${no + 1} market days`, 100],
            ['monthly', 260]
          ],
          -no * 40 - 12
        ),
        16
      ]
    ]);
    const table = {
      rows: rows.length,
      columns: 2,
      cells: rows.flatMap(([line, price], row) =>
        [line, lineAt([[`${price},${row}0`, 430]], line.base)].map((own, column) => ({
          row,
          column,
          rowSpan: 1,
          colSpan: 1,
          blocks: [{ kind: 'text', lines: [own] }]
        }))
      )
    };
    joinNames(table);
    const names = table.cells
      .filter(({ column }) => !column)
      .map(({ blocks }) => blocks[0].lines.map(({ drawn }) => plain(drawn).trim()).join(' '));
    assert.equal(names.length, 8);
    assert.match(names[2], /^1\.2\.2 ?Vans and stalls on 3 market days yearly$/);
    assert.equal(names[3], 'monthly');
  });

  it('do not become labels of the chart above them', () => {
    const row = (base, texts) =>
      texts.map(([text, u0, u1]) => ({
        text,
        u0,
        u1,
        base,
        v0: base - 2,
        v1: base + 8,
        size: 10,
        turn: 0
      }));
    const head = row(390, [
      ['Town', 60, 90],
      ['men', 205, 230],
      ['women', 280, 310]
    ]);
    const rows = TOWNS.map((town, at) =>
      row(375 - at * 14, [
        [town, 60, 100],
        [`${at + 3}17`, 212, 230],
        [`1.${at + 3}05`, 284, 310]
      ])
    );
    const years = row(402, [
      ['2021', 100, 120],
      ['2022', 200, 220]
    ]);
    const found = rowsBeyond([50, 408, 500, 700], new Set([...years, ...head, ...rows.flat()]));
    assert.equal(found.size, head.length + rows.flat().length);
    assert.ok(!years.some(line => found.has(line)));
  });
});
