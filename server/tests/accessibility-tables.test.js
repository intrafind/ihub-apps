// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Titles that come back, tables with few lines, the names of form fields, and
 * three odd files that broke a rule of PDF/UA-1.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { readCharacterMap } from '../services/documents/accessibility/engine/fonts/characterMaps.js';
import { keptMetadata } from '../services/documents/accessibility/engine/oldMetadata.js';
import { headOf } from '../services/documents/accessibility/engine/structure/nodes.js';
import { withRowsInGaps } from '../services/documents/accessibility/engine/structure/rowGaps.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const TOWNS = ['Ahlen', 'Beckum', 'Coesfeld', 'Detmold', 'Emsdetten', 'Freren', 'Greven', 'Hamm'];
const valueOf = (row, column, page = 0) => ((page * 77 + row * 113 + column * 271) % 900) + 100;

/** A file; `draw` gets a function that adds a page with helpers to draw on it. */
async function drawn(draw) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let fields = 0;
  const addPage = () => {
    const page = doc.addPage([595, 842]);
    const left = (text, x, y, { size = 10, isBold = false } = {}) =>
      page.drawText(String(text), { x, y, size, font: isBold ? bold : plain });
    const right = (text, x, y) => left(text, x - plain.widthOfTextAtSize(String(text), 10), y);
    const line = (x0, y0, x1, y1) =>
      page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7 });
    const add = (kind, x, y, width, height) => {
      const field = doc.getForm()[kind](`Field${(fields += 1)}`);
      field.addToPage(page, { x, y, width, height, borderWidth: 0 });
    };
    const write = (x, y, width = 220, height = 16) => add('createTextField', x, y, width, height);
    const tick = (x, y) => add('createCheckBox', x, y, 10, 10);
    const ground = (x, y, width, height) =>
      page.drawRectangle({ x, y, width, height, color: rgb(0.9, 0.9, 0.9) });
    return { left, right, line, write, tick, ground };
  };
  draw(addPage);
  return doc.save();
}

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const textIn = node => node.text ?? (node.children || []).map(textIn).join(' ').trim();

