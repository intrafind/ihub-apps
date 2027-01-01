// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Budgets and gazettes: counted columns, grouped amounts, zeros of old scans, contents, signatures. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
/** The words of a node. Its own text does not know what is said for a part of it. */
const said = node => {
  const isDivided = allIn(node).some(({ actualText }) => actualText);
  const words = isDivided && node.children?.length ? node.children.map(said).join(' ') : node.text;
  return (node.actualText ?? words ?? (node.children || []).map(said).join(' '))
    .replace(/\s+/g, ' ')
    .trim();
};

async function planOf(draw, pages = 1) {
  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const strong = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let no = 0; no < pages; no += 1) {
    const page = doc.addPage([595, 842]);
    const left = (text, x, y, font = normal) => page.drawText(text, { x, y, size: 10, font });
    const right = (text, x, y) => left(text, x - normal.widthOfTextAtSize(text, 10), y);
    const line = (x0, y0, x1, y1) =>
      page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7 });
    await draw({ left, right, line, strong, no });
  }
  const { plan, report, reading } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  return {
    nodes,
    words: reading
      .map(({ text }) => text)
      .join(' ')
      .replace(/\s+/g, ' '),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons),
    tables: nodes
      .filter(({ role }) => role === 'Table')
      .map(table =>
        allIn(table)
          .filter(({ role }) => role === 'TR')
          .map(({ children }) =>
            children.map(cell => `${cell.role === 'TH' ? '*' : ''}${said(cell)}`)
          )
      )
  };
}

/** A drawn table with the lines of its names, a row that counts, and the values. */
function budget({ left, right, line }, { zero = '0', last: sign = '§ 2' } = {}) {
  left('The budget of the town is changed as follows', 60, 760);
  const columns = [60, 250, 330, 410, 490];
  const names = [
    ['', 'so far', 'more', 'less', 'and now'],
    ['', 'in the plan', 'by', 'by', 'in all'],
    ['', 'Euro', 'Euro', 'Euro', 'Euro'],
    ['1', '2', '3', '4', '5']
  ];
  const rows = [
    ['Income', '30.356.200', '551.400', '394.600', '30.513.000'],
    ['Expenses', '32.841.600', '1.078.300', '21.800', '33.898.100'],
    ['Other income', '0', zero, '0', '0'],
    ['Investments', '1.417.300', '301.800', '12.000', '1.707.100'],
    ['Loans', '2.212.300', '18.000', '303.800', '1.926.500']
  ];
  let y = 740;
  for (const row of [...names, ...rows, ['', '', sign]]) {
    line(60, y + 13, 560, y + 13);
    row.forEach((text, at) => {
      if (!text) return;
      if (at && /^[\dO]/.test(text)) right(text, columns[at] + 65, y);
      else left(text, columns[at] + 5, y);
    });
    y -= 18;
  }
  line(60, y + 13, 560, y + 13);
  for (const at of [...columns, 560]) line(at, 753, at, y + 13);
  left('The loans for the investments of the town are not changed by this statute.', 60, y - 10);
}

describe('the table of a budget', () => {
  it('has all lines of names above the row that counts the columns as its head', async () => {
    const { tables } = await planOf(tools => budget(tools));
    const head = tables[0].filter(row => row.slice(1).every(cell => cell.startsWith('*')));
    assert.equal(head.length, 4);
    assert.deepEqual(head.at(-1), ['*1', '*2', '*3', '*4', '*5']);
  });

  it('does not end with the sign of the next paragraph', async () => {
    const { tables, words } = await planOf(tools => budget(tools));
    assert.match(tables[0].at(-1)[0], /Loans/);
    assert.match(words, /1\.926\.500 § 2 The loans/);
  });
});

