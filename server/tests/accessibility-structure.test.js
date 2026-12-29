// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the accessibility repair reads from the pages of a PDF: order, headings,
 * lists, tables, contents, notes, pictures, and what is left out.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { PDFDocument, PDFName, PDFString, rgb, StandardFonts } from 'pdf-lib';
import { openPdf, readDocument } from '../services/documents/accessibility/engine/readDocument.js';
import { planStructure } from '../services/documents/accessibility/engine/planStructure.js';

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Draws a file, reads it and plans it. */
async function planOf(draw, options = {}) {
  const made = await PDFDocument.create();
  const plain = await made.embedFont(StandardFonts.Helvetica);
  const bold = await made.embedFont(StandardFonts.HelveticaBold);
  const picture = await made.embedPng(PIXEL);
  const tools = { doc: made, plain, bold, picture };
  tools.page = () => {
    const page = made.addPage([595, 842]);
    const write = (text, x, y, size = 11, font = plain) =>
      page.drawText(text, { x, y, size, font });
    return { page, write };
  };
  await draw(tools);
  return planOfBytes(await made.save(), options);
}

async function planOfBytes(file, options = {}) {
  const { doc, bytes } = await openPdf(new Uint8Array(file));
  const pages = await readDocument(bytes, doc);
  return { plan: planStructure(pages, { doc, ...options }), pages };
}

const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children || [])]);
const all = ({ children }, role) => flat(children).filter(node => node.role === role);
const wordsOf = node => node.text ?? (node.children || []).map(wordsOf).filter(Boolean).join(' ');
const outline = ({ children }) => children.map(node => `${node.role} ${wordsOf(node)}`.trim());

const PROSE = [
  'The office is open on every working day from eight',
  'until noon and in the afternoon by appointment only',
  'because most of the visitors come in the morning and',
  'the staff needs time to look through the applications',
  'that have arrived by post or through the new website.'
];

describe('reading order', () => {
  it('reads one column after the other', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      // Drawn line by line over both columns, as some programs do.
      for (let line = 0; line < 30; line += 1) {
        write(`Left ${line} runs on to the end of the column`, 50, 760 - line * 14, 11);
        write(`right ${line} runs on to the end of the column`, 320, 760 - line * 14, 11);
      }
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.ok(text.indexOf('Left 29') < text.indexOf('right 0'));
    assert.equal(all(plan, 'Table').length, 0);
  });

  it('puts together a word cut at the end of a line', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      write('The city council has decided on the new admini-', 60, 700);
      write('stration building.', 60, 686);
    });
    assert.equal(plan.children.length, 1);
    assert.equal(plan.children[0].role, 'P');
  });
});

describe('headings', () => {
  it('starts with H1, leaves out no level and invents none', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      write('Report on the year', 60, 760, 24, bold);
      write('1 Visitors', 60, 700, 16, bold);
      PROSE.forEach((line, at) => write(line, 60, 670 - at * 14));
      write('1.1 Opening hours', 60, 570, 13, bold);
      PROSE.forEach((line, at) => write(line, 60, 545 - at * 14));
      write('2 Costs', 60, 440, 16, bold);
      PROSE.forEach((line, at) => write(line, 60, 410 - at * 14));
    });
    assert.deepEqual(
      plan.children
        .filter(({ role }) => /^H/.test(role))
        .map(({ role, text }) => `${role} ${text}`),
      ['H1 Report on the year', 'H2 1 Visitors', 'H3 1.1 Opening hours', 'H2 2 Costs']
    );
    assert.equal(all(plan, 'P').length, 3);
    assert.equal(plan.title, 'Report on the year');
  });
});

describe('lists', () => {
  it('nests lists by their indent', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      write('Please bring the following papers with you:', 60, 740);
      write('1.', 60, 715);
      write('your passport or identity card', 80, 715);
      write('a)', 80, 700);
      write('the original', 100, 700);
      write('b)', 80, 685);
      write('one copy', 100, 685);
      write('2.', 60, 670);
      write('the rental contract', 80, 670);
    });
    const [list] = plan.children.filter(({ role }) => role === 'L');
    assert.equal(list.children.length, 2);
    assert.deepEqual(
      list.children[0].children.map(({ role }) => role),
      ['Lbl', 'LBody']
    );
    assert.equal(flat([list.children[0]]).filter(({ role }) => role === 'LI').length, 3);
  });

  it('knows signs that are drawn, not written', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      write('Please bring with you:', 60, 740);
      ['your passport', 'the contract', 'proof of income'].forEach((text, at) => {
        sheet.drawEllipse({ x: 65, y: 718.5 - at * 15, xScale: 2, yScale: 2, color: rgb(0, 0, 0) });
        write(text, 78, 715 - at * 15);
      });
    });
    assert.equal(all(plan, 'LI').length, 3);
  });
});

