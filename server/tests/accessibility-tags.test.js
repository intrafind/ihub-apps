// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tags of a repaired PDF: that nothing of the drawing changes, that every
 * part of a page is either tagged or marked as decoration, and which files are
 * left alone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';
import { readDrawing } from '../services/documents/accessibility/engine/markContent.js';
import { contentOf, pageContent } from '../services/documents/accessibility/engine/pdfObjects.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const name = value => PDFName.of(value);
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** A letter: a heading, two paragraphs, a picture, a link and a line. */
async function letter({ change } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawText('Wohngeld beantragen', { x: 60, y: 760, size: 24, font: bold });
  page.drawLine({ start: { x: 60, y: 745 }, end: { x: 535, y: 745 }, thickness: 1 });
  const lines = [
    'Mit Wohngeld hilft Ihnen die Stadt, wenn die Miete zu hoch ist und das',
    'eigene Einkommen dafür nicht reicht. Den Antrag stellen Sie beim Amt.'
  ];
  lines.forEach((line, at) => page.drawText(line, { x: 60, y: 710 - at * 15, size: 11, font }));
  page.drawText('Mehr dazu steht auf der Seite der Stadt.', { x: 60, y: 650, size: 11, font });
  page.drawImage(await doc.embedPng(TINY_PNG), { x: 60, y: 420, width: 200, height: 160 });
  const link = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [60, 646, 260, 662],
    Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://example.org/wohngeld') }
  });
  page.node.set(name('Annots'), doc.context.obj([doc.context.register(link)]));
  await change?.(doc, page);
  return doc.save({ useObjectStreams: false });
}

/** Everything a page draws, without the marks around it. */
const withoutMarks = bytes =>
  new TextDecoder('latin1')
    .decode(bytes)
    .replace(/\/\w+\s*(<<[^>]*>>|\/\w+)\s*BDC|\/\w+\s+BMC|\bEMC\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The tree of tags as `[role, children]`, in the order a screen reader takes. */
function treeOf(doc) {
  const { context } = doc;
  const kids = element => {
    const value = context.lookup(element.get(name('K')));
    if (value === undefined) return [];
    return (value.asArray ? value.asArray() : [value]).map(entry => context.lookup(entry));
  };
  const read = element =>
    kids(element).flatMap(kid => {
      if (kid instanceof PDFNumber || !(kid instanceof PDFDict)) return [];
      const role = kid.lookup(name('S'));
      return role ? [{ role: role.decodeText(), element: kid, children: read(kid) }] : [];
    });
  return read(doc.catalog.lookup(name('StructTreeRoot')));
}
const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children)]);

const refusedAs = async bytes => (await repairPdf(bytes)).report.refused;

