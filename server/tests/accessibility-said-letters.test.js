// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Letters and words that a file says or measures in another way than it draws them. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { glyphsOf } from '../services/documents/accessibility/engine/structure/glyphs.js';
import {
  hasOddNumbers,
  levelWords
} from '../services/documents/accessibility/engine/structure/levelWords.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/** A page drawn with helpers, repaired. */
async function planOf(draw) {
  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const picture = await doc.embedPng(PNG);
  const page = doc.addPage([595, 842]);
  const left = (text, x, y, { size = 10, isBold = false } = {}) =>
    page.drawText(String(text), { x, y, size, font: isBold ? bold : normal });
  const middle = (text, x, y, options = {}) =>
    left(text, x - normal.widthOfTextAtSize(String(text), options.size || 10) / 2, y, options);
  const line = (x0, y0, x1, y1, color = rgb(0, 0, 0)) =>
    page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7, color });
  await draw({ page, doc, plain: normal, picture, left, middle, line });
  const { plan, report, reading } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  return {
    plan,
    nodes,
    words: reading.map(({ text }) => text).join(' '),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons),
    tables: nodes
      .filter(({ role }) => role === 'Table')
      .map(table =>
        allIn(table)
          .filter(({ role }) => role === 'TR')
          .map(({ children }) =>
            children.map(cell => `${cell.role === 'TH' ? '*' : ''}${said(cell)}`)
          )
      )
  };
}
const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const said = node =>
  node.alt || (node.text ?? (node.children || []).map(said).join(' ').trim()).replace(/\s+/g, ' ');

describe('the size of letters', () => {
  const glyphsWith = (width, high, fontSize) => {
    const text = { key: '1', matrix: [1, 0, 0, 1, 50, 500], fontSize };
    const characters = [...'Town'].map((sign, at) => ({
      text,
      code: sign.codePointAt(0),
      x: 50 + at * width,
      y: 500,
      box: [50 + at * width, 500 - high / 5, 50 + (at + 1) * width, 500 + (4 * high) / 5]
    }));
    return glyphsOf({ characters, shapes: [] }, [0, 0, 595, 842]).glyphs;
  };

  it('is that of the file where only the height of the font is wrong', () => {
    assert.equal(glyphsWith(5.5, 65, 10.8)[0].size, 10.8);
  });

  it('is measured where the letters are larger than the file says', () => {
    assert.ok(glyphsWith(5.5, 11, 1)[0].size > 9);
  });
});

