// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the accessibility repair reads from the pages of a PDF: order, headings,
 * lists, tables, contents, notes, pictures, and what is left out.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { degrees, PDFDocument, PDFName, PDFString, rgb, StandardFonts } from 'pdf-lib';
import { openPdf, readDocument } from '../services/documents/accessibility/engine/readDocument.js';
import {
  addTo,
  leastOf,
  mostOf
} from '../services/documents/accessibility/engine/structure/glyphs.js';
import { isTorn } from '../services/documents/accessibility/engine/structure/labels.js';
import {
  declaredLanguage,
  mainLanguage
} from '../services/documents/accessibility/engine/structure/language.js';
import { arrangeFields } from '../services/documents/accessibility/engine/arrangeFields.js';
import { normalizePlan } from '../services/documents/accessibility/engine/normalizePlan.js';
import { planStructure } from '../services/documents/accessibility/engine/planStructure.js';
import { silentLines } from '../services/documents/accessibility/engine/silentText.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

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

const reasonsOf = ({ pages }) => pages.flatMap(({ reasons }) => reasons);
const labelsOf = plan => all(plan, 'Form').map(({ label }) => label);

/** Text fields `[name, x, y, width, height]` on a page. */
const drawFields = (doc, sheet, fields) =>
  fields.forEach(([name, x, y, width, height]) =>
    doc.getForm().createTextField(name).addToPage(sheet, { x, y, width, height })
  );

describe('doubt about the order', () => {
  it('has none when the file draws the right column first', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (const x of [320, 50]) {
        for (let line = 0; line < 30; line += 1) {
          write(`${x} ${line} runs on to the end of the column`, x, 760 - line * 14);
        }
      }
    });
    assert.deepEqual(reasonsOf(plan), []);
    const text = plan.children.map(wordsOf).join(' ');
    assert.ok(text.indexOf('50 29') < text.indexOf('320 0'));
  });

  it('is there when the file goes back and forth between two columns', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (const [x, from] of [
        [320, 0],
        [50, 0],
        [320, 10],
        [50, 10],
        [320, 20],
        [50, 20]
      ]) {
        for (let line = from; line < from + 10; line += 1) {
          write(`and ${x} ${line} runs on to the end of the column`, x, 760 - line * 14);
        }
      }
    });
    assert.deepEqual(reasonsOf(plan), ['unsure-order']);
  });

  it('is there when the halves of a form are read as rows but written in blocks', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (const from of [0, 5, 10]) {
        for (const x of [320, 50]) {
          for (let line = from; line < from + 5; line += 1) {
            write(`Flat ${x} ${line}`, x, 760 - line * 20);
          }
        }
      }
    });
    assert.deepEqual(reasonsOf(plan), ['unsure-order']);
  });

  it('is there when names stand here and there as on a map', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (let at = 0; at < 16; at += 1) {
        write(`Place ${'abcdefghijklmnop'[at]}`, 50 + ((at * 173) % 440), 780 - at * 43, 9);
      }
    });
    assert.deepEqual(reasonsOf(plan), ['unsure-order']);
  });

  it('is there when boxes to tick are read away from their words', () => {
    const box = at => ({ form: { index: at } });
    const word = (at, form) => ({ char: 'x', tells: form });
    const boxes = [1, 2, 3, 4, 5, 6].map(box);
    const words = boxes.map(({ form }, at) => word(at, form));
    const block = drawn => ({ kind: 'text', lines: [{ drawn }] });
    assert.equal(isTorn([block(boxes), block(words)]), true);
    assert.equal(isTorn(boxes.map((own, at) => block([own, words[at]]))), false);
  });
});

describe('labels and what belongs to them', () => {
  it('reads each name with its own lines', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      ['Office:', 'Hours:', 'Address:'].forEach((name, at) => {
        write(name, 60, 740 - at * 60);
        write(`Answer ${at} begins here and has`, 200, 740 - at * 60);
        write(`a second line below ${at}`, 200, 726 - at * 60);
      });
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.match(text, /Office:.*Answer 0.*below 0.*Hours:.*Answer 1.*below 1.*Address:/);
  });

  it('does not cut a sentence of one column at a gap that runs over both', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      // The right column has a list on a ground that reaches into the gap between the columns.
      sheet.drawRectangle({ x: 303, y: 500, width: 250, height: 90, color: rgb(0.9, 0.9, 0.9) });
      for (let line = 0; line < 30; line += 1) {
        write(`left ${line} and the sentence runs on without an`, 60, 760 - line * 14);
      }
      for (let line = 0; line < 11; line += 1) {
        write(`right ${line} and the sentence runs on without`, 310, 760 - line * 14);
      }
      for (let line = 0; line < 5; line += 1)
        write(`entry ${line} of the list`, 330, 570 - line * 14);
      for (let line = 0; line < 8; line += 1) {
        write(`after ${line} and the sentence runs on without`, 310, 480 - line * 14);
      }
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.ok(text.indexOf('left 29') < text.indexOf('right 0'));
  });
});

describe('names of form fields', () => {
  it('takes the words below a field when that is where the form has them', async () => {
    const { plan } = await planOf(({ doc, page }) => {
      const { page: sheet, write } = page();
      write('Account holder', 60, 735);
      ['Family name', 'Street and number', 'Name of the bank'].forEach((name, at) => {
        drawFields(doc, sheet, [[`f${at}`, 60, 700 - at * 40, 250, 18]]);
        write(name, 61, 690 - at * 40, 8);
      });
    });
    assert.deepEqual(labelsOf(plan), ['Family name', 'Street and number', 'Name of the bank']);
  });

  it('names a field in a table by its column and row', async () => {
    const { plan } = await planOf(({ doc, page, bold }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 700, widths: [140, 100, 100], height: 30, rows: 4 });
      ['Measure', 'Depth', 'Value'].forEach((name, at) =>
        write(name, [65, 205, 305][at], 682, 11, bold)
      );
      ['Roof', 'Wall', 'Floor'].forEach((name, at) => {
        write(name, 65, 652 - at * 30);
        drawFields(doc, sheet, [
          [`d${at}`, 203, 643 - at * 30, 94, 24],
          [`v${at}`, 303, 643 - at * 30, 94, 24]
        ]);
      });
    });
    assert.deepEqual(labelsOf(plan).slice(0, 4), [
      'Depth, Roof',
      'Value, Roof',
      'Depth, Wall',
      'Value, Wall'
    ]);
    assert.deepEqual(reasonsOf(plan), []);
  });

  it('counts the fields that share the words below them', async () => {
    const { plan } = await planOf(({ doc, page }) => {
      const { page: sheet, write } = page();
      const parts = [0, 1, 2, 3].map(at => [`part${at}`, 60 + at * 40, 700, 40, 18]);
      drawFields(doc, sheet, parts);
      write('Number of the account to pay to', 61, 690, 8);
    });
    assert.deepEqual(
      labelsOf(plan),
      [1, 2, 3, 4].map(at => `Number of the account to pay to (${at}/4)`)
    );
  });

  it('has no name for a field with nothing but a number beside it', async () => {
    const { plan } = await planOf(({ doc, page }) => {
      const { page: sheet, write } = page();
      write('1.', 60, 700);
      drawFields(doc, sheet, [['x', 80, 695, 200, 18]]);
    });
    assert.deepEqual(labelsOf(plan), [undefined]);
  });
});

describe('heads and doubt in tables', () => {
  /** The table of ROWS in plain letters, cut as `widths` says. */
  const drawRows = (rows, widths) =>
    planOf(({ page }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 700, widths, height: 20, rows: rows.length });
      rows.forEach((row, at) => {
        let x = 65;
        row.forEach((text, column) => {
          write(text, x, 686 - at * 20);
          x += widths[column] ?? 60;
        });
      });
    });

  it('takes the sign and the text of an entry as the name of its price', async () => {
    const { plan } = await drawRows(
      [
        ['a)', 'for a small bin', '11,00'],
        ['b)', 'for a large bin', '22,00'],
        ['c)', 'for a container', '33,00']
      ],
      [30, 160, 80]
    );
    for (const row of all(plan, 'TR')) {
      assert.deepEqual(
        row.children.map(({ role }) => role),
        ['TH', 'TH', 'TD']
      );
    }
  });

  it('takes years as the names of rows', async () => {
    const { plan } = await drawRows(
      ['1950', '1970', '1990', '2010'].map((year, at) => [year, `${at + 3}1.000`]),
      [80, 100]
    );
    assert.ok(all(plan, 'TR').every(({ children }) => children[0].role === 'TH'));
  });

  it('takes names in plain letters over rows of numbers as heads', async () => {
    const { plan } = await drawRows(
      [
        ['Town', 'People', 'Area'],
        ['Northam', '1.111', '10,1'],
        ['Southam', '2.222', '20,2'],
        ['Westham', '3.333', '30,3']
      ],
      [100, 80, 80]
    );
    const [first] = all(plan, 'TR');
    assert.ok(first.children.every(({ role }) => role === 'TH'));
    assert.deepEqual(reasonsOf(plan), []);
  });

  it('is unsure about tables right below each other', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      // One table for a reader: a white strip parts its lines.
      for (const [top, widths] of [
        [700, [100, 100, 100]],
        [634, [150, 150]]
      ]) {
        drawGrid(sheet, { x: 60, top, widths, height: 20, rows: 3 });
        for (let row = 0; row < 3; row += 1) {
          widths.forEach((width, at) =>
            write(`Part ${row} ${at}`, 65 + at * width, top - 14 - row * 20)
          );
        }
      }
    });
    assert.ok(reasonsOf(plan).includes('unsure-table'), JSON.stringify(outline(plan)));
  });

  it('keeps the last row of a table at the foot of the page', async () => {
    const { plan } = await planOf(({ page }) => {
      for (let sheet = 0; sheet < 3; sheet += 1) {
        const { write } = page();
        for (let row = 0; row < 48; row += 1) {
          write(`Street ${row}`, 60, 760 - row * 15);
          [0, 1, 2].forEach(at => write(`${sheet}${row},${at}`, 220 + at * 90, 760 - row * 15));
        }
      }
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.equal(text.match(/Street 47/g)?.length, 3);
  });

  it('parts cells that hold the numbers of two columns', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 700, widths: [100, 200], height: 20, rows: 5 });
      for (let row = 0; row < 5; row += 1) {
        write(row ? `Town ${row}` : 'Name', 65, 686 - row * 20);
        write(row ? `${row}1.111` : '2024', 170, 686 - row * 20);
        write(row ? `${row}2.222` : '2025', 290, 686 - row * 20);
      }
    });
    assert.deepEqual(reasonsOf(plan), []);
    const row = all(plan, 'TR')[2].children.map(wordsOf);
    assert.deepEqual(row, ['Town 2', '21.111', '22.222']);
  });
});

describe('signs', () => {
  it('knows sources in square brackets as a list', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (let at = 1; at < 4; at += 1) {
        write(`[${at}]`, 60, 740 - at * 14);
        write(`A. Author, Title of the book ${at}`, 82, 740 - at * 14);
      }
    });
    assert.equal(all(plan, 'LI').length, 3);
  });

  it('knows a larger sign before a text as the sign of an entry', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (let at = 0; at < 4; at += 1) {
        write('•', 60, 738 - at * 40, 20);
        write('an entry that needs two lines to say', 82, 740 - at * 40);
        write('what has to be done by the office', 82, 726 - at * 40);
      }
    });
    assert.equal(all(plan, 'LI').length, 4);
  });

  it('does not nest the entries of the next column', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (const x of [60, 320]) {
        for (let at = 0; at < 6; at += 1) {
          write('•', x, 740 - at * 28);
          write('an entry that needs two lines to say', x + 16, 740 - at * 28);
          write('what has to be done by the office', x + 16, 727 - at * 28);
        }
      }
    });
    const [list, ...others] = all(plan, 'L');
    assert.equal(others.length, 0);
    assert.equal(list.children.length, 12);
  });

  it('puts an accent that is drawn over its letter into the letter', async () => {
    const { plan } = await planOf(({ page, plain }) => {
      const { write } = page();
      write('O', 60, 700);
      write('¨', 60 + (plain.widthOfTextAtSize('O', 11) - 3.6) / 2, 702);
      write('kobilanz', 60 + plain.widthOfTextAtSize('O', 11), 700);
    });
    assert.equal(wordsOf(plan.children[0]), 'Ökobilanz');
  });
});

describe('side headings and values at the edge', () => {
  const inOrder = (plan, words) => {
    const text = plan.children.map(wordsOf).join(' ');
    const places = words.map(word => text.indexOf(word));
    assert.ok(
      places.every((place, at) => place >= 0 && (!at || place > places[at - 1])),
      `${words} in: ${text}`
    );
  };

  for (const [side, heading, body] of [
    ['left', 50, 200],
    ['right', 470, 60]
  ]) {
    it(`reads a heading in the ${side} margin with the text beside it`, async () => {
      const { plan } = await planOf(({ page, bold }) => {
        const { write } = page();
        ['Opening', 'Fees', 'Contact'].forEach((name, part) => {
          write(name, heading, 760 - part * 110, 11, bold);
          PROSE.forEach((line, at) =>
            write(at ? line : `Part${part} ${line}`, body, 760 - part * 110 - at * 14)
          );
        });
      });
      const own = ['Opening', 'Fees', 'Contact'];
      const text = plan.children.map(wordsOf).join(' ');
      own.forEach((name, part) => {
        const next = part < 2 ? text.indexOf(`Part${part + 1}`) : Infinity;
        assert.ok(text.indexOf(name) < next, `${name} in: ${text}`);
      });
      if (side === 'left') inOrder(plan, ['Opening', 'Part0', 'Fees', 'Part1', 'Contact', 'Part2']);
    });
  }

  it('reads a price at the right edge with its line', async () => {
    const { plan } = await planOf(({ page, plain }) => {
      const { write } = page();
      const prices = ['3,50 €', '12,00 €', '7,25 €'];
      ['Swimming for one hour', 'Swimming for a day', 'Hire of a towel'].forEach((name, at) => {
        write(name, 60, 740 - at * 40);
        write(prices[at], 520 - plain.widthOfTextAtSize(prices[at], 11), 740 - at * 40);
      });
    });
    inOrder(plan, ['for one hour', '3,50', 'for a day', '12,00', 'of a towel', '7,25']);
  });

  it('does not take the minus of an amount for the sign of an entry', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      write('- 3.000 €', 60, 740);
      write('- 4.500 €', 60, 720);
    });
    assert.equal(all(plan, 'LI').length, 0);
  });
});

