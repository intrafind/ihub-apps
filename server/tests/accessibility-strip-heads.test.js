// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Price tables whose columns are named by arrows or steps above them, and tables that go on without
 * the names of their rows.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { namelessRows } from '../services/documents/accessibility/engine/namelessRows.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const HEADS = ['Level 1', 'Level 2', 'Level 3', 'Level 4', 'Level 5'];
const ROWS = [
  ['Single', '3.50', '4.50', '6.00', '8.50', '11.00'],
  ['Month', '52.00', '62.50', '83.50', '95.00', '120.00'],
  ['Year', '480.00', '510.00', '613.00', '719.00', '850.00'],
  ['Child', '1.00', '2.00', '2.50', '3.00', '4.00']
];
const COLORS = [rgb(0.1, 0.3, 0.6), rgb(0.2, 0.5, 0.3), rgb(0.7, 0.3, 0.1)];
const COLUMNS = [60, 160, 236, 312, 388, 464];
const WIDTH = 76;
const TOP = 620;

/** A page of prices. `shape`: of the names. `look`: of the rows. */
async function prices({ shape = 'steps', look = 'plain', heads = HEADS, more = () => {} } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, color = rgb(0, 0, 0)) =>
    page.drawText(text, { x, y, size: 10, font, color });
  write('The prices count in all trains. Tickets are sold at the machine.', 60, 735);
  heads.forEach((text, at) => {
    const x = COLUMNS[at + 1] - 2;
    const high = { steps: 28 + 12 * at, bars: 28, arrows: 40 }[shape];
    const y = TOP + (shape === 'arrows' ? 16 : 4);
    const color = COLORS[at % COLORS.length];
    if (shape !== 'arrows') page.drawRectangle({ x, y, width: WIDTH - 3, height: high, color });
    else {
      const path = `M0 0H${WIDTH - 14}L${WIDTH - 2} 20L${WIDTH - 14} 40H0L10 20Z`;
      page.drawSvgPath(path, { x, y: y + high, color });
    }
    write(text, x + 13, y + high / 2 - 4, rgb(1, 1, 1));
  });
  const rows = (own, top) =>
    own.forEach((cells, row) => {
      const y = top - 20 * (row + 1);
      cells.forEach((text, at) => {
        if (look === 'ruled') {
          page.drawRectangle({
            x: COLUMNS[at] - 4,
            y,
            width: (COLUMNS[at + 1] ?? 540) - COLUMNS[at],
            height: 20,
            borderWidth: 0.6,
            borderColor: rgb(0.4, 0.4, 0.4)
          });
        }
        if (text) write(text, COLUMNS[at] + (at ? 8 : 0), y + 6);
      });
    });
  rows(ROWS, TOP);
  more({ rows, write });
  return repairPdf(new Uint8Array(await doc.save({ useObjectStreams: false })));
}

const allOf = nodes => nodes.flatMap(node => [node, ...allOf(node.children || [])]);
const textOf = node => [node.text, ...(node.children || []).map(textOf)].filter(Boolean).join(' ');
const tablesOf = ({ plan }) =>
  allOf(plan.children)
    .filter(({ role }) => role === 'Table')
    .map(table =>
      allOf([table])
        .filter(({ role }) => role === 'TR')
        .map(({ children }) => children.map(cell => `${cell.role} ${textOf(cell)}`.trim()))
    );
const reasonsOf = ({ report }) => report.needsPerson.flatMap(({ reasons }) => reasons);

describe('names of columns in a strip of shapes', () => {
  for (const shape of ['steps', 'arrows']) {
    for (const look of ['plain', 'ruled']) {
      it(`are the head of the table below ${shape}, with ${look} rows`, async () => {
        const result = await prices({ shape, look });
        const [rows, ...others] = tablesOf(result);
        assert.equal(others.length, 0);
        assert.deepEqual(
          rows[0].slice(1),
          HEADS.map(text => `TH ${text}`)
        );
        assert.deepEqual(
          rows.slice(1),
          ROWS.map(([name, ...values]) => [`TH ${name}`, ...values.map(text => `TD ${text}`)])
        );
        assert.ok(!allOf(result.plan.children).some(({ role }) => role === 'Figure'));
        assert.ok(!reasonsOf(result).includes('unsure-table'));
      });
    }
  }

  it('are none when they are numbers in the bars of a chart', async () => {
    const result = await prices({ heads: ['12', '18', '24', '30', '36'] });
    const heads = tablesOf(result).flatMap(([row]) => row);
    assert.ok(!heads.includes('TH 24'));
  });
});

describe('rows of numbers without a name', () => {
  // One row less than above: nobody can say for sure which name is whose.
  const second = ({ rows, write }) => {
    write('With sauna', 60, 522);
    rows(
      ROWS.slice(1).map(([, ...values]) => ['', ...values]),
      514
    );
  };

  it('in a later part of a table go to a person', async () => {
    for (const look of ['plain', 'ruled']) {
      const result = await prices({ shape: 'bars', look, more: second });
      assert.deepEqual(namelessRows(result.plan, result.pages), [0], look);
      assert.ok(reasonsOf(result).includes('unsure-table'), look);
    }
  });

  it('are a sum when there is only one', async () => {
    const sum = ({ rows }) => rows([['', '536.50', '579.00', '705.00', '825.50', '985.00']], 540);
    const result = await prices({ shape: 'bars', look: 'ruled', more: sum });
    assert.deepEqual(namelessRows(result.plan, result.pages), []);
  });
});
