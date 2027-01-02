// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** What is printed in a picture is said, each word of it once, or its page goes to a person. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { namedRows } from '../services/documents/accessibility/engine/namedRows.js';
import { markPageTitles } from '../services/documents/accessibility/engine/pageTitles.js';
import {
  sayPrintedValues,
  valueRows
} from '../services/documents/accessibility/engine/printedValues.js';
import {
  dropRepeats,
  takeSaidLabels
} from '../services/documents/accessibility/engine/repeatedWords.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { createPictureDescriber } from '../services/documents/accessibility/service/describePictures.js';

const SENTENCE = 'The council tells everybody that the way at the brook stays closed this year.';
const LANDS = ['Spain', 'France', 'Italy', 'Poland', 'Greece', 'Austria'];
const AREAS = ['505.9', '638.5', '302.1', '311.9', '131.7', '83.9'];
const PEOPLE = ['47.4', '67.5', '59.2', '37.9', '10.6', '8.9'];

/** A file with one page for each of these functions: `({ page, write, photo })`. */
async function fileOf(...makers) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const make of makers) {
    const page = doc.addPage([595, 842]);
    const write = (text, x, y, { size = 10, ...more } = {}) =>
      page.drawText(text, { x, y, size, font, ...more });
    make({ page, write });
  }
  return doc.save();
}

const sentences = write => {
  for (let at = 0; at < 4; at += 1) write(SENTENCE, 60, 780 - at * 14);
};
/** Everything of a plan in the order of reading: `[role, words]`. */
function readingOf({ plan }) {
  const found = [];
  const visit = node => {
    if (node.children?.length) node.children.forEach(visit);
    else found.push([node.role, node.role === 'Figure' ? node.alt || '' : node.text || '']);
  };
  plan.children.forEach(visit);
  return found;
}

/** A page of texts for a plan: `write` returns the node of a text. */
function sheet() {
  const characters = [];
  let id = 0;
  const write = (text, x, y, { role = 'P', size = 8, font = 'Plain' } = {}) => {
    const key = `${(id += 1)}`;
    const own = { key, fontSize: size, matrix: [1, 0, 0, 1, x, y], font: { name: font } };
    [...text].forEach((char, at) => {
      const left = x + at * 0.5 * size;
      const box = [left, y, left + 0.5 * size, y + size];
      characters.push({ code: char.codePointAt(0), box, x: left, y, text: own });
    });
    const box = [x, y, x + text.length * 0.5 * size, y + size];
    return { id, role, text, box, content: [{ page: 0, keys: [key] }] };
  };
  const page = { index: 0, characters, shapes: [], annotations: [], pageBox: [0, 0, 595, 842] };
  return { write, page };
}

/** What is said of a chart with a column of names and a number on both sides of each of them. */
function saidOf({ alt = '', without, beside = '', note } = {}) {
  const { write, page } = sheet();
  const labels = [write('Area in 1,000 km', 300, 560), write('People in millions', 60, 560)];
  LANDS.forEach((land, at) => {
    const y = 530 - at * 20;
    labels.push(write(land, 200, y), write(AREAS[at], 320, y));
    if (at !== without) labels.push(write(PEOPLE[at], 100, y));
  });
  if (note) labels.push(write(note, 60, 575));
  const content = labels.flatMap(own => own.content);
  const figure = { id: 99, role: 'Figure', alt, box: [50, 420, 420, 575], content };
  const plan = { language: 'en', children: [figure], pages: [{}] };
  sayPrintedValues([figure], plan, [page], () => beside);
  return figure.alt;
}

