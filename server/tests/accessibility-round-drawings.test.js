// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words along a circle, numbers on coloured pins, regions of several areas, arrows that end before
 * their box and texts that explain the parts of a chart: what the file proves about them is said, and
 * nothing of it is read in pieces.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import {
  curvedTextsIn,
  ringsOf,
  roundTable
} from '../services/documents/accessibility/engine/curvedTexts.js';
import { factsOf } from '../services/documents/accessibility/engine/chartFacts.js';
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
const BLUE = rgb(0.1, 0.3, 0.7);
const RED = rgb(0.8, 0.1, 0.1);
const LIGHT = rgb(0.75, 0.8, 0.95);

async function pageOf(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, size = 9) => page.drawText(text, { x, y, size, font });
  /** Letter by letter along a circle; `isBelow`: in its lower half, with the feet outside. */
  const curve = (text, [x, y], radius, { size = 9, at = 90, isBelow = false } = {}) => {
    const way = isBelow ? 1 : -1;
    const turnOf = width => ((width / radius) * 180) / Math.PI;
    let angle = at - (way * turnOf(font.widthOfTextAtSize(text, size))) / 2;
    for (const letter of text) {
      const own = (angle * Math.PI) / 180;
      const place = { x: x + radius * Math.cos(own), y: y + radius * Math.sin(own) };
      const rotate = degrees(angle + way * 90);
      if (letter !== ' ') page.drawText(letter, { ...place, size, font, rotate });
      angle += way * turnOf(font.widthOfTextAtSize(letter, size));
    }
  };
  PROSE.forEach((line, at) => write(line, 60, 780 - 14 * at, 11));
  draw({ page, write, curve });
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const allOf = nodes => nodes.flatMap(node => [node, ...allOf(node.children || [])]);
const figuresOf = ({ plan }) => allOf(plan.children).filter(({ role }) => role === 'Figure');
const textOutside = ({ plan }) =>
  allOf(plan.children)
    .filter(({ role }) => role !== 'Figure')
    .map(({ text }) => text || '')
    .join(' ');

async function pictureOf(draw) {
  const bytes = await pageOf(draw);
  const repaired = await repairPdf(bytes);
  const figures = figuresOf(repaired);
  assert.equal(figures.length, 1, 'the drawing is one picture');
  const [picture] = await picturesOf(bytes, figures, repaired.plan, repaired.pages);
  const say = (more, language = 'en') =>
    wordsOf(
      {
        kind: 'content',
        description: 'What the office did.',
        unit: '',
        values: [],
        legend: [],
        places: [],
        others: [],
        boxes: [],
        north: 'none',
        sure: true,
        ...more
      },
      { ...picture, language }
    );
  return { picture, repaired, say };
}

const MIDDLE = [300, 520];
const PHASES = ['Start', 'Growth', 'Change'];
const SECTORS = ['Trade and industry', 'Information services', 'Technical planning'];
const COUNTS = [
  [2, 13, 0],
  [1, 3, 4],
  [0, 8, 5]
];

/** Three rings with a name each at the top, three parts below, and a number in every field. */
const rings =
  ({ counts = COUNTS, more = () => {} } = {}) =>
  tools => {
    const [x, y] = MIDDLE;
    [150, 120, 90, 60].forEach((size, at) =>
      tools.page.drawCircle({ x, y, size, color: at % 2 ? rgb(1, 1, 1) : LIGHT })
    );
    PHASES.forEach((name, at) =>
      tools.curve(name, MIDDLE, 52, { at: 210 + 60 * at, isBelow: true })
    );
    SECTORS.forEach((name, at) => tools.curve(name, MIDDLE, 72 + 30 * at));
    counts.forEach((own, ring) =>
      own.forEach((count, at) => {
        if (count !== null)
          tools.curve(String(count), MIDDLE, 78 + 30 * ring, { at: 210 + 60 * at, isBelow: true });
      })
    );
    more(tools);
  };

