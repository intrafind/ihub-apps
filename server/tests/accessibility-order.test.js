// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What is read after what: blocks side by side, articles around a picture, dates and events, a
 * sentence with a blank, names above their fields. And amounts that are struck out.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
const textIn = node => node.text ?? (node.children || []).map(textIn).join(' ').trim();

/** The texts of a page in the order they are read; `draw` gets helpers to draw on it. */
async function readIn(draw) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  const picture = await doc.embedPng(PICTURE);
  let fields = 0;
  const left = (text, x, y, { size = 10, isBold = false } = {}) =>
    page.drawText(text, { x, y, size, font: isBold ? bold : plain });
  draw({
    left,
    lines: (texts, x, y, step = 12) => texts.forEach((text, at) => left(text, x, y - at * step)),
    widthOf: (text, size = 10) => plain.widthOfTextAtSize(text, size),
    line: (x0, y0, x1, y1) =>
      page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 0.7 }),
    picture: (x, y, width, height) => page.drawImage(picture, { x, y, width, height }),
    ground: (x, y, width, height) =>
      page.drawRectangle({ x, y, width, height, color: rgb(0.8, 0.8, 0.8) }),
    write: (x, y, width, height = 14) => {
      const field = doc.getForm().createTextField(`Feld${(fields += 1)}`);
      field.addToPage(page, { x, y, width, height, borderWidth: 0 });
    }
  });
  const { plan, report } = await repairPdf(await doc.save(), { fileName: 'test.pdf' });
  const nodes = plan.children.flatMap(allIn);
  return {
    nodes,
    text: plan.children.map(textIn).join('\n').replace(/\s+/g, ' '),
    reasons: report.needsPerson.flatMap(({ reasons }) => reasons)
  };
}

/** Whether the parts come one after the other. */
function assertOrder(text, parts) {
  const places = parts.map(part => text.indexOf(part));
  assert.ok(
    places.every((place, at) => place >= 0 && (!at || place > places[at - 1])),
    `${parts.map((part, at) => `${part}: ${places[at]}`).join(', ')}\n${text}`
  );
}

/** One grey dot, to be drawn as large as a picture. */
const PICTURE =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqAcAAIUAgUW0RjgAAAAASUVORK5CYII=';

const INTRO = [
  'Bitte senden Sie den ausgefüllten Antrag mit allen Unterlagen an die Stelle, die hier',
  'genannt ist. Wir prüfen ihn und melden uns innerhalb von zwei Wochen bei Ihnen.'
];

