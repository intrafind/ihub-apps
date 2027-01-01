// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Signs that are drawn and not written: crosses in boxes, bars over names, fields nobody tagged. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { placeInCells } from '../services/documents/accessibility/engine/fieldsInCells.js';
import { putSignsIn } from '../services/documents/accessibility/engine/signsInOld.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];

async function planOf(draw) {
  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const left = (text, x, y, size = 10) => page.drawText(text, { x, y, size, font: normal });
  const line = (x0, y0, x1, y1) =>
    page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7 });
  const box = (x, y, isTicked) => {
    page.drawRectangle({
      x,
      y,
      width: 9,
      height: 9,
      borderWidth: 0.7,
      borderColor: rgb(0, 0, 0)
    });
    if (!isTicked) return;
    line(x + 1, y + 1, x + 8, y + 8);
    line(x + 1, y + 8, x + 8, y + 1);
  };
  const bar = (x, y, width) => page.drawRectangle({ x, y, width, height: 12, color: rgb(0, 0, 0) });
  await draw({ left, line, box, bar });
  const { plan, reading } = await repairPdf(await doc.save(), {
    fileName: 'test.pdf',
    language: 'de-DE'
  });
  const nodes = plan.children.flatMap(allIn);
  return {
    nodes,
    words: reading
      .map(({ text }) => text)
      .join(' ')
      .replace(/\s+/g, ' ')
  };
}

describe('boxes to tick that are drawn', () => {
  const ask = ({ left, box }, more = () => {}) => {
    left('Die Anlage ist neu:', 60, 700);
    box(200, 699, true);
    left('ja', 214, 700);
    box(260, 699, false);
    left('nein', 274, 700);
    more();
    left('Die Angaben sind nach bestem Wissen gemacht und werden geprüft.', 60, 660);
  };

  it('says which answer is ticked, where it stands', async () => {
    const { nodes, words } = await planOf(tools => ask(tools));
    const said = nodes.filter(({ isSign }) => isSign).map(({ actualText }) => actualText.trim());
    assert.deepEqual(said, ['angekreuzt:', 'nicht angekreuzt:']);
    assert.match(words, /neu: angekreuzt: ja nicht angekreuzt: nein/);
  });

  it('reads questions with their boxes in two columns from the top to the end', async () => {
    const { words } = await planOf(({ left, box }) => {
      for (const [column, x] of [60, 320].entries()) {
        for (let no = 1; no < 5; no += 1) {
          const y = 760 - 70 * no;
          const name = `${'AB'[column]}${no}`;
          left(`${name} Die Daten werden an andere Stellen`, x, y);
          left('weitergegeben und dort verarbeitet', x, y - 12);
          box(x, y - 36, no % 2 === 0);
          left('Ja', x + 14, y - 35);
          box(x + 60, y - 36, no % 2 === 1);
          left('Nein', x + 74, y - 35);
        }
      }
    });
    assert.equal(words.match(/[AB]\d/g).join(' '), 'A1 A2 A3 A4 B1 B2 B3 B4');
    assert.match(words, /A2 .{60,90} angekreuzt: Ja nicht angekreuzt: Nein A3/);
  });

  it('leaves squares without a word beside them alone', async () => {
    const { nodes } = await planOf(({ left, box }) => {
      left('Ein Muster aus Feldern steht unter diesem Text.', 60, 700);
      for (let at = 0; at < 6; at += 1) box(200 + 40 * at, 600, at % 2 === 0);
    });
    assert.equal(nodes.filter(({ isSign }) => isSign).length, 0);
  });
});

describe('names over their values', () => {
  it('puts each value behind its name', async () => {
    const { words } = await planOf(({ left }) => {
      left('Der Antrag wird mit diesen Angaben gestellt und danach geprüft.', 60, 720);
      left('Produkt:', 60, 680);
      left('Betrag (EUR):', 260, 680);
      left('160102', 60, 666);
      left('36.000', 260, 666);
      left('Die Mittel stehen im Haushalt des kommenden Jahres bereit.', 60, 630);
    });
    assert.match(words, /Produkt: 160102 Betrag \(EUR\): 36\.000/);
  });
});

