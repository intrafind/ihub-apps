// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Lines whose letters are drawn as shapes: they are found, stand in their place, are read by
 * recognition when it is sure, and never go missing without a word.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { openPdf, readDocument } from '../services/documents/accessibility/engine/readDocument.js';
import { planStructure } from '../services/documents/accessibility/engine/planStructure.js';
import { withoutSaid } from '../services/documents/accessibility/engine/outlinedText.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Letters of 100 by up to 80 units, downwards from their upper left corner. */
const LETTERS = {
  E: [60, 'M0 0H60V15H18V42H52V57H18V85H60V100H0Z'],
  F: [56, 'M0 0H56V15H18V42H48V57H18V100H0Z'],
  H: [70, 'M0 0H18V42H52V0H70V100H52V57H18V100H0Z'],
  I: [18, 'M0 0H18V100H0Z'],
  L: [54, 'M0 0H18V85H54V100H0Z'],
  O: [80, 'M40 0C62 0 80 22 80 50C80 78 62 100 40 100C18 100 0 78 0 50C0 22 18 0 40 0Z'],
  S: [58, 'M58 0H0V57H40V85H0V100H58V42H18V15H58Z'],
  T: [64, 'M0 0H64V15H41V100H23V15H0Z']
};

/** Draws words as shapes, `y` is their base line. Returns the box of each word. */
function drawLetters(page, text, x, y, size) {
  const scale = size / 100;
  let at = x;
  return text.split(' ').map(word => {
    const from = at;
    for (const sign of word) {
      const [width, path] = LETTERS[sign];
      page.drawSvgPath(path, { x: at, y: y + size, scale, color: rgb(0, 0, 0) });
      at += (width + 14) * scale;
    }
    const box = [from, y, at - 14 * scale, y + size];
    at += 30 * scale;
    return { text: word, box };
  });
}

const PROSE = [
  'The office is open on every working day from eight',
  'until noon and in the afternoon by appointment only',
  'because most of the visitors come in the morning and',
  'the staff needs time to look through the applications'
];

async function made(draw, pages = 1) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const picture = await doc.embedPng(PIXEL);
  for (let index = 0; index < pages; index += 1) {
    const page = doc.addPage([595, 842]);
    const write = (text, x, y, size = 11) => page.drawText(text, { x, y, size, font });
    await draw({ doc, page, write, picture, index });
  }
  return doc.save();
}

const writeProse = (write, top) => PROSE.forEach((line, at) => write(line, 60, top - at * 14));
const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children || [])]);
const figuresOf = ({ children }) => flat(children).filter(({ role }) => role === 'Figure');

async function planOf(draw, pages) {
  const { doc, bytes } = await openPdf(await made(draw, pages));
  return planStructure(await readDocument(bytes, doc), { doc });
}
const reasonsOf = ({ pages }) => pages.map(({ reasons }) => reasons.join());

describe('letters that are drawn as shapes', () => {
  it('are one figure in their place, and the page is flagged', async () => {
    const plan = await planOf(({ page, write }) => {
      writeProse(write, 760);
      drawLetters(page, 'THE HOTEL IS', 60, 660, 14);
      drawLetters(page, 'LEFT OF IT', 60, 638, 14);
      writeProse(write, 600);
    });
    assert.deepEqual(
      plan.children.map(({ role }) => role),
      ['P', 'Figure', 'P']
    );
    assert.deepEqual(reasonsOf(plan), ['outlined-text']);
    assert.equal(plan.outlined.length, 2);
    assert.equal(plan.outlined[0].block, plan.outlined[1].block);
    assert.equal(plan.outlined[0].letters, 10);
  });

  it('are found in one path for a whole line', async () => {
    const plan = await planOf(({ page, write }) => {
      let at = 0;
      const path = [...'SOLOTITEL'.replaceAll('I', 'H')].map(sign => {
        const [width, own] = LETTERS[sign];
        const from = at;
        at += width + 14;
        // Moves a letter to the right: every number after M, H or C is a place.
        return own.replace(/([MHC])([\d. ]+)|(V[\d.]+)/g, (all, name, numbers) => {
          if (!name) return all;
          const moved = numbers.split(' ').map((value, no) => (no % 2 ? value : +value + from));
          return `${name}${moved.join(' ')}`;
        });
      });
      page.drawSvgPath(path.join(''), { x: 60, y: 700, scale: 0.2, color: rgb(0, 0, 0) });
      writeProse(write, 640);
    });
    assert.deepEqual(reasonsOf(plan), ['outlined-text']);
    assert.equal(figuresOf(plan).length, 1);
  });

  it('are one figure with the emblem of a logo beside them', async () => {
    const plan = await planOf(({ page, write }) => {
      page.drawCircle({ x: 80, y: 760, size: 20, color: rgb(0.8, 0.1, 0.1) });
      page.drawCircle({ x: 92, y: 752, size: 12, color: rgb(0.1, 0.1, 0.8) });
      drawLetters(page, 'HOTEL', 112, 752, 16);
      writeProse(write, 680);
    });
    assert.equal(figuresOf(plan).length, 1);
  });

  it('are no icons, signs of a list, or patterns', async () => {
    const plan = await planOf(({ page, write, picture }) => {
      for (let at = 0; at < 6; at += 1) {
        page.drawCircle({ x: 64, y: 754 - at * 16, size: 2, color: rgb(0, 0, 0) });
        write(`entry ${PROSE[at % 4]}`, 76, 750 - at * 16);
        page.drawImage(picture, { x: 60 + at * 60, y: 600, width: 20, height: 20 });
      }
      for (let row = 0; row < 5; row += 1) {
        for (let at = 0; at < 20; at += 1) {
          page.drawCircle({
            x: 80 + at * 14,
            y: 500 - row * 14,
            size: 4,
            color: rgb(0.7, 0.7, 0.9)
          });
        }
      }
      writeProse(write, 400);
    });
    assert.deepEqual(reasonsOf(plan), ['']);
  });
});

