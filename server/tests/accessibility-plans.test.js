// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Plans: their loose numbers are no table, their boxes of text stay text, and their legend is said. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gatherCharts } from '../services/documents/accessibility/engine/gatherCharts.js';
import { legendsIn } from '../services/documents/accessibility/engine/legends.js';
import { sayMaps } from '../services/documents/accessibility/engine/mapWords.js';

/** A page with a figure, and a node for each text. */
function sheet() {
  const characters = [];
  const shapes = [];
  const children = [];
  let id = 0;
  const write = (words, x, y, { role = 'P', size = 6, isTurned = false } = {}) => {
    id += 1;
    const key = `${id}`;
    const matrix = isTurned ? [0, 1, -1, 0, x, y] : [1, 0, 0, 1, x, y];
    const text = { key, fontSize: size, matrix, font: { name: 'Plain' }, color: [0, 0, 0] };
    [...words].forEach((char, at) => {
      const along = 0.5 * size * at;
      const [left, low] = isTurned ? [x - size, y + along] : [x + along, y];
      const [wide, high] = isTurned ? [size, 0.5 * size] : [0.5 * size, size];
      characters.push({
        code: char.codePointAt(0),
        box: [left, low, left + wide, low + high],
        x: left,
        y: low,
        text
      });
    });
    const own = characters.filter(letter => letter.text === text).map(({ box }) => box);
    const box = [0, 1, 2, 3].map(side =>
      Math[side < 2 ? 'min' : 'max'](...own.map(letter => letter[side]))
    );
    const node = { id, role, text: words, box, content: [{ page: 0, keys: [key] }] };
    children.push(node);
    return node;
  };
  const draw = (box, more = {}) => {
    const key = `p${shapes.length}`;
    shapes.push({ key, box, points: 5, isFilled: true, color: [200, 200, 200], ...more });
    return key;
  };
  const figure = (box, keys, more = {}) => {
    id += 1;
    const node = { id, role: 'Figure', box, content: [{ page: 0, keys }], ...more };
    children.unshift(node);
    return node;
  };
  const pages = [{ index: 0, characters, shapes, annotations: [], pageBox: [0, 0, 600, 800] }];
  const plan = { children, pages: [{ reasons: [] }], language: 'de' };
  return { children, shapes, write, draw, figure, pages, plan };
}

/** Makes a table of texts, `wide` in each row. */
function asTable({ children }, texts, wide) {
  for (const text of texts) children.splice(children.indexOf(text), 1);
  const rows = Array.from({ length: Math.ceil(texts.length / wide) }, (_, row) => ({
    role: 'TR',
    children: texts
      .slice(row * wide, (row + 1) * wide)
      .map(({ id, text, content }) => ({ id: 1000 + id, role: 'TD', text, content }))
  }));
  const box = [0, 1, 2, 3].map(side =>
    Math[side < 2 ? 'min' : 'max'](...texts.map(text => text.box[side]))
  );
  const table = { id: 999, role: 'Table', box, children: rows };
  children.push(table);
  return table;
}

describe('the numbers of a plan', () => {
  /** Graves in rows that run `slope` points up with each grave, each grave with its number. */
  const graves = (page, slope) => {
    const keys = [];
    const numbers = [];
    for (let at = 0; at < 48; at += 1) {
      const [column, row] = [at % 8, Math.floor(at / 8)];
      const [x, y] = [100 + 40 * column - slope * row, 300 + 40 * row + slope * column];
      const reach = slope ? 6 : 0;
      keys.push(page.draw([x, y - reach, x + 40 + reach, y + 40]));
      numbers.push(page.write(`${at + 1}`, x + 18, y + 16));
    }
    page.figure([60, 280, 500, 640], keys);
    return numbers;
  };
  const rolesOf = ({ children }) => children.map(({ role }) => role);

  it('go into the plan when each stands in a turned field of its own', () => {
    const page = sheet();
    asTable(page, graves(page, 7.3), 8);
    gatherCharts(page.plan, page.pages);
    assert.deepEqual(rolesOf(page), ['Figure']);
    const [{ content }] = page.children;
    assert.equal(
      content.flatMap(({ keys }) => keys).filter(key => !key.startsWith('p')).length,
      48
    );
  });

  it('go into the plan in straight rows, when they count on and trees stand between them', () => {
    const page = sheet();
    const numbers = graves(page, 0);
    for (let at = 0; at < 14; at += 1)
      page.draw([90 + 24 * at, 410, 104 + 24 * at, 424], { points: 20, hasCurves: true });
    asTable(page, numbers, 8);
    gatherCharts(page.plan, page.pages);
    assert.deepEqual(rolesOf(page), ['Figure']);
  });

  it('stay a table in straight rows when they do not count on', () => {
    const page = sheet();
    const numbers = graves(page, 0);
    for (let at = 0; at < 14; at += 1)
      page.draw([90 + 24 * at, 410, 104 + 24 * at, 424], { points: 20, hasCurves: true });
    for (const [at, { content }] of numbers.entries()) {
      const own = page.pages[0].characters.filter(({ text }) => text.key === content[0].keys[0]);
      own.forEach(letter => (letter.code = 48 + ((7 * at + 3 * own.indexOf(letter)) % 10)));
    }
    const table = asTable(page, numbers, 8);
    gatherCharts(page.plan, page.pages);
    assert.ok(page.children.includes(table));
  });

  it('stay a table when the fields stand in rows and columns', () => {
    const page = sheet();
    const table = asTable(page, graves(page, 0), 8);
    gatherCharts(page.plan, page.pages);
    assert.ok(page.children.includes(table));
  });
});

