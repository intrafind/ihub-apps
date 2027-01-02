// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Letters the file is wrong about: a font whose text makes no sense, and an old text layer with wrong
 * numbers. Both are read again from the picture of the page, and only sure words are used.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { writeTexts } from '../services/documents/accessibility/engine/fonts/characterMaps.js';
import { Sfnt } from '../services/documents/accessibility/engine/fonts/sfnt.js';
import { partJoinedSigns } from '../services/documents/accessibility/engine/joinedSigns.js';
import {
  bestOfBoth,
  compareReadings,
  partOf
} from '../services/documents/accessibility/engine/oldLayer.js';
import { pageOfWords } from '../services/documents/accessibility/engine/textLayer.js';
import { openPdf, readDocument } from '../services/documents/accessibility/engine/readDocument.js';
import {
  isSenseless,
  readWrongLetters
} from '../services/documents/accessibility/engine/wrongLetters.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const PROSE = [
  'The office is open on every working day from eight',
  'until noon and in the afternoon by appointment only',
  'because most of the visitors come in the morning and',
  'the staff needs time to look through the applications'
];
const HEADINGS = ['Opening hours', 'Application forms', 'Information for residents'];
/** Each letter says the third one behind it, as after a mistake of the program. */
const shifted = code => String.fromCharCode(33 + ((code - 33 + 3) % 93));

/** Three headings in a font that says something else, over plain text, and where their words are. */
async function made(textOf) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  const words = [];
  HEADINGS.forEach((heading, at) => {
    const top = 760 - at * 120;
    page.drawText(heading, { x: 60, y: top, size: 18, font: bold });
    PROSE.forEach((line, no) =>
      page.drawText(line, { x: 60, y: top - 30 - no * 14, size: 11, font: plain })
    );
    let x = 60;
    for (const text of heading.split(' ')) {
      const width = bold.widthOfTextAtSize(text, 18);
      words.push({ text, box: [x, top - 4, x + width, top + 14] });
      x += width + bold.widthOfTextAtSize(' ', 18);
    }
  });
  await doc.flush();
  const codes = new Set(HEADINGS.flatMap(text => [...text].map(sign => sign.charCodeAt(0))));
  const texts = new Map([...codes].map(code => [code, code === 32 ? ' ' : textOf(code)]));
  const map = doc.context.register(doc.context.flateStream(writeTexts(texts)));
  doc.context.lookup(bold.ref).set(PDFName.of('ToUnicode'), map);
  return { bytes: await doc.save(), words };
}

const reader = (words, change = word => word) => ({
  readScan: async ({ part }) => ({
    turn: 0,
    confidence: 95,
    lines: words
      .map((word, at) => change({ ...word, confidence: 95 }, at))
      .filter(({ box }) => !part || (box[1] >= part.bottom && box[3] <= part.top))
      .map(word => ({ words: [word] }))
  })
});
const readingOf = ({ reading }) => JSON.stringify(reading);
const isFlagged = ({ report }) =>
  report.needsPerson.some(({ reasons }) => reasons.includes('unreadable-text'));

describe('a font whose letters say something else', () => {
  it('makes no sense', () => {
    const wrong = text => [...text].map(sign => shifted(sign.charCodeAt(0))).join('');
    for (const text of [...PROSE, 'WWW.EXAMPLE.ORG', '12,50 13,80', 'Abs. 3 Nr. 7']) {
      assert.ok(!isSenseless(text), text);
    }
    assert.ok(isSenseless(HEADINGS.map(wrong).join(' ')));
    assert.ok(isSenseless('\ue001\ue002\ue003'));
  });

  it('is read from the picture of the page', async () => {
    const { bytes, words } = await made(shifted);
    const before = await repairPdf(bytes, { fontProgram });
    assert.ok(isFlagged(before), 'without recognition a person has to look');
    const result = await repairPdf(bytes, { fontProgram, ...reader(words) });
    for (const { text } of words) assert.ok(readingOf(result).includes(text), text);
    assert.ok(!isFlagged(result));
    // The plan knows the letters: they are written again without another look.
    const again = await repairPdf(bytes, {
      fontProgram,
      plan: JSON.parse(JSON.stringify(result.plan))
    });
    assert.ok(readingOf(again).includes('Information'));
  });

  it('is not changed by one word that was read wrongly', async () => {
    const { bytes, words } = await made(shifted);
    const change = word => (word.text === 'forms' ? { ...word, text: 'farms' } : word);
    const result = await repairPdf(bytes, { fontProgram, ...reader(words, change) });
    assert.ok(readingOf(result).includes('forms'));
  });

  it('stays with a person when recognition is not sure', async () => {
    const { bytes, words } = await made(shifted);
    const change = word => ({ ...word, confidence: 40 });
    assert.ok(isFlagged(await repairPdf(bytes, { fontProgram, ...reader(words, change) })));
  });

  it('is left alone when the picture says the same', async () => {
    const { bytes, words } = await made(code => String.fromCharCode(code));
    const result = await repairPdf(bytes, { fontProgram, ...reader(words) });
    assert.equal(result.plan.letters, undefined);
    assert.ok(readingOf(result).includes('Opening'));
  });

  it('is looked at closely only when its words look wrong', async () => {
    const check = async textOf => {
      const opened = await openPdf((await made(textOf)).bytes);
      const pages = await readDocument(opened.bytes, opened.doc, {});
      let asked = 0;
      const options = {
        fontProgram: (...font) => {
          asked += 1;
          return fontProgram(...font);
        }
      };
      return { found: await readWrongLetters(opened, pages, undefined, options), asked };
    };
    const clean = await check(code => String.fromCharCode(code));
    assert.deepEqual(clean, { found: null, asked: 0 });
    const wrong = await check(shifted);
    assert.ok(wrong.asked > 0);
    assert.deepEqual(wrong.found.doubtful, [0]);
  });
});