describe('what a page shows without letters', () => {
  it('has a figure and a doubt for a line of text that is a picture', async () => {
    const { plan } = await planOf(({ page, picture }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 740 - at * 14));
      sheet.drawImage(picture, { x: 60, y: 666, width: 260, height: 12 });
      PROSE.forEach((line, at) => write(line, 60, 652 - at * 14));
    });
    assert.equal(all(plan, 'Figure').length, 1);
    assert.deepEqual(reasonsOf(plan), ['unsure-order']);
  });

  it('keeps the picture over a page with hardly a word, and calls it scanned beside scans', async () => {
    const { plan } = await planOf(({ page, picture }) => {
      for (const stamp of [null, 'Published on 3 May']) {
        const { page: sheet, write } = page();
        sheet.drawImage(picture, { x: 0, y: 0, width: 595, height: 842 });
        if (stamp) write(stamp, 60, 400);
      }
    });
    assert.equal(all(plan, 'Figure').length, 2);
    assert.deepEqual(
      plan.pages.map(({ reasons }) => reasons),
      [['scanned'], ['scanned']]
    );
  });

  describe('a scan in strips', () => {
    const STAMP = 'City archive, received on 3 May, file 12 of the building office';
    const reasonsFor = async draw => (await planOf(draw)).plan.pages[0].reasons;
    /** Strips as a scanner cuts them: each as long as the words in it, some lines empty. */
    const strips = (sheet, picture, { lengths, height = 24, count = 26, x = 60 }) => {
      for (let at = 0; at < count; at += 1) {
        if (at % 7 === 6) continue;
        const width = lengths[at % lengths.length];
        sheet.drawImage(picture, { x, y: 760 - at * height, width, height: height - 1 });
      }
    };

    it('is a scan, also with a stamp in letters on it', async () => {
      for (const stamp of [null, STAMP]) {
        const reasons = await reasonsFor(({ page, picture }) => {
          const { page: sheet, write } = page();
          strips(sheet, picture, { lengths: [470, 300, 420, 180] });
          if (stamp) write(stamp, 60, 40, 9);
        });
        assert.ok(reasons.includes('scanned'), String(stamp));
      }
    });

    it('is not a page with a few photos and little text', async () => {
      const reasons = await reasonsFor(({ page, picture }) => {
        const { page: sheet, write } = page();
        for (let at = 0; at < 8; at += 1)
          sheet.drawImage(picture, {
            x: 60 + (at % 2) * 250,
            y: 600 - Math.floor(at / 2) * 170,
            width: 230,
            height: 150
          });
        write('Pictures of the summer party', 60, 780, 16);
      });
      assert.ok(!reasons.includes('scanned'));
    });

    it('is not a photo in strips over a page with little text', async () => {
      const reasons = await reasonsFor(({ page, picture }) => {
        const { page: sheet, write } = page();
        strips(sheet, picture, { lengths: [475], count: 20 });
        write('The new town hall seen from the market', 60, 200, 16);
      });
      assert.ok(!reasons.includes('scanned'));
    });

    it('is not a list with a small banner over each part', async () => {
      const reasons = await reasonsFor(({ page, picture }) => {
        const { page: sheet, write } = page();
        [300, 200, 420, 260, 380, 150].forEach((width, at) => {
          sheet.drawImage(picture, { x: 60, y: 740 - at * 110, width, height: 24 });
          write(`Part ${at + 1} of the programme`, 60, 715 - at * 110);
        });
      });
      assert.ok(!reasons.includes('scanned'));
    });

    it('is not a page of text with strips on it', async () => {
      const reasons = await reasonsFor(({ page, picture }) => {
        const { page: sheet, write } = page();
        strips(sheet, picture, { lengths: [470, 300, 420, 180] });
        for (let at = 0; at < 10; at += 1) write(PROSE[at % 5], 60, 120 - at * 10, 8);
      });
      assert.ok(!reasons.includes('scanned'));
    });
  });

  it('reads white words that lie below the picture of a page', async () => {
    const { plan } = await planOf(({ page, picture, plain }) => {
      for (let sheet = 0; sheet < 3; sheet += 1) {
        const { page: own } = page();
        PROSE.forEach((line, at) =>
          own.drawText(line, {
            x: 60,
            y: 540 - at * 14,
            size: 11,
            font: plain,
            color: rgb(1, 1, 1)
          })
        );
        own.drawImage(picture, { x: 30, y: 60, width: 500, height: 740 });
      }
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.equal(text.match(/The office is open/g)?.length, 3);
  });

  it('reads upright white words on a dark ground', async () => {
    const { plan } = await planOf(({ page, plain }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 740 - at * 14));
      sheet.drawRectangle({ x: 500, y: 0, width: 95, height: 842, color: rgb(0.2, 0.3, 0.4) });
      sheet.drawText('Yearbook', {
        x: 550,
        y: 300,
        size: 30,
        font: plain,
        color: rgb(1, 1, 1),
        rotate: degrees(90)
      });
    });
    assert.match(plan.children.map(wordsOf).join(' '), /Yearbook/);
  });

  it('leaves in large pictures at one place of many pages', async () => {
    const { plan } = await planOf(({ page, picture }) => {
      for (let at = 0; at < 4; at += 1) {
        const { page: sheet, write } = page();
        write(`Photo ${'abcd'[at]} of the town`, 60, 780);
        sheet.drawImage(picture, { x: 60, y: 200, width: 470, height: 500 });
      }
    });
    assert.equal(all(plan, 'Figure').length, 4);
  });
});

describe('the place of notes and sources', () => {
  it('reads the notes of the first column after the text of the second', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (let at = 0; at < 12; at += 1) {
        write(`Left ${at} runs on to the end of its column`, 50, 700 - at * 14);
        write(`right ${at} runs on to the end of its column`, 320, 700 - at * 14);
      }
      write('7 See the report of the year before.', 50, 60, 8);
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.ok(text.indexOf('See the report') > text.indexOf('right 11'), text);
  });

  it('keeps the source below a chart when other pages have the same one', async () => {
    const { plan } = await planOf(({ page }) => {
      for (let sheet = 0; sheet < 4; sheet += 1) {
        const { write } = page();
        for (let at = 0; at < 47; at += 1) {
          write(`Line ${'abcd'[sheet]}${at} says something else on every page`, 60, 760 - at * 14);
        }
        write('Source: register of the town', 60, 101);
        write('Statistics of the town', 60, 40);
      }
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.equal(text.match(/Source: register/g)?.length, 4);
    assert.equal(text.match(/Statistics of the town/g)?.length, 1);
  });
});

describe('wide tables', () => {
  const inGrid = (rows, widths, isBold = () => false) =>
    planOf(({ page, plain, bold }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 40, top: 740, widths, height: 20, rows: rows.length });
      rows.forEach((row, at) => {
        let x = 45;
        row.forEach((text, column) => {
          if (text) write(text, x, 726 - at * 20, 9, isBold(at) ? bold : plain);
          x += widths[column];
        });
      });
    });
  const headsOf = plan =>
    all(plan, 'TH')
      .filter(({ scope }) => scope === 'Column')
      .map(wordsOf);

  it('takes spans of years as heads and not as values', async () => {
    const { plan } = await inGrid(
      [
        ['Town', '2019/20', '2020/21', '2021/22'],
        ['North', '12', '14', '18'],
        ['South', '22', '24', '28'],
        ['West', '32', '34', '38']
      ],
      [100, 80, 80, 80]
    );
    assert.deepEqual(headsOf(plan), ['Town', '2019/20', '2020/21', '2021/22']);
    assert.deepEqual(reasonsOf(plan), []);
  });

  it('is unsure about columns of numbers without a head', async () => {
    const { plan } = await inGrid(
      Array.from({ length: 5 }, (_, at) => ['North', 'South', 'West', 'East', 'Hill'][at]).map(
        (name, at) => [name, `${at + 11}`, `${at + 31}`, `${at + 51}`, `${at + 71}`]
      ),
      [100, 80, 80, 80, 80]
    );
    assert.deepEqual(reasonsOf(plan), ['unsure-table']);
  });

  it('knows the head on the next page by most of its words', async () => {
    const head = ['Town', 'Homes', 'Flats', 'Rooms', 'People 1)'];
    const { plan } = await planOf(({ page, bold, plain }) => {
      for (let part = 0; part < 2; part += 1) {
        const { page: sheet, write } = page();
        drawGrid(sheet, { x: 40, top: 760, widths: [90, 90, 90, 90, 90], height: 20, rows: 30 });
        for (let row = 0; row < 30; row += 1) {
          head.forEach((name, at) => {
            const own = part ? name.replace('1)', '2)') : name;
            const value = at ? `${part}${row}${at}` : `Town ${part}${row}`;
            write(row ? value : own, 45 + at * 90, 746 - row * 20, 9, row ? plain : bold);
          });
        }
      }
    });
    assert.equal(all(plan, 'Table').length, 1);
    assert.equal(headsOf(plan).length, 5);
    assert.doesNotMatch(wordsOf(all(plan, 'Table')[0]), /2\)/);
  });
});

describe('what is no heading, and what is one', () => {
  const headingsOf = plan =>
    plan.children.filter(({ role }) => /^H/.test(role)).map(({ text }) => text);
  /** Bold lines of the usual size, each above a text. */
  const above = titles =>
    planOf(({ page, bold }) => {
      const { write } = page();
      titles.forEach((title, at) => {
        write(title, 60, 760 - at * 130, 11, bold);
        PROSE.forEach((line, no) => write(line, 60, 740 - at * 130 - no * 14));
      });
    });

  it('takes places with a date, times and volumes as text', async () => {
    const { plan } = await above([
      'Opening hours',
      'Musterstadt, den 03.04.2031',
      '9 bis 18 Uhr',
      'Do 14. Mai 2031, Rathaus',
      'Jahrgang 2031'
    ]);
    assert.deepEqual(headingsOf(plan), ['Opening hours']);
  });

  it('takes two sentences in bold letters as text', async () => {
    const { plan } = await above([
      'Opening hours',
      'The hall will be closed all summer. Visitors use the old one instead'
    ]);
    assert.deepEqual(headingsOf(plan), ['Opening hours']);
  });

  it('knows bold words after a plain number as a heading', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      ['Applications', 'Payment', 'Appeals'].forEach((title, at) => {
        write(`${at + 1}`, 60, 760 - at * 200);
        write(title, 90, 760 - at * 200, 11, bold);
        PROSE.forEach((line, no) => write(line, 90, 740 - at * 200 - no * 14));
        PROSE.forEach((line, no) => write(line, 90, 655 - at * 200 - no * 14));
      });
    });
    assert.deepEqual(headingsOf(plan), ['1 Applications', '2 Payment', '3 Appeals']);
  });
});

describe('titles of tables', () => {
  it('puts a title row before the table and keeps the real heads', async () => {
    const { plan } = await planOf(({ page, plain, bold }) => {
      const { page: sheet, write } = page();
      const box = { x: 60, y: 700, width: 320, height: 20, borderWidth: 0.7 };
      sheet.drawRectangle({ ...box, borderColor: rgb(0, 0, 0) });
      drawGrid(sheet, { x: 60, top: 700, widths: [120, 100, 100], height: 20, rows: 4 });
      write('People and homes in the districts', 65, 706, 11, bold);
      ROWS.forEach((row, at) =>
        row.forEach((text, column) =>
          write(text, [65, 185, 285][column], 686 - at * 20, 11, at ? plain : bold)
        )
      );
    });
    const heads = all(plan, 'TH').filter(({ scope }) => scope === 'Column');
    assert.deepEqual(heads.map(wordsOf), ROWS[0]);
    assert.deepEqual(all(plan, 'Caption').map(wordsOf), ['People and homes in the districts']);
    assert.equal(all(plan, 'TR').length, 4);
  });

  it('does not take one more row for the head', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 700, widths: [120, 120, 120], height: 20, rows: 4 });
      for (let row = 0; row < 4; row += 1) {
        [`Office ${row + 3}`, `Floor ${row + 1}`, ['Red', 'Green', 'Blue', 'White'][row]].forEach(
          (text, at) => write(text, 65 + at * 120, 686 - row * 20)
        );
      }
    });
    assert.equal(all(plan, 'TD').length, 12);
    assert.equal(all(plan, 'TH').length, 0);
  });

  it('closes a table without lines at its sides', async () => {
    const { plan } = await planOf(({ page, plain, bold }) => {
      const { page: sheet, write } = page();
      for (let row = 0; row <= 4; row += 1) {
        const y = 700 - row * 20;
        sheet.drawLine({ start: { x: 60, y }, end: { x: 380, y }, thickness: 0.7 });
      }
      for (const x of [180, 280]) {
        sheet.drawLine({ start: { x, y: 700 }, end: { x, y: 620 }, thickness: 0.7 });
      }
      ROWS.forEach((row, at) =>
        row.forEach((text, column) =>
          write(text, [65, 185, 285][column], 686 - at * 20, 11, at ? plain : bold)
        )
      );
    });
    assert.equal(all(plan, 'TR').length, 4);
    assert.equal(all(plan, 'TH').length + all(plan, 'TD').length, 12);
  });

  it('finds the head above the first line when only rows have a line below them', async () => {
    const rows = [['Household', 'Level one', 'Level two', 'Level three']].concat(
      [1, 2, 3, 4].map(at => [`${at} persons`, `1.${at}10 €`, `1.${at}90 €`, `2.${at}70 €`])
    );
    const { plan } = await planOf(({ page, plain, bold }) => {
      const { page: sheet, write } = page();
      write('The table shows the limits of the income for each month.', 60, 740);
      rows.forEach((row, at) => {
        const y = 690 - at * 26;
        row.forEach((text, column) => write(text, 65 + column * 115, y, 10.5, at ? plain : bold));
        for (let column = 0; column < 4; column += 1) {
          const x = 60 + column * 115;
          sheet.drawLine({
            start: { x, y: y - 9 },
            end: { x: x + 115, y: y - 9 },
            thickness: 0.7
          });
        }
      });
    });
    const heads = all(plan, 'TH').filter(({ scope }) => scope === 'Column');
    assert.deepEqual(heads.map(wordsOf), rows[0]);
    assert.deepEqual(plan.pages[0].reasons, []);
  });

  it('joins the number of a figure with the title in the same line', async () => {
    const { plan } = await planOf(({ page, plain, bold }) => {
      const { page: sheet, write } = page();
      write('Tab. 4.3', 60, 715, 11, bold);
      write('Homes in the districts', 130, 715, 11, bold);
      drawGrid(sheet, { x: 60, top: 700, widths: [120, 100, 100], height: 20, rows: 4 });
      ROWS.forEach((row, at) =>
        row.forEach((text, column) =>
          write(text, [65, 185, 285][column], 686 - at * 20, 11, at ? plain : bold)
        )
      );
    });
    assert.deepEqual(all(plan, 'Caption').map(wordsOf), ['Tab. 4.3 Homes in the districts']);
  });
});

describe('names beside their texts', () => {
  it('reads names and addresses line by line, also when the values start small', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      const names = ['Street', 'Town', 'Phone', 'Mail', 'Homepage'];
      const values = [
        'Example Road 92 b',
        '99999 Exampletown',
        '0000 - 11 22 33 000',
        'office-of-the-example@example.org',
        'www.office-of-the-example.example'
      ];
      // Drawn column by column.
      names.forEach((name, at) => write(name, 60, 700 - at * 22));
      values.forEach((value, at) => write(value, 170, 700 - at * 22));
    });
    const text = plan.children.map(wordsOf).join(' ');
    assert.match(text, /Street Example Road 92 b Town 99999/);
    assert.match(text, /Mail office-of-the-example@example\.org Homepage www/);
  });
});

describe('pictures at one place of many pages', () => {
  /** A large picture below the text of three pages. */
  const onPages = count =>
    planOf(({ page, picture }) => {
      for (let at = 0; at < count; at += 1) {
        const { page: sheet, write } = page();
        PROSE.forEach((line, no) => write(line, 60, 760 - no * 14));
        sheet.drawImage(picture, { x: 60, y: 200, width: 460, height: 380 });
        write(`Photo ${at}: example`, 70, 210, 7);
      }
    });

  it('keeps them when hardly anything is written on them', async () => {
    const { plan } = await onPages(4);
    assert.equal(all(plan, 'Figure').length, 4);
  });

  it('has a figure for a field of many points', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, no) => write(line, 60, 760 - no * 14));
      for (let at = 0; at < 900; at += 1) {
        const [x, y] = [100 + ((at * 37) % 300), 300 + ((at * 53) % 290)];
        sheet.drawCircle({ x, y, size: 1.4, color: rgb(0.2, 0.3, 0.7) });
      }
    });
    assert.equal(all(plan, 'Figure').length, 1);
  });
});

