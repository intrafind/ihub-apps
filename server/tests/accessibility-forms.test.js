// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Forms in a repaired PDF: each field is read beside its own name, a grid of
 * names and fields is no table, and the titles of the sections are headings.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFHexString, PDFName, StandardFonts } from 'pdf-lib';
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

describe('the fields of several persons side by side', () => {
  const NAMES = ['Name', 'Street', 'Town'];

  it('are read person by person, each with a heading and in the names of the fields', async () => {
    const said = await read(({ say, title, field }) => {
      ['Mother', 'Father', 'Child'].forEach((person, column) => {
        const x = 60 + column * 160;
        title(person, x + 40, 690);
        NAMES.forEach((name, row) => {
          say(name, x, 670 - row * 40);
          field(x, 646 - row * 40, 150);
        });
      });
      say('We keep these data until the meeting is over, and then we delete all of them.', 60, 530);
    });
    assert.deepEqual(
      said
        .filter(line => line !== 'P')
        .map(line => line.replace(/^(P|Form) /, ''))
        .slice(0, 21),
      ['Mother', 'Father', 'Child'].flatMap(person => [
        `H2 ${person}`,
        ...NAMES.flatMap(name => [name, `[${person}: ${name}]`])
      ])
    );
  });

  it('are read by their numbers', async () => {
    const said = await read(({ say, field, grid }) => {
      grid([60, 80, 300, 320, 540], [700, 660, 620, 580]);
      for (let at = 0; at < 6; at += 1) {
        const [x, y] = [at < 3 ? 60 : 300, 700 - (at % 3) * 40];
        say(`${at + 1}.`, x + 4, y - 24);
        say('Family name, first name', x + 24, y - 12);
        field(x + 22, y - 36, 210, 20);
      }
      say('We keep these data until the meeting is over.', 60, 540);
    });
    const line = said.join(' ');
    const places = [1, 2, 3, 4, 5, 6].map(at => line.indexOf(`${at}. Family name, first name`));
    assert.ok(
      places.every((place, at) => place > (places[at - 1] ?? -1)),
      line
    );
    assert.ok(!line.includes('Table '), line);
  });

  it('stay in a table when only its unit is repeated', async () => {
    const said = await read(({ say, title, field, grid }) => {
      grid([60, 200, 370, 540], [700, 680, 660, 640, 620]);
      ['Month', 'Pay', 'Bonus'].forEach((name, at) => title(name, 64 + [0, 140, 310][at], 686));
      [664, 644, 624].forEach(y => {
        field(62, y - 2, 120);
        for (const x of [204, 374]) {
          field(x, y - 2, 110);
          say('EUR', x + 120, y);
        }
      });
      say('We keep these data until the meeting is over.', 60, 580);
    });
    const line = said.join(' ');
    assert.ok(line.indexOf('Bonus') < line.indexOf('EUR'), line);
    assert.equal(line.match(/\[[^\]]*\] EUR/g)?.length, 6, line);
  });
});

describe('the lines of a form', () => {
  it('are read from left to right, also when their words are not quite level', async () => {
    const said = await read(({ say, field }) => {
      [600, 576, 552].forEach(y => {
        say('from', 60, y);
        field(90, y + 1, 90, 14);
        say('to', 190, y - 1);
        field(210, y + 2, 90, 14);
        say('euros a day for', 310, y + 4);
        field(400, y + 5, 60, 14);
        say('days', 470, y + 5);
      });
      say('We keep these data until the meeting is over.', 60, 500);
    });
    const line = said.join(' ').replace(/ P /g, ' ');
    const own = /from \[[^\]]*\] to \[[^\]]*\] euros a day for \[[^\]]*\] days/g;
    assert.equal(line.match(own)?.length, 3, line);
  });

  it('keep a box before its words when these stand on two lines', async () => {
    const said = await read(({ say, box }) => {
      say('Which heating do you have?', 60, 640);
      [60, 180, 300].forEach(x => box(x, 600));
      say('electric', 76, 614);
      say('drive', 76, 602);
      say('gas', 196, 602);
      say('heat from', 316, 614);
      say('the air', 316, 602);
      say('We keep these data until the meeting is over.', 60, 540);
    });
    const line = said.join(' ').replace(/ P /g, ' ');
    assert.match(
      line,
      /\[x electric drive\] electric drive \[x gas\] gas \[x heat from the air\] heat from the air/
    );
  });

  it('say all lines of the words behind a box', async () => {
    const said = await read(({ say, box }) => {
      say('I need for the room:', 60, 660);
      box(60, 638);
      say('a key for the back door and the permit under', 76, 640);
      say('§ 9 of the rules for the house', 76, 628);
      box(60, 606);
      say('tables and chairs', 76, 608);
    });
    const names = said.join(' ').match(/\[x [^\]]*\]/g);
    assert.deepEqual(names, [
      '[x a key for the back door and the permit under § 9 of the rules for the house]',
      '[x tables and chairs]'
    ]);
  });

  it('take the words before them when the boxes stand behind their words', async () => {
    const said = await read(({ say, box }) => {
      say('With music:', 60, 660);
      say('yes', 200, 660);
      box(220, 658);
      say('no', 260, 660);
      box(276, 658);
      say('We keep these data until the meeting is over.', 60, 600);
    });
    assert.deepEqual(said.join(' ').match(/\[x [^\]]*\]/g), ['[x yes]', '[x no]']);
  });

  it('hold a box and its words when a table has a column for the boxes', async () => {
    const words = ['New radiators', 'New pumps', 'New pipes', 'New boiler'];
    const said = await read(({ say, box, grid }) => {
      grid([60, 90, 520], [700, 676, 652, 628, 604]);
      words.forEach((word, at) => {
        box(70, 683 - at * 24);
        say(word, 96, 685 - at * 24);
      });
      say('We keep these data until the meeting is over.', 60, 560);
    });
    const line = said.join(' ');
    for (const word of words) assert.ok(line.includes(`[x ${word}] ${word}`), line);
    assert.ok(!line.includes('Table '), line);
  });
});

