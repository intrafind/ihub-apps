// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables that are made of words and have no lines: they are tables when their rows line up, a
 * person looks when that is not sure, and text in two columns stays text. And what belongs to a
 * table or a page although it stands outside: the unit, the heads, the title.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { gathererOf } from '../services/documents/accessibility/engine/readingView.js';

const MEASURES = [
  ['Measure', 'Responsible', 'Goal'],
  [
    'Plant new trees along the main road',
    'Parks office',
    'More shade in summer and cooler streets for everybody'
  ],
  ['Repair the old bridge', 'Building office', 'Safe way to school'],
  [
    'Open the library on Saturday',
    'Culture office and the friends of the library',
    'People who work can borrow books'
  ],
  ['Show films in the park', 'Youth office', 'Meeting place for young people in the evening'],
  ['Mend the roof of the town hall', 'Building office', 'Less heat is lost in winter'],
  ['Count the bicycles at the station', 'Traffic office', 'Enough stands for all who ride there']
];
const PROSE = [
  'The town council will look at the plan again in autumn and will then say which of',
  'the measures were finished in time. Everybody can send ideas for the next year to',
  'the office of the mayor, by letter or by electronic mail, until the end of October.'
];
const STORY =
  'The town council met in March and spoke about the budget for the coming year. Most of the money goes to schools, roads and the new library. It opens in the autumn after two years of building. People who live nearby can send their comments to the office until the end of the month. The mayor thanked all helpers of the summer fair. More than four hundred guests had come to the square in front of the church.';

/** What a page says; `draw` gets helpers for it, once for each page. */
async function readIn(draw, pages = 1) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const wrap = (text, width, size = 10) => {
    const lines = [''];
    for (const word of text.split(' ')) {
      const longer = `${lines.at(-1)} ${word}`.trim();
      if (lines.at(-1) && bold.widthOfTextAtSize(longer, size) > width) lines.push(word);
      else lines[lines.length - 1] = longer;
    }
    return lines;
  };
  for (let at = 0; at < pages; at += 1) {
    const page = doc.addPage([595, 842]);
    const say = (text, x, y, { size = 10, isBold = false } = {}) =>
      page.drawText(text, { x, y, size, font: isBold ? bold : plain });
    const right = (text, x, y, options) =>
      say(text, x - plain.widthOfTextAtSize(text, 10), y, options);
    const line = (x0, y0, x1, y1) =>
      page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7 });
    const prose = y => PROSE.forEach((text, row) => say(text, 60, y - row * 13));
    draw({ say, right, line, prose, wrap }, at);
  }
  const { plan, pages: read, report } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const gather = gathererOf(read);
  const wordsOf = node => gather(node).text?.replace(/\s+/g, ' ').trim() || '';
  const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
  const nodes = plan.children.flatMap(allIn);
  const tables = nodes.filter(({ role }) => role === 'Table');
  return {
    nodes,
    wordsOf,
    tables: tables.map(table =>
      allIn(table)
        .filter(({ role }) => role === 'TR')
        .map(row => row.children.map(wordsOf))
    ),
    captions: nodes.filter(({ role }) => role === 'Caption').map(wordsOf),
    text: plan.children.map(wordsOf).join('\n'),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons)
  };
}

/** A table without lines; `isByColumn`: written column by column, as some programs do. */
const tableOf =
  (rows, xs, widths, { gap = 8, isByColumn = false } = {}) =>
  ({ say, prose, wrap }) => {
    say('Plan of measures for the coming year', 60, 770, { size: 14, isBold: true });
    const drawn = [];
    let y = 740;
    rows.forEach((row, at) => {
      const cells = row.map((text, column) => wrap(text, widths[column]));
      cells.forEach((lines, column) =>
        lines.forEach((text, line) =>
          drawn.push({ text, x: xs[column], y: y - line * 12, isBold: !at, column })
        )
      );
      y -= Math.max(...cells.map(({ length }) => length)) * 12 + gap;
    });
    if (isByColumn) drawn.sort((a, b) => a.column - b.column);
    for (const { text, x, y: base, isBold } of drawn) say(text, x, base, { isBold });
    prose(y - 20);
  };

