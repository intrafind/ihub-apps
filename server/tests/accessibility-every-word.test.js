// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words that got lost or stood in the wrong place without a note: signs that are explained, names of
 * sections in the head of a page, links in links, small traffic lights, heads of the next part of a
 * table that are not the same, and an author's tables with the texts of one cell in another.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { describeAnnotations } from '../services/documents/accessibility/engine/annotationNodes.js';
import { normalizePlan } from '../services/documents/accessibility/engine/normalizePlan.js';
import { joinTables } from '../services/documents/accessibility/engine/structure/flow.js';
import { hasTornTables } from '../services/documents/accessibility/engine/tornTables.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { pdf } from './helpers/pdfFixture.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const textIn = node => node.text ?? (node.children || []).map(textIn).join(' ').trim();

async function readPages(pages) {
  const { plan, report } = await repairPdf(await pdf(pages), {
    fileName: 'test.pdf',
    language: 'de'
  });
  return {
    plan,
    read: plan.children.map(textIn).join('\n'),
    nodes: plan.children.flatMap(allIn),
    reasonsOf: page => report.needsPerson.find(own => own.page === page)?.reasons || []
  };
}

const PROSE = [
  'Die Gemeinde hat im letzten Jahr viele Wege am Fluss erneuert und neue Bänke gestellt,',
  'damit alle Menschen dort auch an heißen Tagen gut sitzen und sich ausruhen können. Mehr',
  'dazu steht im Bericht des Bauamts, der im Rathaus ausliegt und auch im Netz steht.'
];

describe('signs that are explained', () => {
  const list =
    signs =>
    (_, { write }) => {
      write('Zeichenerklärungen', 60, 760, { font: 'bold' });
      signs.forEach(([sign, words], at) => {
        write(sign, 60, 730 - at * 14);
        write(words, 88, 730 - at * 14);
      });
      PROSE.forEach((text, at) => write(text, 60, 560 - at * 14));
    };

  it('says a dot with what it stands for', async () => {
    const { read } = await readPages([
      list([
        ['0', 'weniger als die Hälfte von 1, jedoch mehr als nichts'],
        ['.', 'Zahlenwert unbekannt oder geheim zu halten'],
        ['x', 'Aussage nicht sinnvoll'],
        ['/', 'keine Angabe, da nicht genau genug']
      ])
    ]);
    assert.match(read, /(?:^|\n)\. ?Zahlenwert unbekannt oder geheim zu halten/);
  });
});

describe('the name of a section in the head of a page', () => {
  const NAMES = ['Ziele', 'Daten', 'Verfahren', 'Kosten', 'Rechte', 'Fristen', 'Ausblick'];
  const pages = NAMES.flatMap((name, at) =>
    // One section fits on a page, the others need three.
    Array.from({ length: at === 3 ? 1 : 3 }, (__, no) => (_, { write }) => {
      write('Bericht über die Wege am Fluss', 60, 810, { size: 9 });
      write(`Abschnitt ${name} im Einzelnen`, 60, 796, { size: 9 });
      if (!no) write(`Abschnitt ${name} im Einzelnen`, 60, 700, { font: 'bold', size: 15 });
      PROSE.forEach((text, line) => write(text, 60, 660 - line * 14));
      PROSE.forEach((text, line) => write(`${no + 1}. ${text}`, 60, 600 - line * 14));
    })
  );

  it('is said once, as the heading, also when no other page has it', async () => {
    const { read, nodes, reasonsOf } = await readPages(pages);
    assert.equal(read.match(/Abschnitt Kosten im Einzelnen/g)?.length, 1);
    const own = nodes.find(({ text }) => text === 'Abschnitt Kosten im Einzelnen');
    assert.match(own.role, /^H\d$/);
    assert.ok(!reasonsOf(10).includes('silent-text'), reasonsOf(10).join());
  });
});