describe('a drawn plan', () => {
  /** Areas with many corners all over the page. */
  const areas = page =>
    Array.from({ length: 140 }, (_, at) =>
      page.draw(
        [
          40 + 36 * (at % 14),
          100 + 60 * Math.floor(at / 14),
          72 + 36 * (at % 14),
          150 + 60 * Math.floor(at / 14)
        ],
        { points: 12 }
      )
    );

  it('takes the signs of its trees, also when they came out as a table', () => {
    const page = sheet();
    page.figure([40, 100, 540, 700], areas(page));
    const trees = Array.from({ length: 18 }, (_, at) =>
      page.write('F', 100 + 40 * (at % 6), 300 + 40 * Math.floor(at / 6))
    );
    asTable(page, trees, 6);
    gatherCharts(page.plan, page.pages);
    assert.deepEqual(
      page.children.map(({ role }) => role),
      ['Figure']
    );
  });

  it('leaves the boxes of text on it alone when it lies on its side', () => {
    const page = sheet();
    page.figure([40, 100, 540, 700], areas(page));
    const isTurned = true;
    const box = [
      page.write('Kanueinstieg Bestand', 200, 300, { role: 'H2', isTurned }),
      page.write('bleibt erhalten', 209, 300, { isTurned })
    ];
    page.write('Werse', 300, 410, { isTurned: false });
    gatherCharts(page.plan, page.pages);
    assert.ok(box.every(node => page.plan.children.includes(node)));
    assert.equal(
      page.plan.children.filter(({ role, text }) => role === 'P' && text === 'Werse').length,
      0
    );
  });

  it('leaves the words of its title block to be read', () => {
    const page = sheet();
    const keys = areas(page);
    const isTurned = true;
    const scale = page.write('Maßstab 1 : 500', 430, 140, { isTurned });
    page.children.splice(page.children.indexOf(scale), 1);
    page.figure([40, 100, 540, 700], [...keys, ...scale.content[0].keys]);
    const names = [
      ['Projekt-Nr.', 420, 160],
      ['gezeichnet', 440, 120],
      ['geprüft', 450, 110],
      ['Datum', 470, 120],
      ['Lageplan', 470, 160]
    ].map(([text, x, y]) => page.write(text, x, y, { isTurned }));
    page.write('Werse', 200, 430);
    gatherCharts(page.plan, page.pages);
    for (const name of names) assert.ok(page.plan.children.includes(name), name.text);
    const read = page.plan.children.filter(({ role }) => role === 'P').map(({ text }) => text);
    assert.ok(read.includes('Maßstab 1 : 500'));
    assert.ok(!read.includes('Werse'));
  });
});

describe('the legend of a map', () => {
  const entries = ['Gräber', 'Rasen', 'Hecken', 'Kapelle'];
  const withLegend = page => {
    const keys = entries.map((text, at) => {
      page.write(text, 80, 200 - 14 * at);
      return page.draw([60, 199 - 14 * at, 74, 207 - 14 * at], { color: [10 * at, 90, 50 * at] });
    });
    page.write('1:200', 80, 120);
    const texts = page.children.splice(0).flatMap(({ content }) => content[0].keys);
    return page.figure([50, 100, 400, 400], [...keys, ...texts], { isMap: true });
  };

  it('is said when nobody describes the map', () => {
    const page = sheet();
    const map = withLegend(page);
    sayMaps([map], page.plan, page.pages);
    assert.equal(map.alt, 'Legende im Bild: Gräber; Rasen; Hecken; Kapelle. Maßstab: 1:200.');
  });

  it('is said with the headings over its entries', () => {
    const page = sheet();
    const first = page.write('Gesetzlich geschützt', 60, 212, { role: 'H2' });
    const texts = [
      ['Bäume', 200],
      ['Hecken', 186],
      ['Wiesen', 146],
      ['Wege', 132]
    ].flatMap(([text, y], at) => {
      const { content } = page.write(text, 80, y);
      const sign = page.draw([60, y - 1, 74, y + 7], { color: [10 * at, 90, 50 * at] });
      return [...content[0].keys, sign];
    });
    page.children.splice(1);
    const second = page.write('Nicht geschützt', 60, 158, { role: 'H2' });
    const other = page.write('Karte des Parks', 60, 300, { role: 'H1' });
    const map = page.figure([50, 100, 400, 400], texts, { isMap: true });
    sayMaps([map], page.plan, page.pages);
    assert.equal(
      map.alt,
      'Legende im Bild: Gesetzlich geschützt: Bäume; Hecken. Nicht geschützt: Wiesen; Wege.'
    );
    assert.deepEqual(page.plan.children, [map, other]);
    const keys = map.content.flatMap(part => part.keys);
    for (const { content } of [first, second]) assert.ok(keys.includes(content[0].keys[0]));
  });

  it('does not replace the words of a description', () => {
    const page = sheet();
    const map = Object.assign(withLegend(page), { alt: 'Plan des Friedhofs' });
    sayMaps([map], page.plan, page.pages);
    assert.equal(map.alt, 'Plan des Friedhofs');
  });

  it('is no row of numbers of the scale', () => {
    const at = (text, x) => ({ text, size: 8, box: [x, 20, x + 14, 28] });
    const lines = ['200', '300', '400', '500'].map((text, index) => at(text, 100 + 60 * index));
    const shapes = lines.map(({ box }, index) => ({
      key: `${index}`,
      box: [box[0] - 12, 20, box[0] - 4, 28],
      points: 5,
      isFilled: true,
      color: [index, 0, 0]
    }));
    assert.deepEqual(legendsIn(lines, shapes), []);
  });
});
