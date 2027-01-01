// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The order of columns around a picture and on a sheet with two pages, lists in large letters,
 * headings over two lines, and spaces that have a code of their own.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readDrawing } from '../services/documents/accessibility/engine/markContent.js';
import { markSpaces } from '../services/documents/accessibility/engine/spaceCodes.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const textIn = node =>
  (node.text ?? (node.children || []).map(textIn).join(' ')).replace(/\s+/g, ' ').trim();

/** A small grey picture. */
function png() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = ~0;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(~crc >>> 0);
    return Buffer.concat([size, body, sum]);
  };
  const side = 32;
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head[8] = 8;
  const rows = Buffer.concat(
    Array.from({ length: side }, (_, y) =>
      Buffer.from([0, ...Array.from({ length: side }, (__, x) => (x * y * 7) % 256)])
    )
  );
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

async function repaired(size, draw) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const picture = await doc.embedPng(png());
  const page = doc.addPage(size);
  const left = (text, x, y, { size: own = 10, isBold = false } = {}) =>
    page.drawText(text, { x, y, size: own, font: isBold ? bold : plain });
  /** A text set into lines; `roomAt` says from where to where a line can go. */
  const flow = (text, y, roomAt) => {
    const words = text.split(' ');
    let at = y;
    while (words.length) {
      const [from, to] = roomAt(at);
      let line = words.shift();
      while (words.length && plain.widthOfTextAtSize(`${line} ${words[0]}`, 10) < to - from)
        line += ` ${words.shift()}`;
      left(line, from, at);
      at -= 12;
    }
    return at;
  };
  draw({
    left,
    flow,
    picture: (x, y, width, height) => page.drawImage(picture, { x, y, width, height })
  });
  const { plan } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  return {
    nodes,
    text: plan.children.map(textIn).join(' '),
    headings: nodes.filter(({ role }) => /^H\d$/.test(role)).map(textIn)
  };
}

const NOUNS = ['Weg', 'Platz', 'Markt', 'Hafen', 'Garten', 'Turm', 'Brunnen', 'Steg', 'Wald'];
/** A long text in which every sentence has its number. */
const story = (from, count) =>
  Array.from(
    { length: count },
    (_, at) =>
      `Im Jahr ${1900 + from + at} wurde der alte ${NOUNS[at % 9]} am Fluss von den Leuten aus dem Ort neu gebaut.`
  ).join(' ');
const yearsIn = text => (text.match(/\b(?:19|20)\d\d\b/g) || []).map(Number);

describe('columns', () => {
  it('go on beside a picture that reaches into both of them', async () => {
    const { text } = await repaired([595, 842], ({ left, flow, picture }) => {
      left('Der Ort am Fluss', 40, 790, { size: 20, isBold: true });
      picture(128, 484, 120, 126);
      left('Die alte Mühle', 130, 472);
      const isBeside = y => y < 615 && y > 462;
      flow(story(0, 18), 750, y => [40, isBeside(y) ? 122 : 200]);
      flow(story(30, 18), 742, y => [isBeside(y) ? 254 : 215, 375]);
      flow(story(60, 18), 750, () => [390, 550]);
    });
    const years = yearsIn(text);
    assert.equal(years.length, 54);
    assert.deepEqual(
      years,
      [...years].sort((a, b) => a - b)
    );
  });

  it('of the left page come before those of the right page on one sheet', async () => {
    const { text } = await repaired([1190, 842], ({ left, flow }) => {
      left('12', 30, 24);
      left('13', 1148, 24);
      const below = Math.min(
        flow(story(0, 6), 770, () => [60, 290]),
        flow(story(10, 6), 770, () => [310, 540])
      );
      flow(story(20, 6), below - 20, () => [60, 290]);
      flow(story(30, 6), below - 20, () => [310, 540]);
      const other = Math.min(
        flow(story(40, 6), 770, () => [660, 890]),
        flow(story(50, 6), 770, () => [910, 1140])
      );
      flow(story(60, 6), other - 20, () => [660, 890]);
      flow(story(70, 6), other - 20, () => [910, 1140]);
    });
    const years = yearsIn(text);
    assert.equal(years.length, 48);
    assert.deepEqual(
      years,
      [...years].sort((a, b) => a - b)
    );
  });
});

describe('lists and headings', () => {
  const body = (flow, y) => flow(story(0, 8), y, () => [60, 530]);

  it('entries in larger letters are no headings, and `i.` is a number', async () => {
    const { nodes, headings } = await repaired([595, 842], ({ left, flow }) => {
      left('Was wir berichten', 60, 790, { size: 20, isBold: true });
      const size = 12;
      left('a. Die Kosten des letzten Jahres, geordnet nach:', 60, 760, { size });
      left('i. Löhnen und Gehältern;', 60, 744, { size });
      left('ii. Mieten;', 60, 728, { size });
      left('iii. Energie;', 60, 712, { size });
      left('iv. allen anderen Kosten', 60, 696, { size });
      body(flow, 660);
    });
    assert.deepEqual(headings, ['Was wir berichten']);
    const labels = nodes.filter(({ role }) => role === 'Lbl').map(textIn);
    assert.deepEqual(labels, ['i.', 'ii.', 'iii.', 'iv.']);
  });

  it('a heading that breaks behind a small word is one', async () => {
    const { headings } = await repaired([595, 842], ({ left, flow }) => {
      left('Anregungen und Freude beim', 60, 760, { size: 13, isBold: true });
      left('Besuch unserer Märkte', 60, 738, { size: 13, isBold: true });
      body(flow, 715);
    });
    assert.deepEqual(headings, ['Anregungen und Freude beim Besuch unserer Märkte']);
  });
});

describe('words drawn twice for bold', () => {
  it('are read once wherever they stand', async () => {
    const places = Array.from({ length: 24 }, (_, at) => [60 + at * 1.37, 760 - at * 22.3]);
    const { text } = await repaired([595, 842], ({ left }) => {
      for (const [x, y] of places) {
        left('Hinweis zum Antrag', x, y);
        left('Hinweis zum Antrag', x + 0.4, y + 0.3);
      }
    });
    assert.equal(text.match(/Hinweis/g).length, places.length);
  });
});

describe('a space with a code of its own', () => {
  it('belongs to the words around it', async () => {
    const { context } = await PDFDocument.create();
    const resources = context.obj({
      Font: {
        F1: { Type: 'Font', Subtype: 'Type1', Encoding: { Differences: [65, 'A', 'B', 'space'] } },
        F2: { Type: 'Font', Subtype: 'Type1', Encoding: { Differences: [65, 'A', 'B', 'C'] } }
      }
    });
    const bytes = Buffer.from('BT /F1 9 Tf (AB) Tj [(C)10] TJ (BA) Tj /F2 9 Tf (C) Tj ET');
    const { atoms } = readDrawing(bytes, () => null);
    markSpaces(bytes, atoms, resources);
    assert.deepEqual(
      atoms.map(({ isBlank }) => isBlank),
      [false, true, false, false]
    );
  });
});