describe('the values that are written in a chart', () => {
  const label = (text, x, y, more = {}) => ({
    text,
    box: [x, y, x + text.length * 5, y + 10],
    size: 10,
    isNumber: /^[\d.]+$/.test(text),
    ...more
  });
  const isYear = text => /^(?:19|20)\d\d$/.test(text);
  const rows = (change = labels => labels) =>
    namedRows(
      change([
        ...LANDS.map((land, at) => label(land, 100, 300 - at * 20)),
        ...AREAS.map((area, at) => label(area, 200, 300 - at * 20))
      ]),
      isYear
    ).rows.map(({ category, label: { text } }) => [category, text]);

  it('belong to the names in their rows', () => {
    assert.deepEqual(
      rows(),
      LANDS.map((land, at) => [land, AREAS[at]])
    );
  });

  it('belong to nobody when one of them does not fit', () => {
    // A number between two rows, two numbers in one, a second column of words.
    for (const more of [
      label('12', 260, 290),
      label('12', 260, 300),
      label('Alps', 160, 280),
      label('1', 103, 300)
    ])
      assert.deepEqual(
        rows(labels => [...labels, more]),
        []
      );
    // Names and years, such as the head of a table.
    assert.deepEqual(
      rows(labels => labels.map(own => (own.isNumber ? { ...own, text: '2020' } : own))),
      []
    );
    assert.deepEqual(
      rows(labels => labels.slice(0, 9)),
      []
    );
  });

  it('on both sides need a name for each side', () => {
    const both = heads =>
      namedRows(
        [
          ...LANDS.map((land, at) => label(land, 100, 300 - at * 20)),
          ...AREAS.map((area, at) => label(area, 200, 300 - at * 20)),
          ...PEOPLE.map((people, at) => label(people, 50, 300 - at * 20)),
          ...heads
        ],
        isYear
      ).rows;
    assert.deepEqual(both([]), []);
    const [first] = both([label('People', 40, 320), label('Area', 200, 320)]);
    assert.equal(first.category, 'Spain');
    assert.equal(first.series, 'Area');
  });

  it('are said behind the words of the author, which stay', () => {
    const alt = saidOf({ alt: 'Bars to both sides show land and people' });
    assert.match(alt, /^Bars to both sides show land and people\. Values \(/);
    assert.match(alt, /\(People in millions \/ Area in 1,000 km\): Spain 47\.4 \/ 505\.9; France/);
    LANDS.forEach((land, at) => assert.ok(alt.includes(`${land} ${PEOPLE[at]} / ${AREAS[at]}`)));
  });

  it('are said with what else is written on the chart', () => {
    assert.match(
      saidOf({ alt: 'Bars.', note: 'Index 1990 = 100' }),
      /picture: Index 1990 = 100\.$/
    );
  });

  it('are not said twice, and not when one of them is missing in the file', () => {
    const list = LANDS.map((land, at) => `${land} ${PEOPLE[at]} ${AREAS[at]}`).join(', ');
    for (const given of [{ alt: list }, { alt: 'Bars.', beside: list }])
      assert.equal(saidOf(given), given.alt);
    assert.equal(saidOf({ alt: 'Bars.', without: 2 }), 'Bars.');
  });

  /** The facts of bars that lie, each `[name, number, more]`, and other texts on the chart. */
  const rowsIn = (bars, { others = [], ...more } = {}) => {
    const labels = bars.flatMap(([name, number, own], at) => [
      { text: name, place: [5, 10 + 20 * at], isNumber: false },
      { text: number, place: [60, 10 + 20 * at], isNumber: true, category: name, ...own }
    ]);
    return valueRows({ labels: [...labels, ...others], ...more }, 120)?.rows ?? null;
  };
  const BARS = [
    ['Training of', '31'],
    ['Housing', '32'],
    ['Two-family', '33'],
    ['Leis- ure', '34']
  ];

  it('are said with both lines of a name', () => {
    const line = (text, x, y) => ({ text, place: [x, y], isNumber: false });
    const others = [line('young people', 5, 16), line('houses', 6, 56), line('in percent', 50, 2)];
    assert.deepEqual(rowsIn(BARS, { others }), [
      ['Training of young people', ['31']],
      ['Housing', ['32']],
      ['Two-family houses', ['33']],
      ['Leisure', ['34']]
    ]);
    assert.equal(rowsIn(BARS, { others: [line('between two rows', 5, 20)] }), null);
  });

  it('leave a name without a number, and say so', () => {
    const loose = { text: 'Rest', place: [5, 50], isNumber: false };
    const others = [loose, { text: 'in percent', place: [50, 2], isNumber: false }];
    const bars = [BARS[0], BARS[1], ['', ''], BARS[3]];
    const labels = bars.flatMap(([name, number], at) => [
      { text: name, place: [5, 10 + 20 * at], isNumber: false },
      { text: number, place: [60, 10 + 20 * at], isNumber: true, category: name }
    ]);
    labels.push({ text: '35', place: [60, 90], isNumber: true, category: 'Work' });
    labels.push({ text: 'Work', place: [5, 90], isNumber: false });
    const own = [...labels.filter(({ text }) => text), ...others];
    assert.deepEqual(valueRows({ labels: own }, 120).without, ['Rest']);
    // A number beside it that was taken for one of the axis: it is a value, and nothing is sure.
    const tick = { text: '33', place: [60, 50], isNumber: true, isAxis: true };
    assert.equal(valueRows({ labels: [...own, tick] }, 120), null);
  });

  it('are values when they look like an axis, and each name has one', () => {
    const taken = labels =>
      labels.map(own => (own.isNumber && own.text > '300' ? { ...own, isAxis: true } : own));
    assert.equal(rows(taken).length, LANDS.length);
    assert.deepEqual(
      rows(labels => taken(labels).slice(0, -1)),
      []
    );
  });

  it('are said in the order of the years', () => {
    const years = ['2014', '2012', '2013', '2011'].map((year, at) => [year, `${31 + at}`]);
    assert.deepEqual(
      rowsIn(years).map(([year]) => year),
      ['2011', '2012', '2013', '2014']
    );
  });

  it('are not said when a share stands between counts, or a part has no number', () => {
    assert.equal(rowsIn([...BARS, ['Travel', '15,3 %']]), null);
    const withSeries = BARS.map(([name, number]) => [name, number, { series: 'Men' }]);
    assert.ok(rowsIn(withSeries, { legend: ['Men'] }));
    assert.equal(rowsIn(withSeries, { legend: ['Men', 'Women'] }), null);
  });

  it('are seen beside a white shape that is turned', async () => {
    const bytes = await fileOf(({ page, write }) => {
      sentences(write);
      page.drawRectangle({ x: 60, y: 300, width: 400, height: 200, color: rgb(0, 0.2, 0.5) });
      // A narrow white mark that is turned: its box reaches over the number, the mark does not.
      const [x, y, width, height] = [90, 330, 50, 5];
      page.drawRectangle({ x, y, width, height, rotate: degrees(40), color: rgb(1, 1, 1) });
      write('4711', 105, 331, { size: 7, color: rgb(1, 1, 1) });
    });
    const { plan } = await repairPdf(bytes, {});
    assert.match(JSON.stringify(plan), /4711/);
  });
});

/** What is said of a picture after these answers, and the requests. */
async function wordsAfter(answers, facts = { isMap: true, labels: [] }) {
  const asked = [];
  const llmClient = {
    async complete({ messages }) {
      asked.push(messages.at(-1).content);
      const own = answers[asked.length - 1];
      return { content: own && JSON.stringify({ kind: 'content', sure: true, ...own }) };
    }
  };
  const describePictures = createPictureDescriber({ llmClient, model: { id: 'eyes' }, user: {} });
  const pictures = [{ id: 1, png: Buffer.from('png'), near: '', facts }];
  const words = await describePictures({ pictures, language: 'de-DE' });
  return { ...words.get(1), asked };
}

describe('the numbers on a map that is only a picture', () => {
  const place = (name, value, more = {}) => ({ name, class: '', value, sure: true, ...more });
  const map = {
    description: 'Karte der Verkehrsmengen in der Altstadt.',
    places: [
      place('Seestraße', '1900'),
      place('Wallstraße', '14600'),
      place('Wallstraße', '15900'),
      place('Dammweg', '16500', { sure: false })
    ],
    others: ['Marktgasse', 'Hafenweg'],
    north: 'none',
    unsaid: 0
  };

  it('are said with their places, and a person checks them', async () => {
    const { alt, confidence, asked } = await wordsAfter([map]);
    assert.equal(asked.length, 1);
    assert.match(alt, /Seestraße: 1900; Wallstraße: 14600, 15900/);
    assert.match(alt, /nicht sicher ist: 16500/);
    assert.match(alt, /Weitere Namen auf der Karte: Marktgasse, Hafenweg\./);
    assert.ok(confidence < 0.7);
  });

  it('are asked for again when some are left out, and then counted', async () => {
    const { alt, confidence, asked } = await wordsAfter([
      { ...map, unsaid: 40 },
      { ...map, unsaid: 12 }
    ]);
    assert.equal(asked.length, 2);
    assert.match(asked[1], /left out: about 40 numbers on the map/);
    assert.match(alt, /Etwa 12 weitere Zahlen der Karte sind hier nicht genannt\./);
    assert.ok(confidence < 0.7);
  });

  it('are not counted by a model when the file has them', async () => {
    const labels = [{ text: '1900', isNumber: true, place: [10, 10] }];
    const { alt } = await wordsAfter([{ ...map, unsaid: 40 }], { isMap: true, labels });
    assert.doesNotMatch(alt, /weitere Zahlen/);
  });
});

describe('a description that says north without an arrow', () => {
  const guess = {
    description: 'Plan der Siedlung am Fluss. Im Norden liegen drei Gärten und ein Spielplatz.',
    north: 'none'
  };

  it('is asked for in the words of the page', async () => {
    const { alt, asked } = await wordsAfter([
      guess,
      { ...guess, description: 'Plan der Siedlung am Fluss. Oben liegen drei Gärten.' }
    ]);
    assert.match(asked[1], /no north arrow/);
    assert.match(alt, /Oben liegen drei Gärten/);
  });

  it('is not asked for again when the arrow is there', async () => {
    const { alt, asked } = await wordsAfter([{ ...guess, north: 'up' }]);
    assert.equal(asked.length, 1);
    assert.match(alt, /Im Norden/);
  });
});

describe('the title of a page with a picture below it', () => {
  /** Three pages with a heading and a text, and a page with a text over a picture. */
  const planWith = ({ x = 60, size = 18, heads = 3 } = {}) => {
    const pages = [];
    const children = [];
    const on = (page, node) => {
      children.push({ ...node, id: children.length + 1, content: [{ ...node.content[0], page }] });
    };
    for (let at = 0; at < heads; at += 1) {
      const { write, page } = sheet();
      on(at, write('Costs of the plan', 60, 780, { role: 'H2', size: 18 }));
      on(at, write(SENTENCE, 60, 700));
      pages.push(page);
    }
    const { write, page } = sheet();
    on(heads, { role: 'Figure', box: [60, 40, 500, 760], content: [{ keys: [] }] });
    on(heads, write('Traffic in the town', x, 780, { size }));
    pages.push(page);
    const plan = { children };
    markPageTitles(plan, pages);
    return plan.children.slice(-2).map(({ role }) => role);
  };

  it('is a heading like those of the other pages, and read first', () => {
    assert.deepEqual(planWith(), ['H2', 'Figure']);
  });

  it('stays a text at another place, in other letters, or with few pages like it', () => {
    for (const other of [{ x: 90 }, { size: 11 }, { heads: 2 }])
      assert.deepEqual(planWith(other), ['Figure', 'P']);
  });
});

describe('the message of an office program in place of a picture', () => {
  const MESSAGE = 'Das Bild kann nicht angezeigt werden.';
  const readWith = async size => {
    const bytes = await fileOf(({ write }) => {
      sentences(write);
      write(MESSAGE, 60, 400, { size });
    });
    const result = await repairPdf(bytes, {});
    return {
      text: JSON.stringify(readingOf(result)),
      reasons: result.report.needsPerson.flatMap(({ reasons }) => reasons)
    };
  };

  it('is not read when nobody can see it, and is no lost text', async () => {
    const { text, reasons } = await readWith(1.2);
    assert.doesNotMatch(text, /nicht angezeigt/);
    assert.ok(!reasons.includes('silent-text'), String(reasons));
  });

  it('is read when it is as large as other text', async () => {
    assert.match((await readWith(10)).text, /nicht angezeigt/);
  });
});

describe('words that stand in a picture and beside it', () => {
  const LONG =
    'Weimar ist nicht nur die bekannte Stadt der Dichter, sie ist auch eine Stadt der Studenten';
  const figure = (alt, more = {}) => ({
    id: 1,
    role: 'Figure',
    alt,
    box: [0, 0, 300, 300],
    content: [{ page: 0, keys: ['a'] }],
    ...more
  });
  const label = (id, text, box = [20, 20 * id, 120, 20 * id + 10], role = 'P') => ({
    id,
    role,
    text,
    box,
    content: [{ page: 0, keys: [`k${id}`] }]
  });

  it('are quoted only with the first of them', () => {
    const words = new Map([[1, { alt: `Ein Mann im Flur, daneben: „${LONG}.“ Er lächelt.` }]]);
    dropRepeats([figure('')], words, new Map([[0, `Willkommen. ${LONG}.`]]));
    assert.equal(
      words.get(1).alt,
      'Ein Mann im Flur, daneben: „Weimar ist nicht nur …“ Er lächelt.'
    );
  });

  it('are quoted whole when the page does not read them, or a person wrote this', () => {
    const alt = `Ein Mann im Flur, daneben: „${LONG}.“ Er lächelt.`;
    for (const [entry, beside] of [
      [{ alt }, 'Ein anderer Text, der hier steht.'],
      [{ alt, by: 'person' }, LONG]
    ]) {
      const words = new Map([[1, entry]]);
      dropRepeats([figure('')], words, new Map([[0, beside]]));
      assert.equal(words.get(1).alt, alt);
    }
  });

  const left = (alt, labels) => {
    const own = figure(alt);
    const plan = { children: [own, ...labels] };
    takeSaidLabels([own], plan, ({ text }) => text);
    return plan.children.slice(1).map(({ text }) => text);
  };

  it('go into the picture when its words say all labels on it', () => {
    const alt = 'Säulen: realisiert 1.689 Wohnungen, realisierbar 3.457 Wohnungen.';
    const beside = label(9, 'realisiert', [400, 20, 450, 30]);
    assert.deepEqual(left(alt, [label(2, 'realisiert'), label(3, '1.689'), beside]), [
      'realisiert'
    ]);
    // `1.68` is a part of `1.689`, and another number.
    assert.equal(left(alt, [label(2, 'realisiert'), label(3, '1.68')]).length, 2);
    assert.equal(left(alt, [label(2, 'realisiert'), label(3, '1.689', undefined, 'H2')]).length, 2);
  });

  it('go into the picture alone when they name its photographer', () => {
    const labels = [label(2, 'Foto: Erika Muster'), label(3, 'Ein Satz, der nur hier steht.')];
    assert.deepEqual(left('Ein Haus. Foto: Erika Muster', labels), [
      'Ein Satz, der nur hier steht.'
    ]);
    assert.equal(left('Ein Haus.', labels).length, 2);
  });
});
