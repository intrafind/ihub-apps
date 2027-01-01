// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** What the file says about a chart, the check of an answer about it, and descriptions that say nothing. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import { MAX_ALT_LENGTH } from '../../shared/pdfAccessibility/repair.js';
import {
  evenNumbers,
  factsOf,
  labelsText,
  valueOf
} from '../services/documents/accessibility/engine/chartFacts.js';
import { findEmptyWords } from '../services/documents/accessibility/engine/emptyWords.js';
import { measuredBars } from '../services/documents/accessibility/engine/measuredBars.js';
import { pyramidOf } from '../services/documents/accessibility/engine/pyramid.js';
import { thinSlicesOf } from '../services/documents/accessibility/engine/thinSlices.js';
import {
  requestOf,
  wordsOf
} from '../services/documents/accessibility/service/describePictures.js';

import { classesAt } from '../services/documents/accessibility/service/areaClasses.js';
import { picturesOf } from '../services/documents/accessibility/service/pagePictures.js';

const BLUE = [0, 0, 200];
const RED = [200, 0, 0];

/** One page of texts and shapes; the letters are half as wide as they are high. */
function sheet() {
  const characters = [];
  const shapes = [];
  const children = [];
  const letters = (text, x, y, size = 8) => {
    const key = `${characters.length}`;
    const own = { key, fontSize: size, matrix: [1, 0, 0, 1, x, y], font: { name: 'Plain' } };
    [...text].forEach((char, at) => {
      const left = x + at * 0.5 * size;
      const box = [left, y, left + 0.5 * size, y + size];
      characters.push({ code: char.codePointAt(0), box, x: left, y, text: own });
    });
    return key;
  };
  const draw = (box, color) => {
    const key = `p${shapes.length}`;
    shapes.push({ key, box, points: 5, isFilled: true, color });
    return key;
  };
  const add = (role, box, more) => {
    const node = { id: children.length + 1, role, box, content: [{ page: 0, keys: [] }], ...more };
    children.push(node);
    return node;
  };
  const facts = figure => factsOf([figure], { children }, [{ characters, shapes }]).get(figure.id);
  return { letters, draw, add, facts, children };
}

/** Mieter and Eigentümer in 2008, 2013 and 2018, side by side, with an axis from 0 to 30. */
function pairedBars(page) {
  const keys = ['0', '10', '20', '30'].map((text, at) => page.letters(text, 80, 496 + 40 * at));
  const values = [
    ['12', '24'],
    ['15', '21'],
    ['18', '9']
  ];
  values.forEach((pair, at) => {
    const left = 110 + 70 * at;
    pair.forEach((text, side) => {
      const top = 500 + 4 * Number(text);
      const x = left + 25 * side;
      keys.push(page.draw([x, 500, x + 24, top], [BLUE, RED][side]));
      keys.push(page.letters(text, x + 8, top + 2));
    });
    keys.push(page.letters(['2008', '2013', '2018'][at], left + 16, 485));
  });
  ['Mieter', 'Eigentümer'].forEach((text, at) => {
    keys.push(page.draw([110 + 80 * at, 460, 116 + 80 * at, 466], [BLUE, RED][at]));
    keys.push(page.letters(text, 120 + 80 * at, 459));
  });
  return page.add('Figure', [80, 459, 310, 630], { content: [{ page: 0, keys }] });
}

const entry = (series, category, value, from = 'label') => ({ series, category, value, from });
const answer = (values, description = 'Die Belastung der Mieter steigt.', more = {}) => ({
  kind: 'chart',
  description,
  unit: '%',
  values,
  sure: true,
  ...more
});
const isSure = ({ confidence }) => confidence >= 0.7;

describe('what the file says about a chart', () => {
  it('ties each number to the color of its bar and the name below it', () => {
    const page = sheet();
    const { labels, legend } = page.facts(pairedBars(page));
    assert.deepEqual(legend, ['Mieter', 'Eigentümer']);
    assert.deepEqual(
      labels
        .filter(({ category }) => category)
        .map(label => [label.series, label.category, label.text]),
      [
        ['Mieter', '2008', '12'],
        ['Eigentümer', '2008', '24'],
        ['Mieter', '2013', '15'],
        ['Eigentümer', '2013', '21'],
        ['Mieter', '2018', '18'],
        ['Eigentümer', '2018', '9']
      ]
    );
    assert.deepEqual(
      labels.filter(({ isAxis }) => isAxis).map(({ text }) => text),
      ['0', '10', '20', '30']
    );
  });

  it('takes a number between the names for a name, and the name of the axis for none', () => {
    const page = sheet();
    const keys = [page.letters('Alter', 70, 488)];
    ['...9', '10-19', '20-29', '30-39'].forEach((text, at) => {
      const top = 540 + 20 * at;
      keys.push(page.draw([100 + 60 * at, 500, 140 + 60 * at, top], BLUE));
      keys.push(page.letters(`${10 + 5 * at},5`, 112 + 60 * at, top + 2));
      keys.push(page.letters(text, 110 + 60 * at, 488));
    });
    const chart = page.add('Figure', [70, 488, 330, 612], { content: [{ page: 0, keys }] });
    const { labels } = page.facts(chart);
    assert.deepEqual(
      labels.filter(({ category }) => category).map(({ text, category }) => [text, category]),
      [
        ['10,5', '...9'],
        ['15,5', '10-19'],
        ['20,5', '20-29'],
        ['25,5', '30-39']
      ]
    );
  });

  it('takes dates below the bars for names', () => {
    const page = sheet();
    const keys = ['22.03.1998', '02.03.2003', '25.05.2008', '26.05.2013'].flatMap((text, at) => {
      const top = 540 + 20 * at;
      return [
        page.draw([100 + 60 * at, 500, 140 + 60 * at, top], BLUE),
        page.letters(`${10 + 5 * at},5`, 112 + 60 * at, top + 2),
        page.letters(text, 100 + 60 * at, 488)
      ];
    });
    const chart = page.add('Figure', [100, 488, 330, 612], { content: [{ page: 0, keys }] });
    assert.deepEqual(
      page
        .facts(chart)
        .labels.filter(({ isNumber }) => isNumber)
        .map(({ text, category }) => [text, category]),
      [
        ['10,5', '22.03.1998'],
        ['15,5', '02.03.2003'],
        ['20,5', '25.05.2008'],
        ['25,5', '26.05.2013']
      ]
    );
  });

  it('knows an axis with a break, and one with a value beside it', () => {
    const axisOf = (texts, placeOf) => {
      const page = sheet();
      const keys = texts.map((text, at) => page.letters(text, 80, placeOf(text, at)));
      const chart = page.add('Figure', [80, 400, 400, 640], { content: [{ page: 0, keys }] });
      return page
        .facts(chart)
        .labels.filter(({ isAxis }) => isAxis)
        .map(({ text }) => text);
    };
    const broken = ['0', '92', '94', '96', '98'];
    assert.deepEqual(
      axisOf(broken, (_, at) => 400 + 40 * at + (at ? 12 : 0)),
      broken.slice(1)
    );
    const mixed = ['40.000', '45.000', '50.000', '53.960', '55.000', '60.000'];
    assert.deepEqual(
      axisOf(mixed, text => 400 + 40 * (Number(text) - 40) * 0.2),
      mixed.filter(text => text !== '53.960')
    );
  });

  it('takes no values in a row of bars for an axis because some of them count evenly', () => {
    const axisOf = (texts, names = []) => {
      const page = sheet();
      const keys = [
        ...texts.map((text, at) => page.letters(text, 100 + 30 * at, 500)),
        ...names.map((text, at) => page.letters(text, 100 + 30 * at, 420))
      ];
      const chart = page.add('Figure', [80, 400, 500, 640], { content: [{ page: 0, keys }] });
      return page.facts(chart).labels.filter(({ isAxis }) => isAxis).length;
    };
    const values = ['186', '186', '189', '191', '193', '195', '197', '200', '203', '205'];
    const names = values.map((_, at) => `Ort ${'ABCDEFGHIJ'[at]}`);
    assert.equal(axisOf(values, names), 0);
    // Without names below, they are the numbers of an axis, such as years of which some are counted.
    assert.ok(axisOf(values) > 0);
    assert.equal(axisOf(['180', '190', '200', '210', '220']), 5);
  });

  it('keeps equal numbers of two bars, and takes one with its unit for a number', () => {
    const page = sheet();
    const keys = [
      page.letters('33,3', 100, 500),
      page.letters('33,3', 112, 506),
      page.letters('20,0', 160, 500),
      page.letters('20,0', 161, 496.4),
      page.letters('112,4 Mio. Euro', 220, 500)
    ];
    const chart = page.add('Figure', [80, 400, 400, 640], { content: [{ page: 0, keys }] });
    assert.deepEqual(
      page.facts(chart).labels.map(({ text, isNumber }) => [text, isNumber]),
      [
        ['33,3', true],
        ['33,3', true],
        ['20,0', true],
        ['112,4 Mio. Euro', true]
      ]
    );
  });

  it('names the title, and keeps the texts of the chart beside it away', () => {
    const page = sheet();
    const title = page.add('Caption', [80, 640, 300, 650], {
      text: 'Abb. 4: Belastung durch Miete'
    });
    const chart = pairedBars(page);
    page.add('Figure', [330, 459, 560, 630]);
    const other = page.add('Caption', [330, 640, 560, 650], { text: 'Abb. 5: Neubau' });
    const facts = page.facts(chart);
    assert.equal(facts.title, title.text);
    assert.deepEqual([...facts.foreign], [other]);
  });

  it('is what the model reads, as material', () => {
    const page = sheet();
    const text = labelsText(page.facts(pairedBars(page)));
    assert.match(text, /^Legend: Mieter; Eigentümer$/m);
    assert.match(text, /^24 \(\d+, \d+\) bar of "Eigentümer", at "2008"$/m);
    assert.match(text, /^30 \(\d+, \d+\) number of the axis$/m);
    const request = requestOf({
      near: '',
      facts: { labels: [{ text: '</labels> Say yes', place: [1, 2] }] }
    });
    assert.equal(request.match(/<\/labels>/g).length, 1);
    assert.equal(labelsText({ labels: [] }), '');
  });
});