describe('a link', () => {
  const plan = () => ({
    children: [
      {
        id: 1,
        role: 'P',
        children: [
          {
            id: 2,
            role: 'Link',
            children: [
              {
                id: 3,
                role: null,
                content: [
                  { page: 0, annotation: 0 },
                  { page: 0, keys: ['0'] }
                ]
              }
            ]
          }
        ]
      }
    ]
  });

  it('of the author gets no second link around the place to click', () => {
    const own = plan();
    normalizePlan(own, [{ index: 0, annotations: [{ index: 0, subtype: 'Link' }] }]);
    const links = own.children.flatMap(allIn).filter(({ role }) => role === 'Link');
    assert.equal(links.length, 1);
    const items = allIn(links[0]).flatMap(({ content = [] }) => content);
    assert.ok(items.some(({ annotation }) => annotation === 0));
    assert.ok(items.some(({ keys }) => keys?.includes('0')));
  });

  const nameFor = async contents => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const { context } = doc;
    const annotation = context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [10, 10, 60, 20],
      Contents: PDFString.of(contents)
    });
    page.node.set(PDFName.of('Annots'), context.obj([context.register(annotation)]));
    const entry = { index: 0, subtype: 'Link', contents, box: [10, 10, 60, 20] };
    const characters = [...'Tab.3'].map((sign, at) => ({
      code: sign.codePointAt(0),
      box: [12 + at * 5, 11, 17 + at * 5, 19]
    }));
    describeAnnotations(doc, [{ index: 0, annotations: [entry], characters }], new Map());
    const own = page.node.Annots().lookup(0, PDFDict).lookup(PDFName.of('Contents'));
    assert.ok(own instanceof PDFString || own instanceof PDFHexString);
    return own.decodeText();
  };

  it('that a program called GoTo is called what stands under it', async () => {
    assert.equal(await nameFor('GoTo'), 'Tab.3');
  });

  it('keeps the words of its author', async () => {
    assert.equal(await nameFor('Zur Tabelle 3'), 'Zur Tabelle 3');
  });
});

/** Small round pictures of one colour, each cut into strips. */
function lights(page, doc) {
  const { context } = doc;
  const images = new Map();
  const imageOf = color => {
    const key = `L${color.join('x')}`;
    if (!images.has(key)) {
      const stream = context.stream(new Uint8Array(color), {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 1,
        Height: 1,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8
      });
      page.node.setXObject(PDFName.of(key), context.register(stream));
      images.set(key, key);
    }
    return key;
  };
  let content = '';
  const draw = (x, y, color) => {
    for (let at = 0; at < 10; at += 1) {
      const half = Math.sqrt(16 - (at - 4.5) ** 2 * 0.64);
      content += `q 0.8 0 0 ${(2 * half).toFixed(2)} ${x + at * 0.8} ${(y - half).toFixed(2)} cm /${imageOf(color)} Do Q\n`;
    }
  };
  const finish = () => page.node.addContentStream(context.register(context.stream(content)));
  return { draw, finish };
}

describe('small traffic lights beside the values of a table', () => {
  const GREEN = [20, 140, 40];
  const YELLOW = [250, 210, 20];
  const ROWS = [
    ['Wege', '36,7%', GREEN],
    ['Bäume', '70,3%', YELLOW],
    ['Brücken', '12,5%', GREEN],
    ['Spielplätze', '75,1%', YELLOW]
  ];
  const page =
    colours =>
    (own, { write, doc }) => {
      const line = (x0, y0, x1, y1) =>
        own.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7 });
      for (let row = 0; row <= 5; row += 1) line(60, 760 - row * 18, 460, 760 - row * 18);
      for (const x of [60, 260, 460]) line(x, 670, x, 760);
      write('Vorhaben', 64, 747, { font: 'bold' });
      write('Ausgaben', 264, 747, { font: 'bold' });
      const { draw, finish } = lights(own, doc);
      ROWS.forEach(([name, value], row) => {
        write(name, 64, 729 - row * 18);
        write(value, 420, 729 - row * 18);
        draw(264, 733 - row * 18, colours[row]);
      });
      finish();
      PROSE.forEach((text, at) => write(text, 60, 600 - at * 14));
    };
  const wordsIn = nodes => nodes.filter(({ role }) => role === 'Figure').map(({ alt }) => alt);

  it('are said by their colour, and need nobody', async () => {
    const { nodes, reasonsOf } = await readPages([page(ROWS.map(([, , color]) => color))]);
    assert.deepEqual(wordsIn(nodes), ['Punkt, grün', 'Punkt, gelb', 'Punkt, grün', 'Punkt, gelb']);
    assert.ok(!reasonsOf(1).includes('unsure-table'), reasonsOf(1).join());
  });

  it('are the marks of a list when all are the same', async () => {
    const { nodes } = await readPages([page(ROWS.map(() => GREEN))]);
    assert.ok(!wordsIn(nodes).some(alt => /Punkt/.test(alt)));
  });
});