const drawGrid = (sheet, { x, top, widths, height, rows }) => {
  const width = widths.reduce((sum, value) => sum + value, 0);
  for (let row = 0; row <= rows; row += 1) {
    const y = top - row * height;
    sheet.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: 0.7 });
  }
  let at = x;
  for (const step of [0, ...widths]) {
    at += step;
    sheet.drawLine({
      start: { x: at, y: top },
      end: { x: at, y: top - rows * height },
      thickness: 0.7
    });
  }
};

const ROWS = [
  ['District', 'People', 'Homes'],
  ['North', '12 400', '6 100'],
  ['South', '9 800', '4 700'],
  ['West', '15 250', '7 900']
];

describe('tables', () => {
  it('has heads for columns and rows when lines are drawn', async () => {
    const { plan } = await planOf(({ page, plain, bold }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 700, widths: [120, 100, 100], height: 20, rows: 4 });
      ROWS.forEach((row, at) =>
        row.forEach((text, column) =>
          write(text, [65, 185, 285][column], 686 - at * 20, 11, at ? plain : bold)
        )
      );
    });
    const [table] = all(plan, 'Table');
    const rows = all({ children: [table] }, 'TR');
    assert.equal(rows.length, 4);
    assert.deepEqual(
      rows[0].children.map(({ role }) => role),
      ['TH', 'TH', 'TH']
    );
    assert.deepEqual(
      rows[1].children.map(({ role }) => role),
      ['TH', 'TD', 'TD']
    );
    assert.deepEqual(rows[3].children.map(wordsOf), ['West', '15 250', '7 900']);
  });

  it('finds a table without lines', async () => {
    const { plan } = await planOf(({ page, plain, bold }) => {
      const { write } = page();
      ROWS.forEach((row, at) =>
        row.forEach((text, column) =>
          write(text, [65, 205, 325][column], 686 - at * 18, 11, at ? plain : bold)
        )
      );
    });
    assert.equal(all(plan, 'Table').length, 1);
    assert.equal(all(plan, 'TR').length, 4);
  });

  it('goes on on the next page and reads its head once', async () => {
    const { plan } = await planOf(({ page, plain, bold }) => {
      for (const part of [0, 1]) {
        const { page: sheet, write } = page();
        const top = part ? 780 : 260;
        drawGrid(sheet, { x: 60, top, widths: [120, 100, 100], height: 20, rows: 9 });
        for (let row = 0; row < 9; row += 1) {
          const texts = row ? [`Street ${part * 8 + row}`, `${row * 37}`, `${row * 11}`] : ROWS[0];
          texts.forEach((text, column) =>
            write(text, [65, 185, 285][column], top - 14 - row * 20, 11, row ? plain : bold)
          );
        }
      }
    });
    assert.equal(all(plan, 'Table').length, 1);
    assert.equal(all(plan, 'TR').length, 17);
  });

  it('does not take text in columns or in a frame for a table', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      for (const x of [50, 320]) PROSE.forEach((line, at) => write(line, x, 760 - at * 13, 9));
      // Every line on a coloured ground of its own, in a frame.
      sheet.drawRectangle({ x: 40, y: 480, width: 400, height: 120, borderWidth: 1 });
      PROSE.forEach((line, at) => {
        const color = rgb(0.93, 0.92, 0.88);
        sheet.drawRectangle({ x: 60, y: 566 - at * 14, width: 330, height: 14, color });
        write(line, 60, 570 - at * 14);
      });
    });
    assert.equal(all(plan, 'Table').length, 0);
  });
});

