// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Shorter ways to a result that must stay what it was: shapes of letters as bits, pages of which only
 * the letters are read, pages with very many objects that are drawn in rows. The tests compare each
 * with the long way, or count what is asked for; none of them measures time.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import {
  besideOf,
  bitsOf,
  inBoth
} from '../services/documents/accessibility/engine/fonts/twinShapes.js';
import { partedBy } from '../services/documents/accessibility/engine/joinedBoxes.js';
import { usePdfium } from '../services/documents/accessibility/engine/readDocument.js';
import { nearAlong } from '../services/documents/accessibility/engine/touching.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { readPages } from '../services/translation/engine/pdfPages.js';

/** Numbers that look random and are the same in each run. */
function* numbers(seed = 7) {
  for (let value = seed; ;) {
    value = (value * 48271) % 2147483647;
    yield value;
  }
}

describe('the shapes of two letters', () => {
  it('share as many cells as somebody finds who counts each one', () => {
    const random = numbers();
    const cells = () => Uint8Array.from({ length: 1601 }, () => (random.next().value >> 8) & 1);
    for (let round = 0; round < 20; round += 1) {
      const [one, other] = [cells(), cells()];
      for (const shift of [0, -1, 1]) {
        const counted = one.filter((cell, at) => cell && other[at + shift]).length;
        assert.equal(
          inBoth(bitsOf(one), shift ? besideOf(bitsOf(other), shift) : bitsOf(other)),
          counted
        );
      }
    }
    const full = new Uint8Array(64).fill(1);
    assert.equal(inBoth(bitsOf(full), bitsOf(full)), 64);
  });
});

describe('labels in one column', () => {
  it('are found like by somebody who compares all', () => {
    const random = numbers();
    const upTo = most => random.next().value % most;
    const items = Array.from({ length: 300 }, () => {
      const [x, y] = [upTo(500), upTo(700)];
      return { box: [x, y, x + upTo(40), y + 8] };
    });
    const places = ({ box }) => [box[0], box[2], (box[0] + box[2]) / 2];
    const near = nearAlong(items, 0);
    const room = 1.5;
    for (const first of items) {
      const isLevel = item =>
        places(item).some((place, at) => Math.abs(place - places(first)[at]) < room);
      assert.deepEqual(near(first, room).filter(isLevel), items.filter(isLevel));
    }
  });
});

describe('a line that ends between two boxes', () => {
  /** How many boxes are looked at for one pair of letters in each of `count` boxes. */
  function looksAt(count) {
    let looks = 0;
    const side = Math.ceil(Math.sqrt(count));
    const shapes = Array.from({ length: count }, (_, at) => {
      const [x, y] = [30 * (at % side), 30 * Math.floor(at / side)];
      const box = [x, y, x + 28, y + 28];
      return { isFilled: true, points: 5, box };
    });
    const pairs = shapes
      .slice(1)
      .map(({ box }, at) => [
        { box: shapes[at].box.map((value, no) => value + (no < 2 ? 2 : -2)) },
        { box: box.map((value, no) => value + (no < 2 ? 2 : -2)) }
      ]);
    const isParted = partedBy(shapes);
    for (const { box } of shapes) {
      const [left] = box;
      Object.defineProperty(box, 0, {
        get() {
          looks += 1;
          return left;
        }
      });
    }
    for (const [one, next] of pairs) {
      assert.ok(isParted(one, next));
      assert.ok(!isParted(one, one));
    }
    return looks;
  }

  it('is compared only with the boxes near it', () => {
    const [few, many] = [looksAt(400), looksAt(1600)];
    assert.ok(few > 0 && many < 7 * few, `${few} looks at 400 boxes, ${many} at 1600`);
  });
});

/** A file with a page for each of these instructions. `Form` draws `inside`. */
async function fileOf(pages, inside = '') {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bytesOf = text => Uint8Array.from(Buffer.from(text, 'latin1'));
  const Font = { F1: font.ref };
  const Form = context.register(
    context.stream(bytesOf(inside), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 595, 842],
      Resources: { Font }
    })
  );
  for (const instructions of pages) {
    const page = doc.addPage([595, 842]);
    page.node.set(PDFName.of('Resources'), context.obj({ Font, XObject: { Form } }));
    const content = context.register(context.stream(bytesOf(instructions)));
    page.node.set(PDFName.of('Contents'), content);
  }
  return doc.save({ useObjectStreams: false });
}

const say = (words, y) => `BT /F1 11 Tf 60 ${y} Td (${words}) Tj ET `;

describe('a page of which only the letters are needed', () => {
  const lines = '0 0 m 90 90 l S 10 10 50 50 re f ';
  const first = `${lines}${say('First line', 700)}${lines}/Form Do ${say('Last line', 500)}`;

  it('has the same letters at the same places', async () => {
    const file = await fileOf([first, say('Second page', 700)], lines + say('In the form', 600));
    const lettersOf = async options => {
      const found = [];
      const onPage = ({ characters }, index) =>
        characters.forEach(({ text, ...letter }) => {
          const { key, matrix, isInvisible, order } = text;
          found.push({ ...letter, index, key, matrix, isInvisible, order });
        });
      await readPages(file, onPage, options);
      return found;
    };
    const all = await lettersOf();
    assert.ok(all.length > 30);
    assert.deepEqual(await lettersOf({ onlyLetters: true }), all);
    assert.deepEqual(
      await lettersOf({ onlyLetters: true, only: new Set([1]) }),
      all.filter(({ index }) => index === 1)
    );
  });
});

describe('a page with very many objects', () => {
  const GHOST = 'Lines under the area';
  const strokes = Array.from({ length: 5200 }, (_, at) => {
    const [x, y] = [40 + (at % 100) * 5, 300 + Math.floor(at / 100) * 5];
    return `${x} ${y} m ${x + 3} ${y} l S `;
  }).join('');
  const covered = y => `${say(GHOST, y)}0.8 0.9 1 rg 50 ${y - 10} 200 30 re f 0 g `;
  const page = `${say('The office is open on every working day', 780)}${covered(740)}${covered(200)}`;

  /** The words of a file, and the heights of the pictures that are drawn to look for hidden text. */
  async function readOf(instructions) {
    const { module } = await usePdfium();
    const create = module._FPDFBitmap_Create;
    const sizes = [];
    module._FPDFBitmap_Create = (width, height, alpha) => {
      sizes.push(height);
      return create(width, height, alpha);
    };
    try {
      const { plan, pages } = await repairPdf(await fileOf([instructions]));
      const keys = new Set();
      const visit = ({ content = [], children = [] }) => {
        content.forEach(own => own.keys?.forEach(key => keys.add(key)));
        children.forEach(visit);
      };
      plan.children.forEach(visit);
      const letters = pages[0].characters.filter(({ text }) => keys.has(text.key));
      const text = letters.map(({ code }) => String.fromCodePoint(code)).join('');
      return { text, sizes };
    } finally {
      module._FPDFBitmap_Create = create;
    }
  }

  it('is drawn in low rows, and the text nobody sees is found all the same', async () => {
    const few = await readOf(page);
    const many = await readOf(strokes + page);
    for (const { text } of [few, many]) {
      assert.ok(text.includes('The office is open'), text);
      assert.ok(!text.includes(GHOST), text);
    }
    assert.ok(many.sizes.length && Math.max(...many.sizes) <= 64, many.sizes.join());
  });
});
