// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Price tables that go on without the names of their rows. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { namelessRows } from '../services/documents/accessibility/engine/namelessRows.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { reasonsOf } from './helpers/repairedPdf.js';

const HEADS = ['Level 1', 'Level 2', 'Level 3', 'Level 4', 'Level 5'];
const ROWS = [
  ['Single', '3.50', '4.50', '6.00', '8.50', '11.00'],
  ['Month', '52.00', '62.50', '83.50', '95.00', '120.00'],
  ['Year', '480.00', '510.00', '613.00', '719.00', '850.00'],
  ['Child', '1.00', '2.00', '2.50', '3.00', '4.00']
];
const COLUMNS = [60, 160, 236, 312, 388, 464];
const TOP = 620;

/** A page of prices. `look`: of the rows. */
async function prices({ look, more }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, color = rgb(0, 0, 0)) =>
    page.drawText(text, { x, y, size: 10, font, color });
  write('The prices count in all trains. Tickets are sold at the machine.', 60, 735);
  HEADS.forEach((text, at) => write(text, COLUMNS[at + 1] + 8, TOP + 6));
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
      const result = await prices({ look, more: second });
      assert.deepEqual(namelessRows(result.plan, result.pages), [0], look);
      assert.ok(reasonsOf(result).includes('unsure-table'), look);
    }
  });

  it('are a sum when there is only one', async () => {
    const sum = ({ rows }) => rows([['', '536.50', '579.00', '705.00', '825.50', '985.00']], 540);
    const result = await prices({ look: 'ruled', more: sum });
    assert.deepEqual(namelessRows(result.plan, result.pages), []);
  });
});