describe('a table of words without lines', () => {
  const [xs, widths] = [
    [60, 215, 340],
    [140, 110, 190]
  ];

  for (const isByColumn of [false, true]) {
    it(`is a table, drawn ${isByColumn ? 'column by column' : 'row by row'}`, async () => {
      const { tables } = await readIn(tableOf(MEASURES, xs, widths, { isByColumn }));
      assert.deepEqual(tables, [MEASURES]);
    });
  }

  it('goes to a person when nothing tells where its rows begin', async () => {
    const short = MEASURES.map(([first, , last]) => [first, last]);
    const { tables, reasons } = await readIn(
      tableOf(short, [60, 260], [150, 250], { gap: 0, isByColumn: true })
    );
    const isWhole = JSON.stringify(tables) === JSON.stringify([short]);
    assert.ok(isWhole || reasons.some(reason => reason.startsWith('unsure-')), reasons.join());
  });

  it('is not seen in text that stands in two columns', async () => {
    const { tables, reasons } = await readIn(({ say, wrap }) => {
      const heads = ['Schools', 'Roads', 'Library', 'Fair', 'Water', 'Sports'];
      const words = STORY.split(' ');
      [0, 1].forEach(column => {
        let y = 740;
        for (let part = 0; part < 3; part += 1) {
          say(heads[column * 3 + part], 60 + column * 250, y, { size: 11, isBold: true });
          y -= 14;
          const own = words.slice(part * 9 + column * 4, part * 9 + 40).join(' ');
          for (const line of wrap(own, 230)) {
            say(line, 60 + column * 250, y);
            y -= 12;
          }
          y -= 8;
        }
      });
    });
    assert.deepEqual(tables, []);
    assert.ok(!reasons.some(reason => reason.startsWith('unsure-')), reasons.join());
  });
});

describe('what belongs to a table', () => {
  const ROWS = [
    ['Roads', '1.200', '1.350', '1.400'],
    ['Schools', '2.450', '2.500', '2.650'],
    ['Parks', '310', '325', '340'],
    ['Library', '480', '470', '495']
  ];
  const XS = [60, 300, 400, 500];
  const grid = ({ line, right, say }, rows, top) => {
    rows.forEach((row, at) =>
      row.forEach((text, column) =>
        column
          ? right(text, XS[column] - 5, top - 14 - at * 18, { isBold: /^20/.test(text) })
          : say(text, 64, top - 14 - at * 18)
      )
    );
    for (let at = 0; at <= rows.length; at += 1) line(56, top - at * 18, 500, top - at * 18);
    for (const x of [56, 200, 300, 400, 500]) line(x, top, x, top - rows.length * 18);
  };
  const YEARS = ['2024', '2025', '2026'];

  it('is its unit, also when it stands above the table', async () => {
    const { captions } = await readIn(page => {
      page.prose(780);
      page.right('in Tausend Euro', 500, 706);
      grid(page, [['Area', ...YEARS], ...ROWS], 700);
    });
    assert.match(captions.join(), /in Tausend Euro/);
  });

  it('is its unit in the corner, where nobody hears it', async () => {
    const { captions } = await readIn(page => {
      page.prose(780);
      page.say('Spending of the town', 60, 712, { isBold: true });
      grid(page, [['in T€', ...YEARS], ...ROWS], 700);
    });
    assert.match(captions.join(), /in T€/);
  });

  it('are its heads, when they stand above the lines', async () => {
    const { tables } = await readIn(page => {
      page.prose(780);
      YEARS.forEach((year, at) => page.right(year, XS[at + 1] - 5, 706, { isBold: true }));
      page.say('Area', 64, 706, { isBold: true });
      grid(page, ROWS, 700);
    });
    assert.deepEqual(tables, [[['Area', ...YEARS], ...ROWS]]);
  });
});