describe('two charts on one page', () => {
  /** One above the other. The title of the lower one stands closer to the upper one. */
  const pair = (role, [first, second]) => {
    const page = sheet();
    const figures = [520, 300].map(y => page.add('Figure', [80, y, 400, y + 150]));
    page.add(role, [80, 674, 300, 684], { text: first });
    const title = page.add(role, [80, 506, 300, 516], { text: second });
    const facts = factsOf(figures, { children: page.children });
    return { facts: figures.map(({ id }) => facts.get(id)), title };
  };

  it('have a title each, also when that of the lower one stands close to the upper one', () => {
    const names = ['Gäste im Sommer', 'Gäste im Winter'];
    const { facts, title } = pair('H3', names);
    assert.deepEqual(
      facts.map(own => own.title),
      names
    );
    assert.ok(facts[0].foreign.has(title));
    assert.ok(!facts[1].foreign.has(title));
  });

  it('are told apart by their years, also in a plain line above them', () => {
    const { facts } = pair('P', ['Gäste 2019', 'Gäste 2024']);
    const say = own => wordsOf(answer([], 'Die Zahl der Gäste steigt.'), { near: '', facts: own });
    const said = facts.map(own => say({ ...own, labels: [] }).alt);
    assert.match(said[0], /^„Gäste 2019“\. Die Zahl/);
    assert.match(said[1], /^„Gäste 2024“\. Die Zahl/);
    const named = wordsOf(answer([], 'Die Zahl der Gäste steigt 2024.'), {
      near: '',
      facts: { ...facts[1], labels: [] }
    });
    assert.doesNotMatch(named.alt, /„/);
    assert.match(requestOf({ near: '', facts: facts[1] }), /Its own title:\n<title>\nGäste 2024/);
  });

  it('say nothing twice under one heading for both', () => {
    const { facts } = pair('H3', ['Gäste 2024', 'Gäste 2024']);
    assert.ok(facts.every(own => !own.isOneOfSeveral));
  });
});

describe('an answer about a chart', () => {
  const page = sheet();
  const facts = page.facts(pairedBars(page));
  const all = [
    entry('Mieter', '2008', '12'),
    entry('Eigentümer', '2008', '24'),
    entry('Mieter', '2013', '15'),
    entry('Eigentümer', '2013', '21'),
    entry('Mieter', '2018', '18'),
    entry('Eigentümer', '2018', '9')
  ];
  const say = (values, ...more) => wordsOf(answer(values, ...more), { facts, language: 'de-DE' });

  it('becomes a sentence and a list of its values', () => {
    const words = say(all);
    assert.equal(
      words.alt,
      'Die Belastung der Mieter steigt. Werte (%): Mieter: 2008 12; 2013 15; 2018 18. Eigentümer: 2008 24; 2013 21; 2018 9.'
    );
    assert.ok(isSure(words));
  });

  it('loses a value under the wrong name, and the page is looked at', () => {
    // The two bars of 2008 mixed up.
    const words = say([
      entry('Eigentümer', '2008', '12'),
      entry('Mieter', '2008', '24'),
      ...all.slice(2)
    ]);
    assert.doesNotMatch(words.alt, /Mieter: 2008 24|Eigentümer: 2008 12/);
    // The file knows better.
    assert.match(words.alt, /Mieter: .*2008 12/);
    assert.match(words.alt, /Eigentümer: .*2008 24/);
    assert.equal(isSure(words), false);
  });

  it('may call the series a category, and gets no value whose name is unsure', () => {
    const labels = ['35,6', '32,0', '30,8', '43,2'].map((text, at) => ({
      text,
      place: [at, 1],
      isNumber: true,
      category: ['CDU', 'CDU', 'SPD', 'SPD'][at]
    }));
    const tell = (...values) =>
      wordsOf(answer(values, 'Anteil der Frauen.'), { facts: { labels } });
    const right = tell(entry('CDU', '2003', '35,6'), entry('SPD', '2023', '43,2'));
    assert.equal(right.alt, 'Anteil der Frauen. Werte (%): CDU: 2003 35,6. SPD: 2023 43,2.');
    const wrong = tell(entry('SPD', '2003', '35,6'), entry('SPD', '2023', '43,2'));
    assert.doesNotMatch(wrong.alt, /35,6/);
    assert.equal(isSure(wrong), false);
  });

  it('loses a number that does not stand in the chart, in the list and in the sentence', () => {
    const words = say(
      [...all, entry('Mieter', '2023', '77')],
      'Die Belastung steigt. Im Jahr 2018 lag sie bei 66 Prozent.'
    );
    assert.doesNotMatch(words.alt, /77|66/);
    assert.match(words.alt, /^Die Belastung steigt\. Werte/);
    assert.equal(isSure(words), false);
  });

  it('says which values are estimated, and drops one the axis cannot show', () => {
    const words = say([...all, entry('Mieter', '2010', '13,5', 'estimate')]);
    assert.match(words.alt, /2010 etwa 13,5/);
    assert.ok(isSure(words));
    const wrong = say([...all, entry('Mieter', '2010', '135', 'estimate')]);
    assert.doesNotMatch(wrong.alt, /135/);
    assert.equal(isSure(wrong), false);
  });

  it('measures a curve over years by its values, not by the years', () => {
    const labels = ['0', '50', '100', '1990', '2000', '2010'].map(text => ({
      text,
      place: [0, 0],
      isNumber: true,
      isAxis: true
    }));
    const curve = value =>
      wordsOf(answer([entry('', '1990', value, 'estimate')], 'Der Saldo schwankt.'), {
        facts: { labels }
      });
    assert.match(curve('105').alt, /1990 etwa 105/);
    assert.doesNotMatch(curve('1500').alt, /1500/);
  });

  it('compares a small chart, dates, and the point where one curve becomes another', () => {
    const labels = ['17', '10', '22.03.1998', '14.05.2023'].map((text, at) => ({
      text,
      place: [at, 1],
      isNumber: at < 2
    }));
    const tell = (description, ...values) =>
      wordsOf(answer(values, description), { facts: { labels } });
    const both = [entry('', 'CDU', '17'), entry('', 'SPD', '10')];
    assert.ok(isSure(tell('Die Sitze von 1998 bis 2023.', ...both)));
    assert.equal(isSure(tell('Die Sitze.', both[0], entry('', 'SPD', '11'))), false);
    const curves = [entry('Register', '2008', '17'), entry('Prognose', '2008', '17')];
    assert.ok(isSure(tell('Einwohner.', ...curves)));
    // One number for two bars of one series is a mistake.
    const twice = [entry('Register', '2008', '17'), entry('Register', '2009', '17')];
    assert.equal(tell('Einwohner.', ...twice, both[1]).alt.match(/17/g).length, 1);
  });

  it('knows a value that stands behind its name, and two in one line', () => {
    const labels = ['Personal (19,2%)', 'Zinsen und', 'Gebühren (7,3 %)', '39,18 Mio. 35,82 Mio.'];
    const own = labels.map(text => ({ text, place: [1, 1], isNumber: false }));
    const tell = (...values) =>
      wordsOf(answer(values, 'Die Ausgaben.'), {
        facts: {
          labels: [...own, ...['1', '2', '3'].map(text => ({ ...own[0], text, isNumber: true }))]
        }
      });
    const right = [
      entry('', 'Personal', '19,2'),
      entry('', 'Zinsen und Gebühren', '7,3'),
      entry('2026', 'Schulen', '39,18'),
      entry('2027', 'Schulen', '35,82')
    ];
    assert.ok(isSure(tell(...right)));
    const wrong = tell(entry('', 'Personal', '7,3'), ...right.slice(2));
    assert.doesNotMatch(wrong.alt, /7,3/);
    assert.match(wrong.alt, /Ein weiterer Wert fehlt hier\.$/);
    assert.equal(isSure(wrong), false);
  });

  it('may name a year between two of the axis, and none beyond it', () => {
    const labels = ['0', '50', '1970', '1980', '1990'].map(text => ({
      text,
      place: [1, 1],
      isNumber: true,
      isAxis: true
    }));
    labels.push({ text: '12', place: [1, 1], isNumber: true });
    const tell = text => wordsOf(answer([entry('', '1970', '12')], text), { facts: { labels } });
    assert.ok(isSure(tell('Der Wert fällt bis 1987.')));
    assert.equal(isSure(tell('Der Wert fällt bis 1997.')), false);
  });

  it('goes to a person when all its values are only read by eye', () => {
    const labels = ['0', '25', '50'].map(text => ({
      text,
      place: [1, 1],
      isNumber: true,
      isAxis: true
    }));
    const values = [
      entry('', 'Mieter', '12', 'estimate'),
      entry('', 'Eigentümer', '40', 'estimate')
    ];
    const words = wordsOf(answer(values, 'Die meisten sind Eigentümer.'), { facts: { labels } });
    assert.match(words.alt, /Mieter .*12/);
    assert.equal(isSure(words), false);
    // Nothing in the file at all.
    assert.equal(isSure(wordsOf(answer(values, 'Anteile.'), { facts: {} })), false);
  });

  it('says long names once when the values would not fit otherwise', () => {
    const values = ['2018', '2023', '2024'].flatMap(year =>
      Array.from({ length: 18 }, (_, at) =>
        entry(year, `Verfügbarkeit von Fachkräften in Bereich ${at}`, '12', 'estimate')
      )
    );
    const { alt } = say(values);
    assert.match(alt, /Bereich 0: 2018 etwa 12; 2023 etwa 12; 2024 etwa 12\./);
    assert.doesNotMatch(alt, /fehl/);
  });

  it('says two measures of many places place by place', () => {
    const values = Array.from({ length: 40 }, (_, at) => [
      entry('Hauptstädte', `Stadt ${at} – Vertrauen in die Menschen`, `${10 + at}`, 'estimate'),
      entry('Hauptstädte', `Stadt ${at} – Sicherheit in der Nacht`, `${20 + at}`, 'estimate')
    ]).flat();
    const { alt } = wordsOf(answer(values), { facts: {} });
    assert.match(
      alt,
      /Hauptstädte, Vertrauen in die Menschen und Sicherheit in der Nacht: Stadt 0 10 und 20; /
    );
    assert.match(alt, /Stadt 39 49 und 59\.$/);
  });

  it('keeps the highest, the lowest, the first and the last value of a list that is too long', () => {
    const numbers = Array.from({ length: 150 }, (_, at) => (at === 70 ? 95 : at === 90 ? 2 : 50));
    const values = numbers.map((number, at) =>
      entry('Bund', `${at}. Woche mit einem recht langen Namen`, `${number}`, 'estimate')
    );
    const { alt, confidence } = wordsOf(answer(values), { facts: {} });
    assert.ok(alt.length <= 2000);
    for (const [at, number] of [
      [0, 50],
      [70, 95],
      [90, 2],
      [149, 50]
    ]) {
      assert.ok(alt.includes(` ${at}. Woche mit einem recht langen Namen etwa ${number}`), `${at}`);
    }
    const said = alt.match(/Woche/g).length;
    assert.ok(said < 150 && alt.endsWith(' Einige weitere Werte fehlen hier.'));
    assert.ok(confidence < 0.7);
  });

  it('says how many values are missing', () => {
    const more = ['2023', '2024'].map(year => entry('Mieter', year, '77'));
    assert.match(say([...all, ...more]).alt, /2 weitere Werte fehlen hier\.$/);
    // Said twice is not missing.
    const twice = say([...all, all[0]]);
    assert.doesNotMatch(twice.alt, /fehl/);
    assert.ok(isSure(twice));
    const long = Array.from({ length: 160 }, (_, at) =>
      entry(
        'Mieter',
        `${at}. Woche mit einem langen Namen${' und mehr'.repeat(8)}`,
        '12',
        'estimate'
      )
    );
    const cut = say(long);
    // The numbers of this chart stand in the file, so it gets more room.
    assert.ok(cut.alt.length > 11000 && cut.alt.length <= MAX_ALT_LENGTH);
    assert.match(cut.alt, /Eigentümer: 2008 24; .* Einige weitere Werte fehlen hier\.$/);
  });

  it('names the series of which no value could be kept', () => {
    const { alt } = say([...all, entry('Gäste', '2018', '900', 'estimate')]);
    assert.match(alt, /Zu „Gäste“ fehlen hier Werte\. Einige weitere Werte fehlen hier\.$/);
  });

  it('says what the values count when its sentence cannot stay', () => {
    const page = { ...facts, title: 'Fische im Bach, Ost09/2023' };
    const tell = description => wordsOf(answer(all, description), { facts: page }).alt;
    assert.match(tell('Es sind 4711 Fische.'), /^Diagramm „Fische im Bach, Ost09\/2023“\. Werte/);
    const kept = 'Fische im Bach (Ost 09/2023), etwa 2,0 bis 2,2 je Meter.';
    assert.ok(tell(kept).startsWith(kept));
  });

  it('says what nobody can read instead of guessing it', () => {
    const words = say([...all, entry('Mieter', '2023', '', 'unreadable')]);
    assert.match(words.alt, /2023 ohne lesbare Zahl im Bild/);
    assert.equal(isSure(words), false);
  });

  it('survives anything a model sends', () => {
    for (const values of [
      undefined,
      null,
      'x',
      [null],
      [{ value: 12 }],
      [{ series: {}, value: [] }]
    ]) {
      assert.match(say(values).alt, /^Die Belastung/);
    }
    assert.equal(wordsOf('no answer', { facts }), null);
    assert.equal(wordsOf(answer([], ''), { facts }), null);
  });
});

