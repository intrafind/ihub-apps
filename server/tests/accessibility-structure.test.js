// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Parts of the structure that no golden case shows: every letter has one place, pages with columns in
 * all variants, languages, and steps for structures of other programs. What is read of a page is
 * compared by `accessibility-golden.test.js`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { arrangeFields } from '../services/documents/accessibility/engine/arrangeFields.js';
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

const PROSE = [
  'The office is open on every working day from eight',
  'until noon and in the afternoon by appointment only',
  'because most of the visitors come in the morning and',
  'the staff needs time to look through the applications',
  'that have arrived by post or through the new website.'
];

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

describe('links, fields and languages', () => {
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

describe('doubt about the order', () => {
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

describe('heads and doubt in tables', () => {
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

/** Rows of texts at the given places, each `step` below the one before. */
const writeRows = (write, rows, places, top, step = 16, size = 10, font) =>
  rows.forEach((row, no) =>
    row.forEach((text, at) => text && write(text, places[at], top - no * step, size, font))
  );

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
});