describe('words along a circle', () => {
  it('are whole words, and stay with their rings in one picture', async () => {
    const { picture, repaired } = await pictureOf(rings());
    const texts = picture.facts.labels.map(({ text }) => text);
    for (const name of [...PHASES, ...SECTORS]) assert.ok(texts.includes(name), name);
    assert.doesNotMatch(textOutside(repaired), /\d|Growth|Trade|plan/);
  });

  it('name each number of a round table, also those the answer leaves out', async () => {
    const { picture, say } = await pictureOf(rings());
    const fields = picture.facts.labels.filter(({ isInField }) => isInField);
    const found = fields.map(({ text, series, category }) => `${series}, ${category}: ${text}`);
    const wanted = SECTORS.flatMap((ring, row) =>
      PHASES.map((part, at) => `${ring}, ${part}: ${COUNTS[row][at]}`)
    );
    assert.deepEqual(found.sort(), wanted.sort());
    const value = { series: 'Trade', category: 'Growth', value: '13', from: 'label' };
    const { alt } = say({ kind: 'chart', values: [value] });
    assert.match(alt, /Trade and industry: (?:\w+ \d+(?:; )?){3}\. /);
    assert.match(alt, /Technical planning: .*Growth 8/);
    assert.doesNotMatch(alt, /missing/);
  });

  it('name no number when a field is empty', async () => {
    const counts = [COUNTS[0], [1, null, 4], COUNTS[2]];
    const { picture } = await pictureOf(rings({ counts }));
    assert.ok(picture.facts.labels.every(({ isInField }) => !isInField));
  });

  it('keep the unit of a number on their circle', async () => {
    const { picture } = await pictureOf(({ page, curve }) => {
      const [x, y] = MIDDLE;
      page.drawCircle({ x, y, size: 100, color: LIGHT });
      page.drawCircle({ x, y, size: 50, color: rgb(1, 1, 1) });
      curve('Own energy', MIDDLE, 75, { at: 150 });
      curve('35 %', MIDDLE, 75, { at: 90 });
      curve('45 %', MIDDLE, 75, { at: 30 });
    });
    const texts = picture.facts.labels.map(({ text }) => text);
    assert.deepEqual(texts.sort(), ['35 %', '45 %', 'Own energy']);
  });

  it('are none on a straight line, turned or not', () => {
    const letter = (char, x, y, turn) => {
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const text = { key: `${x},${y}`, fontSize: 10, matrix: [cos, sin, -sin, cos, x, y] };
      return { code: char.codePointAt(0), x, y, box: [x, y, x + 6, y + 8], text };
    };
    const line = turn =>
      [...'Main street'].map((char, at) =>
        letter(char, 100 + 6 * at * Math.cos(turn), 100 + 6 * at * Math.sin(turn), turn)
      );
    assert.deepEqual(curvedTextsIn(line(0)), []);
    assert.deepEqual(curvedTextsIn(line(0.6)), []);
    assert.equal(roundTable([]), null);
    assert.deepEqual(ringsOf([]), []);
  });
});

/** Areas with many corners, as on a map. */
const area = (page, x, y, wide, high, color) =>
  page.drawSvgPath(
    `M 0 0 L ${wide / 2} 1 L ${wide} 0 L ${wide - 1} ${high / 2} L ${wide} ${high} ` +
      `L ${wide / 2} ${high - 1} L 0 ${high} L 1 ${(2 * high) / 3} L 0 ${high / 3} Z`,
    { x, y: y + high, color }
  );
const pin = (page, x, y, color) =>
  page.drawSvgPath('M 0 6 C 0 -2 12 -2 12 6 C 12 11 7 14 6 20 C 5 14 0 11 0 6 Z', {
    x,
    y: y + 20,
    color
  });
/** Small rivers, as no other drawing than a map has so many. */
const rivers = (page, x, y) => {
  for (let own = 0; own < 110; own += 1)
    page.drawSvgPath('M 0 0 C 2 3 4 -3 7 0', {
      x: x + 30 * (own % 11),
      y: y + 24 * Math.floor(own / 11),
      borderColor: rgb(0.5, 0.7, 0.9),
      borderWidth: 0.5
    });
};