describe('the names an author gave the fields', () => {
  /** The names in the repaired file, in the order of the fields. */
  async function namesAfter(names, tooltips) {
    let file;
    await read(
      ({ say, field }) => {
        names.forEach((name, at) => {
          field(60, 640 - at * 50, 200);
          say(name, 60, 628 - at * 50);
        });
        say('We keep these data until the meeting is over.', 60, 300);
      },
      bytes => (file = bytes)
    );
    const doc = await PDFDocument.load(file);
    const fields = doc.getForm().getFields();
    fields.forEach((field, at) => {
      field.acroField.setPartialName(names[at]);
      if (tooltips[at])
        field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(tooltips[at]));
    });
    const { bytes, report } = await repairPdf(new Uint8Array(await doc.save()), { fontProgram });
    const repaired = await PDFDocument.load(bytes);
    return {
      names: repaired
        .getForm()
        .getFields()
        .map(({ acroField }) => acroField.dict.lookup(PDFName.of('TU')).decodeText()),
      isFlagged: JSON.stringify(report.needsPerson).includes('form-label')
    };
  }
  const NAMES = ['Street', 'Postal code', 'Town', 'Bank'];

  it('are corrected when they have slipped to the next field, or say nothing', async () => {
    const { names, isFlagged } = await namesAfter(NAMES, [
      'Street',
      'Street',
      'Postal code',
      'undefined'
    ]);
    assert.deepEqual([names, isFlagged], [NAMES, false]);
  });

  it('say for whom they are when the same is asked of several persons', async () => {
    let file;
    await read(
      ({ say, title, field }) => {
        ['Mother', 'Father'].forEach((person, column) => {
          const x = 60 + column * 240;
          title(person, x + 40, 690);
          ['Name', 'Street', 'Town'].forEach((name, row) => {
            say(name, x, 670 - row * 40);
            field(x, 646 - row * 40, 200);
          });
        });
        say('We keep these data until the meeting is over.', 60, 500);
      },
      bytes => (file = bytes)
    );
    const doc = await PDFDocument.load(file);
    const tooltip = PDFHexString.fromText('Name as in the passport');
    for (const at of [0, 3]) {
      doc.getForm().getFields()[at].acroField.dict.set(PDFName.of('TU'), tooltip);
    }
    const { bytes } = await repairPdf(new Uint8Array(await doc.save()), { fontProgram });
    const names = (await PDFDocument.load(bytes))
      .getForm()
      .getFields()
      .map(({ acroField }) => acroField.dict.lookup(PDFName.of('TU')).decodeText());
    assert.deepEqual(names, [
      'Mother: Name as in the passport',
      'Mother: Street',
      'Mother: Town',
      'Father: Name as in the passport',
      'Father: Street',
      'Father: Town'
    ]);
  });

  it('stay when they say more or something else than the page', async () => {
    const own = ['Street of the tenant', 'Five digits', 'Where you live', 'Bank'];
    const { names, isFlagged } = await namesAfter(NAMES, own);
    assert.deepEqual([names, isFlagged], [own, false]);
  });
});

describe('a box that is called yes or no', () => {
  const namesOf = async draw => {
    let file;
    await read(draw, bytes => (file = bytes));
    const { plan } = await repairPdf(file, { fontProgram });
    const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
    const forms = plan.children.flatMap(allIn).filter(({ role }) => role === 'Form');
    return forms.map(({ label }) => label);
  };

  it('says what is asked', async () => {
    const names = await namesOf(({ say, box }) => {
      ['Do you need music in the room?', 'Will you bring your own food?'].forEach((text, at) => {
        const y = 660 - at * 40;
        say(text, 60, y);
        box(300, y - 2);
        say('yes', 315, y);
        box(360, y - 2);
        say('no', 375, y);
      });
    });
    assert.deepEqual(names, [
      'yes, Do you need music in the room?',
      'no, Do you need music in the room?',
      'yes, Will you bring your own food?',
      'no, Will you bring your own food?'
    ]);
  });

  it('does not take the answer of another box for its question', async () => {
    const names = await namesOf(({ say, box }) => {
      ['Room with a stage', 'Room with a kitchen', 'yes'].forEach((text, at) => {
        box(60, 658 - at * 20);
        say(text, 76, 660 - at * 20);
      });
    });
    assert.deepEqual(names, ['Room with a stage', 'Room with a kitchen', 'yes']);
  });
});

describe('the words around a field', () => {
  it('are its name above it, and not the value of the field before it', async () => {
    const said = await read(({ say, field }) => {
      say('Number of the contract', 60, 672);
      say('AB12XY0034567', 60, 656);
      say('Number of the customer', 200, 672);
      field(200, 652, 180);
    });
    assert.ok(said.join('\n').includes('[Number of the customer]'), said.join('\n'));
  });

  it('are no headings when they are names in larger letters', async () => {
    const names = ['Family name', 'First name', 'Street', 'Postal code', 'Town', 'Telephone'];
    const said = await read(({ say, field }) => {
      names.concat('Bank', 'Occupation').forEach((name, at) => {
        say(name, 60, 680 - at * 50, { size: 12 });
        say('in capital letters', 60, 666 - at * 50, { size: 7 });
        field(300, 656 - at * 50, 100);
      });
    });
    assert.deepEqual(
      said.filter(line => /^H\d/.test(line)),
      []
    );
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
