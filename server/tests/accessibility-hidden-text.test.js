// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text that is drawn and that nobody sees is not read aloud. What is not sure is read, and the page
 * goes to a person.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { markHiddenText } from '../services/documents/accessibility/engine/hiddenText.js';
import { usePdfium } from '../services/documents/accessibility/engine/readDocument.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const name = value => PDFName.of(value);
const bytesOf = text => Uint8Array.from([...text].map(char => char.charCodeAt(0)));

const say = (words, y, more = '') => `q ${more} BT /F1 11 Tf 60 ${y} Td (${words}) Tj ET Q `;
const PROSE =
  say('The office is open on every working day from eight', 700) +
  say('and nobody has to wait for longer than a few minutes', 686);
const GHOST = 'Lines of the page before';
/** A picture with stripes, so its place is not empty. */
const STRIPES = 'q 200 0 0 40 50 490 cm /Im Do Q ';

/** A page with these instructions. `Win` draws `inside` in a window of its own. */
async function pageOf(instructions, { inside = '', link } = {}) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const Font = { F1: font.ref };
  const stream = (text, dict) => context.register(context.stream(bytesOf(text), dict));
  const Win = stream(inside, {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 400, 595, 600],
    Resources: { Font }
  });
  const Im = stream('\x20\xe0\x20\xe0\x20\xe0\x20\xe0', {
    Type: 'XObject',
    Subtype: 'Image',
    Width: 8,
    Height: 1,
    ColorSpace: 'DeviceGray',
    BitsPerComponent: 8
  });
  page.node.set(name('Resources'), context.obj({ Font, XObject: { Win, Im } }));
  page.node.set(name('Contents'), stream(instructions, {}));
  if (link) {
    const own = { Type: 'Annot', Subtype: 'Link', Rect: link, A: { S: 'URI', URI: '(x)' } };
    page.node.set(name('Annots'), context.obj([own]));
  }
  return doc.save({ useObjectStreams: false });
}

/** What is read of a page, and whether somebody has to look at it because of a text nobody sees. */
async function readOf(instructions, options) {
  const { plan, pages, report } = await repairPdf(await pageOf(instructions, options));
  let text = '';
  const visit = ({ content = [], children = [] }) => {
    for (const { keys = [] } of content) {
      for (const letter of pages[0].characters)
        if (keys.includes(letter.text.key)) text += String.fromCodePoint(letter.code);
    }
    children.forEach(visit);
  };
  plan.children.forEach(visit);
  const reasons = report.needsPerson.flatMap(own => own.reasons);
  return {
    text,
    isGhostRead: text.includes(GHOST),
    isFlagged: reasons.includes('unseen-text'),
    reasons
  };
}

const assertSilent = ({ text, isGhostRead, reasons }) => {
  assert.ok(text.includes('The office is open'), text);
  assert.ok(!isGhostRead, text);
  assert.ok(!reasons.includes('unseen-text') && !reasons.includes('silent-text'), reasons.join());
};

describe('text that nobody sees', () => {
  it('is silent when the window of its form cuts it away', async () => {
    const inside = say(GHOST, 620) + say('The words in the window can be seen by all', 500);
    const read = await readOf(`${PROSE}/Win Do `, { inside });
    assertSilent(read);
    assert.ok(read.text.includes('The words in the window'), read.text);
  });

  it('is read when the window cuts away only a part of it', async () => {
    const read = await readOf(PROSE + say(GHOST, 500, '60 480 60 40 re W n'));
    assert.ok(read.isGhostRead && !read.isFlagged);
  });

  it('is silent under an area, and read on one', async () => {
    const area = '0.8 0.9 1 rg 50 490 200 30 re f 0 g ';
    assertSilent(await readOf(PROSE + say(GHOST, 500) + area));
    assert.ok((await readOf(PROSE + area + say(GHOST, 500))).isGhostRead);
  });

  it('is silent in the color of its ground, and read when it is only pale', async () => {
    const area = '0.2 0.4 0.6 rg 50 490 200 30 re f 0 g ';
    assertSilent(await readOf(PROSE + area + say(GHOST, 500, '0.2 0.4 0.6 rg')));
    const pale = await readOf(PROSE + area + say(GHOST, 500, '0.3 0.5 0.7 rg'));
    assert.ok(pale.isGhostRead);
  });

  it('is read and flagged under a picture, which can show the same words', async () => {
    const read = await readOf(PROSE + say(GHOST, 500) + STRIPES);
    assert.ok(read.isGhostRead && read.isFlagged, read.reasons.join());
  });

  it('is silent under a picture when the same words stand on it', async () => {
    const read = await readOf(PROSE + say(GHOST, 500) + STRIPES + say(GHOST, 500, '1 0 0 rg'));
    assert.equal(read.text.split(GHOST).length, 2, read.text);
    assert.ok(!read.isFlagged);
  });

  it('is read once when a program wrote it again above the area that covers it', async () => {
    const area = '0.8 0.9 1 rg 50 490 200 30 re f 0 g ';
    // The first copy at the very same place, and a little beside it.
    for (const more of ['', '1 0 0 1 2 1 cm']) {
      const read = await readOf(PROSE + say(GHOST, 500) + area + say(GHOST, 500, more));
      assert.equal(read.text.split(GHOST).length, 2, read.text);
      assert.ok(!read.isFlagged);
    }
  });

  it('stays with its link', async () => {
    const area = '0.8 0.9 1 rg 50 490 200 30 re f 0 g ';
    const link = [55, 495, 240, 515];
    assert.ok((await readOf(PROSE + say(GHOST, 500) + area, { link })).isGhostRead);
  });

  it('draws a page once when the file is read again', async () => {
    const { module } = await usePdfium();
    const bytes = await pageOf(PROSE);
    const letter = { code: 65, box: [60, 500, 70, 510] };
    const page = () => {
      const text = {
        key: '0',
        matrix: [1, 0, 0, 1, 60, 500],
        fontSize: 11,
        order: 0,
        color: [255, 255, 255],
        alpha: 1
      };
      const characters = [{ ...letter, text }];
      const own = { index: 0, pageBox: [0, 0, 595, 842], annotations: [], shapes: [] };
      return { ...own, characters, texts: [text] };
    };
    const looks = new Map();
    const [first, second] = [page(), page()];
    markHiddenText(module, bytes, [first], looks);
    // Without a file nothing can be drawn: the second answer is the first one.
    markHiddenText(module, new Uint8Array(0), [second], looks);
    assert.deepEqual([first.texts[0].isHidden, second.texts[0].isHidden], [true, true]);
  });
});
