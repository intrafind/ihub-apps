// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Drawn charts are one figure with their labels, and the reading list shows the letters of the new file. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareLetters } from '../services/documents/accessibility/engine/finalLetters.js';
import { gatherCharts } from '../services/documents/accessibility/engine/gatherCharts.js';
import { readingView } from '../services/documents/accessibility/engine/readingView.js';

/** A page of texts and shapes with a plan that has a node for each text. */
function sheet() {
  const characters = [];
  const shapes = [];
  const children = [];
  let id = 0;
  const node = (role, more) => {
    id += 1;
    const made = { id, role, ...more };
    children.push(made);
    return made;
  };
  /** Each letter is half as wide as it is high; `turned`: the text runs up the page. */
  const write = (
    lines,
    x,
    y,
    { role = 'P', size = 8, step = 1.2, turned = false, ...more } = {}
  ) => {
    const key = `${characters.length}`;
    const matrix = turned ? [0, 1, -1, 0, x, y] : [1, 0, 0, 1, x, y];
    const text = { key, fontSize: size, matrix, font: { name: 'Plain' } };
    [lines].flat().forEach((line, row) => {
      [...line].forEach((char, at) => {
        const [left, low] = turned
          ? [x, y + at * 0.5 * size]
          : [x + at * 0.5 * size, y - row * step * size];
        const box = turned
          ? [left - size, low, left, low + 0.5 * size]
          : [left, low, left + 0.5 * size, low + size];
        characters.push({ code: char.codePointAt(0), box, x: left, y: low, text });
      });
    });
    return node(role, {
      text: [lines].flat().join(' '),
      content: [{ page: 0, keys: [key] }],
      ...more
    });
  };
  const draw = (box, more = {}) => {
    const key = `p${shapes.length}`;
    shapes.push({ key, box, points: 5, isFilled: true, color: [0, 0, 200], ...more });
    return key;
  };
  const figure = (box, keys, more = {}) =>
    node('Figure', { alt: '', box, isPicture: false, content: [{ page: 0, keys }], ...more });
  const gather = () => {
    const plan = { children, pages: [{}] };
    const pages = [{ index: 0, characters, shapes, annotations: [], pageBox: [0, 0, 595, 842] }];
    return { plan, pages, stats: gatherCharts(plan, pages) };
  };
  /** Makes the entries of one list out of nodes. */
  const list = entries => {
    for (const entry of entries) {
      children.splice(children.indexOf(entry), 1);
      entry.role = 'LI';
    }
    return node('L', { children: entries });
  };
  return { children, write, draw, figure, list, gather };
}

/** Four bars between x 100 and 300, y 500 and 600. */
function withBars(page, left = 100) {
  const keys = [40, 90, 60, 75].map((height, at) =>
    page.draw([left + 50 * at, 500, left + 30 + 50 * at, 500 + height])
  );
  keys.push(page.draw([left, 499, left + 200, 500], { points: 2, isLine: true }));
  return page.figure([left, 499, left + 200, 600], keys);
}

const rolesOf = ({ children }) => children.map(({ role, text }) => `${role} ${text ?? ''}`.trim());

