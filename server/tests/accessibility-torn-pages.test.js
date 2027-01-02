// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pages that were read torn: labels of charts as loose words, tables below each other as one, and
 * fields in the middle of another text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { applyReview } from '../services/documents/accessibility/engine/applyReview.js';
import * as meltedCells from '../services/documents/accessibility/engine/meltedCells.js';
import { normalizePlan } from '../services/documents/accessibility/engine/normalizePlan.js';
import { planStructure } from '../services/documents/accessibility/engine/planStructure.js';
import { openPdf, readDocument } from '../services/documents/accessibility/engine/readDocument.js';
import { blocksOf } from '../services/documents/accessibility/engine/reviewBlocks.js';
import { reviewPlan } from '../services/documents/accessibility/engine/reviewPlan.js';
import { answerOf } from '../services/documents/accessibility/service/reviewPages.js';

const SENTENCES = [
  'The city looks after many parks and playgrounds for all people who',
  'live here, and it plants new trees along the streets every autumn.'
];

/** A file with one page on which `draw` has drawn something. */
async function drawn(draw) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const other = await doc.embedFont(StandardFonts.Courier);
  const page = doc.addPage([595, 842]);
  const form = () => doc.getForm();
  const box = { borderWidth: 1, borderColor: rgb(0, 0, 0) };
  draw({
    page,
    say: (text, x, y, size = 11) => page.drawText(text, { x, y, size, font }),
    sign: (text, x, y) => page.drawText(text, { x, y, size: 11, font: other }),
    /** Letter for letter, without a space in the file: `gap` between two, `wide` between words. */
    spread: (words, x, y, gap, wide) => {
      let at = x;
      for (const word of words) {
        for (const letter of word) {
          page.drawText(letter, { x: at, y, size: 11, font });
          at += font.widthOfTextAtSize(letter, 11) + gap;
        }
        at += wide - gap;
      }
    },
    field: (name, x, y, width = 200) =>
      form()
        .createTextField(name)
        .addToPage(page, { x, y, width, height: 14, ...box }),
    tick: (name, x, y) =>
      form()
        .createCheckBox(name)
        .addToPage(page, { x, y, width: 12, height: 12, ...box }),
    fill: (x, y, width, height, color) => page.drawRectangle({ x, y, width, height, color }),
    line: (x0, y0, x1, y1) =>
      page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 1 })
  });
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

async function planned(draw) {
  const opened = await openPdf(await drawn(draw));
  const pages = await readDocument(opened.bytes, opened.doc);
  const plan = planStructure(pages, { doc: opened.doc });
  normalizePlan(plan, pages);
  return { plan, pages, view: blocksOf(plan, pages)[0] };
}
const prose = ({ say }, top = 760) => SENTENCES.forEach((text, at) => say(text, 60, top - 14 * at));

const grid = (page, rows, xs, top) => {
  rows.forEach((row, at) =>
    row.forEach((text, column) => page.say(text, xs[column] + 5, top - 14 - 20 * at))
  );
  rows.concat([0]).forEach((_, at) => page.line(xs[0], top - 20 * at, xs.at(-1), top - 20 * at));
  for (const x of xs) page.line(x, top, x, top - 20 * rows.length);
};

describe('loose labels of a chart', () => {
  const chart = page => {
    prose(page);
    ['North', 'South', 'East', 'West'].forEach((name, at) => {
      page.say(name, 80 + 110 * at, 500);
      page.say(String(310 + 37 * at), 85 + 110 * at, 560 + 30 * (at % 2));
    });
    prose(page, 400);
  };
  const isLabel = ({ text }) => /^(?:North|South|East|West|[\d ]+)/.test(text || '');

  it('go into one picture that still has to be described', async () => {
    const { plan, pages, view } = await planned(chart);
    const ids = view.blocks.filter(block => block.rows || isLabel(block)).map(b => b.number);
    assert.ok(ids.length);
    const result = applyReview(plan, pages, view, { charts: [{ blocks: ids }] });
    assert.deepEqual(result.refused, []);
    assert.equal(result.isChanged, true);
    normalizePlan(plan, pages);
    const { blocks } = blocksOf(plan, pages)[0];
    const figures = blocks.filter(({ role }) => role === 'Figure');
    assert.equal(figures.length, 1);
    assert.ok(!figures[0].alt);
    assert.deepEqual(
      blocks.filter(block => block.role !== 'Figure' && isLabel(block)),
      []
    );
    assert.equal(blocks.filter(({ text }) => text?.startsWith('The city')).length, 2);
  });

  it('are never a sentence', async () => {
    const { plan, pages, view } = await planned(chart);
    const before = JSON.stringify(plan.children);
    const all = view.blocks.map(({ number }) => number);
    assert.deepEqual(applyReview(plan, pages, view, { charts: [{ blocks: all }] }).refused, [
      'no-chart'
    ]);
    assert.equal(JSON.stringify(plan.children), before);
  });

  it('are taken from an answer', () => {
    const answer = answerOf(
      JSON.stringify({
        verdict: 'wrong',
        harm: 'misleads',
        problems: ['order'],
        charts: [{ blocks: [3, 4] }],
        tables: [{ id: 2, below: [5], headRows: 1 }]
      })
    );
    assert.deepEqual(answer.charts, [{ blocks: [3, 4] }]);
    assert.deepEqual(answer.tables[0].below, [5]);
  });
});

