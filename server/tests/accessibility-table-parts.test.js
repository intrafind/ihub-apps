// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts of a table: inner titles, heads that come back further down, the number of the page
 * below the last row, the days of a calendar, and short texts side by side that are no table.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const textIn = node =>
  (node.text ?? (node.children || []).map(textIn).join(' ')).replace(/\s+/g, ' ').trim();

/** A page drawn with a few helpers, repaired: its tables (`*` is a head, `<4>` four columns). */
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
      page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness })
  });
  const { plan, report } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  const cellOf = cell =>
    `${cell.role === 'TH' && cell.scope !== 'Row' ? '*' : ''}${cell.colSpan > 1 ? `<${cell.colSpan}>` : ''}${textIn(cell)}`;
  return {
    texts: nodes.filter(({ role }) => /^(?:P|H\d|LBody)$/.test(role)).map(textIn),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons),
    tables: nodes
      .filter(({ role }) => role === 'Table')
      .map(table =>
        allIn(table)
          .filter(({ role }) => role === 'TR')
          .map(({ children }) => children.map(cellOf))
      )
  };
}

const PROSE = [
  'Die Gemeinde hat im letzten Jahr viele Wege am Fluss erneuert und neue Bänke aufgestellt,',
  'damit alle Menschen dort auch an heißen Tagen gut sitzen und sich ausruhen können. Mehr',
  'dazu steht im Bericht des Bauamts, der im Rathaus ausliegt und auch im Netz zu finden ist.'
];
const KINDS = ['Wahlberechtigte', 'Wähler', 'Ungültige Stimmen', 'Gültige Stimmen'];
const PARTIES = ['Partei A', 'Partei B', 'Partei C', 'Partei D', 'Andere'];
const PLACES = [300, 370, 440, 510];
const RULES = [180, 232, 305, 375, 445];

/** Two elections below one row of heads, each under a title over the whole width. */
const elections =
  ({ gap, hasRules }) =>
  ({ left, right, middle, line }) => {
    left('Wahlen in der Stadt', 60, 790, { size: 14, isBold: true });
    left('Gegenstand', 60, 752);
    left('Einheit', 190, 752);
    ['Nord', 'Süd', 'West', 'Ost'].forEach((name, at) => right(name, PLACES[at], 752));
    line(56, 764, 514, 764);
    line(56, 746, 514, 746);
    if (hasRules) RULES.forEach(x => line(x, 746, x, 764));
    let y = 728;
    ['Landtagswahl 2029', 'Landtagswahl 2024'].forEach((title, part) => {
      middle(title, 285, y, { isBold: true });
      const top = y - 5;
      y -= 20;
      [...KINDS, ...PARTIES].forEach((name, row) => {
        left(name, 60, y);
        left('Anzahl', 190, y);
        PLACES.forEach((x, at) => right(4012 + row * 713 + at * 1291 + part * 97, x, y));
        y -= 13;
      });
      if (hasRules) RULES.forEach(x => line(x, y + 8, x, top));
      y -= gap;
    });
    line(56, y + gap, 514, y + gap);
  };

describe('inner titles', () => {
  for (const [name, look] of [
    ['a gap', { gap: 30 }],
    ['lines between the columns', { gap: 10, hasRules: true }]
  ]) {
    it(`keep one table with its heads, with ${name}`, async () => {
      const { tables } = await repaired(elections(look));
      assert.equal(tables.length, 1);
      const [rows] = tables;
      assert.deepEqual(rows[0], ['*Gegenstand', '*Einheit', '*Nord', '*Süd', '*West', '*Ost']);
      assert.equal(rows.length, 21);
      const titles = rows.filter(row => row.length === 1).map(([cell]) => cell);
      assert.deepEqual(
        titles.map(title => title.replaceAll('*', '')),
        ['<6>Landtagswahl 2029', '<6>Landtagswahl 2024']
      );
      assert.equal(rows.filter(row => row[1] === 'Anzahl').length, 18);
    });
  }
});