describe('charts', () => {
  it('puts the numbers, names and the legend of a chart into its figure', () => {
    const page = sheet();
    page.write('Abb. 3: Besuche im Jahr', 100, 640, { role: 'Caption' });
    page.write('Besuche nach Monaten', 100, 620);
    const chart = withBars(page);
    ['0', '50', '100'].forEach((text, at) => page.write(text, 84, 498 + 45 * at));
    ['Mai', 'Juni', 'Juli', 'August'].forEach((text, at) =>
      page.write(text, 100 + 50 * at, 485, { turned: at === 3 })
    );
    [0, 1].forEach(at =>
      page.draw([320, 540 - 14 * at, 326, 546 - 14 * at], { color: [200 * at, 9, 9] })
    );
    page.write('Erwachsene mit Karte', 330, 539);
    page.write('Kinder und Jugendliche bis zum Alter von 17', 330, 525);
    page.write('Quelle: eigene Zählung', 100, 460);
    page.write('101 Mio. Euro (siehe die Abbildung).', 104, 594);
    page.write('Im Sommer kommen mehr Menschen als im Winter.', 100, 440);
    const { plan, stats } = page.gather();
    assert.deepEqual(rolesOf(plan), [
      'Caption Abb. 3: Besuche im Jahr',
      'P Besuche nach Monaten',
      `Figure ${chart.text}`,
      'P Quelle: eigene Zählung',
      'P 101 Mio. Euro (siehe die Abbildung).',
      'P Im Sommer kommen mehr Menschen als im Winter.'
    ]);
    assert.equal(
      chart.text,
      '0 50 100 Mai Juni Juli August Erwachsene mit Karte Kinder und Jugendliche bis zum Alter von 17'
    );
    // The letters stay in the file, in the figure, and the figure covers them.
    assert.equal(chart.content.length, 10);
    assert.ok(chart.box[0] <= 84 && chart.box[1] <= 485 && chart.box[2] >= 450);
    assert.deepEqual(stats, { charts: 1, labels: 9, pieces: 0 });
  });

  it('takes the names of bars that came out as one text or as a column', () => {
    const page = sheet();
    const bars = [0, 1, 2, 3].map(at =>
      page.draw([200, 500 + 20 * at, 260 + 30 * at, 512 + 20 * at])
    );
    const chart = page.figure([200, 500, 350, 572], bars);
    page.write(['Schweden', 'Italien', 'Malta', 'Polen'], 160, 562, { step: 2.5 });
    ['12', '15', '18', '21'].forEach((text, at) => page.write(text, 265 + 30 * at, 502 + 20 * at));
    const { plan } = page.gather();
    assert.deepEqual(plan.children, [chart]);
    assert.match(chart.text, /Schweden Italien Malta Polen/);
  });

  it('leaves lines of a text beside a chart where they are', () => {
    const page = sheet();
    withBars(page);
    ['0', '50', '100'].forEach((text, at) => page.write(text, 84, 498 + 45 * at));
    const lines = [
      'Die neue Regelung',
      'gilt für alle, die',
      'in der Stadt wohnen',
      'und dort arbeiten'
    ];
    lines.forEach((text, at) => page.write(text, 306, 580 - 12 * at));
    const { plan } = page.gather();
    assert.deepEqual(
      rolesOf(plan).slice(1),
      lines.map(text => `P ${text}`)
    );
  });

  it('leaves a frame around text and the ground of a table alone', () => {
    const page = sheet();
    const stripes = [0, 1, 2, 3].map(at => page.draw([100, 500 + 20 * at, 400, 510 + 20 * at]));
    page.figure([100, 500, 400, 570], stripes);
    ['12', '34', '56', '78'].forEach((text, at) => page.write(text, 120, 501 + 20 * at));
    assert.deepEqual(page.gather().stats, { charts: 0, labels: 0, pieces: 0 });
  });

  it('makes one figure of a chart in pieces, and keeps two charts apart', () => {
    const page = sheet();
    const left = withBars(page);
    const right = withBars(page, 340);
    // The names below the bars, drawn as outlines.
    [0, 1, 2].forEach(at => {
      const box = [100 + 50 * at, 480, 130 + 50 * at, 496];
      page.figure(box, [page.draw(box, { hasCurves: true })]);
    });
    ['10', '20', '30'].forEach((text, at) => {
      page.write(text, 84, 498 + 40 * at);
      page.write(text, 545, 498 + 40 * at);
    });
    const { plan, stats } = page.gather();
    assert.deepEqual(plan.children, [left, right]);
    assert.equal(stats.pieces, 3);
    assert.equal(left.box[1], 480);
    assert.ok(left.box[2] < right.box[0]);
  });

  it('takes the name of the axis and the bars that were left out', () => {
    const page = sheet();
    const chart = withBars(page);
    // Of the same color and width, and in no figure.
    page.draw([300, 500, 330, 555]);
    ['0', '50', '100'].forEach((text, at) => page.write(text, 84, 498 + 45 * at));
    page.write('Anzahl der Besuche', 72, 510, { turned: true });
    page.write('Mio. Euro', 84, 604);
    const { plan } = page.gather();
    assert.deepEqual(plan.children, [chart]);
    assert.match(chart.text, /Anzahl der Besuche/);
    assert.match(chart.text, /Mio\. Euro/);
    assert.ok(chart.box[2] >= 330);
    assert.ok(chart.content.some(({ keys }) => keys.includes('p5')));
  });

  it('makes two figures of two charts that came as one, each with its own words', () => {
    const page = sheet();
    const keys = [];
    for (const low of [600, 380]) {
      keys.push(page.draw([80, low, 340, low + 150], { color: [240, 240, 240] }));
      [40, 90, 60, 75].forEach((height, at) =>
        keys.push(page.draw([120 + 50 * at, low + 20, 150 + 50 * at, low + 20 + height]))
      );
    }
    for (const [at, low] of [600, 380].entries()) {
      [1, 2, 3, 4, 5, 6].forEach((number, row) => {
        const { content } = page.write(`${number}${at}`, 90, low + 20 + 20 * row);
        keys.push(...content[0].keys);
      });
    }
    page.children.length = 0;
    page.figure([80, 380, 340, 750], keys);
    const { plan } = page.gather();
    const figures = plan.children.filter(({ role }) => role === 'Figure');
    assert.deepEqual(
      figures.map(({ text }) => text),
      ['10 20 30 40 50 60', '11 21 31 41 51 61']
    );
    assert.ok(figures[0].box[1] >= 600 && figures[1].box[3] <= 530);
  });

  it('takes back a number on the drawing that was held for a page number', () => {
    const page = sheet();
    const chart = withBars(page);
    ['40', '90', '60'].forEach((text, at) => page.write(text, 108 + 50 * at, 510));
    page.write('1', 262, 510);
    page.write('7', 562, 30);
    page.children.splice(-2);
    const { plan } = page.gather();
    assert.deepEqual(plan.children, [chart]);
    assert.equal(chart.text, '40 90 60 1');
  });

  it('makes a figure of bars that no figure holds', () => {
    const page = sheet();
    [40, 90, 60, 75].forEach((height, at) => {
      page.draw([100 + 50 * at, 500, 130 + 50 * at, 500 + height]);
      page.write(`${height}`, 108 + 50 * at, 502 + height);
    });
    const { plan } = page.gather();
    assert.deepEqual(
      plan.children.map(({ role, text }) => [role, text]),
      [['Figure', '40 90 60 75']]
    );
  });

  it('leaves cards with texts alone that stand in a row like bars', () => {
    const page = sheet();
    const words = [0, 1, 2, 3].flatMap(at => {
      page.draw([100 + 90 * at, 400, 180 + 90 * at, 500 + 25 * at]);
      return [`Messe ${at} in Leipzig`, `seit 200${at}`, `${at}5`].map((text, row) =>
        page.write(text, 104 + 90 * at, 480 - 20 * row, { size: 7 })
      );
    });
    const { plan } = page.gather();
    assert.deepEqual(plan.children, words);
  });

  it('gives each chart its own part of a legend that stands in one list', () => {
    const page = sheet();
    const charts = [0, 1].map(at => {
      const low = 500 - 200 * at;
      const bars = [40, 90, 60].map((height, bar) =>
        page.draw([100 + 50 * bar, low, 130 + 50 * bar, low + height])
      );
      ['1', '2', '3'].forEach((text, row) => page.write(text, 90, low + 30 * row));
      return page.figure([100, low, 230, low + 90], bars);
    });
    page.list(
      [560, 546, 360, 346].map((y, at) => {
        page.draw([240, y, 246, y + 6], { color: [100 * (at % 2), 0, 0] });
        return page.write(`Gruppe ${at}`, 250, y);
      })
    );
    const { plan } = page.gather();
    assert.deepEqual(plan.children, charts);
    assert.match(charts[0].text, /Gruppe 0 Gruppe 1/);
    assert.match(charts[1].text, /Gruppe 2 Gruppe 3/);
  });
});

