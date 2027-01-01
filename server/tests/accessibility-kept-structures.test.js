// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Files whose author has tagged them with care: their structure stays, and what is wrong in it is
 * mended or named all the same.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { freeDataRows } from '../services/documents/accessibility/engine/dataRows.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const name = text => PDFName.of(text);
const line = (text, x, y, { size = 11, font = 'F1' } = {}) => ({ text, x, y, size, font });

/**
 * A tagged file. Each page is a list of nodes `{ role, lines }` or `{ role, children }` in the order
 * of the tags; `lines: null` with `loose` draws text that no tag holds.
 */
async function tagged(pages, { lang, inOne = true } = {}) {
  const doc = await PDFDocument.create();
  const fonts = {
    F1: await doc.embedFont(StandardFonts.Helvetica),
    F2: await doc.embedFont(StandardFonts.HelveticaBold)
  };
  const { context } = doc;
  const [root, top] = [context.nextRef(), context.nextRef()];
  const kids = [];
  for (const nodes of pages) {
    const page = doc.addPage([595, 842]);
    for (const [key, { ref }] of Object.entries(fonts)) page.node.setFontDictionary(name(key), ref);
    let content = '';
    let count = 0;
    const show = ({ text, x, y, size, font }) =>
      `BT /${font} ${size} Tf ${x} ${y} Td (${text}) Tj ET\n`;
    const add = ({ role, lines, loose, children }, parent) => {
      if (loose) {
        content += loose.map(show).join('');
        return [];
      }
      const ref = context.nextRef();
      let K;
      if (children) K = children.flatMap(child => add(child, ref));
      else {
        K = count;
        content += `/${role} <</MCID ${count}>> BDC\n${lines.map(show).join('')}EMC\n`;
        count += 1;
      }
      context.assign(ref, context.obj({ Type: 'StructElem', S: role, P: parent, Pg: page.ref, K }));
      return [ref];
    };
    kids.push(...nodes.flatMap(node => add(node, top)));
    page.node.set(name('Contents'), context.register(context.stream(content)));
  }
  context.assign(
    top,
    context.obj({
      Type: 'StructElem',
      S: inOne ? 'Document' : 'Part',
      P: root,
      K: kids,
      ...(lang ? { Lang: PDFString.of(lang) } : {})
    })
  );
  context.assign(root, context.obj({ Type: 'StructTreeRoot', K: top }));
  doc.catalog.set(name('StructTreeRoot'), root);
  doc.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  return doc.save();
}

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const SENTENCES = [
  'The city looks after many parks and playgrounds for all people',
  'who live here, and it plants new trees along the streets in autumn.',
  'The offices are open from Monday to Friday in the morning.'
];
/** A text of three lines. */
const text = (x, y, size = 11) =>
  SENTENCES.map((words, at) => line(words, x, y - at * 14, { size }));
const chapters = Array.from({ length: 5 }, (_, at) => [
  {
    role: 'H1',
    lines: [line(`Chapter ${at + 1} about parks`, 60, 780 - at * 140, { size: 18, font: 'F2' })]
  },
  { role: 'P', lines: text(60, 750 - at * 140) },
  { role: 'P', lines: text(60, 700 - at * 140) }
]).flat();

const rolesIn = plan =>
  plan.children
    .flatMap(allIn)
    .map(({ role }) => role)
    .filter(role => /^(?:H\d|P)$/.test(role));