describe('a second part under its own title', () => {
  const MONTHS = ['2014 Februar', 'Mai', 'August', 'November'];

  it('keeps the heads and the names of its rows', async () => {
    const { tables } = await repaired(({ left, right, middle, line }) => {
      left('Werte der Gebäude', 60, 790, { size: 13, isBold: true });
      left('Jahr / Monat', 60, 752);
      right('Wert alt', 300, 752);
      right('Wert neu', 420, 752);
      for (const y of [764, 746, 600, 582, 406]) line(56, y, 424, y);
      for (let row = 0; row < 9; row += 1) {
        const y = 728 - row * 14;
        left(`${2001 + row} Dezember`, 60, y);
        right(`${(21.4 + row).toFixed(3)} DM`, 300, y);
        right(`${(18.2 + row).toFixed(3)} DM`, 420, y);
      }
      middle('Umstellung von Mark auf Euro', 240, 588);
      for (let row = 0; row < 12; row += 1) {
        const y = 560 - row * 14;
        left(MONTHS[row % 4], row % 4 ? 85 : 60, y);
        right(`${(10.4 + row / 9).toFixed(3)} EUR`, 300, y);
        right(`${(9.2 + row / 9).toFixed(3)} EUR`, 420, y);
      }
    });
    assert.equal(tables.length, 1);
    assert.deepEqual(tables[0][0], ['*Jahr / Monat', '*Wert alt', '*Wert neu']);
    assert.deepEqual(tables[0][10], ['<3>Umstellung von Mark auf Euro']);
    assert.deepEqual(tables[0].at(-1), ['November', '11.622 EUR', '10.422 EUR']);
  });
});

describe('the number of the page below a table', () => {
  const towns = ({ step, away }) =>
    function draw({ left, right, middle }) {
      left('Einwohner je Ortsteil', 60, 790, { size: 14, isBold: true });
      left('Ortsteil', 60, 760, { isBold: true });
      [300, 400, 500].forEach((x, at) => right(2029 + at, x, 760, { isBold: true }));
      let y = 742;
      for (let row = 0; row * step < 660; row += 1) {
        left(`${['Ahlen', 'Beckum', 'Greven', 'Hamm'][row % 4]}er Land`, 60, y);
        [300, 400, 500].forEach((x, at) => right(1204 + row * 37 + at * 311, x, y));
        y -= step;
      }
      middle('15', 295, y - away);
    };

  it('is no row of it', async () => {
    const { tables, texts } = await repaired(towns({ step: 12, away: 14 }));
    assert.equal(tables.length, 1);
    assert.ok(tables[0].every(row => row.length === 4 && row.every(Boolean)));
    assert.ok(!tables[0].flat().includes('15'));
    assert.ok(texts.every(text => text !== '15') || texts.at(-1) === '15');
  });
});

describe('a calendar', () => {
  const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];

  it('has a column for each day, also where the names close up', async () => {
    const { tables, reasons } = await repaired(({ left, middle }) => {
      left('März 2030', 60, 780, { size: 14, isBold: true });
      DAYS.forEach((name, at) => middle(name, 60 + 50 * (at + 0.5), 750, { size: 9.5 }));
      for (let day = 1; day <= 31; day += 1) {
        const at = day + 3;
        middle(day, 60 + 50 * ((at % 7) + 0.5), 730 - 16 * Math.floor(at / 7), { size: 9.5 });
      }
      PROSE.forEach((text, at) => left(text, 60, 500 - at * 12));
    });
    assert.equal(tables.length, 1);
    assert.deepEqual(
      tables[0][0],
      DAYS.map(name => `*${name}`)
    );
    assert.deepEqual(tables[0][1], ['', '', '', '', '1', '2', '3']);
    assert.deepEqual(tables[0][2], ['4', '5', '6', '7', '8', '9', '10']);
    assert.ok(!reasons.includes('unsure-table'));
  });
});

