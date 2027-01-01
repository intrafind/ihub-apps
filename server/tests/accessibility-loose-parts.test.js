// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables whose parts do not say by themselves what belongs to what: two rows in one cell, names of
 * columns and rows that stand loose, a later part without the names of its rows. And short texts
 * beside each other that are no table at all.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDict, PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { namelessRows } from '../services/documents/accessibility/engine/namelessRows.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const INTRO = 'This page was made for a test and says nothing about any real place or person.';

/** A page drawn by `draw({ write, box })`, and repaired. */
async function repaired(draw) {
  const doc = await PDFDocument.create();
  const [plain, bold] = [
    await doc.embedFont(StandardFonts.Helvetica),
    await doc.embedFont(StandardFonts.HelveticaBold)
  ];
  const page = doc.addPage([595, 842]);
  const write = (text, x, y, { size = 10, isBold = false } = {}) =>
    page.drawText(text, { x, y, size, font: isBold ? bold : plain });
  const box = (x, y, width, height) =>
    page.drawRectangle({
      x,
      y,
      width,
      height,
      borderWidth: 0.6,
      borderColor: rgb(0.3, 0.3, 0.3)
    });
  write(INTRO, 60, 770);
  draw({ write, box });
  return repairPdf(new Uint8Array(await doc.save({ useObjectStreams: false })));
}

const allOf = nodes => nodes.flatMap(node => [node, ...allOf(node.children || [])]);
const textOf = node => node.text ?? (node.children || []).map(textOf).filter(Boolean).join(' ');
const tablesOf = ({ plan }) => allOf(plan.children).filter(({ role }) => role === 'Table');
const rowsOf = table =>
  allOf([table])
    .filter(({ role }) => role === 'TR')
    .map(({ children }) => children.map(cell => `${cell.role} ${textOf(cell)}`.trim()));
const reasonsOf = ({ report }) => report.needsPerson.flatMap(({ reasons }) => reasons);
const textsOf = ({ plan }) =>
  allOf(plan.children)
    .filter(({ role }) => /^(?:P|H\d|LBody)$/.test(role))
    .map(textOf)
    .join('\n');

describe('two rows in one cell', () => {
  const COLUMNS = [60, 180, 240, 300, 360, 420];
  /** A box for each column, and one level below the other in it. */
  const grid = ({ write, box }, rows) => {
    let y = 720;
    for (const levels of rows) {
      const height = 8 + 12 * levels.length;
      COLUMNS.slice(0, -1).forEach((x, at) => {
        box(x, y - height, COLUMNS[at + 1] - x, height);
        levels.forEach((cells, level) => {
          if (cells[at]) write(cells[at], x + 4, y - 13 - 12 * level);
        });
      });
      y -= height;
    }
  };
  const HEAD = [['District', 'Year', 'Entitled', 'Voters', 'Invalid']];

  it('are parted where a name stands on the line of each value', async () => {
    const result = await repaired(page =>
      grid(page, [
        HEAD,
        [
          ['Old School', '1994', '983', '642', '2'],
          ['', '%', '', '65.3', '0.3']
        ],
        [
          ['Town Hall', '1994', '1100', '650', '3'],
          ['', '%', '', '59.1', '0.5']
        ],
        [
          ['Museum', '1994', '1209', '731', '7'],
          ['', '%', '', '60.5', '1.0']
        ]
      ])
    );
    const rows = rowsOf(tablesOf(result)[0]).map(row => row.map(text => text.slice(3)));
    assert.equal(rows.length, 7);
    assert.deepEqual(rows[1].slice(-4), ['1994', '983', '642', '2']);
    assert.deepEqual(rows[2].slice(-4), ['%', '', '65.3', '0.3']);
    assert.ok(!reasonsOf(result).includes('unsure-table'));
  });

  it('stay as they are when a name only goes on below its values', async () => {
    const result = await repaired(page =>
      grid(page, [
        HEAD,
        [
          ['School in the', '1994', '983', '642', '2'],
          ['old town', '', '', '', '']
        ],
        [
          ['Hall of the', '1994', '1100', '650', '3'],
          ['town', '', '', '', '']
        ],
        [
          ['House of the', '1994', '1209', '731', '7'],
          ['museum', '', '', '', '']
        ]
      ])
    );
    const rows = rowsOf(tablesOf(result)[0]);
    assert.equal(rows.length, 4);
    assert.match(rows[1][0], /School in the old town/);
  });
});