async function planOf(draw) {
  const { plan, report } = await repairPdf(await drawn(draw), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  const tables = nodes.filter(({ role }) => role === 'Table');
  return {
    plan,
    reasons: report.needsPerson.flatMap(page => page.reasons),
    text: plan.children.map(textIn).join('\n').replace(/\s+/g, ' '),
    /** For each table its rows, for each row its texts; a head has a `*`. */
    tables: tables.map(table =>
      allIn(table)
        .filter(({ role }) => role === 'TR')
        .map(row => row.children.map(cell => `${cell.role === 'TH' ? '*' : ''}${textIn(cell)}`))
    ),
    names: nodes.filter(({ role }) => role === 'Form').map(({ label = '' }) => label)
  };
}

describe('titles of several lines that come back', () => {
  const TITLE = [
    'Table 4: Children in day care in the towns of the district by age',
    'and by the hours of care agreed with their parents in the years',
    '2019 to 2022'
  ];
  const report = titleOf => addPage => {
    for (let page = 0; page < 3; page += 1) {
      const { left, right, line } = addPage();
      titleOf(page).forEach((text, at) => left(text, 60, 770 - at * 13, { isBold: true }));
      left('Town', 60, 716);
      [2019, 2020, 2021].forEach((year, at) => right(year, 220 + at * 80, 716));
      line(60, 712, 480, 712);
      TOWNS.forEach((town, row) => {
        left(town, 60, 696 - row * 15);
        for (let at = 0; at < 3; at += 1) {
          right(valueOf(row, at, page + 1), 220 + at * 80, 696 - row * 15);
        }
      });
      left(`Page ${page + 2}`, 280, 40, { size: 8 });
    }
  };

  it('reads all lines when only the last one differs', async () => {
    const last = ['Boys', 'Girls', 'All children'];
    const { text } = await planOf(report(page => [TITLE[0], TITLE[1], last[page]]));
    for (const own of last) assert.ok(text.includes(`${TITLE[0]} ${TITLE[1]} ${own}`), own);
  });

  it('reads a title whole where it first appears', async () => {
    const { text } = await planOf(report(() => TITLE));
    assert.ok(text.includes(TITLE.join(' ')));
  });
});

describe('tables with few lines', () => {
  it('makes a row for a name between two rows of values', () => {
    const word = (text, base) =>
      [...text].map((char, at) => ({
        char,
        isSpace: false,
        u0: 64 + at * 5,
        u1: 69 + at * 5,
        base,
        size: 10,
        turn: 0,
        order: 700 - base
      }));
    // Rows of 20 points; between the second and the third there is a gap of the same height.
    const tops = [700, 680, 640, 620, 600];
    const values = tops.map((top, row) => ({
      row,
      rowSpan: 1,
      column: 1,
      colSpan: 1,
      box: [200, top - 20, 300, top],
      glyphs: word('12', top - 14)
    }));
    const names = [...tops, 660].flatMap(top => word(`row${top}`, top - 14));
    const long = { row: 0, rowSpan: 5, column: 0, colSpan: 1, box: [60, 580, 200, 700] };
    const table = { rows: 5, columns: 2, cells: [{ ...long, glyphs: names }, ...values] };
    const found = withRowsInGaps(table, []);
    assert.equal(found.rows, 6);
    assert.deepEqual(
      found.cells.filter(({ column }) => column === 1).map(({ row }) => row),
      [0, 1, 3, 4, 5, 2]
    );
    assert.equal(found.cells.find(({ column }) => column === 0).rowSpan, 6);
    assert.equal(withRowsInGaps({ ...table, cells: values }, []).rows, 5);
  });

  it('gives each name its row when the names stand in one long cell', async () => {
    const { tables } = await planOf(addPage => {
      const { left, right, line, ground } = addPage();
      const names = ['Schools', 'Roads', 'of which:', 'Bridges', 'Water', 'Culture', 'Sports'];
      left('Task', 64, 704, { isBold: true });
      ['2019', '2020', '2021'].forEach((year, at) =>
        left(year, 230 + at * 80, 704, { isBold: true })
      );
      for (const x of [60, 220, 300, 380, 460]) line(x, 720, x, 700);
      for (const y of [720, 700]) line(60, y, 460, y);
      line(60, 700, 60, 580);
      line(60, 580, 220, 580);
      names.forEach((name, row) => {
        const y = 684 - row * 17;
        left(name, 64, y + 4);
        // Nothing is drawn for the row that has a name only.
        if (row === 2) return;
        for (let at = 0; at < 3; at += 1) {
          ground(220 + at * 80, y, 80, 16);
          right(valueOf(row, at), 290 + at * 80, y + 4);
        }
      });
    });
    const [rows] = tables;
    const rowOf = name => rows.find(([first]) => first.replaceAll('*', '') === name);
    assert.deepEqual(rowOf('of which:')?.slice(1).filter(Boolean), []);
    assert.equal(rowOf('Bridges')?.[1], String(valueOf(3, 0)));
    assert.equal(rowOf('Sports')?.[3], String(valueOf(6, 2)));
  });

  it('keeps the head of three rows whole, each name over its own columns', async () => {
    const { tables } = await planOf(addPage => {
      const { left, right, line } = addPage();
      line(60, 714, 540, 714);
      left('Children in day care', 312, 700);
      left('Town', 60, 686);
      left('Under three years', 235, 686);
      left('Three to six years', 404, 686);
      ['Number', 'Share', 'Number', 'Share'].forEach((name, at) => right(name, 250 + at * 85, 672));
      line(60, 667, 540, 667);
      TOWNS.forEach((town, row) => {
        left(town, 60, 650 - row * 15);
        for (let at = 0; at < 4; at += 1) {
          const value = at % 2 ? `${((row * 7 + at) % 60) + 10},5` : valueOf(row, at);
          right(value, 250 + at * 85, 650 - row * 15);
        }
      });
    });
    const head = tables[0].slice(0, 3);
    assert.ok(head[0].includes('*Children in day care'));
    assert.ok(head[1].includes('*Under three years') && head[1].includes('*Three to six years'));
    assert.equal(head[2].filter(text => /Number|Share/.test(text)).length, 4);
    assert.ok(tables[0][3].includes('*Ahlen'));
  });

  it('does not join names that end in a row of dots', async () => {
    const { tables, text } = await planOf(addPage => {
      const { left, right, line } = addPage();
      left('Town', 60, 700);
      [2019, 2020, 2021].forEach((year, at) => right(year, 320 + at * 70, 700));
      line(60, 695, 480, 695);
      TOWNS.forEach((town, row) => {
        left(`${town} ${'. '.repeat(20)}`, 60, 680 - row * 12);
        if (row === 3) return;
        for (let at = 0; at < 3; at += 1) right(valueOf(row, at), 320 + at * 70, 680 - row * 12);
      });
    });
    assert.ok(text.includes('Detmold'));
    const greven = tables[0].find(([first]) => first.includes('Greven'));
    assert.ok(!greven[0].includes('Freren'));
    assert.equal(greven[1], String(valueOf(6, 0)));
  });

  it('makes numbers below a name for several columns a head when the rest is to be filled in', async () => {
    const { tables, names } = await planOf(addPage => {
      const { left, line, write } = addPage();
      left('Present bins', 230, 706);
      left('Bins wanted', 390, 706);
      left('Litres', 64, 686);
      ['80', '240', '80', '240'].forEach((size, at) => left(size, 230 + at * 80, 686));
      ['every week', 'every month'].forEach((name, row) => {
        left(name, 64, 666 - row * 20);
        for (let at = 0; at < 4; at += 1) write(222 + at * 80, 662 - row * 20, 76, 16);
      });
      for (let row = 0; row <= 4; row += 1) line(60, 720 - row * 20, 540, 720 - row * 20);
      for (const x of [60, 220, 380, 540]) line(x, 720, x, 640);
      for (const x of [300, 460]) line(x, 700, x, 640);
    });
    assert.deepEqual(tables[0][1], ['*Litres', '*80', '*240', '*80', '*240']);
    assert.equal(tables[0][2][0], '*every week');
    assert.ok(names.includes('Present bins, 240, every week'));
    assert.ok(names.includes('Bins wanted, 80, every month'));
  });
});

/** Two columns in a frame, with a name over each of them and no line between the rows. */
const framed = (left, right) => addPage => {
  const page = addPage();
  for (const x of [60, 220, 480]) page.line(x, 718, x, 510);
  for (const y of [718, 696, 510]) page.line(60, y, 480, y);
  page.left('Town', 64, 702);
  page.left('Office', 224, 702);
  left.forEach((text, row) => page.left(text, 64, 680 - row * 15));
  right.forEach((text, row) => page.left(text, 224, 680 - row * 15));
};

describe('heads that were taken for values', () => {
  const grid = ({ line }, xs, rows) => {
    for (let at = 0; at <= rows; at += 1) line(xs[0], 720 - at * 18, xs.at(-1), 720 - at * 18);
    for (const x of xs) line(x, 720, x, 720 - rows * 18);
  };

  it('are years with their unit', async () => {
    const { tables } = await planOf(addPage => {
      const page = addPage();
      grid(page, [60, 200, 290, 380, 470], 9);
      page.left('Town', 64, 707);
      ['2008 (%)', '2012 (%)', '2016 (%)'].forEach((year, at) =>
        page.right(year, 285 + at * 90, 707)
      );
      TOWNS.forEach((town, row) => {
        page.left(town, 64, 689 - row * 18);
        for (let at = 0; at < 3; at += 1)
          page.right(`${valueOf(row, at) % 90},5`, 285 + at * 90, 689 - row * 18);
      });
    });
    assert.deepEqual(tables[0][0], ['*Town', '*2008 (%)', '*2012 (%)', '*2016 (%)']);
  });

  it('are the ends of names in a second row, where other names have ended', () => {
    const texts = [
      ['Town', 'Births', 'Deaths', 'Balance', 'People'],
      ['', '', '', 'of both', ''],
      ...TOWNS.map((town, row) => [town, ...[0, 1, 2, 3].map(at => String(valueOf(row, at)))])
    ];
    const cells = texts.flatMap((row, at) =>
      row.map((text, column) => {
        const line = {
          text,
          drawn: [],
          size: 10,
          u0: column * 80,
          u1: column * 80 + 40,
          base: -at
        };
        const blocks = [{ kind: 'text', lines: text ? [line] : [] }];
        return { row: at, column, rowSpan: 1, colSpan: 1, blocks };
      })
    );
    assert.equal(headOf({ cells, rows: texts.length, columns: 5 }).rows, 2);
  });

  it('but a first row with a price is none', async () => {
    const { tables, text } = await planOf(addPage => {
      const page = addPage();
      grid(page, [60, 400, 500], 4);
      ['a) halls and meeting rooms', 'b) cellars', 'c) gardens', 'd) yards'].forEach((name, at) => {
        page.left(name, 64, 707 - at * 18);
        page.left(`je ${at + 2},00 EUR/m²`, 404, 707 - at * 18);
      });
    });
    assert.match(text, /je 2,00 EUR/);
    assert.ok(!tables.flat(2).includes('*je 2,00 EUR/m²'));
  });

  it('and an entry keeps the line that stands above its table', async () => {
    const entries = ['a) halls and rooms that are', 'b) cellars and rooms that are'];
    const { tables } = await planOf(addPage => {
      const page = addPage();
      [...entries, 'c) gardens and yards that are'].forEach((name, at) => {
        page.left(name, 64, 720 - at * 30);
        page.left('used every day of the week', 76, 708 - at * 30);
        page.right(`${at + 2},00 €`, 480, 708 - at * 30);
      });
      page.line(60, 716, 490, 716);
      for (const y of [703, 673, 643]) page.line(60, y, 490, y);
      for (const x of [60, 400, 490]) page.line(x, 716, x, 643);
    });
    assert.match(tables[0][0][0], /a\) halls and rooms that are used every day/);
  });
});

