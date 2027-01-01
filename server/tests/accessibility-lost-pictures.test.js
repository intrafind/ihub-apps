// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** A picture or a drawing that no figure holds gets a figure, or its page goes to a person. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { provenCharts } from '../services/documents/accessibility/engine/chartEvidence.js';
import {
  findLostPictures,
  pagesWithLoss,
  picturesIn
} from '../services/documents/accessibility/engine/lostPictures.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const SENTENCE = 'The council tells everybody that the way at the brook stays closed this year.';

/** A picture of many colors, like a photo. */
const photoAt =
  (seed = 1) =>
  (x, y) => [
    (x * seed * 2 + (x >> 3) * 37) & 255,
    (y * 2 + (y >> 3) * 53) & 255,
    ((x >> 4) * 61 + (y >> 4) * 29) & 255
  ];
/** A ground that gets a little darker from left to right. */
const pale = x => [250 - (x >> 3), 252 - (x >> 4), 255];

/** Writes pages, each `({ write, picture, line, mark })`, and returns the bytes of the file. */
async function fileOf(...makers) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const make of makers) {
    const page = doc.addPage([595, 842]);
    page.setFont(font);
    const fontName = page.node.newFontDictionary('F', font.ref).decodeText();
    const parts = [];
    let count = 0;
    const picture = (
      [left, bottom, right, top],
      colorOf = photoAt(),
      [width, height] = [120, 90]
    ) => {
      const data = new Uint8Array(width * height * 3);
      for (let y = 0; y < height; y += 1)
        for (let x = 0; x < width; x += 1) data.set(colorOf(x, y), (y * width + x) * 3);
      const key = `Im${(count += 1)}`;
      const stream = doc.context.flateStream(data, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: width,
        Height: height,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8
      });
      page.node.setXObject(PDFName.of(key), doc.context.register(stream));
      parts.push(`q ${right - left} 0 0 ${top - bottom} ${left} ${bottom} cm /${key} Do Q`);
    };
    const write = (text, x, y, size = 10) =>
      parts.push(`BT /${fontName} ${size} Tf ${x} ${y} Td (${text}) Tj ET`);
    const draw = operators => parts.push(operators);
    make({ write, picture, draw });
    page.node.set(
      PDFName.of('Contents'),
      doc.context.register(doc.context.flateStream(parts.join('\n')))
    );
  }
  return doc.save();
}