describe('dates and lists', () => {
  it('does not take a day for the number of an entry', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      ['17. Mai 2031', '18. Mai 2031', '19. Mai 2031'].forEach((day, at) => {
        write(day, 60, 740 - at * 60);
        write('Concert in the old hall', 60, 726 - at * 60);
      });
    });
    assert.equal(all(plan, 'LI').length, 0);
  });

  it('keeps a text between two entries with the first one', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      write('1.', 60, 740);
      write('The rental contract.', 80, 740);
      write('Copies are not enough here.', 86, 705);
      write('2.', 60, 670);
      write('The last three bills.', 80, 670);
    });
    const lists = all(plan, 'L');
    assert.equal(lists.length, 1);
    assert.equal(lists[0].children.length, 2);
    assert.match(wordsOf(lists[0].children[0]), /Copies/);
  });
});

describe('very many shapes', () => {
  it('takes lists that are too long for the arguments of one call', () => {
    const many = Array.from({ length: 400000 }, (_, at) => at);
    const list = [];
    addTo(list, many);
    assert.equal(list.length, many.length);
    assert.deepEqual([leastOf(many), mostOf(many)], [0, 399999]);
    assert.deepEqual([leastOf([]), mostOf([])], [Infinity, -Infinity]);
  });
});

describe('text on a large drawing', () => {
  /** Curves all over a page, as behind a poster or in a map. */
  const drawGround = sheet => {
    for (let at = 0; at < 60; at += 1) {
      const [x, y] = [40 + ((at * 83) % 420), 80 + ((at * 131) % 600)];
      sheet.drawSvgPath('M 0 0 C 30 40 60 -40 95 20', {
        x,
        y: y + 40,
        borderColor: rgb(0.6, 0.7, 0.8),
        borderWidth: 1
      });
    }
  };
  const inFigures = plan => all(plan, 'Figure').map(wordsOf).join(' ');
  const outside = plan =>
    flat(plan.children)
      .filter(({ role, text }) => role !== 'Figure' && text)
      .map(({ text }) => text)
      .join(' ');

  it('stays text, with its short lines and lists', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      drawGround(sheet);
      write('Opening hours', 60, 700, 14, bold);
      PROSE.forEach((line, no) => write(line, 60, 680 - no * 14));
      write('What we offer', 60, 580, 14, bold);
      ['Advice', 'Printed forms', 'Help with letters', 'Copies'].forEach((line, no) =>
        write(line, 60, 560 - no * 30)
      );
      PROSE.forEach((line, no) => write(line, 60, 400 - no * 14));
    });
    const text = outside(plan);
    for (const word of ['Opening', 'website', 'Advice', 'Printed forms', 'Help', 'Copies']) {
      assert.ok(text.includes(word), word);
    }
    assert.doesNotMatch(inFigures(plan), /office|Advice|forms/);
  });

  it('is part of a map when it is a name in it', async () => {
    const names = [
      ['Northfield', 90, 610],
      ['Oakham', 310, 540],
      ['Millbrook', 205, 455],
      ['Easton', 412, 380],
      ['Lowbridge', 133, 300]
    ];
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      drawGround(sheet);
      write('Districts of the town', 60, 790, 16);
      for (const [name, x, y] of names) write(name, x, y, 8);
    });
    const text = inFigures(plan);
    for (const [name] of names) assert.ok(text.includes(name), name);
    assert.match(outside(plan), /Districts/);
  });
});

describe('what looks like a chart and is none', () => {
  it('has a table for cells with coloured grounds of their own', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, no) => write(line, 60, 780 - no * 14));
      const xs = [60, 160, 260, 360];
      [40, 16, 16, 16, 16, 16, 16, 16].reduce((top, height, row) => {
        xs.forEach((x, column) => {
          const shade = row === 0 ? 0.8 : row % 2 ? 0.95 : 0.88;
          sheet.drawRectangle({
            x,
            y: top - height,
            width: 88,
            height,
            color: rgb(shade, shade, shade)
          });
          const head = ['Place', 'Before', 'After', 'Change'][column];
          write(row ? (column ? `${row}${column}7` : `Site ${row}`) : head, x + 5, top - 12, 9);
        });
        return top - height;
      }, 680);
    });
    assert.equal(all(plan, 'Figure').length, 0);
    assert.match(plan.children.map(wordsOf).join(' '), /Site 1 117 127 137/);
  });

  it('has no figure for boxes to tick', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      for (let row = 0; row < 14; row += 1) {
        for (let column = 0; column < 5; column += 1) {
          const [x, y] = [300 + column * 15, 650 - row * 14];
          const stroke = (dx, dy, width, height) =>
            sheet.drawRectangle({ x: x + dx, y: y + dy, width, height, color: rgb(0, 0, 0) });
          stroke(0, 0, 10, 0.7);
          stroke(0, 10, 10, 0.7);
          stroke(0, 0, 0.7, 10);
          stroke(10, 0, 0.7, 10);
        }
        write(`Reason number ${row + 1}`, 60, 651 - row * 14, 9);
      }
      ['yes', 'no', 'why', 'if', 'or'].forEach((word, column) =>
        write(word, 298 + column * 15, 666, 6)
      );
    });
    assert.equal(all(plan, 'Figure').length, 0);
    assert.match(plan.children.map(wordsOf).join(' '), /yes/);
  });
});

describe('the language of a text', () => {
  const TEXTS = {
    de: 'Der Antrag ist bei der Gemeinde zu stellen. Die Frist beginnt mit dem Tag, an dem die Änderung eintritt. Wir helfen Ihnen gern und sind auch am Abend für Sie da.',
    en: 'The form has to be sent to the office before the end of the month. You can also bring it in person, and we will help you with all of your questions.',
    fr: "Le formulaire doit être envoyé à la mairie avant la fin du mois. Vous pouvez aussi l'apporter vous-même, et nous sommes là pour répondre à vos questions.",
    cs: 'Formulář je třeba zaslat na úřad do konce měsíce. Můžete ho také přinést osobně, pokud je to pro vás snazší, a my vám s ním pomůžeme, když bude třeba.',
    pl: 'Formularz należy wysłać do urzędu przed końcem miesiąca. Można go również przynieść osobiście, jeśli tak jest łatwiej, a my pomożemy przy jego wypełnieniu.'
  };

  for (const [language, text] of Object.entries(TEXTS)) {
    it(`knows ${language}, and keeps to it against a wrong name in the file`, () => {
      assert.equal(mainLanguage(text), language);
      assert.equal(mainLanguage(text.split(/(?<=[.,])/)[0]), language);
      assert.equal(declaredLanguage(language, text), language);
      assert.equal(declaredLanguage(language === 'de' ? 'en-US' : 'de-DE', text), null);
    });
  }

  it('does not take single letters and numbers for words', () => {
    const table = 'Anlage 3 a 12 s 14 v 15 k 16 z 17 o 18 a 19 s 20 Summe Größe Länge v s z k a';
    assert.equal(mainLanguage(table), null);
    assert.equal(declaredLanguage('de-DE', table), 'de-DE');
    const bill =
      'Rechnung vom 12.03. a 4,50 s 7,20 v z k o a s Zahlbar bis zum 30.04. ohne Abzug. Bitte auf das Konto unten.';
    assert.equal(mainLanguage(bill), 'de');
    assert.equal(mainLanguage('12 13 14 15 a b c d 7 8 9'), null);
  });

  it('believes a name that is one, also of a near language', () => {
    assert.equal(declaredLanguage('de_AT', TEXTS.de), 'de-AT');
    assert.equal(declaredLanguage('sk', TEXTS.cs), 'sk');
    for (const value of ['', 'x', 'german', 'und', 'mul', null]) {
      assert.equal(declaredLanguage(value, TEXTS.de), null);
    }
  });

  it('is the one the file declares when the text says little', async () => {
    const draw = ({ doc, page }) => {
      doc.setLanguage('fr-CA');
      page().write('Plan 4 a 12 s 13 v 14', 60, 700);
    };
    assert.equal((await planOf(draw)).plan.language, 'fr-CA');
    assert.equal((await planOf(draw, { language: 'pl-PL' })).plan.language, 'pl-PL');
  });
});

const rowsOf = plan =>
  all(plan, 'TR').map(({ children }) => children.map(cell => `${cell.role} ${wordsOf(cell)}`));

describe('rows and columns of a table that lie close together', () => {
  const NAMES = ['North', 'Old town', 'River side', 'Hill', 'Harbour', 'West end'];

  it('parts rows of words that no line parts', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: own, write } = page();
      for (const y of [703, 684, 606])
        own.drawLine({ start: { x: 55, y }, end: { x: 480, y }, thickness: 0.6 });
      for (const x of [55, 220, 380, 480])
        own.drawLine({ start: { x, y: 606 }, end: { x, y: 703 }, thickness: 0.6 });
      ['District', 'Office', 'Open'].forEach((text, at) =>
        write(text, [60, 240, 400][at], 690, 10, bold)
      );
      NAMES.forEach((name, at) => {
        write(name, 60, 672 - at * 12, 10);
        write(`Room ${at + 3}, house B`, 240, 672 - at * 12, 10);
        write('on Monday', 400, 672 - at * 12, 10);
      });
    });
    const rows = rowsOf(plan);
    assert.equal(rows.length, 7);
    assert.deepEqual(rows[2], ['TH Old town', 'TD Room 4, house B', 'TD on Monday']);
  });

  it('takes names on a ground of their own as the first column', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: own, write } = page();
      own.drawRectangle({ x: 55, y: 600, width: 120, height: 82, color: rgb(0.9, 0.9, 0.8) });
      ['District', '2019', '2020'].forEach((text, at) =>
        write(text, [60, 280, 380][at], 690, 10, bold)
      );
      NAMES.forEach((name, at) => write(name, 60, 672 - at * 12, 10));
      NAMES.forEach((_, at) => {
        write(String(1200 + at * 37), 280, 672 - at * 12, 10);
        write(String(1900 + at * 31), 380, 672 - at * 12, 10);
      });
    });
    assert.deepEqual(rowsOf(plan)[3], ['TH River side', 'TD 1274', 'TD 1962']);
  });

  it('keeps amounts apart below a head that reaches over the gap between them', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      write('Value at the end of', 268, 704, 10);
      write('2019', 280, 690, 10);
      write('2020', 318, 690, 10);
      NAMES.forEach((name, at) => {
        write(name, 60, 672 - at * 14, 10);
        write(`${12 + at}.200`, 280, 672 - at * 14, 10);
        write(`${15 + at}.900`, 318, 672 - at * 14, 10);
      });
    });
    const rows = rowsOf(plan);
    assert.deepEqual(rows.at(-1).slice(-2), ['TD 17.200', 'TD 20.900']);
    assert.ok(rows.some(row => row.includes('TH 2019') && row.includes('TH 2020')));
  });

  it('keeps the lines of a name with their values between coloured stripes', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: own, write } = page();
      ['Code', 'Name', 'Amount', 'Share'].forEach((text, at) =>
        write(text, [60, 140, 380, 460][at], 712, 10, bold)
      );
      for (let at = 0; at < 6; at += 1) {
        const y = 680 - at * 30;
        if (at % 2 === 0)
          own.drawRectangle({ x: 55, y: y - 4, width: 460, height: 30, color: rgb(0.9, 0.9, 1) });
        write(`15${at}2`, 60, y + 8, 10);
        write('Packages made of paper and of', 140, y + 14, 10);
        write('board that were collected', 140, y + 2, 10);
        write(`${3 + at}.417`, 380, y + 8, 10);
        write(`${11 + at},5`, 460, y + 8, 10);
      }
    });
    const rows = rowsOf(plan).filter(row => row.some(text => /417/.test(text)));
    assert.equal(rows.length, 6);
    for (const row of rows) assert.match(row[1], /Packages.*collected/);
  });

  it('takes a first row of bold values for no head', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      const draw = (texts, y, font) =>
        texts.forEach((text, at) => write(text, [60, 280, 360, 440][at], y, 10, font));
      draw(['Item', '30.06.2031', '30.06.2032', '30.06.2033'], 700);
      draw(['Persons in all', '75.091', '80.775', '84.347'], 672, bold);
      NAMES.slice(0, 5).forEach((name, at) =>
        draw([name, `${37 + at}.543`, `${41 + at}.814`, `${43 + at}.985`], 656 - at * 16)
      );
    });
    const row = rowsOf(plan).find(([name]) => /Persons/.test(name));
    assert.deepEqual(
      row.slice(1).map(text => text.slice(0, 2)),
      ['TD', 'TD', 'TD']
    );
  });
});

describe('tables read by recognition', () => {
  const planOfTable = async (missing, isRecognised) => {
    const made = await planOf(({ page, bold }) => {
      const { write } = page();
      ['Item', '2031', '2032', '2033'].forEach((text, at) =>
        write(text, [60, 280, 360, 440][at], 700, 10, bold)
      );
      for (let row = 0; row < 6; row += 1) {
        write(`Name ${'abcdef'[row]} of a row`, 60, 680 - row * 16, 10);
        for (let at = 0; at < 3; at += 1) {
          if (row === 3 && at === missing) continue;
          write(`${row + 3}.${at + 1}45`, [280, 360, 440][at], 680 - row * 16, 10);
        }
      }
    });
    return planStructure(
      made.pages.map(own => ({ ...own, isRead: isRecognised })),
      {}
    ).pages[0].reasons;
  };

  it('has a person look at a row that lacks a value', async () => {
    assert.ok((await planOfTable(1, true)).includes('unsure-table'));
    assert.ok(!(await planOfTable(-1, true)).includes('unsure-table'));
    // In a file that was written so, the cell is empty.
    assert.ok(!(await planOfTable(1, false)).includes('unsure-table'));
  });
});