describe('two columns of words in a frame', () => {
  it('reads them row by row when each line is an entry', async () => {
    const offices = TOWNS.map((_, row) => `Office no. ${valueOf(row, 2)} in the town hall`);
    const { tables, reasons } = await planOf(framed(TOWNS, offices));
    assert.equal(tables[0].length, 9);
    assert.deepEqual(tables[0][3], ['Coesfeld', offices[2]]);
    assert.ok(!reasons.includes('unsure-table'));
  });

  it('asks a person when some of the rows cannot be told apart', async () => {
    const offices = TOWNS.map((_, row) => (row === 4 ? 'by appointment,' : `Office no. ${row}`));
    const { reasons } = await planOf(framed(TOWNS, offices));
    assert.ok(reasons.includes('unsure-table'));
  });

  it('leaves columns of a running text as they are', async () => {
    const de = [
      'Das Amt ist an jedem',
      'Werktag von acht Uhr an',
      'geöffnet. Am Mittwoch',
      'bleibt es geschlossen,',
      'auch in den Ferien und',
      'an allen Feiertagen.'
    ];
    const en = [
      'The office is open on every working day from eight',
      'in the morning. It is closed on each Wednesday, also',
      'during the holidays, and on every public holiday in',
      'the whole of the district. Please bring a passport or',
      'another paper with a photo when you come for the first',
      'time.'
    ];
    const { text, reasons } = await planOf(framed(de, en));
    assert.ok(text.includes(de.join(' ')));
    assert.ok(text.includes(en.join(' ')));
    assert.ok(!reasons.includes('unsure-table'));
  });
});

