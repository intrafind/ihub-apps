// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Lines whose letters are drawn as shapes: they are found, stand in their place, are read by
 * recognition when it is sure, and never go missing without a word.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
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