describe('dates and pages beside a text', () => {
  const EVENTS = [
    ['1954', 'The first school opens in the old mill, with two teachers', 'and forty children.'],
    ['1961', 'A new road is built.'],
    ['1972', 'The town and four villages become one, which the council', 'decides after a debate.'],
    ['1989', 'The harbour is closed for good.']
  ];
  const drawEvents = write => {
    const years = [];
    let y = 700;
    for (const [year, ...lines] of EVENTS) {
      years.push([year, y]);
      lines.forEach((line, at) => write(line, 130, y - at * 13));
      y -= lines.length * 13 + 5;
    }
    for (const [year, at] of years) write(year, 60, at);
  };

  it('puts each year before its event, also when the file has all years last', async () => {
    const { plan } = await planOf(({ page }) => drawEvents(page().write));
    assert.deepEqual(
      outline(plan),
      EVENTS.map(texts => `P ${texts.join(' ')}`)
    );
  });

  it('reads two times of an agenda as one', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      ['Arrival', 'Welcome by the mayor', 'Talks in three groups', 'Break'].forEach((text, at) => {
        write(`${9 + at}.00 - ${9 + at}.30`, 60, 700 - at * 15);
        write(text, 190, 700 - at * 15);
      });
    });
    assert.equal(all(plan, 'Table').length, 0);
    assert.equal(outline(plan)[1], 'P 10.00 - 10.30 Welcome by the mayor');
  });

  it('puts page numbers in a block of their own to the entries of the contents', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      write('Contents', 60, 780, 16, bold);
      const entries = ['Introduction', 'Aims of the plan', 'The town today', 'Costs', 'Annex'];
      entries.forEach((text, at) => write(`${at + 1} ${text}`, 60, 740 - at * 16));
      entries.forEach((_, at) => write(String(3 + at * 4), 520, 736 - at * 16));
    });
    assert.deepEqual(all(plan, 'TOCI').map(wordsOf).slice(1, 3), [
      '2 Aims of the plan 7',
      '3 The town today 11'
    ]);
  });

  it('puts the lines of a long entry of the contents together', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      write('Contents', 60, 780, 16, bold);
      ['Introduction', 'Aims of the plan', 'The town today', 'Costs'].forEach((text, at) => {
        write(`${at + 1} ${text}`, 60, 740 - at * 34);
        write('and what follows from it', 60, 728 - at * 34);
        write(String(3 + at * 4), 520, 728 - at * 34);
      });
    });
    const entries = all(plan, 'TOCI').map(wordsOf);
    assert.equal(entries.length, 4);
    assert.equal(entries[1], '2 Aims of the plan and what follows from it 7');
  });

  it('keeps contents with close numbers out of the tables', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      write('Contents', 60, 780, 16, bold);
      for (let at = 0; at < 9; at += 1) {
        write(`${at + 1} Chapter about the town`, 60, 740 - at * 16);
        write(`${10 + at * 3} - ${12 + at * 3}`, 420, 740 - at * 16);
      }
    });
    assert.equal(all(plan, 'Table').length, 0);
  });

  it('reads a note in the margin before the paragraph it stands beside', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      const lines = [];
      for (let part = 0; part < 4; part += 1) {
        for (let at = 0; at < 8; at += 1) {
          const text = at === 7 ? 'and that is all.' : PROSE[(part + at) % 4];
          lines.push([at ? text : `Part ${part} ${text}`, 210, 740 - (part * 8 + at) * 14, 11]);
        }
        lines.push([`Note ${part} on`, 60, 740 - (part * 8 + 3) * 14, 9]);
        lines.push(['the office', 60, 740 - (part * 8 + 4) * 14, 9]);
      }
      lines.sort((a, b) => b[2] - a[2] || a[1] - b[1]);
      for (const line of lines) write(...line);
    });
    const text = outline(plan).join(' ');
    const places = [0, 1, 2, 3].flatMap(part => [
      text.indexOf(`Note ${part} on the office`),
      text.indexOf(`Part ${part}`)
    ]);
    assert.ok(places.every((place, at) => place >= 0 && (!at || place > places[at - 1])));
  });
});

describe('rows, groups and heads that no line parts', () => {
  const MEASURES = [
    [
      ['Noise'],
      ['Windows are kept shut during the', 'work and only quiet tools are used'],
      ['Office']
    ],
    [['Dust'], ['The ground is kept wet when it is', 'dry'], ['Builder']],
    [
      ['Waste'],
      ['What can be used again is sorted', 'on the site and brought', 'to the yard'],
      ['Owner']
    ],
    [['Water'], ['Pipes are checked'], ['Works']],
    [['Traffic'], ['Lorries come only between seven', 'and nine'], ['Police', 'and office']]
  ];
  const PLACES = [60, 150, 400];
  const rowsOf = plan =>
    all(plan, 'TR').map(({ children }) => children.map(cell => wordsOf(cell).trim()));

  /** Names, measures and people, from the top; `rule` draws between them. */
  const drawMeasures = ({ page, bold }, { gap, isMiddle, rule }) => {
    const { page: sheet, write } = page();
    ['Topic', 'Measure', 'Who'].forEach((text, at) => write(text, PLACES[at], 760, 10, bold));
    let y = 742;
    rule?.(sheet, 755);
    for (const row of MEASURES) {
      const high = Math.max(...row.map(({ length }) => length));
      row.forEach((lines, at) => {
        const start = isMiddle ? y - (high - lines.length) * 6 : y;
        lines.forEach((line, no) => write(line, PLACES[at], start - no * 12, 10));
      });
      y -= high * 12 + gap;
      rule?.(sheet, y + 9 + gap / 2);
    }
    return { sheet, end: y + 8 };
  };
  const line = (sheet, x, y, x2, y2 = y) =>
    sheet.drawLine({ start: { x, y }, end: { x: x2, y: y2 }, thickness: 0.6 });
  const assertMeasures = plan => {
    const rows = rowsOf(plan);
    assert.equal(rows.length, 6);
    assert.deepEqual(rows[0], ['Topic', 'Measure', 'Who']);
    assert.deepEqual(rows[5], [
      'Traffic',
      'Lorries come only between seven and nine',
      'Police and office'
    ]);
    assert.equal(all(plan, 'TH').filter(({ scope }) => scope === 'Column').length, 3);
  };

  it('has the head above the first line, and one row for all between two lines', async () => {
    const { plan } = await planOf(tools =>
      drawMeasures(tools, {
        gap: 4,
        isMiddle: true,
        rule: (sheet, y) => line(sheet, 55, y, 500)
      })
    );
    assertMeasures(plan);
  });

  it('parts rows between upright lines by the names in the first column', async () => {
    for (const gap of [0, 8]) {
      const { plan } = await planOf(tools => {
        const { sheet, end } = drawMeasures(tools, { gap });
        for (const x of [55, 140, 390, 500]) line(sheet, x, 772, x, end);
        for (const y of [772, 755, end]) line(sheet, 55, y, 500);
      });
      assertMeasures(plan);
    }
  });

  it('parts groups of rows in one frame, with a name over two lines', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      const lines = [772, 754];
      ['Item', '2031', '2032'].forEach((text, at) =>
        write(text, [60, 280, 360][at], 760, 10, bold)
      );
      let y = 740;
      let count = 2;
      for (const group of [
        ['Persons in all'],
        ['of these:', 'men', 'women'],
        ['Grants to towns']
      ]) {
        for (const name of group) {
          write(name, 60, y, 10);
          if (!name.endsWith(':')) {
            count += 1;
            [280, 360].forEach((x, at) => write(`${count}.${at + 1}45`, x, y, 10));
          }
          y -= 13;
        }
        lines.push(y + 9);
        y -= 5;
      }
      for (const at of lines) line(sheet, 55, at, 420);
      for (const x of [55, 260, 340, 420]) line(sheet, x, 772, x, lines.at(-1));
    });
    assert.deepEqual(rowsOf(plan).slice(1), [
      ['Persons in all', '3.145', '3.245'],
      ['of these:', '', ''],
      ['men', '4.145', '4.245'],
      ['women', '5.145', '5.245'],
      ['Grants to towns', '6.145', '6.245']
    ]);
  });

  it('takes a cell for one row when each line of its text has a ground of its own', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      const ground = rgb(0.85, 0.85, 0.85);
      const fill = (x, y, width, height, color) =>
        sheet.drawRectangle({ x, y, width, height, color });
      const cells = [
        ['Aim', PROSE.slice(0, 5)],
        ['State', ['done']],
        ['Costs', ['9.000 a year', 'and more later']]
      ];
      let y = 740;
      cells.forEach(([name, lines], row) => {
        const color = row % 2 ? rgb(0.95, 0.95, 0.95) : ground;
        const height = lines.length * 14 + 6;
        fill(55, y - height, 120, height, color);
        fill(176, y - height, 320, height, color);
        // The ground of the cell again, line by line.
        fill(60, y - 17, 110, 14, color);
        lines.forEach((_, at) => fill(181, y - 17 - at * 14, 310, 14, color));
        write(name, 62, y - 13, 10);
        lines.forEach((text, at) => write(text, 183, y - 13 - at * 14, 10));
        y -= height;
      });
    });
    assert.deepEqual(rowsOf(plan), [
      ['Aim', PROSE.join(' ')],
      ['State', 'done'],
      ['Costs', '9.000 a year and more later']
    ]);
  });

  it('parts columns before the amounts, not within them', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      ['Item', 'Sum', 'Plan', 'Is'].forEach((text, at) =>
        write(text, [60, 285, 375, 465][at], 760, 10, bold)
      );
      ['Roads', 'Parks', 'Schools', 'In all'].forEach((name, row) => {
        write(name, 60, 738 - row * 14, 10);
        // Longer than the names of their columns, which stand over their ends.
        [262, 352, 442].forEach((x, at) =>
          write(`${row + 1}.03${at}.10${row}`, x, 738 - row * 14, 10)
        );
      });
      for (const y of [772, 754, 688]) line(sheet, 55, y, 490);
    });
    assert.deepEqual(rowsOf(plan).at(-1), ['In all', '4.030.103', '4.031.103', '4.032.103']);
    assert.deepEqual(rowsOf(plan)[0], ['Item', 'Sum', 'Plan', 'Is']);
  });

  it('puts one name over all rows it stands beside', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      ['Reason', 'Who', '2031', '2032'].forEach((text, at) =>
        write(text, [60, 200, 280, 360][at], 760, 10, bold)
      );
      [
        ['To help other', 'people in the town'],
        ['To meet others', 'and to talk']
      ].forEach((name, group) => {
        const top = 738 - group * 48;
        name.forEach((text, at) => write(text, 60, top - at * 13, 10));
        ['Women', 'Men', 'All'].forEach((who, at) => {
          write(who, 200, top - at * 13, 10);
          [280, 360].forEach((x, no) =>
            write(`${20 + group * 7 + at * 3 + no}`, x, top - at * 13, 10)
          );
        });
      });
      for (const y of [772, 754, 706, 658]) line(sheet, 55, y, 420);
      for (const x of [55, 190, 260, 340, 420]) line(sheet, x, 772, x, 658);
    });
    const name = flat(plan.children).find(node => node.rowSpan === 3);
    assert.equal(wordsOf(name), 'To help other people in the town');
    assert.deepEqual(rowsOf(plan)[2], ['Men', '23', '24']);
  });

  it('spreads a year over the columns it stands for', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      write('2031', 285, 760, 9, bold);
      write('2032', 425, 760, 9, bold);
      ['Plan', 'Is', 'Plan', 'Is'].forEach((text, at) => write(text, 250 + at * 70, 748, 9, bold));
      line(sheet, 55, 743, 500);
      NAMES_OF_ROWS.forEach((text, row) => {
        write(text, 60, 730 - row * 14, 9);
        for (let at = 0; at < 4; at += 1)
          write(`${(row + 2) * (at + 3)}.${100 + row * 7 + at}`, 245 + at * 70, 730 - row * 14, 9);
      });
      line(sheet, 55, 650, 500);
    });
    const years = all(plan, 'TH').filter(node => /^203/.test(wordsOf(node)));
    assert.deepEqual(
      years.map(({ colSpan }) => colSpan),
      [2, 2]
    );
    assert.ok(rowsOf(plan)[0].slice(1).join() === '2031,2032');
  });

  const NAMES_OF_ROWS = [
    'Schools',
    'Roads',
    'Parks and gardens',
    'Water works',
    'Housing',
    'Other'
  ];
});

describe('two columns', () => {
  const ENTRIES = ['Our town', 'Schools', 'Parks', 'Roads', 'Water', 'Sports', 'Music', 'Waste'];

  it('reads contents in two columns one after the other', async () => {
    for (const isByRow of [false, true]) {
      const { plan } = await planOf(({ page, bold }) => {
        const { write } = page();
        write('Contents', 60, 790, 16, bold);
        const entries = ENTRIES.map((text, at) => ({ text, at, y: 750 - (at % 4) * 18 }));
        if (isByRow) entries.sort((a, b) => b.y - a.y || a.at - b.at);
        for (const { text, at, y } of entries) {
          const x = at < 4 ? 60 : 320;
          write(text, x, y, 10);
          write(String(3 + at * 2), x + 210, y, 10);
        }
      });
      assert.deepEqual(
        all(plan, 'TOCI').map(wordsOf),
        ENTRIES.map((text, at) => `${text} ${3 + at * 2}`)
      );
      assert.equal(all(plan, 'Table').length, 0);
    }
  });

  it('reads each item of an agenda with its text, however the file goes on', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      const texts = [PROSE.slice(0, 2), ['Any other business'], PROSE.slice(2, 5), ['The end']];
      const tops = [740, 700, 672, 616];
      texts.forEach((_, at) => write(`Item ${at + 1}`, 60, tops[at]));
      texts.forEach((lines, at) =>
        lines.forEach((text, no) => write(text, 130, tops[at] - no * 14))
      );
    });
    const text = plan.children.map(wordsOf).join(' ');
    const places = ['Item 1', 'The office', 'Item 2', 'Any other', 'Item 3', 'because'].map(own =>
      text.indexOf(own)
    );
    assert.ok(places.every((place, at) => place >= 0 && (!at || place > places[at - 1])));
  });

  it('reads the end of a longer left column before the right one', async () => {
    const part = (no, count) =>
      Array.from({ length: count }, (_, at) => {
        if (!at) return `Part ${no} tells what the town has done in`;
        return at === count - 1 ? `and this is the end of part ${no}.` : PROSE[at % 5].slice(0, 38);
      });
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      const lines = [];
      const draw = (parts, x) => {
        let y = 750;
        for (const [no, count] of parts) {
          for (const text of part(no, count)) {
            lines.push([text, x, y, 10]);
            y -= 12;
          }
          y -= 8;
        }
        return y;
      };
      const end = draw(
        [
          [1, 8],
          [2, 8],
          [3, 10]
        ],
        60
      );
      draw(
        [
          [4, 7],
          [5, 6]
        ],
        310
      );
      // Drawn line by line over both columns.
      lines.sort((a, b) => b[2] - a[2] || a[1] - b[1]);
      for (const own of lines) write(...own);
      PROSE.slice(0, 3).forEach((text, at) => write(`${text} ${text}`, 60, end - 12 - at * 12, 9));
    });
    const text = outline(plan).join(' ');
    const places = [1, 2, 3, 4, 5].flatMap(no => [
      text.indexOf(`Part ${no} tells`),
      text.indexOf(`the end of part ${no}`)
    ]);
    assert.ok(places.every((place, at) => place >= 0 && (!at || place > places[at - 1])));
  });
});

describe('notes close to the text', () => {
  /** Notes flush with a narrow gap beside a text, drawn line by line. */
  const planOfNotes = isRight =>
    planOf(({ page, plain }) => {
      const { write } = page();
      const lines = [];
      const start = isRight ? 60 : 180;
      const wide = plain.widthOfTextAtSize(PROSE[2], 11);
      for (let part = 0; part < 4; part += 1) {
        const top = 740 - part * 120;
        for (let at = 0; at < 7; at += 1) {
          const text = at === 6 ? 'and that is all.' : PROSE[(part + at) % 5];
          const own = at ? text : `Part ${part} ${text}`.slice(0, 50);
          const x = isRight && at < 6 ? start + wide - plain.widthOfTextAtSize(own, 11) : start;
          lines.push([own, x, top - at * 14, 11]);
        }
        [`Note ${part} on`, 'the office'].forEach((text, at) => {
          const x = isRight ? start + wide + 7 : start - 7 - plain.widthOfTextAtSize(text, 9);
          lines.push([text, x, top - at * 12, 9]);
        });
      }
      lines.sort((a, b) => b[2] - a[2] || a[1] - b[1]);
      for (const line of lines) write(...line);
    });

  it('keeps them out of the lines beside them', async () => {
    for (const isRight of [false, true]) {
      const { plan } = await planOfNotes(isRight);
      const texts = outline(plan);
      for (let part = 0; part < 4; part += 1)
        assert.ok(texts.includes(`P Note ${part} on the office`), `${isRight} ${part}`);
    }
  });

  it('takes the numbers of paragraphs for no notes', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (let part = 0; part < 4; part += 1) {
        write(`(${part + 1})`, 60, 740 - part * 90);
        for (let at = 0; at < 5; at += 1) write(PROSE[at], 82, 740 - part * 90 - at * 14);
      }
    });
    assert.equal(all(plan, 'LI').length + all(plan, 'P').length >= 4, true);
    assert.match(plan.children.map(wordsOf).join(' '), /^\(1\) The office.*\(2\) The office/);
  });
});