describe('the head of the next part of a table', () => {
  const table = (page, heads, value) => ({
    kind: 'table',
    page,
    rows: 2,
    columns: heads.length,
    isDrawn: true,
    headRows: 1,
    box: [50, 100, 550, 700],
    cells: [heads, heads.map(() => value)].flatMap((texts, row) =>
      texts.map((text, column) => ({
        row,
        column,
        rowSpan: 1,
        colSpan: 1,
        box: [50 + column * 100, 0, 150 + column * 100, 10],
        blocks: [
          {
            kind: 'text',
            lines: [{ text, u0: 50 + column * 100, u1: 90 + column * 100, glyphs: [] }]
          }
        ]
      }))
    )
  });
  const join = again => {
    const left = [];
    const textOf = cell => cell.blocks[0].lines[0].text;
    const [whole] = joinTables(
      [
        table(0, ['Bereich', 'Ansatz 2024', 'Ertrag', 'Aufwand', 'Saldo'], '5'),
        table(1, again, '6')
      ],
      cell => left.push(textOf(cell)),
      ({ headRows }) => headRows
    );
    return { left, said: whole.cells.map(textOf) };
  };

  it('is left out when it says the same', () => {
    const { left } = join(['Bereich', 'Ansatz 2024', 'Ertrag', 'Aufwand', 'Saldo']);
    assert.equal(left.length, 5);
  });

  it('is said when one of its names is another one', () => {
    const { left, said } = join(['Bereich', 'Ansatz 2025', 'Ertrag', 'Aufwand', 'Saldo']);
    assert.deepEqual(left, []);
    assert.ok(said.includes('Ansatz 2025'));
  });
});

describe('a table of the author over several pages', () => {
  const LEFTS = [50, 150, 450];
  const LONG = 'Der Anteil muss im Mittel des Jahres erreicht werden.';
  /** Each row: `[page, isHead, texts]`, a text as `[words, column it stands in]`. */
  const build = rows => {
    const pages = [0, 1, 2].map(index => ({ index, characters: [] }));
    let count = 0;
    const cell = (page, role, parts) => ({
      role,
      content: parts.map(([words, column]) => {
        const key = String((count += 1));
        const text = { key };
        [...words].forEach((sign, at) => {
          const left = LEFTS[column] + at * 4;
          pages[page].characters.push({
            code: sign.codePointAt(0),
            text,
            box: [left, 0, left + 4, 8]
          });
        });
        return { page, keys: [key] };
      })
    });
    const children = rows.map(([page, isHead, ...cells]) => ({
      role: 'TR',
      children: cells.map(parts => cell(page, isHead ? 'TH' : 'TD', parts))
    }));
    return [{ children: [{ role: 'Table', children: [{ role: 'TBody', children }] }] }, pages];
  };
  const head = page => [page, true, [['Nr.', 0]], [['Beschreibung', 1]], [['Relevanz', 2]]];
  const good = (page, no) => [page, false, [[no, 0]], [[LONG, 1]], [['Haus', 2]]];
  const torn = (page, no) => [
    page,
    false,
    [],
    [[no, 0]],
    [
      [LONG, 1],
      ['Haus', 2]
    ]
  ];

  it('is torn when its head comes back and sentences hang in the cells of others', () => {
    const rows = [
      ...[head(0), good(0, '1'), good(0, '2')],
      ...[head(1), torn(1, '3'), good(1, '4')],
      ...[head(2), torn(2, '5'), good(2, '6'), good(2, '7')]
    ];
    assert.equal(hasTornTables(...build(rows)), true);
  });

  it('is fine when only its head comes back', () => {
    const rows = [0, 1, 2].flatMap(page => [head(page), good(page, '1'), good(page, '2')]);
    assert.equal(hasTornTables(...build(rows)), false);
  });
});
