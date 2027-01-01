// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Empty backs of scanned sheets: nobody has to look at them. Whatever somebody may have written on
 * a page, however faint, still goes to a person.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { isBlank } from '../services/documents/accessibility/engine/blankPages.js';
import { usePdfium } from '../services/documents/accessibility/engine/readDocument.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

/** A4 with two pixels a point. */
const [WIDTH, HEIGHT] = [1190, 1684];
const MM = 5.67;

/** The same grain in every run. */
function randomOf(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** A sheet of paper. `paint(x, y)` says by how much a pixel is darker than the paper. */
function sheet(paint = () => 0, { grain = 6, paper = [250, 249, 244] } = {}) {
  const random = randomOf(7);
  const data = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const darker = paint(x, y) + (random() + random() - 1) * grain;
      for (let channel = 0; channel < 3; channel += 1)
        data[(y * WIDTH + x) * 4 + channel] = Math.max(0, Math.min(255, paper[channel] - darker));
    }
  }
  return { width: WIDTH, height: HEIGHT, data };
}

/** What `draw` puts on a page, in points from the upper left: how dark each pixel is, 0 to 1. */
async function inkOf(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.moveTo(0, 842);
  draw(page, font);
  const document = await (await usePdfium()).loadDocument(new Uint8Array(await doc.save()));
  try {
    const options = { scale: 2, render: 'bitmap', colorSpace: 'Gray' };
    const { data, width, height } = await document.getPage(0).render(options);
    assert.deepEqual([width, height], [WIDTH, HEIGHT]);
    return (x, y) => 1 - data[y * WIDTH + x] / 255;
  } finally {
    document.destroy();
  }
}
const withInk = async (draw, step, also = () => 0) => {
  const ink = await inkOf(draw);
  return (x, y) => step * ink(x, y) + also(x, y);
};

const shadow = (x, y) => Math.max(0, 90 - 3 * (WIDTH - 1 - x)) + Math.max(0, 50 - 4 * y);
const disc = (centerX, centerY, reach) => (x, y) => Math.hypot(x - centerX, y - centerY) < reach;
const holes = [-40, 40].map(off => disc(12 * MM, HEIGHT / 2 + off * MM, 3 * MM));
const path = (own, borderWidth, more) => page => page.drawSvgPath(own, { borderWidth, ...more });
const WRITING = path('M150 250 q10 -20 20 0 t20 0 t20 0 q5 15 15 -5 t25 0 t20 5', 1.5);
const text =
  (words, size, x = 280, y = 800) =>
  (page, font) =>
    page.drawText(words, { x, y: 842 - y, size, font });

describe('a page that shows nothing', () => {
  const blanks = {
    'white paper': sheet(undefined, { grain: 0, paper: [255, 255, 255] }),
    'the grain of the paper': sheet(),
    'strong grain on yellow paper': sheet(undefined, { grain: 14, paper: [244, 236, 214] }),
    'a shadow at two edges': sheet(shadow),
    'a black bar where the sheet ended': sheet(x => (x > WIDTH - 25 ? 220 : 0)),
    'punch holes': sheet((x, y) => (holes.some(isIn => isIn(x, y)) ? 200 : 0)),
    'some specks of dust': sheet((x, y) =>
      [
        [200, 300],
        [700, 800],
        [1000, 1200]
      ].some(([a, b]) => Math.hypot(x - a, y - b) < 2)
        ? 120
        : 0
    ),
    'fine dust all over': sheet((x, y) => (x % 120 < 2 && (y + x) % 150 < 2 ? 120 : 0))
  };
  for (const [name, picture] of Object.entries(blanks))
    it(`is blank with ${name}`, () => assert.equal(isBlank(picture), true));
});