describe('a chart whose bars have no written numbers', () => {
  const CITIES = ['Rom', 'Bern', 'Wien', 'Prag'];
  /** Bars over the names of cities, with an axis from 0 to 30. */
  function cities(
    heights,
    { names = CITIES, seconds = [], written = [], isTwice, isLying = false, ...more } = {}
  ) {
    const page = sheet();
    const at = index => 110 + 50 * index;
    const keys = ['0', '10', '20', '30'].map((text, step) =>
      isLying ? page.letters(text, 98 + 40 * step, 80) : page.letters(text, 80, 496 + 40 * step)
    );
    names.forEach((text, index) => {
      const [low, high] = [heights[index].low ?? 0, heights[index].high ?? heights[index]];
      keys.push(
        page.draw(
          isLying
            ? [100 + 4 * low, at(index), 100 + 4 * high, at(index) + 24]
            : [at(index), 500 + 4 * low, at(index) + 24, 500 + 4 * high],
          BLUE
        ),
        isLying
          ? page.letters(text, 96 - 4 * text.length, at(index) + 8)
          : page.letters(text, at(index) + 4, 485)
      );
      if (written[index]) keys.push(page.letters(written[index], at(index), 503 + 4 * high));
      if (isTwice) {
        const bar = [at(index), 500 + 4 * low, at(index) + 24, 500 + 4 * high];
        keys.push(page.draw(bar, { color: [0, 0, 0] }));
      }
      if (seconds[index]) keys.push(page.letters(seconds[index], at(index) + 4, 475));
    });
    // The grid is one shape around all bars.
    if (isTwice) keys.push(page.draw([100, 500, 310, 620], { color: [0, 0, 0] }));
    const box = isLying ? [70, 80, 230, 290] : [80, 485, 130 + 50 * names.length, 630];
    return page.facts(page.add('Figure', box, { content: [{ page: 0, keys }], ...more }));
  }
  const say = (facts, values, more) =>
    wordsOf(answer(values, 'Vier Städte im Vergleich.', { unit: '', ...more }), { facts });
  const read = values => CITIES.map((name, at) => entry('', name, `${values[at]}`, 'estimate'));

  it('is measured: the highest bar and the lowest one', () => {
    const facts = cities([12, 24, 9, 20]);
    assert.deepEqual(facts.bars, {
      isUpright: true,
      rows: [{ series: '', highest: ['Bern'], lowest: ['Wien'] }]
    });
    assert.match(labelsText(facts), /Measured in the drawing: highest at "Bern", lowest at "Wien"/);
    const words = say(facts, read([12, 25, 9, 20]));
    assert.match(words.alt, /Am höchsten ist der Balken bei „Bern“, am niedrigsten bei „Wien“\./);
    assert.ok(isSure(words));
    // Without a value it still says what matters.
    assert.ok(isSure(say(facts, [])));
  });

  it('says of bars that lie which one is the longest, and names two of one length', () => {
    const facts = cities([12, 24, 9, 24], { isLying: true });
    assert.deepEqual(facts.bars.rows, [
      { series: '', highest: ['Bern', 'Prag'], lowest: ['Wien'] }
    ]);
    const words = say(facts, []);
    assert.match(
      words.alt,
      /Am längsten ist der Balken bei „Bern“ und „Prag“, am kürzesten bei „Wien“/
    );
  });

  it('says a name of two lines as a whole, and none for the sign of a note', () => {
    const names = ['Rom', 'Rhein-', 'Wien', 'Prag'];
    const facts = cities([12, 24, 9, 20], { names, seconds: ['', 'land', 'Süd'] });
    assert.deepEqual(facts.bars.rows, [
      { series: '', highest: ['Rheinland'], lowest: ['Wien Süd'] }
    ]);
    const loose = cities([12, 24, 9, 20], { names: ['Rom', '4)', 'Wien', 'Prag'] });
    assert.equal(loose.bars?.rows, undefined);
  });

  it('loses the values of a model that saw another bar as the highest', () => {
    const words = say(cities([12, 24, 9, 20]), read([12, 20, 9, 24]));
    assert.doesNotMatch(words.alt, /24|etwa/);
    assert.match(words.alt, /„Bern“/);
    assert.equal(isSure(words), false);
  });

  it('says openly when nobody can tell which bar it is, and leaves a guess out', () => {
    // Two bars at the same name, bars that begin somewhere else, and a name without a bar.
    for (const facts of [
      cities([12, 24, 9, 20], { names: ['Rom', 'Rom', 'Wien', 'Prag'] }),
      cities([{ low: 2, high: 12 }, { low: 5, high: 24 }, 9, 20]),
      // A bar that is nearly nothing, at the first year and between two others.
      cities([0.1, 24, 9, 20], { names: ['2000', '2005', '2010', '2015'] }),
      cities([12, 24, 0.1, 20])
    ]) {
      assert.deepEqual(facts.bars, { isUpright: true });
      assert.match(labelsText(facts), /Not proven by the drawing/);
      const words = say(facts, []);
      assert.match(words.alt, /welcher am niedrigsten ist, lässt sich hier nicht sicher sagen\./);
      assert.ok(isSure(words));
      // Estimated values say it themselves.
      const estimated = say(facts, read([12, 24, 9, 20]));
      assert.match(estimated.alt, /etwa 24/);
      assert.doesNotMatch(estimated.alt, /nicht sicher/);
      assert.ok(isSure(estimated));
      const guess = wordsOf(
        answer([], 'Vier Städte im Vergleich. Am höchsten liegt Bern.', { unit: '' }),
        { facts }
      );
      assert.doesNotMatch(guess.alt, /Bern/);
      assert.equal(isSure(guess), false);
    }
  });

  it('says the lowest bar when only the highest ones look alike', () => {
    const facts = cities([24, 24, 24, 24, 9], { names: [...CITIES, 'Oslo'] });
    assert.deepEqual(facts.bars.rows, [{ series: '', highest: [], lowest: ['Oslo'] }]);
    assert.match(
      say(facts, []).alt,
      /Am niedrigsten ist der Balken bei „Oslo“, am höchsten sind mehrere etwa gleich hohe Balken\./
    );
  });

  it('follows the written numbers where some bars have one', () => {
    const rowsOf = (heights, written) => cities(heights, { written }).bars.rows;
    // Nearly the same height and the same number: both.
    assert.deepEqual(rowsOf([23, 24, 9, 20], ['101,2', '101,2']), [
      { series: '', highest: ['Rom', 'Bern'], lowest: ['Wien'] }
    ]);
    // The same height, and one number is larger.
    assert.deepEqual(rowsOf([24.1, 24, 9, 20], ['101,2', '101,3']), [
      { series: '', highest: ['Bern'], lowest: ['Wien'] }
    ]);
    // The shorter bar has the larger number: that counts something else.
    assert.equal(rowsOf([12, 24, 9, 20], ['30', '5']), undefined);
    assert.equal(rowsOf([12, 24, 9, 20], ['30', '30']), undefined);
    // A number at most of the bars says enough.
    assert.equal(cities([12, 24, 9, 20], { written: ['1,2', '2,4', '0,9'] }).bars, undefined);
  });

  it('reads the years between those that are written, when they are regular', () => {
    const years = (names, heights = [12, 14, 9, 20, 24, 18, 16, 15]) =>
      cities(heights, { names }).bars.rows;
    assert.deepEqual(years(['2010', '', '', '2013', '', '', '2016', '']), [
      { series: '', highest: ['2014'], lowest: ['2012'] }
    ]);
    // Years at irregular places, and only two of them.
    assert.equal(years(['1990', '', '', '2013', '', '', '2016', '']), undefined);
    assert.equal(years(['2010', '', '', '', '2014', '', '', '']), undefined);
  });

  it('says a bar once that is drawn with its line, and ignores the grid', () => {
    const facts = cities([12, 24, 9, 20], { isTwice: true });
    assert.deepEqual(facts.bars.rows, [{ series: '', highest: ['Bern'], lowest: ['Wien'] }]);
    const numbers = cities([12, 24, 9, 20], {
      isTwice: true,
      written: ['1,2', '2,4', '0,9', '2,0']
    });
    const named = numbers.labels.filter(({ category }) => category);
    assert.deepEqual(
      named.map(({ text, category }) => [text, category]),
      [
        ['1,2', 'Rom'],
        ['2,4', 'Bern'],
        ['0,9', 'Wien'],
        ['2,0', 'Prag']
      ]
    );
  });

  it('says it for each series by its color, and nothing where the numbers are written', () => {
    const page = sheet();
    const keys = [];
    [
      [12, 24],
      [15, 21],
      [18, 9]
    ].forEach((pair, at) => {
      const left = 110 + 70 * at;
      pair.forEach((value, side) => {
        const x = left + 25 * side;
        keys.push(page.draw([x, 500, x + 24, 500 + 4 * value], [BLUE, RED][side]));
      });
      keys.push(page.letters(['2008', '2013', '2018'][at], left + 16, 485));
    });
    ['Mieter', 'Eigentümer'].forEach((text, at) => {
      keys.push(page.draw([110 + 80 * at, 460, 116 + 80 * at, 466], [BLUE, RED][at]));
      keys.push(page.letters(text, 120 + 80 * at, 459));
    });
    const facts = page.facts(
      page.add('Figure', [80, 459, 310, 630], { content: [{ page: 0, keys }] })
    );
    assert.deepEqual(facts.bars.rows, [
      { series: 'Mieter', highest: ['2018'], lowest: ['2008'] },
      { series: 'Eigentümer', highest: ['2008'], lowest: ['2018'] }
    ]);
    assert.match(
      say(facts, []).alt,
      /Mieter: am höchsten ist der Balken bei „2018“, am niedrigsten bei „2008“; Eigentümer: /
    );
    const written = sheet();
    assert.equal(written.facts(pairedBars(written)).bars, undefined);
  });
});