describe('a table that goes on with other heads', () => {
  const ROWS = [
    ['Persons', 'Fee'],
    ['one', '8.55'],
    ['two', '12.90'],
    ['Bins', 'Litres'],
    ['small', '60'],
    ['large', '120']
  ];
  const draw = page => {
    prose(page);
    grid(page, ROWS, [60, 200, 340], 650);
  };

  it('is parted where whoever looks at the page says it', async () => {
    const { plan, pages, view } = await planned(draw);
    const { number } = view.blocks.find(({ rows }) => rows);
    const part = below =>
      applyReview(plan, pages, view, {
        tables: [{ id: number, headRows: 1, headColumns: 0, asText: 'no', below }]
      }).refused;
    assert.deepEqual(part([1]), ['wrong-count']);
    assert.deepEqual(part([7]), ['wrong-count']);
    assert.deepEqual(part([4]), []);
    normalizePlan(plan, pages);
    const tables = blocksOf(plan, pages)[0].blocks.filter(({ rows }) => rows);
    assert.deepEqual(
      tables.map(({ rows }) => rows.map(cells => cells.map(({ text }) => text))),
      [ROWS.slice(0, 3), ROWS.slice(3)]
    );
    assert.deepEqual(
      tables.map(({ headRows }) => headRows),
      [1, 1]
    );
  });
});

describe('the levels of a list', () => {
  it('stay when all of them are to change by the same', async () => {
    const draw = page => {
      prose(page);
      ['first of all', 'then this one', 'and the last'].forEach((text, at) =>
        page.say(`${at + 1}. ${text}`, 60, 650 - 16 * at)
      );
    };
    const { plan, pages, view } = await planned(draw);
    const items = view.blocks.filter(({ role }) => role === 'LI');
    assert.equal(items.length, 3);
    const roles = levels =>
      items.map(({ number }, at) => ({ id: number, role: 'LI', level: levels[at] }));
    const before = JSON.stringify(plan.children);
    const shifted = applyReview(plan, pages, view, { roles: roles([2, 2, 2]) });
    assert.equal(shifted.isChanged, false);
    assert.equal(JSON.stringify(plan.children), before);
    assert.equal(applyReview(plan, pages, view, { roles: roles([1, 2, 2]) }).isChanged, true);
  });
});

describe('fields that stand in a wrong place', () => {
  it('leave their own reason when whoever looks says so', async () => {
    const { plan, pages } = await planned(prose);
    plan.pages[0].reasons = ['unsure-order'];
    const answer = {
      verdict: 'wrong',
      harm: 'misleads',
      problems: [],
      order: [],
      roles: [],
      doubts: [
        { about: 'order', found: 'right' },
        { about: 'fields', found: 'wrong' }
      ]
    };
    await reviewPlan(plan, pages, async () => new Map([[0, answer]]));
    assert.ok(plan.pages[0].reasons.includes('form-label'), plan.pages[0].reasons.join());
  });
});

describe('a table that was in pieces', () => {
  const table = (headRows, rows) => ({
    role: 'Table',
    headRows,
    rows: rows.map(cells =>
      cells.map(text => ({ text, lines: [{ text, box: [0, 0, 9, 9], turn: 0 }] }))
    )
  });
  const values = Array.from({ length: 12 }, (_, at) => `${at + 1}.50`);
  const loose = [
    table(0, [['a', '77.10']]),
    ...values.map(text => ({ role: 'P', text, box: [0, 0, 1, 1] }))
  ];
  const page = blocks => ({ before: [], blocks });
  const isLessTorn = (...views) => meltedCells.isLessTorn?.(...views);

  it('is better as one with heads, as long as no value is lost', () => {
    const whole = [['Name', 'Fee'], ['a', '77.10'], ...values.map(text => ['b', text])];
    assert.equal(isLessTorn(page(loose), page([table(1, whole)])), true);
    assert.equal(isLessTorn(page(loose), page([table(0, whole)])), false);
    assert.equal(isLessTorn(page(loose), page([table(1, whole.slice(0, 8))])), false);
    assert.equal(isLessTorn(page([table(1, whole)]), page([table(1, whole)])), false);
  });
});

describe('a repair', () => {
  it('leaves out a table without a word', async () => {
    const { dropBlankTables } =
      await import('../services/documents/accessibility/engine/twoTables.js');
    const pages = [{ index: 0, characters: [], annotations: [], shapes: [] }];
    const table = cell => ({ role: 'Table', children: [{ role: 'TR', children: [cell] }] });
    const empty = table({ role: 'TD', content: [] });
    const picture = table({ role: 'TD', children: [{ role: 'Figure', content: [] }] });
    const plan = { children: [{ role: 'Sect', children: [empty, picture] }, empty] };
    dropBlankTables(plan, pages);
    assert.deepEqual(plan.children, [{ role: 'Sect', children: [picture] }]);
  });
});
