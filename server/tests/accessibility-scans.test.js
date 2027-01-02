// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scanned pages in the PDF accessibility repair: the words somebody read lie
 * on the page as text that is not drawn, the page looks the same, and a person
 * is told to check it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { degrees, PDFDocument, PDFName, rgb, StandardFonts } from 'pdf-lib';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { usePdfium } from '../services/documents/accessibility/engine/readDocument.js';
import {
  checkOldLayers,
  compareReadings
} from '../services/documents/accessibility/engine/oldLayer.js';
import { addTextLayer } from '../services/documents/accessibility/engine/textLayer.js';
import {
  createScanReader,
  goodWords,
  turned,
  turnedBack
} from '../services/documents/accessibility/scanReader.js';
import { squaresToSkip, withoutPictures } from '../services/documents/accessibility/scanAreas.js';
import { checkLines, readWordAgain } from '../services/documents/accessibility/scanCheck.js';
import {
  brokenNumbers,
  leftOut,
  unsureInHeadings
} from '../services/documents/accessibility/scanDoubts.js';
import {
  inkPieces,
  layOf,
  withoutGrain,
  withoutRules,
  withoutSquares
} from '../services/documents/accessibility/scanPicture.js';
import { repairSettings } from '../services/documents/accessibility/service/repairSettings.js';
import { renderPreviewPage } from '../services/guardrails/redaction/pdfPages.js';
import { readPages } from '../services/translation/engine/pdfPages.js';

const LINES = [
  ['Bekanntmachung', 22],
  ['Die Gemeinde gibt bekannt, dass der Weg am Bach', 11],
  ['bis zum Ende der Arbeiten für alle gesperrt bleibt.', 11],
  ['Fragen beantwortet das Bauamt gern am Telefon.', 11]
];

/** The page a scan is made of, and where its words stand. */
async function original() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const lines = LINES.map(([text, size], index) => {
    const y = 760 - index * 14 - (index ? 20 : 0);
    page.drawText(text, { x: 60, y, size, font });
    let x = 60;
    const words = text.split(' ').map(word => {
      const width = font.widthOfTextAtSize(word, size);
      const low = /[gjpqy,]/.test(word) ? -0.21 : 0;
      const box = [x, y + low * size, x + width, y + 0.72 * size];
      x += width + font.widthOfTextAtSize(' ', size);
      return { text: word, box };
    });
    return { words };
  });
  const { png } = await renderPreviewPage(await doc.save(), { page: 0, width: 1240 });
  return { png, lines };
}
const { png, lines } = await original();

/** A PDF whose page is only the picture. `draw` can place it in another way. */
async function scan({ size = [595, 842], prepare = () => {}, before = '', after = '' } = {}) {
  const doc = await PDFDocument.create();
  const picture = await doc.embedPng(png);
  const page = doc.addPage(size);
  page.node.setXObject(PDFName.of('Scan'), picture.ref);
  const content = `${before} q 595 0 0 842 0 0 cm /Scan Do Q ${after}`;
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(content)));
  prepare(page);
  return doc.save();
}

const pageOf = async (bytes, index = 0) => {
  const pages = [];
  await readPages(bytes, page => pages.push(page));
  return pages[index];
};
const written = ({ characters }) =>
  characters.map(({ code }) => String.fromCodePoint(code)).join('');

async function pictureOf(bytes) {
  const document = await (await usePdfium()).loadDocument(new Uint8Array(bytes));
  try {
    const { data } = await document.getPage(0).render({ scale: 2, render: 'bitmap' });
    return Buffer.from(data);
  } finally {
    document.destroy();
  }
}
const looksSame = async (one, other) =>
  assert.ok((await pictureOf(one)).equals(await pictureOf(other)), 'no pixel changes');

const textOf = nodes =>
  nodes.flatMap(node => (node.text ? [node.text] : textOf(node.children || [])));
const rolesOf = nodes => nodes.flatMap(({ role, children = [] }) => [role, ...rolesOf(children)]);
const WHOLE = LINES.map(([text]) => text).join(' ');
const reader = (extra = {}) => {
  const calls = [];
  const readScan = async request => {
    calls.push(request);
    return { lines: structuredClone(lines), confidence: 95, ...extra };
  };
  return { calls, readScan };
};

const reasonsOf = ({ report }) =>
  report.needsPerson.flatMap(({ reasons }) => reasons).filter(code => code !== 'picture-text');