describe('a page that shows something, however little', () => {
  const faint = {
    'faint handwriting': () => withInk(WRITING, 14),
    'faint handwriting beside a shadow and holes': () =>
      withInk(WRITING, 20, (x, y) => shadow(x, y) + (holes.some(own => own(x, y)) ? 200 : 0)),
    'a page number': () => withInk(text('7', 9), 120),
    'a light page number': () => withInk(text('- 12 -', 9), 25),
    'a page number in the shadow of the edge': () =>
      withInk(text('12', 10, 579, 400), 90, x => (x > WIDTH - 42 ? 40 : 0)),
    'a light stamp': () =>
      withInk((page, font) => {
        page.drawCircle({ x: 350, y: 590, size: 55, borderWidth: 3 });
        text('EINGANG', 17, 310, 255)(page, font);
      }, 12),
    'a soft stamp without an edge': () =>
      withInk(page => page.drawRectangle({ x: 250, y: 550, width: 130, height: 45 }), 9),
    'a single thin line': () => withInk(path('M50 450 H500', 0.5), 60),
    'a line from edge to edge': () => withInk(path('M0 450 H595', 1), 60),
    'one round mark where a hole could be': () =>
      withInk(page => page.drawCircle({ x: 34, y: 542, size: 8.5 }), 200),
    'a faint line in pieces, two millimeters apart': async () => (x, y) =>
      x > 300 && x < 500 && x % 14 < 2 && y > 700 && y < 703 ? 60 : 0,
    'a dotted line': () => withInk(path('M100 450 H400', 2, { borderDashArray: [2, 3.5] }), 80)
  };
  for (const [name, paint] of Object.entries(faint))
    it(`is not blank with ${name}`, async () => assert.equal(isBlank(sheet(await paint())), false));

  it('is not blank with a yellow mark that is light in grey', () => {
    const picture = sheet();
    for (let y = 600; y < 640; y += 1)
      for (let x = 300; x < 500; x += 1) picture.data[(y * WIDTH + x) * 4] -= 30;
    assert.equal(isBlank(picture), false);
  });

  it('is not blank when it is dark, or so rough that a line could hide', () => {
    assert.equal(isBlank(sheet(undefined, { paper: [90, 90, 90] })), false);
    assert.equal(isBlank(sheet(undefined, { grain: 80 })), false);
  });
});

describe('a file with the empty back of a sheet', () => {
  const scanOf = (doc, { data }) => {
    const colors = data.filter((_, at) => at % 4 < 3);
    const settings = { Type: 'XObject', Subtype: 'Image', Width: WIDTH, Height: HEIGHT };
    return doc.context.register(
      doc.context.flateStream(colors, {
        ...settings,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8
      })
    );
  };
  async function fileOf(pictures, prepare = () => {}) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([595, 842]).drawText('Die Gemeinde gibt das bekannt.', { x: 60, y: 700, font });
    for (const picture of pictures) {
      const page = doc.addPage([595, 842]);
      page.node.setXObject(PDFName.of('Scan'), scanOf(doc, picture));
      const content = doc.context.flateStream('q 595 0 0 842 0 0 cm /Scan Do Q');
      page.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(content)]));
      prepare(page, font);
    }
    return doc.save();
  }
  const figuresIn = nodes =>
    nodes.flatMap(({ role, children = [] }) => [
      ...(role === 'Figure' ? [role] : []),
      ...figuresIn(children)
    ]);

  it('is not read, not described, and not put on the list', async () => {
    const asked = [];
    const readScan = async ({ page }) => void asked.push(page);
    const writing = await withInk(WRITING, 20);
    const bytes = await fileOf([sheet(shadow), sheet(writing)]);
    const described = [];
    const describeFigures = async figures => {
      described.push(...figures.flatMap(({ content }) => content.map(({ page }) => page)));
      return new Map();
    };
    const { plan, report } = await repairPdf(bytes, { fontProgram, readScan, describeFigures });
    assert.deepEqual(asked, [2]);
    assert.deepEqual([...new Set(described)], [2]);
    assert.equal(figuresIn(plan.children).length, 1);
    assert.deepEqual(
      report.needsPerson.map(({ page }) => page),
      [3]
    );
    assert.ok(report.needsPerson[0].reasons.includes('scanned'));
  });

  it('is recognised without a text recognition, also when all pages are empty', async () => {
    const { report, bytes } = await repairPdf(await fileOf([sheet(), sheet(shadow)]), {
      fontProgram
    });
    assert.deepEqual(report.needsPerson, []);
    assert.ok(bytes.length);
  });

  it('stays on the list when the file has text on it', async () => {
    const bytes = await fileOf([sheet()], (page, font) =>
      page.drawText('7', { x: 300, y: 30, size: 9, font })
    );
    const { report } = await repairPdf(bytes, { fontProgram });
    assert.deepEqual(
      report.needsPerson.map(({ page }) => page),
      [2]
    );
  });
});
