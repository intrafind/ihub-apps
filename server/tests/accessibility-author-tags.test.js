// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** What PDF/UA asks of a file whose author has tagged it: pictures in pictures, languages, comments and fields. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { contentOf } from '../services/documents/accessibility/engine/pdfObjects.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const name = text => PDFName.of(text);
const DOT = '1 0 0 RG 0 0 1 rg';

/**
 * A page with three chapters whose tags are kept, and the nodes of a test behind them: `{ role, draw,
 * children, alt, lang, object, properties }`. `draw`: instructions, which get a mark.
 */
async function tagged(nodes = [], { language = 'en-GB', change = () => {} } = {}) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.node.setFontDictionary(name('F1'), font.ref);
  const show = (text, x, y, size = 11) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET\n`;
  const [root, top] = [context.nextRef(), context.nextRef()];
  let content = '';
  let count = 0;
  const add = ({ role, draw, children = [], alt, lang, object, properties = '' }, parent) => {
    const ref = context.nextRef();
    const K = [];
    if (draw) {
      content += `/${role} <</MCID ${count} ${properties}>> BDC\n${draw}\nEMC\n`;
      K.push(count);
      count += 1;
    }
    if (object) K.push(context.obj({ Type: 'OBJR', Obj: object, Pg: page.ref }));
    K.push(...children.map(child => add(child, ref)));
    const element = context.obj({ Type: 'StructElem', S: role, P: parent, Pg: page.ref, K });
    if (alt) element.set(name('Alt'), PDFString.of(alt));
    if (lang !== undefined) element.set(name('Lang'), PDFString.of(lang));
    context.assign(ref, element);
    return ref;
  };
  const chapters = [0, 1, 2].flatMap(at => [
    { role: 'H1', draw: show(`Chapter ${at + 1} about parks`, 60, 780 - at * 110, 18) },
    {
      role: 'P',
      draw:
        show('The city looks after many parks and playgrounds for all people', 60, 750 - at * 110) +
        show('who live here, and it plants new trees along the streets.', 60, 736 - at * 110)
    }
  ]);
  const own = typeof nodes === 'function' ? nodes({ doc, page, context, show }) : nodes;
  const kids = [...chapters, ...own].map(node => add(node, top));
  page.node.set(name('Contents'), context.register(context.stream(content)));
  context.assign(top, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: kids }));
  context.assign(root, context.obj({ Type: 'StructTreeRoot', K: top }));
  doc.catalog.set(name('StructTreeRoot'), root);
  doc.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  doc.catalog.set(name('Lang'), PDFString.of(language));
  change({ doc, page, context });
  return doc.save();
}

const box = (x, y, width, height) => `${DOT} ${x} ${y} ${width} ${height} re B`;

/** The repaired file, and its elements as `{ role, alt, lang, dict }`. */
async function repaired(bytes, { words = { alt: 'A photo of a park' }, ...options } = {}) {
  const asked = [];
  const result = await repairPdf(bytes, {
    fileName: 'test.pdf',
    describeFigures: async figures => {
      asked.push(...figures);
      // Without a place nobody can be shown the picture.
      return new Map(figures.filter(figure => figure.box).map(({ id }) => [id, words]));
    },
    ...options
  });
  const doc = await PDFDocument.load(result.bytes);
  const textAt = (dict, key) => dict.lookup(name(key))?.decodeText() ?? null;
  const elements = doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter(object => object instanceof PDFDict && object.has(name('S')) && object.has(name('P')))
    .map(dict => ({
      role: dict.lookup(name('S')).decodeText(),
      alt: textAt(dict, 'Alt'),
      lang: textAt(dict, 'Lang')
    }));
  const annotations = doc
    .getPages()
    .flatMap(page => page.node.Annots()?.asArray() || [])
    .map(ref => doc.context.lookup(ref));
  return { ...result, doc, asked, elements, annotations, textAt };
}

describe('pictures of an author with tagged parts', () => {
  const figuresOf = ({ elements }) => elements.filter(({ role }) => role === 'Figure');

  it('asks once for a picture in a picture', async () => {
    const inner = { role: 'Figure', draw: box(200, 300, 120, 80) };
    const frame = { role: 'Figure', children: [{ role: 'Span', children: [inner] }] };
    const result = await repaired(await tagged([{ role: 'P', children: [frame] }]));
    assert.equal(result.report.old.isKept, true);
    assert.equal(result.asked.length, 1);
    assert.deepEqual(
      figuresOf(result).map(({ alt }) => alt),
      ['A photo of a park']
    );
  });

  it('describes several pieces and their labels as one picture', async () => {
    const result = await repaired(
      await tagged(({ show }) => [
        {
          role: 'Figure',
          draw: box(200, 300, 60, 80),
          children: [
            { role: 'Figure', draw: box(270, 300, 60, 80) },
            { role: 'P', draw: show('North', 210, 290) }
          ]
        }
      ])
    );
    assert.equal(result.asked.length, 1);
    const [x0, y0, x1] = result.asked[0].box;
    assert.ok(x0 <= 201 && y0 < 300 && x1 >= 329);
    assert.equal(figuresOf(result).length, 1);
  });

  it('keeps the words the author has for the pictures in a frame', async () => {
    const result = await repaired(
      await tagged([
        {
          role: 'Figure',
          children: [
            { role: 'Figure', draw: box(200, 300, 60, 80), alt: 'The arms of the town' },
            { role: 'Figure', draw: box(300, 300, 60, 80) }
          ]
        }
      ])
    );
    assert.deepEqual(
      figuresOf(result)
        .map(({ alt }) => alt)
        .sort(),
      ['A photo of a park', 'The arms of the town']
    );
  });

  it('still says the tagged text in a picture that is decoration', async () => {
    const { reading } = await repaired(
      await tagged(({ show }) => [
        {
          role: 'Figure',
          draw: box(200, 300, 200, 80),
          children: [{ role: 'H3', draw: show('Open on Sunday', 210, 320) }]
        }
      ]),
      { words: { decorative: true } }
    );
    assert.ok(reading.some(({ role, text }) => role === 'P' && text === 'Open on Sunday'));
    assert.equal(
      reading.some(({ role }) => role === 'Figure'),
      false
    );
  });
});

describe('languages an author has given', () => {
  const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
  const quote =
    lang =>
    ({ show }) => [{ role: 'P', lang, draw: show('Les parcs de la ville sont ouverts.', 60, 380) }];
  const langs = ({ elements }) => elements.flatMap(({ lang }) => lang ?? []);

  it('loses the signs behind it that nobody sees', async () => {
    const result = await repaired(await tagged(quote('fr-FR\0'), { language: 'en-GB\0' }));
    assert.equal(result.report.old.isKept, true);
    assert.deepEqual(langs(result), ['fr-FR']);
    assert.equal(result.textAt(result.doc.catalog, 'Lang'), 'en-GB');
  });

  it('goes when it is none', async () => {
    const result = await repaired(await tagged(quote('(French) 1')));
    assert.deepEqual(langs(result), []);
  });

  const inLook = lang => `/Span <</Lang (${lang})>> BDC 0 0 9 9 re f EMC`;

  it('is mended at fields, comments and lists of properties as well', async () => {
    const { doc, annotations } = await repaired(
      await tagged([], {
        change: ({ page, context }) => {
          const properties = context.obj({ MC0: { Lang: PDFString.of('de-DE\0') } });
          const look = context.stream(`/Span /MC0 BDC 0 0 80 20 re f EMC ${inLook('de\\000')}`, {
            Type: 'XObject',
            Subtype: 'Form',
            BBox: [0, 0, 80, 20],
            Resources: { Properties: properties }
          });
          const note = context.obj({ Type: 'Annot', Subtype: 'Square', F: 4 });
          note.set(name('Rect'), context.obj([300, 300, 380, 320]));
          note.set(name('AP'), context.obj({ N: context.register(look) }));
          note.set(name('Lang'), PDFString.of('english language'));
          page.node.set(name('Annots'), context.obj([context.register(note)]));
        }
      })
    );
    const found = [];
    const visit = dict => {
      for (const [key, value] of dict.entries()) {
        if (key === name('Lang')) found.push(value.decodeText());
        else if (value instanceof PDFDict) visit(value);
      }
    };
    for (const [, object] of doc.context.enumerateIndirectObjects())
      if (object instanceof PDFDict || object.dict)
        visit(object.dict instanceof PDFDict ? object.dict : object);
    assert.ok(found.includes('de-DE'));
    const [comment] = annotations;
    const look = comment.lookup(name('AP')).lookup(name('N'));
    const drawn = new TextDecoder().decode(contentOf(look));
    assert.ok(drawn.endsWith(inLook('de')));
    assert.ok(found.every(lang => LANGUAGE.test(lang)));
  });
});
