// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Forms in a repaired PDF: each field is read beside its own name, a grid of
 * names and fields is no table, and the titles of the sections are headings.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { arrangeFields } from '../services/documents/accessibility/engine/arrangeFields.js';
import { normalizePlan } from '../services/documents/accessibility/engine/normalizePlan.js';
import { openPdf, readDocument } from '../services/documents/accessibility/engine/readDocument.js';
import { planStructure } from '../services/documents/accessibility/engine/planStructure.js';
import { gathererOf } from '../services/documents/accessibility/engine/readingView.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const PROSE = [
  'Please fill in this form if you want to rent a room in the town hall for',
  'a meeting. We need the names of all people who are responsible for it, and',
  'we answer within two weeks after we have got everything that we need here.'
];

/** What is read of one page, top node by top node: `P Name [Name]`, a box as `[x Name]`. */
async function read(draw, onFile = () => {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const form = doc.getForm();
  let count = 0;
  const say = (text, x, y, { size = 10, font = plain } = {}) =>
    page.drawText(text, { x, y, size, font });
  const place = (field, x, y, width, height) =>
    field.addToPage(page, { x, y, width, height, borderWidth: 0 });
  say('Form for a room', 60, 790, { size: 18, font: bold });
  PROSE.forEach((line, at) => say(line, 60, 760 - at * 13));
  draw({
    say,
    title: (text, x, y) => say(text, x, y, { font: bold }),
    field: (x, y, width, height = 16) =>
      place(form.createTextField(`f${(count += 1)}`), x, y, width, height),
    box: (x, y) => place(form.createCheckBox(`f${(count += 1)}`), x, y, 10, 10),
    grid: (xs, ys) => {
      const line = (start, end) => page.drawLine({ start, end, thickness: 1 });
      for (const y of ys) line({ x: xs[0], y }, { x: xs.at(-1), y });
      for (const x of xs) line({ x, y: ys[0] }, { x, y: ys.at(-1) });
    }
  });
  const file = new Uint8Array(await doc.save({ useObjectStreams: false }));
  onFile(file);
  const { doc: opened, bytes } = await openPdf(file);
  const pages = await readDocument(bytes, opened);
  const plan = planStructure(pages, { doc: opened });
  const lettersIn = () => {
    const all = [];
    const visit = node => {
      for (const { keys = [], annotation, from = 0, to = Infinity } of node.content || []) {
        if (annotation !== undefined) all.push(`@${annotation}`);
        for (const key of keys) {
          const own = pages[0].characters.filter(({ text }) => text.key === key).length;
          for (let at = from; at < Math.min(to, own); at += 1) all.push(`${key}:${at}`);
        }
      }
      node.children?.forEach(visit);
    };
    plan.children.forEach(visit);
    return all.sort();
  };
  const before = lettersIn();
  arrangeFields(plan, pages);
  assert.deepEqual(lettersIn(), before, 'nothing gets lost or read twice');
  normalizePlan(plan, pages);
  const gather = gathererOf(pages);
  const tell = node => {
    const [item] = node.content || [];
    if (node.role === 'Form') {
      const field = pages[0].annotations.find(({ index }) => index === item.annotation);
      return `[${field.fieldType === 'Btn' ? 'x ' : ''}${node.label || ''}]`;
    }
    const own = item ? [gather({ ...node, text: undefined, children: undefined }).text] : [];
    return [...own, ...(node.children || []).map(tell)].join(' ').replace(/\s+/g, ' ').trim();
  };
  return plan.children
    .map(node => `${node.role} ${tell(node)}`)
    .slice(2)
    .flatMap(line => line.replace(/ (?=\[)/g, '\n').split('\n'));
}

describe('the fields of a form', () => {
  it('are read after their names when a grid holds names above fields', async () => {
    const said = await read(({ say, field, grid }) => {
      grid([60, 300, 520], [660, 642, 618, 600, 576]);
      say('Family name', 64, 647);
      say('First name', 304, 647);
      field(62, 620, 234, 20);
      field(302, 620, 214, 20);
      say('Street', 64, 605);
      say('Town', 304, 605);
      field(62, 578, 234, 20);
      field(302, 578, 214, 20);
      say('We keep these data until the meeting is over.', 60, 540);
    });
    const names = ['Family name', 'First name', 'Street', 'Town'];
    assert.deepEqual(
      said.filter(line => line !== 'P').map(line => line.replace(/^(P|Form) /, '')),
      [
        ...names.flatMap(name => [name, `[${name}]`]),
        'We keep these data until the meeting is over.'
      ]
    );
    assert.ok(!said.some(line => line.startsWith('Table')), said.join('\n'));
  });

  it('stay in a table whose heads name them', async () => {
    const said = await read(({ say, title, field, grid }) => {
      grid([60, 300, 520], [660, 642, 622, 602, 582]);
      title('What it is for', 64, 647);
      title('Amount in euros', 304, 647);
      [624, 604, 584].forEach(y => {
        field(62, y, 234);
        field(302, y, 214);
      });
      say('We keep these data until the meeting is over.', 60, 540);
    });
    assert.match(said.join(' '), /Table What it is for Amount in euros \[/);
  });

  it('follow the words on the line below them', async () => {
    const said = await read(({ say, field }) => {
      field(60, 560, 150);
      say('Place and date', 60, 548);
      say('We keep these data until the meeting is over.', 60, 500);
    });
    const at = said.findIndex(line => line.endsWith('Place and date'));
    assert.equal(said[at + 1]?.replace(/^(P|Form) /, ''), '[Place and date]', said.join('\n'));
  });

  it('leave the words that follow in the same drawn text where they are', async () => {
    let file;
    const said = await read(
      ({ say, field }) => {
        field(60, 560, 90);
        say('Date                                    Signature of the tenant', 60, 548);
        say('We keep these data until the meeting is over.', 60, 500);
      },
      bytes => (file = bytes)
    );
    const line = said.join(' ');
    assert.match(line, /Date \[Date\] Signature of the tenant/, line);
    // Both parts of the text have a place in the repaired file.
    const { report } = await repairPdf(file, { fontProgram });
    assert.ok(!JSON.stringify(report.needsPerson).includes('unreadable-text'));
    assert.equal(report.marks.unsplit, 0);
  });

  it('that are boxes to tick stand before their words, in columns too', async () => {
    const words = ['Chairs', 'Tables', 'Screen', 'Sound', 'Coffee', 'Stage'];
    const said = await read(({ say, box, grid }) => {
      grid([60, 210, 360, 510], [660, 640, 620]);
      words.forEach((word, at) => {
        const [x, y] = [64 + (at % 3) * 150, at < 3 ? 645 : 625];
        box(x, y);
        say(word, x + 16, y + 1);
      });
      say('We keep these data until the meeting is over.', 60, 580);
    });
    const line = said.join(' ');
    for (const word of words) assert.ok(line.includes(`[x ${word}] ${word}`), line);
    assert.ok(!line.includes('Table '), line);
  });
});

describe('the titles in a form', () => {
  it('are headings, but not the bold names of fields', async () => {
    const said = await read(({ say, title, field }) => {
      title('1.', 60, 690);
      say('Person', 80, 690);
      title('Family name', 60, 660);
      field(150, 656, 200);
      title('Costs of the room', 60, 610);
      say('A room costs 40 euros for each day, and 25 euros for half a day.', 60, 590);
      title('Signature', 60, 540);
    });
    const headings = said.filter(line => /^H\d/.test(line));
    assert.deepEqual(headings, ['H2 1. Person', 'H2 Costs of the room']);
    assert.ok(said.includes('P Family name'), said.join('\n'));
  });
});