describe('a title in pieces', () => {
  const drawPieces = (page, picture, pieces) => {
    for (const [x, y, width, height] of pieces) page.drawImage(picture, { x, y, width, height });
  };

  it('is one figure when it was cut into pictures', async () => {
    const plan = await planOf(({ page, write, picture }) => {
      drawPieces(page, picture, [
        [60, 740, 90, 40],
        [152, 740, 110, 40],
        [264, 740, 80, 40],
        [60, 695, 120, 40],
        [183, 695, 90, 40]
      ]);
      writeProse(write, 660);
    });
    assert.equal(figuresOf(plan).length, 1);
  });

  it('is flagged when only a part of it is text', async () => {
    const plan = await planOf(({ page, write, picture }) => {
      drawPieces(page, picture, [
        [60, 740, 90, 28],
        [156, 740, 110, 28]
      ]);
      write('of the town', 275, 745, 26);
      writeProse(write, 700);
    });
    assert.deepEqual(reasonsOf(plan), ['outlined-text']);
    assert.equal(figuresOf(plan).length, 1);
  });

  it('is no row of icons or photos', async () => {
    for (const [step, side] of [
      [120, 30],
      [34, 30],
      [66, 60]
    ]) {
      const plan = await planOf(({ page, write, picture }) => {
        drawPieces(
          page,
          picture,
          [0, 1, 2].map(at => [60 + at * step, 700, side, side])
        );
        writeProse(write, 660);
      });
      assert.equal(figuresOf(plan).length, 3);
    }
  });
});

describe('recognition of letters that are drawn as shapes', () => {
  /** Reads the words it is told, and notes what it was asked for. */
  async function repaired({ confidence = () => 95, prepare = () => {}, options = {} } = {}) {
    const words = [];
    const bytes = await made(({ doc, page, write }) => {
      writeProse(write, 760);
      words.push(...drawLetters(page, 'THE HOTEL IS LEFT', 60, 660, 14));
      writeProse(write, 620);
      prepare({ doc, page });
    });
    const calls = [];
    const readScan = async request => {
      calls.push(request);
      const lines = [
        { words: words.map(({ text, box }) => ({ text, box, confidence: confidence(text) })) }
      ];
      return { lines, turn: 0 };
    };
    const result = await repairPdf(bytes, { fontProgram, readScan, ...options });
    return { ...result, calls };
  }
  const saidIn = ({ plan }) =>
    flat(plan.children)
      .flatMap(({ text }) => (text ? [text] : []))
      .join(' ');
  const flagsOf = ({ report }) => report.needsPerson.flatMap(({ reasons }) => reasons);

  it('reads only the strip, and puts the words into their place', async () => {
    const result = await repaired();
    assert.equal(result.calls.length, 1);
    assert.ok(result.calls[0].part.top - result.calls[0].part.bottom < 120);
    const said = saidIn(result);
    assert.ok(said.indexOf('THE HOTEL IS LEFT') > said.indexOf('the staff needs'), said);
    assert.ok(said.lastIndexOf('The office') > said.indexOf('HOTEL'), said);
    assert.ok(flagsOf(result).includes('read-from-scan'));
    assert.ok(!flagsOf(result).includes('outlined-text'));
  });

  it('keeps the figure and the flag when a word is not sure, or nobody can read', async () => {
    const unsure = await repaired({ confidence: text => (text === 'HOTEL' ? 40 : 95) });
    const unread = await repaired({ options: { readScan: undefined } });
    for (const result of [unsure, unread]) {
      assert.ok(!saidIn(result).includes('HOTEL'));
      assert.ok(flagsOf(result).includes('outlined-text'));
      assert.equal(figuresOf(result.plan).length, 1);
    }
  });

  it('leaves alone what the author has said', () => {
    const plan = keys => ({
      pages: [{ reasons: ['unsure-order', 'outlined-text'] }],
      outlined: keys.map(key => ({ page: 0, keys: [key] }))
    });
    const old = { keys: new Map([['0:4', { alt: 'Hotel at the Left Bank, logo' }]]) };
    const [said, open] = [plan([4]), plan([4, 7])];
    withoutSaid(said, old);
    withoutSaid(open, old);
    assert.deepEqual(said.pages[0].reasons, ['unsure-order']);
    assert.deepEqual(open.pages[0].reasons, ['unsure-order', 'outlined-text']);
    assert.equal(open.outlined.length, 1);
  });
});