describe('the letters of the new file', () => {
  const text = key => ({ key, fontSize: 10, matrix: [1, 0, 0, 1, 0, 0], font: { name: 'Plain' } });
  const letter = (char, x, own) => ({
    code: char.codePointAt(0),
    x,
    y: 50,
    box: [x, 50, x + 5, 60],
    text: own
  });

  it('shows letters that were read by their shape, also several in one sign', () => {
    const own = text('0');
    const before = [...'P\ufffdege'].map((char, at) => letter(char, 10 + 5 * at, own));
    const other = text('0');
    const after = [
      ['P', 10],
      ['f', 15],
      ['l', 15],
      ['e', 20],
      ['g', 25],
      ['e', 30]
    ].map(([char, x]) => letter(char, x, other));
    const pages = [{ characters: before, shapes: [], annotations: [] }];
    const plan = {
      children: [{ id: 1, role: 'P', text: 'P\ufffdege', content: [{ page: 0, keys: ['0'] }] }]
    };
    assert.equal(readingView(plan, pages)[0].text, 'P\ufffdege');
    compareLetters(before, after);
    assert.equal(readingView(plan, pages)[0].text, 'Pflege');
  });

  it('says all letters that had stood on one place', () => {
    const [old, repaired] = [text('0'), text('0')];
    const before = [letter('v', 5, old), ...[...'wirt'].map(char => letter(char, 10, old))];
    const after = [...'vWIRT'].map((char, at) => letter(char, 5 + 5 * at, repaired));
    compareLetters(before, after);
    assert.equal(before.map(({ says = 'v' }) => says).join(''), 'vWIRT');
  });

  it('leaves letters alone that say what they said', () => {
    const own = text('0');
    const before = [letter('a', 10, own), letter('b', 15, own)];
    compareLetters(before, structuredClone(before));
    assert.ok(before.every(({ says }) => says === undefined));
  });
});
