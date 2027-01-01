// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Heads that name the wrong thing, rows that fall out of their table, and columns of dots. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { wordsOfMark } from '../services/documents/accessibility/engine/structure/cellMarks.js';
import { rowsBeyond } from '../services/documents/accessibility/engine/structure/chartRows.js';
import { cutFramed } from '../services/documents/accessibility/engine/structure/framedRows.js';
import { lineOf, plain } from '../services/documents/accessibility/engine/structure/glyphs.js';
import { headOf } from '../services/documents/accessibility/engine/structure/nodes.js';
import { joinNames } from '../services/documents/accessibility/engine/structure/wrappedNames.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/** A page drawn with helpers, repaired. */
async function planOf(draw) {
  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const picture = await doc.embedPng(PNG);
  const page = doc.addPage([595, 842]);
  const left = (text, x, y, { size = 10, isBold = false } = {}) =>
    page.drawText(String(text), { x, y, size, font: isBold ? bold : normal });
  const middle = (text, x, y, options = {}) =>
    left(text, x - normal.widthOfTextAtSize(String(text), options.size || 10) / 2, y, options);
  const line = (x0, y0, x1, y1, color = rgb(0, 0, 0)) =>
    page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7, color });
  await draw({ page, doc, plain: normal, picture, left, middle, line });
  const { plan, report, reading } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  return {
    plan,
    nodes,
    words: reading.map(({ text }) => text).join(' '),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons),
    tables: nodes
      .filter(({ role }) => role === 'Table')
      .map(table =>
        allIn(table)
          .filter(({ role }) => role === 'TR')
          .map(({ children }) =>
            children.map(cell => `${cell.role === 'TH' ? '*' : ''}${said(cell)}`)
          )
      )
  };
}
const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const said = node =>
  node.alt || (node.text ?? (node.children || []).map(said).join(' ').trim()).replace(/\s+/g, ' ');

const STREETS = ['Mill Lane', 'Station Road', 'Market Street', 'Castle Hill', 'Park Avenue'];
const TOWNS = ['Ahlen', 'Beckum', 'Coesfeld', 'Detmold', 'Emsdetten'];
const TASKS = [
  'Open the library on Sunday',
  'Plant trees along the river',
  'Repair the old bridge',
  'Build a playground',
  'Write a plan for the heat',
  'Ask the young people'
];

describe('bold words', () => {
  it('takes what a number of a scale stands for as no heading', async () => {
    const { nodes } = await planOf(({ left }) => {
      left('How do you like the town?', 60, 740, { size: 16, isBold: true });
      left('We asked four hundred people in the streets of the town, and most of them', 60, 712);
      left('have answered every one of our questions about the town they live in.', 60, 699);
      left('3 = average', 60, 660, { size: 12, isBold: true });
      left('5 = very bad', 60, 630, { size: 12, isBold: true });
      left('The marks are those of a school, and the best one of them is the first one.', 60, 602);
      left('Nobody gave the last one, and only a few people gave the one before it.', 60, 589);
    });
    const headings = nodes.filter(({ role }) => /^H\d/.test(role)).map(said);
    assert.deepEqual(headings, ['How do you like the town?']);
  });

  it('keeps a bold sentence that begins at the end of a line in its text', async () => {
    const { nodes } = await planOf(({ left, plain }) => {
      left('What the state of the stocks is can be read in the chapter above, and the', 60, 700);
      left('numbers of the last years are in the annex of this report. ', 60, 687);
      const from =
        60 +
        plain.widthOfTextAtSize('numbers of the last years are in the annex of this report. ', 10);
      left('Even after the', from, 687, { isBold: true });
      left('Reform of 2013 the pressure on the stocks is high and keeps them', 60, 674, {
        isBold: true
      });
      left('from growing.', 60, 661, { isBold: true });
      for (let at = 0; at < 8; at += 1)
        left(
          `Line ${at} of the next text, which is as long as the lines of the first one`,
          60,
          635 - at * 13
        );
    });
    assert.ok(!nodes.some(({ role }) => /^H\d$/.test(role)));
    assert.ok(nodes.some(node => /Even after the Reform of 2013/.test(said(node))));
  });
});

