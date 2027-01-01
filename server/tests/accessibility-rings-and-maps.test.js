// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The shares of a ring and the numbers on a map are said with the name they belong to. What nobody
 * can tell for sure is not said as sure, and a page whose numbers fall silent goes to a person.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { factsOf } from '../services/documents/accessibility/engine/chartFacts.js';
import { gatherCharts } from '../services/documents/accessibility/engine/gatherCharts.js';
import { placesIn, textsOfMap } from '../services/documents/accessibility/engine/mapTexts.js';
import { silentLabels } from '../services/documents/accessibility/engine/silentLabels.js';
import { MAX_ALT_LENGTH } from '../../shared/pdfAccessibility/repair.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { valuesOn } from '../services/documents/accessibility/service/mapValues.js';
import { wordsOf } from '../services/documents/accessibility/service/describePictures.js';
import { picturesOf } from '../services/documents/accessibility/service/pagePictures.js';

const COLORS = [rgb(0.1, 0.3, 0.7), rgb(0.9, 0.5, 0.1), rgb(0.2, 0.6, 0.3), rgb(0.7, 0.1, 0.2)];
const PROSE = [
  'The office is open on every working day from eight in the morning',
  'and nobody has to wait for longer than a few minutes at the counter.'
];

/** A page with two lines of prose and what `draw` adds to it. */
async function pageOf(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, size = 9) => page.drawText(text, { x, y, size, font });
  PROSE.forEach((line, at) => write(line, 60, 780 - 14 * at, 11));
  draw({ page, write });
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const figuresOf = ({ plan }) => {
  const found = [];
  const visit = node => {
    if (node.role === 'Figure') found.push(node);
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
  return found;
};
const reasonsOf = ({ report }) => report.needsPerson.flatMap(({ reasons }) => reasons);
const isSure = ({ confidence }) => confidence >= 0.7;
/** Repairs the page with one description for each of its pictures. */
const repairWith = (bytes, alt) =>
  repairPdf(bytes, {
    describeFigures: async figures =>
      new Map(figures.map(({ id }) => [id, { alt, confidence: 0.9, by: 'model' }]))
  });

describe('a ring of shares', () => {
  const [X, Y, OUTER, INNER] = [300, 560, 90, 45];
  const at = (share, radius) => {
    const angle = (2 * Math.PI * share) / 100;
    return [Math.sin(angle) * radius, -Math.cos(angle) * radius];
  };
  /** Draws the slices clockwise from the top, each label at the middle of its slice. */
  const ringOf = (shares, { radius = 68 } = {}) => {
    return ({ page, write }) => {
      let from = 0;
      shares.forEach(({ percent }, own) => {
        const to = from + percent;
        const isLarge = percent > 50 ? 1 : 0;
        const point = (share, far) => at(share, far).join(' ');
        const outline =
          `M ${point(from, OUTER)} A ${OUTER} ${OUTER} 0 ${isLarge} 1 ${point(to, OUTER)} ` +
          `L ${point(to, INNER)} A ${INNER} ${INNER} 0 ${isLarge} 0 ${point(from, INNER)} Z`;
        page.drawSvgPath(outline, { x: X, y: Y, color: COLORS[own % COLORS.length] });
        from = to;
      });
      from = 0;
      for (const { percent, lines = [`${percent} %`] } of shares) {
        const [x, y] = at(from + percent / 2, radius);
        lines.forEach((line, row) => write(line, X + x - 2.2 * line.length, Y - y - 3 - 10 * row));
        from += percent;
      }
    };
  };
  const factsIn = async bytes => {
    const repaired = await repairPdf(bytes);
    const figures = figuresOf(repaired);
    assert.equal(figures.length, 1, 'the ring and its labels are one picture');
    const facts = factsOf(figures, repaired.plan, repaired.pages).get(figures[0].id);
    const named = facts.labels.flatMap(({ text, category, series }) =>
      category || series ? [[text, category || series]] : []
    );
    return { facts, named: Object.fromEntries(named) };
  };

  it('is one picture with its labels, and each share has the name that stands at it', async () => {
    const shares = [
      { percent: 48, lines: ['Auto', '48 %'] },
      { percent: 31, lines: ['Fahrrad', '31 %'] },
      { percent: 21, lines: ['Bus und Bahn', '21 %'] }
    ];
    const { named, facts } = await factsIn(await pageOf(ringOf(shares, { radius: 125 })));
    assert.deepEqual(named, { '48 %': 'Auto', '31 %': 'Fahrrad', '21 %': 'Bus und Bahn' });
    assert.equal(facts.openShares, undefined);
  });

  it('takes the names of the legend by the color of the slice with this size', async () => {
    const names = ['Auto', 'Fahrrad', 'Bus'];
    const ring = ringOf([{ percent: 48 }, { percent: 31 }, { percent: 21 }]);
    const bytes = await pageOf(tools => {
      ring(tools);
      names.forEach((name, own) => {
        const y = 590 - 20 * own;
        tools.page.drawRectangle({ x: 420, y, width: 8, height: 8, color: COLORS[own] });
        tools.write(name, 434, y);
      });
    });
    const { named, facts } = await factsIn(bytes);
    assert.deepEqual(named, { '48 %': 'Auto', '31 %': 'Fahrrad', '21 %': 'Bus' });
    // An answer with two names exchanged is not said as sure.
    const entry = (category, value) => ({ series: '', category, value, from: 'label' });
    const say = values =>
      wordsOf(
        { kind: 'chart', description: 'Anteile der Wege.', unit: '%', values, sure: true },
        { facts, near: '' }
      );
    assert.equal(
      isSure(say([entry('Auto', '48'), entry('Fahrrad', '31'), entry('Bus', '21')])),
      true
    );
    const wrong = say([entry('Auto', '48'), entry('Bus', '31'), entry('Fahrrad', '21')]);
    assert.ok(!isSure(wrong) || !/Bus:? 31/.test(wrong.alt), wrong.alt);
  });

  it('says of a share without a provable name that nobody is sure of it', async () => {
    const { facts, named } = await factsIn(
      await pageOf(ringOf([{ percent: 50 }, { percent: 25 }, { percent: 25 }]))
    );
    assert.deepEqual(named, {});
    assert.deepEqual([...facts.openShares].sort(), ['25 %', '25 %', '50 %']);
    const entry = (category, value) => ({ series: '', category, value, from: 'label' });
    const said = wordsOf(
      {
        kind: 'chart',
        description: 'Anteile der Wege.',
        unit: '%',
        values: [entry('Auto', '50'), entry('Bus', '25'), entry('Rad', '25')],
        sure: true
      },
      { facts, near: '', language: 'de' }
    );
    assert.match(
      said.alt,
      /Nicht sicher ist, wozu diese Anteile gehören: (?:(?:25|50) %(?:, )?){3}\./
    );
    assert.equal(isSure(said), false);
  });
});

/** Nine areas with a name and a number each, and a caption that calls it a map. */
const PLACES = [
  ['Altdorf', '12,3'],
  ['Bergheim', '45,6'],
  ['Neustadt', '7,8'],
  ['Talheim', '91,2'],
  ['Seefeld', '33,4'],
  ['Waldau', '58,1'],
  ['Kirchberg', '64,9'],
  ['Moosach', '27,5']
];
const cellAt = own => [100 + 120 * (own % 3), 620 - 90 * Math.floor(own / 3)];
const mapOf =
  (places = PLACES, more = () => {}) =>
  tools => {
    for (let own = 0; own < 9; own += 1) {
      const [x, y] = cellAt(own);
      const color = rgb(0.6 + 0.04 * (own % 4), 0.85, 0.6 + 0.08 * (own % 3));
      tools.page.drawSvgPath('M 4 0 L 122 2 L 118 60 L 122 92 L 60 90 L 2 92 L 0 40 Z', {
        x,
        y: y + 88,
        color
      });
      // Small rivers, as no other drawing than a map has so many.
      for (let bend = 0; bend < 12; bend += 1)
        tools.page.drawSvgPath('M 0 0 C 2 3 4 -3 7 0', {
          x: x + 4 + 9 * bend,
          y: y + 12,
          borderColor: rgb(0.3, 0.5, 0.9),
          borderWidth: 0.5
        });
    }
    places.forEach(([name, number], own) => {
      const [x, y] = cellAt(own);
      tools.write(name, x + 30, y + 50);
      if (number) tools.write(number, x + 40, y + 34, 8);
    });
    more(tools);
    tools.write('Karte 1: Anteil der Haushalte in den Gemeinden des Kreises', 100, 420, 10);
  };

describe('the numbers at the places of a map', () => {
  const pictureOf = async bytes => {
    const repaired = await repairPdf(bytes);
    const figures = figuresOf(repaired);
    assert.equal(figures.length, 1);
    return (await picturesOf(bytes, figures, repaired.plan, repaired.pages))[0];
  };
  const answer = places => ({
    kind: 'content',
    description: 'Karte des Anteils der Haushalte.',
    unit: '',
    values: [],
    legend: [],
    places,
    sure: true
  });

  it('are said with the name of the place, as the file has them', async () => {
    const picture = await pictureOf(await pageOf(mapOf()));
    assert.deepEqual(
      picture.facts.values.map(({ name, numbers }) => [name, ...numbers]).sort(),
      PLACES.map(own => [...own]).sort()
    );
    // What the model read wrong does not count.
    const wrong = [{ name: 'Altdorf', class: '', value: '99,9', sure: true }];
    const { alt } = wordsOf(answer(wrong), { ...picture, language: 'de' });
    assert.match(alt, /Zahlen an den Orten: .*Altdorf: 12,3; .*Talheim: 91,2/);
    assert.doesNotMatch(alt, /99,9/);
  });

  it('are left out where two names are as close, unless the model is sure of one', async () => {
    const both = ({ write }) => {
      const [x, y] = cellAt(8);
      write('Oberau', x + 10, y + 50);
      write('Unterau', x + 70, y + 50);
      write('18,7', x + 48, y + 40, 8);
    };
    const { facts } = await pictureOf(await pageOf(mapOf(PLACES, both)));
    assert.deepEqual(facts.openValues, [{ text: '18,7', near: ['Oberau', 'Unterau'] }]);
    const say = places => wordsOf(answer(places), { facts, near: '', language: 'de' });
    const open = say([]);
    assert.match(open.alt, /Zahlen, deren Ort nicht sicher ist: 18,7\./);
    assert.doesNotMatch(open.alt, /au: 18,7/);
    assert.equal(isSure(open), false);
    const sure = { name: 'Oberau', class: '', value: '18,7', sure: true };
    assert.match(say([sure]).alt, /Oberau: 18,7/);
    assert.equal(isSure(say([sure])), true);
    assert.doesNotMatch(say([{ ...sure, sure: false }]).alt, /Oberau: 18,7/);
    assert.doesNotMatch(say([{ ...sure, name: 'Seefeld' }]).alt, /Seefeld: [^;]*18,7/);
  });

  it('are sorted by class when there are many, and no half of a name has one', async () => {
    const many = Array.from({ length: 60 }, (_, at) => `Oberneudorf ${at}`);
    const classes = ['bis unter 20 Prozent', '20 Prozent und mehr'];
    const places = many.map((name, at) => ({
      name,
      class: classes[at % 2],
      value: '',
      sure: true
    }));
    const legend = classes.map((text, at) => ({
      group: '',
      text,
      sign: `${['rote', 'blaue'][at]} Fläche`
    }));
    const values = many.map((name, at) => ({ name, lines: [name], numbers: [`${at},5`] }));
    const { alt } = wordsOf(
      { ...answer(places), legend },
      { facts: { isMap: true, labels: [], values }, near: '', language: 'de' }
    );
    assert.match(alt, /Zahlen an den Orten: bis unter 20 Prozent: Oberneudorf 0: 0,5; /);
    assert.match(alt, /\. 20 Prozent und mehr: Oberneudorf 1: 1,5; /);
    assert.equal(alt.split('20 Prozent und mehr').length, 3);
    const halves = [...PLACES.slice(0, 7), ['feldbruck', '27,5']];
    const { facts } = await pictureOf(await pageOf(mapOf(halves)));
    assert.deepEqual(facts.openValues, [{ text: '27,5', near: [] }]);
  });

  it('stand with the class of the place, under its heading when two are called the same', () => {
    const legend = ['Abnahme', 'Zunahme'].map((group, own) => ({
      group,
      text: 'unter 2 %',
      sign: ['rote Fläche', 'blaue Fläche'][own]
    }));
    const places = [{ name: 'Altdorf', class: 'Zunahme: unter 2 %', value: '1,3', sure: true }];
    const values = [{ name: 'Altdorf', lines: ['Altdorf'], numbers: ['1,3', '(70,7)'] }];
    const { alt } = wordsOf(
      { ...answer(places), legend },
      { facts: { isMap: true, labels: [], values }, near: '', language: 'de' }
    );
    assert.match(alt, /Altdorf: 1,3, in Klammern 70,7 \(Zunahme, unter 2 %\)\./);
    assert.doesNotMatch(alt, /Zuordnung/);
  });
});

describe('a name that stands half outside of its small area', () => {
  const SIDE = 60;
  /** Areas side by side, each in a color of its own, over the white ground. */
  const image = { width: 6 * SIDE, height: 4 * SIDE };
  image.data = new Uint8Array(4 * image.width * image.height).fill(255);
  for (let y = 0; y < SIDE; y += 1)
    for (let x = 0; x < image.width; x += 1)
      image.data.set([40 * Math.floor(x / SIDE), 90, 160], 4 * (y * image.width + x));
  const whole = { x: 0, y: 0, right: image.width, bottom: image.height };
  const pixelsOf = ([x, low, right, high]) => ({
    x,
    y: image.height - high,
    right,
    bottom: image.height - low
  });
  const TOP = image.height;
  const text = (said, x, down, wide, size) => ({
    text: said,
    box: [x, TOP - down - size, x + wide, TOP - down],
    size
  });
  const names = ['Altdorf', 'Bergen', 'Cham', 'Dorfen', 'Erding'];
  const places = {
    names: [
      ...names.map((name, at) => text(name, SIDE * at + 8, 24, 36, 6)),
      // A fifth of it reaches into the last area. The rest is on the white ground.
      text('Neu-Ulm', 5 * SIDE + 15, 55, 30, 20)
    ],
    numbers: [...names, 'Neu-Ulm'].flatMap((_, at) => [
      text(`${at + 1},5`, SIDE * at + 8, 4, 20, 10),
      text(`(${10 * at + 3})`, SIDE * at + 8, 38, 16, 7)
    ])
  };

  it('has the numbers of this area, as no other name reaches into it', () => {
    const { values, open } = valuesOn(image, places, whole, pixelsOf);
    assert.deepEqual(open, []);
    assert.deepEqual(values.find(({ name }) => name === 'Neu-Ulm').numbers, ['6,5', '(53)']);
  });

  it('has none when a second name does', () => {
    const two = { ...places, names: [...places.names, text('Senden', 5 * SIDE + 4, 24, 30, 6)] };
    two.names.push(text('Weiler', 5 * SIDE + 30, 33, 28, 6));
    const { values } = valuesOn(image, two, whole, pixelsOf);
    assert.ok(!values.some(({ name }) => name === 'Neu-Ulm'));
  });
});

describe('the letters of a map', () => {
  const lettersOf = (said, y = 0) => {
    const text = { fontSize: 5, matrix: [1, 0, 0, 1, 0, 0] };
    return [...said].map((sign, at) => ({
      code: sign.codePointAt(0),
      text,
      y,
      box: [3 * at, y, 3 * at + 3, y + 5]
    }));
  };
  const said = own => textsOfMap(lettersOf(own)).map(({ text }) => text);

  it('get the space before the river that small print leaves out', () => {
    assert.deepEqual(said('Neustadta.d.Aisch'), ['Neustadt a.d.Aisch']);
    assert.deepEqual(said('Wunsiedeli.F.'), ['Wunsiedel i.F.']);
    assert.deepEqual(said('Oberau.'), ['Oberau.']);
  });

  it('can be a number in brackets that looks like a year', () => {
    const numbersIn = own => placesIn(lettersOf(own), [], []).numbers.map(({ text }) => text);
    assert.deepEqual(numbersIn('(1905)'), ['(1905)']);
    assert.deepEqual(numbersIn('1905'), []);
  });
});

describe('the words for a map with many places', () => {
  const classes = ['bis 20', 'über 20'];
  const legend = classes.map((text, at) => ({
    group: '',
    text,
    sign: `${['rote', 'blaue'][at]} Fläche`
  }));
  const NAMES = Array.from({ length: 12 }, (_, at) => `Dorf${String.fromCharCode(65 + at)}`);
  const answer = (names, more) => ({
    kind: 'content',
    description: 'Karte der Gemeinden.',
    unit: '',
    values: [],
    legend,
    places: names.map((name, at) => ({ name, class: classes[at % 2], value: '', sure: true })),
    sure: true,
    ...more
  });
  const onMap = NAMES.map(text => ({ text, lines: [text], size: 6 }));
  const say = (given, facts) =>
    wordsOf(given, { facts: { isMap: true, labels: [], ...facts }, near: '', language: 'de' });

  it('end with the names that have no class, and a person looks when they are many', () => {
    const few = say(answer(NAMES.slice(0, 10)), { places: onMap });
    assert.match(few.alt, /Ohne Zuordnung: DorfK, DorfL\.$/);
    assert.equal(isSure(few), true);
    const many = say(answer(NAMES.slice(0, 6)), { places: onMap });
    assert.match(many.alt, /Ohne Zuordnung: DorfG, .*DorfL\.$/);
    assert.equal(isSure(many), false);
    // Rivers and hamlets have another size.
    const others = onMap.map((place, at) => (at > 9 ? { ...place, size: 4 } : place));
    assert.doesNotMatch(say(answer(NAMES.slice(0, 10)), { places: others }).alt, /Ohne/);
    // What the model says it has left out, in a picture without letters of its own.
    const told = say(answer(NAMES.slice(0, 6), { others: ['Seefeld'] }), {});
    assert.match(told.alt, /Ohne Zuordnung: Seefeld\.$/);
  });

  it('say the color that was measured where it was right for the others', () => {
    const measured = right =>
      new Map(
        NAMES.map((name, at) => {
          const entry = classes[(at + (right ? 0 : 1)) % 2];
          return [name, { entry, seen: [entry] }];
        })
      );
    const facts = { places: onMap, legend: classes };
    const sure = say(answer(NAMES.slice(0, 10)), { ...facts, classes: measured(true) });
    assert.match(sure.alt, /Farbe der Fläche am Namen: bis 20: DorfK\. über 20: DorfL\./);
    assert.doesNotMatch(sure.alt, /Ohne Zuordnung/);
  });

  it('go to a person when only the model saw the places, however sure it is', () => {
    const given = answer(NAMES);
    const seen = say(given, {});
    assert.match(seen.alt, new RegExp(NAMES[0]));
    assert.equal(isSure(seen), false);
    assert.equal(isSure(say(answer([]), {})), false);
    // A title in the file proves no place.
    const title = { text: 'Karte der Gemeinden', place: [1, 1] };
    assert.equal(isSure(say(given, { labels: [title] })), false);
    assert.equal(isSure(say(given, { places: onMap })), true);
  });

  it('say once that the second number is in brackets, and as many places as have room', () => {
    const values = count =>
      Array.from({ length: count }, (_, at) => ({
        name: `Oberneudorf ${at}`,
        lines: [`Oberneudorf ${at}`],
        numbers: [`${at}.500`, `(${at})`]
      }));
    const given = answer([], { legend: [] });
    const said = say(given, { values: values(70) }).alt;
    assert.match(said, /die zweite steht jeweils in Klammern: Oberneudorf 0: 0\.500 und 0; /);
    assert.match(say(given, { values: values(5) }).alt, /0\.500, in Klammern 0/);
    const long = say(given, { values: values(500) });
    assert.ok(long.alt.length > 11000 && long.alt.length <= MAX_ALT_LENGTH);
    assert.match(long.alt, /\d+ und \d+\. Weitere Angaben fehlen hier\.$/);
    assert.equal(isSure(long), false);
  });

  it('keep the title when the direction behind it is a guess', () => {
    const titled = ending =>
      say(
        answer([], {
          north: 'none',
          description: `Karte der Kreise Niedersachsens: „Personal im Dezember 2003“. ${ending}`
        }),
        {}
      ).alt;
    assert.match(
      titled('Die höchste Klasse liegt im Süden.'),
      /^Karte .*„Personal im Dezember 2003“\. Leg/
    );
    const one = say(
      answer([], {
        north: 'none',
        description: 'Karte der Kreise zur Zahl der Betten 2003: Zunahmen vor allem im Süden.'
      }),
      {}
    );
    assert.match(one.alt, /^Karte der Kreise zur Zahl der Betten 2003\. Legende/);
    assert.equal(isSure(one), false);
  });
});

describe('numbers in a picture that nobody hears', () => {
  const all = PLACES.map(own => own.join(': ')).join('; ');

  it('send the page to a person, and not when the description says them', async () => {
    const bytes = await pageOf(mapOf());
    const few = await repairWith(bytes, 'Karte der Gemeinden. Der höchste Anteil ist 91,2.');
    assert.ok(reasonsOf(few).includes('silent-text'));
    assert.ok(!reasonsOf(await repairWith(bytes, `Karte: ${all}.`)).includes('silent-text'));
  });

  it('count for the words of an author only when a good part of them is lost', async () => {
    const { plan, pages } = await repairWith(await pageOf(mapOf()), 'Karte.');
    const figures = figuresOf({ plan });
    const lostWith = (count, ofAuthor) => {
      figures[0].alt = PLACES.slice(0, count)
        .map(own => own.join(': '))
        .join('; ');
      const found = silentLabels(figures, plan, pages, new Map(), ofAuthor);
      return found.length > 0;
    };
    assert.equal(lostWith(5), true);
    assert.equal(lostWith(6, new Set(figures)), false);
    // A third of them, though these are only three.
    assert.equal(lostWith(5, new Set(figures)), true);
    assert.equal(lostWith(1, new Set(figures)), true);
  });

  it('count one by one on a photo: a name says who is shown', async () => {
    const { plan, pages } = await repairWith(await pageOf(mapOf([['Ada Moss', '']])), 'Foto.');
    const [figure] = figuresOf({ plan });
    const [letter] = pages[0].characters.filter(({ text }) =>
      figure.content.some(({ keys }) => keys.includes(text.key))
    );
    const lost = (alt, more) => {
      const node = { ...figure, alt, content: [{ page: 0, keys: [letter.text.key, ...more] }] };
      const shown = [{ ...pages[0], shapes: [{ key: 'photo', isPicture: true, box: figure.box }] }];
      return silentLabels([node], plan, shown, new Map(), new Set([node])).length > 0;
    };
    assert.equal(lost('Foto einer Frau.', ['photo']), true);
    assert.equal(lost('Foto von Ada Moss.', ['photo']), false);
    assert.equal(lost('Zeichnung.', []), false);
  });

  it('do not when the page says them elsewhere', async () => {
    const list = ({ write }) =>
      PLACES.forEach(([name, number], own) =>
        write(
          `In ${name} sind es ${number} Prozent aller Haushalte im Kreis.`,
          60,
          380 - 14 * own,
          11
        )
      );
    const bytes = await pageOf(mapOf(PLACES, list));
    assert.ok(!reasonsOf(await repairWith(bytes, 'Karte der Gemeinden.')).includes('silent-text'));
  });

  it('do not when they only measure or count: sheets, years and a scale', async () => {
    const sheets = PLACES.map((_, own) => ['Blatt', `${own + 1}`]);
    const scale = ({ write }) =>
      ['0', '5', '10', 'km'].forEach((text, own) => write(text, 360 + 24 * own, 446, 7));
    const bytes = await pageOf(mapOf(sheets, scale));
    assert.ok(!reasonsOf(await repairWith(bytes, 'Karte der Blätter.')).includes('silent-text'));
  });
});

describe('numbers of a map in the size of a heading', () => {
  it('belong to the map with the name beside them', async () => {
    const large = ({ write }) =>
      PLACES.forEach(([, number], own) => {
        const [x, y] = cellAt(own);
        write(`1${number}`, x + 6, y + 18, 20);
        write(`3${number}`, x + 60, y + 64, 20);
      });
    const { plan, pages } = await repairPdf(await pageOf(mapOf(PLACES, large)));
    const [figure] = figuresOf({ plan });
    const own = [...Map.groupBy(pages[0].characters, ({ text }) => text.key)];
    /** The plan with some texts of the map as a heading beside it. */
    const withHeading = texts => {
      const found = own.filter(([, letters]) =>
        texts.includes(letters.map(({ code }) => String.fromCodePoint(code)).join(''))
      );
      const keys = found.map(([key]) => key);
      const boxes = found.flatMap(([, letters]) => letters.map(({ box }) => box));
      const box = [0, 1, 2, 3].map(at =>
        (at < 2 ? Math.min : Math.max)(...boxes.map(each => each[at]))
      );
      const content = figure.content.map(item => ({
        ...item,
        keys: item.keys.filter(key => !keys.includes(key))
      }));
      const heading = { id: 900, role: 'H2', text: texts.join(''), box };
      heading.content = [{ page: 0, keys }];
      return { ...plan, children: [{ ...figure, content }, heading] };
    };
    const rolesOf = (...texts) => {
      const changed = withHeading(texts);
      gatherCharts(changed, pages);
      return changed.children.map(({ role }) => role);
    };
    assert.deepEqual(rolesOf('112,3', 'Altdorf'), ['Figure']);
    assert.deepEqual(rolesOf('Altdorf', 'Bergheim'), ['Figure', 'H2']);
  });
});

describe('the legend of a map in columns', () => {
  it('is in the picture, with each class as one entry', async () => {
    const classes = [
      ['', 'unter', '-2,5'],
      ['-2,5', 'bis unter', '2,5'],
      ['2,5', 'bis unter', '7,5'],
      ['7,5', 'oder mehr', '']
    ];
    const bytes = await pageOf(tools => {
      mapOf()(tools);
      classes.forEach((texts, own) => {
        const y = 400 - 13 * own;
        const color = rgb(0.6 + 0.04 * (own % 4), 0.85, 0.6 + 0.08 * (own % 3));
        tools.page.drawRectangle({ x: 102, y, width: 14, height: 8, color });
        texts.forEach((text, at) => text && tools.write(text, [122, 146, 186][at], y, 8));
        tools.write(`${own + 1}`, 250, y, 8);
      });
    });
    const repaired = await repairPdf(bytes);
    const [map] = figuresOf(repaired);
    const { legend } = factsOf([map], repaired.plan, repaired.pages).get(map.id);
    assert.deepEqual(legend, [
      'unter -2,5',
      '-2,5 bis unter 2,5',
      '2,5 bis unter 7,5',
      '7,5 oder mehr'
    ]);
  });
});

describe('the legend of a map that stays outside of its picture', () => {
  const ENTRIES = ['Wohnbauflächen', 'Gewerbeflächen', 'Grünflächen', 'Verkehrsflächen'];
  /** A map in many small pieces; its legend stands far below it. */
  const loose = isColored => tools => {
    mapOf(PLACES.map(([name]) => [name]))(tools);
    tools.write('Legende', 60, 190, 11);
    ENTRIES.forEach((text, own) => {
      const y = 170 - 18 * own;
      const color = isColored ? COLORS[own] : rgb(0.2 * own, 0.2 * own, 0.2 * own);
      tools.page.drawRectangle({ x: 60, y, width: 14, height: 8, color });
      tools.write(text, 82, y);
    });
  };

  it('sends the page to a person when its signs have colors', async () => {
    const reasonsWith = async isColored =>
      (await repairPdf(await pageOf(loose(isColored)))).plan.pages[0].reasons || [];
    assert.ok((await reasonsWith(true)).includes('picture-text'));
    assert.ok(!(await reasonsWith(false)).includes('picture-text'));
  });
});