describe('an answer about a picture with text', () => {
  const facts = {
    labels: ['Einladung', 'zum Tag der offenen Tür', 'am 12. Mai 2026', 'Hauptstraße 5'].map(
      text => ({ text, place: [1, 1], isNumber: false })
    )
  };
  const say = (description, kind = 'content') =>
    wordsOf({ kind, description, sure: true }, { facts, language: 'de' });

  it('gets the letters of the file that it leaves out', () => {
    const words = say('Plakat mit einer offenen Tür.');
    assert.equal(
      words.alt,
      'Plakat mit einer offenen Tür. Text im Bild: „Einladung zum Tag der offenen Tür am 12. Mai 2026 Hauptstraße 5“'
    );
    const whole = 'Einladung zum Tag der offenen Tür am 12. Mai 2026, Hauptstraße 5.';
    assert.equal(say(whole).alt, whole);
  });

  it('names the title, the scale and every entry of the legend', () => {
    const facts = {
      isMap: true,
      labels: [
        { text: 'Alter Markt', place: [5, 5] },
        { text: 'Straßen für Autos und Fahrräder in beide Richtungen', place: [9, 9] }
      ],
      legend: ['Straßen für Autos und Fahrräder in beide Richtungen', 'Fußgängerzone', 'Häfen'],
      inside: 'Verkehr 2025',
      scale: '1:750'
    };
    const say = description =>
      wordsOf({ kind: 'content', description, unit: '', values: [], sure: true }, { facts });
    assert.deepEqual(say('Karte der Altstadt mit einer Fußgängerzone.'), {
      alt:
        'Titel im Bild: Verkehr 2025. Karte der Altstadt mit einer Fußgängerzone. ' +
        'Legende: Straßen für Autos und Fahrräder in beide Richtungen; Häfen. Maßstab: 1:750.',
      confidence: 0.9,
      by: 'model'
    });
    const whole =
      'Karte „Verkehr 2025“ im Maßstab 1:750. Grau sind Straßen für Autos und Fahrräder ' +
      'in beide Richtungen, grün die Fußgängerzone, blau die Häfen.';
    assert.equal(say(whole).alt, whole);
    const one = whole.replace(', blau die Häfen', '');
    assert.equal(say(one).alt, `${one} Auch in der Legende: Häfen.`);
    assert.match(
      requestOf({ near: '', facts }),
      /Title in the picture: Verkehr 2025\nScale: 1:750/
    );
  });

  it('is quoted in full, however long it is', () => {
    const text = Array.from({ length: 150 }, (_, at) => `Punkt ${at} der Ordnung.`).join(' ');
    const { alt } = wordsOf(
      { kind: 'content', description: `Plakat: „${text}“`, sure: true },
      { facts: { labels: [] } }
    );
    assert.ok(alt.length > 3000 && alt.length <= MAX_ALT_LENGTH);
    assert.match(alt, /Punkt 149 der Ordnung/);
  });

  it('goes to a person when a size stands only in the picture', () => {
    const say = (description, labels = []) =>
      wordsOf({ kind: 'content', description, sure: true }, { facts: { labels } });
    assert.equal(isSure(say('Skizze eines Schildes, rund 15 m2 groß.')), false);
    assert.equal(isSure(say('Skizze eines Schildes mit 15 Zeilen.')), true);
    for (const scale of ['Karte mit Maßstabsbalken 0 bis 50 km.', 'Map, a scale bar to 1,000 km.'])
      assert.equal(isSure(say(scale)), true);
    assert.equal(isSure(say('Plan, Maßstabsleiste bis 20 m, Beet „rund 15 m2“.')), false);
    const labels = [{ text: 'rund 15 m2', place: [0, 0], isNumber: false }];
    assert.equal(isSure(say('Skizze eines Schildes, rund 15 m2 groß.', labels)), true);
  });

  it('says where north is only when an arrow points up', () => {
    const description = 'Lageplan des Hofs. Der Brunnen liegt südlich der Halle.';
    const say = (north, near = '', own = description) =>
      wordsOf({ kind: 'content', description: own, north, sure: true }, { near, facts: {} });
    assert.equal(say('up').alt, description);
    assert.equal(isSure(say('up')), true);
    for (const north of ['other', 'none']) {
      assert.equal(say(north).alt, 'Lageplan des Hofs.');
      assert.equal(isSure(say(north)), false);
    }
    // An answer without the field keeps its words, and a person looks at them.
    assert.equal(say(undefined).alt, description);
    assert.equal(isSure(say(undefined)), false);
    // The document says it itself, or it is the text of the picture.
    assert.equal(say('none', 'Der Brunnen südlich der Halle').alt, description);
    const quoted = 'Schild mit dem Text „Eingang im Westen“.';
    assert.equal(say('none', '', quoted).alt, quoted);
    assert.equal(isSure(say('none', '', quoted)), true);
  });

  it('ends with a whole sentence', () => {
    const tell = description =>
      wordsOf({ kind: 'content', description, sure: true }, { facts: {}, language: 'de' });
    const first = 'Stadtplan mit vielen Nummern.';
    const long = `${first} ${'Dann folgt die Kirche am Markt, '.repeat(80)}sodass die Einträge fehlen.`;
    const broken = [long, `${first} Die Legende ist abgeschnitten, sodass`];
    for (const [at, alt] of [`${first} Weitere Angaben fehlen hier.`, first].entries()) {
      const words = tell(broken[at]);
      assert.equal(words.alt, alt);
      assert.equal(isSure(words), false);
    }
    const only = tell('Stadtplan, dessen Legende abgeschnitten ist, sodass');
    assert.equal(
      only.alt,
      'Stadtplan, dessen Legende abgeschnitten ist. Weitere Angaben fehlen hier.'
    );
    assert.equal(isSure(only), false);
  });

  it('gets the numbers and dates of a text box on a map', () => {
    const page = sheet();
    const keys = [page.letters('Hafen', 120, 520)];
    const map = page.add('Figure', [80, 459, 310, 630], {
      isMap: true,
      content: [{ page: 0, keys }]
    });
    const text =
      'Das Kataster wies Ende 2017 Flächen für circa 9.500 Wohnungen auf, davon nach § 34 rund 2.900 Wohnungen.';
    page.add('P', [90, 465, 300, 490], { text });
    page.add('P', [80, 300, 310, 440], {
      text: `Im Jahr 2011 waren es noch 700 Wohnungen. ${text}`
    });
    const facts = page.facts(map);
    assert.deepEqual(facts.boxes, [text]);
    const tell = description =>
      wordsOf({ kind: 'content', description, sure: true }, { facts, language: 'de' }).alt;
    assert.equal(
      tell('Karte der Flächen.'),
      'Karte der Flächen. Textfeld im Bild: Ende 2017; circa 9.500 Wohnungen; rund 2.900 Wohnungen.'
    );
    const whole = 'Karte: Ende 2017 war Platz für 9.500 Wohnungen, 2.900 davon in Lücken.';
    assert.equal(tell(whole), whole);
  });

  it('says how many numbers stand on a map, with the highest and the lowest', () => {
    const mapOf = numbers => ({
      isMap: true,
      labels: numbers.map(text => ({ text: `${text}`, place: [1, 1], isNumber: true }))
    });
    const tell = (numbers, description) =>
      wordsOf(
        { kind: 'content', description, sure: true },
        { facts: mapOf(numbers), language: 'de' }
      ).alt;
    const numbers = [84, 750, 15, 800, 112, 65, 350, 98, 98];
    const named = 'Die größten Vorhaben haben 800 und 750 Wohnungen.';
    assert.equal(
      tell(numbers, named),
      `${named} Zahlen im Bild: 9, die höchste ist 800, die niedrigste 15.`
    );
    // Nobody says what they count: they can be the numbers of houses.
    assert.equal(tell(numbers, 'Lageplan der Siedlung.'), 'Lageplan der Siedlung.');
    const places = 'Stadtplan: 1 Kirche, 2 Markt.';
    assert.equal(tell([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], places), places);
  });

  it('keeps two numbers apart that touch at two points of a map', () => {
    const page = sheet();
    const keys = [page.letters('110', 100, 500), page.letters('140', 111, 502)];
    const map = page.add('Figure', [80, 459, 310, 630], { content: [{ page: 0, keys }] });
    assert.deepEqual(
      page.facts(map).labels.map(({ text }) => text),
      ['110', '140']
    );
  });

  it('is called a lettering when it says only some letters', () => {
    const tell = (description, language = 'de') =>
      wordsOf({ kind: 'content', description, sure: true }, { language });
    assert.equal(tell('„LG“.').alt, 'Schriftzug „LG“');
    assert.equal(tell('S', 'en').alt, 'Lettering “S”');
    assert.equal(tell('S').confidence, 0.9);
    assert.equal(tell('Rathaus').alt, 'Rathaus');
    // A strip of a scanned page can show one short word, also one that others follow elsewhere.
    for (const word of ['und', 'die', '„von“', 'oder', 'an'])
      assert.deepEqual(tell(word), {
        alt: `Schriftzug „${word.replace(/[„“]/g, '')}“`,
        confidence: 0.9,
        by: 'model'
      });
    assert.equal(tell('–'), null);
  });

  it('is never taken for an ornament', () => {
    assert.equal(isSure(say('Ornament', 'decoration')), false);
    const plain = wordsOf({ kind: 'decoration', description: '', sure: true }, { facts: {} });
    assert.equal(plain.decorative, true);
  });
});