describe('the order in which a page is read', () => {
  it('reads an address to its end before the persons beside it', async () => {
    const { text } = await readIn(({ left, lines }) => {
      left('Antrag auf Auskunft', 60, 780, { size: 18, isBold: true });
      // Written line by line, as a table without lines does it.
      const rows = [
        ['Kreisamt Musterland', 'Ansprechpartner:'],
        ['Bauabteilung', 'Frau Amsel'],
        ['Seestraße 1', 'Herr Buchfink'],
        ['12345 Musterstadt', 'Herr Dohle']
      ];
      rows.forEach(([address, person], at) => {
        left(address, 60, 740 - at * 12);
        left(person, 330, 740 - at * 12, { isBold: !at });
      });
      lines(INTRO, 60, 640);
    });
    assertOrder(text, ['Kreisamt', 'Bauabteilung', '12345 Musterstadt', 'Ansprechpartner', 'Frau']);
  });

  it('goes on below a picture before it reads the end of the sentence in the next column', async () => {
    const first = [
      'Der Garten am Fluss ist seit dem Frühjahr',
      'wieder offen. Viele Menschen kommen am',
      'Wochenende mit dem Rad oder zu Fuß und',
      'bleiben dort bis zum Abend auf der Wiese.'
    ];
    const lower = [
      'Im Haus daneben gibt es Kaffee und Kuchen',
      'aus der Region, und im Sommer spielen dort',
      'jeden Freitag Gruppen aus der Stadt und dem'
    ];
    const second = [
      'ganzen Umland. Der Eintritt ist immer frei,',
      'eine Spende hilft dem Verein bei der Pflege',
      'der alten Bäume. Wer helfen möchte, meldet',
      'sich im Büro am Tor oder schreibt uns.'
    ];
    const { text } = await readIn(({ lines, picture }) => {
      lines(first, 60, 700);
      lines(second, 310, 700);
      picture(60, 450, 480, 180);
      lines(lower, 60, 420);
      lines(
        ['Neu ist auch der Spielplatz am Ufer.', 'Er ist aus Holz und hat eine Rutsche.'],
        310,
        420
      );
    });
    assertOrder(text, ['Der Garten', 'Im Haus daneben', 'ganzen Umland', 'Neu ist auch']);
  });

  it('keeps the last line of a paragraph above a heading with its sentence', async () => {
    const { text } = await readIn(({ left, lines }) => {
      lines(INTRO, 60, 800);
      lines(
        [
          'In besonderen Fällen kann die Übernahme der ganzen Gebühr durch andere Personen',
          'beantragt werden.'
        ],
        100,
        736
      );
      left('§ 2', 60, 706, { isBold: true });
      left('Anmeldung und Aufnahme', 110, 706, { isBold: true });
      lines(
        [
          'Anmeldungen nimmt das Büro der Schule während des ganzen Jahres entgegen und',
          'bestätigt sie danach mit einem Brief an die Familie.'
        ],
        100,
        682
      );
    });
    assertOrder(text, ['andere Personen beantragt werden.', '§ 2', 'Anmeldung und']);
  });

  it('reads each of two headings side by side with the text below it', async () => {
    const { text } = await readIn(({ left, lines }) => {
      left('Was im Frühjahr geschieht', 60, 780, { size: 18, isBold: true });
      left('Konzert mit Lesung', 60, 720, { size: 13, isBold: true });
      left('Tanz in der Halle', 320, 720, { size: 13, isBold: true });
      lines(
        [
          'Ein Abend mit Gedichten und Liedern aus',
          'dem alten Paris. Zwei Gäste lesen vor und',
          'spielen dazu auf der Geige und am Klavier.'
        ],
        60,
        686
      );
      lines(
        [
          'Die Gruppe zeigt ihr neues Stück über das',
          'Meer. Danach sind alle eingeladen, mit den',
          'Tänzern zu reden und selbst zu tanzen.'
        ],
        320,
        686
      );
    });
    assertOrder(text, ['Konzert', 'Ein Abend', 'Klavier', 'Tanz in der', 'Die Gruppe']);
  });

  it('says each year with its event, also the one at the head of a column', async () => {
    const events = [
      ['1999', 'Das neue Bad wird nach langer Bauzeit eröffnet.'],
      ['2004', 'Der Verein feiert sein Fest mit vielen Gästen.'],
      ['2008', 'Die Schule zieht in ein größeres Haus am Markt.'],
      ['2013', 'Der Park am See ist nun für alle offen.'],
      ['2019', 'Die Stadt bekommt einen Preis für ihr Theater.']
    ];
    const { text } = await readIn(({ left, lines }) => {
      lines(
        Array.from(
          { length: 12 },
          (_, at) => `Die Stadt liegt am Fluss und hat ${at + 3} Brücken.`
        ),
        20,
        800,
        14
      );
      events.forEach(([year, event], at) => {
        left(year, 290, 800 - at * 34);
        left(event, 335, 800 - at * 34);
        left('Darüber hat auch die Zeitung berichtet.', 335, 788 - at * 34);
      });
    });
    for (const [year, event] of events) assertOrder(text, [`${year} ${event}`]);
  });

  it('does not tear a sentence at the blank in it', async () => {
    const { text } = await readIn(({ left, lines, line }) => {
      lines(INTRO, 60, 760);
      left('Für die Verwertung steht eine Fläche von', 60, 700);
      line(260, 698, 320, 698);
      left('m² im Garten zur Verfügung.', 326, 700);
      left('(zum Beispiel Beete)', 160, 688, { size: 8 });
      line(100, 638, 250, 638);
      line(330, 638, 520, 638);
      left('Datum', 60, 640);
      left('Unterschrift', 268, 640);
    });
    assertOrder(text, ['eine Fläche von m² im Garten zur Verfügung.', 'Datum', 'Unterschrift']);
  });

  it('reads all boxes of a row before the heading on the bar below them', async () => {
    const { text } = await readIn(({ left, lines, line, ground }) => {
      lines(INTRO, 60, 780);
      ['Bis 360 Liter 40 Euro', 'Bis 1100 Liter 67 Euro', 'Mehr als das 96 Euro'].forEach(
        (fee, at) => left(fee, 70 + at * 170, 730)
      );
      for (const x of [62, 232, 402, 540]) line(x, 724, x, 742);
      for (const y of [724, 742]) line(62, y, 540, y);
      ground(60, 700, 480, 18);
      left('Hinweise zur Zahlung', 66, 705, { size: 11, isBold: true });
      left('Einzug vom Konto', 70, 680);
      left('Zahlung auf Rechnung', 240, 680);
      lines(INTRO, 60, 650);
    });
    assertOrder(text, [
      '360 Liter',
      '1100 Liter',
      'Mehr als das',
      'Hinweise zur Zahlung',
      'Einzug'
    ]);
  });

  it('puts a line together that is spread to the full width', async () => {
    const { text } = await readIn(({ left, lines, widthOf }) => {
      lines(INTRO, 60, 780);
      const full = 'Vor der Abholung der alten Tonnen und vor dem Tausch zahlen Sie nur';
      const words = ['Bei', 'der', 'Abholung', 'oder', 'dem', 'Umtausch', 'alter', 'Behälter'];
      const gap = (widthOf(full) - widthOf(words.join(''))) / (words.length - 1);
      let x = 60;
      for (const word of words) {
        left(word, x, 712);
        x += widthOf(word) + gap;
      }
      left(full, 60, 700);
      left('eine kleine Gebühr.', 60, 688);
    });
    assertOrder(text, ['Bei der Abholung oder dem Umtausch alter Behälter Vor der Abholung']);
  });

  it('does not read a line across two columns whose gap comes back', async () => {
    const { text } = await readIn(({ left, lines, widthOf }) => {
      lines(INTRO, 60, 780);
      const full = 'We cook for everybody on all days of the week and';
      const before = [
        'The soup of the day 10 is',
        'The soup of the day 11 is',
        'served until the night.'
      ];
      const first = 'Guests can sit outside';
      // The line above both columns ends where the first line of the second one ends.
      const start = 60 + widthOf(full) - widthOf(first);
      left(full, 60, 712);
      lines(before, 60, 700);
      lines([first, 'when the sun is out', 'and it is warm.'], start, 700);
    });
    assertOrder(text, [
      'day 10 is The soup of the day 11 is served until the night.',
      'Guests can'
    ]);
  });

  it('reads the blanks of an answer beside their name', async () => {
    const names = ['Opening hours on Monday', 'Opening hours on Friday', 'Closed for holidays'];
    const { text } = await readIn(({ left, lines }) => {
      lines(INTRO, 60, 780);
      names.forEach((name, at) => {
        left(name, 60, 700 - at * 14);
        left('from __________ to __________', 300, 700 - at * 14);
      });
    });
    const blank = 'from __________ to __________';
    assertOrder(text, [names.map(name => `${name} ${blank}`).join(' ')]);
  });

  it('reads each field with the name above it, not all names first', async () => {
    const { text, nodes } = await readIn(({ left, lines, line, write }) => {
      lines(INTRO, 60, 780);
      for (const x of [60, 230, 390, 540]) line(x, 690, x, 730);
      for (const y of [690, 730]) line(60, y, 540, y);
      left('Vorname und Nachname', 64, 718, { size: 8 });
      left('Nummer des Amtes', 234, 718, { size: 8 });
      left('Ihr Zeichen', 394, 718, { size: 8 });
      write(64, 694, 150);
      left('AB12345678', 234, 698);
      write(394, 694, 140);
    });
    assertOrder(text, ['Vorname', 'Nummer des Amtes', 'AB12345678', 'Ihr Zeichen']);
    const names = nodes.filter(({ role }) => role === 'Form').map(({ alt, label }) => alt || label);
    assert.match(names[1], /Ihr Zeichen/);
  });
});