describe('a font whose table of letters is another one than readers take', () => {
  const TEXT = 'Darstellung der Veränderungen und Ermächtigungen für das Jahr';
  const inWindows = sign => sign.charCodeAt(0);

  /** Codes of Windows in the table of a Macintosh, where 228 is `‰`, and no word about it. */
  async function strange(change = () => {}) {
    const arial = new Sfnt(await fontProgram('Arial'));
    const letters = [...new Set(TEXT)].sort();
    const wanted = letters.map(letter => {
      const glyph = arial.unicode.get(letter.codePointAt(0));
      return { glyph, width: arial.widthOf(glyph) };
    });
    const program = arial.subset(wanted);
    change(program, letters);
    const codes = letters.map((letter, at) => [inWindows(letter), at + 1]);
    program.setMappings([
      { platform: 1, encoding: 0, map: new Map(codes) },
      { platform: 3, encoding: 0, map: new Map(codes.map(([code, at]) => [0xf000 + code, at])) }
    ]);
    const doc = await PDFDocument.create();
    const { context } = doc;
    const widths = Array.from({ length: 224 }, (_, at) => {
      const own = letters.indexOf(String.fromCharCode(at + 32));
      return own < 0 ? 0 : Math.round(wanted[own].width);
    });
    const font = context.register(
      context.obj({
        Type: 'Font',
        Subtype: 'TrueType',
        BaseFont: 'ABCDEF+ArialMT',
        FirstChar: 32,
        LastChar: 255,
        Widths: widths,
        FontDescriptor: context.register(
          context.obj({
            Type: 'FontDescriptor',
            FontName: 'ABCDEF+ArialMT',
            Flags: 4,
            FontBBox: [0, -200, 1000, 900],
            ItalicAngle: 0,
            Ascent: 900,
            Descent: -200,
            CapHeight: 700,
            StemV: 80,
            FontFile2: context.register(context.flateStream(program.save()))
          })
        )
      })
    );
    const page = doc.addPage([595, 842]);
    page.node.setFontDictionary(PDFName.of('F1'), font);
    const hex = Buffer.from(TEXT, 'latin1').toString('hex');
    const content = `BT /F1 11 Tf 60 700 Td <${hex}> Tj ET`;
    page.node.set(PDFName.of('Contents'), context.register(context.flateStream(content)));
    return doc.save();
  }

  it('says from the start what its outlines show', async () => {
    const result = await repairPdf(await strange(), { fontProgram });
    assert.ok(
      JSON.stringify(result.plan.children).includes(TEXT),
      'titles and names are made of it'
    );
    assert.ok(!isFlagged(result));
    const again = await repairPdf(await strange(), {
      fontProgram,
      plan: JSON.parse(JSON.stringify(result.plan))
    });
    assert.ok(readingOf(again).includes('Ermächtigungen'));
    assert.deepEqual(again.report.fixes, result.report.fixes);
  });

  it('goes to a person when nothing proves a letter', async () => {
    const bytes = await strange((program, letters) => {
      // Every letter is drawn as the same one.
      program.glyphs.fill(program.glyphs[1 + letters.indexOf('m')]);
    });
    const result = await repairPdf(bytes, { fontProgram });
    assert.ok(JSON.stringify(result.plan.children).includes('Ver‰nderungen'));
    assert.ok(isFlagged(result));
  });
});

