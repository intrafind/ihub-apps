// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A diagram of boxes and lines is one picture. Its words come from the file, and who belongs to whom
 * from the lines. Tables, forms and boxes of a layout stay what they are.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { joinedLines } from '../services/documents/accessibility/engine/joinedBoxes.js';
import { linesOf } from '../services/documents/accessibility/engine/legends.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import {
  requestOf,
  wordsOf
} from '../services/documents/accessibility/service/describePictures.js';
import { picturesOf } from '../services/documents/accessibility/service/pagePictures.js';

const PROSE = [
  'The office is open on every working day from eight in the morning',
  'and nobody has to wait for longer than a few minutes at the counter.'
];
const BLACK = rgb(0, 0, 0);

/** A page with two lines of prose and what `draw` adds to it. */
async function pageOf(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, size = 9) => page.drawText(text, { x, y, size, font });
  const line = (x, y, toX, toY) =>
    page.drawLine({ start: { x, y }, end: { x: toX, y: toY }, thickness: 0.7, color: BLACK });
  const box = (texts, x, y, width = 110, height = 40) => {
    page.drawRectangle({ x, y, width, height, borderWidth: 0.7, borderColor: BLACK });
    texts.forEach((text, at) => write(text, x + 8, y + height - 14 - 12 * at));
  };
  PROSE.forEach((text, at) => write(text, 60, 780 - 14 * at, 11));
  draw({ doc, page, write, line, box });
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const allOf = nodes => nodes.flatMap(node => [node, ...allOf(node.children || [])]);
const figuresOf = ({ plan }) => allOf(plan.children).filter(({ role }) => role === 'Figure');
const reasonsOf = ({ report }) => report.needsPerson.flatMap(({ reasons }) => reasons);
const textOutside = ({ plan }) =>
  allOf(plan.children)
    .filter(({ role }) => role !== 'Figure')
    .map(({ text }) => text || '')
    .join(' ');

/** An office with three departments; the first one has two units below it in one column. */
const office =
  (more = () => {}) =>
  page => {
    const { box, line } = page;
    box(['Head of office', 'Ada Moss'], 240, 640);
    line(295, 640, 295, 610);
    line(115, 610, 475, 610);
    ['Roads', 'Schools', 'Parks'].forEach((name, at) => {
      const x = 60 + 180 * at;
      line(x + 55, 610, x + 55, 590);
      box([`Department ${at + 1}`, name], x, 550);
    });
    line(115, 550, 115, 530);
    box(['Unit 11', 'Bridges'], 60, 490);
    box(['Unit 12', 'Signs'], 60, 450);
    more(page);
  };

const answerOf = more => ({
  kind: 'content',
  description: 'Organisation chart of the office.',
  unit: '',
  values: [],
  legend: [],
  places: [],
  others: [],
  boxes: [],
  north: 'none',
  sure: true,
  ...more
});

/** The picture of the only figure, as the model gets it, and what is said for an answer. */
async function pictureOf(draw) {
  const bytes = await pageOf(draw);
  const result = await repairPdf(bytes);
  const figures = figuresOf(result);
  assert.equal(figures.length, 1);
  const [picture] = await picturesOf(result.bytes, figures, result.plan, result.pages);
  return {
    result,
    picture,
    say: (more, language = 'en') => wordsOf(answerOf(more), { ...picture, language })
  };
}

