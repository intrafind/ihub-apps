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
import { silentLabels } from '../services/documents/accessibility/engine/silentLabels.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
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

describe('numbers in a picture that nobody hears', () => {
  const all = PLACES.map(own => own.join(': ')).join('; ');

  it('send the page to a person, and not when the description says them', async () => {
    const bytes = await pageOf(mapOf());
    const few = await repairWith(bytes, 'Karte der Gemeinden. Der höchste Anteil ist 91,2.');
    assert.ok(reasonsOf(few).includes('silent-text'));
    assert.ok(!reasonsOf(await repairWith(bytes, `Karte: ${all}.`)).includes('silent-text'));
  });

  it('count for the words of an author only when most of them are lost', async () => {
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
    assert.equal(lostWith(5, new Set(figures)), false);
    assert.equal(lostWith(1, new Set(figures)), true);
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