describe('heads of three rows', () => {
  const drawnWith = middle => addPage => {
    const { left, right, line } = addPage();
    line(60, 714, 540, 714);
    left('Town', 60, 700);
    left('2020', 264, 700);
    left('2021', 434, 700);
    middle(left);
    ['Number', 'Share', 'Number', 'Share'].forEach((name, at) => right(name, 250 + at * 85, 672));
    line(60, 667, 540, 667);
    TOWNS.forEach((town, row) => {
      left(town, 60, 650 - row * 15);
      for (let at = 0; at < 4; at += 1) {
        const value = at % 2 ? `${((row * 7 + at) % 60) + 10},5` : valueOf(row, at);
        right(value, 250 + at * 85, 650 - row * 15);
      }
    });
  };

  it('keeps a name over everything in the middle row', async () => {
    const { tables } = await planOf(drawnWith(left => left('Boys and girls together', 306, 686)));
    assert.deepEqual(tables[0].slice(0, 3), [
      ['*Town', '*2020', '*2021'],
      ['*Boys and girls together'],
      ['*Number', '*Share', '*Number', '*Share']
    ]);
  });

  it('keeps a name that comes back under each year', async () => {
    const { tables } = await planOf(
      drawnWith(left => [235, 405].forEach(x => left('in thousand euros', x, 686)))
    );
    assert.deepEqual(tables[0][0], ['*Town', '*2020 in thousand euros', '*2021 in thousand euros']);
    assert.deepEqual(tables[0][1], ['*Number', '*Share', '*Number', '*Share']);
    assert.equal(tables[0][2][0], '*Ahlen');
  });
});