describe('text on a scanned page', () => {
  it('is written as words that nobody sees, in reading order', async () => {
    const bytes = await scan();
    const { readScan, calls } = reader();
    const result = await repairPdf(bytes, { fontProgram, readScan });
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0].page, calls[0].width, calls[0].height], [0, 595, 842]);
    await looksSame(bytes, result.bytes);
    const page = await pageOf(result.bytes);
    assert.equal(written(page).replace(/\s+/g, ' ').trim(), WHOLE);
    assert.ok(page.texts.every(({ isInvisible }) => isInvisible));
    assert.equal(result.report.readFromScan, 1);
    assert.deepEqual(result.report.needsPerson, [{ page: 1, reasons: ['read-from-scan'] }]);
    assert.equal(result.report.marks.missing, 0);
    assert.deepEqual(result.report.problems, []);
    assert.equal(textOf(result.plan.children).join(' '), WHOLE);
    assert.equal(rolesOf(result.plan.children)[0], 'H1');
    assert.ok(!rolesOf(result.plan.children).includes('Figure'), 'the picture is an artifact');
  });

  it('covers the box of each word', async () => {
    const { bytes } = await repairPdf(await scan(), { fontProgram, ...reader() });
    const { characters } = await pageOf(bytes);
    const words = lines.flatMap(line => line.words);
    const byText = new Map();
    for (const { text, code, box } of characters) {
      if (code <= 32) continue;
      const own = byText.get(text) || [Infinity, Infinity, -Infinity, -Infinity];
      byText.set(text, [
        Math.min(own[0], box[0]),
        Math.min(own[1], box[1]),
        Math.max(own[2], box[2]),
        Math.max(own[3], box[3])
      ]);
    }
    assert.equal(byText.size, words.length);
    [...byText.values()].forEach((box, index) => {
      const { box: wanted, text } = words[index];
      assert.ok(Math.abs(box[0] - wanted[0]) < 1.5, `${text} starts at ${box[0]}`);
      assert.ok(Math.abs(box[2] - wanted[2]) < 1.5, `${text} ends at ${box[2]}`);
      assert.ok(box[1] <= wanted[1] + 1 && box[3] >= wanted[3] - 1, `${text} is as high`);
    });
  });

  it('stands right whatever the drawing of the page leaves behind', async () => {
    const cases = {
      'a changed place and an open q': {
        before: '1 0 0 1 0 0 cm q',
        after: 'q .5 0 0 .5 90 90 cm'
      },
      'a Q without its q': { before: 'Q Q', after: '2 0 0 2 7 7 cm' }
    };
    const usual = await pageOf((await repairPdf(await scan(), { fontProgram, ...reader() })).bytes);
    for (const [name, options] of Object.entries(cases)) {
      const bytes = await scan(options);
      const result = await repairPdf(bytes, { fontProgram, ...reader() });
      await looksSame(bytes, result.bytes);
      const page = await pageOf(result.bytes);
      assert.deepEqual(page.characters[0].box, usual.characters[0].box, name);
    }
  });

  it('follows a page that is turned or cut', async () => {
    const turnedPage = await scan({
      before: '0 1 -1 0 842 0 cm',
      size: [842, 595],
      prepare: page => page.setRotation(degrees(90))
    });
    const onTurned = lines.map(line => ({
      words: line.words.map(({ text, box: [l, b, r, t] }) => ({
        text,
        box: [842 - t, l, 842 - b, r]
      }))
    }));
    const cutPage = await scan({ prepare: page => page.setCropBox(40, 300, 540, 520) });
    for (const [bytes, own] of [
      [turnedPage, { lines: onTurned }],
      [cutPage, {}]
    ]) {
      const result = await repairPdf(bytes, { fontProgram, ...reader(own) });
      await looksSame(bytes, result.bytes);
      assert.equal(textOf(result.plan.children).join(' '), WHOLE);
    }
  });

  it('is written again from the plan without a second reading', async () => {
    const bytes = await scan();
    const first = await repairPdf(bytes, { fontProgram, ...reader() });
    const { readScan, calls } = reader();
    const plan = JSON.parse(JSON.stringify(first.plan));
    const again = await repairPdf(bytes, { fontProgram, readScan, plan });
    assert.equal(calls.length, 0);
    assert.equal(again.report.marks.missing, 0);
    assert.deepEqual(again.report.needsPerson, first.report.needsPerson);
    assert.equal(written(await pageOf(again.bytes)), written(await pageOf(first.bytes)));
  });

  it('keeps letters no font has, and drops signs that are none', async () => {
    const own = structuredClone(lines);
    own[1].words[0].text = '漢\u0000字\u200B';
    const { bytes, report } = await repairPdf(await scan(), {
      fontProgram,
      ...reader({ lines: own })
    });
    assert.match(written(await pageOf(bytes)), /漢字 Gemeinde/);
    assert.deepEqual(report.problems, []);
  });

  it('does not read again what the page has as text', async () => {
    const bytes = await scan({
      after: 'BT /F1 11 Tf 60 726 Td (Die) Tj ET',
      prepare: page => {
        const font = page.doc.context.obj({
          Type: 'Font',
          Subtype: 'Type1',
          BaseFont: 'Helvetica',
          Encoding: 'WinAnsiEncoding'
        });
        page.node.setFontDictionary(PDFName.of('F1'), page.doc.context.register(font));
      }
    });
    const result = await repairPdf(bytes, { fontProgram, ...reader() });
    assert.equal(written(await pageOf(result.bytes)).match(/Die/g).length, 1);
  });

  it('leaves a map or a photo a picture that needs a description, in its place', async () => {
    const pictures = [[60, 200, 400, 600]];
    const result = await repairPdf(await scan(), { fontProgram, ...reader({ pictures }) });
    const [figure, ...others] = result.reading.filter(({ role }) => role === 'Figure');
    assert.deepEqual([figure.box, others], [[60, 200, 400, 600], []]);
    assert.equal(textOf(result.plan.children).join(' '), WHOLE);
    assert.deepEqual(result.report.needsPerson[0].reasons, ['read-from-scan', 'picture-text']);
  });

  it('names a page with numbers nobody could read for sure', async () => {
    const result = await repairPdf(await scan(), { fontProgram, ...reader({ unsureNumbers: 2 }) });
    assert.deepEqual(reasonsOf(result), ['read-from-scan', 'unsure-numbers']);
  });

  it('names a page with words that were left out', async () => {
    const result = await repairPdf(await scan(), {
      fontProgram,
      ...reader({ isTextUnsure: true })
    });
    assert.deepEqual(reasonsOf(result), ['read-from-scan', 'unreadable-text']);
  });

  it('leaves the page a picture when nothing could be read', async () => {
    for (const readScan of [undefined, async () => null, async () => ({ lines: [] })]) {
      const { plan, report } = await repairPdf(await scan(), { fontProgram, readScan });
      assert.deepEqual(textOf(plan.children), []);
      assert.ok(report.needsPerson[0].reasons.includes('scanned'));
      assert.equal(report.readFromScan, 0);
    }
  });
});

const word = (text, confidence = 95, x0 = 0) => ({
  text,
  confidence,
  bbox: { x0, y0: 0, x1: x0 + 100, y1: 30 }
});
const lineOf = words => ({ words, bbox: { x0: 0, y0: 0, x1: 300, y1: 30 } });
const said = result => result?.lines.map(({ words }) => words.map(({ text }) => text).join(' '));

