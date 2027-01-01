// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A diagram of boxes and lines is one picture. Its words come from the file, and who belongs to whom
 * from the lines. Tables, forms and boxes of a layout stay what they are.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  blocksIn,
  joinedLines,
  looseBoxesIn
} from '../services/documents/accessibility/engine/joinedBoxes.js';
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
        /Not certain, but probably below “Head of office Ada Moss”: Staff council Ben Hill\.$/
      );
      assert.ok(seen.confidence < 0.7);
      assert.equal(say({ boxes: [{ ...own, sure: false }] }).alt, open.alt);
    }
    assert.equal(say({ boxes: [{ box: '6', under: '77', sure: true }] }).alt, open.alt);
  });

  it('names a box by its whole heading and says no link from the summary', () => {
    const box = (lines, more) => ({ box: [0, 0, 9, 9], lines, ...more });
    const diagram = {
      boxes: [
        box(['Water quality/', 'River care', 'Ann Lee'], { heading: 2 }),
        box(['Digital tools and', 'Press', 'Tim Ode'], { heading: 2 }),
        box(['Ona Ray'])
      ],
      joints: [
        { over: [0], under: [1] },
        { over: [1], under: [2] }
      ],
      columns: [],
      groups: []
    };
    const { alt } = wordsOf(
      answerOf({
        description:
          'Organisation chart: Press hangs on the river care. It shows a small office with two levels.'
      }),
      { near: '', facts: { labels: [], diagram }, language: 'en' }
    );
    assert.equal(
      alt,
      'Organisation chart. It shows a small office with two levels. ' +
        'Below “Water quality/ River care Ann Lee”, joined by lines: Digital tools and Press Tim Ode. ' +
        'Below “Digital tools and Press”, joined by lines: Ona Ray.'
    );
  });

  it('leaves out phone numbers before it leaves out boxes, and counts those', () => {
    const many = (count, phone) => ({
      boxes: [
        { box: [0, 9, 9, 18], lines: ['Department 5'] },
        ...Array.from({ length: count }, (_, at) => ({
          box: [0, 0, 9, 8],
          lines: [`Unit ${at + 100}`, 'Roads, bridges and all signs along them', ...phone]
        }))
      ],
      joints: [{ over: [0], under: Array.from({ length: count }, (_, at) => at + 1) }],
      columns: [],
      groups: []
    });
    const tell = diagram =>
      wordsOf(answerOf(), { near: '', facts: { labels: [], diagram }, language: 'en' });
    const phone = ['Tel. 0123 456-789, Room 12'];
    assert.match(tell(many(100, phone)).alt, /Unit 199 .* Tel\. 0123 456-789, Room 12\.$/);
    const shorter = tell(many(180, phone));
    assert.match(shorter.alt, /Unit 279 Roads, bridges and all signs along them\.$/);
    assert.doesNotMatch(shorter.alt, /Tel|Room/);
    const names = tell(many(700, phone));
    assert.match(names.alt, /Unit 799\.$/);
    assert.ok(names.confidence < 0.7);
    const cut = tell(many(899 * 2, phone));
    assert.match(cut.alt, /; Unit \d+\. \d+ more boxes below “Department 5” are not named here\.$/);
    assert.ok(cut.alt.length <= 12000);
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

/** A way through an office: two questions, an arrow back, and words at the arrows. */
const way =
  (tip, isNamed = true) =>
  ({ page, write, line, box }) => {
    const fill = { color: BLACK, borderWidth: 0 };
    const draw = {
      filled: (path, x, y) => page.drawSvgPath(`${path}Z`, { x, y, ...fill }),
      open: (path, x, y) => page.drawSvgPath(path, { x, y, borderWidth: 0.7, borderColor: BLACK })
    }[tip];
    const down = (x, from, to) => {
      line(x, from, x, to);
      draw('M-4 -7L0 0L4 -7', x, to);
    };
    const right = (from, to, y) => {
      line(from, y, to, y);
      draw('M-7 -4L0 0L-7 4', to, y);
    };
    box(['Form comes in'], 200, 640);
    down(255, 640, 600);
    box(['Is it complete?'], 200, 560);
    down(255, 560, 500);
    box(['Send the answer'], 200, 460);
    right(310, 400, 580);
    box(['Ask for the rest'], 400, 560);
    line(455, 600, 455, 660);
    line(455, 660, 310, 660);
    draw('M7 -4L0 0L7 4', 310, 660);
    if (!isNamed) return;
    write('yes', 260, 527);
    write('no', 345, 584);
  };

describe('arrows between boxes', () => {
  for (const tip of ['filled', 'open']) {
    it(`are said with where they lead to and with their words, for ${tip} tips`, async () => {
      const { picture, say } = await pictureOf(way(tip));
      assert.match(requestOf(picture), /an arrow from 2 to 4 with the words "yes"/);
      const said = say();
      assert.equal(
        said.alt,
        'Organisation chart of the office. ' +
          'An arrow leads from “Form comes in” to: Is it complete?. ' +
          'Arrows lead from “Is it complete?” to: Ask for the rest (the arrow says “no”); ' +
          'Send the answer (the arrow says “yes”). ' +
          'An arrow leads from “Ask for the rest” to: Form comes in.'
      );
      assert.ok(said.confidence >= 0.7);
      assert.match(
        say({}, 'de').alt,
        /Von „Is it complete\?“ führen Pfeile zu: Ask for the rest \(am Pfeil steht „no“\);/
      );
    });
  }

  it('leave words that stand away from the lines on their own', async () => {
    const { say } = await pictureOf(page => {
      way('filled', false)(page);
      page.write('later', 470, 620);
    });
    assert.match(say().alt, /More text in the picture: later\.$/);
    assert.doesNotMatch(say().alt, /the arrow says/);
  });

  it('can be one wide shape each', async () => {
    const { say } = await pictureOf(({ page, box }) =>
      ['Ask', 'Check', 'Decide'].forEach((name, at) => {
        box([name], 60 + 160 * at, 600);
        if (at)
          page.drawSvgPath('M0 -5H24V-12L40 0L24 12V5H0Z', {
            x: 15 + 160 * at,
            y: 620,
            color: BLACK
          });
      })
    );
    assert.match(
      say().alt,
      /An arrow leads from “Ask” to: Check\. An arrow leads from “Check” to: Decide\./
    );
  });

  it('point both ways with two tips, and nowhere without one', async () => {
    const { say } = await pictureOf(({ page, line, box }) => {
      const tip = (path, x, y) => page.drawSvgPath(`${path}Z`, { x, y, color: BLACK });
      box(['Town'], 60, 600);
      box(['County'], 230, 600);
      box(['State'], 400, 600);
      line(170, 620, 230, 620);
      tip('M-7 -4L0 0L-7 4', 230, 620);
      tip('M7 -4L0 0L7 4', 170, 620);
      line(340, 620, 400, 620);
    });
    assert.match(say().alt, /Joined by an arrow that points both ways: “Town”, “County”\./);
    assert.match(say().alt, /Joined by a line: “County”, “State”\./);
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

  it('are one name when they stand close below each other', () => {
    const line = (text, x, y, width) => ({
      text,
      box: [x, y, x + width, y + 9],
      size: 9,
      font: 'a'
    });
    const lines = [
      line('Staff care/', 100, 100, 60),
      line('Equal rights', 200, 100, 60),
      line('Health', 115, 90, 30),
      line('Advice', 100, 60, 40)
    ];
    assert.deepEqual(blocksIn(lines), ['Staff care/ Health', 'Equal rights', 'Advice']);
  });

  it('in capitals lose a hyphen only when a word proves it', () => {
    const line = (text, at) => ({ text, box: [0, 90 - 10 * at, 50, 99 - 10 * at], size: 9 });
    const told = (...texts) => blocksIn([...texts.map(line)]);
    assert.deepEqual(told('FORSCHUNGSBEAUF-', 'TRAGTER/FORSCHUNGS-', 'BEAUFTRAGTE'), [
      'FORSCHUNGSBEAUFTRAGTER/FORSCHUNGSBEAUFTRAGTE'
    ]);
    assert.deepEqual(told('NORDRHEIN-', 'WESTFALEN'), ['NORDRHEIN-WESTFALEN']);
  });

  it('become one text, with words that go on in the next line', () => {
    assert.equal(joinedLines(['For-', 'schung']), 'Forschung');
    assert.equal(joinedLines(['IT-', 'Umsetzung']), 'IT-Umsetzung');
    assert.equal(joinedLines(['Arten-', 'und Biotopschutz', '______']), 'Arten- und Biotopschutz');
  });
});

describe('lines from box to box in a drawing', () => {
  const fill = (box, more = {}) => ({
    box,
    isFilled: true,
    points: 5,
    color: [9, 9, 9],
    ...more
  });
  const names = ['Aa', 'Bb', 'Cc', 'Dd'];
  const placeOf = at => [
    100 * (at % 4),
    200 - 60 * (at >> 2),
    100 * (at % 4) + 50,
    220 - 60 * (at >> 2)
  ];
  const boxes = Array.from({ length: 12 }, (_, at) => fill(placeOf(at)));
  const lines = boxes.map(({ box }, at) => ({
    text: `${names[at % 4]}${at >> 2}`,
    box: [box[0] + 5, box[1] + 5, box[0] + 30, box[1] + 15],
    size: 10
  }));
  const page = [0, 0, 600, 600];
  const chainsOf = shapes =>
    looseBoxesIn(lines, [...boxes, ...shapes], page, [0, 0, 350, 220]).chains;
  const dot = (x, y, color = [1, 2, 3]) =>
    fill([x - 2, y - 2, x + 2, y + 2], { points: 13, hasCurves: true, color });
  const stroke = box => ({ box, isLine: true, isFilled: false, points: 2 });

  it('is measured at its two round ends, also where others cross it', () => {
    const curve = (box, color = [1, 2, 3]) => fill(box, { points: 60, hasCurves: true, color });
    const shapes = [
      ...[curve([25, 160, 225, 200]), dot(25, 200), dot(225, 160)],
      ...[curve([25, 160, 225, 200], [4, 5, 6]), dot(225, 200, [4, 5, 6]), dot(25, 160, [4, 5, 6])]
    ];
    assert.deepEqual(chainsOf(shapes), [
      [0, 6],
      [2, 4]
    ]);
    // Ends of another color belong to something else.
    assert.deepEqual(
      chainsOf([curve([25, 160, 225, 200]), dot(25, 200), dot(225, 160, [7, 7, 7])]),
      []
    );
  });

  it('is followed when it is straight, and not where it meets another one', () => {
    const down = stroke([24.5, 90, 25.5, 205]);
    assert.deepEqual(chainsOf([down]), [[0, 4, 8]]);
    assert.deepEqual(chainsOf([down, stroke([25, 179.5, 300, 180.5])]), []);
  });
});