describe('amounts without lines around them', () => {
  const TOWNS = ['Ahlen', 'Beckum', 'Coesfeld', 'Detmold', 'Emsdetten', 'Freren'];
  const amount = (row, at) => `${row + 2}.${(row * 131 + at * 277 + 100) % 900}`.padEnd(5, '0');
  const rowsOf = nodes =>
    nodes
      .filter(({ role }) => role === 'TR')
      .map(({ children }) => children.map(cell => [cell.role, textIn(cell)]));
  const right = (left, widthOf) => (text, x, y) => left(text, x - widthOf(text), y);

  it('keeps the sum below a gap in the table', async () => {
    const { nodes } = await readIn(({ left, lines, widthOf }) => {
      lines(INTRO, 60, 790);
      const put = right(left, widthOf);
      left('Stadt', 60, 740);
      ['2023', '2024', '2025'].forEach((year, at) => put(year, 260 + at * 90, 740));
      TOWNS.forEach((town, row) => {
        left(town, 60, 722 - row * 14);
        for (let at = 0; at < 3; at += 1)
          put(`${amount(row, at)} €`, 260 + at * 90, 722 - row * 14);
      });
      left('Summe', 60, 612);
      ['27.500 €', '31.400 €', '36.900 €'].forEach((sum, at) => put(sum, 260 + at * 90, 612));
    });
    const rows = rowsOf(nodes);
    assert.deepEqual(
      rows[0].map(([, text]) => text),
      ['Stadt', '2023', '2024', '2025']
    );
    assert.ok(rows[0].every(([role]) => role === 'TH'));
    assert.deepEqual(
      rows.at(-1).map(([, text]) => text),
      ['Summe', '27.500 €', '31.400 €', '36.900 €']
    );
  });

  it('makes a head of years that stand below a first row', async () => {
    const { nodes } = await readIn(({ left, lines, line, widthOf }) => {
      lines(INTRO, 60, 800);
      const put = right(left, widthOf);
      for (const x of [56, 180, 270, 360, 450]) line(x, 606, x, 750);
      for (let y = 606; y <= 750; y += 18) line(56, y, 450, y);
      left('Fläche in Hektar', 60, 738);
      put('6.691', 260, 738);
      ['2023', '2024', '2025'].forEach((year, at) => put(year, 260 + at * 90, 720));
      TOWNS.forEach((town, row) => {
        left(town, 60, 702 - row * 18);
        for (let at = 0; at < 3; at += 1) put(amount(row, at), 260 + at * 90, 702 - row * 18);
      });
    });
    const head = rowsOf(nodes).find(row => row.some(([, text]) => text === '2024'));
    assert.deepEqual(
      head.slice(1).map(([role]) => role),
      ['TH', 'TH', 'TH']
    );
  });
});