describe('a sign for several letters', () => {
  const text = { matrix: [1, 0, 0, 1, 0, 0] };
  const sign = (letter, box, of = text) => ({
    code: letter.codePointAt(0),
    box,
    x: box[0],
    y: box[1],
    text: of
  });

  it('gives each letter its part, and the space inside it is no gap', () => {
    const letters = [
      sign('i', [0, 0, 3, 10]),
      sign('t', [3, 0, 11, 10]),
      sign('t', [3, 0, 11, 10]),
      sign(' ', [8, 0, 10, 10]),
      sign('e', [11, 0, 16, 10])
    ];
    partJoinedSigns(letters);
    assert.deepEqual(
      letters.map(({ box }) => [box[0], box[2]]),
      [
        [0, 3],
        [3, 7],
        [7, 11],
        [3, 3],
        [11, 16]
      ]
    );
  });

  it('follows text that runs up, and leaves a shadow alone', () => {
    const up = { matrix: [0, 1, -1, 0, 0, 0] };
    const letters = [sign('f', [0, 0, 10, 8], up), sign('l', [0, 0, 10, 8], up)];
    partJoinedSigns(letters);
    assert.deepEqual(
      letters.map(({ box }) => box),
      [
        [0, 0, 10, 4],
        [0, 4, 10, 8]
      ]
    );
    const shadow = [sign('f', [0, 0, 8, 10]), sign('f', [0, 0, 8, 10], { ...text })];
    partJoinedSigns(shadow);
    assert.deepEqual(shadow[0].box, [0, 0, 8, 10]);
    const number = [sign('4', [0, 0, 8, 10]), sign('4', [0, 0, 8, 10])];
    partJoinedSigns(number);
    assert.deepEqual(number[1].box, [0, 0, 8, 10]);
  });
});

/** Letters of 10 by 10 points, one line below the other, as an old layer and as a new reading. */
const layerOf = rows => {
  const characters = [];
  const starts = new Set();
  rows.forEach((row, line) =>
    [...row].forEach((sign, at) => {
      if (sign === ' ') return;
      const y = 700 - line * 20;
      const character = {
        code: sign.codePointAt(0),
        box: [at * 10, y, at * 10 + 10, y + 10],
        text: { key: String(line) }
      };
      if (row[at - 1] === ' ') starts.add(character);
      characters.push(character);
    })
  );
  return { characters, starts };
};
const readOf = (rows, unsure = []) => ({
  turn: 0,
  lines: rows.map((row, line) => {
    let at = 0;
    const words = row.split(' ').flatMap(text => {
      const box = [at * 10, 700 - line * 20, (at + text.length) * 10, 710 - line * 20];
      at += text.length + 1;
      return text === '_'.repeat(text.length)
        ? []
        : [{ text, box, confidence: unsure.includes(text) ? 40 : 95 }];
    });
    return { words };
  })
});
const saidIn = ({ lines }) =>
  lines.map(({ words }) => words.map(({ text }) => text).join(' ')).filter(Boolean);

describe('an old text layer with wrong numbers', () => {
  it('shows by its numbers and signs of paragraphs, not only by its letters', () => {
    const { characters, starts } = layerOf(['nach S 41 vom 2O24', 'Gebühr 12,50 Euro']);
    const read = readOf(['nach § 41 vom 2024', 'Gebühr 12,50 Euro']);
    const { numbers, wrongNumbers } = compareReadings(read, characters, starts);
    assert.deepEqual([numbers, wrongNumbers], [4, 2]);
  });

  it('keeps its words where the new reading is not sure or has seen nothing', () => {
    const layer = layerOf(['nach S 41 vom 2O24', 'Gebühr 12,50 Euro', 'im Rathaus']);
    const read = readOf(
      ['nach § 41 vom 2024', 'Cebühr 12,50 ____', '__ _______'],
      ['Cebühr', 'vom']
    );
    const { lines, mended } = bestOfBoth(read, layer, 0);
    assert.equal(mended, 2);
    assert.deepEqual(saidIn({ lines }), [
      'nach § 41 vom 2024',
      'Gebühr 12,50',
      'Euro',
      'im Rathaus'
    ]);
  });

  it('is judged by the strip with the most numbers', () => {
    const text = Array.from({ length: 60 }, () => 'the office is open on every day');
    text[50] = 'fee 12,50 or 13,80 for 2024';
    const { characters } = layerOf(text);
    const page = { rotation: 0, pageBox: [0, -600, 600, 800] };
    const { low, high } = partOf(page, characters);
    assert.ok(low <= 700 - 50 * 20 + 5 && high >= 700 - 50 * 20 + 5);
  });

  it('is not said any more where it cannot be taken out', () => {
    const { characters } = layerOf(['old text of the page', 'new text of the page']);
    const page = { pageBox: [0, 0, 600, 800], shapes: [], texts: [], characters };
    const seen = pageOfWords(page, { lines: [], silent: ['0'] });
    assert.deepEqual([...new Set(seen.characters.map(({ text }) => text.key))], ['1']);
  });
});