describe('a scan with the text of an old recognition', () => {
  const layered = async (change, options = {}) => {
    const own = structuredClone(lines);
    for (const { words } of own) for (const word of words) word.text = change(word.text);
    const doc = await PDFDocument.load(await scan(options));
    await addTextLayer(doc, [{ page: 0, turn: 0, lines: own }], { fontProgram });
    return doc.save();
  };
  const same = text => text;
  const broken = text => text.replaceAll('e', 'c').replaceAll('i', '1').replaceAll('m', 'rn');
  /** Words, but others: no test of the old text alone can find that. */
  const otherWords = text =>
    ({ Weg: 'Steg', Bach: 'Dach', alle: 'alte', Amt: 'Arm' })[text] ?? text;
  /** With so little text the picture of the page counts as a picture too. That is not the point here. */
  const textOnPage = async ({ bytes }) =>
    written(await pageOf(bytes))
      .replace(/\s+/g, ' ')
      .trim();

  it('stays without a word to a person when a new reading agrees', async () => {
    const bytes = await layered(same);
    const { readScan, calls } = reader();
    const result = await repairPdf(bytes, { fontProgram, readScan });
    assert.equal(calls.length, 1);
    assert.deepEqual(reasonsOf(result), []);
    assert.equal(result.report.readFromScan, 0);
    assert.equal(await textOnPage(result), WHOLE);
  });

  it('is replaced when the new reading is clearly better, and the page looks the same', async () => {
    const bytes = await layered(broken);
    const result = await repairPdf(bytes, { fontProgram, ...reader() });
    assert.equal(await textOnPage(result), WHOLE);
    assert.equal(textOf(result.plan.children).join(' '), WHOLE);
    assert.deepEqual(reasonsOf(result), ['read-from-scan']);
    await looksSame(bytes, result.bytes);
    const plan = JSON.parse(JSON.stringify(result.plan));
    const again = await repairPdf(bytes, { fontProgram, plan });
    assert.equal(await textOnPage(again), WHOLE);
  });

  it('stays, for a person to check, when nothing says which reading is right', async () => {
    const bytes = await layered(otherWords);
    const result = await repairPdf(bytes, { fontProgram, ...reader() });
    assert.match(await textOnPage(result), /Steg am Dach/);
    assert.deepEqual(reasonsOf(result), ['read-from-scan']);
    const unsure = await repairPdf(await layered(broken), {
      fontProgram,
      ...reader({ confidence: 60 })
    });
    assert.match(await textOnPage(unsure), /Bckannt/);
    assert.ok(reasonsOf(unsure).includes('read-from-scan'));
  });

  it('goes to a person where nobody can read the page again', async () => {
    const bytes = await layered(same);
    for (const readScan of [undefined, async () => null]) {
      const result = await repairPdf(bytes, { fontProgram, readScan });
      assert.deepEqual(reasonsOf(result), ['read-from-scan']);
      assert.equal(await textOnPage(result), WHOLE);
    }
  });

  it('goes where it is only signs, and the page is a picture to describe', async () => {
    const signs = [':/', '\\\\', 'I', ';1', "-'", '::z:-', '//', '7/', ',.', '\\ç', '(0', '_,.'];
    let at = 0;
    const bytes = await layered(() => signs[(at += 1) % signs.length]);
    const alone = await repairPdf(bytes, { fontProgram });
    assert.deepEqual(rolesOf(alone.plan.children), ['Figure']);
    assert.equal(await textOnPage(alone), '');
    assert.deepEqual(alone.report.needsPerson[0].reasons, ['scanned', 'picture-text']);
    assert.equal(alone.report.readFromScan, 0);
    await looksSame(bytes, alone.bytes);
    const plan = JSON.parse(JSON.stringify(alone.plan));
    assert.equal(await textOnPage(await repairPdf(bytes, { fontProgram, plan })), '');
    // Where the page can be read again, only the new words count.
    const read = await repairPdf(bytes, { fontProgram, ...reader() });
    assert.equal(await textOnPage(read), WHOLE);
    assert.deepEqual(reasonsOf(read), ['read-from-scan']);
  });

  it('stays when it is a table of numbers', async () => {
    let at = 0;
    const bytes = await layered(() => `${(at += 1)}.${100 + at},50`);
    const result = await repairPdf(bytes, { fontProgram });
    assert.match(await textOnPage(result), /1\.101,50/);
  });

  it('is not taken out next to text that is drawn', async () => {
    const doc = await PDFDocument.load(await layered(broken));
    doc.getPage(0).drawText('Eingang 7. Mai', { x: 400, y: 40, size: 9 });
    const bytes = await doc.save();
    const result = await repairPdf(bytes, { fontProgram, ...reader() });
    assert.match(await textOnPage(result), /Bckannt.*Eingang 7. Mai/);
    assert.ok(reasonsOf(result).includes('read-from-scan'));
  });

  it('is compared letter by letter, without words only one reading has', () => {
    const charactersOf = text =>
      [...text].map((letter, at) => ({ code: letter.codePointAt(0), box: [at, 0, at + 1, 10] }));
    const read = (text, confidence = 95) => ({
      lines: [{ words: [{ text, confidence, box: [0, 0, text.length, 10] }] }]
    });
    const share = (one, other, confidence) =>
      compareReadings(read(one, confidence), charactersOf(other)).share;
    assert.equal(share('Gemeinderat', 'Gemeinderat'), 0);
    assert.equal(share('Gemeinderat', 'gemeinde-rat'), 0);
    assert.ok(Math.abs(share('Gemeinderat', 'Gerneinderat') - 2 / 11) < 0.01);
    assert.equal(share('Gemeinderat', 'Gxmxixdxrxt', 40), 0, 'the new reading is not sure');
    const { missing, letters } = compareReadings(read('Gemeinderat'), []);
    assert.deepEqual([missing, letters], [11, 11]);
  });
});

