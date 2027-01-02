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

const name = value => PDFName.of(value);
const bytesOf = text => Uint8Array.from([...text].map(char => char.charCodeAt(0)));

const say = (words, y, more = '') => `q ${more} BT /F1 11 Tf 60 ${y} Td (${words}) Tj ET Q `;
const PROSE =
  say('The office is open on every working day from eight', 700) +
  say('and nobody has to wait for longer than a few minutes', 686);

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

describe('text that nobody sees', () => {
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