describe('a diagram of boxes that lines join', () => {
  it('is one figure with its words, for a person until it is described', async () => {
    const result = await repairPdf(await pageOf(office()));
    const [figure, ...others] = figuresOf(result);
    assert.equal(others.length, 0);
    assert.match(figure.text, /Head of office.*Department 3.*Signs/s);
    assert.doesNotMatch(textOutside(result), /Department|Unit/);
    assert.match(textOutside(result), /nobody has to wait/);
    assert.ok(reasonsOf(result).includes('picture-text'));
    assert.ok(!reasonsOf(result).includes('unsure-table'));
  });

  it('says what hangs on what as the lines say it, with the words of the file', async () => {
    const { picture, say } = await pictureOf(office());
    const request = requestOf(picture);
    assert.match(request, /\[1\] Head of office Ada Moss/);
    assert.match(request, /lines from 1 down to 2, 3, 4/);
    const said = say();
    assert.equal(
      said.alt,
      'Organisation chart of the office. ' +
        'Below “Head of office Ada Moss”, joined by lines: Department 1 Roads; Department 2 Schools; Department 3 Parks. ' +
        'Below “Department 1”, in one column: Unit 11 Bridges; Unit 12 Signs.'
    );
    assert.ok(said.confidence >= 0.7);
    // The drawing wins over the model.
    assert.equal(say({ boxes: [{ box: '4', under: '2', sure: true }] }).alt, said.alt);
    assert.match(say({}, 'de').alt, /Unter „Department 1“, in einer Spalte: Unit 11 Bridges;/);
  });

  it('says that a link is not certain where only the model saw it', async () => {
    const alone = ({ box }) => box(['Staff council', 'Ben Hill'], 300, 490);
    const { picture, say } = await pictureOf(office(alone));
    assert.match(requestOf(picture), /Nothing was measured for the boxes 6/);
    const open = say();
    assert.match(open.alt, /Boxes whose connection is not certain: Staff council Ben Hill\.$/);
    assert.ok(open.confidence < 0.7);
    for (const own of [
      { box: '6', under: '1' },
      { box: 'Staff council Ben Hill', under: 'Head of office' }
    ]) {
      const seen = say({ boxes: [{ ...own, sure: true }] });
      assert.match(
        seen.alt,
        /Not certain, but probably below “Head of office”: Staff council Ben Hill\.$/
      );
      assert.ok(seen.confidence < 0.7);
      assert.equal(say({ boxes: [{ ...own, sure: false }] }).alt, open.alt);
    }
    assert.equal(say({ boxes: [{ box: '6', under: '77', sure: true }] }).alt, open.alt);
  });

  it('says the words of a picture without letters as not certain', () => {
    const said = wordsOf(
      answerOf({
        boxes: [
          { box: 'Roads', under: 'Head', sure: true },
          { box: 'Parks', under: 'Head', sure: true },
          { box: 'Council', under: 'Head', sure: false }
        ]
      }),
      { near: '', facts: { labels: [] }, language: 'en' }
    );
    assert.match(said.alt, /Not certain, but probably below “Head”: Roads; Parks\./);
    assert.match(said.alt, /Boxes whose connection is not certain: Council\.$/);
    assert.ok(said.confidence < 0.7);
  });

  it('says titled frames with the boxes in them', async () => {
    const { say } = await pictureOf(({ page, write, box }) =>
      ['1.1 Networks', '1.2 Servers', '1.10 Buildings'].forEach((title, at) => {
        const y = 600 - 90 * at;
        page.drawRectangle({
          x: 60,
          y,
          width: 470,
          height: 76,
          borderWidth: 0.7,
          borderColor: BLACK
        });
        write(title, 66, y + 62);
        ['Plan', 'Build', 'Watch', 'Repair'].forEach((name, own) =>
          box([`${name} ${at + 1}`], 70 + 114 * own, y + 10, 104, 36)
        );
      })
    );
    const { alt } = say();
    assert.match(alt, /In the field “1\.1 Networks”: Plan 1; Build 1; Watch 1; Repair 1\./);
    assert.ok(alt.indexOf('1.2 Servers') < alt.indexOf('1.10 Buildings'));
  });
});

describe('boxes that are no diagram', () => {
  const noFigure = async draw =>
    assert.equal(figuresOf(await repairPdf(await pageOf(draw))).length, 0);

  it('stay a table when they touch each other', () =>
    noFigure(({ box }) => {
      for (let row = 0; row < 5; row += 1) {
        ['Road', 'Length', 'State', 'Year'].forEach((name, column) =>
          box([row ? `${name} ${row}` : name], 60 + 110 * column, 640 - 24 * row, 110, 24)
        );
      }
    }));

  it('stay text in a layout without lines between them', () =>
    noFigure(({ box }) =>
      ['Opening hours', 'How to find us', 'Contact'].forEach((title, at) =>
        box([title, 'Monday to Friday', 'in the town hall'], 60 + 170 * at, 600, 150, 60)
      )
    ));

  it('stay a form with fields to fill in', async () => {
    const result = await repairPdf(
      await pageOf(page => {
        office()(page);
        const field = page.doc.getForm().createTextField('name');
        field.addToPage(page.page, { x: 250, y: 560, width: 80, height: 12 });
      })
    );
    assert.equal(figuresOf(result).length, 0);
  });
});

describe('lines of a box', () => {
  it('keep words with joined letters whole', () => {
    const text = { key: 'a', fontSize: 10, matrix: [1, 0, 0, 1, 0, 0] };
    const letter = (char, left, right, x = left) => ({
      code: char.codePointAt(0),
      box: [left, 0, right, 10],
      x,
      y: 0,
      text
    });
    const word = [
      letter('P', 0, 5),
      letter('f', 5, 8),
      // `l` is the second half of one sign, and the space lies in it.
      letter('l', 8, 11, 5),
      letter(' ', 9, 10),
      letter('e', 11, 16),
      letter(' ', 16, 19),
      letter('B', 19, 24)
    ];
    assert.deepEqual(
      linesOf(word).map(line => line.text),
      ['Pfle B']
    );
  });

  it('become one text, with words that go on in the next line', () => {
    assert.equal(joinedLines(['For-', 'schung']), 'Forschung');
    assert.equal(joinedLines(['IT-', 'Umsetzung']), 'IT-Umsetzung');
    assert.equal(joinedLines(['Arten-', 'und Biotopschutz', '______']), 'Arten- und Biotopschutz');
  });
});