/** Rows of texts at the given places, each `step` below the one before. */
const writeRows = (write, rows, places, top, step = 16, size = 10, font) =>
  rows.forEach((row, no) =>
    row.forEach((text, at) => text && write(text, places[at], top - no * step, size, font))
  );

describe('names and numbers that were read wrongly', () => {
  const rowTexts = plan =>
    all(plan, 'TR').map(({ children }) => children.map(cell => wordsOf(cell).trim()));

  it('reads letters set apart as words', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      let x = 60;
      for (const char of 'GARTEN FEST') {
        if (char !== ' ') sheet.drawText(char, { x, y: 740, size: 18, font: bold });
        x += (char === ' ' ? 0 : bold.widthOfTextAtSize(char, 18)) + (char === ' ' ? 9 : 4);
      }
      PROSE.forEach((line, at) => write(line, 60, 700 - at * 14));
    });
    const [heading] = plan.children;
    assert.equal(heading.role, 'H1');
    assert.equal(heading.actualText ?? wordsOf(heading), 'GARTEN FEST');
  });

  it('keeps the raised digit of a unit in the short line below a picture', async () => {
    const { plan } = await planOf(({ page, plain, picture }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 760 - at * 14));
      sheet.drawImage(picture, { x: 60, y: 402, width: 200, height: 200 });
      write('80 m', 60, 400);
      write('2', 60.3 + plain.widthOfTextAtSize('80 m', 11), 404, 10);
    });
    assert.match(outline(plan).at(-1), /80 m ?2$/);
  });

  it('takes a numbered text between headings as one, but no statement and no answers', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      ['2.1 Paths', '2.2 Trees', '2.3 Benches', '2.4 Lamps'].forEach((text, part) => {
        write(text, 60, 760 - part * 110, 11, part === 2 ? undefined : bold);
        PROSE.forEach((line, at) => write(line, 60, 742 - part * 110 - at * 14));
      });
      write('I have read the rules', 60, 300, 11, bold);
      PROSE.forEach((line, at) => write(line, 60, 282 - at * 14));
    });
    const headings = flat(plan.children).filter(({ role }) => /^H\d/.test(role));
    assert.deepEqual(headings.map(wordsOf), ['2.1 Paths', '2.2 Trees', '2.3 Benches', '2.4 Lamps']);
  });

  it('takes the name of an agenda as a heading in any look', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      PROSE.forEach((line, at) => write(line, 60, 760 - at * 14));
      write('Agenda:', 60, 660);
      PROSE.forEach((line, at) => write(line, 60, 630 - at * 14));
    });
    assert.ok(outline(plan).includes('H1 Agenda:'));
  });

  it('keeps a heading over two lines together', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      write('Election of the board in 2031', 60, 760, 13, bold);
      write('Results of the vote in all parts of the town of Musterstadt', 60, 744, 13, bold);
      PROSE.forEach((line, at) => write(line, 60, 715 - at * 14));
    });
    assert.equal(
      outline(plan)[0],
      'H1 Election of the board in 2031 Results of the vote in all parts of the town of Musterstadt'
    );
  });

  it('gives one unit below the names to all columns', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      const places = [60, 220, 300, 380, 460];
      writeRows(write, [['Kind', 'North', 'South', 'East', 'West']], places, 700, 16, 10, bold);
      write('[EUR]', 340, 686, 10, bold);
      writeRows(
        write,
        ['Paper', 'Glass', 'Metal', 'Wood'].map((name, no) => [
          name,
          `${12 + no},4`,
          `${31 + no},5`,
          `${47 + no},1`,
          `${58 + no},9`
        ]),
        places,
        666
      );
    });
    const unit = flat(plan.children).find(({ role, colSpan }) => role === 'TH' && colSpan === 4);
    assert.equal(wordsOf(unit).trim(), '[EUR]');
  });

  it('reads the rows of a table whose body was drawn as one box', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      const widths = [160, 80, 80, 80];
      drawGrid(sheet, { x: 60, top: 760, widths, height: 20, rows: 1 });
      drawGrid(sheet, { x: 60, top: 740, widths: [400], height: 180, rows: 1 });
      const places = [66, 240, 320, 400];
      writeRows(write, [['Group', 'Yes', 'No', 'All']], places, 746, 16, 10, bold);
      write('Age of the persons', 200, 720);
      const rows = ['up to 20', 'up to 40', 'up to 60', 'older'].map((name, no) => [
        name,
        `${20 + no}`,
        `${50 + no}`,
        `${70 + 2 * no}`
      ]);
      writeRows(write, rows, places, 700);
    });
    const rows = rowTexts(plan);
    assert.deepEqual(rows[1], ['Age of the persons']);
    assert.deepEqual(rows[2], ['up to 20', '20', '50', '70']);
    assert.equal(rows.length, 6);
    assert.deepEqual(reasonsOf(plan), []);
  });

  it('keeps a numbered table with one wide column', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 760, widths: [30, 370, 70], height: 80, rows: 4 });
      for (let no = 0; no < 4; no += 1) {
        const top = 746 - no * 80;
        write(`1.${no + 1}`, 64, top);
        PROSE.forEach((line, at) => write(`${line} and`, 96, top - at * 14));
        write(`${no + 3},50`, 470, top);
      }
    });
    const rows = rowTexts(plan);
    assert.equal(rows.length, 4);
    assert.ok(rows.every(row => row.length === 3));
  });

  it('parts two tables with a heading between them', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      const places = [60, 260, 340, 420];
      const names = ['Men', 'Women', 'Children', 'Guests'];
      const body = names.map((name, no) => [name, `${100 + no}`, `${200 + no}`, `${300 + no}`]);
      writeRows(write, [['Persons', '2031', '2032', '2033']], places, 740, 16, 10, bold);
      writeRows(write, body, places, 724);
      write('Out of work', 60, 652, 10, bold);
      writeRows(write, [['Persons', '2030', '2031', '2032']], places, 636, 16, 10, bold);
      writeRows(write, body, places, 620);
    });
    assert.equal(all(plan, 'Table').length, 2);
    assert.ok(outline(plan).some(text => /^(H\d|P|Caption) Out of work$/.test(text)));
  });

  it('marks a table whose cells hold headings of the page', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      drawGrid(sheet, { x: 60, top: 760, widths: [100, 320, 70], height: 180, rows: 4 });
      ['Office', 'Rules', 'State'].forEach((name, at) =>
        write(name, [66, 166, 490][at], 740, 10, bold)
      );
      ['First', 'Second', 'Third'].forEach((name, no) => {
        const top = 560 - no * 180;
        write(name, 66, top);
        write('open', 490, top);
        PROSE.slice(0, 3).forEach((line, at) => write(line, 166, top - at * 13, 10));
        write('A heading', 166, top - 62, 14, bold);
        PROSE.slice(0, 3).forEach((line, at) => write(line, 166, top - 84 - at * 13, 10));
      });
    });
    assert.equal(all(plan, 'Table').length, 1);
    assert.ok(reasonsOf(plan).includes('unsure-table'));
  });

  it('says the names of the bars of a chart with the chart, also when they are drawn twice', async () => {
    const names = [
      'North',
      'Old town',
      'River side',
      'Hill',
      'Harbour',
      'West end',
      'Upper fields'
    ];
    const { plan } = await planOf(({ page, plain }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 780 - at * 14));
      for (let time = 0; time < 2; time += 1)
        names.forEach((name, at) =>
          write(name, 156 - plain.widthOfTextAtSize(name, 9), 640 - at * 20, 9)
        );
      names.forEach((_, at) => {
        const width = 300 - at * 31;
        sheet.drawRectangle({
          x: 160,
          y: 636 - at * 20,
          width,
          height: 14,
          color: rgb(0.3, 0.6, 0.8)
        });
        write(`${90 - at * 9},${at + 1}`, 165 + width, 640 - at * 20, 9);
      });
    });
    const said = plan.children.filter(({ role }) => role !== 'Figure').map(wordsOf);
    assert.equal(all(plan, 'Figure').length, 1);
    assert.ok(!said.some(text => names.some(name => text.includes(name))), said.join(' | '));
  });

  it('says a sentence that stands on a drawing', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 780 - at * 14));
      for (let at = 0; at < 9; at += 1)
        sheet.drawEllipse({
          x: 120 + at * 30,
          y: 560,
          xScale: 60,
          yScale: 60,
          borderColor: rgb(0.2, 0.4, 0.8),
          borderWidth: 1
        });
      write('"Who is going to pay for that?"', 150, 556, 12);
    });
    const said = flat(plan.children).filter(({ role }) => role !== 'Figure');
    assert.ok(said.some(node => /Who is going to pay/.test(node.text ?? '')));
  });
});

describe('the names of groups of rows', () => {
  const PLACES = [60, 260, 350, 440];
  const HEAD = [['Office', 'Visitors', 'Letters', 'Calls']];
  const rowsFrom = (from, count) =>
    Array.from({ length: count }, (_, at) => [
      `Office ${from + at}`,
      `${120 + from + at}`,
      `${40 + from + at}`,
      `${310 + from + at}`
    ]);
  const grid = (sheet, top, rows, wide = []) => {
    const line = (x1, y1, x2, y2) =>
      sheet.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.7 });
    for (let at = 0; at <= rows; at += 1) line(54, top - at * 18, 534, top - at * 18);
    for (let at = 0; at < rows; at += 1) {
      const places = wide.includes(at) ? [54, 534] : [54, 254, 344, 434, 534];
      for (const x of places) line(x, top - at * 18, x, top - (at + 1) * 18);
    }
  };
  /** The head, `North` with 3 rows and `South` with 3 rows; the second page goes on with South. */
  const draw = ({ page, bold }) => {
    const first = page();
    grid(first.page, 754, 9, [1, 5]);
    writeRows(first.write, HEAD, PLACES, 741, 18, 10, bold);
    first.write('North', 60, 723, 10, bold);
    writeRows(first.write, rowsFrom(1, 3), PLACES, 705, 18);
    first.write('South', 60, 651, 10, bold);
    writeRows(first.write, rowsFrom(4, 3), PLACES, 633, 18);
  };
  const cellOf = (plan, name) =>
    flat(plan.children).find(
      node => ['TD', 'TH'].includes(node.role) && wordsOf(node).trim() === name
    );

  it('says the name of a group with its rows alone, not as the head of the columns', async () => {
    const { plan } = await planOf(draw);
    const [table] = all(plan, 'Table');
    for (const name of ['North', 'South']) {
      const cell = cellOf(plan, name);
      assert.equal(cell.role, 'TH');
      assert.equal(cell.scope, 'Row');
      assert.equal(cell.colSpan, 4);
    }
    const [head, ...bodies] = table.children;
    assert.equal(head.role, 'THead');
    assert.ok(!/North/.test(wordsOf(head)));
    assert.deepEqual(
      bodies.map(body => [body.role, wordsOf(body).split(' ')[0], body.children.length]),
      [
        ['TBody', 'North', 4],
        ['TBody', 'South', 4]
      ]
    );
  });

  it('does not take the sum or the unit of a table for a group', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      grid(sheet, 754, 9, [1, 5]);
      writeRows(write, HEAD, PLACES, 741, 18, 10, bold);
      write('in 1.000 Euro', 60, 723, 10);
      writeRows(write, rowsFrom(1, 3), PLACES, 705, 18);
      write('Total of all offices', 60, 651, 10, bold);
      writeRows(write, rowsFrom(4, 3), PLACES, 633, 18);
    });
    assert.equal(all(plan, 'TBody').length, 1);
  });

  it('gives the names of groups in old tags their place as well', () => {
    let id = 0;
    const node = (role, children, rest = {}) => ({ id: (id += 1), role, children, ...rest });
    const cell = (role, text, rest = {}) => ({
      id: (id += 1),
      role,
      content: [{ page: 0, keys: [`k${id}`] }],
      text,
      ...rest
    });
    const row = (role, texts) =>
      node(
        'TR',
        texts.map(text => cell(role, text))
      );
    const group = text => node('TR', [cell('TH', text, { colSpan: 3 })]);
    const plan = {
      language: 'en-GB',
      title: 'Offices',
      pages: [{ width: 595, height: 842, rotation: 0, confidence: 1, reasons: [] }],
      children: [
        node('Table', [
          row('TH', ['Office', 'Visitors', 'Letters']),
          group('North'),
          row('TD', ['One', '1', '2']),
          group('South'),
          row('TD', ['Two', '3', '4'])
        ])
      ]
    };
    const result = normalizePlan(plan);
    const { children } = result.plan ?? result;
    const [table] = flat(children).filter(({ role }) => role === 'Table');
    assert.deepEqual(
      table.children.map(({ role }) => role),
      ['THead', 'TBody', 'TBody']
    );
    const names = flat([table]).filter(({ colSpan }) => colSpan === 3);
    assert.deepEqual(
      names.map(({ role, scope }) => `${role} ${scope}`),
      ['TH Row', 'TH Row']
    );
  });
});

describe('a drawing beside a table', () => {
  /** A cupboard from the front: level and upright lines, and its measurements. */
  const cupboard = (sheet, write, x, y) => {
    const line = (a, b, c, d) =>
      sheet.drawLine({
        start: { x: x + a, y: y + b },
        end: { x: x + c, y: y + d },
        thickness: 0.6
      });
    for (const up of [0, 50, 110, 160]) {
      line(0, up, 150, up);
      line(153, up, 170, up);
    }
    for (const along of [0, 75, 150]) {
      line(along, 0, along, 160);
      line(along, -3, along, -20);
    }
    line(0, -16, 150, -16);
    line(166, 0, 166, 160);
    write('600', x + 30, y - 13, 8);
    write('600', x + 105, y - 13, 8);
    [22, 78, 132].forEach((up, no) => write(['505', '610', '515'][no], x + 170, y + up, 8));
  };
  const ROWS = [
    ['Type', 'Width', 'Height', 'Weight'],
    ['A 10', '140', '130', '2,4'],
    ['A 12', '150', '135', '2,9'],
    ['A 16', '165', '142', '3,7'],
    ['A 20', '180', '155', '4,8'],
    ['A 24', '200', '170', '6,1']
  ];
  const rowsOf = plan => all(plan, 'TR').map(row => row.children.map(cell => wordsOf(cell).trim()));

  for (const step of [16, 27])
    it(`keeps the measurements out of the rows, ${step} points apart`, async () => {
      const { plan } = await planOf(({ page }) => {
        const { page: sheet, write } = page();
        PROSE.forEach((line, at) => write(line, 60, 800 - at * 14));
        cupboard(sheet, write, 100, 540);
        writeRows(write, ROWS, [334, 394, 454, 514], 690, step);
      });
      assert.equal(all(plan, 'Figure').length, 1);
      assert.deepEqual(rowsOf(plan), ROWS);
      assert.deepEqual(reasonsOf(plan), []);
    });

  it('leaves the first column of a table to the table, however close the drawing is', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 800 - at * 14));
      for (let at = 0; at < 8; at += 1)
        sheet.drawEllipse({
          x: 180,
          y: 610,
          xScale: 20 + at * 9,
          yScale: 20 + at * 9,
          borderColor: rgb(0, 0, 0),
          borderWidth: 0.7
        });
      writeRows(write, ROWS, [272, 332, 392, 452], 670, 18);
    });
    assert.deepEqual(rowsOf(plan), ROWS);
  });
});

