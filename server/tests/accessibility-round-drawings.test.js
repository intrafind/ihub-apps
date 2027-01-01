// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words along a circle, numbers on coloured pins, regions of several areas, arrows that end before
 * their box and texts that explain the parts of a chart: what the file proves about them is said, and
 * nothing of it is read in pieces.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import {
  curvedTextsIn,
  ringsOf,
  roundTable
} from '../services/documents/accessibility/engine/curvedTexts.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { wordsOf } from '../services/documents/accessibility/service/describePictures.js';
import { picturesOf } from '../services/documents/accessibility/service/pagePictures.js';

const PROSE = [
  'The office is open on every working day from eight in the morning',
  'and nobody has to wait for longer than a few minutes at the counter.'
];
const LIGHT = rgb(0.75, 0.8, 0.95);

async function pageOf(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, size = 9) => page.drawText(text, { x, y, size, font });
  /** Letter by letter along a circle; `isBelow`: in its lower half, with the feet outside. */
  const curve = (text, [x, y], radius, { size = 9, at = 90, isBelow = false } = {}) => {
    const way = isBelow ? 1 : -1;
    const turnOf = width => ((width / radius) * 180) / Math.PI;
    let angle = at - (way * turnOf(font.widthOfTextAtSize(text, size))) / 2;
    for (const letter of text) {
      const own = (angle * Math.PI) / 180;
      const place = { x: x + radius * Math.cos(own), y: y + radius * Math.sin(own) };
      const rotate = degrees(angle + way * 90);
      if (letter !== ' ') page.drawText(letter, { ...place, size, font, rotate });
      angle += way * turnOf(font.widthOfTextAtSize(letter, size));
    }
  };
  PROSE.forEach((line, at) => write(line, 60, 780 - 14 * at, 11));
  draw({ page, write, curve });
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const allOf = nodes => nodes.flatMap(node => [node, ...allOf(node.children || [])]);
const figuresOf = ({ plan }) => allOf(plan.children).filter(({ role }) => role === 'Figure');
const textOutside = ({ plan }) =>
  allOf(plan.children)
    .filter(({ role }) => role !== 'Figure')
    .map(({ text }) => text || '')
    .join(' ');

async function pictureOf(draw) {
  const bytes = await pageOf(draw);
  const repaired = await repairPdf(bytes);
  const figures = figuresOf(repaired);
  assert.equal(figures.length, 1, 'the drawing is one picture');
  const [picture] = await picturesOf(bytes, figures, repaired.plan, repaired.pages);
  const say = (more, language = 'en') =>
    wordsOf(
      {
        kind: 'content',
        description: 'What the office did.',
        unit: '',
        values: [],
        legend: [],
        places: [],
        others: [],
        boxes: [],
        north: 'none',
        sure: true,
        ...more
      },
      { ...picture, language }
    );
  return { picture, repaired, say };
}

const MIDDLE = [300, 520];
const PHASES = ['Start', 'Growth', 'Change'];
const SECTORS = ['Trade and industry', 'Information services', 'Technical planning'];
const COUNTS = [
  [2, 13, 0],
  [1, 3, 4],
  [0, 8, 5]
];

/** Three rings with a name each at the top, three parts below, and a number in every field. */
const rings =
  ({ counts = COUNTS, more = () => {} } = {}) =>
  tools => {
    const [x, y] = MIDDLE;
    [150, 120, 90, 60].forEach((size, at) =>
      tools.page.drawCircle({ x, y, size, color: at % 2 ? rgb(1, 1, 1) : LIGHT })
    );
    PHASES.forEach((name, at) =>
      tools.curve(name, MIDDLE, 52, { at: 210 + 60 * at, isBelow: true })
    );
    SECTORS.forEach((name, at) => tools.curve(name, MIDDLE, 72 + 30 * at));
    counts.forEach((own, ring) =>
      own.forEach((count, at) => {
        if (count !== null)
          tools.curve(String(count), MIDDLE, 78 + 30 * ring, { at: 210 + 60 * at, isBelow: true });
      })
    );
    more(tools);
  };

describe('words along a circle', () => {
  it('are whole words, and stay with their rings in one picture', async () => {
    const { picture, repaired } = await pictureOf(rings());
    const texts = picture.facts.labels.map(({ text }) => text);
    for (const name of [...PHASES, ...SECTORS]) assert.ok(texts.includes(name), name);
    assert.doesNotMatch(textOutside(repaired), /\d|Growth|Trade|plan/);
  });

  it('name each number of a round table, also those the answer leaves out', async () => {
    const { picture, say } = await pictureOf(rings());
    const fields = picture.facts.labels.filter(({ isInField }) => isInField);
    const found = fields.map(({ text, series, category }) => `${series}, ${category}: ${text}`);
    const wanted = SECTORS.flatMap((ring, row) =>
      PHASES.map((part, at) => `${ring}, ${part}: ${COUNTS[row][at]}`)
    );
    assert.deepEqual(found.sort(), wanted.sort());
    const value = { series: 'Trade', category: 'Growth', value: '13', from: 'label' };
    const { alt } = say({ kind: 'chart', values: [value] });
    assert.match(alt, /Trade and industry: (?:\w+ \d+(?:; )?){3}\. /);
    assert.match(alt, /Technical planning: .*Growth 8/);
    assert.doesNotMatch(alt, /missing/);
  });

  it('name no number when a field is empty', async () => {
    const counts = [COUNTS[0], [1, null, 4], COUNTS[2]];
    const { picture } = await pictureOf(rings({ counts }));
    assert.ok(picture.facts.labels.every(({ isInField }) => !isInField));
  });

  it('keep the unit of a number on their circle', async () => {
    const { picture } = await pictureOf(({ page, curve }) => {
      const [x, y] = MIDDLE;
      page.drawCircle({ x, y, size: 100, color: LIGHT });
      page.drawCircle({ x, y, size: 50, color: rgb(1, 1, 1) });
      curve('Own energy', MIDDLE, 75, { at: 150 });
      curve('35 %', MIDDLE, 75, { at: 90 });
      curve('45 %', MIDDLE, 75, { at: 30 });
    });
    const texts = picture.facts.labels.map(({ text }) => text);
    assert.deepEqual(texts.sort(), ['35 %', '45 %', 'Own energy']);
  });

  it('are none on a straight line, turned or not', () => {
    const letter = (char, x, y, turn) => {
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const text = { key: `${x},${y}`, fontSize: 10, matrix: [cos, sin, -sin, cos, x, y] };
      return { code: char.codePointAt(0), x, y, box: [x, y, x + 6, y + 8], text };
    };
    const line = turn =>
      [...'Main street'].map((char, at) =>
        letter(char, 100 + 6 * at * Math.cos(turn), 100 + 6 * at * Math.sin(turn), turn)
      );
    assert.deepEqual(curvedTextsIn(line(0)), []);
    assert.deepEqual(curvedTextsIn(line(0.6)), []);
    assert.equal(roundTable([]), null);
    assert.deepEqual(ringsOf([]), []);
  });
});