describe('zeros that were read as letters', () => {
  it('says a zero among amounts and before a currency', async () => {
    const { tables, words, reasons } = await planOf(tools => {
      budget(tools, { zero: 'O' });
      tools.left('The sum of the loans is set to O Euro, and the office O is closed.', 60, 500);
    });
    assert.equal(tables[0].find(([name]) => /Other/.test(name))[2], '0');
    assert.match(words, /set to 0 Euro, and the office O is/);
    assert.equal(reasons.includes('unsure-numbers'), false);
  });

  const fees = ({ left, right, no }) => {
    const town = ['Aldorf', 'Bergen', 'Cella', 'Dornau', 'Elsdorf'][no];
    left(`Fees of the last years in the town of ${town}`, 60, 760);
    [`${no + 1}20.000`, `3${no}.500`, 'C', `7${no}.100`, `9${no}.200`].forEach((amount, at) => {
      left(`${['Water', 'Waste', 'Parks', 'Roads', 'Baths'][at]} in ${town}`, 60, 730 - 16 * at);
      right(amount, 260, 730 - 16 * at);
      right(`${no + 1}.${at}00`, 360, 730 - 16 * at);
    });
  };

  it('asks a person about another round letter', async () => {
    const { tables, reasons } = await planOf(fees);
    assert.equal(tables[0].find(([name]) => /Parks/.test(name))[1], 'C');
    assert.ok(reasons.includes('unsure-numbers'));
  });

  it('asks nobody about a letter that stands for something on many pages', async () => {
    const { reasons } = await planOf(fees, 5);
    assert.equal(reasons.includes('unsure-numbers'), false);
  });
});

describe('a few amounts with the name of their group', () => {
  it('is read row by row', async () => {
    const { tables } = await planOf(({ left, right }) => {
      left('The plan of the association for the year is', 60, 760);
      const rows = [
        ['in the budget:', 'for the income', '18.075.800 Euro'],
        ['', 'for the expenses', '17.783.550 Euro'],
        ['', 'surplus', '292.250 Euro'],
        ['in the assets:', 'for the receipts', '5.145.750 Euro'],
        ['', 'for the payments', '5.145.750 Euro']
      ];
      rows.forEach(([group, name, amount], at) => {
        const y = 734 - 13 * at - (at > 2 ? 13 : 0);
        if (group) left(group, 60, y);
        left(name, 200, y);
        right(amount, 460, y);
      });
      left('and the members have agreed to it in their last meeting of the year.', 60, 650);
    });
    assert.deepEqual(tables[0], [
      ['*in the budget:', '*for the income', '18.075.800 Euro'],
      ['*for the expenses', '17.783.550 Euro'],
      ['*surplus', '292.250 Euro'],
      ['*in the assets:', '*for the receipts', '5.145.750 Euro'],
      ['*for the payments', '5.145.750 Euro']
    ]);
  });
});

describe('a name over several lines of a row', () => {
  it('stays one row when values stand beside two of them', async () => {
    const { tables } = await planOf(({ left, line }) => {
      const rows = [
        [['Subject'], ['Measure'], ['Fee']],
        [['Check of a house'], ['each check'], ['75']],
        [
          ['Fee for the town on works', 'that it has done at the', 'public sewers'],
          ['each joint at the', 'public sewer', 'each sewer'],
          ['', '50', '100']
        ],
        [['Check of a drain'], ['each check'], ['60']]
      ];
      let y = 740;
      for (const row of rows) {
        line(60, y + 13, 500, y + 13);
        row.forEach((lines, column) =>
          lines.forEach((text, at) => text && left(text, [65, 255, 425][column], y - 13 * at))
        );
        y -= 13 * row[0].length + 6;
      }
      line(60, y + 13, 500, y + 13);
      for (const at of [60, 250, 420, 500]) line(at, 753, at, y + 13);
    });
    assert.equal(tables[0].length, 4);
    assert.match(tables[0][2][0], /works that it has done at the public sewers/);
  });
});