describe('words that were blacked out', () => {
  it('are no chart, and the names in the table are read', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      PROSE.forEach((line, at) => write(line, 60, 800 - at * 14));
      drawGrid(sheet, { x: 60, top: 700, widths: [240, 80], height: 18, rows: 9 });
      writeRows(write, [['Voters', '29.990']], [64, 304], 687, 18, 10);
      writeRows(write, [['Name', 'Place']], [64, 304], 669, 18, 10);
      [150, 170, 120, 190, 180, 130].forEach((width, at) => {
        const y = 648 - at * 18;
        sheet.drawRectangle({ x: 64, y, width, height: 13, color: rgb(0.2, 0.2, 0.2) });
        sheet.drawRectangle({ x: 370, y, width: 6, height: 13, color: rgb(0.2, 0.2, 0.2) });
      });
    });
    assert.equal(all(plan, 'Figure').length, 0);
    const [table] = all(plan, 'Table');
    assert.ok(/Voters 29.990 Name Place/.test(wordsOf(table)));
  });
});

describe('questions with boxes to tick', () => {
  const QUESTIONS = [
    [
      'Do you receive money from another office',
      'or have you asked another office for it',
      'within the last twelve months?'
    ],
    ['Do you live with other people in one flat', 'who are older than fifteen years?'],
    ['Have you worked in another country?']
  ];
  const write = (tools, { isField, at, x }) => {
    const { page: sheet, write: put } = tools.page();
    const form = isField && tools.doc.getForm();
    put('Please answer all questions and send the form back within two weeks from today.', 60, 780);
    let y = 740;
    QUESTIONS.forEach((lines, no) => {
      lines.forEach((line, row) =>
        put(row ? line : `${no + 1}. ${line}`, row ? 72 : 60, y - 13 * row, 10)
      );
      const level = y - 13 * (lines.length - 1) * at;
      ['Yes', 'No'].forEach((name, column) => {
        const place = { x: x + column * 60, y: level - 1, width: 9, height: 9 };
        if (isField) form.createCheckBox(`box${no}${name}`).addToPage(sheet, place);
        else sheet.drawRectangle({ ...place, borderWidth: 0.8 });
        put(name, x + 14 + column * 60, level, 10);
      });
      y -= 13 * lines.length + 12;
    });
    put('Signature', 60, y - 30, 10);
  };
  const ORDER =
    /another office\s*or have.*twelve months\?.*Yes.*No.*Do you live.*fifteen years\?.*Yes.*No.*another country\?.*Yes.*No.*Signature/s;

  for (const isField of [true, false])
    for (const [name, at] of [
      ['first', 0],
      ['middle', 0.5],
      ['last', 1]
    ])
      it(`reads the ${isField ? 'fields' : 'drawn boxes'} level with the ${name} line after the question`, async () => {
        for (const x of [310, 264]) {
          const { plan } = await planOf(tools => write(tools, { isField, at, x }));
          assert.match(plan.children.map(wordsOf).join(' '), ORDER);
        }
      });

  it('leaves a numbered question in one piece when the fields are arranged', async () => {
    const { plan, pages } = await planOf(tools => write(tools, { isField: true, at: 0, x: 310 }));
    arrangeFields(plan, pages);
    const roles = flat(plan.children).map(node => node.role);
    assert.ok(roles.indexOf('LBody') < roles.indexOf('Form'));
    assert.equal(all(plan, 'Lbl').length, 2);
  });

  it('leaves a list of boxes beside a text alone', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write: put } = page();
      for (let at = 0; at < 20; at += 1) put(PROSE[at % 5], 50, 760 - at * 14, 10);
      ['passport', 'photo', 'contract', 'letter'].forEach((name, at) => {
        sheet.drawRectangle({ x: 330, y: 752 - at * 31, width: 9, height: 9, borderWidth: 0.8 });
        put(name, 346, 753 - at * 31, 10);
      });
    });
    const said = plan.children.map(wordsOf).join(' ');
    assert.ok(said.lastIndexOf('new website.') < said.indexOf('passport'));
  });

  for (const sign of ['dots', 'small filled squares'])
    it(`reads a text to its end before a list with ${sign} beside it`, async () => {
      const { plan } = await planOf(({ page }) => {
        const { page: sheet, write: put } = page();
        const text = [
          'There is money for people who rent a home and',
          'for people who live in a flat of their own. If',
          'you get it depends on three things: how many',
          'people live with you, how high the income is',
          'and how much you pay for the flat.'
        ];
        const list = [
          'a passport or an identity card',
          'the contract and the last rise of the rent',
          'papers about the income of the last year',
          'a letter of the bank with the rent'
        ];
        put('Who can ask', 60, 760, 14);
        put('What to bring', 320, 760, 14);
        text.forEach((line, at) => put(line, 60, 738 - at * 16, 10));
        list.forEach((line, at) => {
          const y = 738 - at * 16;
          if (sign === 'dots') sheet.drawCircle({ x: 326, y: y + 3.5, size: 1.5 });
          else sheet.drawRectangle({ x: 323, y: y + 1, width: 5.5, height: 5.5 });
          put(line, 336, y, 10);
        });
      });
      assert.match(
        plan.children.map(wordsOf).join(' '),
        /Who can ask.*There is.*for people.*you get.*people live.*and how.*What to bring.*passport.*contract.*papers.*letter/s
      );
    });
});

describe('columns that come close to each other', () => {
  const words = (seed, count) =>
    Array.from({ length: count }, (_, at) => PROSE[(seed + at) % 5].slice(0, 38));
  /** A line that fills its column to the point, as justified text does. */
  const justified = (sheet, font, text, x, y, width, size = 10) => {
    const parts = text.split(' ');
    const own = parts.reduce((sum, part) => sum + font.widthOfTextAtSize(part, size), 0);
    const gap = (width - own) / (parts.length - 1);
    let at = x;
    for (const part of parts) {
      sheet.drawText(part, { x: at, y, size, font });
      at += font.widthOfTextAtSize(part, size) + gap;
    }
  };

  it('reads justified columns with a narrow gap one after the other', async () => {
    const { plan } = await planOf(({ page, plain }) => {
      const { page: sheet } = page();
      words(0, 20).forEach((line, at) =>
        justified(sheet, plain, `L${at} ${line}`, 60, 760 - at * 13, 210)
      );
      words(2, 20).forEach((line, at) =>
        justified(sheet, plain, `R${at} ${line}`, 277.5, 756 - at * 13, 210)
      );
    });
    const said = plan.children.map(wordsOf).join(' ');
    assert.ok(said.indexOf('L19') < said.indexOf('R0'), said.slice(0, 200));
    assert.deepEqual(reasonsOf(plan), []);
  });

  it('reads two columns drawn line by line one after the other, whatever their lines begin with', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      for (let at = 0; at < 24; at += 1) {
        write(`L${at} ${words(at, 1)[0]}`, 60, 760 - at * 13, 10);
        write(`R${at} ${words(at + 2, 1)[0]}`, 320, 760 - at * 13, 10);
      }
    });
    const said = plan.children.map(wordsOf).join(' ');
    assert.ok(said.indexOf('L23') < said.indexOf('R0'), said.slice(0, 200));
  });

  it('reads a quotation set into two columns after them', async () => {
    const { plan } = await planOf(({ page, plain }) => {
      const { page: sheet, write } = page();
      const give = at => (at > 9 && at < 20 ? 70 : 0);
      for (let at = 0; at < 34; at += 1) {
        const [left, right] = [words(at, 1)[0], words(at + 2, 1)[0]];
        const cut = text => (give(at) ? text.slice(0, 24) : text);
        const y = 770 - at * 13;
        justified(sheet, plain, `l${at} ${cut(left)}`, 60, y, 225 - give(at));
        justified(sheet, plain, `r${at} ${cut(right)}`, 305 + give(at), y, 225 - give(at));
      }
      ['We want', 'every visitor', 'to feel at', 'home here'].forEach((line, at) =>
        write(line, 295 - plain.widthOfTextAtSize(line, 17) / 2, 620 - at * 25, 17)
      );
    });
    const said = plan.children.map(wordsOf).join(' ');
    const places = ['l0 ', 'l33', 'r0 ', 'r33', 'We want', 'home here'].map(text =>
      said.indexOf(text)
    );
    assert.deepEqual(
      places,
      [...places].sort((a, b) => a - b)
    );
  });
});

describe('headings of two lines', () => {
  const draw = lines =>
    planOf(({ page, bold }) => {
      const { write } = page();
      write('Report on the year', 60, 780, 22, bold);
      lines.forEach((line, at) => write(line, 60, 730 - at * 24, 13, bold));
      PROSE.forEach((line, at) => write(line, 60, 670 - at * 14));
      PROSE.forEach((line, at) => write(line, 60, 580 - at * 14));
    });

  it('are one heading when the first line does not end the title', async () => {
    for (const lines of [
      ['A visit to the new office', 'in the middle of the old town'],
      ['Open to everybody –', 'Rooms for clubs and schools']
    ]) {
      const { plan } = await draw(lines);
      const [, heading, next] = outline(plan);
      assert.match(heading, new RegExp(`^H2 ${lines[0]}\\s+${lines[1]}$`));
      assert.match(next, /^P /);
    }
  });

  it('stay two when each says something of its own', async () => {
    const { plan } = await draw(['Offices', 'Opening hours']);
    assert.ok(outline(plan).some(text => /^H\d Opening hours$/.test(text)));
  });
});

describe('tables with heads that are hard to place', () => {
  const NAMES = ['Office', 'Visitors', 'Letters', 'Calls', 'Mails'];
  const amounts = row => ['12', '44', '310', '7'].map((value, at) => `${+value + row * (at + 1)}`);
  const cellsOf = table =>
    all(table, 'TR').map(({ children }) => children.map(cell => `${cell.role} ${wordsOf(cell)}`));

  for (const isRuled of [true, false]) {
    it(`puts names that run up the page over their columns, ${isRuled ? 'with' : 'without'} lines`, async () => {
      const { plan, pages } = await planOf(({ page, bold }) => {
        const { page: sheet, write } = page();
        write('Office', 60, 702, 10, bold);
        NAMES.slice(1).forEach((name, at) =>
          sheet.drawText(name, {
            x: 215 + at * 70,
            y: 700,
            size: 10,
            font: bold,
            rotate: degrees(90)
          })
        );
        for (let row = 0; row < 7; row += 1) {
          write(`Office ${row}`, 60, 680 - row * 16, 10);
          amounts(row).forEach((text, at) => write(text, 205 + at * 70, 680 - row * 16, 10));
        }
        if (!isRuled) return;
        for (let at = 0; at <= 8; at += 1) {
          const y = at ? 694 - (at - 1) * 16 : 760;
          sheet.drawLine({ start: { x: 54, y }, end: { x: 480, y }, thickness: 0.6 });
        }
        for (const x of [54, 195, 265, 335, 405, 480])
          sheet.drawLine({ start: { x, y: 760 }, end: { x, y: 582 }, thickness: 0.6 });
      });
      normalizePlan(plan, pages);
      const [table, ...others] = all(plan, 'Table');
      assert.equal(others.length, 0);
      const [head, first] = cellsOf(table);
      assert.deepEqual(
        head,
        NAMES.map(name => `TH ${name}`)
      );
      assert.deepEqual(first, ['TH Office 0', 'TD 12', 'TD 44', 'TD 310', 'TD 7']);
      assert.equal(plan.children.length, 1);
    });
  }

  it('reads names of one and of two lines as one row', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      write('Office', 60, 740, 10, bold);
      write('Number of', 200, 746, 10, bold);
      write('visitors', 200, 734, 10, bold);
      write('Letters', 300, 740, 10, bold);
      write('Calls in', 400, 746, 10, bold);
      write('the year', 400, 734, 10, bold);
      for (let row = 0; row < 7; row += 1) {
        write(`Office ${row}`, 60, 712 - row * 16, 10);
        amounts(row)
          .slice(0, 3)
          .forEach((text, at) => write(text, 200 + at * 100, 712 - row * 16, 10));
      }
    });
    const [head] = cellsOf(all(plan, 'Table')[0]);
    assert.deepEqual(head, [
      'TH Office',
      'TH Number of visitors',
      'TH Letters',
      'TH Calls in the year'
    ]);
  });

  it('reads the notes below a table after it, not as its last rows', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      const rows = [
        ['Office', 'Visitors', 'Letters', 'Calls *)'],
        ...['North', 'South', 'West', 'East'].map((name, at) => [name, ...amounts(at).slice(0, 3)])
      ];
      rows.forEach((row, at) =>
        row.forEach((text, column) =>
          write(text, 60 + column * 110, 745 - at * 16, 10, at ? undefined : bold)
        )
      );
      write('*) without mobile phones', 60, 665, 8);
      write('1) provisional', 60, 655, 8);
    });
    assert.equal(all(plan, 'TR').length, 5);
    assert.ok(!all(plan, 'Table').some(table => /mobile|provisional/.test(wordsOf(table))));
    assert.match(outline(plan).slice(1).join(' '), /without mobile phones.*provisional/);
  });
});

describe('boxes with texts and key figures', () => {
  it('reads boxes that touch each other as texts, not as a table', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      for (const [at, [x, y]] of [
        [50, 620],
        [330, 620],
        [50, 500],
        [330, 500]
      ].entries()) {
        sheet.drawRectangle({ x, y, width: 280, height: 120, color: rgb(0.9, 0.9, 0.9) });
        write(`Card ${at}`, x + 8, y + 100, 11, bold);
        PROSE.forEach((line, row) => write(line, x + 8, y + 82 - row * 12, 9));
      }
    });
    assert.equal(all(plan, 'Table').length, 0);
    const said = plan.children.map(wordsOf).join(' ');
    assert.equal(said.split(PROSE.join(' ')).length, 5);
  });

  const FIGURES = [
    ['248.300', 'inhabitants'],
    ['1.204', 'births'],
    ['37 %', 'green areas'],
    ['12', 'libraries']
  ];
  const isPaired = plan => {
    const said = plan.children.map(wordsOf).join(' ');
    for (const pair of FIGURES) assert.ok(said.includes(pair.join(' ')), said);
  };

  it('reads each number with the name beside it', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      FIGURES.forEach(([number], at) => write(number, 60, 740 - at * 34, 18));
      FIGURES.forEach(([, name], at) => write(name, 170, 740 - at * 34, 10));
      [...PROSE, ...PROSE].forEach((line, at) => write(line, 300, 760 - at * 14, 10));
    });
    isPaired(plan);
  });

  it('reads each number with the name below it', async () => {
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      FIGURES.forEach(([number], at) => write(number, 60 + at * 125, 740, 18));
      FIGURES.forEach(([, name], at) => write(name, 60 + at * 125, 724, 10));
      PROSE.forEach((line, at) => write(line, 60, 680 - at * 14, 10));
    });
    isPaired(plan);
  });

  it('reads the end of a paragraph and the source beside it one after the other', async () => {
    const source = ['Source: town office,', 'survey of the visitors', 'in spring, own table'];
    const { plan } = await planOf(({ page }) => {
      const { write } = page();
      PROSE.forEach((line, at) => write(`${line} ${line.slice(0, 30)}`, 50, 780 - at * 14));
      PROSE.slice(0, 3).forEach((line, at) => {
        write(line, 50, 690 - at * 14);
        write(source[at], 340, 690 - at * 14, 8);
      });
    });
    const said = outline(plan).join(' ');
    assert.ok(said.includes(PROSE.slice(0, 3).join(' ')), said);
    assert.ok(said.includes(source.join(' ')), said);
  });
});