describe('heads of tables', () => {
  it('gives three names in one wide cell to their three columns', async () => {
    const { tables } = await planOf(({ middle, line }) => {
      const edges = [60, 130, 200, 270, 340, 410, 480];
      for (let row = 0; row < 9; row += 1) line(60, 700 - row * 18, 480, 700 - row * 18);
      for (const x of edges) line(x, 556, x, [60, 130, 480].includes(x) ? 700 : 682);
      middle('Age', 95, 687);
      const places = [235, 375, 445];
      ['men', 'women', 'all'].forEach((text, at) => middle(text, places[at], 687));
      for (let row = 0; row < 7; row += 1) {
        middle(40 + row, 95, 669 - row * 18);
        places.forEach((x, at) => middle(410 + row * 13 + at * 17, x, 669 - row * 18));
      }
    });
    const [head] = tables[0];
    assert.deepEqual(
      head.filter(text => text !== '*'),
      ['*Age', '*men', '*women', '*all']
    );
    assert.equal(tables[0][1][head.indexOf('*women')], '427');
  });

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

/** Rows of colour with white lines, a dot in each, and what the colours mean below them. */
const plan =
  ({ hasLegend, hasCover = false }) =>
  async ({ page, left, line }) => {
    const white = rgb(1, 1, 1);
    const COLOURS = [rgb(0, 0.4, 0.7), rgb(0.9, 0.4, 0), rgb(0, 0.6, 0.6)];
    const top = 700;
    const heads = ['No', 'Task', 'State'];
    for (let row = 0; row <= TASKS.length; row += 1) {
      const y = top - row * 30;
      const color = row % 2 ? rgb(0.9, 0.94, 0.97) : rgb(0.7, 0.82, 0.91);
      page.drawRectangle({ x: 114, y, width: 403, height: 30, color });
      line(114, y, 517, y, white);
      line(114, y + 30, 517, y + 30, white);
    }
    if (hasCover)
      page.drawRectangle({
        x: 348,
        y: top - 88,
        width: 168,
        height: 22,
        color: rgb(0.9, 0.94, 0.97)
      });
    for (const x of [140, 434]) line(x, top - TASKS.length * 30, x, top + 30, white);
    heads.forEach((text, at) => left(text, [118, 146, 440][at], top + 11, { isBold: true }));
    TASKS.forEach((task, at) => {
      left(at + 1, 118, top - 19 - at * 30);
      left(`${task}, as the council wants it to be`, 146, top - 19 - at * 30);
      page.drawCircle({ x: 446, y: top - 15 - at * 30, size: 3.5, color: COLOURS[at % 3] });
    });
    if (!hasLegend) return;
    ['done', 'going on', 'planned'].forEach((text, at) => {
      page.drawCircle({ x: 118, y: 440 - at * 16, size: 3.5, color: COLOURS[at] });
      left(text, 128, 437 - at * 16);
    });
  };

describe('a column of coloured dots', () => {
  it('keeps the head, the first row and the last one in the table', async () => {
    const { tables } = await planOf(plan({ hasLegend: true }));
    assert.equal(tables.length, 1);
    assert.equal(tables[0].length, 7);
    assert.deepEqual(tables[0][0], ['*No', '*Task', '*State']);
  });

  it('is not torn by a ground that covers a part of one row', async () => {
    const { tables } = await planOf(plan({ hasLegend: true, hasCover: true }));
    assert.deepEqual(
      tables[0].map(row => row.length),
      Array(7).fill(3)
    );
  });

  it('says what the legend calls each colour, and needs nobody for it', async () => {
    const { tables, reasons } = await planOf(plan({ hasLegend: true }));
    assert.deepEqual(
      tables[0].slice(1).map(row => row[2]),
      ['done', 'going on', 'planned', 'done', 'going on', 'planned']
    );
    assert.ok(!reasons.includes('unsure-table'), reasons.join());
  });

  it('says the colour and asks a person when no legend names it', async () => {
    const { tables, reasons } = await planOf(plan({ hasLegend: false }));
    assert.deepEqual(
      tables[0].slice(1, 4).map(row => row[2]),
      ['dot, blue', 'dot, orange', 'dot, teal']
    );
    assert.ok(reasons.includes('unsure-table'), reasons.join());
  });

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

  it('keep a short name beside a long text below two names of columns', async () => {
    const { tables } = await planOf(({ left, line }) => {
      const names = ['Priority on foot', 'Priority by bus', 'Each on its own', 'Main roads'];
      for (let row = 0; row < 6; row += 1)
        line(60, row ? 720 - (row - 1) * 70 : 740, 520, row ? 720 - (row - 1) * 70 : 740);
      for (const x of [60, 180, 520]) line(x, 440, x, 740);
      left('Area', 64, 727);
      left('What may be done, and where', 184, 727);
      names.forEach((text, at) => {
        left(text, 64, 704 - at * 70);
        for (let no = 0; no < 4; no += 1)
          left(
            `Line ${no} says what the council plans for the people of the town`,
            184,
            704 - at * 70 - no * 13
          );
      });
    });
    assert.equal(tables.length, 1);
    assert.equal(tables[0].length, 5);
    assert.deepEqual(tables[0][0], ['*Area', '*What may be done, and where']);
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