describe('numbers on the pins of a map', () => {
  const NUMBERS = ['120', '45', '18', '310', '64', '77', '25', '93'];
  const pins =
    (more = () => {}) =>
    tools => {
      const { page, write } = tools;
      area(page, 90, 420, 360, 270, rgb(0.93, 0.93, 0.9));
      rivers(page, 100, 440);
      NUMBERS.forEach((number, at) => {
        const [x, y] = [120 + 70 * (at % 4), 600 - 80 * Math.floor(at / 4)];
        pin(page, x, y, at % 3 ? BLUE : RED);
        write(number, x + 6 - 1.4 * number.length, y + 11, 5);
      });
      pin(page, 470, 650, RED);
      write('Plans that have begun', 488, 656, 8);
      pin(page, 470, 620, BLUE);
      write('Plans that are done', 488, 626, 8);
      more(tools);
      write('Map 1: New homes in the plans of the town', 100, 400, 10);
    };

  it('are all said, by the color of the pin and the legend', async () => {
    const { picture, say } = await pictureOf(pins());
    assert.deepEqual(
      picture.facts.pins.map(({ entry, numbers }) => [entry, ...numbers.toSorted()]),
      [0, 1].map(blue => [
        ['Plans that have begun', 'Plans that are done'][blue],
        ...NUMBERS.filter((_, at) => Boolean(at % 3) === Boolean(blue)).sort()
      ])
    );
    const { alt } = say();
    assert.match(alt, /Numbers on the signs of the map: Plans that have begun: 120, 310, 25\. /);
  });

  it('are not sorted when most numbers stand without a pin', async () => {
    const loose = ({ write }) =>
      ['11', '12', '14', '16'].forEach((number, at) => write(number, 130 + 70 * at, 470, 5));
    const { picture } = await pictureOf(pins(loose));
    assert.equal(picture.facts.pins, undefined);
  });
});

describe('a name that stands for several areas', () => {
  const NAMES = ['Northam', 'Eastham', 'Westham', 'Southam', 'Midham', 'Overham'];
  const regions =
    (parts = 4) =>
    ({ page, write }) => {
      rivers(page, 100, 440);
      NAMES.forEach((name, at) => {
        const [x, y] = [90 + 120 * (at % 3), 560 - 120 * Math.floor(at / 3)];
        for (let part = 0; part < parts; part += 1) {
          const high = 120 / parts;
          area(page, x, y + part * high, 118, high - 1, part % 2 ? LIGHT : rgb(0.95, 0.7, 0.7));
        }
        write(name, x + 40, y + (0.5 * 120) / parts - 3, 8);
      });
      [LIGHT, rgb(0.95, 0.7, 0.7)].forEach((color, at) => {
        page.drawRectangle({ x: 470, y: 640 - 20 * at, width: 12, height: 9, color });
        write(at ? 'more than 10 euros' : 'less than 10 euros', 488, 641 - 20 * at, 8);
      });
      write('Map 1: Rents in the districts', 100, 400, 10);
    };
  const entry = (name, text, part = false) => ({ name, class: text, value: '', part, sure: true });

  it('has the color of a part, and the text says so', async () => {
    const { picture, say } = await pictureOf(regions());
    assert.equal(picture.facts.isDivided, true);
    assert.match(requestOf(picture), /more colored areas than names/);
    const whole = say({ places: [entry('Northam', 'more than 10 euros')] });
    assert.match(whole.alt, /more than 10 euros: Northam/);
    assert.match(whole.alt, /the color is that of the area at the name/);
    const both = ['more than 10 euros', 'less than 10 euros'].map(text =>
      entry('Northam', text, true)
    );
    const { alt } = say({ places: both });
    assert.match(alt, /more than 10 euros: Northam \(partly\)/);
    assert.match(alt, /less than 10 euros: Northam \(partly\)/);
  });

  it('is no matter when each name has one area', async () => {
    const { picture, say } = await pictureOf(regions(1));
    assert.equal(picture.facts.isDivided, undefined);
    const { alt } = say({ places: [entry('Northam', 'more than 10 euros')] });
    assert.doesNotMatch(alt, /area at the name/);
  });

  it('is never said to have a part in a color that was measured otherwise', async () => {
    const { say } = await pictureOf(regions());
    const { alt } = say({ places: [entry('Northam', 'less than 10 euros', true)] });
    assert.doesNotMatch(alt, /less than 10 euros: Northam/);
  });
});

