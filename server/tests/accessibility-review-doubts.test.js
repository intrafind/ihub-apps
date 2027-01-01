// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The second look at a page: each doubt is only settled by an answer about it, what is not read is
 * shown, and two tables beside each other are parted.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { applyReview } from '../services/documents/accessibility/engine/applyReview.js';
import { nameOfLink } from '../services/documents/accessibility/engine/linkNames.js';
import { normalizePlan } from '../services/documents/accessibility/engine/normalizePlan.js';
import { planStructure } from '../services/documents/accessibility/engine/planStructure.js';
import { openPdf, readDocument } from '../services/documents/accessibility/engine/readDocument.js';
import { readingView } from '../services/documents/accessibility/engine/readingView.js';
import {
  blocksOf,
  describeBlocks
} from '../services/documents/accessibility/engine/reviewBlocks.js';
import { reviewPlan } from '../services/documents/accessibility/engine/reviewPlan.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { partTables, repeatedHeads } from '../services/documents/accessibility/engine/twoTables.js';
import { answerOf, messagesFor } from '../services/documents/accessibility/service/reviewPages.js';

const NOTHING = { verdict: 'wrong', harm: 'small', problems: [], order: [], roles: [] };
const RIGHT = { ...NOTHING, verdict: 'right', harm: 'none' };
const right = (...abouts) => abouts.map(about => ({ about, found: 'right' }));

const SENTENCES = [
  'The city looks after many parks and playgrounds for all people who',
  'live here, and it plants new trees along the streets every autumn.'
];

/** The plan of pages on which `draw` has drawn something. */
async function planned(...draws) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const draw of draws) {
    const page = doc.addPage([595, 842]);
    draw({
      field: (name, x, y) =>
        doc.getForm().createTextField(name).addToPage(page, { x, y, width: 200, height: 16 }),
      link: box =>
        page.node.addAnnot(
          doc.context.register(
            doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: box, Border: [0, 0, 0] })
          )
        ),
      say: (text, x, y, size = 11) => page.drawText(text, { x, y, size, font }),
      line: (x0, y0, x1, y1) =>
        page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 1 })
    });
  }
  const file = new Uint8Array(await doc.save({ useObjectStreams: false }));
  const opened = await openPdf(file);
  const pages = await readDocument(opened.bytes, opened.doc);
  const plan = planStructure(pages, { doc: opened.doc });
  return { doc: opened.doc, file, plan, pages };
}
const prose = ({ say }) => SENTENCES.forEach((text, at) => say(text, 60, 720 - 14 * at));
/** A table with lines, whose cells stand at these places. */
const grid =
  (rows, xs, top = 600) =>
  page => {
    prose(page);
    rows.forEach((row, at) =>
      row.forEach((text, column) => page.say(text, xs[column] + 5, top - 14 - 20 * at))
    );
    rows.concat([0]).forEach((_, at) => page.line(xs[0], top - 20 * at, xs.at(-1), top - 20 * at));
    for (const x of xs) page.line(x, top, x, top - 20 * rows.length);
  };

const tablesIn = (plan, pages) =>
  blocksOf(plan, pages).flatMap(({ blocks }) =>
    blocks.flatMap(({ rows }) => (rows ? [rows.map(cells => cells.map(({ text }) => text))] : []))
  );
const lettersOf = (plan, pages) =>
  readingView(plan, pages)
    .flatMap(({ text }) => [...text.replace(/\s/g, '')])
    .sort()
    .join('');

const FEES = [
  ['Persons', 'Fee', 'Persons', 'Fee'],
  ['one', '8.55', 'five', '31.30'],
  ['two', '12.90', 'six', '35.65'],
  ['three', '17.20', 'seven', '40.10']
];
const XS = [60, 150, 240, 330, 420];
const PARTS = [0, 2].map(from => FEES.map(row => row.slice(from, from + 2)));