describe('contents and notes', () => {
  it('has one entry for each line of a table of contents, without its dots', async () => {
    const file = new URL(
      '../../tests/walkthrough/fixtures/city-library-report-original.pdf',
      import.meta.url
    );
    const { plan } = await planOfBytes(readFileSync(file));
    const [contents] = all(plan, 'TOC');
    assert.deepEqual(contents.children.map(wordsOf), [
      'Visitors 1',
      'Loans 1',
      'Costs 2',
      'Next steps 2'
    ]);
    assert.ok(contents.children.every(({ role }) => role === 'TOCI'));
  });

  it('marks footnotes', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (let part = 0; part < 4; part += 1) {
        PROSE.forEach((line, at) => write(line, 60, 760 - part * 90 - at * 14));
      }
      write('1', 60, 94, 5);
      write('Only on days without a public holiday.', 65, 90, 8);
    });
    const [note] = all(plan, 'Note');
    assert.match(wordsOf(note), /public holiday/);
  });
});

describe('what comes back on every page', () => {
  it('reads a header once and no page number', async () => {
    const { plan } = await planOf(({ page }) => {
      for (let number = 1; number <= 4; number += 1) {
        const { write } = page();
        write('City of Musterhausen', 60, 810, 8);
        write(`Page ${number}`, 500, 30, 8);
        PROSE.forEach((line, at) => write(`${number}${at} ${line}`, 60, 700 - at * 14));
      }
    });
    const text = outline(plan).join('\n');
    assert.equal(text.match(/City of Musterhausen/g).length, 1);
    assert.doesNotMatch(text, /Page \d/);
    assert.equal(text.match(/working day/g).length, 4);
  });

  it('reads white text on a dark ground, whatever draws the ground', async () => {
    const { plan } = await planOf(({ page, plain, picture }) => {
      const { page: sheet } = page();
      const color = rgb(1, 1, 1);
      sheet.drawRectangle({ x: 40, y: 600, width: 400, height: 120, color: rgb(0, 0.2, 0.4) });
      sheet.drawImage(picture, { x: 40, y: 400, width: 400, height: 120 });
      for (const top of [700, 500]) {
        PROSE.forEach((text, at) =>
          sheet.drawText(text, { x: 60, y: top - at * 14, size: 11, font: plain, color })
        );
      }
    });
    assert.equal(
      outline(plan)
        .join('\n')
        .match(/working day/g).length,
      2
    );
  });
});

describe('pictures', () => {
  it('keeps text on a picture as text', async () => {
    const { plan } = await planOf(({ page, picture }) => {
      const { page: sheet, write } = page();
      sheet.drawImage(picture, { x: 0, y: 0, width: 595, height: 842 });
      for (let part = 0; part < 5; part += 1) {
        PROSE.forEach((line, at) => write(line, 60, 760 - part * 100 - at * 14));
      }
    });
    assert.equal(all(plan, 'Figure').length, 0);
    assert.equal(all(plan, 'P').length, 5);
  });

  it('is one figure with its caption, without words for it', async () => {
    const { plan } = await planOf(({ page, picture }) => {
      const { page: sheet, write } = page();
      sheet.drawImage(picture, { x: 60, y: 500, width: 200, height: 120 });
      write('Figure 1: The new library', 60, 482, 9);
      PROSE.forEach((line, at) => write(line, 60, 440 - at * 14));
    });
    const [figure] = all(plan, 'Figure');
    assert.equal(figure.alt, '');
    assert.deepEqual(figure.box.map(Math.round), [60, 500, 260, 620]);
    assert.equal(all(plan, 'Caption').length, 1);
  });

  it('puts the bars of a chart and their names into one figure', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 740 - at * 14));
      [40, 90, 65, 120].forEach((height, at) => {
        const x = 80 + at * 50;
        sheet.drawRectangle({ x, y: 400, width: 30, height, color: rgb(0.1, 0.4, 0.8) });
        write(`202${at}`, x + 3, 388, 9);
      });
    });
    const figures = all(plan, 'Figure');
    assert.equal(figures.length, 1);
    assert.match(figures[0].text, /2020.*2023/s);
    assert.equal(plan.children.filter(({ role }) => role === 'P').length, 1);
  });

  it('says that a page nobody has read is a picture, on every page', async () => {
    const { plan } = await planOf(({ page, picture }) => {
      for (let at = 0; at < 4; at += 1) {
        const { page: sheet } = page();
        sheet.drawImage(picture, { x: 0, y: 0, width: 595, height: 842 });
      }
      page();
    });
    const figures = all(plan, 'Figure');
    assert.deepEqual(
      figures.map(({ content }) => content[0].page),
      [0, 1, 2, 3]
    );
    assert.ok(figures.every(({ alt, content }) => alt === '' && content[0].keys.length));
    assert.deepEqual(
      plan.pages.map(({ reasons }) => reasons),
      [['scanned'], ['scanned'], ['scanned'], ['scanned'], []]
    );
  });
});