describe('many pages with old text', () => {
  const SENTENCE = 'die gemeinde gibt bekannt dass der weg am bach gesperrt ist ';
  /** Forty lines of 60 letters below each other, hidden on a picture of the whole page. */
  const layered = (index, change = letter => letter) => ({
    index,
    rotation: 0,
    pageBox: [0, 0, 600, 800],
    shapes: [{ isPicture: true, box: [0, 0, 600, 800], order: 1 }],
    texts: [],
    characters: Array.from({ length: 40 }, (_, row) =>
      [...SENTENCE].map((letter, at) => ({
        code: change(letter).codePointAt(0),
        box: [at * 10, 780 - row * 19, at * 10 + 10, 790 - row * 19],
        text: { isInvisible: true }
      }))
    ).flat()
  });
  const lines = Array.from({ length: 40 }, (_, row) => {
    let x = 0;
    const words = SENTENCE.trim()
      .split(' ')
      .map(text => {
        const box = [x, 780 - row * 19, x + text.length * 10, 790 - row * 19];
        x += (text.length + 1) * 10;
        return { text, box, confidence: 95 };
      });
    return { words };
  });
  const check = async (pages, found = lines) => {
    const calls = { parts: [], whole: [] };
    const result = await checkOldLayers(
      pages,
      async (page, at, total, part) => {
        calls[part ? 'parts' : 'whole'].push(page.index);
        const isIn = ({ words: [{ box }] }) => box[1] >= part.bottom && box[3] <= part.top;
        return { confidence: 60, lines: part ? found.filter(isIn) : found };
      },
      2
    );
    return { ...result, calls };
  };
  const wrong = letter => (letter === 'e' ? 'c' : letter);

  it('are judged by a strip of some of them when these are good', async () => {
    const { doubtful, checked, calls } = await check(
      Array.from({ length: 50 }, (_, at) => layered(at))
    );
    assert.deepEqual(doubtful, []);
    assert.deepEqual(calls.parts, [0, 7, 14, 21, 28, 35, 42, 49]);
    assert.deepEqual(calls.whole, calls.parts, 'these are read as a whole for their numbers');
    assert.deepEqual(checked, calls.parts, 'a page nobody read does not count as checked');
  });

  it('are all tested when one of the sample is doubtful', async () => {
    const pages = Array.from({ length: 20 }, (_, at) => layered(at, at < 5 ? wrong : undefined));
    const { doubtful, checked, calls } = await check(pages);
    assert.deepEqual(doubtful, [0, 1, 2, 3, 4]);
    assert.equal(checked.length, 15);
    assert.equal(calls.parts.length, 20);
    assert.deepEqual(calls.whole.slice(0, 5), [0, 1, 2, 3, 4]);
    assert.equal(calls.whole.length, 13, 'and a sample of the good ones, for their numbers');
  });

  it('are all read when the sample has a wrong number', async () => {
    const pages = Array.from({ length: 20 }, (_, at) => layered(at));
    const [first, ...others] = lines;
    const words = first.words.map((word, at) => (at ? word : { ...word, text: '2026' }));
    const { calls, unsureNumbers } = await check(pages, [{ words }, ...others]);
    assert.equal(calls.whole.length, 20);
    assert.equal(unsureNumbers.length, 20);
  });
});

describe('what recognition found', () => {
  const good = { words: ['Die', 'Gemeinde', 'gibt', 'bekannt,', 'dass'].map(text => word(text)) };

  it('is kept where it is sure or looks like a word, without lines and dots', () => {
    const line = {
      words: [
        word('|', 90),
        word('Der'),
        word('angefochtene'),
        word('Bescheld', 40),
        word('gilt.'),
        word('x7#', 30)
      ]
    };
    const entry = { words: [word('Stoffe..........ooen', 0), word('Seite'), word('zwölf')] };
    const result = goodWords([good, line, entry]);
    assert.deepEqual(said(result), [
      'Die Gemeinde gibt bekannt, dass',
      'Der angefochtene Bescheld gilt.',
      'Stoffe Seite zwölf'
    ]);
    assert.ok(result.lines[2].words[0].bbox.x1 < 100, 'the box ends before the dots');
  });

  it('is nothing for a photo', () => {
    const noise = ['&', '=', 'a', 'KO', '2', 'L', 'J', 'en', 'A', '5', 'Fe'];
    assert.equal(goodWords([{ words: noise.map(text => word(text, 70)) }]), null);
    assert.equal(
      goodWords([good, { words: Array.from({ length: 40 }, () => word('qwrtz', 12)) }]),
      null
    );
  });

  it('gets back the sign for a paragraph of a law, and only there', () => {
    const line = text => ({ words: text.split(' ').map(each => word(each)) });
    const result = goodWords([
      good,
      line('nach 8 100 Abs. 1 und den 88 33, 25 WHG'),
      line('gegeben (8 41 VwGO)'),
      line('um 8 30 Personen')
    ]);
    assert.deepEqual(said(result).slice(1), [
      'nach § 100 Abs. 1 und den §§ 33, 25 WHG',
      'gegeben (§ 41 VwGO)',
      'um 8 30 Personen'
    ]);
  });

  it('is not made higher by a speck of dirt', () => {
    const symbols = [
      { text: 'W', bbox: { x0: 0, y0: 10, x1: 20, y1: 30 } },
      { text: 'e', bbox: { x0: 20, y0: 0, x1: 40, y1: 50 } }
    ];
    const dirty = { ...word('Weser'), bbox: { x0: 0, y0: 0, x1: 99, y1: 50 }, symbols };
    const result = goodWords([good, { words: [dirty], rowAttributes: { rowHeight: 30 } }]);
    assert.deepEqual(result.lines[1].words[0].bbox, { x0: 0, y0: 10, x1: 99, y1: 30 });
  });
});