describe('a structure that is kept', () => {
  for (const inOne of [true, false]) {
    it(`keeps headings and paragraphs in a ${inOne ? 'Document' : 'Part'} with a language`, async () => {
      const bytes = await tagged([chapters], { lang: 'en-GB', inOne });
      const { plan, report } = await repairPdf(bytes, { fileName: 'test.pdf' });
      assert.equal(report.old.isKept, true);
      const roles = rolesIn(plan);
      assert.equal(roles.filter(role => role === 'H1').length, 5);
      assert.equal(roles.filter(role => role === 'P').length, 10);
    });
  }

  it('is looked at like any other one', async () => {
    const seen = [];
    const { report } = await repairPdf(await tagged([chapters], { lang: 'en-GB' }), {
      reviewPages: async requests => {
        seen.push(...requests.map(({ page }) => page));
        return new Map();
      }
    });
    assert.equal(report.old.isKept, true);
    assert.ok(seen.includes(0));
  });

  it('says which pages are read in another order than they are seen', async () => {
    const column = (x, from) =>
      Array.from({ length: 6 }, (_, at) => ({
        role: 'P',
        lines: [
          line(`Part ${from + at} of the text says`, x, 760 - at * 60),
          line(`what comes as number ${from + at}`, x, 746 - at * 60),
          line(`and it ends with ${from + at} dots.`, x, 732 - at * 60)
        ]
      }));
    const good = [...column(60, 1), ...column(330, 7)];
    const turned = [...column(330, 7), ...column(60, 1)];
    const bytes = await tagged([good, turned, good, good, good, good], { lang: 'en-GB' });
    const { report } = await repairPdf(bytes);
    assert.equal(report.old.isKept, true);
    const unsure = report.needsPerson.filter(({ reasons }) => reasons.includes('unsure-order'));
    assert.deepEqual(
      unsure.map(({ page }) => page),
      [2]
    );
  });

  it('names a page where a part of the text is said nowhere', async () => {
    const loose = Array.from({ length: 12 }, (_, at) =>
      line(`Rule ${at + 1} nobody has tagged`, 380, 760 - at * 16)
    );
    const bytes = await tagged([chapters, [...chapters, { loose }]], { lang: 'en-GB' });
    const { report, reading } = await repairPdf(bytes);
    const said = reading.map(({ text: words }) => words).join(' ');
    const isSaid = loose.every(({ text: words }) => said.includes(words));
    const isNamed = report.needsPerson.some(({ page }) => page === 2);
    assert.ok(isSaid || isNamed);
  });
});

describe('a first row that is one like all others', () => {
  /** A plan with tables of these rows, one on each page; the first row of each is marked as head. */
  function planOf(...tables) {
    let key = 0;
    const characters = [];
    const cellOf = (words, role) => {
      key += 1;
      const own = { key: String(key), matrix: [1, 0, 0, 1, 0, 0], fontSize: 10 };
      [...words].forEach((sign, at) =>
        characters.push({
          text: own,
          code: sign.codePointAt(0),
          x: at * 5,
          y: key * 12,
          box: [at * 5, key * 12, at * 5 + 5, key * 12 + 10]
        })
      );
      return { role, children: [], content: [{ page: 0, keys: [String(key)] }] };
    };
    const children = tables.map(rows => ({
      role: 'Table',
      children: rows.map((cells, at) => ({
        role: 'TR',
        children: cells.map((words, no) => cellOf(words, at && no ? 'TD' : 'TH'))
      }))
    }));
    const plan = { children };
    freeDataRows(plan, [
      { index: 0, pageBox: [0, 0, 600, 900], characters, shapes: [], annotations: [] }
    ]);
    return plan.children.map(table =>
      table.children.map(({ children: cells }) => cells.map(({ role }) => role).join(' '))
    );
  }
  const TREES = ['Lime', 'Oak', 'Ash', 'Elm', 'Yew', 'Fir'];
  const trees = (from, count) =>
    Array.from({ length: count }, (_, at) => [
      String(from + at),
      TREES[(from + at) % 6],
      `${10 + at},50`
    ]);

  it('is a row: its number and its values go on below it', () => {
    const [rows] = planOf(trees(289, 6));
    assert.equal(rows[0], 'TH TD TD');
  });

  it('goes on with the table of the page before, whose names count for it', () => {
    const tables = planOf([['Number', 'Tree', 'Height'], ...trees(1, 6)], trees(7, 6));
    assert.equal(tables.length, 1);
    assert.equal(tables[0].length, 13);
    assert.equal(tables[0][0], 'TH TH TH');
  });

  it('stays a head when it has names or years', () => {
    const [named, years] = planOf(
      [['Number', 'Tree', 'Height'], ...trees(1, 6)],
      [
        ['Town', '2021', '2022', '2023'],
        ...TREES.map((town, at) => [town, `${at + 3}1`, `${at + 2}4`, `${at + 1}7`])
      ]
    );
    assert.equal(named[0], 'TH TH TH');
    assert.equal(years[0], 'TH TH TH TH');
  });
});