describe('names of form fields', () => {
  it('tells fields with the same name apart by the title over their table', async () => {
    const { names } = await planOf(addPage => {
      const { left, line, write } = addPage();
      ['Bins you have now', 'Bins you want'].forEach((title, no) => {
        const top = 700 - no * 160;
        left(title, 60, top + 24, { size: 14, isBold: true });
        left('How often', 64, top);
        ['80 litres', '240 litres'].forEach((size, at) => left(size, 224 + at * 100, top));
        ['every week', 'every month'].forEach((name, row) => {
          left(name, 64, top - 20 - row * 20);
          for (let at = 0; at < 2; at += 1) write(222 + at * 100, top - 24 - row * 20, 96, 16);
        });
        for (let row = 0; row <= 3; row += 1)
          line(60, top + 14 - row * 20, 420, top + 14 - row * 20);
        for (const x of [60, 220, 320, 420]) line(x, top + 14, x, top - 46);
      });
      left('Remarks', 60, 380);
      write(120, 376);
    });
    assert.equal(names.length, 9);
    assert.equal(names[0], 'Bins you have now, 80 litres, every week');
    assert.equal(names[7], 'Bins you want, 240 litres, every month');
    // Nothing else is called like that.
    assert.equal(names[8], 'Remarks');
  });

  it('names a box in a table by its column and its row', async () => {
    const { names, reasons } = await planOf(addPage => {
      const { left, line, tick } = addPage();
      left('Do you use', 64, 700);
      ['often', 'rarely', 'never'].forEach((text, at) => left(text, 230 + at * 80, 700));
      ['the library', 'the bus'].forEach((text, row) => {
        left(text, 64, 680 - row * 20);
        for (let at = 0; at < 3; at += 1) tick(235 + at * 80, 678 - row * 20);
      });
      for (let row = 0; row <= 3; row += 1) line(60, 714 - row * 20, 460, 714 - row * 20);
      for (const x of [60, 220, 300, 380, 460]) line(x, 714, x, 654);
    });
    assert.deepEqual(names.slice(0, 4), [
      'often, the library',
      'rarely, the library',
      'never, the library',
      'often, the bus'
    ]);
    assert.ok(!reasons.includes('form-label'));
  });

  it('names boxes by the words before them when nothing stands after the last one', async () => {
    const { names } = await planOf(addPage => {
      const { left, line, tick } = addPage();
      ['Alarm in the hall', 'Lamp above the door', 'Key in the box'].forEach((text, row) => {
        const y = 700 - row * 20;
        left(text, 64, y);
        left('Yes', 230, y);
        tick(315, y - 2);
        left('No', 350, y);
        tick(435, y - 2);
      });
      for (let row = 0; row <= 3; row += 1) line(60, 714 - row * 20, 460, 714 - row * 20);
      for (const x of [60, 220, 300, 340, 420, 460]) line(x, 714, x, 654);
    });
    assert.deepEqual(names.slice(0, 3), [
      'Yes, Alarm in the hall',
      'No, Alarm in the hall',
      'Yes, Lamp above the door'
    ]);
  });

  it('names a field by the words well below its line, but not by those of the next field', async () => {
    const { names } = await planOf(addPage => {
      const { left, line, write } = addPage();
      left('The applicant confirms that all statements are true and complete.', 60, 740);
      write(60, 660);
      line(60, 659, 280, 659);
      left('Place and date', 60, 641);
      write(320, 660);
      line(320, 659, 540, 659);
      left('Signature of the applicant', 320, 641);
    });
    assert.deepEqual(names, ['Place and date', 'Signature of the applicant']);
  });

  it('gives the narrow fields for single digits one name and a number', async () => {
    const { names } = await planOf(addPage => {
      const { left, write } = addPage();
      left('Please write clearly and use capital letters only.', 60, 740);
      left('Number of the account', 60, 690);
      for (let at = 0; at < 12; at += 1) write(60 + at * 22, 670, 13, 14);
    });
    assert.equal(names.length, 12);
    assert.equal(names[0], 'Number of the account (1/12)');
    assert.equal(names[11], 'Number of the account (12/12)');
  });

  it('lays fields that stand in rows below a drawn head as rows of the table', async () => {
    const { names, tables } = await planOf(addPage => {
      const { left, line, write } = addPage();
      const edges = [60, 160, 300, 500];
      ['Count', 'Key', 'Remark'].forEach((text, at) =>
        left(text, edges[at] + 4, 705, { isBold: true })
      );
      // The lines between the fields are borders of the fields: nothing on the page draws them.
      for (const y of [720, 698, 638]) line(60, y, 500, y);
      for (const x of edges) line(x, 720, x, 698);
      for (const x of [60, 500]) line(x, 698, x, 638);
      for (let row = 0; row < 3; row += 1) {
        for (let at = 0; at < 3; at += 1) {
          write(edges[at] + 1, 679 - row * 20, edges[at + 1] - edges[at] - 2, 18);
        }
      }
    });
    assert.equal(tables[0].length, 4);
    assert.equal(names.length, 9);
    assert.equal(names[0], 'Count, 1');
    assert.equal(names[8], 'Remark, 3');
  });
});