const sentences = (write, count = 4) => {
  for (let at = 0; at < count; at += 1) write(SENTENCE, 60, 780 - at * 14);
};
const grid = (draw, columns, rows) => {
  for (const y of rows) draw(`${columns[0]} ${y} m ${columns.at(-1)} ${y} l S`);
  for (const x of columns) draw(`${x} ${rows[0]} m ${x} ${rows.at(-1)} l S`);
};
const figuresOf = ({ plan }) => {
  const found = [];
  const visit = node => {
    if (node.role === 'Figure') found.push(node);
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
  return found;
};
const reasonsOf = ({ report }) => report.needsPerson.map(({ page, reasons }) => [page, reasons]);
const keysOf = ({ content }) => content.flatMap(({ keys }) => keys);

describe('pictures that stand in no figure', () => {
  it('makes one figure out of the strips of a picture with names on it', async () => {
    const bytes = await fileOf(({ write, picture }) => {
      sentences(write);
      for (let at = 0; at < 12; at += 1)
        picture([60, 400 + at * 25, 530, 425 + at * 25], photoAt(at + 1), [120, 10]);
      for (let at = 0; at < 10; at += 1) write(`Street ${at}`, 80 + at * 40, 420 + at * 25);
    });
    const repaired = await repairPdf(bytes, { fileName: 'strips.pdf' });
    const [figure, ...others] = figuresOf(repaired).filter(
      ({ box }) => box[2] - box[0] > 400 && box[3] - box[1] > 250
    );
    assert.equal(others.length, 0);
    assert.equal(keysOf(figure).filter(key => key.startsWith('i')).length, 12);
    assert.ok(reasonsOf(repaired)[0][1].includes('picture-text'));
  });

  it('keeps the map over the title block of a plan', async () => {
    const bytes = await fileOf(({ write, picture, draw }) => {
      sentences(write);
      grid(draw, [60, 300, 530], [720, 690, 300, 270, 240]);
      write('Town of Sampleton', 70, 700);
      write('Plan 3', 310, 700);
      picture([70, 310, 520, 680]);
      write('Scale 1:1000', 70, 280);
      write('Date 1.1.2020', 310, 280);
      write('Drawn by Meyer', 70, 250);
      write('Sheet 2', 310, 250);
    });
    const repaired = await repairPdf(bytes, { fileName: 'plan.pdf' });
    assert.equal(figuresOf(repaired).length, 1);
    assert.ok(reasonsOf(repaired)[0][1].includes('picture-text'));
  });

  it('leaves the paper of the pages alone', async () => {
    const onPaper =
      colorOf =>
      ({ write, picture }) => {
        picture([0, 0, 595, 842], colorOf);
        sentences(write, 12);
      };
    for (const makers of [
      [onPaper(pale)],
      // The same photo behind the text of every page.
      [onPaper(photoAt()), onPaper(photoAt()), onPaper(photoAt()), onPaper(photoAt())]
    ]) {
      const repaired = await repairPdf(await fileOf(...makers), { fileName: 'paper.pdf' });
      const plan = { children: repaired.plan.children.filter(({ role }) => role !== 'Figure') };
      assert.deepEqual(await findLostPictures(await fileOf(...makers), plan, repaired.pages), []);
    }
  });

  it('finds the photo behind the text of one page', async () => {
    const bytes = await fileOf(({ write, picture }) => {
      picture([0, 0, 595, 842]);
      sentences(write, 12);
    });
    const { plan, pages } = await repairPdf(bytes, { fileName: 'cover.pdf' });
    const rest = { children: plan.children.filter(({ role }) => role !== 'Figure') };
    const lost = await findLostPictures(bytes, rest, pages);
    assert.deepEqual(
      lost.map(({ page, shapes }) => [page, shapes.length]),
      [[0, 1]]
    );
  });

  it('believes an author who marked a picture as decoration, and nobody else', async () => {
    const bytes = await fileOf(({ write, picture, draw }) => {
      sentences(write);
      draw('/Artifact BMC');
      picture([60, 420, 530, 700]);
      draw('EMC');
      picture([60, 100, 530, 380], photoAt(3));
    });
    const { plan, pages } = await repairPdf(bytes, { fileName: 'marked.pdf' });
    const rest = { children: plan.children.filter(({ role }) => role !== 'Figure') };
    const tops = lost => lost.map(({ box }) => Math.round(box[3])).sort((a, b) => a - b);
    assert.deepEqual(tops(await findLostPictures(bytes, rest, pages, true)), [380]);
    assert.deepEqual(tops(await findLostPictures(bytes, rest, pages)), [380, 700]);
  });

  it('tells the pages on which a later step lost a picture', () => {
    const figure = (page, key) => ({ role: 'Figure', content: [{ page, keys: [key] }] });
    const table = { role: 'Table', children: [figure(2, 'i4')] };
    const known = picturesIn({ children: [figure(0, 'i0'), figure(1, 'i0'), table] });
    assert.deepEqual([...pagesWithLoss(known, { children: [figure(0, 'i0')] })], [1, 2]);
  });
});

describe('charts on a photo', () => {
  const line = (text, x, y, size = 8) => ({
    text,
    size,
    box: [x, y, x + text.length * 0.5 * size, y + size]
  });
  const PAGE = 595 * 842;
  const values = [240, 215, 190, 170, 150];

  it('takes white level bars that are as long as the numbers behind them say', () => {
    const shapes = values.flatMap((value, row) =>
      // Each bar is cut into pieces.
      [0, 1].map(half => ({
        key: `p${row}${half}`,
        box: [
          60 + (half * value) / 2,
          600 - row * 25,
          60 + ((half + 1) * value) / 2,
          620 - row * 25
        ],
        points: 5,
        isFilled: true,
        color: [255, 255, 255]
      }))
    );
    const lines = [
      ...values.map((value, row) => line(`${value * 10}`, 310, 606 - row * 25)),
      ...[0, 1000, 2000].map(value =>
        line(`${value}`, 60 + value / 10 - `${value}`.length * 2, 480)
      )
    ];
    const [chart, ...others] = provenCharts(lines, shapes, PAGE);
    assert.equal(others.length, 0);
    assert.equal(chart.shapes.length, 10);
    // Five values, three numbers of the axis, and the axis as one line.
    assert.equal(chart.words.length, 9);
    // Without the axis, which proves the bars alone.
    const wrong = lines.slice(0, 5).map((own, at) => line(`${900 + at}`, 310, own.box[1]));
    assert.deepEqual(provenCharts(wrong, shapes, PAGE), []);
  });

  it('takes pictures that reach from the lowest number of an axis to the highest', () => {
    const numbers = [0, 10, 20, 30, 40].map(value => line(`${value}`, 60, 300 + value * 5));
    const tile = (key, box) => ({ key, box, isPicture: true });
    const photo = tile('i0', [0, 0, 595, 842]);
    const tiles = [tile('i1', [80, 304, 280, 504]), tile('i2', [280, 304, 480, 504])];
    const [chart, ...others] = provenCharts(numbers, [photo, ...tiles], PAGE);
    assert.equal(others.length, 0);
    assert.deepEqual(
      chart.shapes.map(({ key }) => key),
      ['i1', 'i2']
    );
    assert.deepEqual(provenCharts(numbers, [photo], PAGE), []);
  });
});