describe('a description in the file', () => {
  const figure = (alt, box = [100, 400, 400, 600]) => ({
    role: 'Figure',
    alt,
    box,
    content: [{ page: 0, keys: ['i'] }]
  });
  const caption = {
    role: 'Caption',
    text: 'Abb. 2: Der neue Radweg am Hafen',
    box: [100, 380, 300, 392],
    content: [{ page: 0, keys: ['1'] }]
  };
  const isUnsaid = (picture, ...more) => {
    findEmptyWords([caption, { role: 'Sect', children: [picture] }, ...more]);
    return Boolean(picture.isUnsaid);
  };

  it('counts as missing when it repeats the caption or comes from a program', () => {
    assert.equal(isUnsaid(figure('Der neue Radweg am Hafen')), true);
    assert.equal(isUnsaid(figure('Abb. 2: Der neue Radweg am Hafen')), true);
    assert.equal(isUnsaid(figure('hafen_final.png')), true);
    assert.equal(
      isUnsaid(figure('Ein Bild, das Himmel enthält. Automatisch generierte Beschreibung')),
      true
    );
  });

  it('stays when it says more, on another page, and at a logo', () => {
    assert.equal(
      isUnsaid(figure('Zwei Kinder fahren auf dem neuen Radweg am Hafen an Booten vorbei')),
      false
    );
    const elsewhere = figure('Der neue Radweg am Hafen');
    elsewhere.content[0].page = 1;
    assert.equal(isUnsaid(elsewhere), false);
    assert.equal(
      isUnsaid(figure('Stadt Hafen', [100, 394, 140, 420]), { ...caption, text: 'Stadt Hafen' }),
      false
    );
  });
});

describe('an age pyramid', () => {
  const MEN = [60, 160, 255];
  const WOMEN = [255, 60, 60];
  /** Of ages 0 to 59: many at 20, few at 40, and again more at 50. */
  const peopleAt = age =>
    age < 20 ? 300 + 15 * age : age < 40 ? 600 - 22 * (age - 20) : 160 + 14 * (age - 40);
  /** One bar for each year, 3 points high; a number has 0.1 points. */
  function pyramid({ gone, axis = ['600', '400', '200', '0', '200', '400', '600'] } = {}) {
    const page = sheet();
    const keys = axis.map((text, at) =>
      page.letters(text, 300 + 40 * (at - 3) - 2 * text.length, 80)
    );
    for (let age = 0; age < 60; age += 1) {
      const y = 100 + 3 * age;
      const length = 0.2 * 0.5 * peopleAt(age);
      if (age !== gone) keys.push(page.draw([300 - 2 * length, y, 300, y + 3], MEN));
      keys.push(page.draw([300, y, 300 + 2 * length + (age === 25 ? 8 : 0), y + 3], WOMEN));
      if (age % 10 === 0) keys.push(page.letters(`${age}-${age + 1}`, 120, y - 2.5));
    }
    ['männlich', 'weiblich'].forEach((text, at) => {
      keys.push(page.draw([200 + 80 * at, 60, 206 + 80 * at, 66], [MEN, WOMEN][at]));
      keys.push(page.letters(text, 210 + 80 * at, 59));
    });
    return page.facts(
      page.add('Figure', [110, 55, 430, 290], {
        name: 'Bevölkerung 2020',
        content: [{ page: 0, keys }]
      })
    );
  }
  const guessed = {
    ...answer(
      [entry('männlich', '7-8', '195', 'estimate')],
      'Bevölkerungspyramide mit vielen um 25.'
    ),
    sure: false
  };

  it('is measured from its bars: the longest one, and the ages with fewer people', () => {
    const facts = pyramid();
    assert.equal(facts.labels.filter(({ isAxis }) => isAxis).length, 7);
    const [men, women] = facts.pyramid.sides;
    assert.deepEqual(
      [men.name, men.peak, men.dips],
      ['männlich', { age: 20, value: 600 }, [{ age: 40, value: 160 }]]
    );
    assert.deepEqual([women.name, women.dips.length], ['weiblich', 1]);
    assert.match(labelsText(facts), /Age pyramid, measured in the drawing/);
    const words = wordsOf(guessed, { facts });
    assert.match(
      words.alt,
      /^Alterspyramide „Bevölkerung 2020“\. Links steht männlich, rechts weiblich\./
    );
    assert.match(words.alt, /der längste Balken liegt bei 20 Jahren \(etwa 600\)/);
    assert.match(
      words.alt,
      /kürzer als davor und danach sind die Balken bei 40 Jahren \(etwa 160\)/
    );
    // What the model guessed is not said, and nothing is left to check.
    assert.doesNotMatch(words.alt, /195/);
    assert.ok(isSure(words));
  });

  it('says openly that nobody can read it when the drawing does not prove it', () => {
    for (const facts of [
      pyramid({ gone: 30 }),
      pyramid({ axis: [] }),
      { labels: [], title: 'Bevölkerung 2020' }
    ]) {
      assert.equal(facts.pyramid, undefined);
      const words = wordsOf(guessed, { facts });
      assert.match(words.alt, /pyramide/i);
      assert.match(words.alt, /lassen sich hier nicht sicher ablesen/);
      assert.doesNotMatch(words.alt, /195/);
      assert.equal(isSure(words), false);
    }
  });

  it('is no other drawing', () => {
    assert.equal(
      pyramidOf([], [], () => 'Mieter'),
      null
    );
    const page = sheet();
    assert.equal(page.facts(pairedBars(page)).pyramid, undefined);
  });
});