describe('doubts about a page', () => {
  /** The reasons of a page that had `reasons` and got these answers, and the lists that were shown. */
  async function reasonsAfter(reasons, ...answers) {
    const { plan, pages } = await planned(prose);
    normalizePlan(plan, pages);
    plan.pages[0].reasons = [...reasons];
    const texts = [];
    await reviewPlan(plan, pages, async ([request]) => {
      texts.push(request.text);
      return new Map([[0, answers[texts.length - 1]]]);
    });
    return { left: plan.pages[0].reasons, texts };
  }
  const both = ['unsure-order', 'unsure-table'];

  it('are each settled only by an answer about it', async () => {
    for (const [doubts, left] of [
      [right('order', 'tables'), []],
      [right('order'), ['unsure-table']],
      [right('tables'), ['unsure-order']],
      [[], both],
      [undefined, both],
      [[...right('order'), { about: 'tables', found: 'unsure' }], ['unsure-table']],
      [[...right('order', 'tables'), { about: 'tables', found: 'wrong' }], ['unsure-table']],
      // What nobody asked for counts when it is not right.
      [[...right('order', 'tables'), { about: 'pictures', found: 'wrong' }], ['picture-text']]
    ]) {
      const result = await reasonsAfter(both, { ...RIGHT, doubts });
      assert.deepEqual(result.left, left, JSON.stringify(doubts));
    }
  });

  it('are asked for by name, and only what is in doubt', async () => {
    const { texts } = await reasonsAfter(['unsure-table'], RIGHT);
    assert.match(texts[0], /answer it in "doubts":\n- {2}tables: /);
    assert.doesNotMatch(texts[0], /- {2}order: /);
    const none = await reasonsAfter([], RIGHT);
    assert.doesNotMatch(none.texts[0], /"doubts"/);
  });

  it('stay when another mistake was mended', async () => {
    const mended = { ...NOTHING, problems: ['headings'], roles: [{ id: 1, role: 'H1' }] };
    const one = { ...mended, problems: ['order', 'headings'] };
    const last = await reasonsAfter([], one, RIGHT);
    assert.match(last.texts[1], /- {2}order: /);
    assert.deepEqual(last.left, ['unsure-order']);
    const settled = await reasonsAfter([], one, { ...RIGHT, doubts: right('order') });
    assert.deepEqual(settled.left, []);
  });

  it('about a scan go only when its letters were compared', async () => {
    const scan = ['read-from-scan'];
    assert.deepEqual((await reasonsAfter(scan, RIGHT)).left, scan);
    const compared = { ...RIGHT, doubts: right('letters') };
    assert.deepEqual((await reasonsAfter(scan, compared)).left, []);
    for (const more of ['unsure-numbers', 'unreadable-text'])
      assert.deepEqual((await reasonsAfter([...scan, more], compared)).left, [...scan, more]);
  });

  it('are asked for on a page with loose labels or several fields', async () => {
    const asked = async (draw, change = () => {}) => {
      const { plan, pages } = await planned(draw);
      change(pages[0]);
      normalizePlan(plan, pages);
      let text = '';
      await reviewPlan(plan, pages, async ([request]) => {
        text = request.text;
        return new Map([[0, RIGHT]]);
      });
      return { text, reasons: plan.pages[0].reasons || [] };
    };
    const labels = await asked(page => {
      prose(page);
      ['12', 'Mill', '7', 'Lake', '31', 'E 4'].forEach((text, at) =>
        page.say(text, 80 + 130 * (at % 3) + 17 * at, 560 - 83 * at, 9 + at)
      );
    });
    assert.match(labels.text, /- {2}order: /);
    assert.ok(labels.reasons.includes('unsure-order'));
    const fields = await asked(page => {
      prose(page);
      ['Name', 'Street'].forEach((text, at) => {
        page.say(text, 60, 600 - 40 * at);
        page.field(text, 150, 596 - 40 * at);
      });
    });
    assert.match(fields.text, /- {2}fields: /);
    assert.ok(fields.reasons.includes('form-label'));
  });

  it('are taken from an answer, without what is none', () => {
    const doubts = [...right('order'), { about: 'weather', found: 'right' }, { about: 'tables' }];
    const answer = answerOf(JSON.stringify({ ...RIGHT, doubts }));
    assert.deepEqual(answer.doubts, right('order'));
    assert.deepEqual(answerOf(JSON.stringify(RIGHT)).doubts, []);
    const [{ content }] = messagesFor({ png: new Uint8Array(), text: '' });
    assert.match(content, /"apart"/);
  });
});