describe('doubts about a scan', () => {
  const lines = (...texts) =>
    texts.map(text => ({ words: text.split(' ').map(each => ({ text: each })) }));

  it('rise with a number of a section that leaves its row', () => {
    assert.equal(brokenNumbers(lines('1. Ort', '2. Zeit', '3. Dauer', '4. Kosten')), 0);
    assert.equal(brokenNumbers(lines('3.1. Ort', '3.2. Zeit', '3.3. Dauer', '3.9. Kosten')), 1);
    assert.equal(brokenNumbers(lines('§ 1 Ort', '§ 2 Zeit', '§ 3 Dauer', '§ 5 Kosten')), 1);
    // A second list begins again, and amounts in lines of a text are no numbers of sections.
    assert.equal(brokenNumbers(lines('1. a', '2. b', '3. c', '1. d', '2. e')), 0);
    assert.equal(brokenNumbers(lines('12 Euro', '13 Euro', '14 Euro', '80 Euro')), 0);
  });

  it('rise with a year or a word that was left out of a good line', () => {
    const [year, name, dirt] = [word('2023', 10), word('Schmitt', 5), word('|', 90)];
    const all = [word('Kassel,'), year, name, dirt];
    assert.deepEqual(leftOut(all, all.slice(0, 1)), { numbers: [year], words: [name] });
  });

  it('rise with a heading nobody was sure of', () => {
    const line = (height, confidence, ...texts) => ({
      words: texts.map(text => ({ text, confidence, bbox: { x0: 0, x1: 9, y0: 0, y1: height } }))
    });
    const text = [line(10, 60, 'Die', 'Gemeinde'), line(10, 95, 'gibt'), line(10, 95, 'bekannt')];
    const unsure = lines => unsureInHeadings(lines).map(own => own.text);
    assert.deepEqual(unsure([line(24, 50, 'Bekanmtnachung'), ...text]), ['Bekanmtnachung']);
    assert.deepEqual(unsure([line(24, 95, 'Bekanntmachung'), ...text]), []);
    assert.deepEqual(unsure(text), []);
  });
});