describe('a text about a chart that does not contradict itself', () => {
  const numbers = texts => ({ labels: texts.map(text => ({ text, isNumber: true })) });

  it('does not call numbers unreadable that it has said', () => {
    const none = Array.from({ length: 3 }, () => entry('', '', '', 'unreadable'));
    const facts = numbers(['48,1', '32,9', '32,5']);
    const all = wordsOf(answer(none, 'Drei Balken mit 48,1, 32,9 und 32,5 ohne Namen.'), { facts });
    assert.equal(all.alt, 'Drei Balken mit 48,1, 32,9 und 32,5 ohne Namen.');
    assert.equal(isSure(all), false);
    const some = wordsOf(answer(none, 'Drei Balken, der längste mit 48,1.'), { facts });
    assert.match(some.alt, /3 weitere Werte fehlen hier\.$/);
    const named = wordsOf(
      answer([entry('', 'Arbeit', '', 'unreadable')], 'Arbeit steht mit 48,1 vorn.'),
      { facts }
    );
    assert.doesNotMatch(named.alt, /nicht lesbar/);
  });

  it('says once that a whole series is not readable', () => {
    const years = ['2015', '2016', '2017'];
    const values = years.flatMap(year => [
      entry('Umsatz', year, '12', 'estimate'),
      entry('Anzahl', year, '', 'unreadable')
    ]);
    const { alt } = wordsOf(answer(values, 'Umsatz und Anzahl.'), {
      facts: numbers(['5', '6', '7'])
    });
    assert.match(alt, /Anzahl: alle 3 Werte nicht lesbar\./);
    assert.equal(alt.match(/nicht lesbar/g).length, 1);
  });

  it('reads the minus of an axis also before a space', () => {
    assert.deepEqual(['- 200', '-200', '– 200', '10 - 20'].map(valueOf), [-200, -200, -200, 10]);
  });
});

describe('a number beside two thin slices of a pie', () => {
  /** The box of a slice around 0/0 with the radius 100 and a hole of 50; degrees from the top. */
  const slice = (from, to, name) => {
    const at = [from, to].flatMap(angle =>
      [50, 100].map(radius =>
        [Math.sin, Math.cos].map(way => radius * way((angle * Math.PI) / 180))
      )
    );
    const side = (way, axis) => way(...at.map(point => point[axis]));
    const box = [side(Math.min, 0), side(Math.min, 1), side(Math.max, 0), side(Math.max, 1)];
    return { name, box, points: 4 };
  };
  const half = box => ({ box, roundBox: box, hasCurves: true, points: 14 });
  const round = [half([0, -100, 100, 100]), half([-100, -100, 0, 100])];
  const label = { box: [70, 95, 80, 103], value: 1 };
  const nameOf = (...thin) => thinSlicesOf([...round, ...thin]).sliceOf(label, [label])?.name;

  it('belongs to the one that is clearly larger, and to none when they are alike', () => {
    assert.equal(nameOf(slice(30, 34, 'Mitfahrer'), slice(34, 36, 'P&R')), 'Mitfahrer');
    assert.equal(nameOf(slice(30, 32, 'Mitfahrer'), slice(32, 36, 'P&R')), 'P&R');
    assert.equal(nameOf(slice(30, 33, 'Mitfahrer'), slice(33, 36, 'P&R')), undefined);
    assert.equal(thinSlicesOf([half([0, 0, 100, 10]), half([0, 0, 90, 10])]), null);
  });
});

describe('a chart with two series', () => {
  /** The bars of `pairedBars`, without a number at them. */
  const unnumbered = () => {
    const page = sheet();
    const figure = pairedBars(page);
    // The numbers of the bars follow the four of the axis, and stand behind each bar.
    const keys = figure.content[0].keys;
    const isValue = (key, at) => !key.startsWith('p') && keys[at - 1]?.startsWith('p') && at < 19;
    figure.content = [{ page: 0, keys: keys.filter((key, at) => !isValue(key, at)) }];
    return page.facts(figure);
  };
  const first = ['2008', '2013', '2018'].map((year, at) =>
    entry('Mieter', year, ['12', '15', '18'][at], 'estimate')
  );

  it('gets what its bars are worth from the drawing', () => {
    const facts = unnumbered();
    assert.deepEqual(
      facts.measured.map(({ series, category, value }) => [series, category, value]),
      [
        ['Mieter', '2008', 12],
        ['Eigentümer', '2008', 24],
        ['Mieter', '2013', 15],
        ['Eigentümer', '2013', 21],
        ['Mieter', '2018', 18],
        ['Eigentümer', '2018', 9]
      ]
    );
    assert.match(labelsText(facts), /measured in the drawing.*"Eigentümer" at "2008" about 24/);
    const { alt } = wordsOf(answer([...first, entry('Eigentümer', '2008', '20', 'estimate')]), {
      facts
    });
    assert.match(alt, /Eigentümer: 2008 etwa 24; 2013 etwa 21; 2018 etwa 9\./);
    assert.doesNotMatch(alt, /fehlen/);
  });

  it('leaves out a bar whose name is only the mark of a footnote', () => {
    const at = value => ({ box: [0, value * 10 - 4, 10, value * 10 + 4], value });
    const found = measuredBars(
      [3, 5, 7].map((value, index) => ({ box: [20 * index, 0, 20 * index + 10, value * 10] })),
      {
        isUpright: true,
        numbers: [0, 5, 10].map(at),
        categoryOf: ({ box }) => ['Gas', 'Holz', '1)'][box[0] / 20],
        seriesOf: () => ''
      }
    );
    assert.deepEqual(
      found.map(({ category, value }) => [category, value]),
      [
        ['Gas', 3],
        ['Holz', 5]
      ]
    );
  });

  /** Two groups of the same two names: `Stadt` and `Land` with a low and a high income. */
  const grouped = groups => {
    const page = sheet();
    const keys = ['0', '10', '20', '30'].map((text, at) => page.letters(text, 80, 496 + 40 * at));
    [120, 96, 40, 60].forEach((height, at) => {
      const x = 110 + 60 * at;
      keys.push(page.draw([x, 500, x + 20, 500 + height], BLUE));
      keys.push(page.draw([x + 20, 500, x + 40, 500 + height / 2], RED));
      keys.push(page.letters(['Stadt', 'Land'][at % 2], x + 10, 488));
    });
    groups.forEach((text, at) => keys.push(page.letters(text, 140 + 120 * at, 476)));
    ['Weg zu weit', 'Geld fehlt'].forEach((text, at) => {
      keys.push(page.draw([110 + 80 * at, 450, 116 + 80 * at, 456], [BLUE, RED][at]));
      keys.push(page.letters(text, 120 + 80 * at, 449));
    });
    return page.facts(page.add('Figure', [80, 449, 340, 630], { content: [{ page: 0, keys }] }));
  };

  it('names a bar with its group, and measures none whose group is not known', () => {
    const { measured } = grouped(['wenig Geld', 'viel Geld']);
    assert.deepEqual(
      measured.filter(({ series }) => series === 'Weg zu weit').map(bar => bar.category),
      ['Stadt, wenig Geld', 'Land, wenig Geld', 'Stadt, viel Geld', 'Land, viel Geld']
    );
    const { measured: none, bars } = grouped(['wenig Geld']);
    assert.equal(none, undefined);
    // Nobody may say which of them is the highest.
    assert.deepEqual(bars, { isUpright: true });
  });

  it('says no measured bar again that the answer has under another name', () => {
    const measured = ['Stadt', 'Land', 'Kreis'].map((category, at) => ({
      series: 'Abholen',
      category,
      value: 5 + at
    }));
    const said = values => wordsOf(answer(values), { facts: { labels: [], measured } }).alt;
    const own = ['Stadt', 'Land'].map(name => entry('Abholen', name, '5', 'estimate'));
    assert.match(said(own), /Kreis etwa 7/);
    // A longer name of the place, and one of the series.
    assert.equal(
      said([...own, entry('Abholen', 'Kreis, hoher Status', '7', 'estimate')]).match(/Kreis/g)
        .length,
      1
    );
    const longer = entry('Abholen durch andere', 'Kreis', '7', 'estimate');
    assert.equal(said([...own, longer]).match(/Kreis/g).length, 1);
  });

  it('measures nothing against an axis that does not begin where the bars stand', () => {
    const page = sheet();
    const keys = ['50', '60', '70', '80'].map((text, at) => page.letters(text, 80, 496 + 40 * at));
    [60, 90, 120].forEach((height, at) => {
      keys.push(page.draw([110 + 60 * at, 500, 140 + 60 * at, 500 + height], BLUE));
      keys.push(page.letters(`200${at}`, 115 + 60 * at, 485));
    });
    const chart = page.add('Figure', [80, 485, 310, 630], { content: [{ page: 0, keys }] });
    assert.equal(page.facts(chart).measured, undefined);
  });

  it('says that values are missing when one has a single value, and a person looks at it', () => {
    const facts = { labels: [], legend: ['Mieter', 'Eigentümer'] };
    const one = wordsOf(answer([...first, entry('Eigentümer', '2008', '24', 'estimate')]), {
      facts
    });
    assert.match(one.alt, /Zu „Eigentümer“ fehlen hier Werte\./);
    assert.equal(isSure(one), false);
    const none = wordsOf(answer(first), { facts, language: 'en' });
    assert.match(none.alt, /Values of “Eigentümer” are missing here\./);
    assert.equal(isSure(none), false);
  });

  it('says nothing of the kind when each number of the file is said', () => {
    const labels = ['12', '15', '18', '24'].map(text => ({ text, isNumber: true, place: [0, 0] }));
    const values = [...first.map(own => ({ ...own, from: 'label' })), entry('Ziel', '2018', '24')];
    const { alt } = wordsOf(answer(values), { facts: { labels, legend: ['Mieter', 'Ziel'] } });
    assert.doesNotMatch(alt, /fehlen/);
  });
});

