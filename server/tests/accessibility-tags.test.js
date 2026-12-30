// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tags of a repaired PDF: that nothing of the drawing changes, that every
 * part of a page is either tagged or marked as decoration, and which files are
 * left alone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';
import { keptMetadata } from '../services/documents/accessibility/engine/oldMetadata.js';
import { normalizePlan } from '../services/documents/accessibility/engine/normalizePlan.js';
import { readDrawing } from '../services/documents/accessibility/engine/markContent.js';
import { contentOf, pageContent } from '../services/documents/accessibility/engine/pdfObjects.js';
import { sayRaisedNumbers } from '../services/documents/accessibility/engine/raisedNumbers.js';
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

  it('asks again for the words of a picture that only repeat the text beside it', async () => {
    const sayAs = alt => async figures => new Map(figures.map(({ id }) => [id, { alt }]));
    const withWords = async alt =>
      (await repairPdf(await letter(), { describeFigures: sayAs(alt) })).bytes;
    const isOpen = ({ report }) =>
      report.needsPerson.some(({ reasons }) => reasons.includes('picture-text'));
    const altOf = ({ reading }) => reading.find(({ role }) => role === 'Figure').alt;

    const empty = await withWords('Mehr dazu steht auf der Seite der Stadt');
    const open = await repairPdf(empty);
    // Until somebody has better ones, the old words stay.
    assert.deepEqual(
      [isOpen(open), altOf(open)],
      [true, 'Mehr dazu steht auf der Seite der Stadt']
    );
    const described = await repairPdf(empty, { describeFigures: sayAs('Das Rathaus von vorn') });
    assert.deepEqual([isOpen(described), altOf(described)], [false, 'Das Rathaus von vorn']);

    const good = await repairPdf(await withWords('Das Rathaus von vorn'));
    assert.deepEqual([isOpen(good), altOf(good)], [false, 'Das Rathaus von vorn']);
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

describe('files that are written in an unusual way', () => {
  const contentsOf = (doc, bytes, entries) =>
    doc.context.register(doc.context.stream(bytes, entries));

  it('reads a page whose compressed rows were filtered first', async () => {
    const text = 'BT /F1 24 Tf 50 700 Td (Your notice) Tj ET\n';
    const width = 8;
    const rows = [];
    for (let at = 0, above = Buffer.alloc(width); at < text.length; at += width) {
      const row = Buffer.from(text.slice(at, at + width).padEnd(width));
      rows.push(
        Buffer.from([2]),
        row.map((value, index) => value - above[index])
      );
      above = row;
    }
    const bytes = await letter({
      change: async (doc, page) => {
        const font = await doc.embedFont(StandardFonts.Helvetica);
        page.node.setFontDictionary(name('F1'), font.ref);
        page.node.set(
          name('Contents'),
          contentsOf(doc, deflateSync(Buffer.concat(rows)), {
            Filter: 'FlateDecode',
            DecodeParms: { Predictor: 12, Columns: width }
          })
        );
      }
    });
    const result = await repairPdf(bytes);
    const page = (await PDFDocument.load(result.bytes)).getPage(0);
    assert.match(new TextDecoder().decode(pageContent(page)), /\(Your notice\) Tj/);
    assert.ok(result.reading.some(({ text: words }) => words === 'Your notice'));
  });

  it('refuses a small file that unpacks to hundreds of megabytes', async () => {
    const bomb = deflateSync(Buffer.alloc(140 * 1024 * 1024, 32), { level: 9 });
    const bytes = await letter({
      change: (doc, page) => {
        const { context } = doc;
        const own = page.node.get(name('Contents'));
        const list = context.lookup(own).asArray?.() || [own];
        page.node.set(
          name('Contents'),
          context.obj([...list, contentsOf(doc, bomb, { Filter: 'FlateDecode' })])
        );
      }
    });
    assert.equal(await refusedAs(bytes), 'too-large');
  });

  it('sends a page to a person when a text lies too deep to be read', async () => {
    const bytes = await letter({
      change: async (doc, page) => {
        const { context } = doc;
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const form = (text, Resources) =>
          contentsOf(doc, text, {
            Type: 'XObject',
            Subtype: 'Form',
            BBox: [0, 0, 600, 900],
            Resources
          });
        let inner = form('BT /F1 12 Tf 50 300 Td (Deep down) Tj ET', { Font: { F1: font.ref } });
        for (let at = 0; at < 9; at += 1) inner = form('/X Do', { XObject: { X: inner } });
        page.node.setXObject(name('Deep'), inner);
        const own = page.node.get(name('Contents'));
        const list = context.lookup(own).asArray?.() || [own];
        page.node.set(name('Contents'), context.obj([...list, contentsOf(doc, '/Deep Do', {})]));
      }
    });
    const { report } = await repairPdf(bytes);
    assert.ok(report.needsPerson[0].reasons.includes('unreadable-text'));
  });

  it('survives a list that is longer than a call can take', async () => {
    const bytes = await letter({
      change: doc => doc.catalog.set(name('Own'), doc.context.obj(Array(200_000).fill(1)))
    });
    assert.equal((await repairPdf(bytes)).report.refused, null);
  });

  it('keeps the metadata it does not write itself', async () => {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/" xmlns:fx="urn:factur-x"><r:RDF
      xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description r:about="uuid:1"
      xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="3" pdfaid:conformance="B"/>
      <r:Description r:about="uuid:1" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <fx:DocumentType>INVOICE</fx:DocumentType><dc:title>Old</dc:title></r:Description></r:RDF>
      </x:xmpmeta>`;
    const bytes = await letter({
      change: doc =>
        doc.catalog.set(
          name('Metadata'),
          contentsOf(doc, xmp, { Type: 'Metadata', Subtype: 'XML' })
        )
    });
    const doc = await PDFDocument.load((await repairPdf(bytes)).bytes);
    const text = new TextDecoder().decode(contentOf(doc.catalog.lookup(name('Metadata'))));
    assert.match(text, /xmlns:fx="urn:factur-x"/);
    assert.match(text, /<fx:DocumentType>INVOICE</);
    assert.match(text, /<pdfaid:part>3</);
    assert.doesNotMatch(text, /Old|uuid:1/);
  });

  it('takes over nothing from metadata that is not well formed', () => {
    const nothing = { blocks: [], schemas: [] };
    const rdf = inner =>
      `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:a="urn:a"><r:Description>${inner}</r:Description></r:RDF>`;
    const kept = inner => keptMetadata(rdf(inner), () => false);
    assert.equal(kept('<a:b>1</a:b>').blocks.length, 1);
    for (const wrong of ['<a:b>1</a:c>', '<a:b>', '<a:b>&own;</a:b>', '<b:c>1</b:c>', '<']) {
      assert.deepEqual(kept(wrong), nothing, wrong);
    }
    assert.deepEqual(
      keptMetadata(`<!DOCTYPE x>${rdf('<a:b>1</a:b>')}`, () => false),
      nothing
    );
    const started = Date.now();
    keptMetadata('<a '.repeat(300_000), () => false);
    assert.ok(Date.now() - started < 2000);
  });

  it('gives every field an element of its own', () => {
    const plan = {
      pages: [{}],
      children: [
        {
          id: 1,
          role: 'P',
          children: [
            {
              id: 2,
              role: 'Form',
              children: [
                { id: 3, role: 'Span', content: [{ page: 0, keys: ['1'] }] },
                { id: 4, role: null, content: [{ page: 0, annotation: 0 }] }
              ]
            }
          ]
        }
      ]
    };
    normalizePlan(plan, [{ index: 0, annotations: [{ index: 0, subtype: 'Widget' }] }]);
    const forms = [];
    const visit = node => {
      if (node.role === 'Form') forms.push(node);
      node.children?.forEach(visit);
    };
    plan.children.forEach(visit);
    assert.equal(forms.length, 1);
    assert.deepEqual(forms[0].content, [{ page: 0, annotation: 0 }]);
    assert.ok(!forms[0].children?.length);
  });

  it('gives a text that the old tags forgot to the paragraph it stands in', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.node.setFontDictionary(name('F1'), font.ref);
    const { context } = doc;
    let text = '';
    for (let line = 0; line < 40; line += 1) {
      const y = 780 - line * 13;
      const words =
        line === 20 ? 'The amount you owe is' : `Line ${line} is long enough to be read`;
      text += `/P <</MCID ${line}>> BDC BT /F1 11 Tf 50 ${y} Td (${words}) Tj ET EMC\n`;
      if (line === 20) {
        const x = 50 + font.widthOfTextAtSize(`${words} `, 11);
        text += `BT /F1 11 Tf ${x} ${y} Td (4711 euros) Tj ET\n`;
      }
    }
    page.node.set(name('Contents'), contentsOf(doc, text, {}));
    const [root, top] = [context.nextRef(), context.nextRef()];
    const kids = [0, 10, 20, 30].map(start =>
      context.register(
        context.obj({
          Type: 'StructElem',
          S: 'P',
          P: top,
          Pg: page.ref,
          K: Array.from({ length: 10 }, (_, at) => start + at)
        })
      )
    );
    context.assign(top, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: kids }));
    context.assign(root, context.obj({ Type: 'StructTreeRoot', K: top }));
    doc.catalog.set(name('StructTreeRoot'), root);
    const { report, reading } = await repairPdf(await doc.save());
    assert.equal(report.old.isKept, true);
    assert.match(
      reading.map(({ text: words }) => words).join(' '),
      /The amount you owe is 4711 euros/
    );
  });
});

describe('files that are left alone', () => {
  it('does not take part of a form that lists itself for a signature, and ends', async () => {
    const bytes = await letter({
      change: doc => {
        const { context } = doc;
        const field = context.nextRef();
        context.assign(field, context.obj({ T: PDFString.of('x'), Kids: Array(10).fill(field) }));
        doc.catalog.set(name('AcroForm'), context.obj({ Fields: [field] }));
      }
    });
    assert.equal(await refusedAs(bytes), null);
  });

  it('leaves rights alone that the maker of the file has signed', async () => {
    const bytes = await letter({
      change: doc => doc.catalog.set(name('Perms'), doc.context.obj({ UR3: { Type: 'Sig' } }))
    });
    assert.equal(await refusedAs(bytes), 'signed');
  });

  it('names what is no PDF or damaged', async () => {
    assert.equal(await refusedAs(new TextEncoder().encode('Kein PDF')), 'not-a-pdf');
    assert.equal(await refusedAs(new TextEncoder().encode('%PDF-1.7\nnothing more')), 'damaged');
  });

  it('says a raised number as one, and leaves other small numbers alone', async () => {
    const bytes = await letter({
      change: async (doc, page) => {
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const write = (text, x, y, size = 11) => page.drawText(text, { x, y, size, font });
        const put = (before, raised, after, y) => {
          write(before, 60, y);
          const end = 60 + font.widthOfTextAtSize(before, 11);
          write(raised, end, y + 4, 7);
          write(after, end + font.widthOfTextAtSize(`${raised} `, 7) + 2, y);
        };
        put('Die Wohnung hat 80 m', '2', 'und vier Zimmer, wie es im Antrag steht.', 360);
        put('Der Stand ist 2024', '39', 'und gilt für alle Wohnungen in der Stadt.', 345);
        put('Das sagt das Amt', '2', 'in seinem Schreiben an alle Mieter.', 330);
      }
    });
    const { reading } = await repairPdf(bytes);
    const text = reading.map(each => each.text).join(' ');
    assert.match(text, /80 m²/);
    assert.match(text, /2024³⁹/);
    assert.match(text, /das Amt ?2/);
  });

  it('gives a part of a list entry a role before it is divided', () => {
    const text = { key: '0', fontSize: 11, matrix: [1, 0, 0, 1, 0, 0] };
    const raised = { ...text, key: '1', fontSize: 7 };
    const signs = [...'80 m'].map((sign, at) => ({
      text,
      code: sign.charCodeAt(0),
      x: 60 + 6 * at,
      y: 100
    }));
    signs.push({ text: raised, code: 50, x: 84, y: 104 });
    const characters = signs.map(sign => ({ ...sign, box: [sign.x, 100, sign.x + 6, 110] }));
    const part = { id: 3, content: [{ page: 0, keys: ['0', '1'] }] };
    const plan = { children: [{ id: 1, role: 'LBody', children: [part] }] };
    assert.equal(sayRaisedNumbers(plan, [{ characters }]), 1);
    assert.equal(part.role, 'Span');
    assert.deepEqual(
      part.children.map(({ role, actualText }) => [role, actualText]),
      [
        ['Span', undefined],
        ['Span', '²']
      ]
    );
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
