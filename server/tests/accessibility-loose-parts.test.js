// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose parts do not say by themselves what belongs to what: two rows in one cell, names of
 * columns and rows that stand loose, a later part without the names of its rows. And short texts
 * beside each other that are no table at all.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const INTRO = 'This page was made for a test and says nothing about any real place or person.';

/** A page drawn by `draw({ write, box })`, and repaired. */
async function repaired(draw) {
  const doc = await PDFDocument.create();
  const [plain, bold] = [
    await doc.embedFont(StandardFonts.Helvetica),
    await doc.embedFont(StandardFonts.HelveticaBold)
  ];
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, { size = 10, isBold = false } = {}) =>
    page.drawText(text, { x, y, size, font: isBold ? bold : plain });
  const box = (x, y, width, height) =>
    page.drawRectangle({
      x,
      y,
      width,
      height,
      borderWidth: 0.6,
      borderColor: rgb(0.3, 0.3, 0.3)
    });
  write(INTRO, 60, 770);
  draw({ write, box });
  return repairPdf(new Uint8Array(await doc.save({ useObjectStreams: false })));
}

const allOf = nodes => nodes.flatMap(node => [node, ...allOf(node.children || [])]);
const textOf = node => node.text ?? (node.children || []).map(textOf).filter(Boolean).join(' ');
const tablesOf = ({ plan }) => allOf(plan.children).filter(({ role }) => role === 'Table');
const rowsOf = table =>
  allOf([table])
    .filter(({ role }) => role === 'TR')
    .map(({ children }) => children.map(cell => `${cell.role} ${textOf(cell)}`.trim()));
const reasonsOf = ({ report }) => report.needsPerson.flatMap(({ reasons }) => reasons);

describe('two rows in one cell', () => {
  const COLUMNS = [60, 180, 240, 300, 360, 420];
  /** A box for each column, and one level below the other in it. */
  const grid = ({ write, box }, rows) => {
    let y = 720;
    for (const levels of rows) {
      const height = 8 + 12 * levels.length;
      COLUMNS.slice(0, -1).forEach((x, at) => {
        box(x, y - height, COLUMNS[at + 1] - x, height);
        levels.forEach((cells, level) => {
          if (cells[at]) write(cells[at], x + 4, y - 13 - 12 * level);
        });
      });
      y -= height;
    }
  };
  const HEAD = [['District', 'Year', 'Entitled', 'Voters', 'Invalid']];

  it('are parted where a name stands on the line of each value', async () => {
    const result = await repaired(page =>
      grid(page, [
        HEAD,
        [
          ['Old School', '1994', '983', '642', '2'],
          ['', '%', '', '65.3', '0.3']
        ],
        [
          ['Town Hall', '1994', '1100', '650', '3'],
          ['', '%', '', '59.1', '0.5']
        ],
        [
          ['Museum', '1994', '1209', '731', '7'],
          ['', '%', '', '60.5', '1.0']
        ]
      ])
    );
    const rows = rowsOf(tablesOf(result)[0]).map(row => row.map(text => text.slice(3)));
    assert.equal(rows.length, 7);
    assert.deepEqual(rows[1].slice(-4), ['1994', '983', '642', '2']);
    assert.deepEqual(rows[2].slice(-4), ['%', '', '65.3', '0.3']);
    assert.ok(!reasonsOf(result).includes('unsure-table'));
  });

  it('stay as they are when a name only goes on below its values', async () => {
    const result = await repaired(page =>
      grid(page, [
        HEAD,
        [
          ['School in the', '1994', '983', '642', '2'],
          ['old town', '', '', '', '']
        ],
        [
          ['Hall of the', '1994', '1100', '650', '3'],
          ['town', '', '', '', '']
        ],
        [
          ['House of the', '1994', '1209', '731', '7'],
          ['museum', '', '', '', '']
        ]
      ])
    );
    const rows = rowsOf(tablesOf(result)[0]);
    assert.equal(rows.length, 4);
    assert.match(rows[1][0], /School in the old town/);
  });
});