describe('text that comes back on several pages', () => {
  const draw = ({ page, bold }) => {
    for (let at = 0; at < 4; at += 1) {
      const { write } = page();
      write('State of 31.12.2025', 60, 805, 9);
      ['Office', 'Visitors', 'Letters', 'Calls *)'].forEach((name, column) =>
        write(name, 60 + column * 110, 775, 10, bold)
      );
      for (let row = 0; row < 40; row += 1)
        [`Office ${at * 40 + row}`, ...['12', '44', '310'].map((v, k) => `${+v + row * (k + 1)}`)]
          .map((text, column) => [text, 60 + column * 110])
          .forEach(([text, x]) => write(text, x, 757 - row * 16, 10));
      write('*) without mobile phones', 60, 95, 8);
      write('Source: town office', 60, 83, 8);
      write(`Page ${at + 1}`, 280, 40, 9);
    }
  };

  it('says the day, the notes and the source, and leaves out the page number', async () => {
    const { plan } = await planOf(draw);
    const said = plan.children.map(wordsOf).join(' ');
    const count = text => said.split(text).length - 1;
    assert.ok(count('31.12.2025') > 0);
    assert.equal(count('without mobile phones'), 4);
    assert.equal(count('Source: town office'), 4);
    assert.equal(count('Page 1'), 0);
  });

  it('does not take the number of a chart for that of a page', async () => {
    const { plan } = await planOf(({ page }) => {
      for (let at = 1; at < 5; at += 1) {
        const { write } = page();
        write(`Chart ${at}`, 60, 800, 10);
        PROSE.forEach((line, row) => write(`${line} ${at}`, 60, 700 - row * 14));
      }
    });
    const said = plan.children.map(wordsOf).join(' ');
    for (let at = 1; at < 5; at += 1) assert.ok(said.includes(`Chart ${at}`), said);
  });
});

describe('a table without names of its columns', () => {
  const planWith = (rows, isOldStructure) => {
    const plan = {
      isOldStructure,
      pages: [{ index: 0, reasons: [] }],
      children: [
        {
          role: 'Table',
          children: rows.map(row => ({
            role: 'TR',
            children: row.map((text, at) => ({
              role: 'TD',
              text,
              content: [{ page: 0, start: at, end: at + 1 }]
            }))
          }))
        }
      ]
    };
    normalizePlan(plan, [{ index: 0, annotations: [] }]);
    return all(plan, 'TR')
      .slice(0, 2)
      .map(({ children }) =>
        children.map(({ role, scope, text }) => `${role} ${scope ?? '-'} ${text}`)
      );
  };
  const ROWS = [
    ['Births', '1.204', '1.180'],
    ['Libraries', '12', '11'],
    ['Schools', '96', '95']
  ];

  it('gets the names of its rows, and its first values stay values', () => {
    for (const isOldStructure of [true, false]) {
      assert.deepEqual(planWith(ROWS, isOldStructure), [
        ['TH Row Births', 'TD - 1.204', 'TD - 1.180'],
        ['TH Row Libraries', 'TD - 12', 'TD - 11']
      ]);
    }
  });

  it('keeps the first row of an author as its head when that has names', () => {
    const [head] = planWith([['Office', 'This year', 'Last year'], ...ROWS], true);
    assert.deepEqual(
      head.map(cell => cell.slice(0, 9)),
      ['TH Column', 'TH Column', 'TH Column']
    );
  });
});

/** What a reader hears, word by word, also in lists, whose texts are not kept in the plan. */
function heardIn(plan, pages) {
  const glyphs = pages.map(({ characters }) => Map.groupBy(characters, ({ text }) => text.key));
  return flat(plan.children)
    .flatMap(({ content = [] }) => content)
    .flatMap(({ page, keys = [], from = 0, to = Infinity }) =>
      keys.map(key =>
        (glyphs[page].get(key) || [])
          .slice(from, to)
          .map(({ code }) => String.fromCodePoint(code || 32))
          .join('')
      )
    )
    .join(' ')
    .split(/\s+/);
}

const drawLines = (sheet, lines) => {
  for (const [x0, y0, x1, y1] of lines) {
    sheet.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.6 });
  }
};
const KINDS = ['Births', 'Deaths', 'Weddings', 'Visitors', 'Letters', 'Schools'];
describe('parts of a table that no lines part', () => {
  const PLACES = [56, 190, 270, 350, 430];
  const EDGES = [50, 180, 260, 340, 420, 500];

  it('takes the columns of the head for the values below it', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      drawLines(sheet, [
        [50, 760, 500, 760],
        [50, 740, 500, 740],
        ...EDGES.map(x => [x, 760, x, 740])
      ]);
      writeRows(write, [['Office', 'North', 'South', 'West', 'East']], PLACES, 746, 16, 10, bold);
      // A dash so close to the next number that both could be one.
      KINDS.forEach((name, at) => {
        const y = 722 - at * 14;
        write(name, 56, y, 10);
        write(`${12 + at}`, 190, y, 10);
        write('-', 330, y, 10);
        write(`${40 + at * 3}`, 343, y, 10);
        write(`${70 + at}`, 430, y, 10);
      });
    });
    assert.equal(all(plan, 'Table').length, 1);
    assert.deepEqual(
      all(plan, 'TR')
        .slice(1, 3)
        .map(({ children }) => children.map(wordsOf)),
      [
        ['Births', '12', '-', '40', '70'],
        ['Deaths', '13', '-', '43', '71']
      ]
    );
    assert.deepEqual(reasonsOf(plan), []);
  });

  it('parts two columns that have no line between them', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      const rows = [
        ['Office', '2024', '2025', '2026'],
        ...KINDS.map((n, i) => [n, `${i + 11}`, `${i + 31}`, `${i + 51}`])
      ];
      rows.forEach((row, at) =>
        writeRows(write, [row], [56, 190, 270, 350], 746 - at * 20, 20, 10, at ? undefined : bold)
      );
      drawLines(sheet, [
        ...Array.from({ length: 8 }, (_, at) => [50, 760 - at * 20, 420, 760 - at * 20]),
        // None between the last two.
        ...[50, 180, 260, 420].map(x => [x, 760, x, 620])
      ]);
    });
    const rows = all(plan, 'TR').map(({ children }) => children.map(wordsOf));
    assert.deepEqual(rows[0], ['Office', '2024', '2025', '2026']);
    assert.deepEqual(rows[6], ['Schools', '16', '36', '56']);
  });

  it('gives a name to each row when all stand in one cell', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      const edges = [760, ...Array.from({ length: 7 }, (_, at) => 740 - at * 28)];
      drawLines(sheet, [
        ...edges.map((y, at) => [at > 1 && at < 7 ? 180 : 50, y, 480, y]),
        ...[50, 180, 280, 380, 480].map(x => [x, 760, x, 572])
      ]);
      writeRows(write, [['Kind', '2024', '2025', '2026']], [56, 190, 290, 390], 746, 16, 10, bold);
      KINDS.forEach((name, at) => {
        const y = 728 - at * 28;
        write(`${name} in the`, 56, y, 10);
        if (at % 2) write('whole town', 56, y - 11, 10);
        writeRows(write, [[`${at + 11}`, `${at + 31}`, `${at + 51}`]], [190, 290, 390], y);
      });
    });
    const names = all(plan, 'TR').map(({ children }) => wordsOf(children[0]));
    assert.deepEqual(names.slice(1, 4), [
      'Births in the',
      'Deaths in the whole town',
      'Weddings in the'
    ]);
  });

  it('leaves a name of all rows whole', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      drawLines(sheet, [
        ...Array.from({ length: 8 }, (_, at) => [
          at > 1 && at < 7 ? 180 : 50,
          760 - at * 20,
          480,
          760 - at * 20
        ]),
        ...[50, 180, 280, 380, 480].map(x => [x, 760, x, 620])
      ]);
      writeRows(write, [['Area', 'Kind', '2025', '2026']], [56, 190, 290, 390], 746, 16, 10, bold);
      ['All parts of the', 'town together with', 'the villages that', 'joined it later'].forEach(
        (line, at) => write(line, 56, 702 - at * 12, 10)
      );
      KINDS.forEach((name, at) =>
        writeRows(write, [[name, `${at + 31}`, `${at + 51}`]], [190, 290, 390], 726 - at * 20)
      );
    });
    const [, first] = all(plan, 'TR');
    assert.equal(first.children[0].rowSpan, 6);
  });

  for (const isDrawn of [true, false]) {
    it(`takes names over groups of columns into it, ${isDrawn ? 'with' : 'without'} lines`, async () => {
      const { plan } = await planOf(({ page, bold }) => {
        const { page: sheet, write } = page();
        write('Number of visitors', 200, 775, 10, bold);
        write('Number of letters', 360, 775, 10, bold);
        const places = [56, 210, 290, 370, 450];
        writeRows(write, [['Office', '2025', '2026', '2025', '2026']], places, 746, 16, 10, bold);
        KINDS.forEach((name, at) =>
          writeRows(
            write,
            [[name, `${at + 11}`, `${at + 31}`, `${at + 51}`, `${at + 71}`]],
            places,
            726 - at * 20
          )
        );
        if (isDrawn) {
          drawLines(sheet, [
            ...Array.from({ length: 8 }, (_, at) => [50, 760 - at * 20, 520, 760 - at * 20]),
            ...[50, 200, 280, 360, 440, 520].map(x => [x, 760, x, 620])
          ]);
        }
      });
      const [groups, names] = all(plan, 'TR');
      assert.deepEqual(
        groups.children.map(cell => [wordsOf(cell), cell.colSpan ?? 1]),
        [
          ['', 1],
          ['Number of visitors', 2],
          ['Number of letters', 2]
        ]
      );
      assert.ok(names.children.every(({ role }) => role === 'TH'));
      assert.equal(all(plan, 'P').length, 0);
    });
  }

  it('goes on below a line and on the next page with the names of the head', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      for (const index of [0, 1]) {
        const { write } = page();
        const shift = index * 14;
        if (!index) {
          PROSE.forEach((line, at) => write(line, 60, 780 - at * 14));
          writeRows(
            write,
            [['Street', 'Number', 'Letters', 'Visitors']],
            [60, 220, 320, 420],
            600,
            16,
            10,
            bold
          );
        } else write('Table goes on', 74, 780, 9);
        for (let at = 0; at < 30; at += 1) {
          const y = (index ? 760 : 584) - at * 16;
          const row = [`${KINDS[at % 6]} Road`, `${at + 11}`, `${at * 3 + 20}`, `${at * 7 + 100}`];
          writeRows(
            write,
            [row],
            [60, 220, 320, 420].map(x => x + shift),
            y
          );
        }
      }
    });
    assert.equal(all(plan, 'Table').length, 1);
    assert.equal(all(plan, 'TR').length, 61);
  });
});

describe('tables of files nobody has seen before', () => {
  const PLACES = [56, 230, 320, 410];
  const rowsIn = plan =>
    all(plan, 'TR').map(({ children }) => children.map(cell => `${cell.role} ${wordsOf(cell)}`));

  it('keeps a dash as a value, and the value beside a number in its own column', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      writeRows(write, [['Kind', '2024', '2025', '2026']], PLACES, 746, 16, 10, bold);
      KINDS.forEach((name, at) => {
        const row = [name, `${at + 11}`, at % 2 ? '-' : `${at + 31}`, `${at + 51}`];
        writeRows(write, [row], PLACES, 730 - at * 16);
      });
    });
    assert.deepEqual(rowsIn(plan).slice(1, 3), [
      ['TH Births', 'TD 11', 'TD 31', 'TD 51'],
      ['TH Deaths', 'TD 12', 'TD -', 'TD 52']
    ]);
  });

  it('gives each value of a wide cell the column it stands in', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      // The lines between the columns end before the last two rows.
      drawLines(sheet, [
        ...Array.from({ length: 8 }, (_, at) => [50, 760 - at * 20, 500, 760 - at * 20]),
        [50, 760, 50, 620],
        [500, 760, 500, 620],
        ...[220, 310, 400].map(x => [x, 760, x, 660])
      ]);
      writeRows(write, [['Kind', '2024', '2025', '2026']], PLACES, 746, 20, 10, bold);
      KINDS.forEach((name, at) =>
        writeRows(write, [[name, `${at + 11}`, `${at + 31}`, `${at + 51}`]], PLACES, 726 - at * 20)
      );
    });
    assert.deepEqual(
      rowsIn(plan).slice(-2),
      [4, 5].map(at => [`TH ${KINDS[at]}`, `TD ${at + 11}`, `TD ${at + 31}`, `TD ${at + 51}`])
    );
  });

  it('names a row by its number and its text', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { write } = page();
      writeRows(
        write,
        [['No.', 'Service', 'Hours', 'Euro']],
        [56, 100, 320, 410],
        746,
        16,
        10,
        bold
      );
      KINDS.forEach((name, at) => {
        const row = [`${at + 1}`, `${name} in town`, `${at + 3}`, `${at * 5 + 20}.00`];
        writeRows(write, [row], [56, 100, 320, 410], 730 - at * 16);
      });
    });
    const [, first] = all(plan, 'TR');
    assert.deepEqual(
      first.children.map(({ role, scope }) => `${role} ${scope ?? ''}`.trim()),
      ['TH Row', 'TH Row', 'TD', 'TD']
    );
  });

  it('names a row by the size it starts with, below a head', async () => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      drawLines(sheet, [
        ...Array.from({ length: 7 }, (_, at) => [50, 760 - at * 20, 500, 760 - at * 20]),
        ...[50, 220, 310, 400, 500].map(x => [x, 760, x, 640])
      ]);
      const sizes = ['to 50 m', 'to 100 m', 'to 200 m', 'to 400 m', 'to 800 m'];
      const rows = [
        ['Length', 'North', 'South', 'West'],
        ...sizes.map((size, at) => [size, `${at + 11}`, `${at + 31}`, `${at + 51}`])
      ];
      rows.forEach((row, at) =>
        writeRows(write, [row], PLACES, 746 - at * 20, 20, 10, at ? undefined : bold)
      );
    });
    const heads = all(plan, 'TR').map(({ children }) => children[0]);
    assert.ok(heads.slice(1).every(({ role, scope }) => role === 'TH' && scope === 'Row'));
  });

  it('is one table when parts with the same columns follow each other', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      for (const part of [0, 1]) {
        const top = 760 - part * 120;
        drawLines(sheet, [
          ...Array.from({ length: 6 }, (_, at) => [50, top - at * 20, 500, top - at * 20]),
          ...[50, 220, 310, 400, 500].map(x => [x, top, x, top - 100])
        ]);
        for (let at = 0; at < 5; at += 1) {
          const own = at + part * 5;
          const row = [`Office ${own}`, `${own + 11}`, `${own + 31}`, `${own + 51}`];
          writeRows(write, [row], PLACES, top - 14 - at * 20);
        }
      }
    });
    assert.equal(all(plan, 'Table').length, 1);
    assert.equal(all(plan, 'TR').length, 10);
  });

  it('reads a head of two lines above a table with nothing but lines below its rows', async () => {
    const { plan } = await planOf(({ page }) => {
      const { page: sheet, write } = page();
      writeRows(write, [['Kind', 'North', 'South', 'West']], PLACES, 783);
      write('whole year', 230, 760, 10);
      drawLines(
        sheet,
        Array.from({ length: 7 }, (_, at) => [50, 760 - at * 20, 500, 760 - at * 20])
      );
      KINDS.forEach((name, at) =>
        writeRows(write, [[name, `${at + 11}`, `${at + 31}`, `${at + 51}`]], PLACES, 746 - at * 20)
      );
    });
    assert.deepEqual(rowsIn(plan)[0], ['TH Kind', 'TH North whole year', 'TH South', 'TH West']);
  });

  it('opens a file with a stream that has not a single byte', async () => {
    const { plan } = await planOf(({ doc, page }) => {
      const { page: sheet, write } = page();
      write('The office is open today.', 60, 700);
      const empty = doc.context.stream(new Uint8Array(), { Filter: 'FlateDecode' });
      sheet.node.addContentStream(doc.context.register(empty));
    });
    assert.equal(outline(plan).join(), 'P The office is open today.');
  });
});

