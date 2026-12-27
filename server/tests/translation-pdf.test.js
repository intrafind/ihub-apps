// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PDF files: which lines are one text, what stays when its words are replaced,
 * where the new words stand, and which files are refused.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFHexString, PDFName, PDFString, degrees } from 'pdf-lib';
import { canWriteIn } from '../../shared/documentTranslation/translation.js';
import { buildPdf, readPdf } from '../services/translation/engine/pdfAdapter.js';
import { outlineOf, withoutTexts } from '../services/translation/engine/pdfContent.js';
import { RED, pdf, raw, textsOf } from './helpers/pdfFixture.js';

const sourcesOf = ({ segments }) => segments.map(({ source }) => source);

/** Translate with a table `{ source: text }`; what is not in it stays. */
async function translated(file, table, options) {
  const { segments } = await readPdf(file);
  const all = segments.flatMap(({ id, source }) => (table[source] ? [[id, table[source]]] : []));
  assert.equal(all.length, segments.filter(({ source }) => table[source]).length);
  return buildPdf(file, new Map(all), options);
}

const report = () =>
  pdf([
    (page, { write }) => {
      write('City Library 2027', 60, 760, { size: 24 });
      write('The library had many more visitors this year, because the', 60, 720);
      write('reading room is open until late in the evening now.', 60, 706);
      write('Costs', 60, 660, { font: 'bold', size: 16 });
      write('Energy costs were lower.', 60, 640);
      page.drawRectangle({ x: 60, y: 560, width: 200, height: 40, color: RED });
    }
  ]);

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

describe('Reading a PDF', () => {
  it('finds lines that belong together, and says where they stand', async () => {
    const read = await readPdf(await report());
    assert.deepEqual(sourcesOf(read), [
      'City Library 2027',
      'The library had many more visitors this year, because the reading room is open until late in the evening now.',
      'Costs',
      'Energy costs were lower.'
    ]);
    assert.equal(read.parts, 1);
    assert.equal(read.segments[0].part, 1);
    const [left, top, width, height] = read.segments[0].box;
    assert.ok(Math.abs(left - 60 / 595) < 0.01);
    assert.ok(top > 0.06 && top < 0.1 && width > 0.3 && height > 0.02);
  });

  it('keeps the entries of a list, the rows of a table and the lines of an address apart', async () => {
    const read = await readPdf(
      await pdf([
        (page, { write }) => {
          ['Open the garden', 'Add twenty seats'].forEach((text, row) => {
            write(`${row + 1}.`, 60, 700 - 14 * row);
            write(text, 80, 700 - 14 * row);
          });
          ['Reading room', 'Learning lab'].forEach((text, row) => {
            write(text, 60, 600 - 14 * row);
            write(`${row + 4}0`, 200, 600 - 14 * row);
          });
          ['City Library', 'Garden Street 7', 'Phone:'].forEach((text, row) =>
            write(text, 60, 500 - 14 * row)
          );
        }
      ])
    );
    assert.deepEqual(sourcesOf(read), [
      'Open the garden',
      'Add twenty seats',
      'Reading room',
      'Learning lab',
      'City Library',
      'Garden Street 7',
      'Phone:'
    ]);
  });

  it('joins a word that was split at the end of a line', async () => {
    const read = await readPdf(
      await pdf([
        (page, { write }) => {
          write('Many people come on Saturdays for the exhi-', 60, 700);
          write('bition in the old reading room.', 60, 686);
        }
      ])
    );
    assert.deepEqual(sourcesOf(read), [
      'Many people come on Saturdays for the exhibition in the old reading room.'
    ]);
  });

  it('reads the words of the text around a page that is turned', async () => {
    const file = await pdf([
      (page, { write }) => {
        page.setRotation(degrees(90));
        write('A turned page', 300, 100, { rotate: degrees(90) });
      }
    ]);
    const { segments } = await readPdf(file);
    assert.equal(segments[0].source, 'A turned page');
    // The person sees it upright: wider than high.
    const [left, top, width, height] = segments[0].box;
    assert.ok(width > height);
    // 100 of 842 from the left, 300 of 595 from the top.
    assert.ok(Math.abs(left - 0.119) < 0.01, `left ${left}`);
    assert.ok(Math.abs(top + height - 0.504) < 0.02, `top ${top}`);
  });
});