describe('names that are blacked out', () => {
  const grid = ({ line }, x, top, rows) => {
    for (let row = 0; row <= rows; row += 1) line(x, top - 18 * row, x + 220, top - 18 * row);
    for (const at of [0, 160, 220]) line(x + at, top, x + at, top - 18 * rows);
  };
  const widths = [60, 95, 110, 72, 84, 101, 66, 90];

  it('says each of them, and goes on with the table in the next column', async () => {
    const { nodes } = await planOf(tools => {
      const { left, bar } = tools;
      for (let at = 0; at < 42; at += 1)
        left('Der Rat der Stadt wurde im Herbst neu gewählt', 60, 770 - 13 * at);
      left('Gewählt sind in diesem Bezirk:', 60, 180);
      grid(tools, 60, 168, 4);
      left('Name', 64, 155);
      left('Platz', 224, 155);
      for (let row = 1; row < 4; row += 1) {
        bar(64, 153 - 18 * row, widths[row]);
        bar(272, 153 - 18 * row, 6);
      }
      grid(tools, 320, 780, 5);
      for (let row = 0; row < 5; row += 1) {
        bar(324, 765 - 18 * row, widths[row + 3]);
        bar(532, 765 - 18 * row, 6);
      }
      for (let at = 0; at < 40; at += 1)
        left('und die Liste wurde am Freitag bekannt gemacht', 320, 660 - 13 * at);
    });
    const tables = nodes.filter(({ role }) => role === 'Table');
    assert.equal(tables.length, 1);
    const rows = allIn(tables[0]).filter(({ role }) => role === 'TR');
    assert.equal(rows.length, 9);
    const signs = nodes.filter(({ isSign }) => isSign);
    assert.equal(signs.length, 16);
    assert.ok(signs.every(({ text }) => text === 'geschwärzt'));
  });

  it('leaves the bars of a chart alone', async () => {
    const { nodes } = await planOf(({ left, bar }) => {
      left('Die Zahl der Gäste nach Monaten', 60, 720);
      ['Januar', 'Februar', 'März', 'April'].forEach((month, at) => {
        left(month, 60, 690 - 20 * at);
        bar(120, 688 - 20 * at, widths[at]);
      });
    });
    assert.equal(nodes.filter(({ isSign }) => isSign).length, 0);
  });
});

describe('a structure of the author', () => {
  const text = key => ({ content: [{ page: 0, keys: [key] }] });
  const sign = key => ({ role: 'Span', isSign: true, actualText: 'geschwärzt ', ...text(key) });
  const row = (...children) => ({ role: 'TR', children });
  const cell = child => ({ role: 'TD', children: child ? [child] : [] });
  const keysOf = nodes =>
    new Map(
      nodes
        .flatMap(allIn)
        .flatMap(node =>
          (node.content || []).flatMap(({ keys }) => keys.map(key => [`0:${key}`, node]))
        )
    );

  it('gets the rows it has left empty, and those it does not have', () => {
    const names = () => row({ role: 'TH', ...text('a') }, { role: 'TH', ...text('b') });
    const children = [
      { role: 'Table', children: [names(), row(cell(), cell())] },
      { role: 'P', ...text('z') }
    ];
    const old = { children, keys: keysOf(children) };
    const plan = {
      children: [
        {
          role: 'Table',
          children: [
            names(),
            row(cell(sign('p1')), cell(sign('p2'))),
            row(cell(sign('p3')), cell(sign('p4')))
          ]
        },
        { role: 'P', ...text('z') }
      ]
    };
    assert.deepEqual(putSignsIn(plan, old), []);
    const rows = allIn(children[0]).filter(({ role }) => role === 'TR');
    assert.equal(rows.length, 3);
    assert.deepEqual(
      allIn(children[0])
        .filter(({ isSign }) => isSign)
        .map(({ content }) => content[0].keys[0]),
      ['p1', 'p2', 'p3', 'p4']
    );
  });

  it('gets the signs in a line with the same words', () => {
    const children = [
      { role: 'P', ...text('a') },
      { role: 'P', ...text('b') }
    ];
    const old = { children, keys: keysOf(children) };
    const line = [sign('p1'), { role: 'Span', ...text('a') }];
    assert.deepEqual(putSignsIn({ children: [{ role: 'P', children: line }] }, old), []);
    assert.deepEqual(children[0].children, line);
  });

  it('tells of a sign that has no place in it', () => {
    const children = [{ role: 'P', content: [{ page: 0, keys: ['a', 'b'] }] }];
    const old = { children, keys: keysOf(children) };
    const plan = {
      children: [{ role: 'P', children: [sign('p1'), { role: 'Span', ...text('a') }] }]
    };
    assert.deepEqual(putSignsIn(plan, old), [0]);
    assert.equal(
      allIn(plan.children[0]).some(({ isSign }) => isSign),
      false
    );
  });

  it('gets a forgotten field into the empty cell of its row', () => {
    const characters = [
      { key: 'a', box: [50, 700, 90, 710] },
      { key: 'b', box: [50, 680, 90, 690] }
    ].map(({ key, box }) => ({ box, code: 65, text: { key } }));
    const annotations = [
      { index: 0, subtype: 'Widget', box: [300, 700, 310, 710] },
      { index: 1, subtype: 'Widget', box: [300, 680, 310, 690] }
    ];
    const field = { role: 'Form', content: [{ page: 0, annotation: 1 }] };
    const first = row({ role: 'TH', ...text('a') }, cell());
    const children = [
      { role: 'Table', children: [first, row({ role: 'TH', ...text('b') }, cell(field))] }
    ];
    placeInCells({ children }, [{ index: 0, characters, annotations }]);
    assert.deepEqual(first.children[1].children[0].content, [{ page: 0, annotation: 0 }]);
  });
});