describe('contents with the page beside the first line', () => {
  it('says the number behind the whole entry', async () => {
    const { words } = await planOf(({ left, right }) => {
      const entries = [
        [['Notice on the election of the state', 'parliament in October'], '813'],
        [['Order of the town on the opening', 'of the shops in the centre'], '815'],
        [['Accounts of the last year'], '819'],
        [['Invitation to the council'], '821']
      ];
      let y = 740;
      for (const [lines, page] of entries) {
        right(page, 520, y);
        for (const text of lines) {
          left(text, 60, y);
          y -= 12;
        }
        y -= 10;
      }
    });
    assert.match(words, /state parliament in October 813/);
    assert.match(words, /opening of the shops in the centre 815/);
  });
});

describe('contents with the page beside the last line', () => {
  it('keeps each number with its own entry', async () => {
    const { words } = await planOf(({ left, right }) => {
      const lines = [
        ['Arrivals', '16'],
        ['Results of the new forecast for the', ''],
        ['old town until the year', '18'],
        ['Births', '21'],
        ['Marriages in the town', '24']
      ];
      lines.forEach(([text, page], at) => {
        left(text, 60, 740 - 12 * at);
        if (page) right(page, 520, 740 - 12 * at);
      });
    });
    assert.match(
      words,
      /Arrivals 16 Results of the new forecast for the old town until the year 18/
    );
  });
});

describe('two people who sign side by side', () => {
  it('are read one after the other', async () => {
    const { words } = await planOf(({ left }) => {
      left('This statute comes into force on the day after it has been made known.', 60, 740);
      left('Martin Brookfield', 60, 680);
      left('Christel Waterman', 340, 680);
      left('Chairman of the', 60, 667);
      left('Managing director', 340, 667);
      left('general assembly', 60, 654);
      left('The statute can be seen in the town hall during the usual hours.', 60, 600);
    });
    assert.match(
      words,
      /Martin Brookfield Chairman of the general assembly Christel Waterman Managing director/
    );
  });
});

describe('short forms beside what they mean', () => {
  it('are no people who sign', async () => {
    const { words } = await planOf(({ left }) => {
      left('The short forms of this report have these meanings in all of its tables.', 60, 740);
      left('Mio. Euro', 60, 700);
      left('Millionen Euro', 260, 700);
      left('Mio. Tonnen', 60, 687);
      left('Millionen Tonnen', 260, 687);
    });
    assert.match(words, /Mio\. Euro Millionen Euro/);
  });
});

describe('bold lines over tables', () => {
  it('count as headings of what stands below them', async () => {
    const { nodes } = await planOf(({ left, right, line, strong }) => {
      left('Visitors of the museum', 60, 790, strong);
      left('The museum counts its visitors every day, and the numbers of the last years', 60, 772);
      left('are shown here by month and by the kind of ticket that they have bought.', 60, 760);
      left('Most of them come in summer, and only a few in the weeks of the winter.', 60, 748);
      ['old building', 'new building', 'garden', 'tower', 'barn', 'mill'].forEach((title, no) => {
        const top = 715 - 75 * no;
        left(`In the ${title}`, 60, top, strong);
        ['Month', 'May', 'June'].forEach((name, at) => {
          const y = top - 18 - 13 * at;
          line(60, y + 9.5, 400, y + 9.5);
          left(name, 65, y);
          right(at ? `${1200 + 37 * at * (no + 1)}` : 'Adults', 260, y);
          right(at ? `${300 + 11 * at * (no + 1)}` : 'Children', 380, y);
        });
        line(60, top - 48, 400, top - 48);
      });
      for (let at = 0; at < 6; at += 1)
        left(`The rooms of house ${at + 1} are open from ten in the morning.`, 60, 230 - 30 * at);
    });
    const heads = nodes.filter(({ role }) => /^H\d$/.test(role)).map(said);
    assert.ok(heads.includes('Visitors of the museum'), heads.join('|'));
  });
});
