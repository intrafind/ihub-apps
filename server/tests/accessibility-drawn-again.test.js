// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Letters that a file draws a second time over the first ones are read once, nothing else gets
 * lost, and lines that stand over each other are never passed on without a word.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { dropDrawnAgain } from '../services/documents/accessibility/engine/structure/drawnAgain.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const LINES = [
  'Die Gemeinde prüft seit dem Frühjahr, ob der alte Platz am Fluss als Hafen und Markt für',
  'kleine Boote zu nutzen ist, und hat dazu alle Vereine im Ort zu einem Treffen eingeladen.',
  'Der Bericht liegt im Rathaus aus und steht bis zum Herbst auch auf der Seite der Stadt.'
];
const [, LINE] = LINES;
const GREY = rgb(0.6, 0.6, 0.6);
const textIn = node =>
  (node.text ?? (node.children || []).map(textIn).join(' ')).replace(/\s+/g, ' ').trim();

async function repaired(pages) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const draw of pages) {
    const page = doc.addPage([595, 842]);
    draw((text, x, y, { size = 10, isBold = false, color = rgb(0, 0, 0) } = {}) =>
      page.drawText(text, { x, y, size, color, font: isBold ? bold : plain })
    );
  }
  const widthOf = (text, size = 10) => plain.widthOfTextAtSize(text, size);
  const { plan, report } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  return {
    widthOf,
    nodes: plan.children,
    text: plan.children.map(textIn).join(' '),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons)
  };
}

const { widthOf } = await repaired([write => write('a', 60, 700)]);
/** Where the letter number `at` of the line in the middle stands. */
const placeOf = at => 60 + widthOf(LINE.slice(0, at));

/** Three lines of a text; `draw` draws the one in the middle. */
const between = draw =>
  repaired([
    write => {
      write(LINES[0], 60, 700);
      draw(write);
      write(LINES[2], 60, 672);
    }
  ]);

describe('pieces of a line that are drawn again', () => {
  const pieces = {
    'a part of it from the middle of a word on': (write, shift) => {
      write(LINE, 60, 686);
      write(LINE.slice(9, 40), placeOf(9) + shift, 686);
    },
    'the part first and then the whole line': (write, shift) => {
      write(LINE.slice(9, 40), placeOf(9) + shift, 686);
      write(LINE, 60, 686);
    },
    'its end, which goes on behind it': (write, shift) => {
      write(LINE.slice(0, 45), 60, 686);
      write(LINE.slice(31), placeOf(31) + shift, 686);
    },
    'its start, drawn after the end': (write, shift) => {
      write(LINE.slice(30), placeOf(30), 686);
      write(LINE.slice(0, 46), 60 + shift, 686);
    },
    'three pieces over each other': (write, shift) => {
      write(LINE.slice(0, 46), 60, 686);
      write(LINE.slice(24, 46), placeOf(24) + shift, 686);
      write(LINE.slice(38), placeOf(38), 686);
    }
  };
  for (const [name, draw] of Object.entries(pieces)) {
    it(`are read once: ${name}`, async () => {
      for (const shift of [0, 2, -2, 5, -5]) {
        const { text, reasons } = await between(write => draw(write, shift));
        assert.equal(text, LINES.join(' '), `shift ${shift}`);
        assert.ok(!reasons.includes('silent-text'), `shift ${shift}`);
        assert.ok(!reasons.includes('unsure-order'), `shift ${shift}`);
      }
    });
  }

  it('are read once with a shadow', async () => {
    const { text } = await between(write => {
      write(LINE, 61, 685, { color: GREY });
      write(LINE, 60, 686);
    });
    assert.equal(text, LINES.join(' '));
  });

  it('are read once in bold made letter by letter', async () => {
    const { text } = await between(write =>
      [...LINE].forEach((letter, at) => {
        if (letter === ' ') return;
        write(letter, placeOf(at), 686);
        write(letter, placeOf(at) + 0.3, 686);
      })
    );
    assert.equal(text, LINES.join(' '));
  });
});

describe('what stands at another place', () => {
  it('stays, also when it says the same', async () => {
    const line = 'sehr sehr gut 100 100 11 111 und gut';
    const { text } = await between(write => {
      write(line, 60, 686);
      write('und gut', 60 + widthOf(`${line} `), 686);
    });
    assert.ok(text.includes(`${line} und gut`));
  });

  it('stays when two equal numbers stand half over each other', () => {
    const numberAt = (u0, key) =>
      [...'12,3'].map((char, at) => ({
        ...{ char, size: 10, turn: 0, base: 686, text: { key, color: [0, 0, 0] } },
        ...{ u0: u0 + 5 * at, u1: u0 + 5 * at + 4.5 }
      }));
    const leftOut = shift => {
      const glyphs = [...numberAt(200, 1), ...numberAt(200 + shift, 2)];
      dropDrawnAgain(glyphs);
      return glyphs.filter(({ isExtra }) => isExtra).length;
    };
    assert.equal(leftOut(4), 0);
    assert.equal(leftOut(1), 4);
  });

  it('is unsure where other letters stand over the line', async () => {
    const { text, reasons } = await between(write => {
      write(LINE, 60, 686);
      write('Ganz andere Worte stehen hier', 120, 686);
    });
    assert.ok(text.includes(LINE) && text.includes('Ganz andere Worte stehen hier'));
    assert.ok(reasons.includes('unsure-order'));
  });
});

describe('the names of the chapters at the top of each page', () => {
  it('are read as a whole row, also the one that is the title of a page', async () => {
    const names = ['Einleitung', 'Ziele', 'Personal', 'Finanzen', 'Ausblick'];
    const { nodes } = await repaired(
      names.map((title, page) => write => {
        names.forEach((name, at) => {
          const look = at === page ? { isBold: true } : { color: GREY };
          write(name, 60 + at * 95, 805, { size: 8, ...look });
        });
        write(title, 60, 740, { size: 18, isBold: true });
        for (let line = 0; line < 12; line += 1)
          write(
            `Im Teil ${page} steht, was die Stadt im Ort weiter pflegt ${line}.`,
            60,
            700 - line * 14
          );
      })
    );
    assert.equal(textIn(nodes[0]), names.join(' '));
  });
});