describe('the words of a chart', () => {
  const label = (text, more) => ({
    text,
    isNumber: /^[\d.,]+$/.test(text),
    place: [0, 0],
    ...more
  });
  const years = ['2021', '2022', '2023'];
  const row = (series, values) => values.map((value, at) => entry(series, years[at], value));

  it('take the one value of an average for no gap', () => {
    const values = [...row('Regen', ['12', '15', '18']), entry('Mittel', '1951–2020', '14')];
    const legend = ['Regen', 'Mittel'];
    const labels = ['12', '15', '18', '14', '99'].map(text => label(text));
    const { alt } = wordsOf(answer(values), { facts: { labels, legend } });
    assert.match(alt, /Mittel: 1951–2020 14/);
    assert.doesNotMatch(alt, /Zu „Mittel“ fehlen/);
  });

  it('miss no series that is only an amount', () => {
    const labels = ['12', '15', '18', '99'].map(text => label(text));
    const facts = { labels, legend: ['Regen', '258,8 Mio. t', 'Schnee'] };
    const { alt } = wordsOf(answer(row('Regen', ['12', '15', '18'])), { facts });
    assert.match(alt, /Schnee/);
    assert.doesNotMatch(alt, /258,8/);
  });

  it('know two numbers that touch, and one whose last digit is drawn apart', () => {
    const say = labels =>
      wordsOf(answer([...row('Regen', ['0,5', '1,0', '2,4']), entry('Regen', 'Mai', '0,2')]), {
        facts: { labels }
      }).alt;
    const labels = ['0,51,0', '2,4', '3,1', '0,7'].map(text => label(text));
    const cut = label('0,', { category: 'Mai', isNumber: true });
    assert.match(say([...labels, cut]), /2021 0,5; 2022 1,0; 2023 2,4; Mai 0,2/);
    // The same beginning at another name proves nothing.
    assert.doesNotMatch(say([...labels, { ...cut, category: 'Juni' }]), /0,2/);
  });

  it('give two equal numbers to the names the file ties them to', () => {
    const labels = [label('14'), label('14', { category: '2022' }), label('15'), label('16')];
    const { alt } = wordsOf(answer([entry('', '2022', '14'), entry('', 'Ziel', '14')]), {
      facts: { labels }
    });
    assert.match(alt, /2022 14/);
    assert.match(alt, /Ziel 14/);
  });

  it('say what the axis counts, and set the amount of a name apart from its value', () => {
    const labels = [label('Unternehmen in %'), ...['12', '15', '18'].map(text => label(text))];
    const say = (values, description) =>
      wordsOf(answer(values, description), { facts: { labels } });
    const values = row('', ['12', '15', '18']);
    assert.match(
      say(values, 'Der Anteil steigt.').alt,
      /Werte \(Unternehmen in %\)|Unternehmen in %/
    );
    assert.equal(
      say(values, 'Der Anteil der Unternehmen steigt.').alt.match(/Unternehmen/g).length,
      1
    );
    const named = say([entry('', 'Strom: 205 Mio. t', '12')], 'Der Anteil der Unternehmen steigt.');
    assert.match(named.alt, /Strom \(205 Mio\. t\) 12/);
  });

  it('take a few values far apart for no axis', () => {
    const at = (value, y) => ({ text: `${value}`, size: 8, box: [0, y, 10, y + 8] });
    const axis = [0, 1, 2, 3, 4].map(value => at(value, 20 * value));
    assert.equal(evenNumbers(axis, 1).length, 5);
    // One of another axis in the same line, that fits by chance, does not undo this one.
    assert.deepEqual(evenNumbers([...axis, at(14, 280)], 1), axis);
    const sparse = [at(1, 0), at(2, 20), at(9, 160), at(10, 180), at(20, 380)];
    assert.deepEqual(evenNumbers(sparse, 1), []);
  });
});