describe('arrows that end before their box', () => {
  const BLACK = rgb(0, 0, 0);
  const tip = (page, x, y, to) =>
    page.drawSvgPath(`M 0 0 L ${-6 * to} 5 L ${-6 * to} -5 Z`, { x, y, color: BLACK });
  const box = ({ page, write }, text, x, y) => {
    page.drawRectangle({ x, y, width: 110, height: 40, borderWidth: 0.7, borderColor: BLACK });
    write(text, x + 8, y + 17);
  };
  const arrow = (page, x, toX, y) => {
    page.drawLine({ start: { x: x + 5, y }, end: { x: toX - 5, y }, thickness: 1, color: BLACK });
    tip(page, x, y, -1);
    tip(page, toX, y, 1);
  };
  const way =
    (more = () => {}) =>
    tools => {
      ['Applicant', 'Town office', 'County'].forEach((text, at) =>
        box(tools, text, 60 + 170 * at, 600)
      );
      arrow(tools.page, 172, 228, 620);
      // Its right tip ends 16 points before the third box.
      arrow(tools.page, 342, 384, 620);
      more(tools);
    };

  it('lead to the first box on their way', async () => {
    const { say } = await pictureOf(way());
    assert.match(say().alt, /points both ways: “Town office”, “County”/);
  });
});

describe('texts that explain the parts of a chart', () => {
  const GROUPS = [
    'Old people (80 and more): they move to a home',
    'Elderly people (45 to 79): they mostly stay',
    'Families (30 to 44): they look for a house',
    'Students (18 to 29): they look for a flat'
  ];
  /** A chart with its letters, as the structure has it. */
  const factsIn = async texts => {
    const bytes = await pageOf(({ page, write }) => {
      [90, 60, 110].forEach((width, at) =>
        page.drawRectangle({ x: 200, y: 450 + 30 * at, width, height: 12, color: BLUE })
      );
      // Around one middle, as on a pyramid.
      texts.forEach((text, at) => write(text, 300 - 1.9 * text.length, 660 - 22 * at, 8));
    });
    const { pages } = await repairPdf(bytes);
    const [{ characters, shapes }] = pages;
    const keys = [
      ...characters.filter(({ y }) => y < 700).map(({ text }) => text.key),
      ...shapes.map(({ key }) => key)
    ];
    const box = [90, 430, 510, 680];
    const content = [{ page: 0, keys: [...new Set(keys)] }];
    const figure = { id: 1, role: 'Figure', box, content };
    return factsOf([figure], { children: [figure] }, pages).get(1);
  };

  it('are all heard, also those the answer leaves out', async () => {
    const facts = await factsIn(GROUPS);
    assert.deepEqual(facts.notes, GROUPS);
    const { alt } = wordsOf(
      {
        kind: 'chart',
        description:
          'Old people (80 and more) move to a home, families (30 to 44) look for a house, and ' +
          'students (18 to 29) look for a flat.',
        values: [],
        sure: true
      },
      { facts, near: '', language: 'en' }
    );
    assert.ok(alt.includes(GROUPS[1]), alt);
    assert.ok(!alt.includes(GROUPS[0]), alt);
  });

  it('are none when they are only names', async () => {
    const countries = ['France Italy Spain', 'Poland Latvia Estonia', 'Norway Iceland Malta'];
    assert.equal((await factsIn(countries)).notes, undefined);
  });

  it('are none with one remark only', async () => {
    assert.equal((await factsIn(GROUPS.slice(0, 1))).notes, undefined);
  });
});

describe('a heading below a picture', () => {
  const figure = {
    id: 1,
    role: 'Figure',
    box: [60, 400, 500, 700],
    content: [{ page: 0, keys: [] }]
  };
  const text = (id, role, box, words) => ({ id, role, box, text: words, content: figure.content });
  const titleWith = (...below) => factsOf([figure], { children: [figure, ...below] }).get(1).title;
  const heading = text(2, 'H2', [60, 370, 300, 385], 'Our plans for the bridge');
  const story = PROSE.join(' ');

  it('is no title of it when a paragraph follows', () => {
    assert.equal(titleWith(heading, text(3, 'P', [60, 320, 500, 365], story)), undefined);
  });

  it('is its title when nothing or only its source follows', () => {
    assert.equal(titleWith(heading), heading.text);
    const source = text(3, 'P', [60, 350, 500, 365], `Source: ${story}`);
    assert.equal(titleWith(heading, source), heading.text);
    const remark = text(3, 'P', [60, 350, 300, 365], 'Share of all people in percent');
    const later = text(4, 'P', [60, 300, 500, 345], story);
    assert.equal(titleWith(heading, remark, later), heading.text);
  });
});