describe('what is not read', () => {
  /** Two pages; the text of the second one went into a picture of the first one. */
  async function swallowed() {
    const { plan, pages } = await planned(prose, prose);
    normalizePlan(plan, pages);
    const own = plan.children.filter(({ content, children }) =>
      JSON.stringify([content, children]).includes('"page":1')
    );
    const items = [];
    const collect = node => {
      items.push(...(node.content || []));
      node.children?.forEach(collect);
    };
    own.forEach(collect);
    plan.children = plan.children.filter(node => !own.includes(node));
    plan.children.push({
      id: 900,
      role: 'Figure',
      content: [{ ...items[0], page: 0, keys: [] }, ...items]
    });
    return { plan, pages };
  }

  it('is shown when a picture of the page before has taken it', async () => {
    const { plan, pages } = await swallowed();
    const text = describeBlocks(blocksOf(plan, pages)[1]);
    assert.match(text, /nobody hears them: "The city looks after many parks/);
    for (const [answer, left] of [
      [RIGHT, ['picture-text', 'silent-text']],
      [{ ...RIGHT, doubts: right('pictures') }, undefined]
    ]) {
      const { plan, pages } = await swallowed();
      await reviewPlan(
        plan,
        pages,
        async requests => new Map(requests.map(({ page }) => [page, answer]))
      );
      assert.deepEqual(plan.pages[1].reasons?.length ? plan.pages[1].reasons : undefined, left);
    }
  });

  it('is shown also when it is only a year, and all of it is counted', async () => {
    const { plan, pages } = await planned(page => {
      prose(page);
      for (let at = 0; at < 15; at += 1)
        page.say(String(2010 + at), 100 + 60 * (at % 5), 600 - 90 * Math.floor(at / 5));
    });
    normalizePlan(plan, pages);
    plan.children = plan.children.slice(0, 1);
    const text = describeBlocks(blocksOf(plan, pages)[0]);
    assert.match(text, /not read:\n\d+ {2}text "2010/);
  });
});

describe('two tables beside each other', () => {
  it('are parted where the heads begin again', async () => {
    const { plan, pages } = await planned(grid(FEES, XS));
    const before = lettersOf(plan, pages);
    partTables(plan, pages);
    normalizePlan(plan, pages);
    assert.deepEqual(tablesIn(plan, pages), PARTS);
    assert.equal(lettersOf(plan, pages), before);
  });

  it('are parted in a repair, where a link gets the words under it as its name', async () => {
    const { file } = await planned(page => {
      grid(FEES, XS)(page);
      page.say('Opening hours', 60, 300);
      page.link([58, 297, 140, 312]);
    });
    const { plan, pages, report } = await repairPdf(file, { fontProgram });
    assert.deepEqual(tablesIn(plan, pages), PARTS);
    assert.ok(!report.needsPerson.some(({ reasons }) => reasons.includes('link-text')));
  });

  it('are one table when the heads are not names that come back in the same order', () => {
    assert.deepEqual(repeatedHeads([['a street', 'no', 'a street', 'no']]), [2]);
    assert.deepEqual(
      repeatedHeads([['place', 'phone', 'place', 'phone', 'place', 'phone']]),
      [2, 4]
    );
    for (const heads of [
      ['plan', 'plan', 'plan', 'plan'],
      ['name', 'plan', 'real', 'plan', 'real'],
      ['12', '13', '12', '13'],
      ['place', 'phone', 'place', 'mail'],
      ['place', '', 'place', '']
    ])
      assert.equal(repeatedHeads([heads]), null, heads.join());
  });

  it('are parted by whoever looks at the page', async () => {
    const other = FEES.map((row, at) => (at ? row : ['Persons', 'Fee', 'Bins', 'Price']));
    const { plan, pages } = await planned(grid(other, XS));
    partTables(plan, pages);
    normalizePlan(plan, pages);
    assert.equal(tablesIn(plan, pages).length, 1);
    const before = lettersOf(plan, pages);
    const view = blocksOf(plan, pages)[0];
    const { number } = view.blocks.find(({ rows }) => rows);
    const part = (columns, heads = {}) =>
      applyReview(plan, pages, view, {
        tables: [
          { id: number, headRows: 1, headColumns: 1, asText: 'no', apart: columns, ...heads }
        ]
      });
    for (const wrong of [[1], [9], ['x']])
      assert.deepEqual(part(wrong).refused, ['wrong-count'], String(wrong));
    assert.deepEqual(part([3]).refused, []);
    normalizePlan(plan, pages);
    assert.deepEqual(
      tablesIn(plan, pages),
      [0, 2].map(from => other.map(row => row.slice(from, from + 2)))
    );
    const [first, second] = blocksOf(plan, pages)[0].blocks.filter(({ rows }) => rows);
    for (const { headRows, headColumns } of [first, second])
      assert.deepEqual([headRows, headColumns], [1, 1]);
    assert.equal(lettersOf(plan, pages), before);
  });
});

describe('the name of a link without words', () => {
  it('is what stands under it, at its target or before it', async () => {
    const { doc, pages } = await planned(
      ({ say }) => {
        say('More about parks', 60, 700);
        say('Opening hours', 60, 600);
      },
      ({ say }) => say('Fees for benches', 60, 500)
    );
    const sources = doc.getPages();
    const name = (box, target = '') => nameOfLink({ box, target }, pages[0], pages, sources);
    assert.deepEqual(name([58, 597, 200, 612]).own, 'Opening hours');
    assert.deepEqual(name([150, 697, 170, 712]), { own: '', other: 'More about parks' });
    const to = `[ ${sources[1].ref} /XYZ 59 512 0 ]`;
    assert.equal(name([400, 300, 420, 320], to).other, 'Fees for benches');
    assert.deepEqual(name([400, 300, 420, 320], '[ 99 0 R /XYZ 59 512 0 ]'), {
      own: '',
      other: ''
    });
    assert.deepEqual(name([400, 300, 420, 320]), { own: '', other: '' });
  });
});