describe('text that is struck out', () => {
  const said = nodes => nodes.map(({ actualText }) => actualText).filter(Boolean);
  const draw =
    height =>
    ({ left, lines, line, widthOf }) => {
      lines(INTRO, 60, 780);
      left('Die Kosten betragen', 60, 700);
      left('90.000,00 €', 170, 700);
      line(169, 700 + height, 171 + widthOf('90.000,00 €'), 700 + height);
      left('75.000,00 € im Jahr', 240, 700);
    };

  it('says that an amount no longer counts', async () => {
    const { nodes } = await readIn(draw(3));
    assert.deepEqual(
      said(nodes).map(text => text.trim()),
      ['gestrichen: 90.000,00 €']
    );
  });

  it('strikes out a name with a hyphen, but not half a word', async () => {
    const drawOn =
      (from, to) =>
      ({ left, lines, line, widthOf }) => {
        lines(INTRO, 60, 780);
        left('Anna-Berg-Weg', 60, 700);
        line(60 + widthOf('Anna-Berg-Weg'.slice(0, from)), 703, 60 + widthOf(to), 703);
        left('Der Weg heißt nun anders.', 200, 700);
      };
    const whole = await readIn(drawOn(0, 'Anna-Berg-Weg'));
    assert.deepEqual(
      said(whole.nodes).map(text => text.trim()),
      ['gestrichen: Anna-Berg-Weg']
    );
    const half = await readIn(drawOn(0, 'Anna-Be'));
    assert.deepEqual(said(half.nodes), []);
  });

  it('takes a line below the words for what it is', async () => {
    const { nodes } = await readIn(draw(-1.5));
    assert.deepEqual(said(nodes), []);
  });
});
