// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What belongs to a row and to a column where a file draws only a part of the lines of a table:
 * columns that only the pieces of the lines tell, names over two lines, ticks, coloured bands.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const textIn = node =>
  (node.text ?? (node.children || []).map(textIn).join(' ')).replace(/\s+/g, ' ').trim();

/** The tables of a page: `*` is the head of a column, `~` of a row, `<4>` stands over four columns. */
async function repaired(draw) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  const fontOf = isBold => (isBold ? bold : plain);
  const left = (text, x, y, { size = 10, isBold = false } = {}) =>
    page.drawText(String(text), { x, y, size, font: fontOf(isBold) });
  const wide = (text, { size = 10, isBold = false } = {}) =>
    fontOf(isBold).widthOfTextAtSize(String(text), size);
  draw({
    left,
    right: (text, x, y, look) => left(text, x - wide(text, look), y, look),
    middle: (text, x, y, look) => left(text, x - wide(text, look) / 2, y, look),
    line: (x0, y0, x1, y1, thickness = 0.7) =>
      page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness }),
    area: (x, y, width, height, color = [0.9, 0.95, 0.85]) =>
      page.drawRectangle({ x, y, width, height, color: rgb(...color) })
  });
  const { plan, report } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const signOf = ({ role, scope }) => (role !== 'TH' ? '' : scope === 'Row' ? '~' : '*');
  return {
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons),
    tables: plan.children
      .flatMap(allIn)
      .filter(({ role }) => role === 'Table')
      .map(table =>
        allIn(table)
          .filter(({ role }) => role === 'TR')
          .map(({ children }) =>
            children.map(
              cell => `${signOf(cell)}${cell.colSpan > 1 ? `<${cell.colSpan}>` : ''}${textIn(cell)}`
            )
          )
      )
  };
}

const TOWNS = ['Ahlen', 'Beckum', 'Coesfeld', 'Detmold', 'Emsdetten', 'Freren', 'Greven'];
const valueOf = (row, column) => String(((row * 713 + column * 1291 + 412) % 900) + 100);

describe('a table whose level lines are drawn cell by cell', () => {
  const EDGES = [56, 170, 250, 330, 420, 520];
  const level = (line, y, from = 0) =>
    EDGES.slice(from + 1).forEach((x, at) => line(EDGES[from + at], y, x, y, 0.5));
  const draw = ({ left, middle, right, line }) => {
    left('Abfälle in den Gemeinden', 60, 800, { size: 14, isBold: true });
    level(line, 780);
    left('Gemeinde', 60, 742);
    middle('Hausmüll', 250, 766);
    middle('davon', 425, 766);
    line(170, 758, 330, 758, 0.5);
    line(330, 758, 420, 758, 0.5);
    line(420, 758, 520, 758, 0.5);
    ['Tonnen', 'Kilo je Kopf', 'Glas', 'Papier'].forEach((name, at) =>
      middle(name, (EDGES[at + 1] + EDGES[at + 2]) / 2, 742)
    );
    level(line, 735);
    TOWNS.forEach((town, row) => {
      const y = 722 - row * 17;
      left(town, 60, y);
      EDGES.slice(2).forEach((x, at) => right(valueOf(row, at), x - 6, y));
      level(line, y - 5);
    });
  };

  it('has its columns, and the names over two of them', async () => {
    const { tables, reasons } = await repaired(draw);
    assert.equal(tables.length, 1);
    const [[over, names, ...rows]] = tables;
    assert.ok(over.includes('*<2>Hausmüll') && over.includes('*<2>davon'), over.join(' | '));
    assert.deepEqual(names.slice(-4), ['*Tonnen', '*Kilo je Kopf', '*Glas', '*Papier']);
    assert.equal(rows.length, TOWNS.length);
    rows.forEach((row, at) =>
      assert.deepEqual(row, [`~${TOWNS[at]}`, ...[0, 1, 2, 3].map(no => valueOf(at, no))])
    );
    assert.ok(!reasons.includes('unsure-table'));
  });
});

describe('the name of a row over two lines', () => {
  const NAMES = [
    ['Zuweisungen vom Land für die', 'laufende Verwaltung'],
    ['Steuern'],
    ['Entgelte für öffentliche', 'Leistungen und Räume'],
    ['Kostenerstattung'],
    ['Abschreibungen auf Gebäude,', 'Wege und Plätze'],
    ['Personal']
  ];
  const ENDS = [330, 420, 510];
  const draw =
    ({ isLast, names = NAMES }) =>
    ({ left, right }) => {
      left('Haushalt der Stadt', 60, 790, { size: 14, isBold: true });
      left('Art', 60, 750);
      ['2029', '2030', '2031'].forEach((year, at) => right(year, ENDS[at], 750));
      let y = 732;
      names.forEach((lines, row) => {
        lines.forEach((text, at) => left(text, 60, y - at * 12));
        const at = isLast ? y - (lines.length - 1) * 12 : y;
        if (!lines.isGroup) ENDS.forEach((x, no) => right(valueOf(row, no), x, at));
        y -= lines.length * 12;
      });
    };
  for (const isLast of [false, true]) {
    it(`is one, with the values beside its ${isLast ? 'last' : 'first'} line`, async () => {
      const { tables } = await repaired(draw({ isLast }));
      assert.equal(tables.length, 1);
      assert.deepEqual(
        tables[0].slice(1).map(([name]) => name),
        NAMES.map(lines => `~${lines.join(' ')}`)
      );
    });
  }

  it('is not joined with the name of a group above it', async () => {
    const group = Object.assign(['Einnahmen'], { isGroup: true });
    const names = [group, ['darunter Steuern'], ['Gebühren'], ['Mieten'], ['Zinsen'], ['Spenden']];
    const { tables } = await repaired(draw({ names }));
    const own = tables[0].map(([name]) => name.replace(/^[~*](?:<\d>)?/, ''));
    assert.ok(own.includes('Einnahmen'), own.join(' | '));
    assert.ok(own.includes('darunter Steuern'), own.join(' | '));
  });
});

