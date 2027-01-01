// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text that stands on the page is heard: beside drawings with long lines, next to small signs, at
 * the head and the foot of pages, and in the heads of tables.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const textIn = node => node.text ?? (node.children || []).map(textIn).join(' ').trim();

/** What is read on pages drawn by `draws`, and what stands in pictures. */
async function readPages(...draws) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const draw of draws) {
    const page = doc.addPage([595, 842]);
    const left = (text, x, y, { size = 10, isBold = false } = {}) =>
      page.drawText(text, { x, y, size, font: isBold ? bold : plain });
    draw({
      left,
      right: (text, x, y) => left(text, x - plain.widthOfTextAtSize(text, 10), y),
      lines: (texts, x, y, step = 12) => texts.forEach((text, at) => left(text, x, y - at * step)),
      line: (x0, y0, x1, y1, thickness = 0.7) =>
        page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness }),
      curve: (path, x, y, color = rgb(0.1, 0.3, 0.6)) => page.drawSvgPath(path, { x, y, color }),
      ground: (x, y, width, height, color = rgb(0.8, 0.8, 0.9)) =>
        page.drawRectangle({ x, y, width, height, color })
    });
  }
  const { plan, report } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  const figures = nodes.filter(({ role }) => role === 'Figure');
  return {
    nodes,
    figures: figures.map(textIn).join('\n'),
    read: plan.children
      .filter(({ role }) => role !== 'Figure')
      .map(textIn)
      .join('\n')
      .replace(/[^\S\n]+/g, ' '),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons)
  };
}

/** Whether the parts come one after the other. */
function assertOrder(text, parts) {
  const places = parts.map(part => text.indexOf(part));
  assert.ok(
    places.every((place, at) => place >= 0 && (!at || place > places[at - 1])),
    `${parts.map((part, at) => `${part}: ${places[at]}`).join(', ')}\n${text}`
  );
}

const PROSE = [
  'Die Gemeinde hat im letzten Jahr viele Wege am Fluss erneuert und neue Bänke aufgestellt,',
  'damit alle Menschen dort auch an heißen Tagen gut sitzen und sich ausruhen können. Mehr',
  'dazu steht im Bericht des Bauamts, der im Rathaus ausliegt und auch im Netz zu finden ist.'
];
/** A leaf with curved edges, 40 by 40. */
const LEAF = 'M 0 20 C 0 5 15 0 20 0 C 35 5 40 15 40 20 C 40 35 25 40 20 40 C 5 35 0 30 0 20 Z';
const SMALL = 'M 0 6 C 0 2 4 0 6 0 C 10 2 12 4 12 6 C 12 10 8 12 6 12 C 2 10 0 8 0 6 Z';
const NUMBERS = ['1.204', '2.318', '3.421', '4.507', '5.612', '6.733'];

describe('text beside a drawing', () => {
  it('reads what stands on both sides of an emblem between two long lines', async () => {
    const { read, figures } = await readPages(({ lines, line, curve, left }) => {
      lines(PROSE, 60, 760);
      line(40, 200, 555, 200);
      line(40, 180, 555, 180);
      curve(LEAF, 278, 210);
      for (let at = 0; at < 6; at += 1)
        curve(SMALL, 280 + (at % 3) * 11, 206 - at * 4, rgb(0.9, 0.1 * at, 0.1));
      left('Mo - Fr 8 bis 12 Uhr', 50, 186);
      left('Samstag 9 bis 11 Uhr', 340, 186);
    });
    assert.match(read, /Mo - Fr 8 bis 12 Uhr/);
    assert.match(read, /Samstag 9 bis 11 Uhr/);
    assert.doesNotMatch(figures, /Uhr/);
  });

  it('leaves the bars of a chart between their help lines together', async () => {
    const { nodes } = await readPages(({ lines, line, ground, left, right }) => {
      lines(PROSE, 60, 760);
      for (let at = 0; at < 6; at += 1) line(100 + at * 40, 480, 100 + at * 40, 640, 0.4);
      ['2019', '2021', '2023', '2025'].forEach((year, at) => {
        ground(100, 600 - at * 36, 190 - at * 30, 22, rgb(0.2, 0.4, 0.7));
        left(year, 70, 606 - at * 36, { size: 8 });
        right(NUMBERS[at], 350, 606 - at * 36);
      });
    });
    assert.equal(nodes.filter(({ role }) => role === 'Figure').length, 1);
  });

  it('reads the words that signs stand beside', async () => {
    const { read } = await readPages(({ lines, curve, left }) => {
      lines(PROSE, 60, 760);
      left('Sprachen', 60, 640, { size: 12, isBold: true });
      ['Deutsch', 'Englisch', 'Polnisch'].forEach((name, at) => {
        left(name, 60, 616 - at * 20);
        for (let step = 0; step < 6; step += 1)
          curve(SMALL, 104 + step, 626 - at * 20 - step / 2, rgb(0.1 * step, 0.1, 0.1));
      });
    });
    assertOrder(read, ['Sprachen', 'Deutsch', 'Englisch', 'Polnisch']);
  });

  it('keeps the shares around a small circle with it', async () => {
    const { figures } = await readPages(({ lines, curve, left }) => {
      lines(PROSE, 60, 760);
      curve(LEAF, 200, 640);
      curve('M 20 20 L 20 0 C 35 5 40 15 40 20 Z', 200, 640, rgb(0.9, 0.5, 0.1));
      curve('M 20 20 L 40 20 C 40 35 25 40 20 40 Z', 200, 640, rgb(0.1, 0.6, 0.2));
      for (let at = 0; at < 3; at += 1)
        curve(SMALL, 208 + at * 4, 626 - at, rgb(0.9, 0.9, 0.3 * at));
      left('25,5 %', 236, 634, { size: 9 });
      left('26,5 %', 238, 600, { size: 9 });
      left('48,0 %', 170, 618, { size: 9 });
    });
    assert.match(figures, /25,5 %/);
    assert.match(figures, /48,0 %/);
  });
});