describe('what a table has lost to the page', () => {
  const RIGHTS = [260, 340, 420];
  const row = ({ say, right }, [name, ...values], y) => {
    say(name, 60, y);
    values.forEach((value, at) => right(value, RIGHTS[at], y));
  };
  const ROWS = [
    ['Roads', '1.200', '1.350', '1.400'],
    ['Schools', '2.450', '2.500', '2.650'],
    ['Parks', '310', '325', '340'],
    ['Library', '480', '470', '495'],
    ['Bridges', '520', '530', '515'],
    ['Theatre', '260', '275', '290']
  ];
  const HEAD = ['Area', '2024', '2025', '2026'];
  const framed = (page, rows, top) => {
    rows.forEach((texts, at) => row(page, texts, top - 13 - at * 18));
    for (let at = 0; at <= rows.length; at += 1) page.line(56, top - at * 18, 424, top - at * 18);
    for (const x of [56, 180, 264, 344, 424]) page.line(x, top, x, top - rows.length * 18);
  };

  it('gets its last row back that stands below the frame', async () => {
    const { tables } = await readIn(page => {
      page.prose(780);
      framed(page, [HEAD, ...ROWS], 700);
      row(page, ['Museum', '140', '150', '165'], 700 - 13 - 7 * 18);
      page.prose(480);
    });
    assert.deepEqual(tables, [[HEAD, ...ROWS, ['Museum', '140', '150', '165']]]);
  });

  it('does not get the text below it', async () => {
    const { tables, text } = await readIn(page => {
      page.prose(780);
      framed(page, [HEAD, ...ROWS], 700);
      page.say('Source: office of the mayor, 2026', 60, 700 - 13 - 7 * 18);
    });
    assert.equal(tables[0].length, 7);
    assert.match(text, /Source: office of the mayor/);
  });

  it('gets the remark beside one of its rows', async () => {
    const { tables, text } = await readIn(page => {
      page.prose(780);
      framed(page, [HEAD, ...ROWS], 700);
      page.say('with the new bus lane', 430, 700 - 13 - 18);
      page.prose(480);
    });
    const [line] = tables[0].filter(([name]) => name === 'Roads');
    assert.equal(line.at(-1), '1.400 with the new bus lane');
    assert.equal(text.split('with the new bus lane').length, 2);
  });

  it('gives a name to the row of amounts and to the row of shares below it', async () => {
    const { nodes, wordsOf } = await readIn(page => {
      page.prose(780);
      const rows = ['Houses', 'Gardens', 'Shops'].flatMap((name, at) => [
        [name, `${at + 2}10`, `${at + 2}30`, `${at + 2}50`],
        ['', `${at + 20} %`, `${at + 30} %`, `${at + 40} %`]
      ]);
      framed(page, [HEAD, ...rows], 700);
      page.prose(480);
    });
    const names = nodes.filter(({ rowSpan }) => rowSpan === 2).map(wordsOf);
    assert.deepEqual(names, ['Houses', 'Gardens', 'Shops']);
  });
});

describe('the title at the top of a page', () => {
  const TOPICS = ['The town and its schools', 'Roads and bridges', 'Water and woods'];

  it('is read when it is the largest text of the page', async () => {
    const { text } = await readIn(({ say, prose }, at) => {
      say('Council meeting in spring', 60, 790, { size: 20, isBold: true });
      say(TOPICS[at], 60, 765, { size: 14, isBold: true });
      prose(700);
      say(String(at + 1), 530, 40);
    }, 3);
    assert.equal(text.split('Council meeting in spring').length, 4, text);
    for (const topic of TOPICS) assert.ok(text.includes(topic), text);
  });

  it('is not repeated when it is a small line that runs over all pages', async () => {
    const { text } = await readIn(({ say, prose }, at) => {
      say('Council meeting in spring', 60, 810, { size: 8 });
      say(TOPICS[at], 60, 765, { size: 14, isBold: true });
      prose(700);
      say(String(at + 1), 530, 40);
    }, 3);
    assert.ok(text.split('Council meeting').length < 3, text);
  });
});