describe('a second look at a scan', () => {
  const place = (text, x0, y0, confidence = 96) => ({
    text,
    confidence,
    bbox: { x0, y0, x1: x0 + 20 * text.length, y1: y0 + 30 }
  });
  const lineAt = (y0, ...words) => ({ words, bbox: { x0: 0, y0, x1: 1000, y1: y0 + 30 } });
  /** White paper with ink where the boxes are. */
  const paper = (boxes = [], [width, height] = [1000, 1000]) => {
    const data = Buffer.alloc(width * height, 255);
    for (const { x0, y0, x1, y1 } of boxes) {
      for (let y = y0; y < y1; y += 1) data.fill(0, y * width + x0, y * width + x1);
    }
    return { width, height, data };
  };
  const says = text => async () => ({ text, confidence: 95 });
  const textsOf = found => found.map(({ words }) => words.map(({ text }) => text).join(' '));

  it('keeps a number two readings agree on, and leaves out one they do not', async () => {
    const lines = [lineAt(100, place('Summe', 100, 100), place('1.234,56', 400, 100, 60))];
    const picture = paper([lines[0].words[1].bbox]);
    const agreed = await checkLines(lines, picture, {
      own: says('1.234,56'),
      other: says('1.234,56'),
      signs: null
    });
    assert.equal(agreed[0].words[1].text, '1.234,56');
    assert.ok(agreed[0].words[1].confidence > 90 && !agreed[0].words[1].isUnsure);
    const kept = await checkLines([lineAt(100, place('(25,-', 400, 100, 60))], picture, {
      own: says('25'),
      other: says('25'),
      signs: null
    });
    assert.equal(kept[0].words[0].text, '(25,-');
    const [{ words }] = await checkLines(lines, picture, {
      own: says('1.834,56'),
      other: says('1.284,56'),
      signs: null
    });
    assert.deepEqual([words[1].confidence, words[1].isUnsure], [0, true]);
  });

  it('takes a word nobody was sure of when two readings agree, without the specks around it', async () => {
    const word = place("'ebf.", 400, 100, 0);
    const picture = paper([word.bbox]);
    const read = (own, other, first = word) =>
      readWordAgain(first, picture, { own: says(own), other: says(other) });
    assert.equal((await read('', 'ebf.')).text, 'ebf.');
    assert.equal((await read('Zone', 'Zone')).text, 'Zone');
    assert.equal(await read('Zone', 'Zane'), null);
    assert.equal(await read('AODO', 'AQ'), null);
    // A line or a stamp that both read as a letter or two is no word.
    assert.equal(await read('il', 'il'), null);
    // English data knows no umlauts: it tells the letters, and the German reading the dots.
    const text = 'Straßenhöhe';
    const german = { ...word, text };
    const again = said => ({ own: says(''), other: says(said) });
    assert.equal((await readWordAgain(german, picture, again('StraRenhéhe'))).text, text);
    assert.equal(await readWordAgain(german, picture, again('StraBenhahe')), null);
    // A letter right beside the box: this is the end of a word, and both read it as another one.
    const { x0, y0, y1 } = word.bbox;
    const cutThrough = paper([word.bbox, { x0: x0 - 14, y0, x1: x0 - 4, y1 }]);
    const both = { own: says('igen'), other: says('igen') };
    assert.equal(await readWordAgain(word, cutThrough, both), null);
    const line = paper([word.bbox, { x0: x0 - 6, y0: y0 - 40, x1: x0 - 4, y1: y1 + 40 }]);
    assert.equal((await readWordAgain(word, line, both)).text, 'igen');
    // The other way round nobody knows which one is right.
    assert.equal(await read('Hohe', 'Höhe'), null);
  });

  it('sees by the room between the digits that a comma was not read', async () => {
    const digit = (x, y) => ({ x0: x, y0: y, x1: x + 14, y1: y + 30 });
    const rows = [100, 200, 300, 400, 500];
    // Four digits, with room for a comma before the last two but in the last row.
    const placesIn = y => (y === 500 ? [400, 420, 440, 460] : [392, 412, 440, 460]);
    const texts = ['12,34', '56.78', '43,21', '9012', '2.100'];
    const lines = rows.map((y, at) =>
      lineAt(y, {
        text: texts[at],
        confidence: 96,
        bbox: { x0: placesIn(y)[0], y0: y, x1: 474, y1: y + 30 }
      })
    );
    lines.push(
      lineAt(600, { ...place('77,88', 374, 600), bbox: { x0: 392, y0: 600, x1: 474, y1: 630 } })
    );
    const picture = paper([...rows, 600].flatMap(y => placesIn(y).map(x => digit(x, y))));
    const readers = { own: says(''), other: says(''), signs: null };
    assert.deepEqual(textsOf(await checkLines(lines, picture, readers)), [
      '12,34',
      '56,78',
      '43,21',
      '90,12',
      '2.100',
      '77,88'
    ]);
    // Where the digits run into each other, nothing says which amount it is.
    const [{ bbox }] = lines[3].words;
    const [, , , blurred] = await checkLines(lines, paper([bbox]), readers);
    assert.deepEqual([blurred.words[0].confidence, blurred.words[0].isUnsure], [0, true]);
  });

  it('finds the sign of a paragraph again, by a second look or by the numbers around it', async () => {
    const lines = ['84', '85', '86'].map((text, at) =>
      lineAt(100 * at, place(text, 480, 100 * at))
    );
    const picture = paper(lines.map(({ words: [{ bbox }] }) => bbox));
    const readers = found => ({ own: says('85'), other: says('85'), signs: found });
    let looks = 0;
    const first = async () => ({ text: (looks += 1) === 1 ? '\u00a7 4' : '85', confidence: 90 });
    assert.deepEqual(textsOf(await checkLines(lines, picture, readers(first))), [
      '\u00a7 4',
      '\u00a7 5',
      '\u00a7 6'
    ]);
    assert.deepEqual(textsOf(await checkLines(lines, picture, readers(says('85')))), [
      '84',
      '85',
      '86'
    ]);
  });

  it('takes a map for a picture, and keeps its title and the text next to it', () => {
    const title = lineAt(20, place('\u00dcbersicht', 100, 20), place('der', 300, 20));
    title.words.push(place('Bauflächen', 400, 20));
    const scraps = [];
    for (let y = 300; y < 1500; y += 60) {
      const words = [];
      for (let x = 100; x < 900; x += 90) words.push(place('xj'[(x / 10) % 2], x, y, 25));
      scraps.push({ words, bbox: { x0: 100, y0: y, x1: 900, y1: y + 30 } });
    }
    const size = { width: 2000, height: 2000 };
    const found = withoutPictures([title, ...scraps], size);
    assert.deepEqual(textsOf(found.lines), ['\u00dcbersicht der Bauflächen']);
    assert.equal(found.pictures.length, 1);
    const [{ x0, y0, x1, y1 }] = found.pictures;
    assert.ok(x0 <= 100 && x1 >= 820 && x1 < 1200 && y0 >= 200 && y0 <= 300 && y1 >= 1440);
    // The same in a corner is a stamp, and scraps between good words are bad printing.
    const few = [title, ...scraps.slice(0, 4)];
    assert.deepEqual(withoutPictures(few, size), { lines: few, pictures: [] });
    const mixed = scraps.map(({ words, bbox }) => ({
      bbox,
      words: words.map((word, at) => (at % 2 ? { ...word, text: 'Haus', confidence: 95 } : word))
    }));
    assert.deepEqual(withoutPictures(mixed, size).pictures, []);
  });

  it('knows a map by its ink, and does not blank what may be words on it', () => {
    const letters = [0, 1, 2, 3, 4, 5].map(at => ({
      x0: 10 + 15 * at,
      y0: 30,
      x1: 20 + 15 * at,
      y1: 55
    }));
    const speck = { x0: 500, y0: 500, x1: 503, y1: 503 };
    const streets = [300, 340, 380].map(y => ({ x0: 210, y0: y, x1: 390, y1: y + 4 }));
    const {
      pieces,
      letters: found,
      squares
    } = inkPieces(paper([...letters, speck, ...streets]), 100);
    assert.deepEqual([pieces, found], [9, 6]);
    assert.deepEqual(squares.get('0/0'), { pieces: 6, letters: 6 });
    const group = new Set(['0/0', '3/3', '7/7']);
    assert.deepEqual(squaresToSkip([group], squares), [
      [3, 3],
      [7, 7]
    ]);
    const street = { x0: 310, y0: 340, x1: 320, y1: 344 };
    const { data } = withoutSquares(paper([letters[0], ...streets]), [[3, 3]], 100, [street]);
    // The letter is there, the street is gone in this square but for the word to keep.
    assert.deepEqual(
      [40 * 1000 + 12, 342 * 1000 + 380, 342 * 1000 + 315, 342 * 1000 + 250].map(at => data[at]),
      [0, 255, 0, 0]
    );
  });

  it('tells by the ink which way the lines of a page run, and a photo', () => {
    const size = { width: 2100, height: 2100 };
    const draw = color => {
      const picture = { ...size, data: Buffer.alloc(size.width * size.height, 255) };
      for (let y = 0; y < size.height; y += 1)
        for (let x = 0; x < size.width; x += 1) picture.data[y * size.width + x] = color(x, y);
      return picture;
    };
    // Lines of letters: 25 of 50 rows, with a gap between two letters.
    const page = draw((x, y) => (y % 50 < 25 && (x + 13 * Math.floor(y / 50)) % 20 < 9 ? 0 : 255));
    assert.deepEqual(layOf(page), { lines: 'upright', isPhoto: false });
    assert.deepEqual(layOf(turned(page, 1)), { lines: 'lying', isPhoto: false });
    assert.deepEqual(layOf(draw((x, y) => (x + y) % 190)), { lines: null, isPhoto: true });
    assert.deepEqual(layOf(draw(() => 255)), { lines: null, isPhoto: false });
  });

  it('takes the lines of a table away, and no letter', () => {
    const line = { x0: 100, y0: 200, x1: 800, y1: 203 };
    const letter = { x0: 300, y0: 230, x1: 320, y1: 260 };
    const clean = withoutRules(paper([line, letter]));
    assert.deepEqual(clean.data, paper([letter]).data);
  });

  it('takes grain off white paper, and leaves a dark page as it is', () => {
    const letter = { x0: 300, y0: 230, x1: 320, y1: 260 };
    const grainy = value => {
      const picture = paper([letter]);
      let random = 1;
      picture.data.forEach((own, at) => {
        random = (random * 48271) % 0x7fffffff;
        if (own) picture.data[at] = value + (random % 41) - 20;
      });
      return picture;
    };
    const { data } = withoutGrain(grainy(225));
    assert.ok(data[500 * 1000 + 500] === 255 && data[245 * 1000 + 310] === 0);
    const dark = grainy(130);
    assert.equal(withoutGrain(dark), dark);
  });
});

