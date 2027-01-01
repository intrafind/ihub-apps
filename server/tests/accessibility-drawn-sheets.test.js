// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Sheets of a drawing program: their paragraphs and title block are text, not part of a picture. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setTextRenderingMode,
  StandardFonts,
  TextRenderingMode
} from 'pdf-lib';
import { withTracedText } from '../services/documents/accessibility/engine/tracedText.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const textOf = node => node.text || (node.children || []).map(textOf).join(' ');
const allOf = nodes => nodes.flatMap(node => [node, ...allOf(node.children || [])]);

/** A page whose letters are drawn as shapes, with the text over them that nobody sees. */
async function sheet(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([1200, 800]);
  const write = (text, x, y, size = 10) => {
    page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
    page.drawText(text, { x, y, size, font });
    page.pushOperators(popGraphicsState());
    let at = x;
    for (const sign of text) {
      const wide = font.widthOfTextAtSize(sign, size);
      if (sign !== ' ') {
        // An L of two strokes for every letter: only its place counts.
        const [w, h] = [0.8 * wide, 0.7 * size];
        const path = `M0 0H${0.2 * w}V${0.8 * h}H${w}V${h}H0Z`;
        page.drawSvgPath(path, { x: at, y: y + h, color: rgb(0, 0, 0) });
      }
      at += wide;
    }
  };
  const rule = (x, y, width, height) =>
    page.drawRectangle({ x, y, width, height, color: rgb(0, 0, 0) });
  /** Many crossing curves, as the trunk of a tree. */
  const sketch = (x, y, width, height, count = 60) => {
    for (let at = 0; at < count; at += 1) {
      const from = (at / count) * 0.8 * width;
      const low = (0.5 + 0.4 * Math.sin(at)) * height;
      page.drawSvgPath(
        `M0 0C10 ${low} 20 -${0.6 * (height - low)} ${(0.1 + 0.02 * (at % 6)) * width} 5`,
        {
          x: x + from,
          y: y + low,
          borderColor: rgb(0.5, 0.3, 0),
          borderWidth: 1
        }
      );
    }
  };
  draw({ page, write, rule, sketch });
  return repairPdf(await doc.save(), { fileName: 'sheet.pdf' });
}

const PARAGRAPH = [
  'The trunks are fixed with posts of wood that are driven into',
  'the ground on both sides, and with a rope of coconut fibre',
  'that is laid around them several times before it is tied up.'
];

describe('a sheet whose letters are drawn', () => {
  it('reads the text that lies over them, beside the sketch', async () => {
    const { plan } = await sheet(({ write, sketch }) => {
      PARAGRAPH.forEach((line, at) => write(line, 60, 700 - 13 * at));
      sketch(60, 480, 300, 120);
    });
    const figures = allOf(plan.children).filter(({ role }) => role === 'Figure');
    assert.equal(figures.length, 1);
    assert.ok(!textOf(figures[0]).includes('trunks'));
    const read = plan.children
      .filter(({ role }) => role !== 'Figure')
      .map(textOf)
      .join(' ');
    for (const line of PARAGRAPH) assert.ok(read.includes(line), line);
  });

  it('keeps the title block as text beside the drawn emblem in it', async () => {
    const { plan } = await sheet(({ write, rule, sketch }) => {
      PARAGRAPH.forEach((line, at) => write(line, 60, 700 - 13 * at));
      for (const y of [100, 140, 180, 220, 260, 340]) rule(700, y, 400, 1.5);
      for (const x of [700, 900, 1098.5]) rule(x, 100, 1.5, 241.5);
      ['Checked by', 'Drawn by', 'Scale of the plan', 'Number of the sheet'].forEach((name, at) => {
        write(name, 710, 115 + 40 * at);
        write('Office for rivers', 910, 115 + 40 * at);
      });
      write('Plan of the trunks', 710, 300);
      sketch(905, 265, 180, 70);
    });
    const figures = allOf(plan.children).filter(({ role }) => role === 'Figure');
    for (const figure of figures) assert.doesNotMatch(textOf(figure), /\p{L}{3}/u);
    const read = allOf(plan.children)
      .map(({ text = '' }) => text)
      .join(' ');
    for (const words of ['Checked by', 'Scale of the plan', 'Plan of the trunks'])
      assert.ok(read.includes(words), words);
  });
});

describe('text that nobody sees', () => {
  const pageOf = ({ drawn, hasPicture = false }) => {
    const text = { key: '1', isInvisible: true };
    const characters = [...'abcdefghijklmnopqrstuvwxyz'].map((sign, at) => ({
      code: sign.charCodeAt(0),
      box: [10 * at, 0, 10 * at + 8, 10],
      text
    }));
    const shapes = characters.slice(0, drawn).map(({ box: [l, b, r, t] }, at) => ({
      key: `p${at}`,
      box: [l + 1, b + 1, r - 1, t - 1]
    }));
    if (hasPicture) shapes.push({ key: 'x', isPicture: true, box: [-5, -5, 300, 20] });
    return { characters, shapes, texts: [text] };
  };
  const isRead = page => !withTracedText(page).texts[0].isInvisible;

  it('is read where its letters are drawn, and the shapes of the letters go', () => {
    const page = withTracedText(pageOf({ drawn: 26 }));
    assert.equal(page.texts[0].isInvisible, false);
    assert.ok(page.characters.every(({ text }) => text === page.texts[0]));
    assert.equal(page.shapes.length, 0);
  });

  it('stays hidden where too few of its letters are drawn, or on a scan', () => {
    assert.equal(isRead(pageOf({ drawn: 0 })), false);
    assert.equal(isRead(pageOf({ drawn: 15 })), false);
    assert.equal(isRead(pageOf({ drawn: 26, hasPicture: true })), false);
  });

  it('is no text because of one large area behind it', () => {
    const page = pageOf({ drawn: 0 });
    page.shapes.push({ key: 'g', box: [-2, -2, 262, 12] });
    page.shapes.push({ key: 'h', box: [-2, -4, 262, -3] });
    page.shapes.push({ key: 'i', box: [-2, 14, 262, 15] });
    assert.equal(isRead(page), false);
  });
});