describe('names that stand loose', () => {
  const COLUMNS = [60, 90, 250, 320, 390, 460];
  const NAMES = [
    ['No.'],
    ['Kind of income', 'and expense'],
    ['Result', '2021'],
    ['Budget', '2022'],
    ['Changed', 'budget', '2022'],
    ['Result', '2022']
  ];
  const BODY = [
    ['1', 'Taxes', '9,120', '9,300', '9,350', '9,410'],
    ['2', 'Grants', '4,210', '4,150', '4,150', '4,260'],
    ['3', 'Fees', '1,780', '1,810', '1,840', '1,795'],
    ['4', 'Interest', '120', '115', '110', '118'],
    ['5', 'Other income', '640', '655', '650', '702']
  ];

  for (const isCounted of [true, false]) {
    it(`above a table become its head${isCounted ? ', also over a row that counts' : ''}`, async () => {
      const result = await repaired(({ write, box }) => {
        NAMES.forEach((lines, at) =>
          lines.forEach((text, line) => write(text, COLUMNS[at], 720 - 12 * line))
        );
        const top = 680;
        const rows = [...(isCounted ? [['', '1', '2', '3', '4', '5']] : []), ...BODY];
        rows.forEach((cells, row) =>
          cells.forEach((text, at) => {
            box(COLUMNS[at] - 4, top - 18 * (row + 1), (COLUMNS[at + 1] ?? 530) - COLUMNS[at], 18);
            if (text) write(text, COLUMNS[at], top - 18 * (row + 1) + 5);
          })
        );
      });
      const [table, ...others] = tablesOf(result);
      assert.equal(others.length, 0);
      const rows = rowsOf(table);
      assert.deepEqual(
        rows[0].slice(1),
        [
          'Kind of income and expense',
          'Result 2021',
          'Budget 2022',
          'Changed budget 2022',
          'Result 2022'
        ].map(text => `TH ${text}`)
      );
      assert.equal(rows.length, BODY.length + (isCounted ? 2 : 1));
      assert.doesNotMatch(textsOf(result), /Budget/);
    });
  }
});

describe('names left beside a table of numbers', () => {
  const STREETS = [
    'Abbey Road',
    'Baker Street',
    'Cherry Lane',
    'Dover Street',
    'Elm Grove',
    'Field Way'
  ];
  const DAYS = [
    ['6', '2', '6', '4'],
    ['1', '6', '4', '2'],
    ['3', '8', '2', '3'],
    ['7', '3', '4', '1'],
    ['1', '6', '4', '2'],
    ['2', '6', '5', '2']
  ];
  const draw = names => page => {
    names.forEach((text, row) => text && page.write(text, 60, 700 - 13 * row));
    DAYS.forEach((cells, row) =>
      cells.forEach((text, at) => {
        page.box(150 + 24 * at, 696 - 13 * row, 24, 13);
        page.write(text, 159 + 24 * at, 700 - 13 * row);
      })
    );
  };

  it('become the names of its rows when each row has one', async () => {
    const result = await repaired(draw(STREETS));
    const [table] = tablesOf(result);
    assert.deepEqual(
      rowsOf(table),
      STREETS.map((name, row) => [`TH ${name}`, ...DAYS[row].map(text => `TD ${text}`)])
    );
    assert.doesNotMatch(textsOf(result), /Cherry/);
  });

  it('stay texts when a row has none', async () => {
    const result = await repaired(draw(STREETS.map((name, row) => (row === 2 ? '' : name))));
    assert.match(textsOf(result), /Abbey Road/);
  });
});