describe('the reader of the server', () => {
  const picture = { width: 3, height: 2, data: Buffer.from([1, 2, 3, 4, 5, 6]) };

  it('turns pictures and finds the way back', () => {
    assert.deepEqual([...turned(picture, 1).data], [4, 1, 5, 2, 6, 3]);
    assert.deepEqual([...turned(picture, 2).data], [6, 5, 4, 3, 2, 1]);
    assert.deepEqual([...turned(picture, 3).data], [3, 6, 2, 5, 1, 4]);
    // The pixel with 6 is at 2,1 of the picture.
    const at = { 1: [0, 2], 2: [0, 0], 3: [1, 0] };
    for (const [quarters, [x, y]] of Object.entries(at)) {
      const box = turnedBack({ x0: x, y0: y, x1: x + 1, y1: y + 1 }, Number(quarters), picture);
      assert.deepEqual(box, { x0: 2, y0: 1, x1: 3, y1: 2 }, `${quarters} quarters`);
    }
  });

  it('uses one recognition for all pages, and stops when its time is over', async () => {
    const started = [];
    let closed = 0;
    const start = async ({ languages }) => {
      started.push(languages);
      const words = 'die Gemeinde und der Ort sind für alle nicht weit von hier'.split(' ');
      return {
        read: async () => ({ lines: [lineOf(words.map(text => word(text)))], confidence: 90 }),
        close: async () => {
          closed += 1;
        }
      };
    };
    const bytes = await scan();
    const scans = createScanReader({ start });
    for (let page = 0; page < 3; page += 1) assert.ok(await scans.readScan({ page: 0, bytes }));
    await scans.close();
    assert.deepEqual([started, closed, scans.stats.read], [[['deu']], 1, 3]);

    const late = createScanReader({ start, budgetMs: 0 });
    assert.equal(await late.readScan({ page: 0, bytes }), null);
    assert.equal(late.stats.skipped, 1);

    // A page that takes too long is given up with its recognition, and the next one is read.
    let isStuck = true;
    const slow = createScanReader({
      pageMs: 50,
      start: async options => {
        const recognition = await start(options);
        const isFirst = isStuck;
        isStuck = false;
        return isFirst ? { ...recognition, read: () => new Promise(() => {}) } : recognition;
      }
    });
    closed = 0;
    assert.equal(await slow.readScan({ page: 0, bytes }), null);
    assert.deepEqual([slow.stats.stopped, slow.stats.empty, closed], [1, 0, 1]);
    assert.ok(await slow.readScan({ page: 0, bytes }));
    await slow.close();
    assert.deepEqual([slow.stats.read, slow.stats.failed, closed], [1, 0, 2]);

    const broken = createScanReader({
      start: async () => {
        throw new TypeError('no data');
      }
    });
    assert.equal(await broken.readScan({ page: 0, bytes }), null);
    await broken.close();
    assert.deepEqual([broken.stats.failed, broken.stats.error], [1, 'TypeError']);
  });

  it('looks at a map in half its size first, and does not turn it', async () => {
    const doc = await PDFDocument.create();
    const sheet = doc.addPage([595, 842]);
    for (let at = 0; at < 4400; at += 1) {
      const [x, y] = [100 + 6 * (at % 60), 100 + 7 * Math.floor(at / 60)];
      sheet.drawLine({ start: { x, y }, end: { x: x + 3, y }, thickness: 0.8 });
    }
    const looks = [];
    const start = async () => ({
      read: async file => {
        const [, width, height] = /^P5\n(\d+) (\d+)/
          .exec(file.toString('latin1', 0, 20))
          .map(Number);
        const data = file.subarray(file.length - width * height);
        looks.push([width, data.filter(value => value < 150).length > 0]);
        const scale = width / 2480;
        const at = (text, x, y, confidence) => ({
          text,
          confidence,
          bbox: { x0: x * scale, y0: y * scale, x1: (x + 40) * scale, y1: (y + 40) * scale }
        });
        const lineOf = words => ({
          words,
          bbox: { ...words[0].bbox, x1: words.at(-1).bbox.x1 },
          rowAttributes: { rowHeight: 40 * scale }
        });
        const scraps = [];
        for (let y = 910; y < 3100; y += 50) {
          const words = [];
          for (let x = 400; x < 1930; x += 50) words.push(at('xj', x, y, 20));
          scraps.push(lineOf(words));
        }
        const title = 'Lageplan der Gemeinde mit allen Wegen und Plätzen'.split(' ');
        return {
          lines: [lineOf(title.map((text, no) => at(text, 300 + 60 * no, 200, 95))), ...scraps]
        };
      },
      close: async () => {}
    });
    const scans = createScanReader({ start });
    const read = await scans.readScan({ page: 0, bytes: await doc.save() });
    await scans.close();

    assert.equal(read.pictures.length, 1);
    assert.equal(read.lines.length, 1);
    // Half the size with the map, all of it without; no look for a sheet that lies on its side.
    assert.deepEqual(
      looks.map(([width, hasInk]) => [Math.round(width / 100), hasInk]),
      [
        [12, true],
        [25, false]
      ]
    );
  });

  it('reads a sheet on its side the right way at once, and a photo only in half its size', async () => {
    const doc = await PDFDocument.create();
    const text = 'die Gemeinde und der Ort sind für alle nicht weit von hier '.repeat(6).trim();
    for (let page = 0; page < 2; page += 1) {
      const sheet = doc.addPage([595, 842]);
      for (let x = 30; x < 560; x += 12)
        for (let y = 30; y < 800; y += 10)
          sheet.drawRectangle({
            x,
            y: y + ((x * 0.6) % 10),
            width: 6,
            height: 4,
            color: rgb(0, 0, 0)
          });
    }
    const photo = doc.addPage([595, 842]);
    photo.drawRectangle({ x: 0, y: 0, width: 595, height: 842, color: rgb(0.5, 0.5, 0.5) });
    const looks = [];
    const start = async () => ({
      read: async file => {
        const [, width, height] = /^P5\n(\d+) (\d+)/
          .exec(file.toString('latin1', 0, 20))
          .map(Number);
        looks.push([Math.round(width / 100), Math.round(height / 100)]);
        const isRight = width > height;
        return { lines: isRight ? [lineOf(text.split(' ').map(own => word(own)))] : [] };
      },
      close: async () => {}
    });
    const scans = createScanReader({ start });
    const bytes = await doc.save();
    const reads = [];
    for (let page = 0; page < 3; page += 1) reads.push(await scans.readScan({ page, bytes }));
    await scans.close();
    assert.deepEqual(
      reads.map(read => read?.turn),
      [1, 1, undefined]
    );
    // The first sheet is looked at in half its size, the next one lies the same way.
    assert.deepEqual(looks, [
      [18, 12],
      [35, 25],
      [35, 25],
      [12, 18]
    ]);
  });

  it('finds the same words when it reads pages side by side', async () => {
    const texts = {
      eng: 'the municipality and the village are not far from here for all of us',
      deu: 'die Gemeinde und der Ort sind für alle nicht weit von hier'
    };
    // The width of the picture says which page it is. `null`: numbers, which have no language.
    const pages = ['deu', 'deu', 'eng', null, null, 'eng', 'deu', null];
    const doc = await PDFDocument.create();
    pages.forEach((_, at) => doc.addPage([72 + 24 * at, 72]));
    const bytes = await doc.save();
    let [running, most] = [0, 0];
    const start = async ({ languages: [language] }) => ({
      read: async picture => {
        const page = (parseInt(picture.toString('latin1', 3, 9), 10) - 300) / 100;
        running += 1;
        most = Math.max(most, running);
        await new Promise(resolve => setTimeout(resolve, page % 2 ? 1 : 12));
        running -= 1;
        const own = texts[pages[page]] ?? '1234567 '.repeat(5).trim();
        const words = [...own.split(' '), `9000${language === 'eng' ? 1 : 2}`];
        return { lines: [lineOf(words.map(text => word(text)))] };
      },
      close: async () => {}
    });
    const readAll = async atOnce => {
      const scans = createScanReader({ start, atOnce });
      const reads = [];
      if (atOnce === 1) {
        for (const page of pages.keys()) reads.push(await scans.readScan({ page, bytes }));
      } else {
        const all = [...pages.keys()].map(page => scans.readScan({ page, bytes }));
        reads.push(...(await Promise.all(all)));
      }
      await scans.close();
      assert.deepEqual([scans.stats.read, scans.stats.error], [pages.length, null]);
      return reads;
    };
    const oneByOne = await readAll(1);
    assert.equal(most, 1);
    assert.deepEqual(await readAll(3), oneByOne);
    assert.equal(most, 3);
  });

  it('reads a strip of a page in its place, and counts the page once', async () => {
    const scans = createScanReader();
    try {
      const bytes = await scan();
      const whole = await scans.readScan({ page: 0, bytes });
      const [, , third, fourth] = whole.lines;
      const [bottom, top] = [fourth.words[0].box[1] - 8, third.words[0].box[3] + 3];
      const strip = await scans.readScan({ page: 0, bytes, part: { bottom, top } });
      const textOfLine = ({ words }) => words.map(({ text }) => text).join(' ');
      assert.deepEqual(strip.lines.map(textOfLine), [third, fourth].map(textOfLine));
      strip.lines[0].words[0].box.forEach((value, at) =>
        assert.ok(Math.abs(value - third.words[0].box[at]) < 1)
      );
      await scans.readScan({ page: 0, bytes });
      assert.equal(scans.stats.read, 2, 'the strip and the page after it are one');
    } finally {
      await scans.close();
    }
  });

  it('is on unless an administrator switches it off', () => {
    assert.equal(repairSettings({}).readScans, true);
    assert.equal(repairSettings({ pdfAccessibility: { readScans: false } }).readScans, false);
  });

  it('reads a drawn page with the recognition that ships with iHub, also lying on its side', async () => {
    const upright = await scan();
    const lying = await scan({ before: '0 1 -1 0 842 0 cm', size: [842, 595] });
    for (const bytes of [upright, lying]) {
      const scans = createScanReader();
      try {
        const result = await repairPdf(bytes, { fontProgram, readScan: scans.readScan });
        assert.equal(scans.stats.error, null);
        await looksSame(bytes, result.bytes);
        assert.equal(textOf(result.plan.children).join(' '), WHOLE);
        const { characters } = await pageOf(result.bytes);
        const [left, bottom] = characters[0].box;
        const [x, y] = bytes === upright ? [left, bottom] : [bottom, 842 - left];
        assert.ok(Math.abs(x - 60) < 4, `starts at ${x}`);
        assert.ok(bytes === lying || Math.abs(y - 756) < 6, `stands at ${y}`);
      } finally {
        await scans.close();
      }
    }
  });
});
