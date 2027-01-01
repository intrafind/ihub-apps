// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Drawn charts are one figure with their labels, and the reading list shows the letters of the new file. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { factsOf, labelsText } from '../services/documents/accessibility/engine/chartFacts.js';
import { compareLetters } from '../services/documents/accessibility/engine/finalLetters.js';
import { gatherCharts } from '../services/documents/accessibility/engine/gatherCharts.js';
import { legendsIn } from '../services/documents/accessibility/engine/legends.js';
import { looseCharts } from '../services/documents/accessibility/engine/looseCharts.js';
import { freeOtherPages } from '../services/documents/accessibility/engine/onePage.js';
import { readingView } from '../services/documents/accessibility/engine/readingView.js';
import { silentLines } from '../services/documents/accessibility/engine/silentText.js';
import { byPlace, touchingIn } from '../services/documents/accessibility/engine/touching.js';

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
  const gather = (more = []) => {
    const plan = { children, pages: [{}] };
    const pages = [
      { index: 0, characters, shapes, annotations: [], pageBox: [0, 0, 595, 842] },
      ...more
    ];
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

describe('names at the lines of a drawing', () => {
  /** A thing of five parts, and a line from it to a name. */
  const part = (page, low, name, isBent = true) => {
    const keys = [0, 1, 2, 3, 4].map(at =>
      page.draw([100 + 12 * at, low, 110 + 12 * at, low + 24 + at], { points: 9 })
    );
    const ends = [
      [130, low + 20],
      [178, low + 10]
    ];
    const line = isBent ? { points: 3, ends } : { points: 2 };
    keys.push(
      page.draw([130, low + 10, 178, low + (isBent ? 20 : 10.5)], { isLine: true, ...line })
    );
    return [page.figure([100, low, 178, low + 28], keys), page.write(name, 180, low + 6)];
  };

  it('belong to it, and two parts with names above each other are one', () => {
    const page = sheet();
    const [figure] = part(page, 500, 'Spiegel, lichtdicht');
    part(page, 465, 'Zarge (im Raum)');
    const below = page.write('Ein Buchstabe mit Licht.', 100, 440);
    assert.deepEqual(rolesOf(page.gather().plan), [
      'Figure Spiegel, lichtdicht Zarge (im Raum)',
      `P ${below.text}`
    ]);
    assert.equal(figure.content.flatMap(({ keys }) => keys).length, 14);
  });

  it('do not when they stand at straight lines, as in a legend', () => {
    const page = sheet();
    const texts = ['Radweg', 'Fußweg'].map((name, at) => part(page, 500 - 35 * at, name, false)[1]);
    const { plan } = page.gather();
    for (const text of texts) assert.ok(plan.children.includes(text));
  });

  it('do not when no line ends at them', () => {
    const page = sheet();
    part(page, 500, 'Spiegel');
    const beside = page.write('Ein Satz daneben', 260, 506);
    assert.ok(page.gather().plan.children.includes(beside));
  });
});

describe('a small sign on the coloured ground of a row', () => {
  it('takes neither the ground nor the texts of the row', () => {
    const page = sheet();
    page.draw([80, 480, 400, 530], { color: [20, 20, 20] });
    const texts = [
      page.write('bis So', 84, 515),
      page.write('11. Apr', 84, 500),
      page.write('8', 390, 484)
    ];
    const keys = [0, 1, 2, 3].map(at =>
      page.draw([340 + 5 * at, 515, 344 + 5 * at, 521], { points: 9, color: [20, 20, 20] })
    );
    page.figure([340, 515, 359, 521], keys);
    const { plan } = page.gather();
    for (const text of texts) assert.ok(plan.children.includes(text));
  });
});

describe('pieces of one drawing', () => {
  it('are one figure when they are the letters of a logo', () => {
    const page = sheet();
    const letter = (left, more = {}) => {
      const box = [left, 700, left + 20, 724];
      return page.figure(box, [page.draw(box, { points: 9, ...more })]);
    };
    const [first] = [letter(100), letter(124)];
    const [red, far] = [letter(148, { color: [200, 0, 0] }), letter(220)];
    assert.deepEqual(page.gather().plan.children, [first, red, far]);
    assert.deepEqual(first.box, [100, 700, 144, 724]);
    assert.equal(first.content.length, 2);
  });

  it('are one figure when a line of the letters stands in the logo', () => {
    const page = sheet();
    const add = box => page.figure(box, [page.draw(box, { points: 9 })]);
    add([140, 700, 238, 710]);
    const logo = add([100, 700, 237, 748]);
    const other = add([140, 640, 238, 650]);
    assert.deepEqual(page.gather().plan.children, [logo, other]);
    assert.deepEqual(logo.box, [100, 700, 238, 748]);
  });

  it('are one figure when they share one description and stand close', () => {
    const page = sheet();
    const alt = 'Säulendiagramm der Ausfälle in zwölf Ländern';
    const bar = (left, more) => {
      const box = [left, 500, left + 20, 620];
      return page.figure(box, [page.draw(box)], { alt, ...more });
    };
    const [first, , far] = [bar(100), bar(140), bar(400)];
    const [one, two] = [bar(100, { alt: 'Logo' }), bar(130, { alt: 'Logo' })];
    assert.deepEqual(page.gather().plan.children, [first, far, one, two]);
    assert.deepEqual(first.box, [100, 500, 160, 620]);
  });
});

describe('the same small chart several times on a page', () => {
  /** Six frames with bars in two columns; the names stand between the columns. */
  const grid = (page, { isShort = false } = {}) => {
    const panels = [];
    [650, 540, 430].forEach((bottom, row) => {
      [80, 360].forEach((left, column) => {
        const box = [left, bottom, left + 130, bottom + 70];
        const keys = [page.draw(box, { isFilled: false, isLine: true, lineColor: [0, 0, 0] })];
        [50, 90, 70].forEach((width, at) => {
          const low = bottom + 5 + 22 * at;
          keys.push(page.draw([left, low, left + width - 10 * row, low + 14]));
        });
        const texts = ['0', '20', '40'].map((text, at) => {
          const { content } = page.write(text, left + 40 * at, bottom - 10);
          page.children.pop();
          return content[0].keys[0];
        });
        panels.push({ column, box, keys, texts });
      });
      if (!isShort)
        page.write(['18 bis 24 Jahre', '25 bis 29 Jahre', 'ab 30 Jahre'][row], 245, bottom + 60);
    });
    return panels;
  };

  it('is one figure each time, though the figures end in the middle of one', () => {
    const page = sheet();
    page.write('Zuzug', 125, 740);
    page.write('Wegzug', 405, 740);
    const panels = grid(page);
    const [first, ...others] = panels;
    // One figure has the left column and the letters of the right one, the other one the rest.
    const left = panels.filter(({ column }) => !column);
    const right = panels.filter(({ column }) => column);
    page.figure(
      [80, 420, 210, 720],
      [...left.flatMap(({ keys, texts }) => [...keys, ...texts]), ...right[0].texts]
    );
    page.figure(
      [360, 420, 490, 720],
      [...right.flatMap(({ keys }) => keys), ...right.slice(1).flatMap(({ texts }) => texts)]
    );
    const { plan, pages } = page.gather();
    const figures = plan.children.filter(({ role }) => role === 'Figure');
    assert.equal(figures.length, 6);
    for (const figure of figures) assert.equal(figure.text, '0 20 40');
    const names = figures.map(({ name }) => name);
    assert.deepEqual(names, [
      'Zuzug, 18 bis 24 Jahre',
      'Wegzug, 18 bis 24 Jahre',
      'Zuzug, 25 bis 29 Jahre',
      'Wegzug, 25 bis 29 Jahre',
      'Zuzug, ab 30 Jahre',
      'Wegzug, ab 30 Jahre'
    ]);
    assert.equal(factsOf(figures, plan, pages).get(figures[3].id).title, names[3]);
    const keysOf = ({ content }) => content.flatMap(({ keys }) => keys);
    assert.deepEqual(keysOf(figures[0]).sort(), [...first.keys, ...first.texts].sort());
    const all = figures.flatMap(keysOf);
    assert.equal(new Set(all).size, all.length);
    assert.equal(all.length, 7 * (others.length + 1));
  });

  it('stays as it is when each one is a figure already, and has its old description', () => {
    const page = sheet();
    const figures = grid(page).map(({ box, keys, texts }) => page.figure(box, [...keys, ...texts]));
    const { plan } = page.gather();
    assert.deepEqual(
      plan.children.filter(({ role }) => role === 'Figure'),
      figures
    );
    const whole = sheet();
    const keys = grid(whole).flatMap(panel => [...panel.keys, ...panel.texts]);
    whole.figure([80, 420, 490, 720], keys, { alt: 'Umzüge nach dem Alter' });
    assert.equal(whole.gather().plan.children.filter(({ role }) => role === 'Figure').length, 1);
  });

  it('stays as it is without a name that tells one from the other', () => {
    const page = sheet();
    const panels = grid(page, { isShort: true });
    const keys = panels.flatMap(panel => [...panel.keys, ...panel.texts]);
    page.figure([80, 420, 490, 720], keys);
    const { plan } = page.gather();
    assert.equal(plan.children.filter(({ role }) => role === 'Figure').length, 1);
  });

  it('leaves tables and drawings without numbers alone', () => {
    const cut = build => {
      const page = sheet();
      const panels = grid(page);
      page.figure([80, 420, 490, 720], build(page, panels));
      return page.gather().plan.children.filter(({ role }) => role === 'Figure').length;
    };
    const whole = panels => panels.flatMap(({ keys, texts }) => [...keys, ...texts]);
    assert.equal(
      cut((page, panels) => whole(panels)),
      6
    );
    assert.equal(
      cut((page, panels) => panels.flatMap(({ keys }) => keys)),
      1
    );
    const inTable = cut((page, panels) => {
      page.write('Alter', 90, 725, { role: 'Table' }).box = [70, 640, 500, 735];
      return whole(panels);
    });
    assert.equal(inTable, 1);
  });

  it('takes no name from a paragraph over the headings', () => {
    const page = sheet();
    page.write('Die Gründe nach dem Alter der Befragten', 80, 754);
    page.write('Zuzug', 125, 740);
    page.write('Wegzug', 405, 740);
    const panels = grid(page);
    page.figure(
      [80, 420, 490, 720],
      panels.flatMap(({ keys, texts }) => [...keys, ...texts])
    );
    const { plan } = page.gather();
    const [first] = plan.children.filter(({ role }) => role === 'Figure');
    assert.equal(first.name, 'Zuzug, 18 bis 24 Jahre');
  });

  it('gives words back that no drawing is left for', () => {
    const page = sheet();
    const keys = grid(page).flatMap(panel => [...panel.keys, ...panel.texts]);
    const note = page.write('Alle Angaben ohne Gewähr', 80, 330);
    page.children.pop();
    page.figure([80, 330, 490, 720], [...note.content[0].keys, ...keys]);
    const { plan } = page.gather();
    const left = plan.children.find(({ text }) => text?.includes('Gewähr'));
    assert.deepEqual([left.role, left.text], ['P', 'Alle Angaben ohne Gewähr']);
  });
});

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
    assert.equal(chart.content.length, 11);
    assert.ok(chart.box[0] <= 84 && chart.box[1] <= 485 && chart.box[2] >= 450);
    assert.deepEqual(stats, { charts: 1, labels: 9, pieces: 0, maps: 0 });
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

  it('take all names and shares in the frame of a pie that is a picture', () => {
    const framed = (...more) => {
      const page = sheet();
      page.draw([100, 500, 500, 700], { isFilled: false });
      const pie = [110, 520, 490, 670];
      page.write('Anteile der Noten im Land', 100, 720);
      const node = page.figure(pie, [page.draw(pie, { isPicture: true })], { isPicture: true });
      // Names of several slices that came out as one text.
      page.write(['sehr gut und vieles andere', 'mangelhaft'], 180, 685, { step: 18 });
      page.write(['gut', '45 %'], 420, 640);
      page.write(['befriedigend', '35 %'], 120, 640);
      page.write(['ausreichend', '20 %'], 400, 530);
      for (const text of more) page.write(text, 120, 508);
      const { plan } = page.gather();
      return { node, roles: rolesOf(plan) };
    };
    const { node, roles } = framed();
    assert.deepEqual(roles.slice(0, 1), ['P Anteile der Noten im Land']);
    assert.equal(roles.length, 2);
    // Each of them once.
    const keys = node.content.flatMap(({ keys: own }) => own);
    assert.equal(keys.length, 5);
    assert.equal(new Set(keys).size, 5);
    // A card with sentences is no chart.
    const card = framed('Die Noten sind in diesem Jahr deutlich besser als im Jahr davor');
    assert.equal(card.roles.length, 7);
  });

  it('take the name over the second of two drawings', () => {
    const named = left => {
      const page = sheet();
      const own = [
        page.write('Mecklenburg', 118, 590),
        ...['Teiche', 'Becken', 'Anlagen'].map((text, at) => page.write(text, 120 + 120 * at, 480))
      ];
      page.children.splice(0, own.length);
      const keys = own.flatMap(({ content }) => content[0].keys);
      const [one, other] = [
        [100, 500, 180, 580],
        [300, 500, 380, 580]
      ].map(box => ({ box, key: page.draw(box, { points: 40, hasCurves: true }) }));
      page.figure([100, 480, 388, 600], [...keys, one.key]);
      page.figure(other.box, [other.key]);
      page.write('Deutschland', left, 590);
      return rolesOf(page.gather().plan).filter(role => role.startsWith('P'));
    };
    assert.deepEqual(named(318), []);
    // Between the two it is the name of none.
    assert.deepEqual(named(218), ['P Deutschland']);
  });

  it('leaves a frame around text and the ground of a table alone', () => {
    const page = sheet();
    const stripes = [0, 1, 2, 3].map(at => page.draw([100, 500 + 20 * at, 400, 510 + 20 * at]));
    page.figure([100, 500, 400, 570], stripes);
    ['12', '34', '56', '78'].forEach((text, at) => page.write(text, 120, 501 + 20 * at));
    assert.deepEqual(page.gather().stats, { charts: 0, labels: 0, pieces: 0, maps: 0 });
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

  it('takes a name with the number of its bar right behind it', () => {
    const page = sheet();
    const bars = [0, 1, 2, 3, 4].map(at =>
      page.draw([at === 2 ? 210 : 300, 500 + 24 * at, at === 2 ? 300 : 340 + 9 * at, 512 + 24 * at])
    );
    const chart = page.figure([210, 500, 376, 608], bars);
    ['Personal', 'Versorgung', 'Dienstleistungen -2,18', 'Zinsen', 'Umlagen'].forEach((text, at) =>
      page.write(text, 200 - 4 * text.replace(' -2,18', '').length, 502 + 24 * at)
    );
    ['1,19', '1,39', '0,37', '1,94'].forEach((text, at) =>
      page.write(text, 380, 502 + 24 * (at + Number(at > 1)))
    );
    const text = page.write('Die Aufwendungen steigen gegenüber dem Plan um 12,5', 100, 440);
    const { plan } = page.gather();
    assert.deepEqual(plan.children, [chart, text]);
    assert.match(chart.text, /Dienstleistungen -2,18/);
  });

  it('takes one more name with a number beside a pie', () => {
    const page = sheet();
    const slices = [0, 1, 2, 3].map(at =>
      page.draw(
        [100 + 40 * (at % 2), 500 + 40 * (at >> 1), 140 + 40 * (at % 2), 540 + 40 * (at >> 1)],
        {
          points: 9,
          color: [60 * at, 9, 9]
        }
      )
    );
    const pie = page.figure([100, 500, 180, 580], slices);
    ['Erdbeeren 12,0 %', 'Himbeeren 22,5 %', 'Rest 65,5 %'].forEach((text, at) =>
      pie.content[0].keys.push(page.write(text, 102, 510 + 20 * at).content[0].keys[0])
    );
    page.children.splice(1, 3);
    page.write('Johannisbeeren 7,2 %', 110, 590);
    const text = page.write('Im Jahr 2025 waren es 7,2 % der Flächen.', 100, 620);
    assert.deepEqual(page.gather().plan.children, [pie, text]);
    assert.match(pie.text, /Johannisbeeren/);
  });

  it('takes the names over the numbers of a pie that is a picture', () => {
    const page = sheet();
    const box = [100, 500, 300, 640];
    const pie = page.figure(box, [page.draw(box, { isPicture: true })], { isPicture: true });
    const places = [
      ['12 %', 110, 620],
      ['30 %', 270, 610],
      ['58 %', 130, 510]
    ];
    const keys = places.flatMap(([text, x, y]) => page.write(text, x, y).content[0].keys);
    pie.content[0].keys.push(...keys);
    page.children.splice(1, 3);
    page.write('bestanden', 100, 629);
    page.write(['gut', 'sehr gut'], 265, 628.4);
    page.write('nicht erschienen', 106, 519);
    const text = page.write('Die Prüfung war im Herbst.', 100, 470);
    const other = page.write('Prüfungen', 200, 660);
    assert.deepEqual(page.gather().plan.children, [pie, text, other]);
    assert.match(pie.text, /bestanden/);
  });

  it('completes a column of names and the numbers of an axis, but takes no title', () => {
    const page = sheet();
    const bars = [0, 1, 2, 3, 4].map(at =>
      page.draw([300, 500 + 24 * at, 340 + 30 * at, 512 + 24 * at])
    );
    const chart = page.figure([300, 500, 460, 608], bars);
    const title = page.write('Wohin die Menschen im letzten Jahr gezogen sind und warum', 100, 640);
    [
      'andere Gründe',
      'verheiratet und zusammenlebend mit Kindern unter 6',
      'ledig',
      'verwitwet',
      'geschieden'
    ].forEach((text, at) => page.write(text, 290 - 4 * text.length, 502 + 24 * at));
    ['0', '10', '20', '30'].forEach((text, at) => page.write(text, 300 + 50 * at, 488));
    page.write('% aller Befragten, die 2017 geantwortet haben', 292, 476);
    const { plan } = page.gather();
    assert.deepEqual(plan.children, [chart, title]);
    assert.match(chart.text, /zusammenlebend mit Kindern unter 6/);
    assert.match(chart.text, /geantwortet haben/);
  });
});

describe('a legend', () => {
  const RED = [200, 0, 0];
  const GREEN = [0, 150, 0];
  /** Two half circles under each other, each with its legend below. */
  function twoCharts(page) {
    const slices = low =>
      [RED, GREEN].map((color, at) =>
        page.draw([200 + 90 * at, low, 280 + 90 * at, low + 90], { points: 9, color })
      );
    const sign = (x, y, color) => page.draw([x, y, x + 5, y + 5], { color });
    const upper = page.figure([200, 400, 370, 490], slices(400));
    ['18', '3', '4'].forEach((text, at) => page.write(text, 220 + 45 * at, 440));
    const signs = [sign(205, 388, RED), sign(300, 388, GREEN)];
    page.write('SPD', 213, 387);
    page.write('GRÜNE', 308, 387);
    page.write('Sitze nach der Liste', 80, 350, { role: 'H3' });
    // The signs of the upper legend came with the lower chart.
    const lower = page.figure(
      [200, 220, 370, 393],
      [...signs, ...slices(220), sign(205, 208, RED), sign(300, 208, GREEN)]
    );
    ['17', '5', '6'].forEach((text, at) => page.write(text, 220 + 45 * at, 260));
    page.write('CDU', 213, 207);
    page.write('FDP', 308, 207);
    return { upper, lower };
  }

  it('goes to the chart it stands closest to', () => {
    const page = sheet();
    const { upper, lower } = twoCharts(page);
    const { plan, pages } = page.gather();
    const facts = factsOf([upper, lower], plan, pages);
    assert.deepEqual(facts.get(upper.id).legend, ['SPD', 'GRÜNE']);
    assert.deepEqual(facts.get(lower.id).legend, ['CDU', 'FDP']);
    assert.ok(lower.box[3] < 320);
  });

  it('can be made of years, and those are no axis', () => {
    const page = sheet();
    const years = ['2011', '2012', '2013'];
    const colors = [RED, GREEN, [0, 0, 200]];
    const chart = page.figure(
      [100, 500, 260, 600],
      colors.map((color, at) =>
        page.draw([100 + 40 * at, 500, 130 + 40 * at, 540 + 20 * at], { color })
      )
    );
    ['17', '25', '46'].forEach((text, at) => page.write(text, 110 + 40 * at, 520));
    years.forEach((text, at) => {
      page.draw([270, 562 - 14 * at, 275, 567 - 14 * at], { color: colors[at] });
      page.write(text, 280, 560 - 14 * at);
    });
    const { plan, pages } = page.gather();
    const { legend, labels } = factsOf([chart], plan, pages).get(chart.id);
    assert.deepEqual(legend, years);
    const tied = labels.filter(({ series }) => series).map(({ text, series }) => [text, series]);
    assert.deepEqual(tied, [
      ['17', '2011'],
      ['25', '2012'],
      ['46', '2013']
    ]);
  });

  it('is told with its colors when it stands elsewhere, unless one color has two names', () => {
    const tell = names => {
      const page = sheet();
      const chart = page.figure(
        [100, 600, 220, 700],
        [RED, GREEN].map((color, at) =>
          page.draw([100 + 60 * at, 600, 150 + 60 * at, 700], { points: 9, color })
        )
      );
      chart.content[0].keys.push(page.write('18', 110, 650).content[0].keys[0]);
      names.forEach((pair, row) =>
        pair.forEach((name, at) => {
          page.draw([100 + 90 * at, 300 - 90 * row, 105 + 90 * at, 305 - 90 * row], {
            color: [RED, GREEN][at]
          });
          page.write(name, 110 + 90 * at, 299 - 90 * row);
        })
      );
      const { plan, pages } = page.gather();
      return labelsText(factsOf([chart], plan, pages).get(chart.id));
    };
    assert.match(
      tell([['SPD', 'GRÜNE']]),
      /outside of the picture: #c80000 = SPD; #009600 = GRÜNE/
    );
    assert.doesNotMatch(
      tell([
        ['SPD', 'GRÜNE'],
        ['Mieter', 'Eigentümer']
      ]),
      /Legend/
    );
  });
});

/** Areas with many corners, in rows of 20. */
const withAreas = (page, from = 80) =>
  Array.from({ length: 120 }, (_, at) => {
    const [left, low] = [from + 15 * (at % 20), 400 + 40 * Math.floor(at / 20)];
    return page.draw([left, low, left + 13, low + 30], { points: 12, color: [at, 99, 9] });
  });

describe('maps', () => {
  it('are one figure with their names, their scale and their legend in order', () => {
    const page = sheet();
    const title = page.write('Verkehr in der Altstadt', 80, 700, { role: 'H2' });
    const map = page.figure([80, 400, 380, 630], withAreas(page));
    const heading = page.write('Annahmen', 300, 590, { role: 'H3' });
    const note = page.write('Das neue Parkhaus am Hafen ist geöffnet.', 300, 575);
    page.write('Alter Markt', 150, 500);
    page.write('0 100 200 300 m', 90, 390);
    page.write('Legende', 390, 600);
    ['Straßen für Autos und', 'Fußgängerzone', 'Häfen'].forEach((text, at) => {
      page.draw([390, 580 - 24 * at, 430, 582 - 24 * at], { points: 2, color: [90 * at, 0, 9] });
      page.write(at ? text : [text, 'Fahrräder'], 440, 578 - 24 * at);
    });
    const source = page.write('Quelle: Stadt', 80, 370);
    const { plan, pages, stats } = page.gather();
    assert.deepEqual(plan.children, [title, map, heading, note, source]);
    assert.equal(stats.maps, 1);
    const { legend, scale, isMap } = factsOf([map], plan, pages).get(map.id);
    assert.deepEqual(legend, ['Straßen für Autos und Fahrräder', 'Fußgängerzone', 'Häfen']);
    assert.deepEqual([scale, isMap], ['300 m', true]);
  });

  /** A legend 100 points left of a map, whose names stand there twice. */
  const besideMap = color => {
    const page = sheet();
    const map = page.figure([250, 400, 550, 630], withAreas(page, 250));
    page.write('Entwicklung der Einwohner', 60, 610);
    ['Abnahme', 'unter 2%', '2% und mehr', 'Zunahme', 'unter 2%', '2% und mehr'].forEach(
      (text, at) => {
        const isHead = at % 3 === 0;
        page.write(text, isHead ? 65 : 75, 600 - 10 * at);
        if (isHead) return;
        page.draw([65, 601 - 10 * at, 71, 606 - 10 * at], { color: color(at) });
        page.write(`(${at}2)`, 132, 600 - 10 * at);
      }
    );
    const source = page.write('Quelle: Stadt', 60, 370);
    return { map, source, ...page.gather() };
  };

  it('take a legend that stands far away when it explains their colors', () => {
    const { map, source, plan, pages } = besideMap(at => [at, 99, 9]);
    assert.deepEqual(plan.children, [map, source]);
    assert.deepEqual(factsOf([map], plan, pages).get(map.id).legend, [
      'Abnahme: unter 2%',
      'Abnahme: 2% und mehr',
      'Zunahme: unter 2%',
      'Zunahme: 2% und mehr'
    ]);
    const other = besideMap(at => [at, 0, 200]);
    assert.ok(other.plan.children.length > 2);
    assert.ok(other.map.box[0] >= 250);
  });

  it('are made of a picture nobody took, the areas on it and the legend in it', () => {
    const page = sheet();
    page.draw([80, 300, 480, 700], { isPicture: true });
    const parts = [120, 200, 280].map((left, at) => {
      const box = [left, 400, left + 40, 440];
      return page.figure(box, [page.draw(box, { points: 12, color: [80 * at, 0, 0] })]);
    });
    ['Reserve', 'Potenzial', 'Vorrat'].forEach((text, at) => {
      page.draw([380, 660 - 14 * at, 390, 666 - 14 * at], { color: [80 * at, 0, 0] });
      page.write(text, 396, 659 - 14 * at);
    });
    const text = page.write('Die Karte zeigt, wo Wohnungen entstehen können.', 80, 280);
    const { plan } = page.gather();
    assert.deepEqual(plan.children, [parts[0], text]);
    assert.equal(parts[0].text, 'Reserve Potenzial Vorrat');
    assert.deepEqual(parts[0].box, [80, 300, 480, 700]);
  });

  it('know a legend by its signs, and take no list, no cards and no street for one', () => {
    const line = (text, x, y, more = {}) => ({
      text,
      box: [x, y, x + 4 * text.length, y + 8],
      size: 8,
      ...more
    });
    const names = ['Wohnen', 'Gewerbe', 'Wald', 'Wasser'];
    const lines = names.map((text, at) => line(text, 60, 100 - 14 * at));
    const signs = color =>
      names.map((_, at) => ({
        box: [40, 101 - 14 * at, 50, 107 - 14 * at],
        points: 5,
        isFilled: true,
        color: [color * at, 9, 9]
      }));
    assert.deepEqual(
      legendsIn(lines, signs(50)).map(({ entries }) => entries),
      [names]
    );
    assert.deepEqual(legendsIn(lines, signs(0)), []);
    const cards = lines.map(({ box }) => ({
      box: [52, box[1] - 2, 200, box[3] + 2],
      isFilled: true
    }));
    assert.deepEqual(legendsIn(lines, [...signs(50), ...cards]), []);
    const turned = lines.map(own => ({ ...own, isTurned: true }));
    assert.deepEqual(legendsIn(turned, signs(50)), []);
    const houses = Array.from({ length: 40 }, (_, at) => ({
      box: [52 + at, 60, 53 + at, 61],
      isFilled: true
    }));
    assert.deepEqual(legendsIn(lines, [...signs(50), ...houses]), []);
    const keys = names.flatMap((text, at) => [
      line('ABCD'[at], 40, 100 - 14 * at),
      line(text, 60, 100 - 14 * at)
    ]);
    assert.deepEqual(legendsIn(keys, [], { hasKeys: true })[0].entries, [
      'A Wohnen',
      'B Gewerbe',
      'C Wald',
      'D Wasser'
    ]);
    // Under the word itself the signs do not matter.
    const headed = [line('Legende', 60, 112), ...lines.slice(0, 2).map(own => ({ ...own }))];
    assert.deepEqual(legendsIn(headed, []), [
      { box: [60, 86, 88, 120], entries: names.slice(0, 2), heading: 'Legende' }
    ]);
  });

  it('leave icons and texts beside a photo alone', () => {
    const page = sheet();
    page.figure([80, 400, 380, 700], [page.draw([80, 400, 380, 700], { isPicture: true })], {
      isPicture: true
    });
    ['Beratung', 'Bildung', 'Betreuung'].forEach((text, at) => {
      page.draw([390, 600 - 24 * at, 402, 612 - 24 * at], { color: [80 * at, 0, 0] });
      page.write(text, 408, 602 - 24 * at);
    });
    const before = [...page.children];
    assert.deepEqual(page.gather().plan.children, before);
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

describe('a picture stored in many pieces', () => {
  /** Each box is a picture and a figure of its own. */
  const pieces = (boxes, more = {}) => {
    const page = sheet();
    for (const box of boxes)
      page.figure(box, [page.draw(box, { isPicture: true })], { isPicture: true, ...more });
    return page;
  };
  const figuresIn = ({ children }) => children.filter(({ role }) => role === 'Figure');
  // The lines of a scanned page, as long as their words.
  const lines = [400, 380, 20, 410, 120].map((width, at) => [
    90,
    600 - 12 * at,
    90 + width,
    612 - 12 * at
  ]);

  it('is one figure, also when its strips are not equally long', () => {
    const page = pieces(lines);
    // A strip that came into no figure, between the others.
    const lost = page.draw([200, 576, 300, 588], { isPicture: true });
    const { plan } = page.gather();
    const [figure, ...others] = plan.children;
    assert.deepEqual(others, []);
    assert.deepEqual(figure.box, [90, 552, 500, 612]);
    assert.equal(figure.isPicture, true);
    assert.deepEqual(
      figure.content.flatMap(({ keys }) => keys),
      ['p0', 'p1', 'p2', 'p3', 'p4', lost]
    );
    const tiles = [0, 1].flatMap(y =>
      [0, 1, 2].map(x => [90 + 100 * x, 500 + 80 * y, 190 + 100 * x, 580 + 80 * y])
    );
    assert.equal(figuresIn(pieces(tiles).gather().plan).length, 1);
    // A photo that a program cut up around the map on it.
    const frame = [
      [90, 700, 230, 800],
      [230, 725, 370, 800],
      [370, 700, 500, 800],
      [90, 300, 120, 700],
      [470, 300, 500, 700],
      [90, 260, 500, 300]
    ];
    assert.equal(figuresIn(pieces(frame).gather().plan).length, 1);
  });

  it('is told apart from pictures that only stand close to each other', () => {
    const count = (boxes, more) => figuresIn(pieces(boxes, more).gather().plan).length;
    // Room between them, two photos, photos of different sizes, and small signs in a row.
    assert.equal(count(lines.map(([l, b, r, t], at) => [l, b - 3 * at, r, t - 3 * at])), 5);
    assert.equal(
      count([
        [90, 500, 290, 640],
        [290, 500, 490, 640]
      ]),
      2
    );
    assert.equal(
      count([
        [90, 500, 290, 640],
        [290, 520, 400, 640],
        [400, 500, 490, 600]
      ]),
      3
    );
    assert.equal(count([0, 1, 2, 3].map(at => [90 + 30 * at, 500, 120 + 30 * at, 530])), 4);
    const photos = [0, 1].flatMap(y =>
      [0, 1, 2].map(x => [
        90 + 100 * x + 4 * y,
        400 + 120 * y,
        190 + 100 * x + 4 * y,
        520 + 120 * y
      ])
    );
    assert.equal(count(photos), 6);
    // Each has words of its own.
    assert.equal(count(lines, { alt: 'Wappen' }), 5);
  });
});

describe('a page with very many shapes', () => {
  const at = (x, y, width = 2, height = 2) => ({ box: [x, y, x + width, y + height] });

  it('groups the shapes that touch, from the left', () => {
    // Two short rows, and a frame around the first one that touches none of it.
    const [a, b, c] = [at(20, 20), at(24, 20), at(28, 21)];
    const frame = [at(0, 0, 60, 1), at(0, 0, 1, 60), at(0, 59, 60, 1), at(59, 0, 1, 60)];
    const far = at(200, 200);
    const groups = touchingIn([far, c, ...frame, a, b], 3);
    assert.deepEqual(
      groups.map(({ box, shapes }) => [box, shapes.length]),
      [
        [[0, 0, 60, 60], 4],
        [[20, 20, 30, 23], 3],
        [[200, 200, 202, 202], 1]
      ]
    );
    assert.deepEqual(groups[1].shapes, [a, b, c]);
    // One left of the last one that was found comes in the next round.
    const [low, middle, high] = [at(10, 0), at(12, 8), at(11, 4)];
    assert.deepEqual(touchingIn([low, middle, high], 3)[0].shapes, [low, high, middle]);
    const [first, late, bridge] = [at(10, 0), at(11, 9), at(12, 4.5)];
    assert.deepEqual(touchingIn([first, late, bridge], 3)[0].shapes, [first, bridge, late]);
    assert.deepEqual(touchingIn([], 3), []);
  });

  it('finds items by their edges, in the order they came in', () => {
    const items = [at(30, 0), at(10, 0), at(12, 0), at(50, 0)];
    const endingIn = byPlace(items, ({ box }) => [box[0], box[2]]);
    assert.deepEqual(endingIn(12, 32), [items[0], items[1], items[2]]);
    assert.deepEqual(endingIn(13, 13.5), []);
  });

  it('is gathered as any other, and soon', () => {
    const page = sheet();
    // Two drawings of tiny pieces, more than a function takes arguments.
    const drawings = [100, 450].map(bottom => {
      const keys = Array.from({ length: 130000 }, (_, index) => {
        const [x, y] = [100 + (index % 400), bottom + Math.floor(index / 400) * 0.5];
        return page.draw([x, y, x + 0.4, y + 0.4], { color: [index % 200, 0, 0] });
      });
      return page.figure([100, bottom, 500, bottom + 163], keys);
    });
    const start = performance.now();
    page.gather();
    // The old way took many minutes.
    assert.ok(performance.now() - start < 60000);
    assert.deepEqual(
      drawings.map(({ content }) => content.flatMap(({ keys }) => keys).length),
      [130000, 130000]
    );
  });
});

describe('a chart nobody took for a picture', () => {
  /** Six bars in two colors on an axis from 0 to 30, as shapes that no figure holds. */
  const bars = page => {
    const axis = ['0', '10', '20', '30'].map((text, at) => page.write(text, 80, 496 + 40 * at));
    [12, 24, 15, 21, 18, 9].forEach((value, at) => {
      const left = 110 + 35 * at + 5 * (at % 2);
      const color = at % 2 ? [200, 0, 0] : [0, 0, 200];
      page.draw([left, 500, left + 24, 500 + 4 * value], { color });
    });
    return axis;
  };
  /** Turns texts of the page into the cells of a table, two in each row. */
  const asTable = (page, texts, box) => {
    const at = page.children.indexOf(texts[0]);
    const cells = texts.map(text => {
      page.children.splice(page.children.indexOf(text), 1);
      return { id: 100 + text.id, role: 'TD', text: text.text, content: text.content };
    });
    const rows = Array.from({ length: Math.ceil(cells.length / 2) }, (_, row) => ({
      role: 'TR',
      children: cells.slice(2 * row, 2 * row + 2)
    }));
    const table = { id: 99, role: 'Table', box, children: [{ role: 'TBody', children: rows }] };
    page.children.splice(at, 0, table);
    return table;
  };
  const figuresOf = ({ plan }) => plan.children.filter(({ role }) => role === 'Figure');
  const wordsOf = ({ text }) => text.split(' ').sort();

  it('is a figure when its words came out as a small table', () => {
    const page = sheet();
    page.write('Die Belastung der Mieter ist in zehn Jahren gestiegen.', 80, 700);
    const names = ['2008', '2013', '2018'].map((text, at) => page.write(text, 120 + 75 * at, 485));
    const labels = [...bars(page), ...names];
    asTable(page, labels, [80, 485, 320, 625]);
    const found = page.gather();
    const [figure, ...others] = figuresOf(found);
    assert.equal(others.length, 0);
    assert.deepEqual(rolesOf(found.plan).length, 2);
    assert.deepEqual(wordsOf(figure), ['0', '10', '20', '2008', '2013', '2018', '30']);
    const keys = figure.content.flatMap(({ keys: own }) => own);
    assert.equal(keys.filter(key => key.startsWith('p')).length, 6);
  });

  it('has the names under its bars, when they came out as a table with the source', () => {
    const made = offset => {
      const page = sheet();
      const chart = withBars(page);
      ['0', '20', '40', '60'].forEach((text, at) => page.write(text, 84, 498 + 30 * at));
      const names = ['Nord', 'West', 'Süd.', 'Ost.'].map((text, at) =>
        page.write(text, 107 + offset + 50 * at, 488)
      );
      const sources = [
        page.write('Quelle:', 60, 470),
        page.write('Darstellung:', 290, 470),
        page.write('Kraftfahrtamt', 60, 460),
        page.write('Statistikstelle', 290, 460)
      ];
      const table = asTable(page, [...names, ...sources], [60, 460, 350, 496]);
      const { plan } = page.gather();
      return { plan, chart, table };
    };
    const { plan, chart } = made(0);
    assert.equal(chart.text, '0 20 40 60 Nord West Süd. Ost.');
    assert.deepEqual(rolesOf(plan).slice(1), [
      'P Quelle: Kraftfahrtamt',
      'P Darstellung: Statistikstelle'
    ]);
    // Words that stand beside the middle of the bars are the heads of a table.
    const other = made(-14);
    assert.ok(other.plan.children.includes(other.table));
  });

  it('stays a table when the numbers stand in no axis, also with colored cells', () => {
    const page = sheet();
    const texts = ['1', '12', '2', '24', '3', '15', '4', '9'].map((text, at) => {
      const [left, bottom] = [100 + 100 * (at % 2), 600 - 30 * Math.floor(at / 2)];
      page.draw([left - 5, bottom - 8, left + 90, bottom + 20], { color: [220, 230, 240] });
      return page.write(text, left, bottom);
    });
    const table = asTable(page, texts, [95, 500, 295, 620]);
    const { plan } = page.gather();
    assert.deepEqual(plan.children, [table]);
  });

  it('keeps a real table beside it', () => {
    const page = sheet();
    bars(page);
    const texts = ['Jahr', 'Zahl', '2008', '36', '2013', '36', '2018', '27'].map((text, at) =>
      page.write(text, 350 + 60 * (at % 2), 600 - 25 * Math.floor(at / 2))
    );
    const table = asTable(page, texts, [345, 520, 450, 612]);
    const found = page.gather();
    assert.ok(found.plan.children.includes(table));
    const [figure] = figuresOf(found);
    assert.ok(figure.box[2] < 345);
  });

  it('keeps a table beside it that has lines of its own', () => {
    const page = sheet();
    bars(page);
    const texts = ['Jahr', 'Zahl', '2008', '36', '2013', '36', '2018', '27'].map((text, at) =>
      page.write(text, 350 + 120 * (at % 2), 596 - 25 * Math.floor(at / 2))
    );
    const grid = { color: [0, 0, 0] };
    for (const x of [345, 465, 575]) page.draw([x, 512, x + 0.9, 612], grid);
    for (const y of [512, 537, 562, 587, 611]) page.draw([345, y, 576, y + 0.9], grid);
    const table = asTable(page, texts, [345, 512, 576, 612]);
    const found = page.gather();
    assert.ok(found.plan.children.includes(table));
    const [figure] = figuresOf(found);
    assert.ok(figure.box[2] < 345);
  });

  it('keeps a table beside it that has only level lines, where the lines of the chart end', () => {
    const page = sheet();
    bars(page);
    for (const y of [500, 540, 580, 620]) page.draw([100, y, 320, y + 0.5]);
    const texts = ['Jahr', 'Zahl', '2008', '36', '2013', '36', '2018', '27'].map((text, at) =>
      page.write(text, 350 + 120 * (at % 2), 596 - 25 * Math.floor(at / 2))
    );
    for (const y of [512, 587, 611]) page.draw([340, y, 576, y + 0.9], { color: [0, 0, 0] });
    const table = asTable(page, texts, [340, 512, 576, 612]);
    const found = page.gather();
    assert.ok(found.plan.children.includes(table));
    const [figure] = figuresOf(found);
    assert.ok(figure.box[2] < 340);
  });

  /** Half a page of water, and on it bars that are small pictures over the lines of their axis. */
  const onPhoto = ({ isRuled = true } = {}) => {
    const page = sheet();
    const own = [page.draw([0, 0, 595, 500], { isPicture: true })];
    ['0 mm', '200 mm', '400 mm', '600 mm'].forEach((text, at) => {
      page.write(text, 60, 196 + 40 * at);
      if (isRuled || at < 2)
        own.push(page.draw([100, 200 + 40 * at, 500, 200 + 40 * at], { points: 2, isLine: true }));
    });
    for (const top of [260, 290, 310])
      own.push(page.draw([105, 200, 495, top], { isPicture: true, points: undefined }));
    // A line ties a number over the chart to its bar.
    own.push(page.draw([200, 300, 200.5, 350], { points: 2, isLine: true }));
    page.write('Höchstwert', 180, 372);
    page.write('590 mm', 185, 360);
    page.write('Regen im Verbandsgebiet', 100, 400, {
      role: 'H3',
      size: 20,
      box: [100, 400, 330, 420]
    });
    // Signs over their names.
    [100, 200].forEach((left, at) => {
      own.push(page.draw([left, 150, left + 25, 156], { color: [0, 90 * at, 200] }));
      page.write(['Jahr', 'Halbjahr'][at], left, 138);
    });
    const photo = page.figure([0, 0, 595, 500], own, { isPicture: true });
    return { photo, ...page.gather() };
  };

  it('leaves the photo it lies on, with its legend and what a line ties to it', () => {
    const { plan, photo } = onPhoto();
    const [title, chart, last] = plan.children;
    assert.deepEqual([title.role, last], ['H3', photo]);
    assert.equal(plan.children.length, 3);
    assert.match(chart.text, /600 mm/);
    assert.match(chart.text, /Höchstwert/);
    assert.match(chart.text, /Halbjahr/);
    assert.deepEqual(photo.content[0].keys, ['p0']);
  });

  it('stays on its photo when no line begins at each number', () => {
    const { plan, photo } = onPhoto({ isRuled: false });
    assert.equal(photo.content[0].keys.length > 5, true);
    assert.equal(plan.children.filter(({ role }) => role === 'Figure').length, 1);
  });

  it('is a figure when it is drawn from lines only', () => {
    const page = sheet();
    ['0', '10', '20', '30'].forEach((text, at) => {
      page.write(text, 80, 496 + 40 * at);
      page.draw([100, 500 + 40 * at, 400, 500 + 40 * at], { points: 2, isLine: true });
    });
    [500, 560, 530, 600, 580, 610].forEach((y, at, all) => {
      if (!at) return;
      const [low, high] = [all[at - 1], y].sort((a, b) => a - b);
      page.draw([50 + 50 * at, low, 100 + 50 * at, high], { points: 2, isLine: true });
    });
    ['2008', '2013', '2018'].forEach((text, at) => page.write(text, 100 + 120 * at, 484));
    page.write('Die Zahl der Anträge steigt seit dem Jahr 2008 fast ohne Pause.', 80, 440);
    const found = page.gather();
    const [figure] = figuresOf(found);
    assert.deepEqual(wordsOf(figure), ['0', '10', '20', '2008', '2013', '2018', '30']);
    assert.equal(found.plan.children.length, 2);
  });

  it('is a figure when pieces of one pile are as long as their numbers say', () => {
    const pile = values => {
      const page = sheet();
      let bottom = 300;
      for (const [value, height] of values) {
        page.draw([100, bottom, 160, bottom + height], { color: [200, 200, 200] });
        page.write(value, 118, bottom + height / 2 - 4);
        page.write(`${bottom} fällig`, 175, bottom + height / 2 - 4);
        bottom += height;
      }
      return figuresOf(page.gather()).length;
    };
    const sizes = [
      ['64,1', 64.1],
      ['49,3', 49.3],
      ['32,6', 32.6],
      ['89,9', 89.9]
    ];
    assert.equal(pile(sizes), 1);
    // The cells of a column, one of them higher because of a second line.
    assert.equal(pile(sizes.map(([text], at) => [text, at === 1 ? 44 : 30])), 0);
  });

  it('is no figure when rows are numbered from the top or from the bottom', () => {
    const page = sheet();
    [1, 2, 3, 4, 5].forEach((_, at) => {
      page.write(`${5 - at}`, 80, 600 - 20 * at);
      page.write('Antrag auf Wohngeld', 110, 600 - 20 * at);
      page.draw([75, 595 - 20 * at, 400, 595 - 20 * at], { points: 2, isLine: true });
    });
    assert.equal(figuresOf(page.gather()).length, 0);
  });

  describe('drawn from boxes and arrows', () => {
    const boxes = (page, { gap = 30, arrows = true } = {}) =>
      ['Antrag stellen', 'Antrag prüfen', 'Bescheid geben'].map((text, at) => {
        const left = 80 + (120 + gap) * at;
        page.draw([left, 500, left + 120, 560], { color: [180, 210, 240] });
        if (at && gap && arrows) page.draw([left - gap, 526, left, 534], { points: 7 });
        return page.write(text, left + 20, 526);
      });

    it('is one figure when a name stands at it', () => {
      const page = sheet();
      boxes(page);
      const name = page.write('Abbildung 2: Der Weg eines Antrags', 80, 480);
      const { plan } = page.gather();
      assert.deepEqual(rolesOf(plan), [
        'Figure Antrag stellen Antrag prüfen Bescheid geben',
        `P ${name.text}`
      ]);
      assert.equal(plan.children[0].content.flatMap(({ keys }) => keys).length, 8);
    });

    it('is one without a name too when its lines join the boxes', () => {
      const page = sheet();
      boxes(page);
      assert.deepEqual(rolesOf(page.gather().plan), [
        'Figure Antrag stellen Antrag prüfen Bescheid geben'
      ]);
    });

    it('stays text without lines and a name, and when its boxes touch like cells', () => {
      const named = sheet();
      boxes(named, { gap: 0 });
      named.write('Abbildung 2: Der Weg eines Antrags', 80, 480);
      const page = sheet();
      boxes(page, { arrows: false });
      for (const { plan } of [named.gather(), page.gather()])
        assert.ok(plan.children.every(({ role }) => role === 'P'));
    });
  });
});

describe('a picture at the end of a page', () => {
  it('takes no text that goes on on the next page', () => {
    const page = sheet();
    withBars(page);
    ['12', '40', '35', '28'].forEach((text, at) => page.write(text, 108 + 50 * at, 510));
    const text = page.write('Nord', 110, 488);
    const characters = [...'und mehr'].map((char, at) => ({
      code: char.codePointAt(0),
      box: [100 + 4 * at, 700, 104 + 4 * at, 708],
      x: 100 + 4 * at,
      y: 700,
      text: { key: '0', fontSize: 8, matrix: [1, 0, 0, 1, 100, 700], font: { name: 'Plain' } }
    }));
    text.content.push({ page: 1, keys: ['0'] });
    const next = { index: 1, characters, shapes: [], annotations: [], pageBox: [0, 0, 595, 842] };
    const { plan } = page.gather([next]);
    assert.ok(plan.children.includes(text));
    const [figure] = plan.children.filter(({ role }) => role === 'Figure');
    assert.ok(figure.content.every(({ page: at }) => at === 0));
  });

  it('gives back what it holds of another page, and such words are not heard in it', () => {
    const at = (text, page) => ({
      index: page,
      pageBox: [0, 0, 595, 842],
      shapes: [],
      annotations: [],
      characters: [...text].map((char, place) => ({
        code: char.codePointAt(0),
        box: [100 + 4 * place, 400, 104 + 4 * place, 408],
        x: 100 + 4 * place,
        y: 400,
        text: { key: 't0', fontSize: 8, matrix: [1, 0, 0, 1, 100, 400], font: { name: 'Plain' } }
      }))
    });
    const pages = [at('Turm', 0), at('Das Dorf liegt im Tal', 1)];
    const figure = {
      id: 1,
      role: 'Figure',
      content: [0, 1].map(page => ({ page, keys: ['t0'] }))
    };
    const plan = { children: [figure, { id: 2, role: 'P', content: [] }] };
    assert.deepEqual(
      silentLines(plan, pages).map(({ page, text }) => [page, text]),
      [[1, 'Das Dorf liegt im Tal']]
    );
    assert.equal(freeOtherPages(plan, pages), 1);
    assert.deepEqual(silentLines(plan, pages), []);
    assert.deepEqual(rolesOf(plan), ['Figure Turm', 'P', 'P Das Dorf liegt im Tal']);
  });
});

describe('a chart that nobody took for one', () => {
  const figuresOf = ({ plan }) => plan.children.filter(({ role }) => role === 'Figure');
  /** Bars on their side from x 150, in pieces; `widths`: of the pieces of each bar. */
  const withRows = (page, bars) =>
    bars.forEach((widths, row) => {
      let left = 150;
      widths.forEach((wide, at) => {
        const low = 600 - 40 * row;
        page.draw([left, low, left + wide, low + 20], { color: [60 + 60 * at, 80, 160] });
        left += wide;
      });
    });

  it('with level bars over an axis is one picture with its names and numbers', () => {
    const page = sheet();
    withRows(page, [
      [160, 50],
      [120, 20]
    ]);
    const title = page.write('Wohnungen nach Art der Nutzung', 100, 660, { role: 'H3' });
    ['49', '46'].forEach((text, at) => page.write(text, 160 + 165 * at, 606));
    ['74', '21'].forEach((text, at) => page.write(text, 160 + 118 * at, 566));
    ['Alle', 'Neue'].forEach((text, at) => page.write(text, 128, 606 - 40 * at));
    ['0', '1', '2', '3', '4', '5'].forEach((text, at) => page.write(text, 148 + 50 * at, 540));
    const after = page.write('Die meisten Wohnungen werden vermietet.', 100, 480);
    const made = page.gather();
    const [figure] = figuresOf(made);
    assert.deepEqual(made.plan.children, [title, figure, after]);
    for (const word of ['49', '21', 'Alle', 'Neue', '5'])
      assert.match(figure.text, new RegExp(word));
  });

  it('with one bar whose pieces are as long as their numbers say is a picture too', () => {
    const chart = widths => {
      const page = sheet();
      withRows(page, [widths]);
      [22, 24, 32, 22].forEach((value, at) => {
        const left = 150 + widths.slice(0, at).reduce((sum, wide) => sum + wide, 0);
        page.write(`${value}%`, left + widths[at] / 2 - 6, 606);
      });
      return figuresOf(page.gather()).length;
    };
    assert.equal(chart([66, 72, 96, 66]), 1);
    // The heads of a table with colors say nothing about the width of their columns.
    assert.equal(chart([75, 75, 75, 75]), 0);
  });

  it('with two charts in one column has its own bars only', () => {
    const page = sheet();
    withRows(page, [[90], [60], [120]]);
    const axis = y => ['0', '10', '20', '30'].forEach((t, at) => page.write(t, 148 + 50 * at, y));
    axis(505);
    [70, 130, 40].forEach((wide, row) =>
      page.draw([150, 470 - 40 * row, 150 + wide, 490 - 40 * row])
    );
    axis(375);
    assert.equal(figuresOf(page.gather()).length, 2);
  });

  it('with pieces of many sizes is one picture, and a list of colored boxes is none', () => {
    const colors = [
      [200, 0, 0],
      [0, 160, 0],
      [0, 0, 200],
      [200, 160, 0],
      [160, 0, 160]
    ];
    const made = (boxes, numbers = [347, 247, 117, 377, 667]) => {
      const page = sheet();
      boxes.forEach((box, at) => {
        page.draw(box, { color: colors[at] });
        page.write(`${numbers[at]}`, box[0] + 10, box[1] + 5);
      });
      return figuresOf(page.gather()).length;
    };
    const flow = [
      [100, 600, 220, 660],
      [220, 600, 300, 660],
      [300, 600, 340, 660],
      [100, 500, 190, 590],
      [190, 480, 340, 590]
    ];
    assert.equal(made(flow), 1);
    // The numbers of pages on pictures of any size.
    assert.equal(made(flow, [6, 14, 20, 34, 18]), 0);
    assert.equal(
      made(colors.map((_, at) => [100, 600 - 30 * at, 300, 628 - 30 * at + (at % 2)])),
      0
    );
  });

  it('keeps its flag when its numbers are read alone', () => {
    const page = sheet();
    withRows(page, [
      [160, 50],
      [120, 20]
    ]);
    ['0', '1', '2', '3', '4', '5'].forEach((text, at) => page.write(text, 148 + 50 * at, 540));
    const plan = { children: [...page.children] };
    const { pages } = page.gather();
    assert.deepEqual(looseCharts(plan, pages), [0]);
    const figure = { role: 'Figure', content: plan.children.flatMap(({ content }) => content) };
    assert.deepEqual(looseCharts({ children: [figure] }, pages), []);
  });
});