describe('a later part of a table without the names of its rows', () => {
  const COLUMNS = [60, 200, 270, 340, 410];
  const STOPS = ['Market', 'Town Hall', 'Station', 'Old Mill', 'North Park'];
  const times = (hour, minutes) =>
    STOPS.map((_, stop) =>
      minutes.map(minute => `${hour}.${String(minute + 4 * stop).padStart(2, '0')}`)
    );
  const rows = ({ write }, list, top, options) =>
    list.forEach((cells, row) =>
      cells.forEach((text, at) => {
        if (text) write(text, COLUMNS[at], top - 16 * row, options);
      })
    );
  const first = times(8, [2, 12, 22, 32]);
  const second = times(9, [5, 15, 25, 35]);
  const named = list => list.map((values, at) => [STOPS[at], ...values]);
  const nameless = list => list.map(values => ['', ...values]);
  const byId = table => new Map(allOf([table]).map(node => [node.id, node]));
  const namesOf = (table, text) => {
    const cell = allOf([table]).find(node => node.role === 'TD' && textOf(node) === text);
    return (cell.headers || []).map(id => textOf(byId(table).get(id)));
  };

  it('has the names of the first part: a timetable with a head for each part', async () => {
    const result = await repaired(page => {
      rows(page, [['Bus', '101', '103', '105', '107']], 720, { isBold: true });
      rows(page, named(first), 704);
      rows(page, [['', '109', '111', '113', '115']], 612, { isBold: true });
      rows(page, nameless(second), 596);
    });
    const [table, ...others] = tablesOf(result);
    assert.equal(others.length, 0);
    assert.deepEqual(namesOf(table, '9.13'), ['Station', '109']);
    assert.deepEqual(namelessRows(result.plan, result.pages), []);
    assert.ok(!reasonsOf(result).includes('unsure-table'));
  });

  it('has the names of the first part and its own title: prices', async () => {
    const result = await repaired(page => {
      rows(page, [['Ticket', 'Child', 'Adult', 'Family', 'Group']], 720, {
        isBold: true
      });
      rows(page, named(first), 704);
      page.write('On Sundays', 60, 612);
      rows(page, nameless(second), 596);
    });
    const [table, ...others] = tablesOf(result);
    assert.equal(others.length, 0);
    assert.deepEqual(namesOf(table, '9.13'), ['On Sundays', 'Station', 'Child']);
    assert.ok(!reasonsOf(result).includes('unsure-table'));
  });

  it('has the names of the first part when each of three parts is drawn as a table', async () => {
    const result = await repaired(page => {
      const ruled = (list, top, from) =>
        list.forEach((cells, row) =>
          cells.forEach((text, at) => {
            if (at < from) return;
            page.box(
              COLUMNS[at] - 4,
              top - 16 * row - 5,
              (COLUMNS[at + 1] ?? 480) - COLUMNS[at],
              16
            );
            page.write(text, COLUMNS[at], top - 16 * row, { isBold: !row && top === 720 });
          })
        );
      ruled([['Ticket', 'Child', 'Adult', 'Family', 'Group'], ...named(first)], 720, 0);
      page.write('On Sundays', 60, 606);
      ruled(nameless(second), 580, 1);
      page.write('With sauna', 60, 482);
      ruled(nameless(times(10, [1, 11, 21, 31])), 456, 1);
    });
    const [table, ...others] = tablesOf(result);
    assert.equal(others.length, 0);
    assert.deepEqual(namesOf(table, '9.13'), ['On Sundays', 'Station', 'Child']);
    assert.deepEqual(namesOf(table, '10.47'), ['With sauna', 'North Park', 'Group']);
    assert.ok(!reasonsOf(result).includes('unsure-table'));
  });

  it('says these names in the file, by the cells they stand in', async () => {
    const result = await repaired(page => {
      rows(page, [['Ticket', 'Child', 'Adult', 'Family', 'Group']], 720, {
        isBold: true
      });
      rows(page, named(first), 704);
      page.write('On Sundays', 60, 612);
      rows(page, nameless(second), 596);
    });
    const doc = await PDFDocument.load(result.bytes);
    const elements = doc.context
      .enumerateIndirectObjects()
      .map(([, object]) => object)
      .filter(object => object instanceof PDFDict && object.has(PDFName.of('S')));
    const roleOf = object => object.lookup(PDFName.of('S')).decodeText();
    const ids = new Map(
      elements
        .filter(object => object.has(PDFName.of('ID')))
        .map(object => [object.lookup(PDFName.of('ID')).decodeText(), roleOf(object)])
    );
    const wanted = elements.flatMap(object => {
      const own = object.lookup(PDFName.of('A'));
      const names = own instanceof PDFDict && own.lookup(PDFName.of('Headers'));
      return names ? [names.asArray().map(id => id.decodeText())] : [];
    });
    assert.equal(wanted.length, 20);
    for (const names of wanted) {
      assert.equal(names.length, 3);
      for (const id of names) assert.equal(ids.get(id), 'TH');
    }
    const root = doc.catalog.lookup(PDFName.of('StructTreeRoot'));
    const list = root.lookup(PDFName.of('IDTree')).lookup(PDFName.of('Names')).asArray();
    const sorted = list.filter((_, at) => at % 2 === 0).map(id => id.asString());
    assert.deepEqual(sorted, [...sorted].sort());
    assert.equal(sorted.length, ids.size);
  });

  for (const [what, list, title] of [
    ['it has one row less', second.slice(0, 4), 'On Sundays'],
    ['nothing tells it from the first part', second, '']
  ]) {
    it(`goes to a person when ${what}`, async () => {
      const result = await repaired(page => {
        rows(page, [['Ticket', 'Child', 'Adult', 'Family', 'Group']], 720, {
          isBold: true
        });
        rows(page, named(first), 704);
        if (title) page.write(title, 60, 612);
        rows(page, nameless(list), title ? 596 : 624);
      });
      assert.ok(!allOf(result.plan.children).some(({ headers }) => headers));
      assert.ok(reasonsOf(result).includes('unsure-table'));
    });
  }
});