describe('recognised words', () => {
  /** Words as text recognition measures them: by the ink of each. */
  function recognised(lines) {
    const glyphs = [];
    lines.forEach(({ words, base, size = 7.5 }, no) => {
      let x = 60;
      for (const [at, word] of words.split(' ').entries()) {
        const isDeep = /[gjpqy(),§]/.test(word);
        const isFlat = !/[A-Zbdfhklt\d(§]/.test(word);
        const own = size * (isDeep ? 1.28 : isFlat ? 0.76 : 1) * (1 + (at % 3) * 0.02);
        const text = { key: `${no}/${at}`, isInvisible: true, order: 1 };
        for (const char of word) {
          const box = [x, base, x + 0.55 * size, base + size];
          const at_ = { char, text, box, size: own, base: base - (isDeep ? 1.3 : 0), turn: 0 };
          glyphs.push({ ...at_, isSpace: false, u0: box[0], u1: box[2] });
          x = box[2];
        }
        x += 0.35 * size;
      }
    });
    return glyphs;
  }
  const picture = { order: 9, box: [0, 0, 600, 850], isPicture: true };
  const LINES = Array.from({ length: 8 }, (_, at) => ({
    words: 'The budget (plan) of the year 2022 is set as follows by our town',
    base: 700 - at * 14
  }));

  it('have one base and one size in each line', () => {
    const glyphs = recognised(LINES);
    assert.equal(levelWords(glyphs, [picture]), true);
    for (const { base } of LINES) {
      const own = glyphs.filter(glyph => Math.abs(glyph.base - base) < 3);
      assert.equal(new Set(own.map(glyph => glyph.base)).size, 1);
      assert.equal(new Set(own.map(glyph => glyph.size)).size, 1);
    }
  });

  it('keep the size of a heading', () => {
    const glyphs = recognised([
      ...LINES,
      { words: 'Public notice about Trees', base: 740, size: 12 }
    ]);
    levelWords(glyphs, [picture]);
    const sizeAt = at => glyphs.find(({ box }) => box[1] === at).size;
    assert.ok(sizeAt(740) > 1.3 * sizeAt(700));
  });

  it('are left alone where a text was set and not recognised', () => {
    const glyphs = recognised(LINES);
    assert.equal(levelWords(glyphs, []), false);
    for (const glyph of glyphs) Object.assign(glyph, { size: 10 });
    assert.equal(levelWords(glyphs, [picture]), false);
  });

  it('have numbers that cannot be right', () => {
    assert.equal(hasOddNumbers(['1.2 Costs 1.007,700 euros']), true);
    assert.equal(hasOddNumbers(['1.1.7 Water', 'from the town', '11.8 Laws']), true);
    assert.equal(hasOddNumbers(['2.1 Heat', '22 Air']), true);
    assert.equal(hasOddNumbers(['1.007.700,50 euros on 3.4.2026', '2.1 Heat', '2.2 Air']), false);
    assert.equal(hasOddNumbers(['2.1 Heat', '25 people', '1.1 Water']), false);
  });

  it('make whole sentences and no headings inside of them', async () => {
    const { nodes, words } = await planOf(({ page, plain, left, picture: image }) => {
      for (let row = 0; row < 24; row += 1) {
        let x = 60;
        'The budget (plan) of the year 2022 is set as follows by our town'
          .split(' ')
          .forEach((word, at) => {
            const isDeep = /[gpy(]/.test(word);
            const size = (isDeep ? 10.4 : 7.5) * (1 + (at % 3) * 0.02);
            left(word, x, 760 - row * 15 - (isDeep ? 1.7 : 0), { size });
            x += plain.widthOfTextAtSize(word, size) + 3;
          });
      }
      page.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
    });
    assert.match(words, /The budget \(plan\) of the year 2022 is set as follows by our town/);
    assert.equal(nodes.filter(({ role }) => /^H\d$/.test(role)).length, 0);
  });
});

describe('letters', () => {
  /** A page whose second font has glyphs named by the file, with a map of what they say. */
  async function withLigature(
    glyph,
    { saysOf = ['f', 'i', 's', 'h', 'e', 'r', 'n', 'f'], more = [], word = '' } = {}
  ) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const { context } = doc;
    const names = ['f', 'i', 's', 'h', 'e', 'r', 'n', glyph, ...more.map((_, at) => `g${at + 20}`)];
    const widths = [278, 222, 500, 556, 556, 333, 556, 500, ...more.map(() => 610)];
    const said = [...saysOf, ...more];
    const hex = text => text.charCodeAt(0).toString(16).padStart(4, '0');
    const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <00> <FF> endcodespacerange
${said.length} beginbfchar
${said.map((text, at) => `<${(65 + at).toString(16)}> <${hex(text)}>`).join('\n')}
endbfchar endcmap end end`;
    const shape = width => `${width} 0 0 0 ${width - 50} 700 d1 0 0 ${width - 50} 700 re f`;
    const font = context.obj({
      Type: 'Font',
      Subtype: 'Type3',
      FontBBox: [0, 0, 1000, 1000],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      FirstChar: 65,
      LastChar: 64 + names.length,
      Widths: widths,
      Encoding: { Type: 'Encoding', Differences: [65, ...names] },
      CharProcs: Object.fromEntries(
        names.map((own, at) => [own, context.register(context.stream(shape(widths[at])))])
      ),
      ToUnicode: context.register(context.stream(map)),
      Resources: {}
    });
    page.node.setFontDictionary(PDFName.of('F1'), context.register(font));
    // `fish`, `f` + `isher`, and with the ligature `fi` + `sher`.
    const lines = Array.from({ length: 12 }, (_, at) => {
      const y = 760 - at * 20;
      return `BT /F1 12 Tf 60 ${y} Td (HCDEF) Tj 80 0 Td (ABCD) Tj 80 0 Td (HGEF${word}) Tj ET`;
    });
    page.node.set(PDFName.of('Contents'), context.register(context.stream(lines.join('\n'))));
    const { bytes, report } = await repairPdf(await doc.save(), { fontProgram });
    const again = await repairPdf(bytes, { fontProgram });
    return { report, words: again.reading.map(({ text }) => text).join(' ') };
  }

  it('says `fi` where the font calls a glyph so and the file says only `f`', async () => {
    const { words } = await withLigature('fi');
    assert.match(words, /fisher/);
  });

  it('asks a person where two glyphs say `f` and nothing tells what the wide one is', async () => {
    const { report } = await withLigature('g17');
    assert.ok(report.needsPerson.some(({ reasons }) => reasons.includes('unreadable-text')));
  });

  it('takes a wide `f` among capitals for a drawn `F`, of which nothing is missing', async () => {
    const { report } = await withLigature('g17', {
      saysOf: ['f', 'I', 'S', 'H', 'E', 'R', 'N', 'f']
    });
    assert.ok(!report.needsPerson.some(({ reasons }) => reasons.includes('unreadable-text')));
  });

  it('takes a wide `f` for a small capital where other letters have a second drawing, too', async () => {
    const more = { more: ['i', 's', 'h', 'e'], word: 'HIJKL' };
    const { report } = await withLigature('g17', more);
    assert.ok(!report.needsPerson.some(({ reasons }) => reasons.includes('unreadable-text')));
  });

  it('puts a word together that is drawn with its end first', async () => {
    const { nodes } = await planOf(({ page, plain, left }) => {
      for (let at = 0; at < 6; at += 1) left(`Line ${at} of a text to read`, 60, 700 - at * 14);
      const width = plain.widthOfTextAtSize('merPerfor', 10) * 1000;
      const [first, back] = [
        plain.widthOfTextAtSize('Perfor', 10),
        plain.widthOfTextAtSize('mer', 10)
      ];
      const content = `BT /${page.node.newFontDictionary('M', plain.ref).asString().slice(1)} 10 Tf ${60 + first} 760 Td [(mer) ${(first + back) * 100} (Perfor)] TJ ET`;
      assert.ok(width > 0);
      page.node.addContentStream(page.doc.context.register(page.doc.context.stream(content)));
    });
    assert.ok(nodes.some(({ actualText }) => actualText === 'Performer'));
  });
});