describe('text that nobody hears', () => {
  const silentOf = async draw => {
    const { plan, pages } = await planOf(draw);
    normalizePlan(plan, pages);
    return { plan, pages, lines: silentLines(plan, pages).map(({ page, text }) => [page, text]) };
  };
  const drawPages =
    (count, more = () => {}) =>
    ({ page, bold }) => {
      for (let at = 0; at < count; at += 1) {
        const tools = page();
        tools.write('Report of the town', 60, 800, 9);
        PROSE.forEach((line, no) => tools.write(line, 60, 700 - no * 14));
        tools.write(`Page ${at + 1} of ${count}`, 270, 30, 9);
        more({ ...tools, at, bold });
      }
    };

  it('has no line for headers, page numbers and white letters', async () => {
    const { lines } = await silentOf(
      drawPages(3, ({ page }) =>
        page.drawText('hidden words', { x: 60, y: 400, size: 10, color: rgb(1, 1, 1) })
      )
    );
    assert.deepEqual(lines, []);
  });

  it('finds a paragraph that a step has left out, and only that', async () => {
    const { plan, pages } = await silentOf(
      drawPages(2, ({ write, at }) => at || write('Only the first page says so', 60, 300))
    );
    const without = nodes =>
      nodes
        .filter(node => !/Only the first page/.test(wordsOf(node)))
        .map(node => ({ ...node, ...(node.children ? { children: without(node.children) } : {}) }));
    const lines = silentLines({ ...plan, children: without(plan.children) }, pages);
    assert.deepEqual(
      lines.map(({ page, text }) => [page, text]),
      [[0, 'Only the first page says so']]
    );
  });

  it('says so in the report', async () => {
    const made = await PDFDocument.create();
    const plain = await made.embedFont(StandardFonts.Helvetica);
    const page = made.addPage([595, 842]);
    PROSE.forEach((line, at) =>
      page.drawText(line, { x: 60, y: 700 - at * 14, size: 11, font: plain })
    );
    const bytes = await made.save();
    const { plan } = await planOfBytes(bytes);
    const whole = await repairPdf(bytes);
    const isSilent = ({ report: { needsPerson } }) =>
      needsPerson.some(({ reasons }) => reasons.includes('silent-text'));
    assert.ok(!isSilent(whole));
    assert.ok(isSilent(await repairPdf(bytes, { plan: { ...plan, children: [] } })));
  });

  it('reads the number of a row at the foot of a page', async () => {
    const { lines, plan, pages } = await silentOf(({ page, bold }) => {
      for (let at = 0; at < 3; at += 1) {
        const { write } = page();
        const places = [60, 200, 300, 400];
        writeRows(write, [['Town', 'Part', 'Field', 'Lot']], places, 760, 16, 10, bold);
        for (let row = 0; row < 43; row += 1) {
          const cells = ['Berg', 'North', `${at + 7}`, `${at * 50 + row + 100}/${row + 1}`];
          writeRows(write, [cells], places, 744 - row * 16);
        }
      }
    });
    assert.deepEqual(lines, []);
    assert.deepEqual(all(plan, 'TR').at(-1).children.map(wordsOf), [
      'Berg',
      'North',
      '9',
      '242/43'
    ]);
    // A word that is lost in that row is no footer, although it stands on every page.
    for (const row of all(plan, 'TR')) {
      if (wordsOf(row).includes('/43'))
        row.children[0] = { ...row.children[0], content: [], children: [] };
    }
    const lost = silentLines(plan, pages).map(({ page, text }) => [page, text]);
    assert.deepEqual(
      lost,
      [0, 1, 2].map(page => [page, 'Berg'])
    );
    // Nor is a number that goes up by one from page to page: it stands between other cells.
    for (const row of all(plan, 'TR')) {
      if (wordsOf(row).includes('/43'))
        row.children[2] = { ...row.children[2], content: [], children: [] };
    }
    assert.deepEqual(
      silentLines(plan, pages).flatMap(({ text }) => (/^\d$/.test(text) ? [text] : [])),
      ['7', '8', '9']
    );
  });

  /** Pages of plain text whose own number, drawn by `write`, no one says. */
  const numbered = async (count, draw) => {
    const made = await PDFDocument.create();
    const font = await made.embedFont(StandardFonts.Helvetica);
    for (let at = 0; at < count; at += 1) {
      const page = made.addPage([595, 842]);
      const write = (text, x, y) => page.drawText(text, { x, y, size: 9, font });
      draw({ at, write });
    }
    const { pages } = await planOfBytes(await made.save());
    return (spoken = () => false) => {
      const keys = pages.map(({ characters }, page) => ({
        role: 'TD',
        content: [
          {
            page,
            keys: characters.filter(({ box }) => spoken(box)).map(({ text }) => text.key)
          }
        ]
      }));
      return silentLines({ children: keys }, pages).map(({ page, text }) => [page, text]);
    };
  };

  it('knows the Roman number of a page when it goes up with the pages', async () => {
    const roman = ['i', 'ii', 'iv', 'v', 'vi'];
    const silent = await numbered(5, ({ at, write }) => write(roman[at], 290, 30));
    // The third page would be `iii`: what follows it counts on from there, what is before does not.
    assert.deepEqual(silent(), [
      [0, 'i'],
      [1, 'ii']
    ]);
    const all = await numbered(4, ({ at, write }) =>
      write(['I', 'II', 'III', 'IV'][at], at % 2 ? 60 : 530, 30)
    );
    assert.deepEqual(all(), []);
  });

  it('still finds single letters at the foot that count nothing', async () => {
    const silent = await numbered(3, ({ at, write }) => write(['c', 'i', 'v'][at], 290, 30));
    assert.deepEqual(silent(), [
      [0, 'c'],
      [1, 'i'],
      [2, 'v']
    ]);
  });

  it('knows a page number at the side of the page, beside the row of a table', async () => {
    const draw =
      step =>
      ({ at, write }) => {
        write('Town', 100, 400);
        write(`${at * 50 + 100}`, 300, 400);
        write(`${at * step + 12}`, 565, 400);
      };
    const isCell = ([left]) => left < 500;
    assert.deepEqual((await numbered(4, draw(1)))(isCell), []);
    // Two pages can be chance, and numbers that do not go with the pages are values.
    assert.equal((await numbered(2, draw(1)))(isCell).length, 2);
    assert.equal((await numbered(4, draw(3)))(isCell).length, 4);
  });
});

describe('tables that a person has to look at', () => {
  const PLACES = [56, 230, 320, 410];
  const drawTable = (sheet, write, rows, bold) => {
    drawLines(sheet, [
      ...Array.from({ length: rows.length + 1 }, (_, at) => [
        50,
        760 - at * 20,
        500,
        760 - at * 20
      ]),
      ...[50, 220, 310, 400, 500].map(x => [x, 760, x, 760 - rows.length * 20])
    ]);
    rows.forEach((row, at) =>
      writeRows(write, [row], PLACES, 746 - at * 20, 20, 10, row === HEAD ? bold : undefined)
    );
  };
  const HEAD = ['Kind', '2024', '2025', '2026'];
  const ROWS = KINDS.map((name, at) => [name, `${at + 11}`, `${at + 31}`, `${at + 51}`]);
  const reasonsFor = async rows => {
    const { plan } = await planOf(({ page, bold }) => {
      const { page: sheet, write } = page();
      drawTable(sheet, write, rows, bold);
    });
    assert.equal(all(plan, 'Table').length, 1);
    return reasonsOf(plan);
  };

  it('has no doubt about a whole table', async () => {
    assert.deepEqual(await reasonsFor([HEAD, ...ROWS]), []);
  });

  it('doubts one without names of its columns', async () => {
    assert.deepEqual(await reasonsFor(ROWS), ['unsure-table']);
  });

  it('doubts a row with nothing but one value', async () => {
    const rows = [HEAD, ...ROWS.slice(0, 3), ['', '', '77', ''], ...ROWS.slice(3)];
    assert.deepEqual(await reasonsFor(rows), ['unsure-table']);
  });
});

describe('charts with groups of bars', () => {
  const drawBars =
    (count = 1) =>
    ({ page }) => {
      for (let no = 0; no < count; no += 1) {
        const { page: sheet, write } = page();
        PROSE.forEach((line, at) => write(line, 60, 780 - at * 14));
        sheet.drawRectangle({
          x: 60,
          y: 380,
          width: 440,
          height: 210,
          color: rgb(0.93, 0.93, 0.93)
        });
        for (let group = 0; group < 5; group += 1) {
          for (let bar = 0; bar < 3; bar += 1) {
            const height = 40 + ((group * 37 + bar * 23) % 90);
            const x = 90 + group * 80 + bar * 18;
            const color = [rgb(0.7, 0.1, 0.2), rgb(0.4, 0.4, 0.4), rgb(0.6, 0.6, 0.6)][bar];
            sheet.drawRectangle({ x, y: 420, width: 18, height, color });
            write(`${height + no},${bar}`, x + 1, 423 + height, 7);
          }
          write(`Part ${group + 1}`, 100 + group * 80, 405, 8);
        }
      }
    };

  it('are one figure and no table, also when the bars of a group touch', async () => {
    const { plan } = await planOf(drawBars());
    assert.equal(all(plan, 'Table').length, 0);
    assert.equal(all(plan, 'Figure').length, 1);
  });

  it('are read on each page when their numbers are not the same', async () => {
    const { plan } = await planOf(drawBars(4));
    assert.equal(all(plan, 'Figure').length, 4);
  });
});

describe('rows of a form without lines', () => {
  const rows = [2, 3, 2, 3, 2, 2];
  for (const [where, lineOf] of [
    ['first', () => 0],
    ['last', count => count - 1]
  ]) {
    it(`have their number and amount at the ${where} line of their text`, async () => {
      const { plan } = await planOf(({ page, bold }) => {
        const { write } = page();
        writeRows(write, [['No.', 'What we ask for', 'Amount']], [56, 100, 420], 760, 16, 10, bold);
        let y = 742;
        rows.forEach((count, at) => {
          for (let line = 0; line < count; line += 1) {
            write(line ? PROSE[line] : `Entry ${'abcdef'[at]} on what`, 100, y - line * 12, 10);
          }
          write(`${at + 1}`, 60, y - lineOf(count) * 12, 10);
          write(`${at * 113 + 40},00`, 420, y - lineOf(count) * 12, 10);
          y -= (count - 1) * 12 + 22;
        });
      });
      const found = all(plan, 'TR').map(({ children }) => children.map(wordsOf));
      assert.equal(found.length, 7);
      rows.forEach((count, at) => {
        const [number, text, amount] = found[at + 1];
        assert.equal(number, `${at + 1}`);
        assert.equal(amount, `${at * 113 + 40},00`);
        assert.ok(text.startsWith(`Entry ${'abcdef'[at]}`), text);
        assert.ok(text.endsWith(PROSE[count - 1]), text);
      });
    });
  }
});

describe('ordinary pages with columns', () => {
  const signs = {
    letter: (sheet, write, x, y) => write('\u2022', x, y, 10),
    dash: (sheet, write, x, y) => write('-', x, y, 10),
    circle: (sheet, write, x, y) =>
      sheet.drawCircle({ x: x + 3, y: y + 3.4, size: 1.8, color: rgb(0, 0, 0) }),
    square: (sheet, write, x, y) =>
      sheet.drawRectangle({ x: x + 1, y: y + 1.4, width: 4, height: 4, color: rgb(0, 0, 0) }),
    box: (sheet, write, x, y) =>
      sheet.drawRectangle({
        x: x + 1,
        y: y + 1,
        width: 6,
        height: 6,
        borderWidth: 0.6,
        borderColor: rgb(0, 0, 0)
      })
  };
  const ENTRIES = [
    ['Bring your passport or', 'your identity card.'],
    ['Pay by card.'],
    ['Ask for the form at the', 'desk on this floor.'],
    ['Keep the receipt.']
  ];
  const TEXT = [
    'The town is open for all',
    'who live here or want to',
    'visit one of its offices.'
  ];

  /**
   * Columns of parts with a heading each: `t` is a paragraph, `l` a list. Every line says where it
   * belongs. With a `step`, the parts of all columns start level.
   */
  function drawColumns({ page, bold }, columns, { sign, step = 0, isByLine = false }) {
    const { page: sheet, write } = page();
    const width = 500 / columns.length;
    const lines = [];
    const order = [];
    columns.forEach((parts, column) => {
      const x = 50 + column * width;
      let y = 770;
      parts.forEach((part, at) => {
        if (step) y = 770 - at * step;
        const name = `${'ABC'[column]}${at}`;
        const say = (text, left, font, size = 10) => {
          const own = y;
          const mark = `${name}${lines.length}`;
          order.push(mark);
          lines.push({ y: own, column, go: () => write(`${text} ${mark}`, left, own, size, font) });
        };
        say(['Passports', 'Weddings', 'Libraries', 'Schools'][at], x, bold, 13);
        y -= 18;
        if (part.includes('t')) {
          for (const line of TEXT) {
            say(line, x);
            y -= 13;
          }
        }
        if (part.includes('l')) {
          for (const entry of ENTRIES) {
            const own = y;
            lines.push({ y: own, column, go: () => signs[sign](sheet, write, x, own) });
            for (const line of entry) {
              say(line, x + 13);
              y -= 13;
            }
          }
        }
        y -= 10;
      });
    });
    if (isByLine) lines.sort((a, b) => b.y - a.y || a.column - b.column);
    for (const { go } of lines) go();
    return order;
  }

  const LAYOUTS = {
    'two columns': [
      ['t', 'l', 'tl'],
      ['l', 't', 't']
    ],
    'three columns': [
      ['t', 'l', 't'],
      ['l', 't'],
      ['tl', 't', 'l']
    ],
    'a list on the right': [
      ['t', 't', 't'],
      ['l', 'l']
    ],
    'lists on both sides': [
      ['l', 'l'],
      ['l', 'l']
    ]
  };
  for (const [name, columns] of Object.entries(LAYOUTS)) {
    for (const sign of Object.keys(signs)) {
      it(`reads ${name} from the top to the end, signs as ${sign}`, async () => {
        for (const options of [{}, { step: 170 }, { isByLine: true }]) {
          let order;
          const { plan, pages } = await planOf(tools => {
            order = drawColumns(tools, columns, { sign, ...options });
          });
          const heard = heardIn(plan, pages).filter(word => order.includes(word));
          const key = JSON.stringify(options);
          // Parts that start level can be read row by row as well, but each to its end.
          const parts = new Map();
          for (const word of heard) {
            const part = word.slice(0, 2);
            if (parts.get(part) === undefined) parts.set(part, []);
            parts.get(part).push(word);
          }
          if (options.step) assert.deepEqual([...parts.values()].flat(), heard, key);
          else assert.deepEqual(heard, order, key);
          assert.equal(heard.length, order.length, key);
          assert.equal(all(plan, 'Table').length, 0, key);
        }
      });
    }
  }

  it('finds headings that all have one paragraph', async () => {
    for (const size of [13, 10]) {
      const { plan } = await planOf(({ page, bold }) => {
        const { write } = page();
        [50, 310].forEach((x, column) =>
          ['Passports', 'Weddings', 'Libraries'].forEach((name, at) => {
            write(`${name} ${'AB'[column]}`, x, 780 - at * 110, size, bold);
            PROSE.forEach((line, no) => write(line.slice(0, 40), x, 762 - at * 110 - no * 14, 10));
          })
        );
      });
      assert.equal(all(plan, 'H1').length, 6, `size ${size}`);
    }
  });
});