describe('text at the edges of pages', () => {
  it('reads the unit at the top of each page with a table', async () => {
    const page =
      number =>
      ({ left, right, line, lines }) => {
        left('- in EUR -', 270, 800);
        for (let row = 0; row <= 7; row += 1) line(60, 780 - row * 18, 500, 780 - row * 18);
        for (const x of [60, 220, 360, 500]) line(x, 654, x, 780);
        ['Bereich', 'Plan', 'Ergebnis'].forEach((name, at) =>
          left(name, [64, 224, 364][at], 768, { isBold: true })
        );
        ['Schulen', 'Straßen', 'Parks', 'Kultur', 'Sport', 'Wasser'].forEach((name, row) => {
          left(`${name} ${number}`, 64, 750 - row * 18);
          right(NUMBERS[row], 350, 750 - row * 18);
          right(NUMBERS[(row + number) % 6], 490, 750 - row * 18);
        });
        lines(PROSE, 60, 600);
        left(String(number), 300, 40);
      };
    const { read } = await readPages(page(1), page(2), page(3), page(4));
    assert.equal(read.match(/in EUR/g)?.length, 4);
  });

  it('reads the foot of a page after the line to sign on', async () => {
    const page =
      number =>
      ({ left, lines, line }) => {
        for (let at = 0; at < 4 + number; at += 1) lines(PROSE, 60, 780 - at * 50);
        if (number === 1) {
          line(60, 84, 200, 84);
          line(330, 84, 500, 84);
          left('Ort und Datum', 60, 72);
          left('Unterschrift der Leitung', 330, 70);
          left('und Siegel der Gemeinde', 330, 58);
        }
        left('Satzung über die Wege am Fluss', 60, 40, { size: 8 });
        left(`Seite ${number}`, 480, 40, { size: 8 });
      };
    const { read } = await readPages(page(1), page(2), page(3));
    const foot = read.lastIndexOf('Satzung über die Wege');
    assert.ok(foot < 0 || foot > read.indexOf('Unterschrift der Leitung'), read);
    assert.match(read, /Ort und Datum/);
  });
});

describe('names that belong to something', () => {
  it('reads the number of a figure and its title as one line', async () => {
    const { read } = await readPages(({ left, lines, curve }) => {
      lines(PROSE, 60, 780);
      curve(LEAF, 250, 700);
      curve(SMALL, 262, 690, rgb(0.9, 0.7, 0.1));
      left('Quelle: Amt für Wege, 2025', 125, 640, { size: 8 });
      left('Abb. 3.5', 60, 626);
      left('Blätter der Bäume am neuen Weg', 125, 626);
      lines(PROSE, 60, 590);
    });
    assert.match(read, /Abb\. 3\.5 Blätter der Bäume/);
    assert.match(read, /Quelle: Amt für Wege/);
  });

  it('reads the head between two lines above rows that go on over the pages', async () => {
    const page =
      number =>
      ({ left, right, line, lines }) => {
        line(50, 800, 545, 800);
        lines(['Lfd.', 'Nr.'], 54, 780);
        lines(['Ab-', 'fall-', 'art'], 90, 786);
        left('Bezeichnung', 140, 774);
        left('Gesamt', 400, 774);
        left('Anteil', 490, 774);
        line(50, 754, 545, 754);
        const count = number === 3 ? 1 : 34;
        for (let row = 0; row < count; row += 1) {
          const own = (number - 1) * 34 + row + 1;
          left(String(own), 54, 740 - row * 18);
          left(String(1000 + own * 7), 90, 740 - row * 18);
          left(`Stoffe aus Werk ${own}`, 140, 740 - row * 18);
          right(NUMBERS[row % 6], 434, 740 - row * 18);
          right(String((own * 13) % 97), 520, 740 - row * 18);
        }
        if (number === 3) lines(PROSE, 60, 640);
      };
    const { read, reasons } = await readPages(page(1), page(2), page(3));
    assert.match(read, /Bezeichnung/);
    assert.ok(!reasons.includes('silent-text'));
  });
});