describe('files that broke a rule of PDF/UA-1', () => {
  it('repairs an entry of the metadata that makes all of it unreadable', () => {
    const { blocks } = keptMetadata(
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF
        xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""
        xmlns:a="http://example.com/a/" xmlns:b="http://example.com/b/">
        <a:From a:parseType="Resource"><b:id>1</b:id></a:From>
        <a:Odd a:mark="x"><b:id>2</b:id></a:Odd>
        <a:Note>kept</a:Note></rdf:Description></rdf:RDF></x:xmpmeta>`,
      () => false
    );
    assert.equal(blocks.length, 1);
    assert.match(blocks[0], /<a:From rdf:parseType="Resource"><b:id>1<\/b:id><\/a:From>/);
    assert.match(blocks[0], /<a:Note>kept<\/a:Note>/);
    assert.doesNotMatch(blocks[0], /a:Odd/);
  });

  it('finds a list of texts that counts further than one byte', () => {
    const mapOf = range =>
      readCharacterMap(
        new TextEncoder().encode(
          `1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange ${range} endbfrange`
        )
      );
    assert.equal(mapOf('<0000> <FFFF> <0000>').hasWideRange, true);
    assert.equal(mapOf('<0020> <00FF> <0020>').hasWideRange, false);
    assert.equal(mapOf('<0010> <0020> <00F8>').hasWideRange, true);
  });

  it('gives a code that shows nothing a sign that is allowed', async () => {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const font = context.register(
      context.obj({
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: 'Helvetica',
        Encoding: {
          Type: 'Encoding',
          BaseEncoding: 'WinAnsiEncoding',
          Differences: [128, PDFName.of('.notdef')]
        }
      })
    );
    const page = doc.addPage([595, 842]);
    page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
    const text = 'BT /F1 11 Tf 60 700 Td (The office is open\\200 on every working day) Tj ET';
    page.node.set(PDFName.of('Contents'), context.register(context.stream(text)));
    const { bytes } = await repairPdf(await doc.save(), { fileName: 'test.pdf', fontProgram });
    const repaired = await PDFDocument.load(bytes);
    const own = repaired.context.lookup(font);
    assert.ok(own.has(PDFName.of('FontDescriptor')));
    assert.doesNotMatch(String(own.lookup(PDFName.of('Encoding'))), /notdef/);
  });
});