describe('texts side by side', () => {
  const CAPTIONS = [
    'Nutze Geräte ohne Risiko.',
    'Halte die Wege frei.',
    'Trage feste Schuhe.',
    'Melde jeden Schaden.',
    'Hebe Kisten zu zweit.',
    'Lies die Anleitung.',
    'Lösche das Licht.',
    'Schließe die Tür.',
    'Frage bei Zweifeln.'
  ];
  const prose = left => PROSE.forEach((text, at) => left(text, 60, 780 - at * 12));

  it('are no table when each is a sentence below a drawing', async () => {
    const { tables, texts } = await repaired(({ left }) => {
      prose(left);
      CAPTIONS.forEach((text, at) =>
        left(text, 60 + (at % 3) * 165, 600 - Math.floor(at / 3) * 120)
      );
    });
    assert.equal(tables.length, 0);
    assert.deepEqual(texts.slice(-9), CAPTIONS);
  });

  it('are no table in columns below bold lines, and are read one column after the other', async () => {
    const columns = [
      ['Alternativen prüfen:', 'Geeignete Leiter auswählen.', 'Nicht auf Stühle steigen.'],
      ['Zubehör nutzen:', 'Füße und Haken vorher prüfen.', 'Sie halten die Leiter fest.']
    ];
    const { tables, texts } = await repaired(({ left, line }) => {
      prose(left);
      for (const y of [615, 560, 505]) line(60, y, 540, y, 3);
      columns.forEach((lines, at) =>
        lines.forEach((text, row) => left(text, 60 + at * 250, 600 - row * 12, { isBold: !row }))
      );
    });
    assert.equal(tables.length, 0);
    const all = texts.join(' ');
    const places = columns.flat().map(text => all.indexOf(text));
    assert.ok(places.every((place, at) => place >= 0 && (!at || place > places[at - 1])));
  });

  it('stay a table in a drawn grid', async () => {
    const { tables } = await repaired(({ left, line }) => {
      prose(left);
      for (const x of [60, 210, 360, 510]) line(x, 560, x, 620);
      for (const y of [560, 590, 620]) line(60, y, 510, y);
      CAPTIONS.slice(0, 6).forEach((text, at) =>
        left(text, 64 + (at % 3) * 150, 600 - Math.floor(at / 3) * 30)
      );
    });
    assert.equal(tables.length, 1);
  });
});

describe('heads and letters drawn again', () => {
  const sheet =
    ({ isAgain, isDouble, names }) =>
    ({ left, right, line }) => {
      left('Bestand der Lager', 60, 790, { size: 14, isBold: true });
      let y = 756;
      const head = () => {
        line(56, y + 12, 514, y + 12);
        left('Lager', 60, y, { isBold: true });
        names.forEach((name, at) => right(name, 370 + at * 140, y, { isBold: true }));
        line(56, y - 5, 514, y - 5);
        y -= 20;
      };
      // A part of the first date, and then the whole date over it.
      if (isDouble) right('12.20', 370 - 11.12, 756, { isBold: true });
      head();
      ['Ahlen', 'Beckum', 'Greven', 'Hamm', 'Detmold', 'Freren'].forEach((name, row) => {
        if (isAgain && row === 3) {
          left('Werkstatt', 60, y, { isBold: true });
          names.forEach((name, at) => right(name, 370 + at * 140, y, { isBold: true }));
          y -= 15;
        }
        left(name, 60, y);
        names.forEach((_, at) => right(1204 + row * 37 + at * 311, 370 + at * 140, y));
        y -= 15;
      });
      line(56, y + 10, 514, y + 10);
    };

  it('are heads further down as well', async () => {
    const { tables } = await repaired(sheet({ isAgain: true, names: ['Preis je Stück'] }));
    const again = tables.flat().find(row => /Werkstatt/.test(row[0]));
    assert.deepEqual(again.slice(1), ['*Preis je Stück']);
  });

  it('are said once when only a part is drawn twice', async () => {
    const { tables } = await repaired(
      sheet({ isDouble: true, names: ['31.12.2030', '31.12.2029'] })
    );
    assert.deepEqual(tables[0][0], ['*Lager', '*31.12.2030', '*31.12.2029']);
  });
});