describe('Writing a PDF', () => {
  it('sets the new words in the place of the old ones and leaves the rest', async () => {
    const file = await report();
    const { buffer, findings } = await translated(file, {
      'City Library 2027': 'Stadtbibliothek 2027',
      Costs: 'Kosten'
    });
    assert.deepEqual(findings, []);
    const [page] = await textsOf(buffer);
    const [before] = await textsOf(file);
    const of = text => page.texts.find(own => own.text.startsWith(text));
    const old = text => before.texts.find(own => own.text.startsWith(text));
    assert.ok(!page.all.includes('City') && !page.all.includes('Costs'));
    assert.equal(of('Stadtbibliothek').x, old('City Library').x);
    assert.equal(of('Stadtbibliothek').y, old('City Library').y);
    assert.equal(of('Stadtbibliothek').size, 24);
    assert.equal(of('Kosten').isBold, true);
    assert.deepEqual(of('Energy').y, old('Energy').y);
    assert.equal(page.shapes.length, before.shapes.length);
    // The old words are not hidden somewhere in the file either.
    assert.ok(!(await inflated(buffer)).includes('City Library'));
  });

  it('keeps bold, colours and underlines on the words that mean the same', async () => {
    const file = await pdf([
      (page, { fonts, write }) => {
        write('See ', 60, 700);
        const start = 60 + fonts.plain.widthOfTextAtSize('See ', 11);
        write('the plan', start, 700, { font: 'bold', color: RED });
        const end = start + fonts.bold.widthOfTextAtSize('the plan', 11);
        page.drawLine({ start: { x: start, y: 698 }, end: { x: end, y: 698 }, thickness: 0.7 });
        write(' for details.', end, 700);
      }
    ]);
    const { segments } = await readPdf(file);
    assert.equal(segments[0].source, 'See <g1>the plan</g1> for details.');
    const { buffer } = await buildPdf(
      file,
      new Map([[segments[0].id, 'Einzelheiten stehen <g1>im Projektplan</g1>.']])
    );
    const [page] = await textsOf(buffer);
    const bold = page.texts.filter(({ isBold }) => isBold);
    assert.equal(
      bold
        .map(({ text }) => text)
        .join('')
        .trim(),
      'im Projektplan'
    );
    assert.equal(bold[0].color, '255,0,0');
    assert.equal(page.shapes.length, 1);
    const [left, , right] = page.shapes[0].box;
    assert.ok(Math.abs(left - bold[0].x) < 1.5);
    assert.ok(right - left > 60, 'as long as the new words');
  });

  it('takes free lines below before it gets smaller, and says when it is too long', async () => {
    const file = await pdf([
      (page, { write }) => {
        write('Open now', 60, 700);
        write('Next text', 60, 640);
        page.drawRectangle({ x: 55, y: 495, width: 60, height: 16, borderColor: RED });
        write('Short', 60, 500);
      }
    ]);
    const long = 'Die Bibliothek ist an jedem Tag der Woche bis spät am Abend geöffnet. '.repeat(3);
    const { buffer, findings } = await translated(file, {
      'Open now': long.trim(),
      Short: 'Ein viel zu langer Text für dieses kleine Feld'
    });
    const [page] = await textsOf(buffer);
    assert.equal(page.texts.find(({ text }) => text.startsWith('Die')).size, 11);
    assert.deepEqual(
      findings.map(({ code }) => code),
      ['textTooLong']
    );
    assert.ok(findings[0].percent > 100);
  });

  it('starts the dots of a table of contents where the new text ends', async () => {
    const file = await pdf([
      (page, { fonts, write }) => {
        const width = fonts.plain.widthOfTextAtSize('Costs', 11);
        write('Costs', 60, 700);
        write('.'.repeat(80), 60 + width, 700);
        write('12', 60 + width + 80 * fonts.plain.widthOfTextAtSize('.', 11) + 4, 700);
      }
    ]);
    const { buffer } = await translated(file, { Costs: 'Kosten und Einnahmen' });
    const [page] = await textsOf(buffer);
    const title = page.texts.find(({ text }) => text.startsWith('Kosten'));
    const dots = page.texts.filter(({ text }) => text.startsWith('.'));
    assert.ok(dots.length > 5);
    assert.ok(Math.min(...dots.map(({ x }) => x)) > title.x + 100);
    assert.ok(page.texts.some(({ text }) => text === '12'));
  });

  it('does not move what is set behind a text that goes', async () => {
    const file = await pdf([
      (page, { fonts }) => {
        const key = page.node.newFontDictionary(fonts.plain.name, fonts.plain.ref);
        raw(
          page,
          `BT ${key} 11 Tf 60 700 Td (Visitors) Tj [-9000 (48,000)] TJ [-3000 (52,000)] TJ ET`
        );
      }
    ]);
    const { buffer } = await translated(file, { Visitors: 'Besucherinnen und Besucher' });
    const placeOf = ([{ texts }], text) => texts.find(own => own.text === text).x;
    const [before, after] = [await textsOf(file), await textsOf(buffer)];
    for (const text of ['48,000', '52,000']) {
      assert.equal(placeOf(after, text), placeOf(before, text));
    }
  });

  it('changes a drawing that several pages share on all of them, or on none', async () => {
    const stamp = await PDFDocument.load(
      await pdf([(page, { write }) => write('Draft version', 60, 40)])
    );
    const file = await pdf([
      ...['First page', 'Second page'].map(text => async (page, { doc, write }) => {
        const [form] = doc.stamp ?? (doc.stamp = await doc.embedPages([stamp.getPage(0)]));
        page.drawPage(form);
        write(text, 60, 700);
      })
    ]);
    const { segments } = await readPdf(file);
    const drafts = segments.filter(({ source }) => source === 'Draft version');
    assert.equal(drafts.length, 2);
    const both = await buildPdf(file, new Map(drafts.map(({ id }) => [id, 'Entwurf'])));
    for (const page of await textsOf(both.buffer)) {
      assert.ok(page.all.includes('Entwurf') && !page.all.includes('Draft'));
    }
    // Left alone on one page, it is set there again as it was.
    const one = await buildPdf(file, new Map([[drafts[0].id, 'Entwurf']]));
    const [first, second] = await textsOf(one.buffer);
    assert.ok(first.all.includes('Entwurf') && !first.all.includes('Draft'));
    assert.ok(second.all.includes('Draft version'));
  });

  it('leaves a drawing alone that a scanned page shows too', async () => {
    const stamp = await PDFDocument.load(
      await pdf([(page, { write }) => write('Draft version', 60, 40)])
    );
    const file = await pdf([
      async (page, { doc, write }) => {
        [doc.stamp] = await doc.embedPages([stamp.getPage(0)]);
        page.drawPage(doc.stamp);
        write('First page', 60, 700);
      },
      async (page, { doc }) => {
        page.drawImage(await doc.embedPng(PIXEL), { x: 0, y: 0, width: 595, height: 842 });
        page.drawPage(doc.stamp);
      }
    ]);
    const { buffer, findings } = await translated(file, {
      'Draft version': 'Entwurf',
      'First page': 'Erste Seite'
    });
    const [first, second] = await textsOf(buffer);
    assert.ok(first.all.includes('Erste Seite') && first.all.includes('Draft version'));
    assert.ok(second.all.includes('Draft version'));
    assert.deepEqual(
      findings.map(({ code }) => code),
      ['textNotSet']
    );
  });

  /** A form with these instructions. */
  const formOf = (doc, fonts, content) =>
    doc.context.register(
      doc.context.flateStream(content, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 595, 842],
        Resources: { Font: { F1: fonts.plain.ref } }
      })
    );

  it('follows a form that takes its drawings from the page', async () => {
    const file = await pdf([
      (page, { doc, fonts }) => {
        const inner = formOf(doc, fonts, 'BT /F1 11 Tf 60 700 Td (Inner words) Tj ET');
        const outer = formOf(doc, fonts, 'BT /F1 11 Tf 60 600 Td (Outer words) Tj ET /In Do');
        for (const [key, ref] of Object.entries({ In: inner, Out: outer }))
          page.node.setXObject(PDFName.of(key), ref);
        raw(page, '/Out Do');
      }
    ]);
    const { buffer } = await translated(file, {
      'Inner words': 'Innere Worte',
      'Outer words': 'Äußere Worte'
    });
    const [page] = await textsOf(buffer);
    for (const text of ['Innere Worte', 'Äußere Worte'])
      assert.ok(page.all.includes(text), `${text} in ${page.all}`);
    assert.ok(!page.all.includes('words'));
  });

  it('keeps the right edge of text that ends there', async () => {
    const file = await pdf([
      (page, { fonts, write }) => {
        const right = (text, y) => write(text, 540 - fonts.plain.widthOfTextAtSize(text, 11), y);
        right('City Library', 700);
        right('Reading room and archive', 686);
      }
    ]);
    const source = sourcesOf(await readPdf(file))[0];
    const { buffer, findings } = await translated(file, {
      [source]: 'In der Stadtbibliothek Lesesaal und Archiv'
    });
    assert.deepEqual(findings, []);
    const [page] = await textsOf(buffer);
    assert.ok(page.texts.every(({ x }) => x > 380 && x < 540));
    assert.equal(new Set(page.texts.map(({ y }) => y)).size, 2);
  });

  it('says which text it has no letters for, and leaves it', async () => {
    const { buffer, findings } = await translated(await report(), { Costs: 'التكاليف' });
    assert.deepEqual(
      findings.map(({ code, part }) => ({ code, part })),
      [{ code: 'textNotSet', part: 1 }]
    );
    assert.ok((await textsOf(buffer))[0].all.includes('Costs'));
    assert.equal(canWriteIn('pdf', 'de'), true);
    assert.equal(canWriteIn('pdf', 'uk'), true);
    assert.equal(canWriteIn('pdf', 'ar'), false);
    assert.equal(canWriteIn('pdf', 'zh'), false);
    assert.equal(canWriteIn('docx', 'ar'), true);
  });

  it('translates bookmarks, names the language and drops tags of the old words', async () => {
    const file = await pdf([(page, { write }) => write('Costs', 60, 700)], doc => {
      const { context, catalog } = doc;
      const root = context.nextRef();
      const item = context.register(
        context.obj({ Title: PDFHexString.fromText('Next steps'), Parent: root })
      );
      context.assign(root, context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
      catalog.set(PDFName.of('Outlines'), root);
      catalog.set(PDFName.of('StructTreeRoot'), context.register(context.obj({})));
    });
    const { segments } = await readPdf(file);
    assert.deepEqual(
      segments.map(({ kind, source }) => [kind, source]),
      [
        ['text', 'Costs'],
        ['bookmark', 'Next steps']
      ]
    );
    const { buffer } = await translated(
      file,
      { 'Next steps': 'Nächste Schritte' },
      { language: 'de' }
    );
    const doc = await PDFDocument.load(buffer);
    const title = doc.catalog
      .lookup(PDFName.of('Outlines'))
      .lookup(PDFName.of('First'))
      .lookup(PDFName.of('Title'));
    assert.equal(title.decodeText(), 'Nächste Schritte');
    assert.equal(doc.catalog.lookup(PDFName.of('Lang')).asString(), 'de');
    assert.equal(doc.catalog.has(PDFName.of('StructTreeRoot')), false);
  });

  it('removes a signature, because it is not of the new words', async () => {
    const file = await pdf([(page, { write }) => write('We agree.', 60, 700)], doc => {
      const { context, catalog } = doc;
      const [page] = doc.getPages();
      const field = context.register(
        context.obj({
          Type: 'Annot',
          Subtype: 'Widget',
          FT: 'Sig',
          T: PDFString.of('Signature'),
          Rect: [60, 600, 200, 640],
          V: { Type: 'Sig', Filter: 'Adobe.PPKLite' }
        })
      );
      page.node.set(PDFName.of('Annots'), context.obj([field]));
      catalog.set(
        PDFName.of('AcroForm'),
        context.register(context.obj({ Fields: [field], SigFlags: 3 }))
      );
    });
    assert.equal((await readPdf(file)).leftOut.signatures, 1);
    const { buffer } = await translated(file, { 'We agree.': 'Wir stimmen zu.' });
    assert.equal((await readPdf(buffer)).leftOut.signatures, 0);
  });

  it('removes the places of a signature with its field', async () => {
    const file = await pdf([(page, { write }) => write('We agree.', 60, 700)], doc => {
      const { context, catalog } = doc;
      const [page] = doc.getPages();
      const field = context.nextRef();
      const place = context.register(
        context.obj({ Type: 'Annot', Subtype: 'Widget', Parent: field, Rect: [60, 600, 200, 640] })
      );
      context.assign(
        field,
        context.obj({ FT: 'Sig', T: PDFString.of('Signature'), Kids: [place], V: { Type: 'Sig' } })
      );
      page.node.set(PDFName.of('Annots'), context.obj([place]));
      catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [field], SigFlags: 3 }));
    });
    const { buffer } = await translated(file, { 'We agree.': 'Wir stimmen zu.' });
    const { leftOut } = await readPdf(buffer);
    assert.deepEqual([leftOut.signatures, leftOut.formFields], [0, 0]);
  });
});