describe('the tags of a repaired PDF', () => {
  it('tags a page without changing what it draws', async () => {
    const bytes = await letter();
    const result = await repairPdf(bytes);
    const [before, after] = [await PDFDocument.load(bytes), await PDFDocument.load(result.bytes)];
    assert.equal(
      withoutMarks(pageContent(after.getPage(0))),
      withoutMarks(pageContent(before.getPage(0)))
    );
    const roles = flat(treeOf(after)).map(({ role }) => role);
    assert.ok(roles.includes('H1'), roles.join());
    assert.ok(roles.includes('Figure'), roles.join());
    assert.equal(roles.filter(role => role === 'Link').length, 1);
    assert.ok(roles.indexOf('H1') < roles.indexOf('P'));
  });

  it('puts every drawn part into a tag or marks it as decoration', async () => {
    const { bytes } = await repairPdf(await letter());
    const doc = await PDFDocument.load(bytes);
    const text = new TextDecoder('latin1').decode(pageContent(doc.getPage(0)));
    let depth = 0;
    for (const [word] of text.matchAll(/\b(BDC|BMC|EMC|Tj|TJ|Do|S|f)\b(?![^(]*\)\s*Tj)/g)) {
      if (word === 'BDC' || word === 'BMC') depth += 1;
      else if (word === 'EMC') depth -= 1;
      else assert.ok(depth > 0, `${word} stands outside of every mark`);
      assert.ok(depth <= 1, 'a mark stands in another one');
    }
    assert.equal(depth, 0);
    assert.match(text, /\/Artifact/);
  });

  it('says language, title and that it follows PDF/UA', async () => {
    const { bytes } = await repairPdf(await letter(), { fileName: 'antrag.pdf' });
    const { catalog } = await PDFDocument.load(bytes);
    assert.equal(catalog.lookup(name('Lang')).decodeText(), 'de-DE');
    assert.equal(String(catalog.lookup(name('MarkInfo')).lookup(name('Marked'))), 'true');
    const xmp = new TextDecoder().decode(contentOf(catalog.lookup(name('Metadata'))));
    assert.match(xmp, /<pdfuaid:part>1<\/pdfuaid:part>/);
    assert.match(xmp, /Wohngeld beantragen/);
  });

  it('keeps a PDF/A-1 file one: only what that version knows', async () => {
    const archived = await letter({
      change: doc => {
        const xmp = '<x xmlns:pdfaid="a"><pdfaid:part>1</pdfaid:part></x>';
        doc.catalog.set(
          name('Metadata'),
          doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' }))
        );
      }
    });
    const text = new TextDecoder('latin1').decode((await repairPdf(archived)).bytes);
    assert.match(text, /<pdfaid:part>1</);
    assert.doesNotMatch(text, /\/ObjStm|\/XRef/);
    assert.match(
      new TextDecoder('latin1').decode((await repairPdf(await letter())).bytes),
      /\/ObjStm/
    );
  });

  it('never makes up words for a picture: the page goes to a person', async () => {
    const open = await repairPdf(await letter());
    const isOpen = ({ reasons }) => reasons.includes('picture-text');
    assert.ok(open.report.needsPerson.some(isOpen));
    const figure = flat(treeOf(await PDFDocument.load(open.bytes))).find(
      ({ role }) => role === 'Figure'
    );
    assert.equal(figure.element.lookup(name('Alt')), undefined);

    const described = await repairPdf(await letter(), {
      describeFigures: async figures =>
        new Map(figures.map(({ id }) => [id, { alt: 'Das Rathaus von vorn', confidence: 1 }]))
    });
    assert.ok(!described.report.needsPerson.some(isOpen));
    assert.equal(
      flat(treeOf(await PDFDocument.load(described.bytes)))
        .find(({ role }) => role === 'Figure')
        .element.lookup(name('Alt'))
        .decodeText(),
      'Das Rathaus von vorn'
    );
  });

  it('takes a picture out of the reading when it is only decoration', async () => {
    const { bytes, reading } = await repairPdf(await letter(), {
      describeFigures: async figures => new Map(figures.map(({ id }) => [id, { decorative: true }]))
    });
    const roles = flat(treeOf(await PDFDocument.load(bytes))).map(({ role }) => role);
    assert.ok(!roles.includes('Figure'));
    assert.ok(!reading.some(({ role }) => role === 'Figure'));
  });

  it('follows a plan that a person changed', async () => {
    const { plan } = await repairPdf(await letter());
    const changed = structuredClone(plan);
    changed.title = 'Antrag auf Wohngeld';
    changed.children.reverse();
    const { reading, bytes } = await repairPdf(await letter(), { plan: changed });
    assert.notEqual(reading[0].role, 'H1');
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(doc.getTitle(), 'Antrag auf Wohngeld');
  });

  it('numbers the objects anew when few are left of a large document', async () => {
    const bytes = await letter({
      change: (doc, page) => {
        const { context } = doc;
        context.largestObjectNumber = 60_000;
        page.node.set(name('Metadata'), context.register(context.stream('<x/>', {})));
      }
    });
    const doc = await PDFDocument.load((await repairPdf(bytes)).bytes);
    assert.ok(doc.context.largestObjectNumber < 200, String(doc.context.largestObjectNumber));
    assert.ok(flat(treeOf(doc)).some(({ role }) => role === 'H1'));
  });

  it('can be repaired again without piling up marks', async () => {
    const once = await repairPdf(await letter());
    const twice = await repairPdf(once.bytes);
    const marks = async ({ bytes }) =>
      new TextDecoder('latin1')
        .decode(pageContent((await PDFDocument.load(bytes)).getPage(0)))
        .match(/\bBDC\b|\bBMC\b/g).length;
    assert.equal(await marks(twice), await marks(once));
  });
});

describe('files that are left alone', () => {
  it('names what is no PDF or damaged', async () => {
    assert.equal(await refusedAs(new TextEncoder().encode('Kein PDF')), 'not-a-pdf');
    assert.equal(await refusedAs(new TextEncoder().encode('%PDF-1.7\nnothing more')), 'damaged');
  });

  it('does not break a signature', async () => {
    const signed = await letter({
      change: (doc, page) => {
        const { context } = doc;
        const field = context.register(
          context.obj({
            Type: 'Annot',
            Subtype: 'Widget',
            FT: 'Sig',
            T: PDFString.of('Unterschrift'),
            Rect: [0, 0, 0, 0],
            V: {
              Type: 'Sig',
              Filter: 'Adobe.PPKLite',
              ByteRange: [0, 10, 20, 30],
              Contents: PDFString.of('x')
            }
          })
        );
        page.node.lookup(name('Annots')).push(field);
        doc.catalog.set(name('AcroForm'), context.obj({ Fields: [field], SigFlags: 3 }));
      }
    });
    assert.equal(await refusedAs(signed), 'signed');
  });
});

describe('the parts of a drawing', () => {
  it('finds texts, paths and old marks, and is not confused by text that looks like them', () => {
    const drawing = readDrawing(
      new TextEncoder().encode(
        '/P <</MCID 0>> BDC BT /F1 12 Tf (EMC \\) S f) Tj ET EMC 0 0 10 10 re f 5 5 m 9 9 l S'
      ),
      () => null
    );
    assert.equal(drawing.atoms.filter(({ kind }) => kind === 'path').length, 2);
    assert.equal(drawing.atoms.filter(({ kind }) => kind === 'text').length, 1);
  });
});