describe('text that only looks repeated', () => {
  it('keeps the same line at the foot of two pages of many', async () => {
    const { plan } = await planOf(({ page }) => {
      for (let number = 0; number < 6; number += 1) {
        const { write } = page();
        PROSE.forEach((line, at) => write(`${number} ${line}`, 60, 700 - at * 14));
        if (number === 2 || number === 3) write('Persons for each year of age', 200, 50);
      }
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.equal(text.match(/Persons for each year of age/g).length, 2);
  });
});

describe('links, fields and languages', () => {
  it('puts links and fields where they are read', async () => {
    const { plan } = await planOf(({ doc, page, plain }) => {
      const { page: sheet, write } = page();
      const left = 60 + plain.widthOfTextAtSize('Read more on ', 11);
      const right = left + plain.widthOfTextAtSize('www.example.org', 11);
      write('Read more on www.example.org today.', 60, 700);
      const link = doc.context.register(
        doc.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [left, 697, right, 711],
          Border: [0, 0, 0],
          A: { S: 'URI', URI: PDFString.of('https://www.example.org') }
        })
      );
      sheet.node.set(PDFName.of('Annots'), doc.context.obj([link]));
      write('First name', 60, 650);
      const field = doc.getForm().createTextField('first');
      field.addToPage(sheet, { x: 130, y: 645, width: 150, height: 18 });
      write('Please sign on the last page.', 60, 600);
    });
    const [link] = all(plan, 'Link');
    assert.match(wordsOf(link), /www\.example\.org/);
    assert.ok(link.content.some(({ annotation }) => annotation !== undefined));
    const [field] = all(plan, 'Form');
    assert.equal(field.label, 'First name');
    const roles = flat(plan.children).filter(({ role }) => role === 'Link' || role === 'Form');
    assert.deepEqual(
      roles.map(({ role }) => role),
      ['Link', 'Form']
    );
  });

  it('names the language of the file and of a paragraph in another one', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      const german = [
        'Das Rathaus ist von Montag bis Freitag geöffnet und für alle da,',
        'die einen Antrag stellen oder sich über die Stadt informieren wollen.',
        'Bitte bringen Sie für den Antrag einen gültigen Ausweis mit.'
      ];
      german.forEach((line, at) => write(line, 60, 740 - at * 14));
      german.forEach((line, at) => write(line, 60, 670 - at * 14));
      PROSE.forEach((line, at) => write(line, 60, 600 - at * 14));
    });
    assert.equal(plan.language, 'de-DE');
    assert.deepEqual(
      plan.children.map(({ lang }) => Boolean(lang)),
      [false, false, true]
    );
  });
});

describe('every letter', () => {
  it('belongs to one node, also when a text object holds several cells', async () => {
    const { plan, pages } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 700, widths: [100, 100, 100], height: 20, rows: 4 });
      // One text for the whole row.
      const row = ['aaa', 'bbb', 'ccc'].join(' '.repeat(28));
      for (let at = 0; at < 4; at += 1) write(row, 65, 686 - at * 20);
    });
    const owners = new Map();
    for (const { content = [] } of flat(plan.children)) {
      for (const { page, keys = [], from = 0, to = Infinity } of content) {
        for (const key of keys) {
          let at = 0;
          for (const { code, text } of pages[page].characters) {
            if (text.key !== key) continue;
            if (code > 32 && at >= from && at < to) {
              const place = `${key}/${at}`;
              owners.set(place, (owners.get(place) || 0) + 1);
            }
            at += 1;
          }
        }
      }
    }
    assert.equal(owners.size, 36);
    assert.ok([...owners.values()].every(count => count === 1));
    assert.equal(plan.stats.lost, 0);
    assert.deepEqual(wordsOf(all(plan, 'TR')[1]), 'aaa bbb ccc');
  });
});