/** The bytes of all streams of a file, unpacked. */
async function inflated(file) {
  const { decodePDFRawStream, PDFRawStream } = await import('pdf-lib');
  const { context } = await PDFDocument.load(file);
  return context
    .enumerateIndirectObjects()
    .filter(([, object]) => object instanceof PDFRawStream)
    .map(([, object]) => {
      try {
        return Buffer.from(decodePDFRawStream(object).decode()).toString('latin1');
      } catch {
        return '';
      }
    })
    .join('\n');
}

describe('Files that cannot be translated', () => {
  const refusal = code => error => error.code === code;

  it('refuses a scan, but leaves single scanned pages as they are', async () => {
    const scan = async (page, { doc }) =>
      page.drawImage(await doc.embedPng(PIXEL), { x: 0, y: 0, width: 595, height: 842 });
    await assert.rejects(readPdf(await pdf([scan])), refusal('TRANSLATION_PDF_SCANNED'));
    const mixed = await readPdf(
      await pdf([scan, (page, { write }) => write('Second page', 60, 700)])
    );
    assert.equal(mixed.leftOut.scannedPages, 1);
    assert.equal(mixed.segments[0].part, 2);
  });

  it('refuses a protected and a damaged file', async () => {
    const doc = await PDFDocument.load(await report());
    doc.context.trailerInfo.Encrypt = doc.context.register(
      doc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4 })
    );
    const locked = Buffer.from(await doc.save({ useObjectStreams: false }));
    await assert.rejects(readPdf(locked), refusal('TRANSLATION_PDF_PROTECTED'));
    await assert.rejects(readPdf(Buffer.from('hello')), refusal('TRANSLATION_FORMAT_UNSUPPORTED'));
    await assert.rejects(
      readPdf(Buffer.from('%PDF-1.7\nnothing here')),
      refusal('TRANSLATION_FILE_DAMAGED')
    );
  });
});

