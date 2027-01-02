// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Letters that a file draws a second time over the first ones are read once, nothing else gets
 * lost, and lines that stand over each other are never passed on without a word.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { dropDrawnAgain } from '../services/documents/accessibility/engine/structure/drawnAgain.js';
import { repaired } from './helpers/repairedPdf.js';

const LINES = [
  'Die Gemeinde prüft seit dem Frühjahr, ob der alte Platz am Fluss als Hafen und Markt für',
  'kleine Boote zu nutzen ist, und hat dazu alle Vereine im Ort zu einem Treffen eingeladen.',
  'Der Bericht liegt im Rathaus aus und steht bis zum Herbst auch auf der Seite der Stadt.'
];
const [, LINE] = LINES;
const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
const widthOf = (text, size = 10) => font.widthOfTextAtSize(text, size);
/** Where the letter number `at` of the line in the middle stands. */
const placeOf = at => 60 + widthOf(LINE.slice(0, at));

/** Three lines of a text; `draw` draws the one in the middle. */
const between = draw =>
  repaired(({ left }) => {
    left(LINES[0], 60, 700);
    draw(left);
    left(LINES[2], 60, 672);
  });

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
});

describe('what stands at another place', () => {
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
});