describe('a table of ticks without lines', () => {
  const PLACES = [250, 310, 370, 430, 490];
  const HOUSES = ['Nordhaus', 'Südhaus', 'Westhaus', 'Osthaus', 'Neubau'];
  const isTicked = (row, at) => (row * 3 + at * 2) % 5 < 3;
  it('tells each tick with its column and the name over several of them', async () => {
    const { tables } = await repaired(({ left, middle }) => {
      left('Angebot der Häuser', 60, 790, { size: 14, isBold: true });
      middle('Zugang', 280, 758, { isBold: true });
      middle('Ausstattung', 430, 758, { isBold: true });
      left('Haus', 60, 740, { isBold: true });
      ['Rampe', 'Aufzug', 'WLAN', 'Küche', 'Garten'].forEach((name, at) =>
        middle(name, PLACES[at], 740, { size: 9 })
      );
      HOUSES.forEach((name, row) => {
        left(name, 60, 720 - row * 18);
        PLACES.forEach((x, at) => isTicked(row, at) && middle('x', x, 720 - row * 18));
      });
    });
    assert.equal(tables.length, 1);
    const [[over, names, ...rows]] = tables;
    assert.deepEqual(over, ['*', '*<2>Zugang', '*<3>Ausstattung']);
    assert.deepEqual(names, ['*Haus', '*Rampe', '*Aufzug', '*WLAN', '*Küche', '*Garten']);
    assert.deepEqual(
      rows,
      HOUSES.map((name, row) => [
        `~${name}`,
        ...PLACES.map((_, at) => (isTicked(row, at) ? 'x' : ''))
      ])
    );
  });

  it('is not made of a list with boxes in front of the texts', async () => {
    const { tables } = await repaired(({ left }) => {
      for (let row = 0; row < 8; row += 1) {
        left('x', 60, 700 - row * 18);
        left(`Der Antrag Nummer ${row + 1} liegt vor`, 80, 700 - row * 18);
      }
    });
    assert.equal(tables.length, 0);
  });
});

describe('coloured bands with several lines in each column', () => {
  const STARTS = [60, 250, 400];
  const placeOf = town => [
    `Wertstoffhof ${town}`,
    `Am Bahnhof ${town.length}`,
    `4830${town.length} ${town}`
  ];
  const HOURS = ['Montag 8 bis 12 Uhr', 'Freitag 9 bis 17 Uhr', 'Samstag 9 bis 12 Uhr'];
  const draw =
    ({ isInCells }) =>
    ({ left, area }) => {
      left('Höfe im Landkreis', 60, 800, { size: 16, isBold: true });
      ['Hof', 'Was er annimmt', 'Öffnungszeiten'].forEach((name, at) =>
        left(name, STARTS[at], 770, { isBold: true })
      );
      TOWNS.slice(0, 4).forEach((town, row) => {
        const y = 748 - row * 62;
        if (isInCells) {
          area(54, y - 38, 190, 52);
          area(244, y - 38, 150, 52);
          area(394, y - 38, 146, 52);
        } else area(54, y - 38, 486, 52);
        placeOf(town).forEach((text, at) => left(text, 60, y - at * 13, { isBold: !at }));
        ['Altpapier, Glas', 'Grünschnitt', 'Sperrmüll'].forEach((text, at) =>
          left(text, 250, y - at * 13)
        );
        HOURS.forEach((text, at) => left(text, 400, y - at * 13));
      });
    };
  for (const isInCells of [false, true]) {
    it(`are the rows of a table${isInCells ? ', drawn cell by cell' : ''}`, async () => {
      const { tables } = await repaired(draw({ isInCells }));
      assert.equal(tables.length, 1);
      const [[names, ...rows]] = tables;
      assert.deepEqual(names, ['*Hof', '*Was er annimmt', '*Öffnungszeiten']);
      assert.equal(rows.length, 4);
      rows.forEach((row, at) => {
        assert.equal(row[0], `~${placeOf(TOWNS[at]).join(' ')}`);
        assert.equal(row[2], HOURS.join(' '));
      });
    });
  }
});

describe('the title of a table', () => {
  it('in a cell over all columns is the head of none of them', async () => {
    const ENDS = [330, 420, 510];
    const { tables } = await repaired(({ left, right, middle, line }) => {
      middle('Gebührenordnung der Stadt Musterau', 288, 770, { isBold: true });
      left('Art', 60, 747, { isBold: true });
      ['2029', '2030', '2031'].forEach((year, at) => right(year, ENDS[at], 747, { isBold: true }));
      for (const y of [786, 762, 742]) line(56, y, 520, y);
      TOWNS.forEach((name, row) => {
        left(name, 60, 728 - row * 18);
        ENDS.forEach((x, at) => right(valueOf(row, at), x, 728 - row * 18));
        line(56, 723 - row * 18, 520, 723 - row * 18, 0.4);
      });
      [56, 250, 350, 440, 520].forEach((x, at) => line(x, 723 - 6 * 18, x, at % 4 ? 762 : 786));
    });
    assert.equal(tables.length, 1);
    assert.deepEqual(tables[0][0], ['*Art', '*2029', '*2030', '*2031']);
  });
});