describe('The instructions of a page', () => {
  const bytes = text => Buffer.from(text, 'latin1');
  const textAt = () => ({ matrix: [1, 0, 0, 1, 0, 0], fontSize: 10 });

  it('counts only what shows a character', () => {
    const page = bytes(
      'BT (a) Tj () Tj [(b) 20 (c)] TJ <> Tj <41> Tj ET % (no) Tj\n0 0 m 5 5 l S /Fm1 Do'
    );
    assert.deepEqual(outlineOf(page), { texts: 3, paths: 1, drawings: ['Fm1'] });
  });

  it('takes one text out and leaves every other byte', () => {
    const page = bytes('q 1 0 0 rg BT /F1 9 Tf 5 5 Td (one \\) a) Tj 0 -9 Td (two) Tj ET Q');
    assert.equal(
      withoutTexts(page, new Set([0]), textAt).toString('latin1'),
      'q 1 0 0 rg BT /F1 9 Tf 5 5 Td  0 -9 Td (two) Tj ET Q'
    );
  });

  it('keeps the instructions apart when a text without spaces around goes', () => {
    const without = withoutTexts(Buffer.from("BT /F1 12 Tf(Hello)' ET"), new Set([0]), () => null);
    assert.equal(without.toString(), 'BT /F1 12 Tf T* ET');
  });

  it('is not confused by a picture between the instructions or a broken end', () => {
    const page = bytes('BI /W 1 /H 1 ID (x) Tj\x01 EI BT (one) Tj ET [ /oops');
    assert.equal(outlineOf(page).texts, 1);
    assert.ok(!withoutTexts(page, new Set(), textAt).includes('oops'));
  });
});