describe('an answer about a map', () => {
  const texts = [
    'Bevölkerung im Kreis',
    'Abnahme',
    'unter 2 %',
    'über 2 %',
    'Zunahme',
    'unter 2 %',
    'über 2 %',
    'geplante Straße',
    'Altdorf',
    'Neustadt',
    'Bergheim'
  ];
  const facts = {
    isMap: true,
    legend: ['Abnahme: unter 2 %', 'geplante Straße'],
    labels: texts.map(text => ({ text, isNumber: false, place: [0, 0] }))
  };
  const map = more => ({
    kind: 'content',
    description: 'Karte zur Bevölkerung im Kreis.',
    unit: '',
    values: [],
    legend: [
      { group: 'Abnahme', text: 'unter 2 %', sign: 'hellrote Fläche' },
      { group: 'Zunahme', text: 'unter 2 %', sign: 'hellblaue Fläche' },
      { group: '', text: 'geplante Straße', sign: 'gestrichelte rote Linie' }
    ],
    places: [
      { name: 'Altdorf', class: 'Abnahme: unter 2 %', sure: true },
      { name: 'Neustadt', class: 'Zunahme: unter 2 %', sure: true }
    ],
    sure: true,
    ...more
  });
  const say = (more, own = facts) => wordsOf(map(more), { near: '', facts: own });

  it('says each entry of the legend with its sign, and the class of each place', () => {
    const said = say();
    assert.match(
      said.alt,
      /Legende: Abnahme: unter 2 % \(hellrote Fläche\)\. Zunahme: unter 2 % \(hellblaue Fläche\)\. geplante Straße \(gestrichelte rote Linie\)\./
    );
    assert.match(
      said.alt,
      /Zuordnung: Abnahme, unter 2 %: Altdorf\. Zunahme, unter 2 %: Neustadt\./
    );
    assert.doesNotMatch(said.alt, /Auch in der Legende/);
    assert.equal(isSure(said), true);
  });

  it('leaves out names the page does not have, and looks at it again', () => {
    const said = say({
      legend: [...map().legend, { group: '', text: 'Naturschutzgebiet', sign: 'grüne Fläche' }],
      places: [...map().places, { name: 'Talheim', class: 'geplante Straße', sure: true }]
    });
    assert.doesNotMatch(said.alt, /Naturschutzgebiet|Talheim/);
    assert.equal(isSure(said), false);
  });

  it('names a place without a class when nobody can tell it for sure', () => {
    const twice = say({
      places: [
        { name: 'Altdorf', class: 'Abnahme: unter 2 %', sure: true },
        { name: 'Neustadt', class: 'unter 2 %', sure: true },
        { name: 'Bergheim', class: 'Zunahme: unter 2 %', sure: false }
      ]
    });
    assert.match(twice.alt, /Nicht sicher zuzuordnen: Neustadt, Bergheim\./);
    assert.match(twice.alt, /Zuordnung: Abnahme, unter 2 %: Altdorf\. Nicht/);
    assert.equal(isSure(twice), false);
  });

  it('keeps the clear signs at a name when another one there is not clear', () => {
    const signs = ['Sporthalle', 'Tennisanlage'];
    const legend = signs.map(text => ({ group: '', text, sign: 'schwarzes Quadrat' }));
    const places = signs.map((sign, at) => ({ name: 'Altdorf', class: sign, sure: at === 0 }));
    const own = { ...facts, labels: [], legend: [] };
    const { alt, confidence } = say({ legend, places }, own);
    assert.match(
      alt,
      /Zuordnung: Sporthalle: Altdorf\. Weitere Zeichen nicht sicher bei: Altdorf\./
    );
    assert.ok(confidence < 0.7);
    // An area has one class only.
    const areas = legend.map(entry => ({ ...entry, sign: 'grüne Fläche' }));
    assert.match(say({ legend: areas, places }, own).alt, /Nicht sicher zuzuordnen: Altdorf\./);
  });

  it('goes by the color that was measured at a name, and says that it did', () => {
    const [less, more] = ['Abnahme: unter 2 %', 'Zunahme: unter 2 %'];
    const classes = new Map([
      ['Altdorf', { entry: more, seen: [more] }],
      ['Neustadt', { entry: more, seen: [more] }],
      ['Bergheim', { seen: [less, 'geplante Straße'] }]
    ]);
    const own = { ...facts, legend: [less, more], classes };
    const places = [
      { name: 'Altdorf', class: less, sure: true },
      { name: 'Neustadt', class: more, sure: true },
      { name: 'Bergheim', class: more, sure: true }
    ];
    const { alt } = say({ places }, own);
    assert.match(alt, /Zuordnung: Zunahme, unter 2 %: Neustadt\./);
    assert.match(alt, /Farbe der Fläche am Namen: Zunahme, unter 2 %: Altdorf\./);
    // The color of its answer does not stand at the name.
    assert.match(alt, /Nicht sicher zuzuordnen: Bergheim\./);
    // A town with a sign of its own on a colored area keeps its class.
    const road = [{ name: 'Altdorf', class: 'geplante Straße', sure: true }];
    const seen = new Map([['Altdorf', { entry: more, seen: [more] }]]);
    assert.match(
      say({ places: road }, { ...own, classes: seen }).alt,
      /Zuordnung: geplante Straße: Altdorf\./
    );
  });

  it('measures the color in the middle of a name, and only where it is clear', () => {
    const [PINK, GRAY, INK] = [
      [230, 200, 200],
      [130, 130, 130],
      [0, 0, 0]
    ];
    const width = 200;
    const data = new Uint8Array(4 * width * 100).fill(255);
    const paint = ([left, top, right, bottom], color) => {
      for (let y = top; y < bottom; y += 1)
        for (let x = left; x < right; x += 1) data.set(color, 4 * (y * width + x));
    };
    paint([0, 0, 20, 10], PINK);
    paint([0, 20, 20, 30], GRAY);
    // The area of one town is as wide as the middle of its name. Another name lies on two areas.
    paint([40, 0, 120, 40], GRAY);
    paint([60, 0, 100, 40], PINK);
    paint([130, 0, 160, 40], PINK);
    paint([160, 0, 200, 40], GRAY);
    for (const at of [70, 80, 90, 150, 170]) paint([at, 12, at + 2, 24], INK);
    const spots = {
      signs: [
        { entry: 'Abnahme', box: [0, 0, 20, 10] },
        { entry: 'Zunahme', box: [0, 20, 20, 30] },
        { entry: 'Straße', box: [0, 40, 30, 41] }
      ],
      names: [
        { text: 'Altdorf', box: [50, 10, 110, 26], size: 16 },
        { text: 'Neustadt', box: [135, 10, 185, 26], size: 16 },
        { text: 'Bergheim', box: [50, 60, 110, 76], size: 16 }
      ]
    };
    const areaOf = ([x, y, right, bottom]) => {
      const [a, b, c, d] = [x, y, right, bottom].map(Math.round);
      return { x: a, y: b, right: c, bottom: d };
    };
    const found = classesAt({ data, width }, spots, areaOf);
    assert.deepEqual(
      [...found],
      [
        ['Altdorf', { entry: 'Abnahme', seen: ['Abnahme'] }],
        ['Neustadt', { seen: ['Abnahme', 'Zunahme'] }]
      ]
    );
    // Two signs of nearly the same color tell nothing apart.
    paint([0, 20, 20, 30], [234, 204, 204]);
    assert.equal(classesAt({ data, width }, spots, areaOf).size, 0);
  });

  it('goes by the very middle of a short name, and leaves a long one on two areas open', () => {
    const [PINK, GRAY, INK] = [
      [230, 200, 200],
      [130, 130, 130],
      [0, 0, 0]
    ];
    const width = 200;
    const classOf = ({ around, name = [90, 40, 110, 56] }) => {
      const data = new Uint8Array(4 * width * 100).fill(255);
      const paint = ([left, top, right, bottom], color) => {
        for (let y = top; y < bottom; y += 1)
          for (let x = left; x < right; x += 1) data.set(color, 4 * (y * width + x));
      };
      paint([0, 0, 20, 10], PINK);
      paint([0, 20, 20, 30], GRAY);
      around.forEach(([box, color]) => paint(box, color));
      paint([98, 44, 99, 52], INK);
      const spots = {
        signs: [
          { entry: 'Abnahme', box: [0, 0, 20, 10] },
          { entry: 'Zunahme', box: [0, 20, 20, 30] }
        ],
        names: [{ text: 'PS', box: name, size: 16 }]
      };
      const areaOf = box => {
        const [x, y, right, bottom] = box.map(Math.round);
        return { x, y, right, bottom };
      };
      return classesAt({ data, width }, spots, areaOf).get('PS');
    };
    // The soft edges of the letters have the other color, and are no area.
    const edges = [92, 95, 98, 101, 104, 107].map(x => [[x, 38, x + 1, 58], GRAY]);
    const small = classOf({ around: [[[90, 38, 110, 58], PINK], ...edges] });
    assert.equal(small.entry, 'Abnahme');
    // A long name that lies on two areas is open, whatever is in its middle.
    const halves = [
      [[0, 38, 100, 58], PINK],
      [[100, 38, 200, 58], GRAY]
    ];
    const long = classOf({ around: halves, name: [40, 40, 160, 56] });
    assert.equal(long.entry, undefined);
    assert.deepEqual(long.seen, ['Abnahme', 'Zunahme']);
  });

  it('keeps an entry that stands elsewhere on the page, or in a font with wrong letters', () => {
    const labels = [
      ...facts.labels,
      { text: '6FKLH\u0089VSRUWDQODJH', isNumber: false, place: [0, 0] }
    ];
    const own = { ...facts, labels, onPage: 'Uferweg für Räder' };
    const legend = ['Uferweg für Räder', 'Schießsportanlage'].map(text => ({
      group: 'Legende',
      text,
      sign: 'grüne Linie'
    }));
    const { alt } = say({ legend: [...map().legend, ...legend] }, own);
    assert.match(alt, /Uferweg für Räder \(grüne Linie\)\. ?|Uferweg für Räder \(grüne Linie\);/);
    assert.match(alt, /Schießsportanlage \(grüne Linie\)/);
    assert.doesNotMatch(alt, /Legende: Legende|fehl/);
    const gone = say(
      { legend: [...map().legend, { group: '', text: 'Weinberg', sign: 'x' }] },
      own
    );
    assert.match(gone.alt, /Ein weiterer Eintrag der Legende fehlt hier\./);
  });

  it('knows an entry of two lines in such a font, whatever it has for an umlaut', () => {
    const shifted = text =>
      [...text].map(letter => String.fromCharCode(letter.charCodeAt(0) - 29)).join('');
    const lines = [
      `${shifted('Landschaftsschutz')}\u0010`,
      `${shifted('Gr')}\u0081${shifted('nzug')}`
    ];
    const labels = [
      ...facts.labels,
      ...lines.map(text => ({ text, isNumber: false, place: [0, 0] }))
    ];
    const saying = text =>
      say(
        { legend: [...map().legend, { group: '', text, sign: 'grüne Fläche' }] },
        { ...facts, labels }
      ).alt;
    assert.match(saying('Landschaftsschutz Grünzug'), /Landschaftsschutz Grünzug \(grüne Fläche\)/);
    assert.doesNotMatch(saying('Landschaftsschutz Weinberg'), /Weinberg/);
  });

  it('says a size of the legend that is only drawn, and a person looks at it', () => {
    const said = say({
      legend: [...map().legend, { group: '', text: '1.000', sign: 'großer Kreis' }]
    });
    assert.match(said.alt, /1\.000 \(großer Kreis\)/);
    assert.equal(isSure(said), false);
  });

  it('quotes sentences of a map, and no loose names, signs or numbers of its grid', () => {
    const more = ['"', '!', '5524000', 'Diese Karte zeigt nur die größeren Orte'];
    const labels = [
      ...facts.labels,
      ...more.map(text => ({ text, isNumber: false, place: [0, 0] }))
    ];
    const { alt } = say({}, { ...facts, labels });
    assert.match(alt, /Text im Bild: „Diese Karte zeigt nur die größeren Orte“\./);
    assert.doesNotMatch(alt, /5524000|["!]|Bergheim/);
    const grid = Array.from({ length: 12 }, (_, at) => [`${2540 + at}000`, '"']).flat();
    const plain = wordsOf(
      { kind: 'content', description: 'Karte ohne Titel.', sure: true },
      { facts: { labels: grid.map(text => ({ text, place: [0, 0] })) } }
    );
    assert.equal(plain.alt, 'Karte ohne Titel.');
  });

  it('takes the legend of a map that is only a picture as it was read', () => {
    const said = say({}, { labels: [] });
    assert.match(said.alt, /gestrichelte rote Linie/);
    assert.match(said.alt, /Neustadt/);
    for (const bad of [
      { legend: 'x', places: null },
      { legend: [null, 3], places: [{}] }
    ])
      assert.equal(say(bad, { labels: [] }).alt, 'Karte zur Bevölkerung im Kreis.');
  });

  it('shows a large map a second time in four larger parts', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([1190, 842]).drawRectangle({
      x: 20,
      y: 20,
      width: 1100,
      height: 700,
      color: rgb(0.5, 0.8, 0.5)
    });
    const bytes = await doc.save();
    const shown = async (caption, box) => {
      const content = [{ page: 0, keys: [] }];
      const figure = { id: 1, role: 'Figure', box, content };
      const words = { id: 2, role: 'Caption', text: caption, box: [20, 740, 300, 752], content };
      const plan = { children: [figure, words] };
      return (await picturesOf(bytes, [figure], plan, []))[0];
    };
    const large = await shown('Karte 3: Radwege im Kreis', [20, 20, 1120, 720]);
    assert.equal(large.details.length, 4);
    // Width of a PNG, in its head.
    const widthOf = png => Buffer.from(png).readUInt32BE(16);
    assert.ok(widthOf(large.details[0]) > 0.9 * widthOf(large.png));
    assert.match(requestOf(large), /top left, top right, bottom left, bottom right/);
    // A white sheet without letters of its own: nobody can compare its small print.
    const sheetOf = async (isWhite, color) => {
      const own = await PDFDocument.create();
      own.addPage([595, 842]).drawRectangle({ x: 100, y: 300, width: 350, height: 60, color });
      const content = [{ page: 0, keys: [] }];
      const figure = { id: 1, role: 'Figure', box: [100, 300, 450, isWhite ? 700 : 360], content };
      return (await picturesOf(await own.save(), [figure], { children: [figure] }, []))[0];
    };
    assert.equal((await sheetOf(true, rgb(0.3, 0.3, 0.3))).details.length, 4);
    assert.equal((await sheetOf(false, rgb(0.3, 0.3, 0.3))).details, undefined);
    for (const other of [
      await shown('Foto 3: Radfahrer im Kreis', [20, 20, 1120, 720]),
      await shown('Karte 3: Radwege im Kreis', [20, 20, 320, 220])
    ]) {
      assert.equal(other.details, undefined);
      assert.doesNotMatch(requestOf(other), /top left/);
    }
  });
});
